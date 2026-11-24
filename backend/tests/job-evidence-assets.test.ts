import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { JobEvidenceAssetStore } from "../src/job-evidence-assets";
import { CounterIds, FakeClock, LocalProvider, loadSnapshot } from "../src/legacy";
import { AsyncApprovalRepository } from "../src/legacy/async-approvals";
import { AsyncReceiptRepository } from "../src/legacy/async-receipts";
import { AsyncJobRepository } from "../src/legacy/async-repositories";
import { AsyncRunner } from "../src/legacy/async-runner";
import { AsyncWarehouse } from "../src/legacy/async-warehouse";
import { LocalBlobProvider } from "../src/providers";
import { AsyncProviderStateDatabase } from "../src/state-database";
import { BunSqliteStateProvider } from "../src/storage-bun-sql";
import { VaultStore } from "../src/vault";

test("host evidence assets keep real Job, Gate and Bean references in one immutable registration", { timeout: 60_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-job-evidence-"));
  const path = join(root, "factory.db");
  const dsn = "sqlite://" + path;
  const db = AsyncProviderStateDatabase.from(new BunSqliteStateProvider({ dsn }));
  const clock = new FakeClock();
  const ids = new CounterIds();
  const blob = new LocalBlobProvider(join(root, "cas"));
  const command = (name: string) => [Bun.argv[0]!, join(import.meta.dir, "../../tests/fakes/tools", name)];
  const env = {
    ...Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => typeof entry[1] === "string")),
    FACTORY_ROOT: root, FACTORY_DB_PATH: path, BUSINESS_DB_PATH: path, MAO_SQLITE_DSN: dsn,
    MAO_STORAGE_MODE: "local", MAO_STATE_PROVIDER: "sqlite", MAO_BLOB_PROVIDER: "local", MAO_SECRET_PROVIDER: "local",
    MAO_VAULT_PATH: join(root, "vault.json"), MAO_VAULT_KEY_PATH: join(root, "vault.key"),
  };
  let runner: AsyncRunner | undefined;
  try {
    const snapshot = await loadSnapshot("tests/fixtures/registry-m1");
    const jobs = await AsyncJobRepository.open(db, clock, ids);
    const warehouse = await AsyncWarehouse.open(root, db, clock, ids, blob);
    runner = new AsyncRunner({ root, jobs, warehouse, approvals: await AsyncApprovalRepository.open(db, clock, ids),
      receipts: await AsyncReceiptRepository.open(db, clock, ids),
      provider: new LocalProvider({ "upper-text": command("upper_text.ts"), "count-text": command("count_text.ts") }) });
    const file = join(root, "input.txt");
    writeFileSync(file, "hello\n");
    const input = await warehouse.add({ type: "note.text@1.0", files: { "note.txt": file } });
    await warehouse.sealMany([[input.id, { chars: 5 }]], null, "sha256:" + "a".repeat(64));
    const job = await jobs.create({ station: "Station:upper@1", epoch: snapshot.epoch, inputs: { note: [input.id] }, params: {} });
    const document = { key: "text/actual", kind: "evidence", summary: "Measured note output",
      scope: { subject: "station:upper@1" }, evidence: [{ kind: "job", id: job.id }] };
    const store = new JobEvidenceAssetStore(db, root, blob, clock);
    await expect(store.put(document, "human:fixture")).rejects.toMatchObject({ code: "ASSET_REFERENCE_INVALID", detail: { kind: "job" } });
    const sealed = await runner.run(job.id, snapshot);
    expect(sealed.state).toBe("SEALED");
    const output = await warehouse.get(sealed.outputs.note[0]!);
    const explicit = { ...document, beans: [output.id] };
    await expect(store.put({ ...explicit, scope: { subject: "station:writer@1" } }, "human:fixture"))
      .rejects.toMatchObject({ code: "ASSET_REFERENCE_INVALID", detail: { kind: "job" } });
    await expect(store.put({ ...explicit, beans: ["sha256:" + "b".repeat(64)] }, "human:fixture"))
      .rejects.toMatchObject({ code: "ASSET_REFERENCE_INVALID", detail: { kind: "bean" } });
    await expect(store.put({ ...explicit, requires: ["asset:sha256:" + "b".repeat(64)] }, "human:fixture"))
      .rejects.toMatchObject({ code: "ASSET_REFERENCE_INVALID", detail: { kind: "requires" } });
    expect(await db.query("SELECT id FROM asset_records").all()).toEqual([]);

    writeFileSync(join(root, "factory.json"), JSON.stringify({ assets: { environment: { domain: "text" } } }));
    const fixtureSecret = "stored-fixture-secret-that-must-not-appear";
    const vault = new VaultStore(env.MAO_VAULT_PATH, env.MAO_VAULT_KEY_PATH, undefined, env);
    vault.put("vault://fixture/witness", fixtureSecret);
    const assetPath = join(root, "asset.json");
    const cli = (...args: string[]) => {
      const result = Bun.spawnSync([Bun.argv[0]!, "run", "backend/src/cli.ts", ...args], { env, stdout: "pipe", stderr: "pipe" });
      return { code: result.exitCode, output: new TextDecoder().decode(result.stdout), error: new TextDecoder().decode(result.stderr) };
    };
    writeFileSync(assetPath, JSON.stringify({ ...explicit, summary: fixtureSecret }));
    const rejected = cli("asset", "put", assetPath, "--by", "human:fixture");
    expect(rejected.code).toBe(1);
    expect(rejected.error).toContain("资产登记包含已配置的密钥");
    expect(rejected.output + rejected.error).not.toContain(fixtureSecret);
    writeFileSync(assetPath, JSON.stringify(explicit));
    expect(cli("asset", "put", assetPath).code).toBe(2);
    const saved = cli("asset", "put", assetPath, "--by", "human:fixture");
    expect(saved.code).toBe(0);
    const record = JSON.parse(saved.output);
    expect(record).toMatchObject({ by: "human:fixture", released: false, document: { beans: [output.id] } });
    expect(record.id).toMatch(/^asset:sha256:[0-9a-f]{64}$/);
    const fetched = cli("asset", "show", record.id);
    expect(fetched.code).toBe(0);
    expect(JSON.parse(fetched.output)).toEqual(record);
    expect(await store.put({ ...explicit, beans: [output.id, output.id], evidence: [...explicit.evidence, ...explicit.evidence] }, "human:retry"))
      .toEqual(record);
    expect(await db.query("SELECT kind,ref_id FROM asset_edges WHERE asset_id=? ORDER BY kind,ref_id").all(record.id))
      .toEqual([...new Set([input.id, output.id])].sort().map((ref_id) => ({ kind: "bean", ref_id })).concat({ kind: "job", ref_id: job.id }));
    expect(await db.query("SELECT kind FROM events WHERE kind='asset.created'").all()).toEqual([{ kind: "asset.created" }]);

    const secondDb = AsyncProviderStateDatabase.from(new BunSqliteStateProvider({ dsn }));
    let derived;
    try {
      const another = new JobEvidenceAssetStore(secondDb, root, blob, clock);
      const version = { ...explicit, key: "text/derived", requires: [record.id] };
      const [first, second] = await Promise.all([store.put(version, "human:first"), another.put(version, "human:second")]);
      expect(first).toEqual(second);
      expect(["human:first", "human:second"]).toContain(first.by);
      derived = first;
    } finally { await secondDb.close(); }
    expect(derived.document.requires).toEqual([record.id]);
    await db.query("UPDATE asset_records SET released_at=? WHERE id=?").run("2026-11-25T12:00:00.000Z", record.id);
    await expect(store.put({ ...explicit, key: "text/unavailable", requires: [record.id] }, "human:fixture"))
      .rejects.toMatchObject({ code: "ASSET_REFERENCE_INVALID", detail: { kind: "requires" } });
    await blob.remove(output.payload[0]!.digest);
    await expect(store.put({ ...explicit, key: "text/lost-cas" }, "human:fixture"))
      .rejects.toMatchObject({ code: "ASSET_REFERENCE_INVALID", detail: { kind: "blob" } });
    expect(await db.query("SELECT kind FROM events WHERE kind='asset.created'").all()).toHaveLength(2);
    const audit = await db.query<{ data: string }>("SELECT data FROM events WHERE kind='asset.created'").all();
    expect(JSON.stringify(audit)).not.toContain(explicit.summary);
  } finally {
    await runner?.close();
    await db.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 50 });
  }
});
