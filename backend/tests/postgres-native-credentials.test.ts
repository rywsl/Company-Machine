// @external-acceptance-file
import { expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resourceConnection } from "../src/external-resource-types";
import { inspectPortableFile } from "../src/business-package";
import { prepareArchiveRestore, rebindArchiveResources, recordArchiveInstallation } from "../src/archive-workflow";
import { openAsyncBusinessStore } from "../src/async-db";
import { canonicalJson, digestBytes } from "../src/legacy/foundation";
import { captureNativePostgres, restoreNativePostgres, verifyNativePostgresArchive } from "../src/postgres-native-resource";
import { postgresResource } from "../src/postgres-resource";
import { rewriteNativePostgresTar } from "../src/postgres-tar-credentials";
import type { BlobProvider } from "../src/providers";
import { closeAsyncStorage, createAsyncStorageProviders } from "../src/storage-factory";

const copyEscapes: Record<string, string> = { "\n": "\\n", "\r": "\\r", "\t": "\\t", "\\": "\\\\" };
const copy = (field: string) => field.replace(/[\n\r\t\\]/g, char => copyEscapes[char]);
const archive = (parts: [string, string][]) => Buffer.concat(parts.flatMap(([name, value]) => {
  const data = Buffer.from(value);
  const header = Buffer.alloc(512);
  header.write(name);
  header.write(data.length.toString(8).padStart(11, "0") + " ", 124);
  header.write("        ", 148);
  header.write("0", 156);
  header.write("ustar", 257);
  header.write(Array.from(header as Uint8Array).reduce((a, b) => a + b, 0).toString(8).padStart(7, "0") + " ", 148);
  return [header, data, Buffer.alloc((512 - data.length % 512) % 512)];
}).concat(Buffer.alloc(1024)));

const seller = "源库-secret\t\\with\na'quote\"";
const buyer = "导入值\\with\tnewlines\r\nand\"quotes";
const marker = "mao-credential-2026-12-15-marker";
const bytes = (text: string) => new TextEncoder().encode(text);
const digest = (value: unknown) => digestBytes(bytes(canonicalJson(value)));
const valueMarker = (id: string) => "__MAO_value_" + id + "__";
const refMarker = (id: string) => "__MAO_ref_" + id + "__";

async function restoreDocument(blob: BlobProvider, id: string, dump: Uint8Array, manifest: Uint8Array) {
  const files = await Promise.all([["postgresql-native.json", manifest], ["postgresql.dump", dump]].map(async ([key, value]) => ({
    key, ref: "cas://" + await blob.put(value as Uint8Array), size: (value as Uint8Array).byteLength, sensitivity: "sensitive",
  })));
  const content = {
    id: "postgres-store", adapter: "postgresql", required: true, dependsOn: [], status: "included",
    version: postgresResource.version, snapshotAt: "2026-12-15T00:00:00.000Z", sensitivity: "sensitive", files,
  };
  const decision = { policyVersion: "mao.composition/1", records: 1, redacted: 0, decisionDigest: digest("included") };
  return { system: { id }, externalResources: [{ ...content, review: { ...decision, digest: digest({ content, decision }) } }] };
}

test("deferred native PostgreSQL credential receipts persist only references scoped to the installed business", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-native-deferred-credentials-"));
  const env = { MAO_STORAGE_MODE: "local" };
  const storage = createAsyncStorageProviders({ root, env });
  const store = await openAsyncBusinessStore(storage);
  try {
    const firstId = randomUUID();
    const secondId = randomUUID();
    const unrelatedId = randomUUID();
    const firstRef = "vault://secret/" + randomUUID();
    const secondRef = "vault://secret/" + randomUUID();
    const unrelatedRef = "vault://secret/" + randomUUID();
    const input = "never-store-fixture-buyer-value";
    const doc = (name: string, id: string) => restoreDocument(storage.blob, name, bytes("native data fixture"),
      bytes(JSON.stringify({ format: "mao.postgresql-native/1", credentialPlaceholders: [valueMarker(id), refMarker(id)] })));
    const systems = [await store.createBusinessSystem({ name: "First test business" }), await store.createBusinessSystem({ name: "Second test business" })];
    const substitutions = [[firstId, firstRef], [secondId, secondRef], [unrelatedId, unrelatedRef]].flatMap(([id, ref]) =>
      [{ from: refMarker(id), to: ref }, { from: valueMarker(id), to: input }]);
    const reads: string[] = [];
    const secret = { ...storage.secret, get: async (ref: string) => { reads.push(ref); return ref === firstRef ? input : undefined; } };
    const context = { ...storage, store, root, env, substitutions };
    const docs = await Promise.all([doc("native-first", firstId), doc("native-second", secondId)]);
    const installations = await prepareArchiveRestore(docs, context, "workspace-test-install");
    expect(installations.map(item => item.results[0].status)).toEqual(["needs_binding", "needs_binding"]);
    for (const [position, system] of systems.entries()) {
      await store.transaction(db => recordArchiveInstallation(db, system.id, installations[position]));
    }
    const receipt = (id: string) => store.db.query<{results: string}>("SELECT results FROM archive_resource_installations WHERE business_system_id=?").get(id);
    const first = (await receipt(systems[0].id))!.results;
    const second = (await receipt(systems[1].id))!.results;
    expect(first).toContain(firstRef);
    expect(second).toContain(secondRef);
    for (const raw of [first, second]) {
      expect(raw).not.toContain(input);
      expect(raw).not.toContain(unrelatedRef);
    }
    expect(first).not.toContain(secondRef);
    expect(second).not.toContain(firstRef);
    const rebound = await rebindArchiveResources(systems[0].id, { ...context, secret: Object.assign(Object.create(storage.secret), secret) });
    expect(rebound).toEqual([{ id: "postgres-store", required: true, status: "needs_binding" }]);
    expect(reads).toEqual([firstRef]);
    expect((await receipt(systems[0].id))!.results).toBe(first);
  } finally {
    await closeAsyncStorage(storage);
    await rm(root, { force: true, recursive: true });
  }
});

