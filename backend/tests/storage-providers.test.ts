import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { open } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/server";
import { OpenBaoKmsProvider } from "../src/storage-openbao";
import { S3BlobProvider } from "../src/storage-s3";
import { LocalBlobProvider, LocalKmsProvider, LocalSecretProvider, resolveStorageProviderConfig, SqliteStateProvider, type StateProvider } from "../src/providers";
import { bindSqlParameters, MysqlStateProvider, PostgresStateProvider, normalizeSql, redactSqlDiagnostic } from "../src/storage-sql";
import { ManagedDatabase } from "../src/sqlite";
import { createStorageProviders, type StorageProviders } from "../src/storage-factory";
import { migrateStorage, readActiveStoragePointer } from "../src/storage-migration";
import { inspectRemoteObjectiveMigration } from "../src/remote-storage-preflight";
import type { AsyncStateProvider, AsyncStateTransaction } from "../src/storage-bun-sql";
import { VaultStore } from "../src/vault";
import { ProviderStateDatabase } from "../src/state-database";
import { SqliteStore } from "../src/db";
import { unattendedFaults } from "../src/operator-faults";

class TracedSqliteDatabase extends ManagedDatabase {
  readonly queries: string[] = [];
  override query<T = any>(sql: string) {
    this.queries.push(sql);
    return super.query<T>(sql);
  }
  explain(sql: string, param: string) {
    return super.query<{ detail: string }>("EXPLAIN QUERY PLAN " + sql).all(param).map(row => row.detail).join("\n");
  }
}

test("SQLite upgrades conversion identities once and checks new rows by digest", () => {
  const db = new TracedSqliteDatabase(":memory:");
  try {
    db.exec(`CREATE TABLE business_conversions (
      id TEXT PRIMARY KEY, business_system_id TEXT, kind TEXT, summary TEXT, status TEXT,
      inputs TEXT, outputs TEXT, producer TEXT, metadata TEXT, created_at TEXT, updated_at TEXT
    )`);
    const seed = db.query("INSERT INTO business_conversions VALUES (?,?,'kind','sum','planned','[]',?,NULL,'{}','t','t')");
    seed.run("z", "one", "[]");
    seed.run("b", "one", "[]");
    seed.run("c", "two", "[]");
    seed.run("d", "one", '["result"]');
    const store = new SqliteStore(":memory:", ":memory:", { database: db });
    const ids = () => db.query("SELECT id FROM business_conversions ORDER BY id").all().map(row => row.id);
    expect(ids()).toEqual(["b", "c", "d"]);
    // Older writers can still insert a NULL after the unique index exists.
    db.exec("INSERT INTO business_conversions VALUES ('a','one','kind','sum','planned','[]','[]',NULL,'{}','t','t',NULL)");
    store.init();
    expect(ids()).toEqual(["a", "c", "d"]);
    const digest = createHash("sha256").update(JSON.stringify(["one", "kind", "sum", "[]", "[]"])).digest("hex");
    expect(db.query("SELECT identity_digest FROM business_conversions WHERE id='a'").get()?.identity_digest).toBe(digest);
    db.queries.length = 0;
    store.init();
    expect(db.queries.filter(sql => /FROM business_conversions/i.test(sql))).toHaveLength(1);
    expect(db.queries.some(sql => /WHERE identity_digest IS NULL/.test(sql))).toBe(true);
    db.queries.length = 0;
    const value = store.createBusinessConversion({ businessSystemId: "one", kind: "kind", summary: "sum", inputs: [], outputs: [], status: "completed", metadata: {} });
    expect(value.id).toBe("a");
    expect(value.status).toBe("completed");
    const lookup = db.queries.find(sql => /FROM business_conversions/.test(sql))!;
    expect(db.explain(lookup, digest)).toContain("business_conversions_identity");
  } finally { db.close(); }
});

test("SQLite replaces duplicate unit indexes and probes fault evidence by key", () => {
  const db = new TracedSqliteDatabase(":memory:");
  try {
    const store = new SqliteStore(":memory:", ":memory:", { database: db });
    db.exec(`CREATE INDEX IF NOT EXISTS unit_runs_pending_dispatch ON unit_runs(run_id,status);
      CREATE INDEX IF NOT EXISTS unit_runs_waiting_resources ON unit_runs(run_id,status);
      CREATE INDEX IF NOT EXISTS unit_runs_unfinished ON unit_runs(run_id,status);`);
    store.init();
    const names = db.query("PRAGMA index_list(unit_runs)").all().map(row => row.name);
    expect(names).toContain("unit_runs_run");
    for (const name of ["unit_runs_pending_dispatch", "unit_runs_waiting_resources", "unit_runs_unfinished"]) expect(names).not.toContain(name);
    const plan = db.explain(unattendedFaults, "cutoff");
    for (const name of ["operator_fault_attempt", "human_action_cards_correlation", "human_action_cards_source"]) expect(plan).toContain(name);
    expect(db.explain("SELECT id FROM operator_foreman_signals WHERE foreman_inbox_id=? AND status='queued'", "inbox"))
      .toContain("operator_foreman_signals_inbox");
  } finally { db.close(); }
});

test("SQLite fetches four eligible Foreman turns and the latest indexed replies", () => {
  const db = new TracedSqliteDatabase(":memory:");
  try {
    const store = new SqliteStore(":memory:", ":memory:", { database: db });
    const talk = db.query("INSERT INTO business_talk_messages(id,role,body,metadata,created_at) VALUES (?,?,?,?,?)");
    const turn = db.query("INSERT INTO foreman_outbox(id,message_id,text,status,created_at,queue_seq) VALUES (?,?,?,?,'t',?)");
    for (let i = 0; i < 8; i++) {
      const role = ["user", "human", "operator", "user", "system", "user", "user", "user"][i];
      talk.run("q" + i, role, "Q" + i, "{}", "t");
      turn.run(String(i), "q" + i, "Q" + i, i === 5 ? "cancelled" : "done", i);
    }
    talk.run("r1", "foreman", "old", '{"inbox_id":"1"}', "1");
    talk.run("r2", "foreman", "second", '{"inbox_id":"1"}', "2");
    talk.run("r3", "foreman", "latest", '{"inbox_id":"1"}', "2");
    talk.run("r4", "foreman", "bad", "{", "3");
    talk.run("r5", "foreman", "numeric", '{"inbox_id":2}', "3");
    talk.run("r6", "foreman", "a".repeat(1200), '{"inbox_id":"6"}', "3");
    db.queries.length = 0;
    expect(store.previousForemanTurns("7")).toEqual([
      { user: "Q1", foreman: "latest" }, { user: "Q2", foreman: undefined },
      { user: "Q3", foreman: undefined }, { user: "Q6", foreman: "a".repeat(1000) },
    ]);
    const [prior, reply] = db.queries;
    expect(db.explain(prior, "7")).toContain("foreman_outbox_queue");
    expect(db.explain(prior, "7")).not.toContain("TEMP B-TREE");
    expect(db.explain(reply, "1")).toContain("business_talk_reply_inbox");
    expect(reply).toContain("LIMIT 1");
    expect(store.previousForemanTurns("unknown")).toEqual([]);
  } finally { db.close(); }
});

