import { expect, test } from "bun:test";
import { existsSync, writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { main } from "../src/cli";
import { ManagedDatabase } from "../src/sqlite";
import { CounterIds, FakeClock } from "../src/legacy/foundation";
import { AsyncRunRepository } from "../src/legacy/async-runs";
import { AsyncJobRepository } from "../src/legacy/async-repositories";
import { RunPlan } from "../src/legacy/runplan";
import { freezeRegistrySnapshot, loadRegistryTree, readRegistryTree } from "../src/legacy/snapshot";
import { AsyncProviderStateDatabase } from "../src/state-database";
import { BunSqliteStateProvider } from "../src/storage-bun-sql";
import { factoryStatus, remoteFactoryStatus, renderMetrics } from "../src/legacy/status";

const today = "2026-11-10T08:00:00.000Z";
const yesterday = "2026-11-09T23:59:59.000Z";
const clock = new FakeClock(new Date(today));

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "mao-status-"));
  const factory = join(root, "factory.db");
  const db = new ManagedDatabase(factory, { create: true });
  db.exec(`
    CREATE TABLE jobs (id TEXT PRIMARY KEY, state TEXT NOT NULL, cost_usd REAL NOT NULL, updated_at TEXT NOT NULL);
    CREATE TABLE runs (state TEXT NOT NULL);
    CREATE TABLE foreman_outbox (status TEXT NOT NULL);
  `);
  return { root, db, paths: { root, factory, business: factory }, close: () => { db.close(); rmSync(root, { recursive: true, force: true, maxRetries: 3 }); } };
}

async function cli(...args: string[]) {
  const log = console.log;
  const output: string[] = [];
  console.log = (...values: unknown[]) => { output.push(values.join(" ")); };
  try { return { code: await main(args), output: output.join("\n") }; }
  finally { console.log = log; }
}

test("summarizes sorted factory states and the active epoch through the CLI", async () => {
  const w = fixture();
  try {
    const add = w.db.query("INSERT INTO jobs VALUES (?, ?, 0, ?)");
    for (const [i, state] of ["PENDING", "RUNNING", "SEALED", "SEALED", "DEAD"].entries()) add.run(`job-${i}`, state, today);
    w.db.exec(`
      INSERT INTO runs VALUES ('RUNNING'), ('SUCCEEDED'), ('SUCCEEDED');
      INSERT INTO foreman_outbox VALUES ('queued'), ('done');
      CREATE TABLE epoch_pointers (name TEXT PRIMARY KEY, "commit" TEXT NOT NULL);
      INSERT INTO epoch_pointers VALUES ('active', 'active-epoch');
      CREATE TABLE business_systems (id TEXT NOT NULL);
      INSERT INTO business_systems VALUES ('one'), ('two');
    `);
    const result = await cli("--root", w.root, "--json", "status");
    const status = JSON.parse(result.output);
    expect(result.code).toBe(0);
    expect(status).toMatchObject({ jobs: { DEAD: 1, PENDING: 1, RUNNING: 1, SEALED: 2 }, runs: { RUNNING: 1, SUCCEEDED: 2 },
      wakes: { done: 1, open: 1 }, changesets: {}, epochs: { active: "active-epoch", previous: null, candidate: null },
      serve: { online: false }, supervisor: { online: false }, businessSystems: 2, foremanInbox: 1,
    });
    expect(Object.keys(status.jobs)).toEqual(["DEAD", "PENDING", "RUNNING", "SEALED"]);
  } finally { w.close(); }
});

