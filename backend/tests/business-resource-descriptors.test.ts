import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { captureArchiveCredentialBindings, restoreArchiveCredentialBindings } from "../src/archive-credential-bindings";
import { openAsyncBusinessStore } from "../src/async-db";
import { describeBusinessResource, listBusinessResourceGrants } from "../src/business-resource-grants";
import { closeAsyncStorage, createAsyncStorageProviders } from "../src/storage-factory";

test("normalizes external resource metadata without exposing secret values", () => {
  expect(describeBusinessResource({
    id: "github-token",
    kind: "secret",
    metadata: {
      provider: "github",
      auth_kind: "api_key",
      capabilities: ["git.clone", "git.clone", "unsafe value"],
      value: "must-never-be-read",
    },
    binding: { projectId: "project-1" },
  })).toEqual({
    id: "github-token",
    kind: "secret",
    provider: "github",
    authKind: "api_key",
    capabilities: ["git.clone"],
    binding: { projectId: "project-1" },
  });
});

test("uses generic defaults for browser accounts and machines", () => {
  expect(describeBusinessResource({ id: "account-1", kind: "browser_account" })).toMatchObject({
    provider: "browser", authKind: "browser", capabilities: [],
  });
  expect(describeBusinessResource({ id: "machine-1", kind: "machine" })).toMatchObject({
    provider: "machine", authKind: "machine", capabilities: [],
  });
});

