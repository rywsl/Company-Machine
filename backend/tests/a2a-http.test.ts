import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { A2ADirectory } from "../../shared/a2a";
import { createAsyncApp } from "../src/async-server";
import { SqliteStore } from "../src/db";
import type { OfficialSpawn } from "../src/harness";
import { request as mailboxRequest } from "../src/legacy/factoryctl";
import { createApp } from "../src/server";

const admin = "/api/v1/a2a/connections";
const discovery = "/.well-known/agent-card.json";
const target = "/api/v1/a2a/foreman";
const known = "one".repeat(12), guest = "two".repeat(12), denied = "three".repeat(8);
const card = {
  name: "Fixture agent", description: "Offline test", version: "1",
  skills: [{ id: "answer", name: "Answer", description: "Answer questions", tags: ["text"] }],
  supportedInterfaces: [{ protocolBinding: "JSONRPC", protocolVersion: "1.0", url: "https://peer.example/rpc" }],
};
const { supportedInterfaces: [binding], ...summary } = card;
const add = { action: "add", card: { ...summary, ...binding, endpoint: binding.url },
  receiveToken: known, sendToken: "outbound".repeat(6), foreman: true, operatorIds: [] };
const configure = { action: "configure", enabled: true, publicUrl: "https://factory.example" };
const intro = { metadata: { agentCard: card } };
const message = { messageId: "m-1", role: "ROLE_USER", parts: [{ text: "First request" }] };
const configuration = { returnImmediately: true };
const send = (overrides: object = {}) => ({ jsonrpc: "2.0", id: "rpc", method: "SendMessage",
  params: { message, configuration, ...overrides } });
const get = (id: string) => ({ jsonrpc: "2.0", id: "rpc", method: "GetTask", params: { id } });

function client(fetch: (request: Request) => Response | Promise<Response>) {
  const request = (path: string, token?: string, body?: object, version: string | null = "1.0") => fetch(new Request("https://factory.example" + path, {
    method: body ? "POST" : "GET",
    headers: { "Content-Type": "application/json", ...(version !== null && { "A2A-Version": version }),
      ...(token && { authorization: "Bearer " + token }),
      ...(["admin", "worker", "viewer", "foreman"].includes(token ?? "") && { "x-mao-csrf": "test-csrf" }) },
    body: body && JSON.stringify(body),
  }));
  const settings = async (input?: object): Promise<A2ADirectory> => {
    const response = await request(admin, "admin", input);
    const value = await response.json();
    expect([response.status, value.code]).toEqual([200, undefined]);
    return value;
  };
  const rpc = async (token: string, body: object) => {
    const response = await request(target, token, body);
    expect(response.status).toBe(200);
    const value = await response.json();
    expect(value).toMatchObject({ jsonrpc: "2.0", id: "rpc" });
    return value;
  };
  const completion = async (id: string) => {
    for (let retry = 0; retry < 100; retry++) {
      const response = await request(target, guest, get(id));
      const { result } = await response.json();
      if (!["TASK_STATE_SUBMITTED", "TASK_STATE_WORKING"].includes(result?.status.state)) return result;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    throw new Error("Timed out waiting for offline Foreman");
  };
  return { request, settings, rpc, completion };
}

type Fixture = ReturnType<typeof client> & {
  calls: string[];
  receipts: unknown[];
  rememberPeer: (peer: string) => void;
  queued: () => Promise<number>;
};

async function bothServers(work: (fixture: Fixture) => Promise<void>) {
  const { MAO_AUTH_SCOPES_JSON, MAO_CSRF_TOKEN } = process.env;
  try {
    process.env.MAO_AUTH_SCOPES_JSON = JSON.stringify({ admin: { role: "admin" }, worker: { role: "operator" },
      viewer: { role: "viewer" }, foreman: { role: "foreman" }, ["control".repeat(7)]: { role: "admin" } });
    process.env.MAO_CSRF_TOKEN = "test-csrf";
    for (const mode of ["sync", "async"]) {
      const root = mkdtempSync(join(tmpdir(), "mao-a2a-http-"));
      const calls: string[] = [], receipts: unknown[] = [];
      let peer = "";
      const spawn: OfficialSpawn = async (argv, options) => {
        const index = calls.push(argv.at(-1)!);
        const ctl = options.foremanMailbox!;
        const review = await mailboxRequest("a2a.review", { peer, verdict: "positive", reason: "Verified fixture" }, { ctl, timeoutMs: 3000 });
        const outside = await mailboxRequest("a2a.list", {}, { ctl, timeoutMs: 3000 });
        receipts.push({ review, outside });
        const answer = "Reply " + index;
        const output = JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: answer }] } }) + "\n"
          + JSON.stringify({ type: "result", result: answer, session_id: "fixture-session" }) + "\n";
        return { stdout: new Blob([output]).stream(), exited: Promise.resolve(0), kill() {} };
      };
      const app = mode === "sync"
        ? createApp({ storageRoot: root, dbPath: ":memory:", legacyPath: ":memory:", foreman: { spawn },
          runtime: { health: async () => ({ available: true, platform: "linux", executable: "fixture", machine: null, rootless: true }) } })
        : createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", MAO_SQLITE_DSN: "sqlite://:memory:" },
          ensureRuntime: async () => {}, spawn });
      try {
        const store = await app.store;
        const image = "fixture/foreman@sha256:" + "1".repeat(64);
        const profile = { role: "foreman", runtime: "claude-code", model: "fixture", mode: "session", baseUrl: "", image } as const;
        if (store instanceof SqliteStore) store.saveHarnessProfile({ ...profile, executionMode: "trusted_container" });
        else await store.saveHarnessProfile({ ...profile, execution_mode: "trusted_container" });
        await work({ ...client(app.fetch), calls, receipts, rememberPeer: value => { peer = value; },
          queued: async () => (await store.db.query("SELECT id FROM foreman_outbox").all()).length });
      } finally {
        await app.shutdown();
        await rm(root, { recursive: true, force: true, maxRetries: 5 });
      }
    }
  } finally {
    if (MAO_AUTH_SCOPES_JSON === undefined) delete process.env.MAO_AUTH_SCOPES_JSON;
    else process.env.MAO_AUTH_SCOPES_JSON = MAO_AUTH_SCOPES_JSON;
    if (MAO_CSRF_TOKEN === undefined) delete process.env.MAO_CSRF_TOKEN;
    else process.env.MAO_CSRF_TOKEN = MAO_CSRF_TOKEN;
  }
}

