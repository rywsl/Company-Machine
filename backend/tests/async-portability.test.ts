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
    await source.updateBusinessSystemMetadata(system.id, { graph: { nodes: [{ id: unit.id }], edges: [{ source: unit.id, target: unit.id }] } });

    const document = await exportAsyncBusinessSystem(source, system.id, async () => undefined);
    expect(document).toBeDefined();
    const imported = await importAsyncBusinessSystem(target, document!);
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