test("orders safe mode, failed Foreman work and dead letter alerts", async () => {
  const w = fixture();
  try {
    w.db.query("INSERT INTO jobs VALUES ('job-1', 'DEAD', 0, ?)").run(today);
    w.db.exec(`
      INSERT INTO foreman_outbox VALUES ('failed');
      CREATE TABLE epoch_pointers (name TEXT PRIMARY KEY, "commit" TEXT NOT NULL);
      INSERT INTO epoch_pointers VALUES ('active', 'active-epoch');
      CREATE TABLE governance_mode (id INTEGER PRIMARY KEY, on_flag INTEGER, level INTEGER, since TEXT, until TEXT);
      INSERT INTO governance_mode VALUES (1, 1, 2, NULL, NULL);
    `);
    const result = await cli("status", "--root", w.root, "--json");
    expect(result.code).toBe(1);
    expect(JSON.parse(result.output).alerts).toEqual([
      { code: "SAFE_MODE", severity: "error", detail: { level: 2 } },
      { code: "DLQ_NONEMPTY", severity: "warning", detail: { count: 1 } },
    ]);
    expect(w.db.query<{ on_flag: number }>("SELECT on_flag FROM governance_mode").get()?.on_flag).toBe(1);
  } finally { w.close(); }
});

test("terminal Foreman history and active work are independent of human actions and health", async () => {
  const w = fixture();
  try {
    const add = w.db.query("INSERT INTO foreman_outbox VALUES (?)");
    for (const [status, count] of Object.entries({ done: 29, failed: 40, cancelled: 14 })) {
      for (let i = 0; i < count; i++) add.run(status);
    }
    const result = await cli("status", "--root", w.root);
    expect(result.code).toBe(0);
    expect(JSON.parse(result.output)).toMatchObject({ pendingActions: 0, foremanInbox: 0, wakes: { done: 29, failed: 40 }, ok: true, alerts: [] });
    add.run("claimed");
    expect(factoryStatus(w.paths, clock).status).toMatchObject({ pendingActions: 0, foremanInbox: 1, ok: true });
    writeFileSync(join(w.root, "factory.json"), JSON.stringify({ serve: {} }));
    const down = await cli("status", "--root", w.root);
    expect(down.code).toBe(1);
    expect(JSON.parse(down.output).alerts).toEqual([{ code: "SERVE_DOWN", severity: "error", detail: {} }]);
  } finally { w.close(); }
});

function seedActions(db: ManagedDatabase) {
  db.exec(`CREATE TABLE human_action_cards (kind TEXT, status TEXT, payload TEXT);
    INSERT INTO human_action_cards VALUES ('question','open','{}'),('question','claimed','{}'),
      ('question','answered','{}'),('question','cancelled','{}'),('secret_request','open','{"request_id":"covered"}');
    CREATE TABLE secret_requests (id TEXT, status TEXT);
    INSERT INTO secret_requests VALUES ('covered','requested'),('standalone','requested'),('configured','available');`);
}

test("reads status without governance and leaves an uninitialized root untouched", async () => {
  const w = fixture();
  try {
    w.db.query("INSERT INTO jobs VALUES ('job-1', 'DEAD', 0, ?)").run(today);
    const local = await cli("status", "--root", w.root);
    expect(local.code).toBe(0);
    expect(JSON.parse(local.output)).toMatchObject({ jobs: { DEAD: 1 }, epochs: null, safe_mode: null });
    const uninitialized = join(w.root, "uninitialized");
    const empty = await cli("status", "--root", uninitialized);
    expect(JSON.parse(empty.output)).toMatchObject({ jobs: {}, runs: {}, businessSystems: 0 });
    expect(existsSync(uninitialized)).toBe(false);
  } finally { w.close(); }
});

test("reads the configured factory and business databases without creating fallback files", async () => {
  const w = fixture();
  const business = join(w.root, "business.db");
  const db = new ManagedDatabase(business, { create: true });
  try {
    w.db.query("INSERT INTO jobs VALUES ('job-factory', 'SEALED', 0, ?)").run(today);
    db.exec(`CREATE TABLE business_systems (id TEXT NOT NULL);
      INSERT INTO business_systems VALUES ('one');
      CREATE TABLE foreman_outbox (status TEXT NOT NULL);
      INSERT INTO foreman_outbox VALUES ('queued'), ('claimed'), ('done');`);
    seedActions(db);
    const health = factoryStatus({ ...w.paths, business }, clock).status;
    expect(health.pendingActions).toBe(4);
    db.exec("UPDATE human_action_cards SET status='cancelled'; UPDATE secret_requests SET status='available'");
    expect(factoryStatus({ ...w.paths, business }, clock).status.pendingActions).toBe(0);
    expect(health).toMatchObject({ jobs: { SEALED: 1 }, businessSystems: 1, foremanInbox: 2, wakes: { open: 1, taken: 1, done: 1 } });
    const missing = join(w.root, "missing", "business.db");
    expect(factoryStatus({ ...w.paths, business: missing }, clock).status.businessSystems).toBe(0);
    expect(existsSync(missing)).toBe(false);
  } finally { db.close(); w.close(); }
});