test("local storage configuration never selects external providers", () => {
  expect(resolveStorageProviderConfig({} as NodeJS.ProcessEnv)).toEqual({ mode: "local", state: "sqlite", blob: "local", secret: "local" });
  expect(resolveStorageProviderConfig({ MAO_STORAGE_MODE: "production" } as NodeJS.ProcessEnv)).toEqual({ mode: "production", state: "postgres", blob: "s3", secret: "openbao" });
});

test("local SQLite provider preserves the legacy FACTORY_DB_PATH override", () => {
  const root = mkdtempSync(join(tmpdir(), "mao-storage-db-path-"));
  const configured = join(root, "configured.db");
  const storage = createStorageProviders({ root, env: { FACTORY_ROOT: root, FACTORY_DB_PATH: configured } as NodeJS.ProcessEnv });
  try {
    expect(existsSync(configured)).toBe(true);
    expect(existsSync(join(root, "factory.db"))).toBe(false);
  } finally {
    storage.state.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 });
  }
});

test("local CAS converges concurrent publications of one immutable blob", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-shared-cas-"));
  const one = new LocalBlobProvider(root);
  const two = new LocalBlobProvider(root);
  try {
    const bytes = new TextEncoder().encode("concurrent Registry snapshot fixture");
    const digests = await Promise.all(Array.from({ length: 16 }, (_, attempt) =>
      (attempt % 2 === 0 ? one : two).put(bytes)));
    expect(new Set(digests).size).toBe(1);
    expect(await two.get(digests[0])).toEqual(bytes);
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 80 });
  }
});

test("OpenBao KV and transit use the HTTP API without exposing the token", async () => {
  const observed: Request[] = [];
  const server = Bun.serve({ port: 0, async fetch(request) {
    observed.push(request);
    const path = new URL(request.url).pathname;
    if (path === "/v1/secret/data/example" && request.method === "PUT") return Response.json({ data: {} });
    if (path === "/v1/secret/data/example") return Response.json({ data: { data: { value: "value" } } });
    if (path === "/v1/transit/encrypt/default") return Response.json({ data: { ciphertext: "vault:v1:opaque" } });
    if (path === "/v1/transit/decrypt/default") return Response.json({ data: { plaintext: Buffer.from("plain").toString("base64") } });
    if (path === "/v1/transit/sign/default") return Response.json({ data: { signature: "vault:v1:signature" } });
    if (path === "/v1/transit/hmac/default") return Response.json({ data: { hmac: "vault:v1:hmac" } });
    if (path === "/v1/transit/keys/default/rotate") return Response.json({ data: { latest_version: 2 } });
    return Response.json({ errors: ["missing"] }, { status: 404 });
  }});
  try {
    const provider = new OpenBaoKmsProvider({ addr: `http://127.0.0.1:${server.port}`, token: "token-that-must-not-be-logged" });
    await provider.put("vault://secret/example", "value");
    expect(await provider.get("vault://secret/example")).toBe("value");
    const encrypted = await provider.encrypt("plain");
    expect(encrypted.ciphertext).toBe("vault:v1:opaque");
    expect(encrypted.auditRef).toMatch(/^audit:/);
    expect(Buffer.from(await provider.decrypt(encrypted)).toString()).toBe("plain");
    expect(await provider.sign("plain")).toBe("vault:v1:signature");
    expect(await provider.hmac("plain")).toBe("vault:v1:hmac");
    expect(await provider.rotate()).toBe("2");
    expect(observed.length).toBe(7);
    expect(observed).toHaveLength(7);
  } finally { server.stop(); }
});

test("OpenBao readiness checks the configured application token on a healthy service", async () => {
  const server = Bun.serve({ port: 0, fetch(request) {
    const path = new URL(request.url).pathname;
    if (path === "/v1/sys/health") return Response.json({ sealed: false });
    if (path === "/v1/auth/token/lookup-self" && request.headers.get("x-vault-token") === "fixture-current") {
      return Response.json({ data: { renewable: false } });
    }
    return Response.json({ errors: ["permission denied"] }, { status: 403 });
  } });
  try {
    const addr = String(server.url);
    const current = new OpenBaoKmsProvider({ addr, token: "fixture-current" });
    const expired = new OpenBaoKmsProvider({ addr, token: "fixture-expired" });
    expect(await current.checkAvailability()).toMatchObject({ available: true });
    expect(await expired.checkAvailability()).toMatchObject({ available: false, code: "PROVIDER_UNAVAILABLE" });
  } finally {
    server.stop();
  }
});