test("both servers restrict A2A administration and publish only the Foreman without callbacks", { timeout: 20000 }, () =>
  bothServers(async ({ request, settings, rpc, calls, queued }) => {
    expect((await request(discovery)).status).toBe(404);
    for (const actor of ["worker", "viewer", "foreman"]) {
      expect((await request(admin, actor)).status).toBe(403);
      expect((await request(admin, actor, configure)).status).toBe(403);
      expect((await request("/api/v1/a2a/preview", actor, {})).status).toBe(403);
    }
    expect((await request(admin, known)).status).toBe(401);
    expect((await settings()).items).toHaveLength(0);
    await settings(configure);
    const published = await (await request(discovery)).json();
    expect(published.supportedInterfaces).toEqual([{ protocolBinding: "JSONRPC", protocolVersion: "1.0", url: configure.publicUrl + target }]);
    expect(published.skills.map((item: { id: string }) => item.id)).toEqual(["mao.foreman"]);
    expect(published.capabilities.pushNotifications).toBe(false);
    expect(JSON.stringify(published).toLowerCase()).not.toContain("operator");
    const reserved = "control".repeat(7);
    expect((await request(target, reserved, send(intro))).status).toBe(401);
    expect((await request(admin, "admin", { ...add, sendToken: reserved })).status).toBe(400);
    expect((await request(admin, "admin", { ...add, receiveToken: reserved })).status).toBe(400);
    const result = await settings(add);
    expect(result.items).toHaveLength(1);
    expect(result.items[0]).toMatchObject({ status: "connected", foreman: true, inbound: true, hasSendToken: true });
    expect(JSON.stringify(result)).not.toContain(known);
    expect(JSON.stringify(result)).not.toContain(add.sendToken);
    expect((await request(admin, "admin", add)).status).toBe(400);
    expect((await request(target, undefined, send())).status).toBe(401);
    expect((await request(target, guest, send())).status).toBe(401);
    expect((await request(target, add.sendToken, send(intro))).status).toBe(401);
    expect((await request("/api/v1/a2a/operator", known, send())).status).not.toBe(200);
    expect((await request(target + "?operatorId=operator", known, send())).status).toBe(404);
    for (const version of [null, "", "0.3", "2.0"]) {
      expect(await (await request(target, known, send(), version)).json()).toMatchObject({error:{code:-32009}});
    }
    expect(await (await request(target + "?A2A-Version=1.0", known, get("unknown"), null)).json()).toMatchObject({error:{code:-32001}});
    expect(await (await request(target + "?A2A-Version=0.3", known, send())).json()).toMatchObject({error:{code:-32009}});
    for (const override of [{ target: "operator" }, { message: { ...message, role: "ROLE_AGENT" } },
      { message: { ...message, metadata: { operatorId: "operator" } } }, { metadata: { target: "operator" } }]) {
      expect((await rpc(known, send(override))).error.code).toBe(-32602);
    }
    expect((await rpc(known, send({ configuration: { ...configuration, pushNotificationConfig: { url: "https://peer.example/notify" } } }))).error.code).toBe(-32003);
    expect((await rpc(known, { ...send(), method: "CreateTaskPushNotificationConfig" })).error.code).toBe(-32601);
    await settings({ ...configure, enabled: false });
    expect((await request(discovery)).status).toBe(404);
    expect((await request(target, guest, send(intro))).status).toBe(401);
    expect((await rpc(known, get("not-created"))).error.code).toBe(-32001);
    expect(await queued()).toBe(0);
    expect(calls).toHaveLength(0);
  }));