test("counts UTC model, transcript and Foreman spend once", () => {
  const w = fixture();
  try {
    w.db.exec(`
      CREATE TABLE model_usage (job_id TEXT, at TEXT, cost_usd REAL);
      CREATE TABLE foreman_sessions (id TEXT, state TEXT, started_at TEXT, cost_usd REAL);
    `);
    const add = w.db.query("INSERT INTO jobs VALUES (?, 'SEALED', ?, ?)");
    add.run("model", 0.5, today); add.run("old-model", 1, yesterday);
    add.run("transcript", 0.25, today); add.run("old-transcript", 0.75, yesterday);
    const usage = w.db.query("INSERT INTO model_usage VALUES (?, ?, ?)");
    usage.run("model", today, 0.5); usage.run("old-model", yesterday, 1); usage.run("foreman", today, 0.4);
    const session = w.db.query("INSERT INTO foreman_sessions VALUES (?, 'ok', ?, ?)");
    session.run("foreman", today, 0.4); session.run("old-foreman", yesterday, 2);
    const result = factoryStatus(w.paths, clock);
    expect(result.status.spend).toEqual({ today_usd: 1.15, foreman_today_usd: 0.4 });
    expect(result.spendTotal).toEqual({ foreman: 2.4, model: 1.5, transcript: 1 });
  } finally { w.close(); }
});

test("emits the documented Prometheus families with sorted and escaped sample labels", async () => {
  const w = fixture();
  try {
    const job = w.db.query("INSERT INTO jobs VALUES (?, ?, 0, ?)");
    for (const [i, state] of ["SEALED", "DEAD", "SEALED", "PENDING"].entries()) job.run(`job-${i}`, state, today);
    w.db.query("INSERT INTO runs VALUES (?)").run('quote"\\line\nsecond');
    const result = await cli("metrics", "--root", w.root);
    expect(result.code).toBe(0);
    const lines = result.output.split("\n");
    const families = ["mao_up", "mao_jobs", "mao_runs", "mao_changesets", "mao_wakes", "mao_safe_mode", "mao_spend_usd_total", "mao_foreman_sessions_total", "mao_alerts"];
    for (const prefix of ["# HELP ", "# TYPE "]) expect(lines.filter((line) => line.startsWith(prefix)).map((line) => line.split(" ")[2])).toEqual(families);
    expect(lines.filter((line) => line.startsWith("mao_up"))).toEqual(['mao_up{component="serve"} 0', 'mao_up{component="supervisor"} 0']);
    expect(lines.filter((line) => line.startsWith("mao_jobs"))).toEqual(['mao_jobs{state="DEAD"} 1', 'mao_jobs{state="PENDING"} 1', 'mao_jobs{state="SEALED"} 2']);
    expect(lines).toContain('mao_runs{state="quote\\"\\\\line\\nsecond"} 1');
    expect(lines).toContain('mao_alerts{code="DLQ_NONEMPTY"} 1');
  } finally { w.close(); }
});

