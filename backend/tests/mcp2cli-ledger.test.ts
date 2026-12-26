import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { ManagedDatabase } from "../src/sqlite";
import { executeMcp2CliOperation, Mcp2CliCatalogBridge, Mcp2CliLedger } from "../src/mcp2cli-ledger";
import { Catalog } from "../src/capabilities/catalog";
import { applicationContract, applicationProvider, type ApplicationRecipe } from "../src/capabilities/application";
import { CrossDeskApplicationCatalog } from "../src/crossdesk-application-catalog";
import { Fault, type Provider } from "../src/capabilities/common";

function open() {
  const root = mkdtempSync(join(tmpdir(), "mao-mcp2cli-ledger-"));
  const db = new ManagedDatabase(join(root, "ledger.db"), { create: true });
  return { root, db };
}

test("mcp2cli ledger persists idempotent operations across instances", async () => {
  const { root, db } = open();
  try {
    const first = await new Mcp2CliLedger(db, () => "2026-12-26T12:00:00.000Z").open();
    const op = await first.begin({ requestId: "req-1", sourceId: "orders", actionId: "orders.draft", surface: "cli", revision: "rev-1", input: { id: "A", title: "x" } });
    expect(op.state).toBe("pending");
    const second = await new Mcp2CliLedger(db, () => "2026-12-26T12:00:01.000Z").open();
    expect((await second.begin({ requestId: "req-1", sourceId: "orders", actionId: "orders.draft", surface: "cli", revision: "rev-1", input: { id: "A", title: "x" } })).request_id).toBe("req-1");
    await expect(second.begin({ requestId: "req-1", sourceId: "orders", actionId: "orders.draft", surface: "cli", revision: "rev-1", input: { id: "B", title: "x" } })).rejects.toMatchObject({ code: "MCP2CLI_REQUEST_CONFLICT" });
  } finally { db.close(); rmSync(root, { recursive: true, force: true }); }
});

test("mcp2cli lease renewal fences owners and records a returned receipt", async () => {
  const { root, db } = open();
  try {
    const ledger = await new Mcp2CliLedger(db, () => "2026-12-26T12:00:00.000Z").open();
    await ledger.begin({ requestId: "req-2", sourceId: "inside", actionId: "inside.inspect", surface: "native", revision: "rev-2", input: { id: "A" } });
    const lease = await ledger.claim("req-2", "operator-1", 30, "2026-12-26T12:00:01.000Z");
    await expect(ledger.renew(lease.leaseId, "operator-2", 30)).rejects.toMatchObject({ code: "MCP2CLI_LEASE_EXPIRED" });
    const renewed = await ledger.renew(lease.leaseId, "operator-1", 30, "2026-12-26T12:00:10.000Z");
    const receipt = await ledger.returned(renewed.leaseId, "operator-1", { ok: true }, "2026-12-26T12:00:11.000Z");
    expect(receipt.state).toBe("returned");
    expect((await ledger.get("req-2"))?.state).toBe("returned");
    expect((await ledger.events("req-2")).map(event => event.kind)).toEqual(["created", "claimed", "renewed", "returned"]);
  } finally { db.close(); rmSync(root, { recursive: true, force: true }); }
});

test("expired leases become unknown and can be reconciled exactly once", async () => {
  const { root, db } = open();
  try {
    const ledger = await new Mcp2CliLedger(db, () => "2026-12-26T12:00:00.000Z").open();
    await ledger.begin({ requestId: "req-3", sourceId: "reports", actionId: "reports.draft", surface: "cli", revision: "rev-3", input: { id: "A" } });
    await ledger.claim("req-3", "operator-1", 5);
    expect(await ledger.expire("2026-12-26T12:00:06.000Z")).toEqual(["req-3"]);
    expect((await ledger.get("req-3"))?.state).toBe("unknown");
    const op = await ledger.get("req-3");
    const reconciliation = { reconciliationId: "reconcile-3", reconcilerId: "operator-1" };
    const outcome = { state: "returned" as const, result: { id: "A", status: "draft" }, evidence: { sourceId: "reports", machineId: "reports", actionId: "reports.draft", revision: "rev-3", inputDigest: op!.input_digest, provider: "query" }, ...reconciliation };
    const receipt = await ledger.reconcile("req-3", outcome, "2026-12-26T12:00:07.000Z");
    expect(receipt.reconciled).toBe(true);
    expect(receipt.evidenceDigest).toMatch(/^sha256:[a-f0-9]{64}$/);
    expect(receipt.reconciliationId).toBe("reconcile-3");
    const replay = await ledger.reconcile("req-3", outcome, "2026-12-26T12:00:08.000Z");
    expect(replay).toEqual(receipt);
    await expect(ledger.reconcile("req-3", { ...outcome, result: { id: "B" } }, "2026-12-26T12:00:09.000Z")).rejects.toMatchObject({ code: "MCP2CLI_RECONCILE_CONFLICT" });
  } finally { db.close(); rmSync(root, { recursive: true, force: true }); }
});

