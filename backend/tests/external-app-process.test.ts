import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { ManagedDatabase } from "../src/sqlite";
import { Mcp2CliLedger, executeMcp2CliOperation } from "../src/mcp2cli-ledger";

type Reply = { id?: string | number; result?: any; error?: { code: number; message: string } };
function startFixture(generation = "fixture-v1") {
  const child = Bun.spawn([process.execPath, join(import.meta.dir, "external-app-mcp-stdio.ts")], {
    stdin: "pipe", stdout: "pipe", stderr: "pipe", ...(process.platform === "win32" ? { windowsHide: true } : {}),
    env: { ...process.env, MAO_EXTERNAL_APP_GENERATION: generation },
  });
  const reader = child.stdout!.getReader();
  let buffer = "";
  const pending: Array<(reply: Reply) => void> = [];
  const pump = (async () => {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      buffer += new TextDecoder().decode(next.value);
      const lines = buffer.split("\n"); buffer = lines.pop() ?? "";
      for (const line of lines.filter(Boolean)) pending.shift()?.(JSON.parse(line) as Reply);
    }
  })();
  let sequence = 0;
  const send = (method: string, params: Record<string, unknown> = {}) => {
    const id = ++sequence;
    child.stdin!.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    return id;
  };
  const call = (method: string, params: Record<string, unknown> = {}) => new Promise<Reply>((resolve) => {
    pending.push(resolve);
    send(method, params);
  });
  return { child, pump, call, send, stop: async () => { child.kill(); await child.exited; await pump.catch(() => undefined); } };
}

