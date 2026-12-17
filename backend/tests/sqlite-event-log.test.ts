import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SqliteStore } from "../src/db";
import { ManagedDatabase } from "../src/sqlite";
import { createApp } from "../src/server";
import { createAsyncApp } from "../src/async-server";
import { logEvent, sqliteLogQuery, type LogRow } from "../src/sqlite-event-log";
import { webLogCategories, webLogCategoryMatches } from "../src/web-log-category";
import { foremanDiagnosticQueries } from "../src/foreman-tool-diagnostics";

test("SQLite indexes legacy events and resolves sparse log pages without scanning unrelated history", () => {
  const db = new ManagedDatabase(":memory:");
  try {
    db.exec(`CREATE TABLE business_events(seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE,
      type TEXT NOT NULL, data TEXT NOT NULL, created_at TEXT NOT NULL);
      INSERT INTO business_events(id,type,data,created_at) VALUES
        ('legacy','business-run.completed','{"run_id":"r"}','t'),('invalid','old','{','t')`);
    const store = new SqliteStore(":memory:", ":memory:", { database: db });
    store.init();
    const owner = store.createBusinessSystem({ name: "Owner" });
    db.query("INSERT INTO business_runs(id,business_system_id,status,trigger,metadata,created_at,updated_at) VALUES ('r',?,'completed','test','{}','t','t')").run(owner.id);
    const event = store.appendEvent("project.uploaded", { binding: { businessSystemId: owner.id } });
    db.exec(`WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<10000)
      INSERT INTO business_events(seq,id,type,data,created_at)
      SELECT i+3,'unrelated-'||i,'foreman.runtime.blocked','{"inboxId":"other"}','t' FROM n`);
    const scope = { systems: [owner.id], projects: [] };
    for (const [cursor, forward] of [[undefined, false], [10004, false], [0, true]] as const) {
      const { sql, params } = sqliteLogQuery(scope, "all", 50, cursor, forward);
      const plan = db.query("EXPLAIN QUERY PLAN " + sql).all(...params).map(row => row.detail).join("\n");
      for (const key of ["system", "project", "run", "legacy_run", "inbox", "special"]) expect(plan).toContain("event_" + key + "_seq");
      expect(plan).not.toContain("SEARCH business_events USING INTEGER PRIMARY KEY");
      const ids = db.query<LogRow>(sql).all(...params).map(row => row.id);
      expect(ids).toEqual(forward ? ["legacy", event.id] : [event.id, "legacy"]);
    }
    for (const sql of Object.values(foremanDiagnosticQueries())) {
      const plan = db.query("EXPLAIN QUERY PLAN " + sql).all("t", "inbox", "inbox").map(row => row.detail).join("\n");
      expect(plan).toContain("event_diagnostic");
      expect(plan).not.toContain("SCAN business_events");
    }
    const dense = sqliteLogQuery(scope, "run", 100, undefined, false, true);
    const details = db.query("EXPLAIN QUERY PLAN " + dense.sql).all(...dense.params).map(row => row.detail).join("\n");
    expect(details).toContain("event_run_kind_seq");
    expect(details).not.toContain("TEMP B-TREE");
  } finally { db.close(); }
});

test("SQLite keeps conflicting legacy hints for the original authorization checks", () => {
  const store = new SqliteStore(":memory:", ":memory:");
  try {
    const system = store.createBusinessSystem({ name: "Granted" });
    const project = store.createIntake({ name: "Project", business_system_id: system.id, skip_default_units: true });
    const { envelope } = store.enqueueForemanTalk({ body: "Turn", metadata: { business_system_id: system.id } });
    const prior = store.latestEventSequence();
    const rows = [
      store.appendEvent("foreman.message.done", { id: envelope.id, metadata: { inbox_id: "other" } }),
      store.appendEvent("talk.message.created", { projectId: "other", metadata: { project_id: project.id } }),
      store.appendEvent("business-system.changed", { id: system.id, binding: { businessSystemId: "other" } }),
      store.appendEvent("project.updated", { project_id: project.id, projectId: "other" }),
    ];
    const query = sqliteLogQuery({ systems: [system.id], projects: [] }, "all", 10, prior, true);
    expect(store.db.query<LogRow>(query.sql).all(...query.params).map(row => row.id)).toEqual(rows.map(row => row.id));
  } finally { store.close(); }
});