test("all protocol adapters share the same durable execution wrapper", async () => {
  const { root, db } = open();
  try {
    const ledger = await new Mcp2CliLedger(db, () => "2026-12-26T12:00:00.000Z").open();
    const result = await executeMcp2CliOperation(ledger, { requestId: "req-4", sourceId: "external", actionId: "external.call", surface: "cli", revision: "rev-4", input: { protocol: "graphql" }, owner: "foreman-1" }, async () => ({ ok: true }));
    expect(result.receipt.state).toBe("returned");
    await expect(executeMcp2CliOperation(ledger, { requestId: "req-5", sourceId: "external", actionId: "external.call", surface: "native", revision: "rev-4", input: { protocol: "openapi" }, owner: "operator-1" }, async () => { throw new Error("offline"); })).rejects.toThrow("offline");
    expect((await ledger.get("req-5"))?.state).toBe("unknown");
  } finally { db.close(); rmSync(root, { recursive: true, force: true }); }
});

test("Catalog bridge replays durable returns and blocks unknown effects", async () => {
  const { root, db } = open();
  try {
    const ledger = await new Mcp2CliLedger(db, () => "2026-12-26T12:00:00.000Z").open();
    const bridge = new Mcp2CliCatalogBridge(ledger, "catalog-worker");
    let calls = 0;
    const input = { requestId: "req-5", sourceId: "orders", actionId: "orders.draft", surface: "cli" as const, revision: "rev-5", input: { id: "A" } };
    const first = await bridge.call(input, async () => { calls++; return { status: "draft" }; });
    const second = await bridge.call(input, async () => { calls++; return { status: "wrong" }; });
    expect(first.replayed).toBe(false);
    expect(second.replayed).toBe(true);
    expect(second.value).toEqual({ status: "draft" });
    expect(calls).toBe(1);
    await ledger.begin({ ...input, requestId: "req-6" });
    await ledger.claim("req-6", "catalog-worker", 30, "2026-12-26T12:00:00.000Z");
    await ledger.unknown((await ledger.get("req-6"))!.lease_id!, "catalog-worker", "TRANSPORT_ERROR", "2026-12-26T12:00:01.000Z");
    await expect(bridge.call({ ...input, requestId: "req-6" }, async () => ({ ok: true }))).rejects.toMatchObject({ code: "MCP2CLI_RECONCILIATION_REQUIRED" });
  } finally { db.close(); rmSync(root, { recursive: true, force: true }); }
});

test("Catalog bridge rejects request identity conflicts before returned replay", async () => {
  const { root, db } = open();
  try {
    const ledger = await new Mcp2CliLedger(db, () => "2026-12-26T12:00:00.000Z").open();
    const bridge = new Mcp2CliCatalogBridge(ledger, "catalog-worker");
    const input = { requestId: "req-replay-conflict", sourceId: "orders", actionId: "orders.draft", surface: "cli" as const, revision: "rev-1", input: { id: "A" } };
    await bridge.call(input, async () => ({ status: "draft" }));
    await expect(bridge.call({ ...input, input: { id: "B" } }, async () => ({ status: "wrong" })))
      .rejects.toMatchObject({ code: "MCP2CLI_REQUEST_CONFLICT" });
    await expect(bridge.call({ ...input, revision: "rev-2" }, async () => ({ status: "wrong" })))
      .rejects.toMatchObject({ code: "MCP2CLI_REQUEST_CONFLICT" });
  } finally { db.close(); rmSync(root, { recursive: true, force: true }); }
});