test("remote status reads shared aggregates in one SELECT and preserves spending and alerts", async () => {
  const w = fixture();
  try {
    w.db.query("INSERT INTO jobs VALUES ('job-1', 'DEAD', 0.25, ?)").run(today);
    w.db.exec(`
      INSERT INTO runs VALUES ('RUNNING');
      INSERT INTO foreman_outbox VALUES ('queued'), ('claimed'), ('failed');
      CREATE TABLE epoch_pointers (name TEXT PRIMARY KEY, "commit" TEXT NOT NULL);
      INSERT INTO epoch_pointers VALUES ('active', 'active-epoch');
      CREATE TABLE governance_mode (id INTEGER PRIMARY KEY, on_flag INTEGER, level INTEGER, since TEXT, until TEXT);
      INSERT INTO governance_mode VALUES (1, 1, 2, NULL, NULL);
      CREATE TABLE business_systems (id TEXT NOT NULL);
      INSERT INTO business_systems VALUES ('fixture-system');
      CREATE TABLE business_events (type TEXT NOT NULL);
      INSERT INTO business_events VALUES ('foreman.session.started');
      CREATE TABLE model_usage (job_id TEXT, at TEXT, cost_usd REAL);
      CREATE TABLE foreman_sessions (id TEXT, state TEXT, started_at TEXT, cost_usd REAL);
    `);
    w.db.query("INSERT INTO model_usage VALUES ('job-1', ?, 0.4), ('session', ?, 0.5)").run(today, today);
    w.db.query("INSERT INTO foreman_sessions VALUES ('session', 'ok', ?, 0.5)").run(today);

    seedActions(w.db);
    for (const kind of ["postgres", "mysql"] as const) {
      const calls: string[] = [];
      const remote = await remoteFactoryStatus(w.root, {
        kind,
        async query<T>(sql: string, params: readonly unknown[] = []): Promise<T[]> {
          calls.push(sql);
          if (sql.includes("information_schema.columns")) {
            return w.db.query<T>(`SELECT entry.name AS table_name, item.name AS column_name
              FROM sqlite_schema AS entry JOIN pragma_table_info(entry.name) AS item WHERE entry.type='table'`).all();
          }
          return w.db.query<T>(sql).all(...params);
        },
      }, clock);
      const local = factoryStatus(w.paths, clock);
      expect(remote).toEqual(local);
      expect(remote.status).toMatchObject({ pendingActions: 4, foremanInbox: 2, businessSystems: 1, spend: { today_usd: 0.9, foreman_today_usd: 0.5 } });
      expect(renderMetrics(remote)).toContain('mao_foreman_sessions_total{state="started"} 1');
      expect(calls).toHaveLength(2);
      expect(calls.every((sql) => /^SELECT\b/.test(sql))).toBe(true);
    }
  } finally { w.close(); }
});