test("SQLite category candidates preserve review exclusions, error fields and sequence order", () => {
  const store = new SqliteStore(":memory:", ":memory:");
  try {
    for (const [type, data] of [
      ["operator.signal.recovered", { source: "operator-binding-fault", status: "failed" }],
      ["operator.signal.recovered", { source: "harness", exitCode: 4 }],
      ["operator.fault.external_woke", { wakeReason: "deadline" }],
      ["operator.fault.external_wait_cancelled", {}], ["operator.fault.external_wait", {}],
      ["project", { state: "TIMED_OUT" }], ["talk.message.created", { status: "Error" }],
      ["secret.updated", { severity: "blocking" }], ["foreman.runtime.blocked", {}],
      ["browser.login-denied", {}], ["ingress.failure", {}], ["human-action.updated", {}],
      ["system", { exitCode: "1" }], ["artifact.created", { exitCode: 0 }], ["machine.call", { status: ["failed"] }],
    ] as const) store.appendEvent(type, data);
    const all = store.eventsAfter();
    for (const category of webLogCategories) {
      const { sql, params } = sqliteLogQuery(undefined, category, 100);
      const matches = store.db.query<LogRow>(sql).all(...params).map(logEvent).reverse().filter(e => webLogCategoryMatches(e, category));
      expect(matches).toEqual(all.filter(e => webLogCategoryMatches(e, category)));
      if (category !== "all") {
        const plan = store.db.query("EXPLAIN QUERY PLAN " + sql).all(...params).map(row => row.detail).join("\n");
        expect(plan).toContain("USING INDEX event_");
      }
    }
  } finally { store.close(); }
});

test("synchronous logs and SSE authorize system, project and run ID values across page boundaries", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-log-scope-"));
  const prior = process.env.MAO_AUTH_SCOPES_JSON;
  const app = createApp({ dbPath: ":memory:", legacyPath: ":memory:", storageRoot: root, dispatchWork: false });
  try {
    const store = app.store;
    const owner = store.createBusinessSystem({ name: "Owner" });
    const foreign = store.createBusinessSystem({ name: "Foreign" });
    const project = store.createIntake({ business_system_id: owner.id, name: "Visible" });
    const sibling = store.createIntake({ business_system_id: owner.id, name: "Sibling" });
    const run = store.createBusinessRun(owner.id)!;
    const otherRun = store.createBusinessRun(foreign.id)!;
    process.env.MAO_AUTH_SCOPES_JSON = JSON.stringify({
      whole: { role: "viewer", business_systems: [owner.id] },
      limited: { role: "viewer", projects: [project.id] },
      keys: { role: "viewer", business_systems: ["businessSystemId", "system_id"], projects: ["projectId"] },
    });
    const start = store.latestEventSequence();
    const add = (data: Record<string, string>) => store.appendEvent("artifact.created", data);
    add({ businessSystemId: foreign.id });
    add({ run_id: otherRun.id });
    const systemEvents = [add({ businessSystemId: owner.id }), add({ business_system_id: owner.id }),
      add({ systemId: owner.id }), add({ system_id: owner.id })];
    const projectEvents = [add({ projectId: project.id }), add({ project_id: project.id })];
    const wholeEvents = [...systemEvents, ...projectEvents, add({ projectId: sibling.id }),
      add({ runId: run.id }), add({ run_id: run.id }), add({ businessSystemId: owner.id, projectId: project.id })];
    add({ businessSystemId: foreign.id, projectId: project.id });
    for (let i = 0; i < 105; i++) add({ businessSystemId: foreign.id });
    const request = (token: string, path: string) => app.fetch(new Request("http://localhost" + path,
      { headers: { authorization: "Bearer " + token } }));
    for (const [token, expected] of [["whole", wholeEvents], ["limited", projectEvents], ["keys", []]] as const) {
      for (const path of ["/api/web/logs/page", "/api/web/logs?since=" + start]) {
        const response = await request(token, path);
        expect(response.status).toBe(200);
        const result = await response.json();
        const rows: { id: string; seq: number }[] = result.items ?? result;
        expect(rows.filter(row => row.seq > start).map(row => row.id)).toEqual(expected.map(row => row.id));
      }
    }
    const stream = await request("whole", "/api/v1/events?cursor=" + start);
    const reader = stream.body!.getReader();
    const decode = new TextDecoder();
    try {
      expect(decode.decode((await reader.read()).value)).toBe(": connected\n\n");
      for (const event of wholeEvents) expect(decode.decode((await reader.read()).value)).toStartWith("id: " + event.seq + "\n");
    } finally { await reader.cancel(); }
  } finally {
    if (prior === undefined) delete process.env.MAO_AUTH_SCOPES_JSON;
    else process.env.MAO_AUTH_SCOPES_JSON = prior;
    await app.shutdown();
    rmSync(root, { recursive: true, force: true });
  }
});