test("independent external app process closes CrossDesk to MCP and reconciles a lost reply", { timeout: 30_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-external-app-process-"));
  const db = new ManagedDatabase(join(root, "ledger.db"), { create: true });
  const fixture = startFixture();
  try {
    const ledger = await new Mcp2CliLedger(db, () => "2026-12-26T12:00:00.000Z").open();
    expect((await fixture.call("initialize", { protocolVersion: "2025-11-25" })).result.protocolVersion).toBe("2025-11-25");
    fixture.send("notifications/initialized");
    const configured = await fixture.call("tools/call", { name: "crossdesk.configure", arguments: {} });
    expect(configured.result.structuredContent).toMatchObject({ configured: true, mode: "crossdesk" });
    const first = await executeMcp2CliOperation(ledger, {
      requestId: "external-process-configure", sourceId: "external-app", actionId: "crossdesk.configure",
      surface: "cli", revision: "fixture-v1", input: {}, owner: "foreman-1",
    }, async () => configured.result.structuredContent);
    expect(first.receipt.state).toBe("returned");

    const production = await executeMcp2CliOperation(ledger, {
      requestId: "external-process-order-1", sourceId: "external-app", sourceGeneration: "fixture-v1", actionId: "orders.draft",
      surface: "native", revision: "fixture-v1", input: { id: "A-1" }, owner: "operator-1",
    }, async () => (await fixture.call("tools/call", { name: "orders.draft", arguments: { id: "A-1" } })).result.structuredContent);
    expect(production.value).toMatchObject({ id: "A-1", effect: 1 });

    const failed = await fixture.call("tools/call", { name: "application.fail", arguments: {} });
    expect(failed.result.structuredContent).toMatchObject({ healthy: false });
    const failedRequestId = "external-process-order-failed";
    await expect(executeMcp2CliOperation(ledger, {
      requestId: failedRequestId, sourceId: "external-app", sourceGeneration: "fixture-v1", actionId: "orders.draft",
      surface: "native", revision: "fixture-v1", input: { id: "A-failed" }, owner: "operator-1",
    }, async () => {
      const reply = await fixture.call("tools/call", { name: "orders.draft", arguments: { id: "A-failed" } });
      if (reply.error) throw new Error(reply.error.message);
      return reply.result.structuredContent;
    })).rejects.toThrow("application MCP unavailable");
    expect((await ledger.get(failedRequestId))?.state).toBe("unknown");

    const repaired = await executeMcp2CliOperation(ledger, {
      requestId: "external-process-repair", sourceId: "external-app", actionId: "crossdesk.configure",
      surface: "cli", revision: "fixture-v1", input: {}, owner: "foreman-1",
    }, async () => (await fixture.call("tools/call", { name: "crossdesk.configure", arguments: {} })).result.structuredContent);
    expect(repaired.value).toMatchObject({ configured: true, mode: "crossdesk" });

    const resumed = await executeMcp2CliOperation(ledger, {
      requestId: "external-process-order-2", sourceId: "external-app", sourceGeneration: "fixture-v1", actionId: "orders.draft",
      surface: "native", revision: "fixture-v1", input: { id: "A-2" }, owner: "operator-1",
    }, async () => (await fixture.call("tools/call", { name: "orders.draft", arguments: { id: "A-2" } })).result.structuredContent);
    expect(resumed.value).toMatchObject({ id: "A-2", effect: 2 });

    // The effect is committed by the independent application, then the reply
    // is lost. The control plane records unknown and reconciles from state.
    const lostRequestId = "external-process-order-3";
    await ledger.begin({ requestId: lostRequestId, sourceId: "external-app", sourceGeneration: "fixture-v1", actionId: "orders.draft", surface: "native", revision: "fixture-v1", input: { id: "A-2" } });
    const lease = await ledger.claim(lostRequestId, "operator-1", 30, "2026-12-26T12:00:01.000Z");
    fixture.send("tools/call", { name: "orders.draft", arguments: { id: "A-2", dropReply: true } });
    await new Promise(resolve => setTimeout(resolve, 80));
    await ledger.unknown(lease.leaseId, "operator-1", "REPLY_LOST", "2026-12-26T12:00:02.000Z");
    expect((await ledger.get(lostRequestId))?.state).toBe("unknown");
    const evidence = (await fixture.call("tools/call", { name: "application.state", arguments: {} })).result.structuredContent;
    expect(evidence).toMatchObject({ effects: 3, lastId: "A-2" });
    const reconciliation = {
      state: "returned" as const,
      result: { id: evidence.lastId, effect: evidence.effects },
      evidence: { sourceId: "external-app", machineId: "external-app", sourceGeneration: "fixture-v1", actionId: "orders.draft", revision: "fixture-v1", inputDigest: (await ledger.get(lostRequestId))!.input_digest, source: "external-app-state", effects: evidence.effects },
      reconciliationId: "external-reconcile-1",
      reconcilerId: "foreman-1",
    };
    const reconciled = await ledger.reconcile(lostRequestId, reconciliation, "2026-12-26T12:00:03.000Z");
    expect(reconciled.reconciled).toBe(true);
    expect((await ledger.reconcile(lostRequestId, reconciliation, "2026-12-26T12:00:04.000Z")).reconciled).toBe(true);
    await expect(ledger.reconcile(lostRequestId, {
      ...reconciliation,
      result: { id: "A-2", effect: 999 },
    }, "2026-12-26T12:00:05.000Z")).rejects.toMatchObject({ code: "MCP2CLI_RECONCILE_CONFLICT" });
    expect((await ledger.get(lostRequestId))?.state).toBe("returned");

    const resumedAgain = await executeMcp2CliOperation(ledger, {
      requestId: "external-process-order-4", sourceId: "external-app", sourceGeneration: "fixture-v1", actionId: "orders.draft",
      surface: "native", revision: "fixture-v1", input: { id: "A-4" }, owner: "operator-1",
    }, async () => (await fixture.call("tools/call", { name: "orders.draft", arguments: { id: "A-4" } })).result.structuredContent);
    expect(resumedAgain.value).toMatchObject({ id: "A-4", effect: 4 });
    expect((await ledger.events(lostRequestId)).map(item => item.kind)).toEqual(["created", "claimed", "unknown", "reconciled"]);
  } finally {
    await fixture.stop(); db.close(); rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

test("external app restart changes source generation and blocks stale receipt replay", { timeout: 30_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-external-app-restart-"));
  const db = new ManagedDatabase(join(root, "ledger.db"), { create: true });
  let fixture = startFixture("fixture-v1");
  try {
    const ledger = await new Mcp2CliLedger(db, () => "2026-12-26T12:00:00.000Z").open();
    expect((await fixture.call("initialize", { protocolVersion: "2025-11-25" })).result.protocolVersion).toBe("2025-11-25");
    fixture.send("notifications/initialized");
    await fixture.call("tools/call", { name: "crossdesk.configure", arguments: {} });
    const requestId = "external-restart-order-1";
    const first = await executeMcp2CliOperation(ledger, {
      requestId, sourceId: "external-app", sourceGeneration: "fixture-v1", actionId: "orders.draft",
      surface: "native", revision: "fixture-v1", input: { id: "R-1" }, owner: "operator-1",
    }, async () => (await fixture.call("tools/call", { name: "orders.draft", arguments: { id: "R-1" } })).result.structuredContent);
    expect(first.value).toMatchObject({ id: "R-1", effect: 1 });
    await fixture.stop();
    fixture = startFixture("fixture-v2");
    expect((await fixture.call("initialize", { protocolVersion: "2025-11-25" })).result.protocolVersion).toBe("2025-11-25");
    fixture.send("notifications/initialized");
    const state = await fixture.call("tools/call", { name: "application.state", arguments: {} });
    expect(state.result.structuredContent).toMatchObject({ effects: 0, configured: false, generation: "fixture-v2" });
    await expect(executeMcp2CliOperation(ledger, {
      requestId, sourceId: "external-app", sourceGeneration: "fixture-v2", actionId: "orders.draft",
      surface: "native", revision: "fixture-v1", input: { id: "R-1" }, owner: "operator-1",
    }, async () => (await fixture.call("tools/call", { name: "orders.draft", arguments: { id: "R-1" } })).result.structuredContent))
      .rejects.toMatchObject({ code: "MCP2CLI_SOURCE_CHANGED" });
    const unknownId = "external-restart-order-unknown";
    await ledger.begin({ requestId: unknownId, sourceId: "external-app", sourceGeneration: "fixture-v2", actionId: "orders.draft", surface: "native", revision: "fixture-v1", input: { id: "R-2" } });
    await expect(executeMcp2CliOperation(ledger, {
      requestId: unknownId, sourceId: "external-app", sourceGeneration: "fixture-v2", actionId: "orders.draft",
      surface: "native", revision: "fixture-v1", input: { id: "R-2" }, owner: "operator-1",
    }, async () => {
      const reply = await fixture.call("tools/call", { name: "orders.draft", arguments: { id: "R-2" } });
      if (reply.error) throw new Error(reply.error.message);
      return reply.result.structuredContent;
    })).rejects.toThrow("application MCP unavailable");
    expect((await ledger.get(unknownId))?.state).toBe("unknown");
    const evidence = (await fixture.call("tools/call", { name: "application.state", arguments: {} })).result.structuredContent;
    expect(evidence).toMatchObject({ effects: 0, generation: "fixture-v2" });
    const reconciled = await ledger.reconcile(unknownId, {
       state: "failed", errorCode: "SOURCE_RESTARTED_EMPTY", evidence: { ...evidence, sourceId: "external-app", machineId: "external-app", sourceGeneration: "fixture-v2", actionId: "orders.draft", revision: "fixture-v1", inputDigest: (await ledger.get(unknownId))!.input_digest },
      reconciliationId: "external-restart-reconcile-1", reconcilerId: "foreman-1",
    }, "2026-12-26T12:00:03.000Z");
    expect(reconciled.state).toBe("failed");
  } finally { await fixture.stop(); db.close(); rmSync(root, { recursive: true, force: true, maxRetries: 5 }); }
});
