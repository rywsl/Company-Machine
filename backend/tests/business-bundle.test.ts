import { expect, test } from "bun:test";
import { join } from "node:path";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { closeAsyncStorage, createAsyncStorageProviders } from "../src/storage-factory";
import { openAsyncBusinessStore } from "../src/async-db";
import { exportBusinessBundle, importBusinessBundle } from "../src/business-bundle";

const env = (root: string): NodeJS.ProcessEnv => ({ MAO_STORAGE_MODE: "local", FACTORY_ROOT: root, MAO_SQLITE_DSN: `sqlite://${join(root, "state.db")}` });

test("exports and imports multiple selected business systems as one ZIP bundle", async () => {
  const sourceRoot = mkdtempSync(join(tmpdir(), "mao-bundle-source-"));
  const targetRoot = mkdtempSync(join(tmpdir(), "mao-bundle-target-"));
  const sourceStorage = createAsyncStorageProviders({ root: sourceRoot, env: env(sourceRoot) });
  const targetStorage = createAsyncStorageProviders({ root: targetRoot, env: env(targetRoot) });
  const source = await openAsyncBusinessStore(sourceStorage);
  const target = await openAsyncBusinessStore(targetStorage);
  try {
    const alpha = await source.createBusinessSystem({ name: "Alpha" });
    const beta = await source.createBusinessSystem({ name: "Beta" });
    const alphaProject = await source.createProject({ businessSystemId: alpha.id, name: "Alpha project" });
    const betaProject = await source.createProject({ businessSystemId: beta.id, name: "Beta project" });
    const payload = new TextEncoder().encode("shared bundle payload");
    const digest = await sourceStorage.blob.put(payload);
    await source.createArtifact({ projectId: alphaProject.id, recordType: "artifact", kind: "output", ref: "artifact://shared", summary: "shared", status: "sealed", files: [{ ref: `cas://${digest}`, mediaType: "text/plain", digest }], metadata: {} });
    await source.createArtifact({ projectId: betaProject.id, recordType: "artifact", kind: "output", ref: "artifact://shared", summary: "shared", status: "sealed", files: [{ ref: `cas://${digest}`, mediaType: "text/plain", digest }], metadata: {} });
    const exported = await exportBusinessBundle({ store: source, root: sourceRoot, blob: sourceStorage.blob, secret: sourceStorage.secret }, [{ id: alpha.id }, { id: beta.id }]);
    expect(exported.manifest.systems).toHaveLength(2);
    expect(exported.manifest.blobs).toHaveLength(1);
    expect(exported.archive[0]).toBe(0x50);
    expect(exported.archive[1]).toBe(0x4b);
    const imported = await importBusinessBundle({ store: target, root: targetRoot, blob: targetStorage.blob, secret: targetStorage.secret }, exported.archive);
    expect(imported.systems).toHaveLength(2);
    expect(new Set(imported.systems.map(({ sourceId }) => sourceId))).toEqual(new Set([alpha.id, beta.id]));
    expect(new Set((await target.listBusinessSystems()).map(({ id }) => id))).not.toEqual(new Set([alpha.id, beta.id]));
    expect(await targetStorage.blob.exists(digest)).toBe(true);
  } finally {
    await source.close();
    await target.close();
    await closeAsyncStorage(sourceStorage);
    await closeAsyncStorage(targetStorage);
    rmSync(sourceRoot, { recursive: true, force: true });
    rmSync(targetRoot, { recursive: true, force: true });
  }
});
