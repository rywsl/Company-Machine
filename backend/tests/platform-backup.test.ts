import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createAsyncStorageProviders, closeAsyncStorage } from "../src/storage-factory";
import { openAsyncBusinessStore } from "../src/async-db";
import { createPlatformBackup, restorePlatformBackup, verifyPlatformBackup } from "../src/platform-backup";

const env = (root: string): NodeJS.ProcessEnv => ({ MAO_STORAGE_MODE: "local", FACTORY_ROOT: root, MAO_SQLITE_DSN: `sqlite://${join(root, "state.db")}` });

test("platform backup exports and restores multiple business systems with CAS closure", async () => {
  const sourceRoot = mkdtempSync(join(tmpdir(), "mao-platform-source-"));
  const targetRoot = mkdtempSync(join(tmpdir(), "mao-platform-target-"));
  const backup = join(sourceRoot, "platform-backup");
  const sourceStorage = createAsyncStorageProviders({ root: sourceRoot, env: env(sourceRoot) });
  const targetStorage = createAsyncStorageProviders({ root: targetRoot, env: env(targetRoot) });
  const source = await openAsyncBusinessStore(sourceStorage);
  const target = await openAsyncBusinessStore(targetStorage);
  try {
    for (const name of ["Alpha", "Beta"]) {
      const system = await source.createBusinessSystem({ name });
      const project = await source.createProject({ businessSystemId: system.id, name: `${name} project` });
      await source.createArtifact({ projectId: project.id, recordType: "material", kind: "input", ref: `material://${name.toLowerCase()}`, summary: name, status: "sealed", files: [], metadata: {} });
    }
    const payload = new TextEncoder().encode("portable payload");
    const digest = await sourceStorage.blob.put(payload);
    const first = (await source.listBusinessSystems())[0];
    const project = (await source.listProjects(first.id))[0];
    await source.createArtifact({ projectId: project.id, recordType: "artifact", kind: "output", ref: "artifact://payload", summary: "payload", status: "sealed", files: [{ ref: `cas://${digest}`, mediaType: "text/plain", digest }], metadata: {} });
    const manifest = await createPlatformBackup(backup, { store: source, blob: sourceStorage.blob, stateProvider: "sqlite" });
    expect(manifest.format).toBe("mao-platform-backup/1");
    expect(manifest.systems).toHaveLength(2);
    expect(manifest.blobs).toHaveLength(1);
    expect((await verifyPlatformBackup(backup)).ok).toBe(true);
    const result = await restorePlatformBackup(backup, { store: target, blob: targetStorage.blob });
    expect(result.imported).toHaveLength(2);
    expect(await target.listBusinessSystems()).toHaveLength(2);
    expect(await targetStorage.blob.exists(digest)).toBe(true);
  } finally {
    await source.close(); await target.close();
    await closeAsyncStorage(sourceStorage); await closeAsyncStorage(targetStorage);
    rmSync(sourceRoot, { recursive: true, force: true }); rmSync(targetRoot, { recursive: true, force: true });
  }
});

test("platform restore rolls back all systems and newly staged blobs on import failure", async () => {
  const sourceRoot = mkdtempSync(join(tmpdir(), "mao-platform-rollback-source-"));
  const targetRoot = mkdtempSync(join(tmpdir(), "mao-platform-rollback-target-"));
  const backup = join(sourceRoot, "backup");
  const sourceStorage = createAsyncStorageProviders({ root: sourceRoot, env: env(sourceRoot) });
  const targetStorage = createAsyncStorageProviders({ root: targetRoot, env: env(targetRoot) });
  const source = await openAsyncBusinessStore(sourceStorage); const target = await openAsyncBusinessStore(targetStorage);
  try {
    const system = await source.createBusinessSystem({ name: "Rollback" });
    await source.createProject({ businessSystemId: system.id, name: "Project" });
    await createPlatformBackup(backup, { store: source, blob: sourceStorage.blob });
    const manifestPath = join(backup, "manifest.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    const systemPath = join(backup, manifest.systems[0].path);
    writeFileSync(systemPath, JSON.stringify({ schema: "mao.business-system/1", system: { name: "Broken" }, projects: [{ name: "bad", sources: [{ kind: "unknown" }] }] }));
    const bytes = readFileSync(systemPath); const digest = `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
    manifest.systems[0].digest = digest; manifest.systems[0].size = bytes.byteLength;
    const file = manifest.files.find((item: { path: string }) => item.path === manifest.systems[0].path); file.digest = digest; file.size = bytes.byteLength;
    writeFileSync(manifestPath, JSON.stringify(manifest));
    await expect(restorePlatformBackup(backup, { store: target, blob: targetStorage.blob })).rejects.toThrow();
    expect(await target.listBusinessSystems()).toHaveLength(0);
  } finally {
    await source.close(); await target.close(); await closeAsyncStorage(sourceStorage); await closeAsyncStorage(targetStorage);
    rmSync(sourceRoot, { recursive: true, force: true }); rmSync(targetRoot, { recursive: true, force: true });
  }
});

test("platform verification rejects manifest path traversal", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-platform-path-"));
  try {
    writeFileSync(join(root, "manifest.json"), JSON.stringify({
      format: "mao-platform-backup/1",
      protection: { mode: "plaintext", envelope: "portable" },
      isolation: { scope: "platform", identities: "remapped", secrets: "references-only", runtime: "reset", host: "omitted" },
      source: { blobProvider: "local", systemCount: 0 }, systems: [{ sourceId: "x", path: "../escape.json", digest: "sha256:" + "a".repeat(64), size: 0 }], blobs: [], files: [],
    }));
    expect((await verifyPlatformBackup(root)).ok).toBe(false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

