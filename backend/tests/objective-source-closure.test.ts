import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { digestBytes } from "../src/legacy/foundation";
import { AsyncRegistrySnapshots } from "../src/legacy/async-registry-snapshots";
import { inspectObjectiveSourceClosure, withSourceObjectiveClosureReaders } from "../src/objective-source-closure";
import { LocalBlobProvider } from "../src/providers";
import { AsyncProviderStateDatabase } from "../src/state-database";
import { BunSqliteStateProvider } from "../src/storage-bun-sql";

test("source resource readers use only explicit source configuration and GET requests", async () => {
  const body = new TextEncoder().encode("source fixture");
  const digest = digestBytes(body);
  const paths: string[] = [];
  const fixture = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const { pathname } = new URL(request.url);
      paths.push(`${request.method} ${pathname}`);
      if (pathname.startsWith("/source-bucket/")) return new Response(body);
      return Response.json({ data: { data: { value: "fixture-value" } } });
    },
  });
  try {
    const destination = { MAO_S3_ENDPOINT: "http://127.0.0.1:1", MAO_S3_BUCKET: "unused", MAO_OPENBAO_ADDR: "http://127.0.0.1:1" };
    await withSourceObjectiveClosureReaders(destination, async (readers) => {
      expect(readers.blob).toBeUndefined();
      expect(readers.secret).toBeUndefined();
    });
    const address = `http://127.0.0.1:${fixture.port}`;
    await withSourceObjectiveClosureReaders({
      ...destination,
      MAO_MIGRATION_SOURCE_S3_ENDPOINT: address, MAO_MIGRATION_SOURCE_S3_BUCKET: "source-bucket",
      MAO_MIGRATION_SOURCE_S3_ACCESS_KEY: "fixture-access", MAO_MIGRATION_SOURCE_S3_SECRET_KEY: "fixture-secret",
      MAO_MIGRATION_SOURCE_OPENBAO_ADDR: address, MAO_MIGRATION_SOURCE_OPENBAO_TOKEN: "fixture-token",
    }, async ({ blob, secret }) => {
      expect(await blob?.get(digest)).toEqual(body);
      expect(await secret?.has("vault://fixture/objective")).toBe(true);
    });
    expect(paths).toEqual([
      `GET /source-bucket/sha256/${digest.slice(7, 9)}/${digest.slice(9)}`,
      "GET /v1/secret/data/fixture/objective",
    ]);
  } finally { fixture.stop(); }
});