test("archive credential bindings remap owned requests and ask for new credentials at ownership boundaries", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-archive-credential-bindings-"));
  const storage = createAsyncStorageProviders({
    root, env: { MAO_STORAGE_MODE: "local", FACTORY_ROOT: root, MAO_SQLITE_DSN: "sqlite://:memory:" },
  });
  const store = await openAsyncBusinessStore(storage);
  try {
    const source = await store.createBusinessSystem({ name: "Source" });
    const foreign = await store.createBusinessSystem({ name: "Foreign" });
    const target = await store.createBusinessSystem({ name: "Target" });
    const sourceProject = await store.createProject({ businessSystemId: source.id, name: "Source project" });
    const sourceNeighbor = await store.createProject({ businessSystemId: source.id, name: "Neighbor project" });
    const foreignProject = await store.createProject({ businessSystemId: foreign.id, name: "Foreign project" });
    const targetProject = await store.createProject({ businessSystemId: target.id, name: "Target project" });
    const createUnit = (id: string, businessSystemId: string, projectId?: string) =>
      store.createBusinessUnit({ id, businessSystemId, projectId, name: id, kind: "operator", status: "ready", metadata: {} });
    const sourceUnit = await createUnit("source-unit", source.id, sourceProject.id);
    const standalone = await createUnit("standalone-unit", source.id);
    const foreignUnit = await createUnit("foreign-unit", foreign.id, foreignProject.id);
    const targetUnit = await createUnit("target-unit", target.id, targetProject.id);
    const targetStandalone = await createUnit("target-standalone", target.id);
    const createRequest = (projectId: string, name: string) =>
      store.createSecretRequest({ projectId, name, vaultRef: "vault://secret/" + store.uuid() });
    const localRequest = await createRequest(sourceProject.id, "PROJECT_CREDENTIAL");
    const crossProjectRequest = await createRequest(sourceNeighbor.id, "NEIGHBOR_CREDENTIAL");
    const externalRequest = await createRequest(foreignProject.id, "FOREIGN_CREDENTIAL");
    const targetRequest = await createRequest(targetProject.id, localRequest.name);
    const existingTargetRequest = await createRequest(targetProject.id, "EXISTING_CREDENTIAL");
    await store.db.query("UPDATE secret_requests SET status='available' WHERE id IN (?,?)").run(localRequest.id, existingTargetRequest.id);
    const timestamp = store.timestamp();
    const insertGrant = (unitId: string, name: string, kind: string, resourceId: string, revokedAt: string | null = null) =>
      store.db.query("INSERT INTO business_resource_grants(unit_id,binding_name,kind,resource_id,revoked_at,updated_at) VALUES (?,?,?,?,?,?)")
        .run(unitId, name, kind, resourceId, revokedAt, timestamp);
    await insertGrant(sourceUnit.id, "LOCAL_ALIAS", "secret", localRequest.id);
    await insertGrant(sourceUnit.id, "CROSS_PROJECT_KEY", "secret", crossProjectRequest.id);
    await insertGrant(sourceUnit.id, "EXTERNAL_KEY", "secret", externalRequest.id);
    await insertGrant(standalone.id, "EXTERNAL_KEY", "secret", externalRequest.id);
    await insertGrant(sourceUnit.id, "BROWSER_ACCOUNT", "browser_account", "account");
    await insertGrant(sourceUnit.id, "REVOKED_KEY", "secret", localRequest.id, timestamp);
    await insertGrant(foreignUnit.id, "FOREIGN_UNIT_KEY", "secret", externalRequest.id);
    const bindings = await captureArchiveCredentialBindings(store.db, source.id, new Set([localRequest.id, crossProjectRequest.id, externalRequest.id]));
    expect(bindings).toEqual([
      { unitId: sourceUnit.id, name: "CROSS_PROJECT_KEY" },
      { unitId: sourceUnit.id, name: "EXTERNAL_KEY" },
      { unitId: sourceUnit.id, name: "LOCAL_ALIAS", requestId: localRequest.id },
      { unitId: standalone.id, name: "EXTERNAL_KEY" },
    ]);
    const serialized = JSON.stringify(bindings);
    for (const request of [crossProjectRequest, externalRequest]) {
      expect(serialized).not.toContain(request.id);
      expect(serialized).not.toContain(request.projectId);
      expect(serialized).not.toContain(request.name);
    }
    for (const request of [localRequest, crossProjectRequest, externalRequest]) expect(serialized).not.toContain(request.vaultRef);

    const options = {
      systemId: target.id,
      unitIds: new Map([[sourceUnit.id, targetUnit.id], [standalone.id, targetStandalone.id]]),
      requestIds: new Map([[localRequest.id, targetRequest.id]]),
      timestamp, uuid: store.uuid,
    };
    await expect(store.transaction(db => restoreArchiveCredentialBindings(db, [
      bindings[0], { ...bindings[0], requestId: localRequest.id },
    ], options))).rejects.toThrow("duplicate archived credential binding");
    await expect(store.transaction(db => restoreArchiveCredentialBindings(db, [
      bindings[0], { unitId: sourceUnit.id, name: "PATH" },
    ], options))).rejects.toThrow("invalid archived credential binding");
    await expect(store.transaction(db => restoreArchiveCredentialBindings(db, [
      bindings[0], { unitId: sourceUnit.id, name: "ILLEGAL_LINK", requestId: externalRequest.id },
    ], { ...options, requestIds: new Map([[externalRequest.id, externalRequest.id]]) }))).rejects.toThrow("outside the binding scope");
    await expect(store.transaction(db => restoreArchiveCredentialBindings(db, [
      { unitId: sourceUnit.id, name: "ILLEGAL_LINK", requestId: localRequest.id },
    ], { ...options, requestIds: new Map([[localRequest.id, existingTargetRequest.id]]) }))).rejects.toThrow("outside the binding scope");
    expect(await store.listProjects(target.id)).toHaveLength(1);
    expect(await listBusinessResourceGrants(store.db, targetUnit.id)).toEqual([]);

    await store.transaction(db => restoreArchiveCredentialBindings(db, bindings, options));
    const projects = await store.listProjects(target.id);
    expect(projects).toHaveLength(2);
    const requirementsProject = projects.find(project => project.id !== targetProject.id)!;
    const requirements = await store.listSecretRequests(requirementsProject.id);
    expect(requirements.map(request => request.name).sort()).toEqual(["CROSS_PROJECT_KEY", "EXTERNAL_KEY", "EXTERNAL_KEY_2"]);
    for (const item of requirements) {
      expect(item.status).toBe("requested");
      expect(item.vaultRef).not.toBe(externalRequest.vaultRef);
    }
    const restored = await listBusinessResourceGrants(store.db, targetUnit.id);
    expect(restored).toContainEqual({ kind: "secret", name: "LOCAL_ALIAS", resourceId: targetRequest.id });
    expect(restored.map(item => item.name)).toEqual(["CROSS_PROJECT_KEY", "EXTERNAL_KEY", "LOCAL_ALIAS"]);
    expect(await listBusinessResourceGrants(store.db, targetStandalone.id)).toEqual([{
      kind: "secret", name: "EXTERNAL_KEY", resourceId: requirements.find(item => item.name === "EXTERNAL_KEY_2")!.id,
    }]);
    const reexport = await captureArchiveCredentialBindings(store.db, target.id, new Set([targetRequest.id, ...requirements.map(({ id }) => id)]));
    expect(reexport).toHaveLength(4);
    expect(reexport.every(binding => binding.requestId)).toBe(true);
  } finally {
    await store.close();
    await closeAsyncStorage(storage);
    rmSync(root, { recursive: true, force: true });
  }
});