test("native PostgreSQL TAR substitutes only COPY values and preserves all other bytes", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-native-credentials-"));
  try {
    const from = join(root, "source.tar");
    const portable = join(root, "portable.tar");
    const restored = join(root, "restore.tar");
    const toc = ["toc.dat", "PGDMP binary \0metadata"] as [string, string];
    const script = ["restore.sql", "-- keep byte identity\n"] as [string, string];
    const text = "host path /anywhere, password=inline-ordinary-value";
    function row(secret: string) {
      return "1\t\\N\t" + copy(text + secret) + "\t" + copy(JSON.stringify({ nested: secret })) + "\n\\.\n\n\n";
    }
    await Bun.write(from, archive([toc, ["23.dat", row(seller)], script]));
    let matches = 0;
    await rewriteNativePostgresTar(from, portable, [{ from: seller, to: marker, onMatch: () => { matches++; } }]);
    expect(matches).toBe(2);
    expect(new Uint8Array(await Bun.file(portable).arrayBuffer())).toEqual(new Uint8Array(archive([toc, ["23.dat", row(marker)], script])));
    await rewriteNativePostgresTar(portable, restored, [{ from: marker, to: buyer }]);
    expect(new Uint8Array(await Bun.file(restored).arrayBuffer())).toEqual(new Uint8Array(archive([toc, ["23.dat", row(buyer)], script])));
    await Bun.write(from, archive([toc, ["23.dat", row(seller)], ["restore.sql", seller]]));
    await expect(rewriteNativePostgresTar(from, join(root, "forbidden.tar"), [{ from: seller, to: marker }])).rejects.toThrow("unsupported");
    await Bun.write(from, archive([toc, ["23.dat", copy("\\x" + Buffer.from(seller).toString("hex")) + "\n\\.\n\n\n"], script]));
    await expect(rewriteNativePostgresTar(from, join(root, "binary.tar"), [{ from: seller, to: marker }])).rejects.toThrow("unsupported");
  } finally { await rm(root, { force: true, recursive: true }); }
});