test("Objective closure follows historical evidence, verifies frozen bytes, and reports unresolved providers", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-objective-closure-"));
  const db = AsyncProviderStateDatabase.from(new BunSqliteStateProvider({ dsn: "sqlite://:memory:" }));
  const blob = new LocalBlobProvider(join(root, "cas"));
  const vaultRef = "vault://fixture/objective";
  try {
    const schema = [
      "objectives(id TEXT PRIMARY KEY,asset_id TEXT)",
      'epoch_pointers(name TEXT PRIMARY KEY,"commit" TEXT)',
      "objective_cycles(id TEXT PRIMARY KEY,plan_asset TEXT,context TEXT,evidence TEXT)",
      "execution_origins(kind TEXT,execution_id TEXT)",
      "run_requests(run_id TEXT,cycle_id TEXT)",
      "asset_records(id TEXT PRIMARY KEY,document TEXT)",
      "asset_edges(asset_id TEXT,kind TEXT,ref_id TEXT)",
      "beans(id TEXT PRIMARY KEY,expired_at TEXT)",
      "payload_files(bean_id TEXT,digest TEXT,size INTEGER)",
      "runs(id TEXT PRIMARY KEY,epoch TEXT,inputs TEXT,outputs TEXT,plan TEXT)",
      "run_node_jobs(run_id TEXT,job_id TEXT)",
      "jobs(id TEXT PRIMARY KEY,epoch TEXT,inputs TEXT,outputs TEXT,params TEXT)",
      "lineage(job_id TEXT,bean_id TEXT)",
    ];
    for (const declaration of schema) await db.exec(`CREATE TABLE ${declaration}`);
    const snapshots = new AsyncRegistrySnapshots(db, blob);
    await snapshots.init();
    const snapshot = await snapshots.capture("tests/fixtures/registry-m2");
    const body = new TextEncoder().encode("pinned Objective evidence");
    const artifact = await blob.put(body);
    const unreferenced = await blob.put(new TextEncoder().encode("outside objective scope"));
    const bean = digestBytes(new Uint8Array([9]));
    await db.query("INSERT INTO objectives VALUES(?,?)").run("objective", "asset");
    await db.query('INSERT INTO epoch_pointers VALUES(?,?)').run("active", snapshot.epoch);
    await db.query("INSERT INTO objective_cycles VALUES(?,?,?,?)").run("cycle", "asset",
      JSON.stringify({ epoch: snapshot.epoch, observation_asset: "asset" }), JSON.stringify({ final: { kind: "job", id: "job" } }));
    await db.query("INSERT INTO asset_records VALUES(?,?)").run("asset", JSON.stringify({ requires: ["dependency"], evidence: [{ kind: "run", id: "run" }] }));
    await db.query("INSERT INTO asset_records VALUES(?,?)").run("dependency", JSON.stringify({ requires: ["asset"], data: { reference: vaultRef } }));
    await db.query("INSERT INTO asset_edges VALUES(?,?,?)").run("dependency", "bean", bean);
    await db.query("INSERT INTO beans VALUES(?,NULL)").run(bean);
    await db.query("INSERT INTO payload_files VALUES(?,?,?)").run(bean, artifact, body.length);
    await db.query("INSERT INTO runs VALUES(?,?,?,?,?)").run("run", snapshot.epoch, "{}", "{}", "{}");
    await db.query("INSERT INTO run_node_jobs VALUES(?,?)").run("run", "job");
    await db.query("INSERT INTO jobs VALUES(?,?,?,?,?)").run("job", snapshot.epoch, "{}", "{}", JSON.stringify({ reference: vaultRef }));
    await db.query("INSERT INTO lineage VALUES(?,?)").run("job", bean);
    const checks: string[] = [];
    const report = await inspectObjectiveSourceClosure(db, {
      blob, secret: { has: async (reference) => { checks.push(reference); return true; } },
    });
    expect(report.complete).toBe(true);
    expect(report.registry).toHaveLength(1);
    expect(report.registry[0]).toMatchObject({ epoch: snapshot.epoch });
    expect(report.cas.find(({ digest }) => digest === artifact)).toEqual({ digest: artifact, size: body.length, verified: true });
    expect(report.cas.some(({ digest }) => digest === unreferenced)).toBe(false);
    expect(report.vault).toHaveLength(1);
    expect(JSON.stringify(report)).not.toContain(vaultRef);
    expect(checks).toEqual([vaultRef]);
    const incomplete = await inspectObjectiveSourceClosure(db);
    expect(incomplete).toMatchObject({ complete: false, problems: [
      { kind: "source_blob_provider_unavailable" }, { kind: "source_vault_provider_unavailable" },
    ] });
    const damaged = await inspectObjectiveSourceClosure(db, { blob: { get: async () => new Uint8Array([0]) }, secret: { has: async () => false } });
    expect(damaged.complete).toBe(false);
    expect(damaged.problems.find(({ reference }) => reference === artifact)).toMatchObject({ kind: "cas_integrity_failed" });
    expect(damaged.problems.some(({ kind }) => kind === "vault_reference_missing")).toBe(true);
    await db.query("UPDATE async_registry_files SET files=? WHERE epoch=?").run("{}", snapshot.epoch);
    const changed = await inspectObjectiveSourceClosure(db, { blob, secret: { has: async () => true } });
    expect(changed.problems).toContainEqual({ kind: "frozen_registry_invalid", reference: snapshot.epoch });
  } finally {
    await db.close();
    rmSync(root, { recursive: true, force: true });
  }
});