test("Catalog write actions use the durable mcp2cli bridge and replay without redispatch", async () => {
  const { root, db } = open();
  try {
    const ledger = await new Mcp2CliLedger(db, () => "2026-12-26T12:00:00.000Z").open();
    const bridge = new Mcp2CliCatalogBridge(ledger, "operator-1");
    let calls = 0;
    const catalog = new Catalog([{
      id: "orders", machine: "machine-1", protocol: "mcp", url: "https://example.test/mcp",
      allow: { draft: { surface: "cli", effect: "write" } },
    }], async () => ({ actions: [{
      name: "draft", description: "draft", input: { type: "object", properties: { id: { type: "string" } }, required: ["id"], additionalProperties: false },
      invoke: async (input, requestId) => { calls++; return { id: input.id, requestId }; },
    }] }), { bridge, owner: "operator-1", sourceGeneration: "orders-v1" });
    await catalog.open();
    const entry = catalog.describe("orders.draft", "cli");
    const context = { revision: entry.revision, requestId: "catalog-request-1" };
    expect(await catalog.invoke(entry.id, "cli", { id: "A" }, entry.revision, context.requestId, context))
      .toEqual({ id: "A", requestId: "catalog-request-1" });
    expect(await catalog.invoke(entry.id, "cli", { id: "A" }, entry.revision, context.requestId, context))
      .toEqual({ id: "A", requestId: "catalog-request-1" });
    expect(calls).toBe(1);
    expect(await ledger.get("catalog-request-1")).toMatchObject({ source_id: "orders", machine_id: "machine-1", source_generation: "orders-v1", state: "returned" });
    await catalog.close();
  } finally { db.close(); rmSync(root, { recursive: true, force: true }); }
});

test("reviewed CrossDesk application writes use the same ledger at the host call boundary", async () => {
  const { root, db } = open();
  try {
    const ledger = await new Mcp2CliLedger(db, () => "2026-12-26T12:00:00.000Z").open();
    const bridge = new Mcp2CliCatalogBridge(ledger, "operator-1");
    const input = { type: "object", properties: { id: { type: "string" } }, required: ["id"], additionalProperties: false };
    const upstream: Provider = { actions: [
      { name: "identity", description: "identity", input, binding: { readOnly: true }, invoke: async () => ({ structuredContent: { document: "doc-A" } }) },
      { name: "write", description: "write", input, binding: { readOnly: false }, invoke: async (value, requestId) => ({ structuredContent: { id: value.id, requestId } }) },
    ] };
    const recipe: ApplicationRecipe = {
      revision: "sha256:" + "a".repeat(64), contract: applicationContract(upstream.actions),
      identity: { name: "identity", input: { id: "current" }, expected: { document: "doc-A" } },
      authorize: async () => "approved", inspect: async () => "enabled", enable: { type: "enable_checkbox", box: [0, 0, 1, 1] },
      crossdeskApplicationId: "editor",
    };
    const target = { surfaceId: "desktop.local", sourceGeneration: "host-v1", controlDomain: "desktop.local", authorityEpoch: 1 };
    let writes = 0;
    let failWrite = false;
    const catalog = new CrossDeskApplicationCatalog(async (op, args) => op === "application.catalog"
      ? { applicationId: "editor", generation: "host-v1", revision: recipe.revision, tools: upstream.actions.map(action => ({ name: action.name, description: action.description, inputSchema: action.input, effect: (action.binding as { readOnly?: boolean } | undefined)?.readOnly === true ? "read" as const : "write" as const })) }
      : args.tool === "identity"
        ? { result: { structuredContent: { document: "doc-A" } } }
        : (failWrite ? (() => { throw new Fault("TRANSPORT_ERROR"); })() : (writes++, { result: { structuredContent: { id: "A", requestId: String(args.requestId) } } })));
    const desktop = {
      source: () => target,
      applicationCatalog: catalog,
      registerApplicationProvider: () => {},
      clearApplicationProvider: () => {},
      operate: async <T>(_generation: string, _epoch: number, action: () => Promise<T>) => action(),
    } as any;
    const source = {
      id: "editor", machine: "machine-1", protocol: "mcp" as const, allow: {
        identity: { surface: "cli" as const, effect: "read" as const },
        write: { surface: "cli" as const, effect: "write" as const },
      },
      application: { mode: "custom" as const, template: "crossdesk_app_mcp" as const, recipeRef: "fixture", revision: recipe.revision },
    };
    const provider = await applicationProvider(source, {
      host: { desktop, resolve: () => recipe },
      scope: { businessSystemId: "business", operatorId: "operator-1", machineId: "machine-1", unitRunId: "run-1", attempt: 1 },
      remaining: 2, pendingChanges: [], confirmPending: async () => 0, reserve: async () => async () => {}, active: async () => {}, record: async () => {},
      execution: { bridge, owner: "operator-1" },
    });
    const write = provider.actions.find(action => action.name === "write")!;
    expect(await write.invoke({ id: "A" }, "catalog-request-1", { revision: recipe.revision, sourceGeneration: "host-v1" }))
      .toMatchObject({ structuredContent: { id: "A", requestId: "catalog-request-1" } });
    expect(await ledger.get("catalog-request-1")).toMatchObject({ source_id: "editor", machine_id: "machine-1", source_generation: "host-v1", action_id: "editor.write", state: "returned" });
    expect(await write.invoke({ id: "A" }, "catalog-request-1", { revision: recipe.revision, sourceGeneration: "host-v1" }))
      .toMatchObject({ structuredContent: { id: "A", requestId: "catalog-request-1" } });
    expect(writes).toBe(1);
    failWrite = true;
    await expect(write.invoke({ id: "B" }, "catalog-request-unknown", { revision: recipe.revision, sourceGeneration: "host-v1" }))
      .rejects.toMatchObject({ code: "EFFECT_UNKNOWN" });
    expect(await ledger.get("catalog-request-unknown")).toMatchObject({ state: "unknown" });
    await expect(write.invoke({ id: "B" }, "catalog-request-unknown", { revision: recipe.revision, sourceGeneration: "host-v1" }))
      .rejects.toMatchObject({ code: "MCP2CLI_RECONCILIATION_REQUIRED" });
    const unknown = await ledger.get("catalog-request-unknown");
    const reconciled = await ledger.reconcile("catalog-request-unknown", {
      state: "failed", errorCode: "SOURCE_OFFLINE", reconciliationId: "catalog-reconcile-1", reconcilerId: "foreman-1",
      evidence: { sourceId: "editor", machineId: "machine-1", sourceGeneration: "host-v1", actionId: "editor.write", revision: recipe.revision,
        inputDigest: unknown!.input_digest, observedAt: "2026-12-26T12:00:01.000Z", payload: { online: false } },
    });
    expect(reconciled.state).toBe("failed");
    await provider.close?.();
  } finally { db.close(); rmSync(root, { recursive: true, force: true }); }
});


