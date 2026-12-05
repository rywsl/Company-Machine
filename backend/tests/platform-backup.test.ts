import { expect, test } from "bun:test";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { createAsyncStorageProviders, closeAsyncStorage } from "../src/storage-factory";
import { openAsyncBusinessStore } from "../src/async-db";
import { createPlatformBackup, restorePlatformBackup, verifyPlatformBackup } from "../src/platform-backup";
import { acceptAsyncBusinessSystem } from "../src/async-portability";
import { AsyncBusinessKernel } from "../src/async-kernel";
import { AsyncOperatorCoordinator } from "../src/async-coordinators";
import { LocalProvider } from "../src/legacy/sandbox";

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
    const machine = await source.createBusinessUnit({ id: source.uuid(), businessSystemId: first.id, projectId: project.id, kind: "machine", name: "Tracker", status: "ready", metadata: {} });
    await source.db.query("INSERT INTO authored_machine_state(unit_id,revision,value) VALUES (?,?,?)").run(machine.id, 3, JSON.stringify({ cursor: "external-post-42" }));
    const other = (await source.listBusinessSystems()).find(item => item.id !== first.id)!;
    await source.mutateFactoryLink({sourceSystemId: first.id, targetSystemId: other.id}, true);
    const manifest = await createPlatformBackup(backup, { store: source, blob: sourceStorage.blob, stateProvider: "sqlite" });
    expect(manifest.format).toBe("mao-platform-backup/1");
    expect(manifest.systems).toHaveLength(2);
    expect(manifest.blobs).toHaveLength(1);
    expect((await verifyPlatformBackup(backup)).ok).toBe(true);
    const result = await restorePlatformBackup(backup, { store: target, blob: targetStorage.blob });
    expect(result.imported).toHaveLength(2);
    expect(manifest.inventory?.tree.children).toHaveLength(2);
    const restored = result.imported.find(item => item.name === first.name)!;
    const restoredMachine = (await target.listBusinessUnits(restored.id)).find(item => item.name === "Tracker")!;
    expect(restoredMachine.id).not.toBe(machine.id);
    expect(await target.db.query("SELECT revision,value FROM authored_machine_state WHERE unit_id=?").get(restoredMachine.id)).toMatchObject({revision: 3, value: '{"cursor":"external-post-42"}'});
    expect(await target.listFactoryLinks()).toEqual([{sourceSystemId: restored.id, targetSystemId: result.imported.find(item => item.name === other.name)!.id}]);
    expect(await target.listBusinessSystems()).toHaveLength(2);
    expect(await targetStorage.blob.exists(digest)).toBe(true);
  } finally {
    await source.close(); await target.close();
    await closeAsyncStorage(sourceStorage); await closeAsyncStorage(targetStorage);
    rmSync(sourceRoot, { recursive: true, force: true }); rmSync(targetRoot, { recursive: true, force: true });
  }
});
test("platform restore rolls back all systems on import failure", async () => {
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

test("failed restore preserves a shared CAS object already adopted by another state provider", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-platform-shared-cas-"));
  const sourceRoot = join(root, "source");
  const firstRoot = join(root, "first");
  const secondRoot = join(root, "second");
  const backup = join(root, "backup");
  const sourceStorage = createAsyncStorageProviders({ root: sourceRoot, env: env(sourceRoot) });
  const firstStorage = createAsyncStorageProviders({ root: firstRoot, env: env(firstRoot) });
  const secondStorage = createAsyncStorageProviders({ root: secondRoot, env: env(secondRoot) });
  const [source, first, second] = await Promise.all([
    openAsyncBusinessStore(sourceStorage), openAsyncBusinessStore(firstStorage), openAsyncBusinessStore(secondStorage),
  ]);
  try {
    const system = await source.createBusinessSystem({ name: "Shared CAS" });
    const project = await source.createProject({ businessSystemId: system.id, name: "Project" });
    const bytes = new TextEncoder().encode("shared payload");
    const digest = await sourceStorage.blob.put(bytes);
    const artifact = await source.createArtifact({ projectId: project.id, recordType: "material", kind: "input", ref: "material://shared", status: "sealed",
      files: [{ ref: `cas://${digest}`, digest }], metadata: {} });
    await source.registerArtifactFiles(artifact.id, [{ position: 0, digest, size: bytes.length }]);
    await createPlatformBackup(backup, { store: source, blob: sourceStorage.blob });

    const shared = firstStorage.blob;
    const transaction = first.transaction.bind(first);
    first.transaction = (work) => transaction(async (database) => {
      await work(database);
      await restorePlatformBackup(backup, { store: second, blob: shared });
      throw new Error("first restore interrupted before commit");
    });
    await expect(restorePlatformBackup(backup, { store: first, blob: shared })).rejects.toThrow("first restore interrupted before commit");
    expect(await first.listBusinessSystems()).toHaveLength(0);
    const [restored] = await second.listBusinessSystems();
    const [adopted] = await second.listBusinessSystemArtifacts(restored.id);
    expect(await second.artifactFileGrants([adopted.id])).toMatchObject([{ digest, size: bytes.length }]);
    expect(await shared.get(digest)).toEqual(bytes);
  } finally {
    await Promise.all([source.close(), first.close(), second.close()]);
    await Promise.all([sourceStorage, firstStorage, secondStorage].map(closeAsyncStorage));
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("restored connectors use buyer secrets and activate after the Registry Gate passes", { timeout: 20_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-platform-connectors-"));
  const sourceRoot = join(root, "source");
  const targetRoot = join(root, "target");
  const backup = join(root, "backup");
  const registry = join(sourceRoot, "registry");
  cpSync(resolve("tests/fixtures/registry-m2"), registry, { recursive: true });
  const line = join(registry, "lines", "note-trigger.yaml");
  writeFileSync(line, readFileSync(line, "utf8").replace("  trigger:", "    outputs: {result: {from: upper.note, type: note.text@1}}\n  trigger:"));
  const sourceStorage = createAsyncStorageProviders({ root: sourceRoot, env: env(sourceRoot) });
  const targetStorage = createAsyncStorageProviders({ root: targetRoot, env: env(targetRoot) });
  const source = await openAsyncBusinessStore(sourceStorage);
  const target = await openAsyncBusinessStore(targetStorage);
  let kernel: AsyncBusinessKernel | undefined;
  let worker: AsyncOperatorCoordinator | undefined;
  try {
    const system = await source.createBusinessSystem({ name: "Connected system", metadata: {
      kernel: { registry_root: registry, line: "note-trigger@1", inputs: { note: "material://portable-note" } },
    } });
    const project = await source.createProject({ businessSystemId: system.id, name: "Connected project" });
    const bytes = new TextEncoder().encode("portable note\n");
    const digest = await sourceStorage.blob.put(bytes);
    const artifact = await source.createArtifact({ projectId: project.id, recordType: "material", kind: "note.text@1.0", ref: "material://portable-note", status: "sealed",
      files: [{ ref: `cas://${digest}`, path: "note.txt", digest }], metadata: {} });
    await source.registerArtifactFiles(artifact.id, [{ position: 0, digest, size: bytes.length }]);
    await source.createBusinessUnit({ id: "connected-machine", businessSystemId: system.id, projectId: project.id, kind: "machine", name: "Connected machine", status: "ready", metadata: {} });
    const oldIngressRef = "vault://secret/seller-ingress";
    const oldDeliveryRef = "vault://secret/seller-delivery";
    await sourceStorage.secret.put(oldIngressRef, "seller-ingress-credential");
    await sourceStorage.secret.put(oldDeliveryRef, "seller-delivery-credential");
    await source.createIngressRoute({ businessSystemId: system.id, projectId: project.id, route: "portable-note", sourceKind: "external",
      authKind: "bearer", secretRef: oldIngressRef, targetLine: "note-trigger@1", inputPort: "note", bodyLimit: 1024, rateLimit: 10, replayWindowSeconds: 60, enabled: true });
    const time = source.timestamp();
    await source.createDeliveryWebhook({ id: "portable-delivery", businessSystemId: system.id, projectId: project.id, targetUrl: "https://example.com/portable-delivery",
      eventTypes: JSON.stringify(["run.completed", "conversion.completed"]), secretRef: oldDeliveryRef, authKind: "bearer", enabled: true,
      maxAttempts: 3, backoffSeconds: 1, timeoutSeconds: 5, createdAt: time, updatedAt: time });

    await createPlatformBackup(backup, { store: source, blob: sourceStorage.blob, root: sourceRoot, readSecret: (ref) => sourceStorage.secret.get(ref) });
    const restored = await restorePlatformBackup(backup, { store: target, blob: targetStorage.blob, root: targetRoot });
    const [{ id }] = restored.imported;
    const [route] = await target.listIngressRoutes(id);
    const [delivery] = await target.listDeliveryWebhooks(id);
    expect(route).toMatchObject({ route: "portable-note", enabled: false });
    expect(delivery).toMatchObject({ target_url: "https://example.com/portable-delivery", enabled: 0 });
    expect(route.secretRef).not.toBe(oldIngressRef);
    expect(delivery.secret_ref).not.toBe(oldDeliveryRef);
    await target.updateBusinessSystemMetadata(id, { portability: { state: "accepted" } });
    await expect(target.createBusinessRunResult({ businessSystemId: id })).rejects.toThrow("BUSINESS_ACCEPTANCE_REQUIRED");
    kernel = await AsyncBusinessKernel.open({ store: target, blob: targetStorage.blob, root: targetRoot,
      provider: new LocalProvider({ "count-text": [Bun.argv[0], resolve("tests/fakes/tools/count_text.ts")],
        "upper-text": [Bun.argv[0], resolve("tests/fakes/tools/upper_text.ts")] }) });
    const validate = (item: Parameters<AsyncBusinessKernel["acceptPortableSystem"]>[0], admitInputs: boolean) => kernel!.acceptPortableSystem(item, admitInputs);
    const runKey = "buyer-restore";
    await expect(acceptAsyncBusinessSystem(target, id, targetStorage.secret, validate, { run_key: runKey })).rejects.toThrow("buyer resources must be configured");
    const [restoredProject] = await target.listProjects(id);
    const requests = await target.listSecretRequests(restoredProject.id);
    expect(requests).toHaveLength(2);
    for (const [index, request] of requests.entries()) {
      await targetStorage.secret.put(request.vaultRef, "buyer-credential-" + index);
      await target.markSecretAvailable(request.id);
    }
    await expect(acceptAsyncBusinessSystem(target, id, targetStorage.secret, validate, { run_key: runKey, kernel_inputs: { note: "material://unknown" } })).rejects.toThrow();
    expect((await target.listIngressRoutes(id))[0].enabled).toBe(false);
    expect((await target.listDeliveryWebhooks(id))[0].enabled).toBe(0);
    const pending = await acceptAsyncBusinessSystem(target, id, targetStorage.secret, validate, { run_key: runKey });
    expect(pending).toMatchObject({ state: "needs_acceptance", runStatus: "queued" });
    expect((await target.listDeliveryWebhooks(id))[0].enabled).toBe(0);
    worker = new AsyncOperatorCoordinator({ store: target, machine: async (runId, unitId, store, claimId, signal) => {
      const result = await kernel!.execute(runId, unitId, signal, claimId);
      await store.completeUnitRun(unitId, "completed", result.outputs, undefined, claimId, result.artifacts);
    } });
    await worker.dispatch(String(pending.runId));
    expect((await target.getBusinessRun(String(pending.runId)))?.status).toBe("completed");
    expect(await acceptAsyncBusinessSystem(target, id, targetStorage.secret, validate, { run_key: runKey })).toMatchObject({
      state: "accepted", admitted: 1, acceptanceRunId: pending.runId,
    });
    expect((await target.listIngressRoutes(id))[0].enabled).toBe(true);
    expect((await target.listDeliveryWebhooks(id))[0].enabled).toBe(1);
    const acceptanceEvents = (await target.eventsAfter()).filter(({ type, data }) =>
      ["run.completed", "conversion.completed"].includes(type) && (data as { runId?: string }).runId === pending.runId);
    expect(acceptanceEvents.map(({ type }) => type).sort()).toEqual(["conversion.completed", "run.completed"]);
    for (const event of acceptanceEvents) expect(await target.listEventDeliveryWebhooks(id, event)).toEqual([]);
    expect((await target.createBusinessRunResult({ businessSystemId: id })).run.status).toBe("queued");
  } finally {
    await worker?.close();
    await kernel?.close();
    await source.close(); await target.close();
    await closeAsyncStorage(sourceStorage); await closeAsyncStorage(targetStorage);
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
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