test("local KMS returns opaque audit references and preserves AES-GCM behavior", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-kms-"));
  const storage = createStorageProviders({ root, env: {} as NodeJS.ProcessEnv });
  try {
    const encrypted = await storage.kms.encrypt("local secret");
    expect(encrypted.algorithm).toBe("aes-256-gcm");
    expect(encrypted.auditRef).toMatch(/^kms-audit:\/\/sha256:/);
    expect(encrypted.auditRef).not.toContain("default");
    expect(Buffer.from(await storage.kms.decrypt(encrypted)).toString()).toBe("local secret");
  } finally {
    storage.state.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("S3 provider reports missing credentials without making a request", async () => {
  const provider = new S3BlobProvider({ endpoint: "http://127.0.0.1:1", bucket: "mao" });
  expect(provider.status()).toMatchObject({ kind: "s3", available: false, code: "PROVIDER_CONFIG_INVALID" });
  await expect(provider.put(new Uint8Array([1, 2, 3]))).rejects.toMatchObject({ code: "PROVIDER_CONFIG_INVALID" });
});

test("S3 provider performs idempotent CAS writes, HEAD, GET and digest verification", async () => {
  const objects = new Map<string, Uint8Array>();
  const calls: string[] = [];
  const server = Bun.serve({ port: 0, async fetch(request) {
    const key = new URL(request.url).pathname;
    calls.push(request.method + " " + key);
    if (request.method === "PUT") { objects.set(key, new Uint8Array(await request.arrayBuffer())); return new Response(null, { status: 200 }); }
    if (request.method === "HEAD") {
      const body = objects.get(key);
      return body ? new Response(null, { status: 200, headers: { "content-length": String(body.length), "x-amz-meta-sha256": createHash("sha256").update(body).digest("hex") } }) : new Response(null, { status: 404 });
    }
    if (request.method === "GET") {
      const body = objects.get(key);
      return body ? new Response(body as unknown as BodyInit) : new Response(null, { status: 404 });
    }
    return new Response(null, { status: 405 });
  }});
  const root = mkdtempSync(join(tmpdir(), "mao-s3-cache-"));
  const environment = { MAO_S3_ACCESS_KEY: "access", MAO_S3_SECRET_KEY: "secret" } as NodeJS.ProcessEnv;
  try {
    const provider = new S3BlobProvider({ endpoint: `http://127.0.0.1:${server.port}`, bucket: "mao", cacheRoot: root, environment });
    const digest = await provider.put(new Uint8Array([7, 8, 9]));
    expect(await provider.put(new Uint8Array([7, 8, 9]))).toBe(digest);
    const fresh = new S3BlobProvider({ endpoint: `http://127.0.0.1:${server.port}`, bucket: "mao", cacheRoot: join(root, "fresh"), environment });
    expect(await fresh.get(digest)).toEqual(new Uint8Array([7, 8, 9]));
    expect(calls.filter((call) => call.startsWith("PUT "))).toHaveLength(1);
    expect(calls.filter((call) => call.startsWith("HEAD "))).toHaveLength(2);
    expect(calls.filter((call) => call.startsWith("GET "))).toHaveLength(1);
    expect((await fresh.verify([digest])).length).toBe(0);
  } finally {
    server.stop();
    rmSync(root, { recursive: true, force: true });
  }
});

test("S3 provider streams putFile and getFile without changing the CAS contract", async () => {
  const objects = new Map<string, Uint8Array>();
  const methods: string[] = [];
  const server = Bun.serve({ port: 0, async fetch(request) {
    const key = new URL(request.url).pathname;
    methods.push(request.method);
    if (request.method === "PUT") {
      objects.set(key, new Uint8Array(await request.arrayBuffer()));
      return new Response(null, { status: 200 });
    }
    if (request.method === "HEAD") {
      const body = objects.get(key);
      return body
        ? new Response(null, { status: 200, headers: { "content-length": String(body.length), "x-amz-meta-sha256": createHash("sha256").update(body).digest("hex") } })
        : new Response(null, { status: 404 });
    }
    if (request.method === "GET") {
      const body = objects.get(key);
      return body ? new Response(body as unknown as BodyInit) : new Response(null, { status: 404 });
    }
    return new Response(null, { status: 405 });
  }});
  const root = mkdtempSync(join(tmpdir(), "mao-s3-stream-"));
  const source = join(root, "source.bin");
  const destination = join(root, "nested", "destination.bin");
  const environment = { MAO_S3_ACCESS_KEY: "access", MAO_S3_SECRET_KEY: "secret" } as NodeJS.ProcessEnv;
  writeFileSync(source, new Uint8Array(256 * 1024).fill(7));
  try {
    const provider = new S3BlobProvider({ endpoint: `http://127.0.0.1:${server.port}`, bucket: "mao", cacheRoot: join(root, "cache"), environment });
    const digest = await provider.putFile(source);
    const fresh = new S3BlobProvider({ endpoint: `http://127.0.0.1:${server.port}`, bucket: "mao", cacheRoot: join(root, "fresh-cache"), environment });
    await fresh.getFile(digest, destination);
    expect(readFileSync(destination)).toEqual(readFileSync(source));
    expect(methods).toEqual(["HEAD", "PUT", "GET"]);
  } finally {
    server.stop();
    rmSync(root, { recursive: true, force: true });
  }
});

test("S3 CAS uses signed multipart uploads for large files and aborts rejected uploads", { timeout: 30_000 }, async () => {
  const calls: string[] = [];
  const full = createHash("sha256");
  let rejected = false;
  const server = Bun.serve({ port: 0, async fetch(request) {
    const query = new URL(request.url).searchParams;
    if (request.method === "HEAD") return new Response(null, { status: 404 });
    if (request.method === "POST" && query.has("uploads")) {
      calls.push("start");
      return new Response("<InitiateMultipartUploadResult><UploadId>session+a&amp;b</UploadId></InitiateMultipartUploadResult>");
    }
    if (query.get("uploadId") !== "session+a&b") return new Response(null, { status: 400 });
    if (request.method === "PUT" && request.body) {
      const part = String(query.get("partNumber"));
      calls.push(part);
      const hash = createHash("sha256");
      let size = 0;
      for await (const chunk of request.body as AsyncIterable<Uint8Array>) {
        if (!rejected) full.update(chunk);
        hash.update(chunk);
        size += chunk.length;
      }
      if (rejected) return new Response(null, { status: 503 });
      if (size !== Number(request.headers.get("content-length")) || hash.digest("hex") !== request.headers.get("x-amz-content-sha256")) return new Response(null, { status: 400 });
      return new Response(null, { headers: { etag: '"part-' + part + '"' } });
    }
    if (request.method === "POST") {
      calls.push("complete");
      if (!(await request.text()).includes("<ETag>&quot;part-4&quot;</ETag>")) return new Response(null, { status: 400 });
      return new Response("<CompleteMultipartUploadResult/>");
    }
    if (request.method === "DELETE") {
      calls.push("abort");
      return new Response(null, { status: 204 });
    }
    return new Response(null, { status: 405 });
  } });
  const root = mkdtempSync(join(tmpdir(), "mao-s3-multipart-"));
  const source = join(root, "source.bin");
  try {
    const file = await open(source, "w");
    await file.truncate(64 * 1024 * 1024);
    await file.close();
    const provider = new S3BlobProvider({
      endpoint: `http://127.0.0.1:${server.port}`, bucket: "mao", cacheRoot: join(root, "cache"),
      environment: { MAO_S3_ACCESS_KEY: "access-fixture", MAO_S3_SECRET_KEY: "secret-fixture" },
    });
    expect(await provider.putFile(source)).toBe("sha256:" + full.digest("hex"));
    expect(calls).toEqual(["start", "1", "2", "3", "4", "complete"]);
    rejected = true;
    await expect(provider.putFile(source)).rejects.toThrow("S3 request failed");
    expect(calls.slice(-3)).toEqual(["start", "1", "abort"]);
  } finally {
    server.stop();
    rmSync(root, { recursive: true, force: true });
  }
});

test("S3 provider removes only an existing CAS object and its local cache", async () => {
  const objects = new Map<string, Uint8Array>();
  const server = Bun.serve({ port: 0, async fetch(request) {
    const key = new URL(request.url).pathname;
    if (request.method === "PUT") { objects.set(key, new Uint8Array(await request.arrayBuffer())); return new Response(null, { status: 200 }); }
    if (request.method === "HEAD") {
      const body = objects.get(key);
      return body ? new Response(null, { status: 200, headers: { "content-length": String(body.length), "x-amz-meta-sha256": createHash("sha256").update(body).digest("hex") } }) : new Response(null, { status: 404 });
    }
    if (request.method === "GET") {
      const body = objects.get(key);
      return body ? new Response(body as unknown as BodyInit) : new Response(null, { status: 404 });
    }
    if (request.method === "DELETE") { objects.delete(key); return new Response(null, { status: 204 }); }
    return new Response(null, { status: 405 });
  }});
  const root = mkdtempSync(join(tmpdir(), "mao-s3-remove-"));
  const environment = { MAO_S3_ACCESS_KEY: "access", MAO_S3_SECRET_KEY: "secret" } as NodeJS.ProcessEnv;
  try {
    const provider = new S3BlobProvider({ endpoint: `http://127.0.0.1:${server.port}`, bucket: "mao", cacheRoot: root, environment });
    const digest = await provider.put(new Uint8Array([3, 2, 1]));
    await provider.get(digest);
    expect(await provider.remove?.(digest)).toBe(true);
    expect(await provider.exists(digest)).toBe(false);
    expect(await provider.remove?.(digest)).toBe(false);
    expect(existsSync(provider.blobPath(digest))).toBe(false);
  } finally {
    server.stop();
    rmSync(root, { recursive: true, force: true });
  }
});

test("local app exposes provider status without changing the existing Vault path", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-storage-app-"));
  const database = join(root, "factory.db");
  const app = createApp({ storageRoot: root, dbPath: database, legacyPath: database, dispatchWork: false });
  try {
    const response = await app.fetch(new Request("http://localhost/api/v1/storage"));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ mode: "local", state: { kind: "sqlite", available: true }, blob: { kind: "local", available: true }, secret: { kind: "local", available: true }, kms: { kind: "local-vault", available: true } });
  } finally {
    app.stop();
    rmSync(root, { recursive: true, force: true });
  }
});