test("claim contention returns a classified lease conflict and preserves one active winner", async () => {
  const { root, db } = open();
  try {
    const ledger = await new Mcp2CliLedger(db, () => "2026-12-26T12:00:00.000Z").open();
    await ledger.begin({ requestId: "req-race", sourceId: "orders", actionId: "orders.draft", surface: "cli", revision: "rev-1", input: { id: "A" } });
    const results = await Promise.allSettled([
      ledger.claim("req-race", "worker-a", 30, "2026-12-26T12:00:01.000Z"),
      ledger.claim("req-race", "worker-b", 30, "2026-12-26T12:00:01.000Z"),
    ]);
    expect(results.filter(item => item.status === "fulfilled")).toHaveLength(1);
    const rejected = results.find(item => item.status === "rejected") as PromiseRejectedResult;
    expect(rejected.reason.code).toBe("MCP2CLI_LEASE_HELD");
    const operation = await ledger.get("req-race");
    expect(operation?.state).toBe("leased");
    expect((await ledger.events("req-race")).map(item => item.kind)).toEqual(["created", "claimed"]);
  } finally { db.close(); rmSync(root, { recursive: true, force: true }); }
});

test("same request id cannot switch native and cli surfaces", async () => {
  const { root, db } = open();
  try {
    const ledger = await new Mcp2CliLedger(db, () => "2026-12-26T12:00:00.000Z").open();
    const input = { requestId: "req-surface", sourceId: "inside", actionId: "inside.inspect", revision: "rev-1", input: { id: "A" } };
    await ledger.begin({ ...input, surface: "native" });
    await expect(ledger.begin({ ...input, surface: "cli" })).rejects.toMatchObject({ code: "MCP2CLI_REQUEST_CONFLICT" });
  } finally { db.close(); rmSync(root, { recursive: true, force: true }); }
});

test("event sequence preserves causal order when timestamps are identical", async () => {
  const { root, db } = open();
  try {
    const ledger = await new Mcp2CliLedger(db, () => "2026-12-26T12:00:00.000Z").open();
    await ledger.begin({ requestId: "req-order", sourceId: "inside", actionId: "inside.inspect", surface: "native", revision: "rev-1", input: { id: "A" }, now: "2026-12-26T12:00:00.000Z" });
    const lease = await ledger.claim("req-order", "worker-a", 30, "2026-12-26T12:00:00.000Z");
    await ledger.returned(lease.leaseId, "worker-a", { ok: true }, "2026-12-26T12:00:00.000Z");
    expect((await ledger.events("req-order")).map(item => item.kind)).toEqual(["created", "claimed", "returned"]);
  } finally { db.close(); rmSync(root, { recursive: true, force: true }); }
});

