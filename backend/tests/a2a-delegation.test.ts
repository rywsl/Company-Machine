import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAsyncApp } from "../src/async-server";
import { SqliteStore } from "../src/db";
import type { OfficialSpawn } from "../src/harness";
import { request as mailboxRequest, type CtlResponse } from "../src/legacy/factoryctl";
import { createApp } from "../src/server";

const admin = "/api/v1/a2a/connections";
const peerEndpoint = "/api/v1/a2a/foreman";
const delegate = "offline-fixture-agent-".repeat(2);
const message = "Prepare the offline report for 2026-12-07";
const send = { jsonrpc: "2.0", id: "submit", method: "SendMessage", params: {
  message: { messageId: "report-request", role: "ROLE_USER", parts: [{ text: message }] },
  metadata: { agentCard: {
    name: "Offline partner", description: "Report requester", version: "1",
    skills: [{ id: "report", name: "Report", description: "Request a report", tags: ["text"] }],
    supportedInterfaces: [{ protocolBinding: "JSONRPC", protocolVersion: "1.0", url: "https://partner.example/rpc" }],
  } },
  configuration: { returnImmediately: true },
} };

async function delegation(mode: "sync" | "async") {
  const root = await mkdtemp(join(tmpdir(), "mao-delegation-"));
  const receipts: CtlResponse[] = [];
  let peer = "", systemId = "", otherSystemId = "";
  const spawn: OfficialSpawn = async (argv, options) => {
    if (!options.foremanMailbox) {
      const out = [{ type: "item.completed", item: { type: "agent_message", text: "Fixture checked" } }, { type: "turn.completed" }];
      return { stdout: new Blob(out.map(item => JSON.stringify(item) + "\n")).stream(), exited: Promise.resolve(0), kill() {} };
    }
    let answer = "Local follow-up";
    if (argv.at(-1)?.includes(message)) {
      const ask = async (op: string, args: Record<string, unknown>) => {
        const receipt = await mailboxRequest(op, args, { ctl: options.foremanMailbox, timeoutMs: 5_000, pollIntervalMs: 10 });
        receipts.push(receipt);
        return receipt;
      };
      const run = { systemId, parameters: { due: "2026-12-07" } };
      await ask("business.run", run);
      await ask("a2a.review", { peer, verdict: "positive", reason: "Verified the requested date and report scope" });
      await ask("business.run.parameters", { systemId });
      await ask("business.run", { ...run, systemId: otherSystemId });
      const accepted = await ask("business.run", run);
      await ask("business.run", run);
      answer = accepted.ok ? "Report request accepted" : "Report request denied";
    }
    const output = [{ type: "assistant", message: { content: [{ type: "text", text: answer }] } },
      { type: "result", result: answer, session_id: "private-fixture-session" }];
    return { stdout: new Blob(output.map(item => JSON.stringify(item) + "\n")).stream(), exited: Promise.resolve(0), kill() {} };
  };
  const app = mode === "sync"
    ? createApp({ storageRoot: root, dbPath: ":memory:", legacyPath: ":memory:", foreman: { spawn }, operator: { spawn },
      runtime: { health: async () => ({ available: true, platform: "linux", executable: "fixture", machine: null, rootless: true }) } })
    : createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", MAO_SQLITE_DSN: "sqlite://:memory:" },
      ensureRuntime: async () => {}, spawn });
  try {
    const store = await app.store;
    const system = await store.createBusinessSystem({ name: "Report service" });
    systemId = system.id;
    otherSystemId = (await store.createBusinessSystem({ name: "Private system" })).id;
    const operator = await store.createBusinessUnit({ id: "reporter", businessSystemId: system.id, name: "Report writer",
      kind: "operator", harnessRuntime: "codex", status: "ready", metadata: {} });
    await store.updateBusinessSystemMetadata(systemId, { graph: {
      nodes: [{ id: operator.id, type: "operator" }], edges: [],
      inputSchema: { required: ["due"], properties: { due: { type: "string", format: "date" } } },
    } });
    for (const role of ["foreman", "operator"] as const) {
      const profile = { role, runtime: role === "foreman" ? "claude-code" : "codex", model: "fixture", mode: "session", baseUrl: "",
        image: "fixture/" + role + "@sha256:" + "1".repeat(64) } as const;
      if (store instanceof SqliteStore) store.saveHarnessProfile({ ...profile, executionMode: "trusted_container" });
      else await store.saveHarnessProfile({ ...profile, execution_mode: "trusted_container" });
    }
    async function post(path: string, body: object) {
      const response = await app.fetch(new Request("https://factory.example" + path, {
        method: "POST", headers: { "content-type": "application/json", "A2A-Version": "1.0",
          ...(path === admin ? { authorization: "Bearer admin", "x-mao-csrf": "offline" } : { authorization: "Bearer " + delegate }) },
        body: JSON.stringify(body),
      }));
      const data = await response.json();
      expect([response.status, data.error, data.code]).toEqual([200, undefined, undefined]);
      return data;
    }
    await post(admin, { action: "configure", enabled: true, publicUrl: "https://factory.example" });
    const first = (await post(peerEndpoint, send)).result.task;
    expect(first.status.state).toBe("TASK_STATE_AUTH_REQUIRED");
    expect(await store.listBusinessRuns(systemId)).toHaveLength(0);
    expect(receipts).toHaveLength(0);
    const settings = await app.fetch(new Request("https://factory.example" + admin, { headers: { authorization: "Bearer admin" } }));
    peer = (await settings.json()).items[0].peer;
    await post(admin, { action: "approve", peer, foreman: false, operatorIds: [], systemId });
    const status = async () => (await post(peerEndpoint, { jsonrpc: "2.0", id: "status", method: "GetTask", params: { id: first.id } })).result;
    let task = await status();
    for (let n = 0; n < 120 && ["TASK_STATE_SUBMITTED", "TASK_STATE_WORKING"].includes(task.status.state); n++) {
      await new Promise(resolve => setTimeout(resolve, 75));
      task = await status();
    }
    expect(receipts).toMatchObject([
      { ok: false, error: { code: "A2A_REVIEW_REQUIRED" } },
      { ok: true, result: { recorded: true } },
      { ok: true, result: { parameters: [{ key: "due", required: true }] } },
      { ok: false, error: { code: "A2A_FOREMAN_SCOPE" } },
      { ok: true }, { ok: false, error: { code: "A2A_FOREMAN_SCOPE" } },
    ]);
    expect(task).toMatchObject({ id: first.id, status: { state: "TASK_STATE_COMPLETED", message: {
      role: "ROLE_AGENT", parts: [{ text: "Report request accepted" }],
    } } });
    expect((await post(peerEndpoint, send)).result.task).toEqual(task);
    const runs = await store.listBusinessRuns(systemId);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ id: (receipts[4].result as { id: string }).id, trigger: "foreman" });
    expect(await store.listUnitRuns(runs[0].id)).toMatchObject([{ unitId: operator.id, inputs: ["due=2026-12-07"] }]);
    expect(await store.listBusinessRuns(otherSystemId)).toHaveLength(0);
    expect(JSON.stringify(task)).not.toContain(runs[0].id);
  } finally {
    await app.shutdown();
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
}

test("both servers start one persisted business run only after the external Foreman verifies the request", { timeout: 30_000 }, async () => {
  const before = { MAO_AUTH_SCOPES_JSON: process.env.MAO_AUTH_SCOPES_JSON, MAO_CSRF_TOKEN: process.env.MAO_CSRF_TOKEN };
  try {
    process.env.MAO_AUTH_SCOPES_JSON = JSON.stringify({ admin: { role: "admin" } });
    process.env.MAO_CSRF_TOKEN = "offline";
    await delegation("sync");
    await delegation("async");
  } finally {
    for (const [key, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
