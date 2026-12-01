import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startAsyncServer } from "../src/async-server";
import { createApp, startServer } from "../src/server";
import { Context } from "../src/legacy/context";

test("bridges newly appended legacy events into the business SSE stream once", async () => {
  const root = mkdtempSync(join(process.env.TEMP ?? process.env.TMP ?? ".", "mao-legacy-sse-"));
  const dbPath = join(root, "factory.db");
  const app = createApp({ dbPath, legacyPath: dbPath, storageRoot: root, dispatchWork: false });
  const legacy = Context.open(root);
  try {
    legacy.db.exec("CREATE TABLE IF NOT EXISTS events (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT, at TEXT, kind TEXT, data TEXT, job_id TEXT, run_id TEXT)");
    legacy.db.query("INSERT INTO events (id,at,kind,data,job_id) VALUES (?,?,?,?,?)")
      .run("legacy-sse-1", new Date().toISOString(), "job.state", JSON.stringify({ to: "RUNNING" }), "job-1");
    const response = await app.fetch(new Request("http://localhost/api/v1/events?cursor=0"));
    const reader = response.body!.getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toBe(": connected\n\n");
    const chunk = new TextDecoder().decode((await reader.read()).value);
    expect(chunk).toContain("event: mao.event");
    expect(chunk).toContain('"type":"legacy.job.state"');
    expect(chunk).toContain('"source":"legacy"');
    expect(chunk).toContain('"legacy_id":"legacy-sse-1"');
    expect(chunk).toContain('"job_id":"job-1"');
    await reader.cancel();

    const bridged = app.store.eventsAfter().filter((event) => event.type === "legacy.job.state");
    expect(bridged).toHaveLength(1);
    app.store.syncLegacyEvents();
    expect(app.store.eventsAfter().filter((event) => event.type === "legacy.job.state")).toHaveLength(1);
  } finally {
    legacy.close();
    app.stop();
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  }
});

async function verifySseOverHttp(mode: "sync" | "async"): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), "mao-sse-http-"));
  const dbPath = join(root, "factory.db");
  const started = mode === "sync"
    ? startServer({ hostname: "127.0.0.1", port: 0, dbPath, legacyPath: dbPath, storageRoot: root, dispatchWork: false })
    : await startAsyncServer({ hostname: "127.0.0.1", port: 0, root, env: { MAO_STORAGE_MODE: "local", FACTORY_ROOT: root, MAO_SQLITE_DSN: "sqlite://:memory:" } });
  const store = await ("app" in started ? started.app.store : started.store);
  const abort = new AbortController();
  const connectDeadline = setTimeout(() => abort.abort(), 3_000);
  const streamDeadline = setTimeout(() => abort.abort(), 19_000);
  try {
    const replayed = await store.appendEvent("test.sse", { phase: "replayed" });
    const url = new URL("/api/v1/events?cursor=0&event_type=test.sse", started.server.url);
    const response = await fetch(url, {
      headers: { accept: "text/event-stream", "last-event-id": String(replayed.seq) },
      signal: abort.signal,
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    const reader = response.body!.getReader();
    let buffered = "";
    const decoder = new TextDecoder();
    const readFrame = async () => {
      while (!buffered.includes("\n\n")) {
        const { done, value } = await reader.read();
        if (done) throw new Error("SSE stream ended before its next frame");
        buffered += decoder.decode(value, { stream: true });
      }
      const end = buffered.indexOf("\n\n");
      const frame = buffered.slice(0, end);
      buffered = buffered.slice(end + 2);
      return frame;
    };
    expect(await readFrame()).toBe(": connected");
    clearTimeout(connectDeadline);
    expect(await readFrame()).toBe(": heartbeat");
    const published = await store.appendEvent("test.sse", { phase: "live" });
    expect(await readFrame()).toBe(`id: ${published.seq}\nevent: mao.event\ndata: {"phase":"live","type":"test.sse"}`);
    const pending = reader.read();
    await started.shutdown();
    expect(await pending).toEqual({ done: true, value: undefined });
  } finally {
    clearTimeout(connectDeadline);
    clearTimeout(streamDeadline);
    abort.abort();
    await started.shutdown();
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  }
}

for (const mode of ["sync", "async"] as const) {
  test(`${mode} SSE responds at the current cursor, sends a heartbeat and resumes the same connection`, { timeout: 22_000 }, () => verifySseOverHttp(mode));
}

test("does not duplicate bridged legacy events in web logs", async () => {
  const root = mkdtempSync(join(process.env.TEMP ?? process.env.TMP ?? ".", "mao-legacy-log-"));
  const dbPath = join(root, "factory.db");
  const app = createApp({ dbPath, legacyPath: dbPath, storageRoot: root, dispatchWork: false });
  const legacy = Context.open(root);
  try {
    legacy.db.exec("CREATE TABLE IF NOT EXISTS events (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT, at TEXT, kind TEXT, data TEXT, job_id TEXT, run_id TEXT)");
    legacy.db.query("INSERT INTO events (id,at,kind,data) VALUES (?,?,?,?)")
      .run("legacy-log-1", new Date().toISOString(), "bean.sealed", JSON.stringify({ bean: "bean-1" }));
    const response = await app.fetch(new Request("http://localhost/api/web/logs?limit=20"));
    const logs = await response.json() as Array<{ id: string; kind: string; data: { legacy_id?: string } }>;
    expect(logs.filter((event) => event.data?.legacy_id === "legacy-log-1")).toHaveLength(1);
    expect(logs.filter((event) => event.kind === "legacy.bean.sealed")).toHaveLength(1);
  } finally {
    legacy.close();
    app.stop();
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  }
});