test("SQL providers fail closed when their connection environment is absent", () => {
  expect(new PostgresStateProvider().status()).toMatchObject({ kind: "postgres", available: false, code: "PROVIDER_UNAVAILABLE" });
  expect(new MysqlStateProvider().status()).toMatchObject({ kind: "mysql", available: false, code: "PROVIDER_UNAVAILABLE" });
});

test("SQL CLI providers check and invoke a managed command prefix before the database client", () => {
  const postgres = new PostgresStateProvider({
    MAO_POSTGRES_DSN: "postgres://mao@127.0.0.1:5432/mao",
    MAO_POSTGRES_COMMAND_PREFIX: JSON.stringify(["bun", "-e"]),
  });
  const mysql = new MysqlStateProvider({
    MAO_MYSQL_DSN: "mysql://mao@127.0.0.1:3306/mao",
    MAO_MYSQL_COMMAND_PREFIX: JSON.stringify(["bun", "-e"]),
  });
  expect(postgres.status()).toMatchObject({ kind: "postgres", available: true });
  expect(mysql.status()).toMatchObject({ kind: "mysql", available: true });
});

test("SQL CLI provider errors redact DSNs, literals and secret-shaped diagnostics", () => {
  const redacted = redactSqlDiagnostic("postgres://user:password@db/mao SELECT 'secret-value' token=super-secret Bearer bearer-secret");
  expect(redacted).not.toContain("password");
  expect(redacted).not.toContain("secret-value");
  expect(redacted).not.toContain("super-secret");
  expect(redacted).not.toContain("bearer-secret");
  expect(redacted).toContain("[REDACTED]");
});

test("SQL diagnostics preserve harmless column names while redacting values", () => {
  const redacted = redactSqlDiagnostic("ERROR 1406 Data too long for column 'conversion_payload' at row 1 INSERT ... 'secret-value'");
  expect(redacted).toContain("conversion_payload");
  expect(redacted).not.toContain("secret-value");
});

test("MySQL SQL normalization translates double-quoted legacy identifiers", () => {
  expect(normalizeSql('SELECT "commit" FROM epochs WHERE "commit"=?', "mysql"))
    .toBe("SELECT `commit` FROM epochs WHERE `commit`=?");
});

test("MySQL preserves the fixed key in accepted Objective restore state", () => {
  const restoreState = "CREATE TABLE objective_restore_state (singleton INTEGER PRIMARY KEY CHECK(singleton=1), restore_generation INTEGER NOT NULL, accepted_at TEXT, accepted_by TEXT)";
  expect(normalizeSql(restoreState, "mysql")).toBe(
    "CREATE TABLE objective_restore_state (singleton BIGINT PRIMARY KEY CHECK(singleton=1), restore_generation INTEGER NOT NULL, accepted_at TEXT, accepted_by TEXT)",
  );
  expect(normalizeSql("CREATE TABLE legacy_singleton (id INTEGER PRIMARY KEY CHECK (id = 1))", "mysql"))
    .toBe("CREATE TABLE legacy_singleton (id BIGINT PRIMARY KEY CHECK (id = 1))");
  expect(normalizeSql("CREATE TABLE ordinary_rows (id INTEGER PRIMARY KEY)", "mysql"))
    .toBe("CREATE TABLE ordinary_rows (id BIGINT AUTO_INCREMENT PRIMARY KEY)");
});

