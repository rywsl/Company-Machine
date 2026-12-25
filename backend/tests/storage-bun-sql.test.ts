import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { BunMysqlStateProvider, BunPostgresStateProvider, BunSqliteStateProvider, type BunSqlClient } from "../src/storage-bun-sql";
import { AsyncProviderStateDatabase } from "../src/state-database";
import { closeAsyncStorage, createAsyncStorageProviders } from "../src/storage-factory";
import { AsyncRunRepository } from "../src/legacy/async-runs";
import { AsyncWarehouse } from "../src/legacy/async-warehouse";
import { CounterIds, FakeClock } from "../src/legacy/foundation";
import { AsyncBusinessStore } from "../src/async-db";

class FakeSql implements BunSqlClient {
  readonly options = { max: 4, idleTimeout: 30_000 };
  readonly queries: Array<{ sql: string; params: readonly unknown[] }> = [];
  begins = 0;
  closed = 0;
  async unsafe<T = Record<string, unknown>>(sql: string, params: readonly unknown[] = []): Promise<T[]> {
    this.queries.push({ sql, params });
    if (/^SELECT 1$/i.test(sql.trim())) return [{ value: 1 }] as T[];
    if (/^SELECT version FROM schema_migrations$/i.test(sql.trim())) return [];
    return [] as T[];
  }
  async begin<T>(work: (transaction: BunSqlClient) => Promise<T> | T): Promise<T> {
    this.begins += 1;
    return work(this);
  }
  async close(): Promise<void> { this.closed += 1; }
}

test("Bun PostgreSQL provider translates placeholders and uses a pooled transaction client", async () => {
  const fake = new FakeSql();
  const provider = new BunPostgresStateProvider({ dsn: "postgres://user:password@db.example/factory", client: fake });
  try {
    expect(await provider.query("SELECT '?' AS literal, ? AS value -- ?\n/* ? */", [7])).toEqual([]);
    await provider.transaction(async (transaction) => {
      await transaction.execute("INSERT INTO events(value) VALUES (?)", ["event"]);
    });
    expect(fake.begins).toBe(1);
    expect(fake.queries.map(({ sql }) => sql)).toEqual([
      "SELECT '?' AS literal, $1 AS value -- ?\n/* ? */",
      "INSERT INTO events(value) VALUES ($1)",
    ]);
    expect(fake.queries[0]?.params).toEqual([7]);
    expect((await provider.status()).available).toBe(true);
  } finally {
    await provider.close();
    await provider.close();
  }
  expect(fake.closed).toBe(1);
});

test("Bun SQL provider errors redact credentials and SQL literals", async () => {
  class FailingSql extends FakeSql {
    override async unsafe<T = Record<string, unknown>>(): Promise<T[]> {
      throw new Error("postgres://user:password@db/factory SELECT 'secret-value' token=super-secret Bearer bearer-secret");
    }
  }
  const provider = new BunPostgresStateProvider({ dsn: "postgres://user:password@db.example/factory", client: new FailingSql() });
  try { await provider.query("SELECT ?", ["secret-value"]); }
  catch (error) {
    const text = JSON.stringify(error);
    expect(text).not.toContain("password");
    expect(text).not.toContain("secret-value");
    expect(text).not.toContain("super-secret");
    expect(text).not.toContain("bearer-secret");
  } finally { await provider.close(); }
});

test("Bun SQL provider preserves transaction callback errors and redacts transaction SQL errors", async () => {
  class FailingSql extends FakeSql {
    override async unsafe<T = Record<string, unknown>>(): Promise<T[]> {
      throw new Error("postgres://user:password@db/factory SELECT 'secret-value' token=super-secret");
    }
  }
  const failing = new BunPostgresStateProvider({ dsn: "postgres://user:password@db.example/factory", client: new FailingSql() });
  try {
    await expect(failing.transaction(async (transaction) => transaction.query("SELECT ?", ["secret-value"])))
      .rejects.toMatchObject({ code: "PROVIDER_UNAVAILABLE" });
  } finally { await failing.close(); }

  const fake = new FakeSql();
  const provider = new BunPostgresStateProvider({ dsn: "postgres://user:password@db.example/factory", client: fake });
  try {
    await expect(provider.transaction(async () => { throw new Error("domain callback failure"); }))
      .rejects.toThrow("domain callback failure");
  } finally { await provider.close(); }
});

