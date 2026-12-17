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
  } finally {
    if (prior === undefined) delete process.env.MAO_AUTH_SCOPES_JSON;
    else process.env.MAO_AUTH_SCOPES_JSON = prior;
    await app.shutdown();
    rmSync(root, { recursive: true, force: true });
  }
}

test("synchronous SQLite log pages resolve current ownership before projecting scoped events", () => scopedLogReplay("sync"));
test("asynchronous SQLite log pages resolve current ownership before projecting scoped events", () => scopedLogReplay("async"));