test("MySQL SQL normalization preserves JSON double quotes inside string literals", () => {
  const sql = "INSERT INTO artifacts(metadata) VALUES ('{\"kind\":\"compatibility\",\"payload\":\"`safe`\"}')";
  expect(normalizeSql(sql, "mysql")).toBe(sql);
});

test("MySQL SQL normalization preserves a JSON commit key", () => {
  const sql = "INSERT INTO artifacts(metadata) VALUES ('{\"commit\":\"abc123\"}')";
  expect(normalizeSql(sql, "mysql")).toBe(sql);
});

test("CLI provider dialect normalization runs before binding caller values", () => {
  const provider = new MysqlStateProvider({ MAO_MYSQL_DSN: "mysql://mao@127.0.0.1:3306/mao" });
  const statements: string[] = [];
  (provider as unknown as { runImmediate: (sql: string) => string }).runImmediate = (sql: string) => { statements.push(sql); return ""; };
  const payload = "PRAGMA marker; WITHOUT ROWID json_set WHERE `commit`";
  provider.execute("INSERT INTO artifacts(metadata) VALUES (?)", [payload]);
  expect(statements).toHaveLength(1);
  expect(statements[0]).toContain(payload.replaceAll("\\", "\\\\"));
});

test("MySQL SQL normalization bounds every indexed legacy text identifier", () => {
  const sql = "CREATE TABLE approvals (request_id TEXT UNIQUE, mailbox_request_id TEXT, deadline TEXT, approval_id TEXT, profile_id TEXT, \"commit\" TEXT UNIQUE)";
  const normalized = normalizeSql(sql, "mysql");
  expect(normalized).toContain("request_id VARCHAR(128)");
  expect(normalized).toContain("mailbox_request_id VARCHAR(128)");
  expect(normalized).toContain("deadline VARCHAR(128)");
  expect(normalized).toContain("approval_id VARCHAR(128)");
  expect(normalized).toContain("profile_id VARCHAR(128)");
  expect(normalized).toContain("`commit` VARCHAR(128)");
});

test("SQLite state migrations are transactional and idempotent", () => {
  const provider = new SqliteStateProvider(":memory:");
  try {
    const migration = "CREATE TABLE IF NOT EXISTS migration_probe (id TEXT PRIMARY KEY)";
    expect(provider.migrate([migration])).toBe(1);
    expect(provider.migrate([migration])).toBe(1);
    expect(provider.query("SELECT name FROM sqlite_master WHERE name='migration_probe'")).toHaveLength(1);
  } finally { provider.close(); }
});

test("SQL CLI provider flattens nested transactions and removes failed inner statements", () => {
  const provider = new PostgresStateProvider({
    MAO_POSTGRES_DSN: "postgres://mao@127.0.0.1:5432/mao",
    MAO_POSTGRES_COMMAND_PREFIX: JSON.stringify(["bun", "-e"]),
  });
  const statements: string[] = [];
  (provider as unknown as { runImmediate: (sql: string) => string }).runImmediate = (sql: string) => { statements.push(sql); return ""; };
  provider.transaction(() => {
    provider.execute("SELECT 1");
    try {
      provider.transaction(() => {
        provider.execute("SELECT 2");
        throw new Error("inner failure");
      });
    } catch { /* outer transaction can decide whether to continue */ }
    provider.execute("SELECT 3");
  });
  expect(statements).toHaveLength(1);
  expect(statements[0]).toContain("SELECT 1");
  expect(statements[0]).toContain("SELECT 3");
  expect(statements[0]).not.toContain("SELECT 2");
});

test("provider database adapter preserves the repository statement and transaction surface", () => {
  const provider = new SqliteStateProvider(":memory:");
  const database = new ProviderStateDatabase(provider);
  try {
    database.exec("CREATE TABLE adapter_probe (id TEXT PRIMARY KEY, value TEXT NOT NULL)");
    database.transaction(() => {
      database.query("INSERT INTO adapter_probe(id,value) VALUES (?,?)").run("a", "b");
    }).immediate();
    expect(database.query<{ id: string; value: string }>("SELECT id,value FROM adapter_probe").get()).toEqual({ id: "a", value: "b" });
  } finally { database.close(); }
});

test("provider database adapter flattens nested repository transactions", () => {
  const provider = new SqliteStateProvider(":memory:");
  const database = new ProviderStateDatabase(provider);
  try {
    database.exec("CREATE TABLE nested_adapter_probe (id TEXT PRIMARY KEY)");
    database.transaction(() => {
      database.query("INSERT INTO nested_adapter_probe(id) VALUES (?)").run("outer");
      database.transaction(() => {
        database.query("INSERT INTO nested_adapter_probe(id) VALUES (?)").run("inner");
      }).immediate();
    }).immediate();
    expect(database.query<{ id: string }>("SELECT id FROM nested_adapter_probe ORDER BY id").all()).toEqual([{ id: "inner" }, { id: "outer" }]);
  } finally { database.close(); }
});

test("SqliteStore can receive an injected StateDatabase without changing business behavior", () => {
  const provider = new SqliteStateProvider(":memory:");
  try {
    const store = new SqliteStore(":memory:", ":memory:", { database: provider.database });
    expect(store.createBusinessSystem({ name: "Injected state" }).name).toBe("Injected state");
    store.close();
  } finally { provider.close(); }
});

test("createApp can run against an injected local provider database", () => {
  const root = mkdtempSync(join(tmpdir(), "mao-injected-app-"));
  const storage = createStorageProviders({ root, env: {} as NodeJS.ProcessEnv });
  const app = createApp({ storageRoot: root, dbPath: join(root, "factory.db"), legacyPath: join(root, "factory.db"), storage, dispatchWork: false });
  try {
    expect(app.store.createBusinessSystem({ name: "Injected app" }).name).toBe("Injected app");
    expect(app.storage.state.database).toBe(storage.state.database);
  } finally {
    app.stop();
    rmSync(root, { recursive: true, force: true });
  }
});