test("Bun MySQL provider keeps question-mark placeholders and performs idempotent migrations", async () => {
  const fake = new FakeSql();
  const provider = new BunMysqlStateProvider({ dsn: "mysql://user:password@db.example/factory", client: fake });
  try {
    await provider.migrate(["CREATE TABLE IF NOT EXISTS migration_probe (id INTEGER PRIMARY KEY)"]);
    expect(fake.begins).toBe(1);
    expect(fake.queries.map(({ sql }) => sql)).toEqual([
      "CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY)",
      "SELECT version FROM schema_migrations",
      "CREATE TABLE IF NOT EXISTS migration_probe (id INTEGER PRIMARY KEY)",
      "INSERT IGNORE INTO schema_migrations(version) VALUES (?)",
    ]);
  } finally { await provider.close(); }
});

test("Bun MySQL provider reports affected rows for guarded writes inside and outside transactions", async () => {
  class MysqlMutationSql extends FakeSql {
    override async unsafe<T = Record<string, unknown>>(_sql: string, params: readonly unknown[] = []): Promise<T[]> {
      return Object.assign([] as T[], { count: 0, affectedRows: params[0] === "claimed" ? 1 : 0 });
    }
  }
  const provider = new BunMysqlStateProvider({ dsn: "mysql://user:password@db.example/factory", client: new MysqlMutationSql() });
  try {
    const update = "UPDATE jobs SET state='running' WHERE state=?";
    expect((await provider.execute(update, ["claimed"])).changes).toBe(1);
    await provider.transaction(async (transaction) => {
      expect((await transaction.execute(update, ["claimed"])).changes).toBe(1);
      expect((await transaction.execute(update, ["stale"])).changes).toBe(0);
    });
  } finally { await provider.close(); }
});

test("Bun MySQL provider quotes reserved trigger identifiers without changing literals or comments", async () => {
  const fake = new FakeSql();
  const provider = new BunMysqlStateProvider({ dsn: "mysql://user:password@db.example/factory", client: fake });
  try {
    await provider.query("SELECT trigger, 'trigger' AS literal -- trigger\nFROM business_runs /* trigger */ WHERE id=? # trigger\n", ["run-1"]);
    expect(fake.queries.at(-1)?.sql).toBe("SELECT `trigger`, 'trigger' AS literal -- trigger\nFROM business_runs /* trigger */ WHERE id=? # trigger\n");
    expect(fake.queries.at(-1)?.params).toEqual(["run-1"]);
    await provider.execute("CREATE TRIGGER audit_trigger AFTER INSERT ON business_runs FOR EACH ROW SET @seen=1");
    expect(fake.queries.at(-1)?.sql).toContain("CREATE TRIGGER audit_trigger");
    await provider.query("SELECT signal.id AS grant, system.id FROM operator_foreman_signals signal JOIN business_systems AS system ON system.id=signal.business_system_id");
    expect(fake.queries.at(-1)?.sql).toBe("SELECT `signal`.id AS `grant`, `system`.id FROM operator_foreman_signals `signal` JOIN business_systems AS `system` ON `system`.id=`signal`.business_system_id");
  } finally { await provider.close(); }
});