test("mcp2cli recovery sweeps provisional leases atomically", async () => {
  const { root, db } = open();
  try {
    const ledger = await new Mcp2CliLedger(db, () => "2026-12-26T12:00:00.000Z").open();
    await ledger.begin({ requestId: "req-recover", sourceId: "inside", actionId: "inside.write", surface: "native", revision: "rev-1", input: { id: "A" } });
    await db.query("INSERT INTO mcp2cli_leases(lease_id,request_id,owner,epoch,status,expires_at,heartbeat_at,created_at) VALUES (?,?,?,?,?,?,?,?)")
      .run("lease-provisional", "req-recover", "worker-a", 1, "provisional", "2026-12-26T12:01:00.000Z", "2026-12-26T12:00:00.000Z", "2026-12-26T12:00:00.000Z");
    await db.query("UPDATE mcp2cli_operations SET state='leased',lease_id='lease-provisional',lease_epoch=1 WHERE request_id='req-recover'").run();
    expect(await ledger.recover("2026-12-26T12:00:05.000Z")).toEqual(["req-recover"]);
    expect((await ledger.get("req-recover"))?.state).toBe("unknown");
    expect((await ledger.events("req-recover")).map(event => event.kind)).toEqual(["created", "recovered"]);
    expect(await ledger.recover("2026-12-26T12:00:06.000Z")).toEqual([]);
  } finally { db.close(); rmSync(root, { recursive: true, force: true }); }
});

test("a late claimant closes an expired active lease before reclaiming the request", async () => {
  const { root, db } = open();
  try {
    const ledger = await new Mcp2CliLedger(db, () => "2026-12-26T12:00:00.000Z").open();
    await ledger.begin({ requestId: "req-late-claim", sourceId: "inside", actionId: "inside.write", surface: "native", revision: "rev-1", input: { id: "A" } });
    const first = await ledger.claim("req-late-claim", "worker-a", 1, "2026-12-26T12:00:00.000Z");
    const second = await ledger.claim("req-late-claim", "worker-b", 30, "2026-12-26T12:00:02.000Z");
    expect(second.owner).toBe("worker-b");
    expect(second.epoch).toBe(first.epoch + 1);
    expect((await ledger.get("req-late-claim"))?.state).toBe("leased");
    expect((await ledger.events("req-late-claim")).map(event => event.kind)).toEqual(["created", "claimed", "expired", "claimed"]);
  } finally { db.close(); rmSync(root, { recursive: true, force: true }); }
});

test("explicit operation times outside the server clock skew window are rejected", async () => {
  const { root, db } = open();
  try {
    const ledger = await new Mcp2CliLedger(db, () => "2026-12-26T12:00:00.000Z").open();
    await expect(ledger.begin({
      requestId: "req-clock-skew", sourceId: "inside", actionId: "inside.inspect", surface: "native",
      revision: "rev-1", input: { id: "A" }, now: "2026-12-26T12:10:01.000Z",
    })).rejects.toMatchObject({ code: "MCP2CLI_CLOCK_SKEW" });
    const op = await ledger.begin({
      requestId: "req-clock-ok", sourceId: "inside", actionId: "inside.inspect", surface: "native",
      revision: "rev-1", input: { id: "A" }, now: "2026-12-26T12:04:59.000Z",
    });
    expect(op.state).toBe("pending");
  } finally { db.close(); rmSync(root, { recursive: true, force: true }); }
});