const dsn = process.env.MAO_TEST_POSTGRES_NATIVE_DSN;
const dockerContainer = process.env.MAO_TEST_POSTGRES_NATIVE_CONTAINER;
if (dsn) test("live native PostgreSQL export and import preserves normal data and verifies buyer credentials and archive trust", { timeout: 50_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-native-credentials-live-"));
  const admin = new Bun.SQL(dsn, { max: 1 });
  const suffix = randomUUID().replace(/-/g, "");
  const sourceName = "mao_archive_src_" + suffix;
  const targetName = "mao_archive_dst_" + suffix;
  const url = new URL(dsn);
  const database = (name: string) => new URL("/" + name + url.search, url).href;
  const signingKey = randomBytes(32).toString("base64");
  const commandPrefix = dockerContainer ? ["docker", "exec", "-i", "-e", "PGHOST=127.0.0.1", "-e", "PGPORT=5432", "-e", "PGUSER", "-e", "PGPASSWORD", "-e", "PGDATABASE", dockerContainer] : [];
  const config = (name: string) => ({
    [resourceConnection]: { dsn: database(name), signingKey },
    dumpCommand: [...commandPrefix, "pg_dump"],
    restoreCommand: [...commandPrefix, "pg_restore"],
  });
  const src = new Bun.SQL(database(sourceName), { max: 1 });
  const dst = new Bun.SQL(database(targetName), { max: 1 });
  const storage = createAsyncStorageProviders({ root, env: { MAO_STORAGE_MODE: "local" } });
  const store = await openAsyncBusinessStore(storage);
  const credential = randomUUID();
  const linkedMarker = valueMarker(credential);
  const vaultRef = "vault://secret/" + randomUUID();
  const targetEnv = "MAO_TEST_NATIVE_CREDENTIALS_REBIND_TARGET_DSN";
  const originalTargetEnv = process.env[targetEnv];
  try {
    await admin.unsafe("CREATE DATABASE " + sourceName);
    await admin.unsafe("CREATE DATABASE " + targetName);
    await src.unsafe("CREATE TABLE sample (id integer primary key, text_value text, json_value jsonb, bytes bytea)");
    const ordinary = "普通行 password=ordinary-value ／ D:\\本地路径";
    const large = "ordinary-long-row".repeat(20000);
    await src.unsafe("INSERT INTO sample VALUES (1, $1, $2::text::jsonb, decode('0000ff','hex')), (2,$3,NULL,NULL), (3,$4,NULL,NULL)",
      ["before/" + seller + "/after", JSON.stringify({ nested: seller }), ordinary, large]);
    const parts = await captureNativePostgres(config(sourceName), "native-database", root, async item => item, true, [{ from: seller, to: linkedMarker }]);
    const files = new Map(parts!.map(part => [part.key, part.path]));
    const manifest = await verifyNativePostgresArchive(config(targetName), "native-database", files);
    expect(manifest.credentialPlaceholders).toEqual([linkedMarker]);
    expect(Buffer.from(await Bun.file(files.get("postgresql.dump")!).arrayBuffer()).includes(Buffer.from(seller))).toBe(false);
    await expect(restoreNativePostgres(config(targetName), "native-database", files, "archive-test")).rejects.toThrow("credentials must be configured");
    const manifestPath = files.get("postgresql-native.json")!;
    const originalManifest = await Bun.file(manifestPath).text();
    const tampered = JSON.parse(originalManifest);
    delete tampered.credentialPlaceholders;
    await Bun.write(manifestPath, JSON.stringify(tampered));
    await expect(restoreNativePostgres(config(targetName), "native-database", files, "archive-test", [{ from: linkedMarker, to: buyer }])).rejects.toThrow("trust binding");
    const trustedDumpDigest = (await inspectPortableFile(files.get("postgresql.dump")!)).digest;
    await expect(restoreNativePostgres({ ...config(targetName), trustedDumpDigest }, "native-database", files, "archive-test")).rejects.toThrow("credential binding");
    await Bun.write(manifestPath, originalManifest);
    expect((await dst.unsafe("SELECT to_regclass('public.sample') AS relation"))[0].relation).toBeNull();
    const context = { ...storage, root, store, env: {} };
    const source = "archive-source";
    const doc = await restoreDocument(storage.blob, source, new Uint8Array(await Bun.file(files.get("postgresql.dump")!).arrayBuffer()), bytes(originalManifest));
    const system = await store.createBusinessSystem({ name: "Restored native PostgreSQL business" });
    const [installation] = await prepareArchiveRestore([doc], { ...context, substitutions: [
      { from: linkedMarker, to: buyer }, { from: refMarker(credential), to: vaultRef },
    ] }, "archive-test");
    expect(installation.results[0].status).toBe("needs_binding");
    await store.transaction(db => recordArchiveInstallation(db, system.id, installation));
    process.env[targetEnv] = database(targetName);
    const bindings = join(root, "resource-config.json");
    await Bun.write(bindings, JSON.stringify({ format: "mao.business-resource-config/1", bindings: {
      [source]: { "postgres-store": { adapter: "postgresql", target: {
        mode: "native-database", dsnEnv: targetEnv, trustedDumpDigest, restoreCommand: config(targetName).restoreCommand,
      } } },
    } }));
    const configured = { ...context, env: { MAO_BUSINESS_RESOURCE_CONFIG: bindings } };
    expect((await rebindArchiveResources(system.id, configured))[0].status).toBe("needs_binding");
    expect((await dst.unsafe("SELECT to_regclass('public.sample') AS relation"))[0].relation).toBeNull();
    await storage.secret.put(vaultRef, buyer);
    const [rebound] = await rebindArchiveResources(system.id, configured);
    expect(rebound.status).toBe("restored");
    const persisted = await store.db.query<{results: string}>("SELECT results FROM archive_resource_installations WHERE business_system_id=?").get(system.id);
    expect(persisted!.results).not.toContain(vaultRef);
    expect(persisted!.results).not.toContain(buyer);
    const result = await dst.unsafe("SELECT text_value,json_value,encode(bytes,'hex') AS bytes FROM sample ORDER BY id");
    expect(result).toEqual([
      { text_value: "before/" + buyer + "/after", json_value: { nested: buyer }, bytes: "0000ff" },
      { text_value: ordinary, json_value: null, bytes: null },
      { text_value: large, json_value: null, bytes: null },
    ]);
    expect((await src.unsafe("SELECT text_value FROM sample WHERE id=1"))[0].text_value).toBe("before/" + seller + "/after");
  } finally {
    if (originalTargetEnv === undefined) delete process.env[targetEnv];
    else process.env[targetEnv] = originalTargetEnv;
    await closeAsyncStorage(storage);
    await Promise.all([src.close(), dst.close()]);
    await admin.unsafe("DROP DATABASE IF EXISTS " + sourceName);
    await admin.unsafe("DROP DATABASE IF EXISTS " + targetName);
    await admin.close();
    await rm(root, { force: true, recursive: true });
  }
});