type Page = { items: { id: string }[]; olderCursor: string | null };
async function scopedLogReplay(mode: "sync" | "async") {
  const root = mkdtempSync(join(tmpdir(), "mao-log-page-"));
  const prior = process.env.MAO_AUTH_SCOPES_JSON;
  const app = mode === "sync"
    ? createApp({ dbPath: ":memory:", legacyPath: ":memory:", storageRoot: root, dispatchWork: false })
    : createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", MAO_SQLITE_DSN: "sqlite://:memory:" }, dispatchers: {} });
  try {
    const store = await app.store;
    const owner = await store.createBusinessSystem({ name: "Owner" });
    const other = await store.createBusinessSystem({ name: "Other" });
    const target = store instanceof SqliteStore
      ? store.createIntake({ name: "Project", business_system_id: owner.id, skip_default_units: true })
      : await store.createProject({ name: "Project", businessSystemId: owner.id });
    const turns = [];
    for (let i = 0; i < 10; i++) {
      const { envelope } = await store.enqueueForemanTalk({ body: "test", metadata: { project_id: target.id, business_system_id: owner.id } });
      turns.push(envelope.id);
    }
    const start = await store.latestEventSequence();
    const visible = [];
    for (const inboxId of turns) visible.push((await store.appendEvent("foreman.reply.delta", { inboxId, text: "ok" })).id);
    const foreign = await store.enqueueForemanTalk({ body: "other", metadata: { business_system_id: other.id } });
    for (let i = 0; i < 105; i++) await store.appendEvent("foreman.reply.delta", { inboxId: foreign.envelope.id, text: "private" });
    const shared = await store.appendEvent("project.updated", { businessSystemId: owner.id, projectId: target.id });
    const linked = await store.appendEvent("factory.link.connected", { sourceSystemId: other.id, targetSystemId: owner.id });
    const global = await store.appendEvent("foreman.plan-mode.updated", { enabled: true });
    process.env.MAO_AUTH_SCOPES_JSON = JSON.stringify({ admin: { role: "admin" }, scoped: { role: "foreman", projects: [target.id] } });
    const get = async (url: string, token = "admin") => {
      const result = await app.fetch(new Request("http://localhost" + url, { headers: { authorization: "Bearer " + token } }));
      expect(result.status).toBe(200);
      return result.json();
    };
    const scope = "&business_system_id=" + owner.id;
    const page = "/api/web/logs/page?limit=4" + scope;
    const recent: Page = await get(page);
    expect(recent.items.map(row => row.id)).toEqual([visible[9], shared.id, linked.id, global.id]);
    const older: Page = await get(page + "&cursor=" + recent.olderCursor);
    expect(older.items.map(row => row.id)).toEqual(visible.slice(5, 9));
    const incremental = "/api/web/logs?since=" + start + scope + "&project_id=" + target.id;
    const events: { id: string }[] = await get(incremental);
    expect(events.map(e => e.id)).toEqual([...visible, shared.id, global.id]);
    const granted: { id: string }[] = await get(incremental, "scoped");
    // The synchronous ACL requires the whole system for a payload with an explicit system ID.
    expect(granted.map(e => e.id)).toEqual([...visible, ...(mode === "async" ? [shared.id] : []), global.id]);
    await store.db.query("UPDATE business_talk_messages SET metadata=? WHERE id=(SELECT message_id FROM foreman_outbox WHERE id=?)")
      .run(JSON.stringify({ business_system_id: other.id }), turns[0]);
    const changed: { id: string }[] = await get(incremental);
    expect(changed.map(e => e.id)).toEqual([...visible.slice(1), shared.id, global.id]);

    const dense = [];
    for (let i = 0; i < 201; i++) dense.push(await store.appendEvent("artifact.created", { businessSystemId: owner.id }));
    const reads: string[] = [];
    const query = store.db.query;
    store.db.query = new Proxy(query, {
      apply(target, receiver, args) {
        // Webhook delivery can independently read the same table in ascending order.
        if (/\bFROM business_events\b/i.test(args[0]) && /ORDER BY (?:e\.)?seq DESC/i.test(args[0])) reads.push(args[0]);
        return Reflect.apply(target, receiver, args);
      },
    });
    try {
      const url = "/api/web/logs/page?category=run&limit=100" + scope;
      const first: Page = await get(url);
      expect(first.items.map(row => row.id)).toEqual(dense.slice(101).map(event => event.id));
      expect(first.olderCursor).toBe(String(dense[101].seq));
      expect(reads).toHaveLength(1);
      const second: Page = await get(url + "&cursor=" + first.olderCursor);
      expect(second.items.map(row => row.id)).toEqual(dense.slice(1, 101).map(event => event.id));
      expect(second.olderCursor).toBe(String(dense[1].seq));
      expect(reads).toHaveLength(2);
      expect(reads.some(sql => sql.includes("UNION"))).toBe(false);
    } finally { store.db.query = query; }
  } finally {
    if (prior === undefined) delete process.env.MAO_AUTH_SCOPES_JSON;
    else process.env.MAO_AUTH_SCOPES_JSON = prior;
    await app.shutdown();
    rmSync(root, { recursive: true, force: true });
  }
}

test("synchronous SQLite log pages resolve current ownership before projecting scoped events", () => scopedLogReplay("sync"));
test("asynchronous SQLite log pages resolve current ownership before projecting scoped events", () => scopedLogReplay("async"));
