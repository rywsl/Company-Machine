import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { openAsyncBusinessStore } from "../src/async-db";
import { createAsyncStorageProviders, closeAsyncStorage } from "../src/storage-factory";
import { exportAsyncBusinessSystem, importAsyncBusinessSystem } from "../src/async-portability";

function env(root: string): NodeJS.ProcessEnv {
  return { MAO_STORAGE_MODE: "local", FACTORY_ROOT: root, MAO_SQLITE_DSN: "sqlite://:memory:" };
}

test("async business portability remaps business references across a provider boundary", async () => {
  const sourceRoot = mkdtempSync(join(tmpdir(), "mao-async-portability-source-"));
  const targetRoot = mkdtempSync(join(tmpdir(), "mao-async-portability-target-"));
  const sourceStorage = createAsyncStorageProviders({ root: sourceRoot, env: env(sourceRoot) });
  const targetStorage = createAsyncStorageProviders({ root: targetRoot, env: env(targetRoot) });
  const source = await openAsyncBusinessStore(sourceStorage);
  const target = await openAsyncBusinessStore(targetStorage);
  try {
    const system = await source.createBusinessSystem({ name: "Portable async system", metadata: { owner: "source" } });
    const project = await source.createIntake({ name: "Source project", businessSystemId: system.id, repoUrl: "https://github.com/example/project.git" });
    const unit = await source.createBusinessUnit({ id: "unit-source", businessSystemId: system.id, projectId: project.id, kind: "operator", name: "Builder", harnessRuntime: "claude-code", model: "test-model", status: "ready", metadata: {} });
    const artifact = await source.createArtifact({ projectId: project.id, sourceId: project.sources[0]?.id, recordType: "material", kind: "source", ref: "material://source", summary: "Source material", status: "sealed", inputs: [project.id], outputs: [unit.id], lineage: ["artifact://source"], files: [], metadata: { project_id: project.id, unit_id: unit.id } });
    const published = await source.changeGraphRelease(system.id, { kind: "apply", graph: { nodes: [{ id: unit.id }], edges: [] } });
    const releaseId = published.release!.id;
    expect((await source.createBusinessRun({ businessSystemId: system.id })).metadata.graphReleaseId).toBe(releaseId);

    const document = await exportAsyncBusinessSystem(source, system.id, async () => undefined);
    expect(document).toBeDefined();
    expect(JSON.stringify(document)).not.toContain(releaseId);
    const older = JSON.parse(JSON.stringify(document));
    older.system.metadata.graphReleaseId = releaseId;
    older.runs[0].metadata.graphReleaseId = releaseId;
    const imported = await importAsyncBusinessSystem(target, older);
    expect(imported.id).not.toBe(system.id);
    const importedProjects = await target.listProjects(imported.id);
    const importedUnits = await target.listBusinessUnits(imported.id);
    const importedArtifacts = await target.listBusinessSystemArtifacts(imported.id);
    expect(importedProjects).toHaveLength(1);
    expect(importedProjects[0].id).not.toBe(project.id);
    expect(importedUnits[0]?.projectId).toBe(importedProjects[0].id);
    expect(importedArtifacts[0]?.projectId).toBe(importedProjects[0].id);
    expect(importedArtifacts[0]?.id).not.toBe(artifact.id);
    expect(importedArtifacts[0]?.metadata).toMatchObject({ project_id: importedProjects[0].id, unit_id: importedUnits[0]?.id });
    const importedSystem = await target.getBusinessSystem(imported.id);
    expect(JSON.stringify(importedSystem?.metadata)).not.toContain(releaseId);
    const { baseRevision, ...importedReleases } = (await target.listGraphReleases(imported.id))!;
    expect(baseRevision).toMatch(/^[0-9a-f]{64}$/);
    expect(importedReleases).toEqual({ items: [], activeReleaseId: null, architectureManaged: false });
    const importedGraph = importedSystem?.metadata.graph as { nodes?: Array<{ id?: string }> } | undefined;
    expect(importedGraph?.nodes?.[0]?.id).toBe(importedUnits[0]?.id);
  } finally {
    await source.close();
    await target.close();
    await closeAsyncStorage(sourceStorage);
    await closeAsyncStorage(targetStorage);
    rmSync(sourceRoot, { recursive: true, force: true });
    rmSync(targetRoot, { recursive: true, force: true });
  }
});

test("async import installs file grants and rejects host-bound source references", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-async-portability-files-"));
  const storage = createAsyncStorageProviders({ root, env: env(root) });
  const store = await openAsyncBusinessStore(storage);
  try {
    const digest = "sha256:" + "a".repeat(64);
    const document = {
      schema: "mao.business-system/1",
      system: { id: "source-system", name: "Files" },
      projects: [{ id: "source-project", name: "Project", sources: [{ id: "source-source", kind: "repo_url", ref: "C:\\\\private\\repo" }], secretRequests: [] }],
      units: [],
      records: [{ id: "source-record", projectId: "source-project", sourceId: "source-source", kind: "output", recordType: "artifact", ref: "artifact://source-record", files: [{ ref: `cas://${digest}`, digest, mediaType: "text/plain" }] }],
      conversions: [],
      runs: [],
    };
    const imported = await importAsyncBusinessSystem(store, document, { blobSizes: new Map([[digest, 12]]) });
    const projects = await store.listProjects(imported.id);
    expect(projects[0]?.sources[0]?.repoUrl).toBeUndefined();
    const artifacts = await store.listBusinessSystemArtifacts(imported.id);
    const grants = await store.artifactFileGrants(artifacts.map((artifact) => artifact.id));
    expect(grants).toHaveLength(1);
    expect(grants[0]).toMatchObject({ digest, size: 12, position: 0 });
  } finally {
    await store.close();
    await closeAsyncStorage(storage);
    rmSync(root, { recursive: true, force: true });
  }
});

test("async import rolls back state when a later record is invalid", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-async-portability-rollback-"));
  const storage = createAsyncStorageProviders({ root, env: env(root) });
  const store = await openAsyncBusinessStore(storage);
  try {
    const document = {
      schema: "mao.business-system/1",
      system: { id: "source-system", name: "Rollback" },
      projects: [{ id: "source-project", name: "Project", sources: [], secretRequests: [] }],
      units: [],
      records: [{ id: "source-record", projectId: "missing-project", kind: "output" }],
      conversions: [],
      runs: [],
    };
    await expect(importAsyncBusinessSystem(store, document)).rejects.toThrow();
    expect(await store.listBusinessSystems()).toHaveLength(0);
    expect(await store.listProjects()).toHaveLength(0);
  } finally {
    await store.close();
    await closeAsyncStorage(storage);
    rmSync(root, { recursive: true, force: true });
  }
});