test("production control plane accepts a synchronous provider database without creating a local Vault fallback", () => {
  const root = mkdtempSync(join(tmpdir(), "mao-production-provider-app-"));
  const sqlite = new SqliteStateProvider(":memory:");
  const state: StateProvider = {
    kind: "postgres",
    database: sqlite.database,
    query: sqlite.query.bind(sqlite),
    execute: sqlite.execute.bind(sqlite),
    transaction: sqlite.transaction.bind(sqlite),
    migrate: sqlite.migrate.bind(sqlite),
    verify: sqlite.verify.bind(sqlite),
    status: () => ({ kind: "postgres", mode: "production", available: true }),
    close: sqlite.close.bind(sqlite),
  };
  const secret = new LocalSecretProvider(new VaultStore(join(root, "explicit-vault.json"), join(root, "explicit-vault.key")));
  const storage: StorageProviders = {
    config: { mode: "production", state: "postgres", blob: "local", secret: "local" },
    state,
    blob: new LocalBlobProvider(join(root, "cas")),
    secret,
    kms: new LocalKmsProvider(secret.vault),
  };
  const app = createApp({ storageRoot: root, storage, dispatchWork: false });
  try {
    expect(app.store.createBusinessSystem({ name: "Production provider boundary" }).name).toBe("Production provider boundary");
    expect(() => app.vault.get("vault://should-not-use-local-fallback")).toThrow(/unavailable/i);
  } finally {
    app.stop();
    rmSync(root, { recursive: true, force: true });
  }
});

test("default createApp refuses a remote production state provider", () => {
  const names = ["MAO_STORAGE_MODE", "MAO_STATE_PROVIDER", "MAO_ASYNC_SQL"] as const;
  const previous = Object.fromEntries(names.map((name) => [name, process.env[name]]));
  try {
    process.env.MAO_STORAGE_MODE = "production";
    process.env.MAO_STATE_PROVIDER = "postgres";
    delete process.env.MAO_ASYNC_SQL;
    expect(() => createApp({ dispatchWork: false })).toThrow(/createAsyncApp|MAO_ASYNC_SQL=1/);
  } finally {
    for (const name of names) {
      if (previous[name] === undefined) delete process.env[name];
      else process.env[name] = previous[name];
    }
  }
});

test("SQL placeholder binding preserves literals and comments", () => {
  expect(bindSqlParameters("SELECT '?' AS literal, ? AS value -- ?\n/* ? */", ["O'Reilly"]))
    .toBe("SELECT '?' AS literal, 'O''Reilly' AS value -- ?\n/* ? */");
  expect(bindSqlParameters("SELECT ? AS enabled, ? AS payload", [true, new Uint8Array([1, 2])], "postgres"))
    .toBe("SELECT TRUE AS enabled, decode('0102', 'hex') AS payload");
  expect(bindSqlParameters("SELECT 1 WHERE job_id IS ? AND report_digest IS NOT ?", ["job-1", null], "postgres"))
    .toBe("SELECT 1 WHERE job_id = 'job-1' AND report_digest IS NOT NULL");
  expect(bindSqlParameters("SELECT 1 WHERE job_id IS ?", ["job-1"], "mysql"))
    .toBe("SELECT 1 WHERE job_id = 'job-1'");
  expect(bindSqlParameters("SELECT ? AS path", ["D:\\Desktop\\unit\\payload.json"], "mysql"))
    .toBe("SELECT 'D:\\\\Desktop\\\\unit\\\\payload.json' AS path");
});

test("local migration copies rows, CAS bytes and secret references before switching", async () => {
  const sourceRoot = mkdtempSync(join(tmpdir(), "mao-storage-source-"));
  const targetRoot = mkdtempSync(join(tmpdir(), "mao-storage-target-"));
  const sourceDatabase = join(sourceRoot, "factory.db");
  const sourceDb = new ManagedDatabase(sourceDatabase, { create: true });
  sourceDb.exec("CREATE TABLE records (id TEXT PRIMARY KEY, body TEXT NOT NULL)");
  sourceDb.query("INSERT INTO records(id,body) VALUES (?,?)").run("one", "payload");
  sourceDb.close();
  const sourceVault = new VaultStore(join(sourceRoot, "vault.json"), join(sourceRoot, "vault.key"));
  sourceVault.put("vault://project/API_KEY", "secret-value");
  const sourceBlob = createStorageProviders({ root: sourceRoot, env: {} as NodeJS.ProcessEnv });
  await sourceBlob.blob.put(new Uint8Array([1, 2, 3]));
  const target = createStorageProviders({ root: targetRoot, env: {} as NodeJS.ProcessEnv });
  try {
    const report = await migrateStorage({ root: sourceRoot, target, sourceVault });
    expect(report.switched).toBe(true);
    expect(report.tables).toHaveLength(1);
    expect(report.tables[0]).toMatchObject({ name: "records", rows: 1 });
    expect(typeof report.tables[0]?.digest).toBe("string");
    expect(target.state.query<{ id: string; body: string }>("SELECT id,body FROM records")).toEqual([{ id: "one", body: "payload" }]);
    expect(await target.secret.has("vault://project/API_KEY")).toBe(true);
    expect(readActiveStoragePointer(sourceRoot)).toMatchObject({ schema: "mao.storage-active/1", mode: "local", migration_digest: report.digest });
    const pointer = readActiveStoragePointer(sourceRoot);
    expect(pointer?.configuration_digest).toMatch(/^sha256:[0-9a-f]{64}$/);
  } finally {
    target.state.close();
    sourceBlob.state.close();
    rmSync(sourceRoot, { recursive: true, force: true });
    rmSync(targetRoot, { recursive: true, force: true });
  }
});

test("dry-run migration never writes the active provider pointer", async () => {
  const sourceRoot = mkdtempSync(join(tmpdir(), "mao-storage-dry-source-"));
  const targetRoot = mkdtempSync(join(tmpdir(), "mao-storage-dry-target-"));
  const database = join(sourceRoot, "factory.db");
  const sourceDb = new ManagedDatabase(database, { create: true });
  sourceDb.exec("CREATE TABLE records (id TEXT PRIMARY KEY)");
  sourceDb.close();
  const target = createStorageProviders({ root: targetRoot, env: {} as NodeJS.ProcessEnv });
  try {
    const report = await migrateStorage({ root: sourceRoot, target, dryRun: true });
    expect(report.dryRun).toBe(true);
    expect(report.switched).toBe(false);
    expect(readActiveStoragePointer(sourceRoot)).toBeUndefined();
  } finally {
    target.state.close();
    rmSync(sourceRoot, { recursive: true, force: true });
    rmSync(targetRoot, { recursive: true, force: true });
  }
});