test("Bun MySQL provider quotes reserved label columns without changing DDL keywords", async () => {
  const fake = new FakeSql();
  const provider = new BunMysqlStateProvider({ dsn: "mysql://user:password@localhost/db", client: fake });
  await provider.execute("CREATE TABLE bean_labels (bean_id TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, set_by TEXT NOT NULL, at TEXT NOT NULL, PRIMARY KEY(bean_id,key))");
  expect(fake.queries.at(-1)?.sql).toContain("`key` TEXT NOT NULL");
  expect(fake.queries.at(-1)?.sql).toContain("`value` TEXT NOT NULL");
  expect(fake.queries.at(-1)?.sql).toContain("`at` TEXT NOT NULL");
  expect(fake.queries.at(-1)?.sql).toContain("PRIMARY KEY(bean_id,`key`)");
});

test("fresh MySQL async Run and Warehouse schemas bound indexed identifiers", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-mysql-index-schema-"));
  const fake = new FakeSql();
  const provider = new BunMysqlStateProvider({ dsn: "mysql://user:password@localhost/db", client: fake });
  const database = AsyncProviderStateDatabase.from(provider);
  const clock = new FakeClock();
  const ids = new CounterIds();
  try {
    await AsyncRunRepository.open(database, clock, ids);
    await AsyncWarehouse.open(root, database, clock, ids);
    const schema = (table: string) => fake.queries.find(({ sql }) => sql.startsWith("CREATE TABLE IF NOT EXISTS " + table + " ("))?.sql;
    for (const table of ["run_nodes", "run_node_jobs", "run_plan_attachments", "events"]) {
      expect(schema(table)).toContain("run_id VARCHAR(255)");
    }
    expect(schema("bean_labels")).toContain("PRIMARY KEY(bean_id,`key`)");
    expect(schema("bean_labels")).toContain("`key` VARCHAR(255) NOT NULL");
  } finally {
    await database.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("Bun MySQL provider translates quoted commit identifiers", async () => {
  const fake = new FakeSql();
  const provider = new BunMysqlStateProvider({ dsn: "mysql://user:password@db.example/factory", client: fake });
  try {
    await provider.query('SELECT "commit" FROM epochs WHERE "commit"=?', ["abc"]);
    expect(fake.queries.at(-1)?.sql).toBe("SELECT `commit` FROM epochs WHERE `commit`=?");
  } finally { await provider.close(); }
});

test("Bun SQL provider fails closed when DSN is absent or malformed", () => {
  expect(() => new BunPostgresStateProvider({ env: {} })).toThrow(/not configured/);
  expect(() => new BunMysqlStateProvider({ dsn: "postgres://wrong" })).toThrow(/DSN is invalid/);
});

test("Bun SQL constructor receives pool settings without exposing the DSN to callers", async () => {
  const fake = new FakeSql();
  let observed: { dsn: string; options: Record<string, unknown> } | undefined;
  const provider = new BunPostgresStateProvider({
    dsn: "postgres://user:password@db.example/factory",
    max: 5,
    idleTimeout: 30,
    connectionTimeout: 2,
    maxLifetime: 600,
    prepare: false,
    sqlFactory: (dsn, options) => { observed = { dsn, options }; return fake; },
  });
  expect(observed).toEqual({
    dsn: "postgres://user:password@db.example/factory",
    options: { max: 5, idleTimeout: 30, connectionTimeout: 2, maxLifetime: 600, prepare: false },
  });
  await provider.close();
});

test("async state database preserves provider transactions without exposing a sync adapter", async () => {
  const fake = new FakeSql();
  const provider = new BunPostgresStateProvider({ dsn: "postgres://user:password@db.example/factory", client: fake });
  const database = AsyncProviderStateDatabase.from(provider);
  try {
    expect(await database.query("SELECT 1").get()).toEqual({ value: 1 });
    await database.transaction(async (transaction) => {
      await transaction.query("SELECT 1").all();
      await transaction.query("INSERT INTO events(value) VALUES (?)").run("in transaction");
    });
    expect(fake.begins).toBe(1);
    expect(fake.queries.map(({ sql }) => sql)).toEqual([
      "SELECT 1",
      "SELECT 1",
      "INSERT INTO events(value) VALUES ($1)",
    ]);
  } finally { await database.close(); }
});

test("async state database flattens nested repository transactions", async () => {
  const fake = new FakeSql();
  const provider = new BunPostgresStateProvider({ dsn: "postgres://user:password@db.example/factory", client: fake });
  const database = AsyncProviderStateDatabase.from(provider);
  try {
    await database.transaction(async (outer) => {
      await outer.query("INSERT INTO events(value) VALUES (?)").run("outer");
      await outer.transaction(async (inner) => {
        await inner.query("INSERT INTO events(value) VALUES (?)").run("inner");
      });
    });
    expect(fake.begins).toBe(1);
    expect(fake.queries.map(({ sql }) => sql)).toEqual([
      "INSERT INTO events(value) VALUES ($1)",
      "INSERT INTO events(value) VALUES ($1)",
    ]);
  } finally { await database.close(); }
});

test("Bun SQLite provider uses the Promise-only SQL boundary and idempotent migrations", async () => {
  const provider = new BunSqliteStateProvider({ dsn: "sqlite://:memory:" });
  try {
    await provider.migrate([
      "CREATE TABLE IF NOT EXISTS async_probe (id INTEGER PRIMARY KEY, value TEXT)",
      "INSERT INTO async_probe(id, value) VALUES (?, 'ready')",
    ]);
    await provider.migrate([
      "CREATE TABLE IF NOT EXISTS async_probe (id INTEGER PRIMARY KEY, value TEXT)",
      "INSERT INTO async_probe(id, value) VALUES (?, 'ready')",
    ]);
    expect(await provider.query<{ id: number; value: string }>("SELECT id, value FROM async_probe")).toEqual([{ id: 1, value: "ready" }]);
    expect((await provider.status()).available).toBe(true);
  } finally { await provider.close(); }
});

test("async SQLite waits for an external writer without replaying the transaction callback", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-writer-"));
  const path = join(root, "state.db");
  const provider = new BunSqliteStateProvider({ dsn: "sqlite://" + path });
  const writer = Bun.spawn([process.execPath, "--no-env-file", "-e", `
    import { Database } from "bun:sqlite";
    const db = new Database(process.argv[1]);
    db.exec("CREATE TABLE attempts(id INTEGER PRIMARY KEY); BEGIN IMMEDIATE; INSERT INTO attempts VALUES(1)");
    console.log("locked");
    await Bun.sleep(350);
    db.exec("COMMIT");
    db.close();
  `, path], { stdout: "pipe", stderr: "inherit" });
  try {
    expect(new TextDecoder().decode((await writer.stdout.getReader().read()).value).trim()).toBe("locked");
    let calls = 0;
    await provider.transaction(async tx => {
      calls++;
      await tx.execute("INSERT INTO attempts VALUES(2)");
    });
    expect(calls).toBe(1);
    expect(await writer.exited).toBe(0);
    expect(await provider.query("SELECT id FROM attempts ORDER BY id")).toEqual([{ id: 1 }, { id: 2 }]);
    expect((await provider.query<{ timeout: number }>("PRAGMA busy_timeout"))[0].timeout).toBe(0);
  } finally {
    await writer.exited;
    await provider.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("Bun SQLite upgrades mixed conversion rows and installs fault indexes on reopen", async () => {
  const provider = new BunSqliteStateProvider({ dsn: "sqlite://:memory:" });
  const store = await AsyncBusinessStore.open(AsyncProviderStateDatabase.from(provider), { uuid: () => "z" });
  try {
    const input = { businessSystemId: "system", kind: "review", summary: "review", inputs: [], outputs: [], status: "planned" as const, metadata: {} };
    await store.createBusinessConversion(input);
    await provider.execute(`INSERT INTO business_conversions(id,business_system_id,kind,summary,status,inputs,outputs,created_at,updated_at)
      SELECT 'a',business_system_id,kind,summary,status,inputs,outputs,created_at,updated_at FROM business_conversions WHERE id='z'`);
    await provider.execute("CREATE INDEX IF NOT EXISTS unit_runs_unfinished ON unit_runs(run_id,status)");
    await store.init();
    await store.init();
    expect((await store.createBusinessConversion(input)).id).toBe("a");
    expect(await store.listBusinessConversions("system")).toHaveLength(1);
    const indexes = (await provider.query<{ name: string }>("SELECT name FROM sqlite_schema WHERE type='index'")).map(row => row.name);
    expect(indexes).not.toContain("unit_runs_unfinished");
    for (const name of ["unit_runs_run", "operator_fault_attempt", "human_action_cards_correlation", "human_action_cards_source",
      "operator_foreman_signals_inbox"]) expect(indexes).toContain(name);
  } finally { await store.close(); }
});

test("SQLite conversion indexes tolerate concurrent initialization on one file", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-concurrent-conversions-"));
  const dsn = "sqlite://" + join(root, "state.db");
  const databases = [0, 1].map(() => AsyncProviderStateDatabase.from(new BunSqliteStateProvider({ dsn })));
  try {
    const open = async () => {
      const results = await Promise.allSettled(databases.map(db => AsyncBusinessStore.open(db)));
      for (const result of results) if (result.status === "rejected") throw result.reason;
    };
    await open();
    const first = databases[0]!;
    await first.exec("INSERT INTO business_conversions(id,business_system_id,kind,summary,status,inputs,outputs,created_at,updated_at) VALUES ('a','sys','k','test','planned','[]','[]','t','t'),('b','sys','k','test','planned','[]','[]','t','t')");
    await open();
    expect(await first.query("SELECT id,length(identity_digest) AS size FROM business_conversions").all()).toEqual([{ id: "a", size: 64 }]);
  } finally {
    await Promise.all(databases.map(db => db.close()));
    rmSync(root, { recursive: true, force: true });
  }
});

test("Bun SQLite provider derives a local DSN without reading remote SQL configuration", async () => {
  const provider = new BunSqliteStateProvider({ env: { FACTORY_DB_PATH: ":memory:", MAO_POSTGRES_DSN: "postgres://ignored" } });
  try {
    await provider.execute("CREATE TABLE local_only (id INTEGER)");
    expect((await provider.query("SELECT 1")).length).toBe(1);
  } finally { await provider.close(); }
});

test("async storage factory selects Bun.SQL for every SQL mode", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-async-provider-"));
  try {
    const local = createAsyncStorageProviders({ root, env: { MAO_STORAGE_MODE: "local", FACTORY_ROOT: root, MAO_POSTGRES_DSN: "postgres://ignored" } });
    expect(local.state.constructor.name).toBe("BunSqliteStateProvider");
    await closeAsyncStorage(local);

    const postgres = createAsyncStorageProviders({
      env: { MAO_STORAGE_MODE: "production", MAO_STATE_PROVIDER: "postgres", MAO_BLOB_PROVIDER: "local", MAO_SECRET_PROVIDER: "local", MAO_POSTGRES_DSN: "postgres://user:password@db.example/factory", FACTORY_ROOT: root },
      state: new BunPostgresStateProvider({ dsn: "postgres://user:password@db.example/factory", client: new FakeSql() }),
    });
    expect(postgres.state.constructor.name).toBe("BunPostgresStateProvider");
    await closeAsyncStorage(postgres);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("async storage factory cannot regress to synchronous CLI SQL", async () => {
  const source = await Bun.file(join(import.meta.dir, "..", "src", "storage-factory.ts")).text();
  const start = source.indexOf("export function createAsyncStorageProviders");
  const end = source.indexOf("export function storageStatus", start);
  expect(start).toBeGreaterThanOrEqual(0);
  expect(end).toBeGreaterThan(start);
  const factory = source.slice(start, end);
  expect(factory).not.toMatch(/\bPostgresStateProvider\b/);
  expect(factory).not.toMatch(/\bMysqlStateProvider\b/);
  expect(factory).not.toContain("spawnSync");
  expect(factory).not.toContain("ProviderStateDatabase");
});