test("mcp2cli invokes independent machine, operator, and foreman authorization callbacks", async () => {
  const { root, db } = open();
  try {
    const calls: string[] = [];
    const ledger = await new Mcp2CliLedger(db, () => "2026-12-26T12:00:00.000Z", 5 * 60 * 1000, {
      machine: context => { calls.push(`machine:${context.machineId}`); },
      operator: context => { calls.push(`operator:${context.principalId}`); },
      foreman: context => { calls.push(`foreman:${context.principalId}`); },
    }).open();
    const input = { requestId: "req-authz", sourceId: "inside", machineId: "machine-1", actionId: "inside.write", surface: "native" as const, revision: "rev-1", input: { id: "A" } };
    await executeMcp2CliOperation(ledger, { ...input, owner: "operator-1", role: "operator" }, async () => ({ ok: true }));
    expect(calls).toEqual(["machine:machine-1", "operator:operator-1"]);

    await ledger.begin({ ...input, requestId: "req-authz-reconcile" });
    const lease = await ledger.claim("req-authz-reconcile", "operator-1");
    await ledger.unknown(lease.leaseId, "operator-1", "TRANSPORT_ERROR");
    const operation = await ledger.get("req-authz-reconcile");
    const receipt = await ledger.reconcile("req-authz-reconcile", {
      state: "failed", errorCode: "SOURCE_OFFLINE", reconcilerId: "foreman-1",
      evidence: { sourceId: "inside", machineId: "machine-1", actionId: "inside.write", revision: "rev-1", inputDigest: operation!.input_digest, payload: { healthy: false } },
      reconciliationId: "reconcile-authz",
    });
    expect(receipt.state).toBe("failed");
    expect(calls).toEqual(["machine:machine-1", "operator:operator-1", "machine:machine-1", "operator:operator-1", "foreman:foreman-1"]);
    await expect(ledger.reconcile("req-authz-reconcile", {
      state: "failed", errorCode: "SOURCE_OFFLINE", reconcilerId: "foreman-1",
      evidence: { sourceId: "inside", machineId: "wrong-machine", actionId: "inside.write", revision: "rev-1", inputDigest: operation!.input_digest },
      reconciliationId: "reconcile-authz-2",
    })).rejects.toMatchObject({ code: "MCP2CLI_EVIDENCE_MISMATCH" });
  } finally { db.close(); rmSync(root, { recursive: true, force: true }); }
});

test("source generation fencing rejects omitted and extra generations on replay and reconcile", async () => {
  const db = new ManagedDatabase(":memory:", { create: true });
  const ledger = await new Mcp2CliLedger(db, () => "2026-12-26T12:00:00.000Z").open();
  await ledger.begin({ requestId: "generation-bound", sourceId: "app", sourceGeneration: "v1", actionId: "orders.read", surface: "cli", revision: "r1", input: { id: "A" } });
  await expect(ledger.begin({ requestId: "generation-bound", sourceId: "app", actionId: "orders.read", surface: "cli", revision: "r1", input: { id: "A" } })).rejects.toMatchObject({ code: "MCP2CLI_SOURCE_CHANGED" });
  await expect(ledger.begin({ requestId: "generation-bound", sourceId: "app", sourceGeneration: "v2", actionId: "orders.read", surface: "cli", revision: "r1", input: { id: "A" } })).rejects.toMatchObject({ code: "MCP2CLI_SOURCE_CHANGED" });

  await ledger.begin({ requestId: "generation-free", sourceId: "app", actionId: "orders.read", surface: "cli", revision: "r1", input: { id: "B" } });
  const lease = await ledger.claim("generation-free", "operator-1");
  await ledger.unknown(lease.leaseId, "operator-1", "TRANSPORT_ERROR");
  const operation = await ledger.get("generation-free");
  await expect(ledger.reconcile("generation-free", {
    state: "failed", errorCode: "SOURCE_RESTARTED", reconcilerId: "foreman-1", reconciliationId: "generation-free-reconcile",
    evidence: { sourceId: "app", machineId: "app", sourceGeneration: "v1", actionId: "orders.read", revision: "r1", inputDigest: operation!.input_digest },
  })).rejects.toMatchObject({ code: "MCP2CLI_EVIDENCE_MISMATCH" });
});

test("lease mutations require the current leased operation binding", async () => {
  const db = new ManagedDatabase(":memory:", { create: true });
  const ledger = await new Mcp2CliLedger(db, () => "2026-12-26T12:00:00.000Z").open();
  await ledger.begin({ requestId: "lease-binding", sourceId: "app", actionId: "orders.write", surface: "cli", revision: "r1", input: { id: "A" } });
  const lease = await ledger.claim("lease-binding", "operator-1");
  await db.query("UPDATE mcp2cli_operations SET state='unknown',lease_id=NULL WHERE request_id=?").run("lease-binding");
  await expect(ledger.renew(lease.leaseId, "operator-1")).rejects.toMatchObject({ code: "MCP2CLI_LEASE_CONFLICT" });
  await expect(ledger.returned(lease.leaseId, "operator-1", { ok: true })).rejects.toMatchObject({ code: "MCP2CLI_LEASE_CONFLICT" });
  await expect(ledger.unknown(lease.leaseId, "operator-1", "TRANSPORT_ERROR")).rejects.toMatchObject({ code: "MCP2CLI_LEASE_CONFLICT" });
});