test("station metrics use distinct scoped Run samples and persisted Gate history", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-station-metrics-"));
  const database = AsyncProviderStateDatabase.from(new BunSqliteStateProvider({ dsn: `sqlite://${join(root, "factory.db")}` }));
  const clock = new FakeClock(new Date(today));
  const ids = new CounterIds();
  try {
    const runs = await AsyncRunRepository.open(database, clock, ids);
    const jobs = await AsyncJobRepository.open(database, clock, ids);
    const station = "Station:upper@1";
    const epoch = "a".repeat(40);
    const tree = await readRegistryTree(resolve("tests/fixtures/registry-m2"));
    const stored = freezeRegistrySnapshot(loadRegistryTree(tree), tree.digest);
    await database.exec('CREATE TABLE epoch_pointers (name TEXT PRIMARY KEY,"commit" TEXT NOT NULL)');
    await database.query('INSERT INTO epoch_pointers VALUES (?,?)').run("active", epoch);
    await database.exec("CREATE TABLE registry_snapshots (epoch TEXT PRIMARY KEY,tree_digest TEXT NOT NULL,payload TEXT NOT NULL,payload_digest TEXT NOT NULL)");
    await database.query("INSERT INTO registry_snapshots VALUES (?,?,?,?)").run(epoch, stored.tree_digest, stored.payload, stored.payload_digest);
    const plan = (...stations: string[]) => new RunPlan({
      line: "Line:fixture@1", epoch, inputs: {}, inputRequires: {}, budgetCapUsd: 10, budgetItems: [], outputs: {}, keep: [],
      nodes: stations.map((station, index) => ({ id: `node-${index}`, kind: "station", step: `step-${index}`, station,
        role: "worker", params: {}, templated: [], inputs: [], deps: [], budgetUsd: 0, implicit: false, resolution: null })),
    });
    const jobAtGate = async () => {
      const job = await jobs.create({ station, epoch, inputs: {}, params: {} });
      await jobs.transition(job.id, "PROVISIONING");
      await jobs.transition(job.id, "RUNNING");
      await jobs.transition(job.id, "GATING");
      return job;
    };
    const success = await runs.create(plan(station, station), { inputs: {} });
    await runs.transition(success.id, "RUNNING");
    const retried = await jobAtGate();
    await runs.submitNode(success.id, "node-0", { jobId: retried.id });
    await jobs.transition(retried.id, "REJECTED", { error: { code: "GATE_REJECTED" } });
    await jobs.transition(retried.id, "PENDING");
    await jobs.transition(retried.id, "PROVISIONING");
    await jobs.transition(retried.id, "RUNNING");
    await jobs.transition(retried.id, "GATING");
    const sealed = await jobs.transition(retried.id, "SEALED", { costUsd: 0.75 });
    await runs.settleNode(success.id, "node-0", sealed);
    await runs.completeCachedNode(success.id, "node-1", {}, sealed);
    await runs.transition(success.id, "SUCCEEDED");
    const cancelled = await runs.create(plan(station), { inputs: {} });
    await runs.transition(cancelled.id, "CANCELLING");
    await runs.transition(cancelled.id, "CANCELLED");
    const invalid = await runs.create(plan(station), { inputs: {} });
    await runs.transition(invalid.id, "RUNNING");
    const malformedPlan = await jobAtGate();
    await runs.submitNode(invalid.id, "node-0", { jobId: malformedPlan.id });
    await jobs.transition(malformedPlan.id, "REJECTED", { error: { code: "PLAN_INVALID" } });
    await runs.transition(invalid.id, "FAILING");
    await runs.transition(invalid.id, "FAILED");
    const otherVersion = await runs.create(plan("Station:upper@2"), { inputs: {} });
    await runs.transition(otherVersion.id, "CANCELLING");
    await runs.transition(otherVersion.id, "CANCELLED");
    await runs.create(plan(station), { inputs: {} });
    clock.advance(60);
    const upperBound = await runs.create(plan(station), { inputs: {} });
    await runs.transition(upperBound.id, "CANCELLING");
    await runs.transition(upperBound.id, "CANCELLED");
    const watermark = await database.query<{ seq: number }>("SELECT MAX(seq) AS seq FROM events").get();
    const query = async (selected: string, metric: string, ...flags: string[]) => {
      const result = await cli("metrics", "station", selected, metric, "--root", root, ...flags);
      expect(result.code).toBe(0);
      return JSON.parse(result.output);
    };
    const window = ["--since", "2026-11-10T09:00:00+01:00", "--until", "2026-11-10T08:01:00Z"];
    const common = { station, sample_count: 3, since: today, until: "2026-11-10T08:01:00.000Z",
      run_ids: [success.id, cancelled.id, invalid.id].sort(), as_of_seq: Number(watermark?.seq) };
    expect(await query("upper@1", "success_rate", ...window)).toEqual({ ...common, metric: "success_rate", value: 1 / 3 });
    expect(await query(station, "gate_reject_rate", ...window)).toEqual({ ...common, metric: "gate_reject_rate", value: 1 / 3 });
    expect(await query(station, "cost_per_run_usd", ...window)).toEqual({ ...common, metric: "cost_per_run_usd", value: 0.25 });
    expect(await query(station, "success_rate")).toMatchObject({ since: null, until: null, sample_count: 4,
      run_ids: [...common.run_ids, upperBound.id].sort() });
    expect(await query(station, "success_rate", "--until", today)).toMatchObject({ sample_count: 0, value: null, run_ids: [] });
    expect((await cli("metrics", "station", "upper@2", "success_rate", "--root", root)).code).toBe(1);
  } finally {
    await database.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  }
});