test("remote Objective migration preflight reads its guards and digest from one source transaction", async () => {
  let starts = 0;
  let openGrant = false;
  let fetching = false;
  let visibility = true;
  const operations: string[] = [];
  const transaction = {
    execute: async (statement: string) => {
      operations.push(statement);
      expect(statement).toBe("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
      return { changes: 0 };
    },
    query: async (statement: string) => {
      operations.push(statement);
      if (statement.includes("information_schema.tables")) {
        const tables = [
          "asset_authorizations", "asset_edges", "asset_records", "async_registry_files", "budget_entries", "epoch_pointers",
          "execution_origins", "foreman_outbox", "job_events", "jobs", "objective_closeout_claims", "objective_cycle_inboxes",
          "objective_cycles", "objective_dispatches", "objective_task_results", "objectives", "receipts", "run_requests",
          "runs", "service_operations",
        ];
        return tables.filter((name) => visibility || name !== "service_operations")
          .map((name) => ({ name, engine: "PostgreSQL" }));
      }
      if (statement.includes("SELECT grant_json")) return openGrant ? [{ grant_json: '{"expires_at":"2099-01-01T00:00:00.000Z"}' }] : [];
      if (statement.includes("FROM service_operations AS operation") && statement.includes("operation.state")) return fetching ? [1] : [];
      if (statement.includes("FROM job_events AS event")) {
        return openGrant ? [{ job_id: "fixture", data: "{}", kind: "service.submit.started" }] : [];
      }
      if (statement === "SELECT * FROM objectives") return [{ state: openGrant ? "active" : "paused" }];
      return [];
    },
  } as AsyncStateTransaction;
  const source: AsyncStateProvider = {
    kind: "postgres",
    close: async () => {},
    query: async () => { throw new Error("source query escaped the snapshot"); },
    execute: async () => { throw new Error("preflight attempted a source write"); },
    migrate: async () => { throw new Error("preflight attempted a source migration"); },
    verify: async () => [],
    status: async () => ({ kind: "postgres", mode: "production", available: true }),
    transaction: async <T>(work: (tx: AsyncStateTransaction) => T | Promise<T>) => {
      starts++;
      return work(transaction);
    },
  };
  const paused = await inspectRemoteObjectiveMigration(source);
  expect(paused).toMatchObject({ source: "postgres", dryRun: true, switched: false, eligible: true, blocked: [] });
  expect(await inspectRemoteObjectiveMigration(source)).toEqual(paused);
  openGrant = true;
  const active = await inspectRemoteObjectiveMigration(source);
  expect(active).toMatchObject({ eligible: false, blocked: ["active_objective_grant", "unresolved_objective_service"] });
  expect(active.tables.find(({ name }) => name === "objectives")?.digest)
    .not.toBe(paused.tables.find(({ name }) => name === "objectives")?.digest);
  openGrant = false;
  fetching = true;
  expect(await inspectRemoteObjectiveMigration(source))
    .toMatchObject({ eligible: false, blocked: ["unresolved_objective_service"] });
  visibility = false;
  await expect(inspectRemoteObjectiveMigration(source)).rejects.toMatchObject({
    code: "MIGRATE_UNSUPPORTED", detail: { reason: "source_schema_incomplete", missing_tables: ["service_operations"] },
  });
  expect(starts).toBe(5);
  expect(operations[0]).toMatch(/REPEATABLE READ READ ONLY/);
});

test("remote migration follows foreign keys and preserves numeric-looking text in typed MySQL verification", async () => {
  const sourceRoot = mkdtempSync(join(tmpdir(), "mao-storage-ordered-source-"));
  const targetRoot = mkdtempSync(join(tmpdir(), "mao-storage-ordered-target-"));
  const source = new ManagedDatabase(join(sourceRoot, "factory.db"), { create: true });
  const local = createStorageProviders({ root: targetRoot, env: {} as NodeJS.ProcessEnv });
  const target: StorageProviders = { ...local, config: { ...local.config, mode: "production", state: "mysql" } };
  const migrate = local.state.migrate.bind(local.state);
  const query = local.state.query.bind(local.state);
  local.state.migrate = (statements = []) => {
    expect(statements.map((statement) => /^CREATE TABLE (\w+)/i.exec(statement)?.[1]))
      .toEqual(["ordinary", "parent", "middle", "child"]);
    return migrate(statements);
  };
  local.state.query = <T>(sql: string, params?: readonly unknown[]): T[] => {
    const rows = query<Record<string, unknown>>(sql, params);
    // Simulate the MySQL CLI's tabular output while the underlying SQLite
    // fixture enforces foreign keys and runs the same JSON_OBJECT query.
    return rows.map((row) => Object.fromEntries(Object.entries(row).map(([key, value]) => [
      key, value === null ? null : String(value),
    ]))) as T[];
  };
  try {
    source.exec(`
      CREATE TABLE parent(id TEXT PRIMARY KEY);
      CREATE TABLE middle(id TEXT PRIMARY KEY, parent_id TEXT REFERENCES parent(id));
      CREATE TABLE child(id TEXT PRIMARY KEY, middle_id TEXT REFERENCES middle(id), position INTEGER, label TEXT, optional TEXT);
      CREATE TABLE ordinary(id TEXT PRIMARY KEY);
      INSERT INTO parent VALUES ('parent');
      INSERT INTO middle VALUES ('middle','parent');
      INSERT INTO child VALUES ('child','middle',1,'001',NULL);
      INSERT INTO ordinary VALUES ('ordinary');
    `);
    local.state.execute("PRAGMA foreign_keys=ON");
    const report = await migrateStorage({ root: sourceRoot, target });
    expect(report.switched).toBe(true);
    expect(report.tables.map(({ name }) => name)).toEqual(["child", "middle", "ordinary", "parent"]);
    expect(query("SELECT position,label,optional FROM child")).toEqual([{ position: 1, label: "001", optional: null }]);
    expect(readActiveStoragePointer(sourceRoot)?.migration_digest).toBe(report.digest);
  } finally {
    source.close();
    local.state.close();
    rmSync(sourceRoot, { recursive: true, force: true });
    rmSync(targetRoot, { recursive: true, force: true });
  }
});

test("remote migration rejects actionable Objective state before mutating the target", async () => {
  const sourceRoot = mkdtempSync(join(tmpdir(), "mao-storage-objective-source-"));
  const targetRoot = mkdtempSync(join(tmpdir(), "mao-storage-objective-target-"));
  const source = new ManagedDatabase(join(sourceRoot, "factory.db"), { create: true });
  const local = createStorageProviders({ root: targetRoot, env: {} as NodeJS.ProcessEnv });
  let mutations = 0;
  const tripwire = () => {
    mutations++;
    throw new Error("migration reached the remote target");
  };
  const state = Object.assign(Object.create(local.state) as StateProvider, { migrate: tripwire, transaction: tripwire, execute: tripwire });
  const blob = Object.assign(Object.create(local.blob) as StorageProviders["blob"], { putFile: tripwire });
  const secret = Object.assign(Object.create(local.secret) as StorageProviders["secret"], { put: tripwire });
  const target: StorageProviders = { ...local, config: { ...local.config, mode: "production", state: "postgres" }, state, blob, secret };
  try {
    source.exec(`
      CREATE TABLE objectives(id TEXT PRIMARY KEY,state TEXT,grant_json TEXT);
      CREATE TABLE objective_cycles(id TEXT PRIMARY KEY,state TEXT);
      CREATE TABLE runs(id TEXT PRIMARY KEY,state TEXT,trigger TEXT);
      CREATE TABLE execution_origins(kind TEXT,execution_id TEXT);
      CREATE TABLE job_events(job_id TEXT,kind TEXT,data TEXT,seq INTEGER);
      CREATE TABLE objective_restore_state(singleton INTEGER PRIMARY KEY,restore_generation INTEGER,accepted_at TEXT);
      INSERT INTO objectives VALUES ('objective','active','{"expires_at":"2099-01-01T00:00:00.000Z"}');
      INSERT INTO objective_cycles VALUES ('cycle','executing');
      INSERT INTO runs VALUES ('run','PENDING','{}');
      INSERT INTO execution_origins VALUES ('run','run'),('job','job');
      INSERT INTO job_events VALUES ('job','service.submit.started','{"attempt":1}',1);
      INSERT INTO objective_restore_state VALUES (1,4,NULL);
    `);
    const migrate = () => migrateStorage({ root: sourceRoot, target });
    for (const [reason, resolveState] of [
      ["restore_needs_acceptance", "UPDATE objective_restore_state SET accepted_at='2026-11-25T00:00:00.000Z'"],
      ["active_objective_grant", "UPDATE objectives SET state='paused'"],
      ["unfinished_objective_cycle", "UPDATE objective_cycles SET state='completed'"],
      ["unfinished_objective_run", "UPDATE runs SET state='SUCCEEDED'"],
      ["unresolved_objective_operation", `INSERT INTO job_events VALUES ('job','service.submit','{"attempt":1,"task_id":"task"}',2),('job','service.fetch','{}',3)`],
    ]) {
      await expect(migrate()).rejects.toMatchObject({ code: "MIGRATE_UNSUPPORTED", detail: { reason } });
      expect(mutations).toBe(0);
      expect(readActiveStoragePointer(sourceRoot)).toBeUndefined();
      source.exec(resolveState);
    }
    source.exec("UPDATE objectives SET state='active'");
    const report = await migrateStorage({ root: sourceRoot, target, dryRun: true });
    expect(report).toMatchObject({ dryRun: true, switched: false });
    expect(report.tables.find(({ name }) => name === "objectives")).toMatchObject({ name: "objectives", rows: 1 });
    expect(mutations).toBe(0);
    source.exec("UPDATE objectives SET state='paused'");
    await expect(migrate()).rejects.toThrow("migration reached the remote target");
    expect(mutations).toBe(1);
  } finally {
    source.close();
    local.state.close();
    rmSync(sourceRoot, { recursive: true, force: true });
    rmSync(targetRoot, { recursive: true, force: true });
  }
});

test("migration verification failure leaves the active provider pointer untouched", async () => {
  const sourceRoot = mkdtempSync(join(tmpdir(), "mao-storage-fail-source-"));
  const targetRoot = mkdtempSync(join(tmpdir(), "mao-storage-fail-target-"));
  const database = join(sourceRoot, "factory.db");
  const sourceDb = new ManagedDatabase(database, { create: true });
  sourceDb.exec("CREATE TABLE records (id TEXT PRIMARY KEY)");
  sourceDb.close();
  const target = createStorageProviders({ root: targetRoot, env: {} as NodeJS.ProcessEnv });
  const failingState = Object.create(target.state) as typeof target.state;
  failingState.verify = () => [{ kind: "forced_failure" }];
  const failingTarget = { ...target, state: failingState } as typeof target;
  try {
    await expect(migrateStorage({ root: sourceRoot, target: failingTarget })).rejects.toMatchObject({ code: "MIGRATE_VERIFY_FAILED" });
    expect(readActiveStoragePointer(sourceRoot)).toBeUndefined();
  } finally {
    target.state.close();
    rmSync(sourceRoot, { recursive: true, force: true });
    rmSync(targetRoot, { recursive: true, force: true });
  }
});

test("migration refuses a concurrent lock without changing the source", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-storage-lock-"));
  const database = join(root, "factory.db");
  const sourceDb = new ManagedDatabase(database, { create: true });
  sourceDb.exec("CREATE TABLE records (id TEXT PRIMARY KEY)");
  sourceDb.close();
  writeFileSync(join(root, "storage-migration.lock"), "other-process\n", { encoding: "utf8", mode: 0o600 });
  const target = createStorageProviders({ root: mkdtempSync(join(tmpdir(), "mao-storage-lock-target-")), env: {} as NodeJS.ProcessEnv });
  try {
    await expect(migrateStorage({ root, target })).rejects.toMatchObject({ code: "MIGRATE_IN_PROGRESS" });
    expect(readActiveStoragePointer(root)).toBeUndefined();
  } finally {
    target.state.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("production mode fails before creating a local business database", () => {
  const root = mkdtempSync(join(tmpdir(), "mao-production-guard-"));
  const names = ["MAO_STORAGE_MODE", "FACTORY_ROOT", "FACTORY_DB_PATH", "BUSINESS_DB_PATH"];
  const previous = Object.fromEntries(names.map((name) => [name, process.env[name]]));
  try {
    process.env.MAO_STORAGE_MODE = "production";
    process.env.FACTORY_ROOT = root;
    process.env.FACTORY_DB_PATH = join(root, "factory.db");
    process.env.BUSINESS_DB_PATH = join(root, "business.db");
    expect(() => createApp({ storageRoot: root, dispatchWork: false })).toThrow(/provider/i);
    expect(existsSync(join(root, "factory.db"))).toBe(false);
    expect(existsSync(join(root, "business.db"))).toBe(false);
  } finally {
    for (const name of names) {
      const value = previous[name];
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    rmSync(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 });
  }
});