test("both servers hold A2A introductions for approval and deliver each Foreman reply only to its authorized peer", { timeout: 30000 }, () =>
  bothServers(async ({ request, settings, rpc, completion, calls, receipts, queued, rememberPeer }) => {
    await settings(configure);
    await settings(add);
    const rejected = (await rpc(denied, send(intro))).result.task;
    const [applicant] = (await settings()).items;
    await settings({ action: "reject", peer: applicant.peer });
    expect((await rpc(denied, get(rejected.id))).result.status.state).toBe("TASK_STATE_REJECTED");
    expect((await request(target, denied, send(intro))).status).toBe(401);
    const first = (await rpc(guest, send(intro))).result.task;
    expect(first.status.state).toBe("TASK_STATE_AUTH_REQUIRED");
    expect((await rpc(guest, send(intro))).result.task).toEqual(first);
    expect((await rpc(guest, send({ message: { ...message, messageId: "another" } }))).error.code).toBe(-32004);
    const pending = (await settings()).items.filter(item => item.status === "pending");
    expect(pending).toHaveLength(1);
    expect(pending[0].firstMessage).toBe("First request");
    expect(await queued()).toBe(0);
    expect(calls).toHaveLength(0);
    const peer = pending[0].peer;
    rememberPeer(peer);
    const approve = { action: "approve", peer, foreman: false, operatorIds: [] };
    await settings(approve);
    expect((await request(admin, "admin", approve)).status).toBe(409);
    const completed = await completion(first.id);
    expect(completed).toMatchObject({ id: first.id, status: { state: "TASK_STATE_COMPLETED", message: {
      role: "ROLE_AGENT", taskId: first.id, contextId: completed.contextId, parts: [{ text: "Reply 1" }],
    } } });
    expect(calls[0]).toContain("First request");
    expect(calls[0]).not.toContain(guest);
    expect(receipts[0]).toMatchObject({ review: { ok: true }, outside: { ok: false, error: { code: "A2A_FOREMAN_SCOPE" } } });
    expect((await rpc(guest, send(intro))).result.task).toEqual(completed);
    expect((await rpc(guest, send({configuration: {returnImmediately:false}}))).result.task).toEqual(completed);
    expect((await rpc(known, get(first.id))).error.code).toBe(-32001);
    expect(await queued()).toBe(1);
    const follow = { ...message, messageId: "m-2", contextId: completed.contextId, parts: [{ text: "Next request" }] };
    expect((await rpc(guest, send({ message: { ...follow, taskId: first.id } }))).error.code).toBe(-32004);
    expect((await rpc(known, send({ message: follow }))).error.code).toBe(-32001);
    const next = (await rpc(guest, send({ message: follow }))).result.task;
    expect(next.id).not.toBe(first.id);
    const second = await completion(next.id);
    expect(second).toMatchObject({ id: next.id, contextId: completed.contextId, status: {
      state: "TASK_STATE_COMPLETED", message: { parts: [{ text: "Reply 2" }] },
    } });
    expect((await rpc(known, get(next.id))).error.code).toBe(-32001);
    expect((await rpc(guest, send({ message: { ...follow, messageId: "m-3", taskId: next.id } }))).error.code).toBe(-32004);
    expect((await rpc(guest, send({ message: { ...follow, parts: [{ text: "changed" }] } }))).error.code).toBe(-32602);
    expect((await settings()).items.find(item => item.peer === peer)).toMatchObject({ received: 2,
      reviews: [{ verdict: "positive" }, { verdict: "positive" }] });
    await settings({ action: "revoke", peer });
    expect((await request(target, guest, get(first.id))).status).toBe(401);
    expect((await request(target, guest, send(intro))).status).toBe(401);
    expect(calls).toHaveLength(2);
    expect(await queued()).toBe(2);
  }));
