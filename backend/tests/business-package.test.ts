import { expect, test } from "bun:test";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createApp } from "../src/server";
import { businessPackageBlob, createBusinessPackage, readBusinessPackage } from "../src/business-package";
import { readBusinessBundleDirectory } from "../src/business-bundle";
import { extractBusinessTar, extractBusinessZip } from "../src/business-archive-files";
import { listBusinessResourceGrants } from "../src/business-resource-grants";
import { digestBytes } from "../src/legacy/foundation";
import { Warehouse } from "../src/legacy/warehouse";
import { createMaterialFileStage } from "../src/material-files";
import { VaultStore } from "../src/vault";
import { LocalBlobProvider } from "../src/providers";
import { createAsyncApp } from "../src/async-server";
import { openAsyncBusinessStore } from "../src/async-db";
import { closeAsyncStorage, createAsyncStorageProviders } from "../src/storage-factory";
import { LocalProvider } from "../src/legacy/sandbox";
import type { AsyncBusinessStore } from "../src/async-db";
import type { HumanActionCard } from "../src/human-action-cards";
import { AsyncOperatorCoordinator } from "../src/async-coordinators";

const bundleEndpoint = "http://localhost/api/v1/business-bundles/installation";

async function legacyBundleFixture(app: ReturnType<typeof createAsyncApp>) {
  const store = await app.store;
  await store.saveHarnessProfile({ role: "operator", runtime: "claude-code", model: "fixture" });
  const members = [];
  for (const name of ["first", "second"]) {
    const system = await store.createBusinessSystem({ name, metadata: {
      bundleInstallationId: "installation", portability: { state: "needs_acceptance" },
      graph: { nodes: [{ id: name }], edges: [], inputSchema: {
        type: "object", required: ["count"], properties: { count: { type: "integer" } },
      } },
    } });
    const project = await store.createProject({ businessSystemId: system.id, name });
    await store.createBusinessUnit({ id: name, businessSystemId: system.id, projectId: project.id,
      kind: "operator", name, status: "ready", metadata: {} });
    await store.updateOperatorBinding(system.id, name, { harnessRuntime: "claude-code", model: "fixture" });
    const vaultRef = "vault://secret/" + name;
    const route = await store.createIngressRoute({ businessSystemId: system.id, projectId: project.id, route: name, sourceKind: "external",
      authKind: "bearer", secretRef: vaultRef, bodyLimit: 1024, rateLimit: 10, replayWindowSeconds: 60, enabled: false });
    const secret = await store.createSecretRequest({ projectId: project.id, vaultRef, name: "API_KEY",
      metadata: { connector: { kind: "ingress", id: route.id, enabled: true } } });
    await app.storage.secret.put(vaultRef, "synthetic-credential-" + name);
    await store.markSecretAvailable(secret.id);
    members.push({ id: system.id, name, route: route.id });
  }
  const bindings = { run_key: "offline", members: Object.fromEntries(members.map(item => [item.id, { parameters: { count: 3 } }])) };
  const accept = () => app.fetch(new Request(bundleEndpoint + "/accept", { method: "POST", body: JSON.stringify(bindings) }));
  const rollback = () => app.fetch(new Request(bundleEndpoint + "/rollback", { method: "POST" }));
  return { members, store, accept, rollback, bindings };
}

async function ordinaryQueuedRun(store: AsyncBusinessStore) {
  const system = await store.createBusinessSystem({ name: "ordinary" });
  await store.createBusinessUnit({ id: "unrelated", businessSystemId: system.id, kind: "operator", name: "ordinary", status: "ready", metadata: {} });
  return store.createBusinessRun({ businessSystemId: system.id });
}

test("keyless bundle checks redispatch the same queued acceptance runs", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-bundle-keyless-"));
  let app = createAsyncApp({ root, dispatchers: {} });
  try {
    const { store, accept, bindings } = await legacyBundleFixture(app);
    expect((await accept()).status).toBe(202);
    const ids = await store.listRecoverableBusinessRunIds();
    expect(ids).toHaveLength(2);
    await app.shutdown();
    const dispatched: string[] = [];
    app = createAsyncApp({ root, dispatchers: { operator: id => { dispatched.push(id); } } });
    const check = await app.fetch(new Request(bundleEndpoint + "/accept", {
      method: "POST", body: JSON.stringify({ members: bindings.members }),
    }));
    expect(check.status).toBe(202);
    expect(dispatched.sort()).toEqual(ids.sort());
    expect((await (await app.store).listRecoverableBusinessRunIds()).sort()).toEqual(ids);
  } finally {
    await app.shutdown();
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("slow and failing bundle stops do not block recovery or duplicate an in-flight cancellation", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-bundle-stop-isolation-"));
  const dispatched: string[] = [];
  const attempts: string[] = [];
  let release!: () => void;
  const blocked = new Promise<void>(resolve => { release = resolve; });
  let failing = true;
  const app = createAsyncApp({ root, dispatchers: {
    operator: id => { dispatched.push(id); },
    cancelRun: async id => {
      attempts.push(id);
      if (id === "slow") await blocked;
      else if (failing) throw new Error("worker unavailable");
    },
  } });
  try {
    const store = await app.store;
    const pending = await ordinaryQueuedRun(store);
    const stops = () => store.db.query("SELECT run_id FROM archive_bundle_stops").all();
    await store.db.exec("INSERT INTO archive_bundle_stops(run_id,installation_id) VALUES ('slow','old'),('failed','old')");
    for (let cycle = 0; cycle < 2; cycle++) {
      await app.recoverQueuedWork();
      expect(dispatched).toContain(pending.id);
      expect(await stops()).toHaveLength(2);
    }
    expect(attempts.filter(id => id === "slow")).toHaveLength(1);
    expect(attempts.filter(id => id === "failed")).toHaveLength(2);
    failing = false;
    release();
    await app.recoverArchiveStops();
    expect(await stops()).toHaveLength(0);
    expect(attempts.filter(id => id === "slow")).toHaveLength(1);
  } finally {
    release();
    await app.shutdown();
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("bundle acceptance commits all member events and connectors once across concurrent checks", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-bundle-commit-"));
  const app = createAsyncApp({ root, dispatchers: {} });
  try {
    const { members, store, accept, rollback } = await legacyBundleFixture(app);
    const [a, b] = members;
    const events = async () => (await store.eventsAfter()).filter(event => event.type === "business.system.accepted");
    const finish = async (id: string) => {
      const [run] = await store.listBusinessRuns(id);
      const [unit] = await store.listUnitRuns(run.id);
      expect(unit.inputs).toContain("count=3");
      await store.completeUnitRun(unit.id, "completed");
    };
    expect(await (await app.fetch(new Request("http://localhost/api/web/graph?scope=workarea&workarea=" + a.id))).json())
      .toMatchObject({ metadata: { bundleInstallationId: "installation", portability: { state: "needs_acceptance" } } });
    expect((await accept()).status).toBe(202);
    await finish(a.id);
    expect(await (await app.fetch(new Request("http://localhost/api/v1/business-systems/" + a.id + "/accept", { method: "POST", body: "{}" }))).json())
      .toMatchObject({ code: "BUSINESS_BUNDLE_ACCEPTANCE_REQUIRED" });
    for (const response of [await accept(), await accept(), await app.fetch(new Request(bundleEndpoint))]) {
      const current = await response.json() as { members: { state: string }[] };
      expect(current.members.map(member => member.state)).toEqual(["needs_acceptance", "needs_acceptance"]);
    }
    expect(await events()).toHaveLength(0);
    expect((await store.getIngressRoute(a.route))?.enabled).toBe(false);
    await finish(b.id);
    // Abort the second write inside the commit. The first member must remain untouched.
    await store.db.exec(`CREATE TRIGGER reject_acceptance BEFORE UPDATE ON business_systems
      WHEN NEW.id='${members.map(member => member.id).sort()[1]}' AND NEW.metadata LIKE '%"state":"accepted"%'
      BEGIN SELECT RAISE(ABORT,'fixture'); END`);
    expect((await accept()).status).toBe(409);
    expect(await events()).toHaveLength(0);
    for (const item of members) expect((await store.getIngressRoute(item.route))?.enabled).toBe(false);
    await store.db.exec("DROP TRIGGER reject_acceptance");
    const final = await Promise.all([accept(), accept()]);
    for (const response of final) expect(await response.json()).toMatchObject({ state: "accepted", rollbackAvailable: false });
    for (const item of members) expect((await store.getIngressRoute(item.route))?.enabled).toBe(true);
    expect(await events()).toHaveLength(2);
    expect((await rollback()).status).toBe(409);
    expect(await (await app.fetch(new Request(bundleEndpoint))).json()).toMatchObject({ state: "accepted" });
  } finally {
    await app.shutdown();
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("bundle rollback revokes pending and running claims and retries failed worker stops after restart", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-bundle-rollback-"));
  const stopped: string[] = [];
  let app = createAsyncApp({ root, dispatchers: { cancelRun: () => { throw new Error("stop interrupted"); } } });
  try {
    const { members, store, accept, rollback } = await legacyBundleFixture(app);
    expect((await accept()).status).toBe(202);
    const runs = await Promise.all(members.map(async item => (await store.listBusinessRuns(item.id))[0]));
    const claim = await store.claimUnitRun(runs[0].id, members[0].name, "active");
    expect(claim?.status).toBe("running");
    expect((await rollback()).status).toBe(409);
    expect((await accept()).status).toBe(409);
    expect(await store.completeUnitRun(claim!.id, "completed", [], undefined, "active")).toBeUndefined();
    await app.shutdown();
    app = createAsyncApp({ root, dispatchers: { cancelRun: id => { stopped.push(id); } } });
    await app.recoverArchiveStops();
    const reopened = await app.store;
    for (const result of [await app.fetch(new Request(bundleEndpoint)), await app.fetch(new Request(bundleEndpoint + "/rollback", { method: "POST" }))]) {
      expect(await result.json()).toMatchObject({ state: "rolled_back", rollbackAvailable: false });
    }
    expect(stopped.sort()).toEqual(runs.map(run => run.id).sort());
    const cancelled = (await reopened.eventsAfter()).filter(event => event.type === "business.bundle.rolled_back");
    expect(cancelled).toHaveLength(1);
    let spawned = 0;
    const coordinator = new AsyncOperatorCoordinator({ store: reopened, cwd: root, spawn: () => { spawned++; throw new Error("unexpected worker"); } });
    try {
      for (const [index, run] of runs.entries()) {
        expect((await reopened.getBusinessRun(run.id))?.status).toBe("cancelled");
        expect((await reopened.getBusinessRunPlan(run.id)).dispatchAllowed).toBe(false);
        expect(await reopened.claimUnitRun(run.id, members[index].name, "late-worker")).toBeUndefined();
        await coordinator.dispatch(run.id);
      }
      expect(spawned).toBe(0);
      expect(await reopened.listRecoverableBusinessRunIds()).toEqual([]);
    } finally { await coordinator.close(); }
  } finally {
    await app.shutdown();
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("bundle acceptance and rollback have one terminal winner and reject incomplete historical receipts", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-accept-rollback-"));
  const app = createAsyncApp({ root, dispatchers: {} });
  try {
    const { members, store, accept, rollback } = await legacyBundleFixture(app);
    await store.db.query("INSERT INTO archive_import_receipts(installation_id,manifest_digest,result) VALUES (?,?,?)")
      .run("installation", digestBytes(new Uint8Array()), JSON.stringify(members));
    const [first, second] = members;
    const original = await store.getBusinessSystem(second.id);
    await store.db.query("UPDATE business_systems SET metadata='{}' WHERE id=?").run(second.id);
    expect(await (await accept()).json()).toMatchObject({ code: "BUNDLE_MEMBERS_CHANGED" });
    expect(await store.listBusinessRuns(first.id)).toEqual([]);
    await store.db.query("UPDATE business_systems SET metadata=? WHERE id=?").run(JSON.stringify(original!.metadata), second.id);
    expect((await accept()).status).toBe(202);
    for (const member of members) {
      const [run] = await store.listBusinessRuns(member.id);
      const [unit] = await store.listUnitRuns(run.id);
      await store.completeUnitRun(unit.id, "completed");
    }
    const outcomes = await Promise.all([accept(), rollback()]);
    expect(outcomes.map(result => result.status).sort()).toEqual([200, 409]);
    const current = await (await app.fetch(new Request(bundleEndpoint))).json() as { state: string };
    expect(current.state).toBe(outcomes[0].ok ? "accepted" : "rolled_back");
    for (const member of members) {
      expect((await store.getBusinessSystem(member.id))?.metadata.portability).toMatchObject({ state: current.state });
      expect((await store.getIngressRoute(member.route))?.enabled).toBe(current.state === "accepted");
    }
    const events = await store.eventsAfter();
    expect(events.filter(event => event.type === "business.system.accepted")).toHaveLength(current.state === "accepted" ? 2 : 0);
    expect(events.filter(event => event.type === "business.bundle.rolled_back")).toHaveLength(current.state === "rolled_back" ? 1 : 0);
  } finally {
    await app.shutdown();
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

async function waitForAcceptanceRun(store: AsyncBusinessStore | ReturnType<typeof createApp>["store"], id: string) {
  for (let tick = 0; tick < 300; tick++) {
    const run = await store.getBusinessRun(id);
    if (run && ["completed", "failed", "cancelled"].includes(run.status)) return run;
    await new Promise<void>((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("buyer acceptance Run did not finish");
}

function factory(root: string) {
  const database = join(root, "factory.db");
  return createApp({ storageRoot: root, dbPath: database, legacyPath: database, dispatchWork: false,
    vault: new VaultStore(join(root, "vault.json"), join(root, "vault.key")) });
}

test("default Web archive bridge recovers queued and stale acceptance runs without claiming ordinary async work", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-archive-restart-"));
  const database = join(root, "factory.db");
  const initial = factory(root);
  initial.store.saveHarnessProfile({ role: "operator", runtime: "claude-code", model: "fixture", mode: "session", interfaceType: "anthropic", baseUrl: "" });
  const profiles = initial.store.listHarnessProfiles().map(profile => ({
    id: profile.id, role: profile.role, runtime: profile.runtime, model: profile.model, mode: profile.mode,
    interface_type: profile.interfaceType, base_url: profile.baseUrl, execution_mode: profile.executionMode,
    image: profile.image, image_origin: profile.imageOrigin, network: profile.network,
    thinking_effort: profile.thinkingEffort, context: profile.contextTokens, max_turns: profile.maxTurns,
    updated_at: profile.updatedAt, api_key_configured: Boolean(profile.secretRef),
  }));
  await initial.shutdown();
  // Stage a crash before the archive worker could dispatch, with the bridge's buyer profile snapshot.
  const app = createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", FACTORY_DB_PATH: database, MAO_SQLITE_DSN: "sqlite://" + database },
    dispatchers: {}, archiveHarnessProfiles: async () => profiles, archiveHarnessSecretRef: async () => undefined });
  try {
    const { store, accept, bindings, members } = await legacyBundleFixture(app);
    expect((await accept()).status).toBe(202);
    const ids = await store.listRecoverableBusinessRunIds();
    expect(ids).toHaveLength(2);
    const first = await store.findPackageAcceptanceRun(members[0].id);
    const claim = await store.claimUnitRun(first!.id, members[0].name, "lost-worker");
    await store.saveUnitOfficialSession(claim!.id, "lost-worker", "fixture-session");
    await store.db.query("UPDATE unit_runs SET updated_at=? WHERE id=?").run("2000-01-01T00:00:00.000Z", claim!.id);
    const ordinary = await ordinaryQueuedRun(store);
    await app.shutdown();
    const launches: string[][] = [];
    const sync = createApp({ storageRoot: root, dbPath: database, legacyPath: database,
      vault: new VaultStore(join(root, "vault.json"), join(root, "vault.key")),
      operator: { spawn: async argv => {
        launches.push([...argv]);
        return { stdout: new Blob([JSON.stringify({ type: "result", result: "done" }) + "\n"]).stream(), exited: Promise.resolve(0), kill() {} };
      } },
    });
    try {
      sync.recoverQueuedWork();
      sync.recoverQueuedWork();
      const runs = await Promise.all(ids.map(id => waitForAcceptanceRun(sync.store, id)));
      expect(runs.map(run => run.status)).toEqual(["completed", "completed"]);
      expect(launches).toHaveLength(2);
      expect(launches.filter(argv => argv.includes("fixture-session"))).toHaveLength(1);
      expect(sync.store.getBusinessRun(ordinary.id)?.status).toBe("queued");
      const check = await sync.fetch(new Request(bundleEndpoint + "/accept", {
        method: "POST", body: JSON.stringify({ members: bindings.members }),
      }));
      expect(await check.json()).toMatchObject({ state: "accepted" });
    } finally { await sync.shutdown(); }
  } finally {
    await app.shutdown();
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("default Web archive bridge retains bundle rollback and blocks delayed synchronous claims", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-archive-bridge-"));
  const initial = factory(root);
  await initial.shutdown();
  const database = join(root, "factory.db");
  const app = createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", FACTORY_DB_PATH: database, MAO_SQLITE_DSN: "sqlite://" + database }, dispatchers: {} });
  try {
    const { members, store, accept } = await legacyBundleFixture(app);
    expect((await accept()).status).toBe(202);
    const runs = await Promise.all(members.map(async member => (await store.listBusinessRuns(member.id))[0]));
    await app.shutdown();
    const sync = factory(root);
    try {
      const projection = await sync.fetch(new Request("http://localhost/api/web/graph?scope=workarea&workarea=" + members[0].id));
      expect(await projection.json()).toMatchObject({ metadata: { bundleInstallationId: "installation", portability: { state: "needs_acceptance" } } });
      const run = await sync.fetch(new Request("http://localhost/api/v1/business-systems/" + members[0].id + "/runs", { method: "POST", body: "{}" }));
      expect(run.status).toBe(409);
      expect(await run.json()).toMatchObject({ code: "BUSINESS_ACCEPTANCE_REQUIRED" });
      expect(() => sync.store.createBusinessRun(members[0].id)).toThrow("BUSINESS_ACCEPTANCE_REQUIRED");
      expect(await (await sync.fetch(new Request(bundleEndpoint + "/rollback", { method: "POST" }))).json()).toMatchObject({ state: "rolled_back" });
      for (const [index, run] of runs.entries()) {
        expect(sync.store.getBusinessRun(run.id)?.status).toBe("cancelled");
        expect(sync.store.claimUnitRun(run.id, members[index].name, "late-claim")).toBeUndefined();
      }
    } finally { await sync.shutdown(); }
    const reopened = factory(root);
    try {
      expect(await (await reopened.fetch(new Request(bundleEndpoint))).json()).toMatchObject({ state: "rolled_back", rollbackAvailable: false });
    } finally { await reopened.shutdown(); }
  } finally {
    await app.shutdown();
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

async function startWebBundleUpload(buyer: ReturnType<typeof createAsyncApp>, base: string, archive: ArrayBuffer, type: "zip" | "tar" = "zip") {
  const started = await buyer.fetch(new Request(base + "/uploads", {
    method: "POST", body: JSON.stringify({ type, size: archive.byteLength }),
  }));
  expect(started.status).toBe(201);
  const { id, token } = await started.json() as { id: string; token: string };
  const endpoint = base + "/uploads/" + id;
  const headers = { "x-mao-upload-token": token };
  const received = await buyer.fetch(new Request(endpoint, {
    method: "PUT",
    headers: { ...headers, "x-mao-upload-offset": "0", "x-mao-chunk-size": String(archive.byteLength), "x-mao-chunk-sha256": digestBytes(new Uint8Array(archive)).slice(7) },
    body: archive,
  }));
  expect(received.status).toBe(200);
  return { id, complete: () => buyer.fetch(new Request(endpoint + "/complete", { method: "POST", headers })) };
}

function grantFixtureSecret(store: AsyncBusinessStore, unitId: string, alias: string, requestId: string) {
  return store.db.query("INSERT INTO business_resource_grants(unit_id,binding_name,kind,resource_id,revoked_at,updated_at) VALUES (?,?,'secret',?,NULL,?)")
    .run(unitId, alias, requestId, store.timestamp());
}

async function expectOriginalWebArchive(format: "tar" | "zip") {
  const root = mkdtempSync(join(tmpdir(), "mao-web-archive-original-"));
  let sellerStarts = 0;
  const seller = createAsyncApp({
    root: join(root, "seller"), dispatchers: {},
    spawn: async () => { sellerStarts++; throw new Error("the seller must not start a reviewer"); },
  });
  const buyer = createAsyncApp({ root: join(root, "buyer"), dispatchers: {} });
  const path = "http://localhost/api/v1/business-systems";
  const bundle = "http://localhost/api/v1/business-bundles";
  try {
    const source = await seller.store;
    const vaultRef = "vault://secret/archive-seller-fixture";
    const vaultValue = "synthetic-seller-only-credential";
    const metadata = {
      owner: "Synthetic private customer",
      reference: {
        apiKey: "Example column heading",
        url: "https://docs.example.invalid/list?token=example-label",
        path: "C:\\documentation\\blueprint.md",
      },
    };
    const system = await source.createBusinessSystem({
      name: "Synthetic private headline", metadata: { ...metadata, memo: "Example field begins [" + vaultValue + "] here." },
    });
    const makeFile = (value: string) => Uint8Array.of(0x00, 0xff, ...new TextEncoder().encode(value), 0xff, 0x01);
    const file = makeFile(vaultValue);
    const digest = await seller.storage.blob.put(file);
    const intake = await source.onboardProject({ businessSystemId: system.id, name: "Private source", fileRef: `cas://${digest}` }, false);
    const project = intake!.project;
    const [uploaded] = project.sources;
    await source.db.query("UPDATE projects SET metadata=? WHERE id=?")
      .run(JSON.stringify({ ...project.metadata, referenceValue: vaultValue }), project.id);
    await source.db.query("UPDATE project_sources SET metadata=? WHERE id=?")
      .run(JSON.stringify({ ...metadata.reference, referenceValue: vaultValue }), uploaded.id);
    await source.createArtifact({
      projectId: project.id, recordType: "artifact", kind: "binary", ref: "artifact://binary", summary: "Private binary attachment", status: "sealed",
      files: [{ ref: `cas://${digest}`, digest, path: "binary.dat", mediaType: "application/octet-stream" }], metadata: {},
    });
    const originalSecret = await source.createSecretRequest({ projectId: project.id, name: "SERVICE_KEY", vaultRef, metadata: { purpose: "Authorize the service" } });
    const requestMetadata = { ...originalSecret.metadata, passwordColumn: "ordinary column", example: vaultValue };
    await source.db.query("UPDATE secret_requests SET metadata=? WHERE id=?").run(JSON.stringify(requestMetadata), originalSecret.id);
    await seller.storage.secret.put(vaultRef, vaultValue);
    await source.markSecretAvailable(originalSecret.id);
    const sourceOperator = (await source.listBusinessUnits(system.id)).find(({ kind }) => kind === "operator")!;
    await grantFixtureSecret(source, sourceOperator.id, "OPERATOR_SERVICE_KEY", originalSecret.id);
    await source.saveHarnessProfile({ role: "foreman", runtime: "claude-code", model: "review-fixture" });

    const downloadRequest = format === "zip"
      ? new Request(bundle + "/export", { method: "POST", body: JSON.stringify({ targets: [{ id: system.id }] }) })
      : new Request(`${path}/${system.id}/package`);
    const downloaded = await seller.fetch(downloadRequest);
    expect(downloaded.status).toBe(200);
    expect(sellerStarts).toBe(0);
    const archive = await downloaded.arrayBuffer();
    const archivePath = join(root, "archive." + format);
    await Bun.write(archivePath, archive);
    const extracted = join(root, "extracted");
    mkdirSync(extracted);
    let document: unknown;
    let blobs: { digest: string }[];
    if (format === "tar") {
      await extractBusinessTar(archivePath, extracted);
      ({ document, blobs } = await readBusinessPackage(extracted));
    } else {
      await extractBusinessZip(archivePath, extracted);
      const verified = await readBusinessBundleDirectory(extracted);
      [document] = verified.documents;
      blobs = verified.manifest.blobs;
    }
    expect(document).not.toHaveProperty("archiveReview");
    expect(document).toMatchObject({
      system: { name: system.name, metadata },
      projects: [{
        name: project.name,
        sources: [{ metadata: metadata.reference }],
        secretRequests: [{ name: originalSecret.name, metadata: { ...originalSecret.metadata, passwordColumn: "ordinary column" }, status: "requested" }],
      }],
      credentialBindings: [{ unitId: sourceOperator.id, name: "OPERATOR_SERVICE_KEY", requestId: originalSecret.id }],
    });
    expect(JSON.stringify(document)).not.toContain(vaultRef);
    expect(JSON.stringify(document)).not.toContain(vaultValue);
    expect(blobs).toHaveLength(1);
    expect(blobs[0].digest).not.toBe(digest);
    expect(await Bun.file(businessPackageBlob(extracted, blobs[0].digest)).text()).not.toContain(vaultValue);

    const imported = format === "zip"
      ? await (await startWebBundleUpload(buyer, bundle, archive)).complete()
      : await buyer.fetch(new Request(path + "/import-package", {
        method: "POST", headers: { "content-type": "application/x-tar" }, body: archive,
      }));
    expect(imported.status).toBe(202);
    const pending = await imported.json() as { pendingCredentials: boolean; installationId: string; credentials: Array<{ id: string; name: string }> };
    expect(pending.pendingCredentials).toBe(true);
    expect(pending.credentials).toHaveLength(1);
    const [credential] = pending.credentials;
    expect(credential.name).toBe(originalSecret.name);
    const target = await buyer.store;
    expect(await target.listBusinessSystems()).toEqual([]);
    const provide = (value: string) => buyer.fetch(new Request(bundle + "/" + pending.installationId + "/credentials", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: credential.id, value }),
    }));
    expect((await provide("bad\u0000value")).status).toBe(422);
    expect(await target.listBusinessSystems()).toEqual([]);
    const buyerValue = "receiver-key-v2";
    expect((await provide(buyerValue)).status).toBe(201);

    const restoredFile = makeFile(buyerValue);
    const restoredDigest = digestBytes(restoredFile);
    const [installed] = await target.listBusinessSystems();
    expect(installed.id).not.toBe(system.id);
    expect(installed).toMatchObject({
      name: system.name, metadata: { ...metadata, memo: "Example field begins [" + buyerValue + "] here." },
    });
    const [restored] = await target.listProjects(installed.id);
    expect(restored).toMatchObject({ name: project.name, metadata: { referenceValue: buyerValue } });
    expect(await target.listProjectSources(restored.id)).toMatchObject([{
      fileRef: `cas://${restoredDigest}`, metadata: { ...metadata.reference, referenceValue: buyerValue },
    }]);
    const attachment = (await target.listBusinessSystemArtifacts(installed.id)).find(({ summary }) => summary === "Private binary attachment");
    expect(attachment?.files).toMatchObject([{
      ref: `cas://${restoredDigest}`, digest: restoredDigest, path: "binary.dat", mediaType: "application/octet-stream",
    }]);
    expect(await buyer.storage.blob.get(restoredDigest)).toEqual(restoredFile);
    expect(await buyer.storage.blob.exists(digest)).toBe(false);
    const requests = await target.listSecretRequests(restored.id);
    expect(requests).toHaveLength(1);
    const [required] = requests;
    expect(required).toMatchObject({ name: originalSecret.name, status: "available", metadata: originalSecret.metadata });
    expect(required.id).not.toBe(originalSecret.id);
    expect(required.vaultRef).not.toBe(vaultRef);
    expect((await target.listSecretRequests(restored.id, "composition"))[0].metadata).toEqual({ ...requestMetadata, example: buyerValue });
    expect(await buyer.storage.secret.get(required.vaultRef)).toBe(buyerValue);
    expect(await target.db.query("SELECT validator_id,status,verification_digest FROM validator_runs WHERE request_id=?").get(required.id))
      .toEqual({ validator_id: "project-secret-structure@1", status: "passed", verification_digest: digestBytes(new TextEncoder().encode(buyerValue)) });
    const buyerOperator = (await target.listBusinessUnits(installed.id)).find(({ kind }) => kind === "operator")!;
    expect(buyerOperator.projectId).toBe(restored.id);
    expect(await listBusinessResourceGrants(target.db, buyerOperator.id)).toEqual([
      { name: "OPERATOR_SERVICE_KEY", kind: "secret", resourceId: required.id },
    ]);
  } finally {
    await Promise.all([seller.shutdown(), buyer.shutdown()]);
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
}

test("Web TAR archives preserve business data and replace occurrences of Vault values without starting a reviewer", () => expectOriginalWebArchive("tar"));
test("Web ZIP archives preserve business data and replace occurrences of Vault values without starting a reviewer", () => expectOriginalWebArchive("zip"));

for (const format of ["tar", "zip"] as const) {
  const attachment = format === "zip";
  test("Web " + format + " reopens only the earlier credential that causes a key collision in " + (attachment ? "a JSON file" : "metadata"), { timeout: 30_000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), "mao-web-key-conflict-"));
    const seller = createAsyncApp({ root: join(root, "seller"), dispatchers: {} });
    const buyer = createAsyncApp({ root: join(root, "buyer"), dispatchers: {} });
    const base = "http://localhost/api/v1/business-bundles";
    const old = "seller-first-fixture";
    const other = "seller-second-fixture";
    const collision = "buyer-existing-field";
    const corrected = "buyer-corrected-first";
    const retained = "buyer-retained-second";
    const fields = { [old]: "first record", [collision]: "second record" };
    try {
      const source = await seller.store;
      const system = await source.createBusinessSystem({
        name: "Key conflicts", metadata: { note: other, ...(!attachment && { fields }) },
      });
      const project = await source.createProject({ businessSystemId: system.id, name: "Fixture" });
      if (attachment) {
        const digest = await seller.storage.blob.put(new TextEncoder().encode(JSON.stringify(fields)));
        await source.createArtifact({
          projectId: project.id, recordType: "artifact", kind: "binary", ref: "artifact://json", summary: "Field fixture", status: "sealed",
          files: [{ ref: "cas://" + digest, digest, path: "fixture.json", mediaType: "application/json" }], metadata: {},
        });
      }
      for (const [name, value] of [["FIRST", old], ["SECOND", other]]) {
        const request = await source.createSecretRequest({ projectId: project.id, name, vaultRef: "vault://secret/" + source.uuid() });
        await seller.storage.secret.put(request.vaultRef, value);
        await source.markSecretAvailable(request.id);
      }
      const exported = await seller.fetch(format === "zip"
        ? new Request(base + "/export", { method: "POST", body: JSON.stringify({ targets: [{ id: system.id }] }) })
        : new Request("http://localhost/api/v1/business-systems/" + system.id + "/package"));
      expect(exported.status).toBe(200);
      const upload = await startWebBundleUpload(buyer, base, await exported.arrayBuffer(), format);
      const staged = await upload.complete();
      expect(staged.status).toBe(202);
      const { credentials } = await staged.json() as { credentials: Array<{ name: string; id: string }> };
      expect(credentials).toHaveLength(2);
      const first = credentials.find(entry => entry.name === "FIRST")!;
      const second = credentials.find(entry => entry.name === "SECOND")!;
      const provide = (id: string, value: string) => buyer.fetch(new Request(base + "/" + upload.id + "/credentials", {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id, value }),
      }));
      expect((await provide(first.id, collision)).status).toBe(202);
      const conflict = await provide(second.id, retained);
      expect(conflict.status).toBe(202);
      const retry = await conflict.json() as { message: string; credentials: unknown[] };
      expect(retry).toMatchObject({ pendingCredentials: true, installationId: upload.id, code: "ARCHIVE_CREDENTIAL_KEY_CONFLICT" });
      expect(retry.message).toContain(attachment ? "JSON 附件" : "正文");
      expect(retry.credentials).toEqual([first]);
      const stage = await Bun.file(join(root, "buyer", "archive-transfers", "pending-credentials", upload.id, "stage.json")).text();
      for (const secret of [collision, retained]) {
        expect(JSON.stringify(retry)).not.toContain(secret);
        expect(stage).not.toContain(secret);
      }
      const target = await buyer.store;
      expect(await target.listBusinessSystems()).toEqual([]);
      expect(await (await upload.complete()).json()).toEqual(retry);
      expect(await (await provide(second.id, "ignored")).json()).toEqual(retry);
      expect((await provide(first.id, "invalid\u0000value")).status).toBe(422);
      expect(await (await upload.complete()).json()).toEqual(retry);
      const installed = await provide(first.id, corrected);
      expect(installed.status).toBe(201);
      expect(await (await upload.complete()).json()).toEqual(await installed.json());
      const [restored] = await target.listBusinessSystems();
      expect(restored.metadata.note).toBe(retained);
      const expected = { [corrected]: "first record", [collision]: "second record" };
      if (attachment) {
        const artifact = (await target.listBusinessSystemArtifacts(restored.id)).find(entry => entry.summary === "Field fixture")!;
        const digest = artifact.files?.[0]?.digest;
        if (!digest) throw new Error("missing imported JSON attachment digest");
        const file = await buyer.storage.blob.get(digest);
        expect(JSON.parse(new TextDecoder().decode(file))).toEqual(expected);
      } else expect(restored.metadata.fields).toEqual(expected);
      const [imported] = await target.listProjects(restored.id);
      const requests = await target.listSecretRequests(imported.id);
      expect(requests).toHaveLength(2);
      for (const request of requests) {
        expect(await buyer.storage.secret.get(request.vaultRef)).toBe(request.name === "FIRST" ? corrected : retained);
      }
    } finally {
      await Promise.all([seller.shutdown(), buyer.shutdown()]);
      rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });
}

test("Web ZIP import labels and validates same-name Vault credential cards per business and project", { timeout: 30_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-web-project-credential-cards-"));
  const seller = createAsyncApp({ root: join(root, "seller"), dispatchers: {} });
  const buyer = createAsyncApp({ root: join(root, "buyer"), dispatchers: {} });
  const base = "http://localhost/api/v1/business-bundles";
  const name = "SERVICE_API_KEY";
  const owners = [["Unit A", "Sales"], ["Unit A", "Accounting"], ["Unit B", "Sales"]];
  try {
    const source = await seller.store;
    const systems = new Map<string, string>();
    for (const [systemName, projectName] of owners) {
      let systemId = systems.get(systemName);
      if (!systemId) {
        systemId = (await source.createBusinessSystem({ name: systemName })).id;
        systems.set(systemName, systemId);
      }
      const project = await source.createProject({ businessSystemId: systemId, name: projectName });
      const request = await source.createSecretRequest({ projectId: project.id, name, vaultRef: "vault://secret/" + source.uuid() });
      await seller.storage.secret.put(request.vaultRef, `seller-only-${source.uuid()}`);
      await source.markSecretAvailable(request.id);
    }
    const exported = await seller.fetch(new Request(base + "/export", {
      method: "POST", body: JSON.stringify({ targets: [...systems.values()].map(id => ({ id })) }),
    }));
    expect(exported.status).toBe(200);
    const upload = await startWebBundleUpload(buyer, base, await exported.arrayBuffer());
    expect((await upload.complete()).status).toBe(201);
    const boot = await buyer.fetch(new Request("http://localhost/api/web/bootstrap"));
    expect(boot.status).toBe(200);
    const cards = ((await boot.json()) as { human_action_cards: HumanActionCard[] }).human_action_cards
      .filter(card => card.kind === "secret_request");
    expect(cards).toHaveLength(owners.length);
    const target = await buyer.store;
    for (const [index, [systemName, projectName]] of owners.entries()) {
      const installed = (await target.listBusinessSystems()).find(system => system.name === systemName)!;
      const project = (await target.listProjects(installed.id)).find(project => project.name === projectName)!;
      const card = cards.find(card => card.projectId === project.id)!;
      const [request] = await target.listSecretRequests(project.id);
      expect(request).toMatchObject({ name, status: "requested" });
      expect(card).toMatchObject({
        title: "补充导入凭据", summary: `请为 ${systemName} 下的 ${projectName} 项目配置 ${name}`,
        status: "open", priority: "blocking", presentation: "modal", businessSystemId: installed.id,
        projectId: project.id, payload: { request_id: request.id, name },
      });
      const post = (action: string, body: unknown) => buyer.fetch(new Request(`http://localhost/api/v1/human-actions/${card.id}/${action}`, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
      }));
      const answer = async (value: string) => {
        const claimed = await post("claim", {});
        expect(claimed.status).toBe(200);
        const { claimToken } = (await claimed.json()) as { claimToken: string };
        return post("answer", { claim_token: claimToken, answer: { value } });
      };
      if (index === 0) {
        const rejected = await answer("invalid\u0000value");
        expect(rejected.status).toBe(422);
        expect(await rejected.json()).toMatchObject({ code: "SECRET_VALIDATION_FAILED", reason: "SECRET_CONTROL_CHARACTER" });
        expect((await target.getSecretRequest(request.id))?.status).toBe("requested");
        expect(await buyer.storage.secret.has(request.vaultRef)).toBe(false);
      }
      const value = `buyer-credential-${index}`;
      expect((await answer(value)).status).toBe(200);
      expect((await target.getSecretRequest(request.id))?.status).toBe("available");
      expect(await buyer.storage.secret.get(request.vaultRef)).toBe(value);
    }
  } finally {
    await Promise.all([seller.shutdown(), buyer.shutdown()]);
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("Web ZIP fills owned and cross-business unit grants once and re-exports their buyer bindings", { timeout: 30_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-web-linked-grants-"));
  const seller = createAsyncApp({ root: join(root, "seller"), dispatchers: {} });
  const buyer = createAsyncApp({ root: join(root, "buyer"), dispatchers: {} });
  const base = "http://localhost/api/v1/business-bundles";
  const sellerValue = "synthetic-shared-source-credential";
  const buyerValue = "synthetic-shared-buyer-credential";
  const exportZip = (app: ReturnType<typeof createAsyncApp>, ids: string[]) => app.fetch(new Request(base + "/export", {
    method: "POST", body: JSON.stringify({ targets: ids.map(id => ({ id })) }),
  }));
  const unpack = async (response: Response, name: string) => {
    expect(response.status).toBe(200);
    const file = join(root, name + ".zip");
    await Bun.write(file, await response.arrayBuffer());
    const directory = join(root, name);
    mkdirSync(directory);
    await extractBusinessZip(file, directory);
    return readBusinessBundleDirectory(directory);
  };
  try {
    const source = await seller.store;
    const first = await source.createBusinessSystem({
      name: "Selected owned grant", metadata: { description: "Uses [" + sellerValue + "]" },
    });
    const second = await source.createBusinessSystem({ name: "Selected foreign grant consumer" });
    const textOnly = await source.createBusinessSystem({ name: "Copied content", metadata: { note: "Used " + sellerValue } });
    const foreign = await source.createBusinessSystem({ name: "Unselected foreign owner" });
    const firstProject = await source.createProject({ businessSystemId: first.id, name: "Owned project" });
    const secondProject = await source.createProject({ businessSystemId: second.id, name: "Consumer project" });
    const foreignProject = await source.createProject({ businessSystemId: foreign.id, name: "Unselected foreign project" });
    const createUnit = (id: string, businessSystemId: string, projectId: string) =>
      source.createBusinessUnit({ id, businessSystemId, projectId, name: id, kind: "operator", status: "ready", metadata: {} });
    const [firstUnit, secondUnit] = await Promise.all([
      createUnit("owned-grant-operator", first.id, firstProject.id),
      createUnit("foreign-grant-operator", second.id, secondProject.id),
    ]);
    const createRequest = async (projectId: string, name: string) => {
      const request = await source.createSecretRequest({ projectId, name, vaultRef: "vault://secret/" + source.uuid() });
      await seller.storage.secret.put(request.vaultRef, sellerValue);
      await source.markSecretAvailable(request.id);
      return request;
    };
    const owned = await createRequest(firstProject.id, "OWNED_SERVICE_KEY");
    const cross = await createRequest(foreignProject.id, "UNSELECTED_FOREIGN_SERVICE_KEY");
    expect(owned.vaultRef).not.toBe(cross.vaultRef);
    await grantFixtureSecret(source, firstUnit.id, "OWNED_ALIAS", owned.id);
    await grantFixtureSecret(source, secondUnit.id, "CROSS_BUSINESS_ALIAS", cross.id);

    const exported = await exportZip(seller, [first.id, second.id, textOnly.id]);
    const archive = await unpack(exported.clone(), "seller-export");
    expect(archive.documents).toHaveLength(3);
    expect(archive.documents[0].credentialLinks).toHaveLength(1);
    expect(archive.documents[0].credentialBindings).toMatchObject([{ unitId: firstUnit.id, name: "OWNED_ALIAS", requestId: owned.id }]);
    expect(archive.documents[1].credentialBindings).toMatchObject([{ unitId: secondUnit.id, name: "CROSS_BUSINESS_ALIAS" }]);
    const exportedJson = JSON.stringify(archive);
    for (const omitted of [sellerValue, owned.vaultRef, cross.vaultRef, cross.id, foreign.id, foreignProject.id, cross.name, foreignProject.name]) {
      expect(exportedJson).not.toContain(omitted);
    }

    const upload = await startWebBundleUpload(buyer, base, await exported.arrayBuffer());
    const awaiting = await upload.complete();
    expect(awaiting.status).toBe(202);
    const pending = await awaiting.json() as { pendingCredentials: boolean; installationId: string; credentials: Array<{ id: string }> };
    expect(pending).toMatchObject({ pendingCredentials: true, installationId: upload.id });
    expect(pending.credentials).toHaveLength(1);
    const target = await buyer.store;
    expect(await target.listBusinessSystems()).toEqual([]);
    const provide = (value: string) => buyer.fetch(new Request(base + "/" + pending.installationId + "/credentials", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: pending.credentials[0].id, value }),
    }));
    const finished = await provide(buyerValue);
    expect(finished.status).toBe(201);
    const receipt = await finished.json();
    const credentialReplay = await provide("synthetic-value-must-not-overwrite-receipt");
    const uploadReplay = await upload.complete();
    expect(credentialReplay.status).toBe(201);
    expect(uploadReplay.status).toBe(201);
    expect(await credentialReplay.json()).toEqual(receipt);
    expect(await uploadReplay.json()).toEqual(receipt);

    const systems = await target.listBusinessSystems();
    expect(systems).toHaveLength(3);
    const installedText = systems.find(system => system.name === textOnly.name)!;
    expect(installedText.metadata.note).toBe("Used " + buyerValue);
    const single = await unpack(await exportZip(buyer, [installedText.id]), "content-only-reexport");
    expect(single.documents[0].credentialLinks).toHaveLength(1);
    expect(JSON.stringify(single)).not.toContain(buyerValue);
    const installedFirst = systems.find(system => system.name === first.name)!;
    const installedSecond = systems.find(system => system.name === second.name)!;
    expect(installedFirst.metadata.description).toBe("Uses [" + buyerValue + "]");
    const [targetFirstUnit] = await target.listBusinessUnits(installedFirst.id);
    const [targetSecondUnit] = await target.listBusinessUnits(installedSecond.id);
    const [firstGrant] = await listBusinessResourceGrants(target.db, targetFirstUnit.id);
    const [secondGrant] = await listBusinessResourceGrants(target.db, targetSecondUnit.id);
    expect(firstGrant).toMatchObject({ name: "OWNED_ALIAS", kind: "secret" });
    expect(secondGrant).toMatchObject({ name: "CROSS_BUSINESS_ALIAS", kind: "secret" });
    const [firstRequest, secondRequest] = await Promise.all([
      target.getSecretRequest(firstGrant.resourceId),
      target.getSecretRequest(secondGrant.resourceId),
    ]);
    expect(firstRequest).toMatchObject({ name: owned.name, status: "available", projectId: targetFirstUnit.projectId });
    const requirements = (await target.listProjects(installedSecond.id)).find(project => project.metadata.archiveCredentialRequirements === true);
    expect(requirements).toBeDefined();
    expect(secondRequest).toMatchObject({ name: "CROSS_BUSINESS_ALIAS", status: "available", projectId: requirements!.id });
    expect(firstRequest!.id).not.toBe(secondRequest!.id);
    expect(firstRequest!.vaultRef).toBe(secondRequest!.vaultRef);
    for (const request of [firstRequest!, secondRequest!]) {
      expect([owned.vaultRef, cross.vaultRef]).not.toContain(request.vaultRef);
      expect(await buyer.storage.secret.get(request.vaultRef)).toBe(buyerValue);
    }

    const reexported = await unpack(await exportZip(buyer, [installedFirst.id, installedSecond.id]), "buyer-reexport");
    expect(reexported.documents[0].credentialLinks).toHaveLength(1);
    expect(reexported.documents[0].credentialBindings).toMatchObject([{ unitId: targetFirstUnit.id, name: "OWNED_ALIAS", requestId: firstRequest!.id }]);
    expect(reexported.documents[1].credentialBindings).toMatchObject([{ unitId: targetSecondUnit.id, name: "CROSS_BUSINESS_ALIAS", requestId: secondRequest!.id }]);
    const [reexportedLink] = reexported.documents[0].credentialLinks as Array<{ id: string }>;
    for (const [document, request] of [[reexported.documents[0], firstRequest!], [reexported.documents[1], secondRequest!]] as const) {
      const projects = document.projects as Array<{ secretRequests: Array<{ id: string; credentialId?: string }> }>;
      expect(projects.flatMap(project => project.secretRequests).find(item => item.id === request.id))
        .toMatchObject({ credentialId: reexportedLink.id });
    }
    for (const omitted of [sellerValue, buyerValue, firstRequest!.vaultRef, secondRequest!.vaultRef]) {
      expect(JSON.stringify(reexported)).not.toContain(omitted);
    }
  } finally {
    await Promise.all([seller.shutdown(), buyer.shutdown()]);
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("Web package transfer verifies CAS files and gates buyer runs on acceptance", { timeout: 30_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-web-package-"));
  const seller = createAsyncApp({ root: join(root, "seller"), dispatchers: {} });
  let operatorStarts = 0;
  const buyer = createAsyncApp({ root: join(root, "buyer"), spawn: async () => {
    operatorStarts++;
    const records = operatorStarts === 1 ? [{ type: "error", text: "fixture failure" }] : [];
    return {
      stdout: new Blob([...records, { type: "result", result: "done" }].map((value) => JSON.stringify(value) + "\n")).stream(),
      exited: Promise.resolve(0), kill() {},
    };
  } });
  const request = (path: string, init?: RequestInit) => new Request("http://localhost/api/v1/business-systems" + path, init);
  try {
    const source = await seller.store;
    const selected = await source.createBusinessSystem({ name: "Portable web factory" });
    const file = new TextEncoder().encode("portable web project bytes\n");
    const digest = await seller.storage.blob.put(file);
    await source.onboardProject({ businessSystemId: selected.id, name: "Source", fileRef: `cas://${digest}` }, false);
    const downloaded = await seller.fetch(request(`/${selected.id}/package`));
    expect(downloaded.status).toBe(200);
    expect(downloaded.headers.get("content-disposition")).toContain(".mao.tar");
    const archive = await downloaded.arrayBuffer();
    const importPackage = (body: ArrayBuffer) => buyer.fetch(request("/import-package", {
      method: "POST", headers: { "content-type": "application/x-tar" }, body,
    }));
    expect((await importPackage(archive.slice(0, 512))).status).toBe(400);
    expect(await buyer.storage.blob.head(digest)).toBeUndefined();
    const imported = await importPackage(archive);
    expect(imported.status).toBe(201);
    const result = await imported.json() as { system: { id: string; name: string }; acceptance: string };
    expect(result.system.id).not.toBe(selected.id);
    expect(result.system.name).toBe(selected.name);
    expect(result.acceptance).toBe("needs_acceptance");
    expect(await buyer.storage.blob.get(digest)).toEqual(file);
    const createRun = () => buyer.fetch(request(`/${result.system.id}/runs`, {
      method: "POST", headers: { "content-type": "application/json" }, body: "{}",
    }));
    expect(await (await createRun()).json()).toMatchObject({ code: "BUSINESS_ACCEPTANCE_REQUIRED" });
    const target = await buyer.store;
    const accept = (runKey?: string) => buyer.fetch(request(`/${result.system.id}/accept`, {
      method: "POST", body: JSON.stringify(runKey ? { run_key: runKey } : {}),
    }));
    expect(await (await accept()).json()).toEqual({ state: "needs_acceptance", runStatus: "not_started" });
    expect(await target.listBusinessRuns(result.system.id)).toEqual([]);
    const operator = (await target.listBusinessUnits(result.system.id)).find(({ kind }) => kind === "operator")!;
    await target.saveHarnessProfile({ role: "operator", runtime: "claude-code", model: "fixture" });
    await target.updateOperatorBinding(result.system.id, operator.id, { harnessRuntime: "claude-code", model: "fixture" });
    const first = await accept("first-attempt");
    expect(first.status).toBe(202);
    const failure = await first.json() as { runId: string };
    expect((await waitForAcceptanceRun(target, failure.runId)).status).toBe("failed");
    expect(await (await accept("first-attempt")).json()).toMatchObject({ state: "needs_acceptance", runStatus: "failed", runId: failure.runId });
    expect(await (await createRun()).json()).toMatchObject({ code: "BUSINESS_ACCEPTANCE_REQUIRED" });
    const [start, duplicate] = await Promise.all([accept("second-attempt"), accept("second-attempt")]);
    const second = await start.json() as { runId: string };
    expect(await duplicate.json()).toMatchObject({ runId: second.runId });
    expect(second.runId).not.toBe(failure.runId);
    expect((await waitForAcceptanceRun(target, second.runId)).status).toBe("completed");
    await target.updateOperatorBinding(result.system.id, operator.id, { harnessRuntime: "claude-code", model: "different-model" });
    expect(await (await accept()).json()).toMatchObject({ code: "PACKAGE_ACCEPTANCE_CHANGED" });
    expect(await (await createRun()).json()).toMatchObject({ code: "BUSINESS_ACCEPTANCE_REQUIRED" });
    await target.updateOperatorBinding(result.system.id, operator.id, { harnessRuntime: "claude-code", model: "fixture" });
    const accepted = await accept();
    expect(accepted.status).toBe(200);
    expect(await accepted.json()).toMatchObject({ state: "accepted", admitted: 0, acceptanceRunId: second.runId });
    expect(await (await accept("second-attempt")).json()).toMatchObject({ state: "accepted", acceptanceRunId: second.runId });
    expect(operatorStarts).toBe(2);
    expect((await target.listUnitRuns(second.runId)).find(({ unitId }) => unitId === operator.id)?.outputs).toEqual([]);
    const queued = await createRun();
    expect(queued.status).toBe(202);
    expect(await queued.json()).toMatchObject({ businessSystemId: result.system.id });
  } finally {
    await Promise.all([seller.shutdown(), buyer.shutdown()]);
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("sync Web archives carry executable contracts and verify with the buyer's local Harness", { timeout: 30_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-portable-local-harness-"));
  const app = (name: string, operator?: NonNullable<Parameters<typeof createApp>[0]>["operator"]) => {
    const storageRoot = join(root, name);
    mkdirSync(storageRoot);
    return createApp({ storageRoot, dbPath: join(storageRoot, "factory.db"), legacyPath: ":memory:", dispatchWork: false, operator });
  };
  const seller = app("seller");
  const buyer = app("buyer", { spawn: async () => ({
    stdout: new Blob([
      JSON.stringify({ type: "result", result: "done" }) + "\n",
    ]).stream(), exited: Promise.resolve(0), kill() {},
  }) });
  const path = "http://localhost/api/v1/business-systems";
  try {
    const system = seller.store.createBusinessSystem({ name: "Report production" });
    const project = seller.store.createIntake({ name: "Report project", requirements: "Format a report", business_system_id: system.id });
    const units = seller.store.listBusinessUnits(system.id);
    const machine = units.find(({ kind }) => kind === "machine")!;
    const operator = units.find(({ kind }) => kind === "operator")!;
    const profileId = "operator:claude-code:seller";
    seller.store.saveHarnessProfile({ id: profileId, role: "operator", runtime: "claude-code", model: "report-model",
      mode: "session", baseUrl: "https://private-provider.example.invalid", secretRef: "vault://secret/seller-profile" });
    seller.store.updateOperatorBinding(system.id, operator.id, { harnessRuntime: "claude-code", profileId });
    const oldFile = new TextEncoder().encode("previous report");
    const previousDigest = await seller.storage.blob.put(oldFile);
    const previousReport = seller.store.addArtifact({
      projectId: project.id, kind: "report", recordType: "artifact", ref: "material://formatted-report",
      summary: "Archived report", producer: { operator: operator.id }, metadata: {},
      files: [{ ref: `cas://${previousDigest}`, path: "report.txt", mediaType: "text/plain", digest: previousDigest }],
    });
    seller.store.addArtifact({
      projectId: project.id, kind: "report", recordType: "artifact", ref: "report-summary.html",
      summary: "Archived report summary", producer: { operator: operator.id }, metadata: {}, files: [],
    });
    seller.store.createBusinessConversion({ businessSystemId: system.id, kind: "record-production", summary: "Archived production",
      status: "completed", inputs: [], outputs: [previousReport.ref], metadata: {} });
    seller.store.db.query("UPDATE business_units SET metadata=? WHERE id=?").run(JSON.stringify({ output_gate: { kind: "report" } }), operator.id);
    const inputSchema = { type: "object", required: ["caption"], properties: { caption: { type: "string", minLength: 2 } } };
    seller.store.updateBusinessSystemMetadata(system.id, { graph: {
      nodes: [{ id: machine.id, type: "machine" }, { id: operator.id, type: "operator" }],
      edges: [{ source: machine.id, target: operator.id }], inputSchema,
    } });
    const bundlePath = "http://localhost/api/v1/business-bundles";
    const downloaded = await seller.fetch(new Request(bundlePath + "/export", {
      method: "POST", body: JSON.stringify({ targets: [{ id: system.id }] }),
    }));
    expect(downloaded.status).toBe(200);
    const imported = await buyer.fetch(new Request(bundlePath + "/import", { method: "POST",
      headers: { "content-type": "application/zip" }, body: await downloaded.arrayBuffer() }));
    expect(imported.status).toBe(201);
    const { members: [installed] } = await imported.json() as { members: { id: string }[] };
    const [restoredProject] = buyer.store.listProjects(installed.id);
    expect(restoredProject.id).not.toBe(project.id);
    expect(restoredProject.metadata.requirements).toBe("Format a report");
    const restored = buyer.store.listBusinessUnits(installed.id);
    const restoredOperator = restored.find(({ kind }) => kind === "operator")!;
    const restoredMachine = restored.find(({ kind }) => kind === "machine")!;
    expect(restoredOperator).toMatchObject({ projectId: restoredProject.id, harnessRuntime: "claude-code", model: "report-model",
      metadata: { output_gate: { kind: "report" } } });
    expect(restoredOperator.profileId).toBeUndefined();
    expect(JSON.stringify(restored)).not.toContain("private-provider.example.invalid");
    expect(buyer.store.getBusinessSystem(installed.id)?.metadata.graph).toMatchObject({
      edges: [{ source: restoredMachine.id, target: restoredOperator.id }], inputSchema,
    });
    const previous = buyer.store.listBusinessSystemArtifacts(installed.id).find(record => record.summary === "Archived report")!;
    expect(previous.ref).toBe(`artifact://${previous.id}`);
    const restoredSummary = buyer.store.listBusinessSystemArtifacts(installed.id).find(record => record.summary === "Archived report summary")!;
    expect(restoredSummary.ref).toBe(`artifact://${restoredSummary.id}`);
    expect(await buyer.storage.blob.get(previousDigest)).toEqual(oldFile);
    expect(buyer.store.listBusinessConversions(installed.id).find(item => item.summary === "Archived production")?.outputs).toEqual([previous.ref]);
    buyer.store.saveHarnessProfile({ role: "operator", runtime: "claude-code", model: "report-model", mode: "session", baseUrl: "" });
    const bindings = { run_key: "report-acceptance", parameters: { caption: "Quarterly report" } };
    const accept = (value: typeof bindings) => buyer.fetch(new Request(`${path}/${installed.id}/accept`, { method: "POST", body: JSON.stringify(value) }));
    const invalid = await accept({ ...bindings, parameters: { caption: "Q" } });
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toMatchObject({ code: "BUSINESS_RUN_PARAMETERS_INVALID", field: "caption" });
    const started = await accept(bindings);
    expect(started.status).toBe(202);
    const { runId } = await started.json() as { runId: string };
    for (let attempt = 0; attempt < 200 && !["completed", "failed"].includes(buyer.store.getBusinessRun(runId)?.status ?? ""); attempt++) {
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    const executed = buyer.store.listUnitRuns(runId).find(({ unitId }) => unitId === restoredOperator.id);
    expect(executed?.inputs).toContain("caption=Quarterly report");
    expect(executed).toMatchObject({ status: "completed", outputs: [] });
    expect(await (await accept(bindings)).json()).toMatchObject({ state: "accepted", acceptanceRunId: runId });
  } finally {
    await Promise.all([seller.shutdown(), buyer.shutdown()]);
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

async function cli(root: string, ...arguments_: string[]) {
  const bun = Bun as unknown as { spawn(argv: string[], options: object): { exited: Promise<number>; stdout: ReadableStream; stderr: ReadableStream } };
  const child = bun.spawn([Bun.argv[0], "run", "backend/src/cli.ts", "business", ...arguments_], {
    env: { ...process.env, FACTORY_ROOT: root, FACTORY_DB_PATH: join(root, "factory.db"), BUSINESS_DB_PATH: join(root, "factory.db"),
      MAO_VAULT_PATH: join(root, "vault.json"), MAO_VAULT_KEY_PATH: join(root, "vault.key") },
    stdout: "pipe", stderr: "pipe",
  });
  const [code, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
  return { code, stdout, stderr };
}

async function productionCli(root: string, ...arguments_: string[]) {
  return providerCli(root, false, ["business", ...arguments_]);
}

const asyncEnv = (root: string) => ({
  MAO_STORAGE_MODE: "production", MAO_STATE_PROVIDER: "sqlite", MAO_BLOB_PROVIDER: "local", MAO_SECRET_PROVIDER: "local",
  MAO_ASYNC_SQL: "1", FACTORY_ROOT: root, MAO_SQLITE_DSN: "sqlite://" + join(root, "factory.db"),
});

async function providerCli(root: string, asynchronous: boolean, arguments_: string[]) {
  const bun = Bun as unknown as { spawn(argv: string[], options: object): { exited: Promise<number>; stdout: ReadableStream; stderr: ReadableStream } };
  const environment = {
    ...process.env,
    MAO_STORAGE_MODE: "production",
    MAO_STATE_PROVIDER: "sqlite",
    MAO_BLOB_PROVIDER: "local",
    MAO_SECRET_PROVIDER: "local",
    FACTORY_ROOT: root,
    FACTORY_DB_PATH: join(root, "factory.db"),
    BUSINESS_DB_PATH: join(root, "factory.db"),
    MAO_VAULT_PATH: join(root, "vault.json"),
    MAO_VAULT_KEY_PATH: join(root, "vault.key"),
    MAO_ASYNC_SQL: asynchronous ? "1" : "0",
    ...(asynchronous ? { MAO_SQLITE_DSN: asyncEnv(root).MAO_SQLITE_DSN } : {}),
  };
  const child = bun.spawn([Bun.argv[0], "run", "backend/src/cli.ts", ...arguments_], { env: environment, stdout: "pipe", stderr: "pipe" });
  const [code, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
  return { code, stdout, stderr };
}

test("CLI business import and acceptance stop at a frozen authority", { timeout: 30_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-package-frozen-"));
  const source = join(root, "package");
  const app = createAsyncApp({ root, env: asyncEnv(root), dispatchers: {} });
  try {
    const { ledger } = await app.management.start();
    const { epoch } = await ledger.status();
    await ledger.freeze(epoch);
    await createBusinessPackage(source, { schema: "mao.business-system/1", system: { name: "Frozen import" } }, root, []);
    for (const asynchronous of [false, true]) {
      const blocked = await providerCli(root, asynchronous, ["business", "import", source, "--root", root]);
      expect(blocked.stderr).toContain("MANAGEMENT_FENCED");
      expect(blocked.code).not.toBe(0);
    }
    const acceptance = await providerCli(root, true, ["business", "accept", "blocked"]);
    expect(acceptance.stderr).toContain("MANAGEMENT_FENCED");
    expect(acceptance.code).not.toBe(0);
  } finally {
    await app.shutdown();
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("CLI business packages preserve the graph and runtime of a projectless developer system", { timeout: 15_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-projectless-package-"));
  const sellerRoot = join(root, "seller");
  const buyerRoot = join(root, "buyer");
  const packageRoot = join(root, "package");
  let systemId: string;
  try {
    const sellerStorage = createAsyncStorageProviders({ root: sellerRoot, env: asyncEnv(sellerRoot) });
    const seller = await openAsyncBusinessStore(sellerStorage);
    try {
      const system = await seller.createBusinessSystem({ name: "Independent development" });
      systemId = system.id;
      await seller.createBusinessUnit({ id: "developer", businessSystemId: system.id, kind: "operator", name: "Reviewer", status: "pending",
        harnessRuntime: "claude-code", model: "fixture-developer", metadata: { operator_role: "developer" } });
      await seller.updateBusinessSystemMetadata(system.id, { graph: { nodes: [{ id: "developer", type: "operator" }], edges: [] } });
    } finally {
      await seller.close();
      await closeAsyncStorage(sellerStorage);
    }
    const exported = await providerCli(sellerRoot, true, ["business", "export", systemId, "--package", packageRoot, "--include-sensitive", "platform"]);
    expect(exported.code).toBe(0);
    const imported = await providerCli(buyerRoot, true, ["business", "import", packageRoot, "--root", buyerRoot]);
    expect(imported.code).toBe(0);
    const restoredId = JSON.parse(imported.stdout).system.id;
    const buyer = createAsyncApp({ root: buyerRoot, env: asyncEnv(buyerRoot), spawn: async (argv) => {
      expect(argv).toContain("fixture-developer");
      return { stdout: new Blob(['{"type":"result","result":"Review completed"}\n']).stream(), exited: Promise.resolve(0), kill() {} };
    } });
    try {
      const store = await buyer.store;
      const system = (await store.getBusinessSystem(restoredId))!;
      const [unit] = await store.listBusinessUnits(restoredId);
      expect(unit.id).not.toBe("developer");
      expect(unit.projectId).toBeUndefined();
      expect(await store.listProjects(restoredId)).toEqual([]);
      expect(system.metadata.graph).toEqual({ nodes: [{ id: unit.id, type: "operator" }], edges: [] });
      await store.saveHarnessProfile({ role: "operator", runtime: "claude-code", model: "fixture-profile" });
      const response = await buyer.fetch(new Request(`http://localhost/api/v1/business-systems/${restoredId}/accept`, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ run_key: "test-developer" }),
      }));
      expect(response.status).toBe(202);
      const { runId } = await response.json() as { runId: string };
      const acceptanceRun = await waitForAcceptanceRun(store, runId);
      if (acceptanceRun.status !== "completed") throw new Error(JSON.stringify(await store.listUnitRuns(runId)));
      expect(await store.listUnitRuns(runId)).toMatchObject([{ unitId: unit.id, status: "completed", outputs: [] }]);
    } finally { await buyer.shutdown(); }
  } finally { rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); }
});

async function intake(app: ReturnType<typeof factory>, system: string, name: string, contents: string) {
  const body = new FormData();
  body.set("name", name);
  body.set("business_system_id", system);
  body.append("files", new File([contents], `${name}.txt`));
  const response = await app.fetch(new Request("http://localhost/api/v1/projects/intake", { method: "POST", body }));
  expect(response.status).toBe(201);
  return await response.json() as { id: string; sources: Array<{ fileRef: string }> };
}

test("moves selected business data and file bytes into a fresh factory root", { timeout: 60_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-business-package-"));
  const sellerRoot = join(root, "seller");
  const packageRoot = join(root, "public");
  const buyerRoot = join(root, "buyer");
  const seller = factory(sellerRoot);
  try {
    const selected = seller.store.createBusinessSystem({ name: "Portable factory" });
    const other = seller.store.createBusinessSystem({ name: "Unselected factory" });
    const project = await intake(seller, selected.id, "Public input", "source document\n");
    await intake(seller, other.id, "PRIVATE-UNRELATED-MARKER", "unselected bytes\n");
    const outputPath = join(sellerRoot, "generated.txt");
    const outputText = "output that a downstream Operator can read\n";
    await Bun.write(outputPath, outputText);
    const sellerWarehouse = new Warehouse(sellerRoot, seller.store.db, seller.store.clock);
    const outputDigest = await sellerWarehouse.putFile(outputPath);
    const outputSize = new TextEncoder().encode(outputText).byteLength;
    const material = seller.store.addArtifact({
      projectId: project.id, recordType: "material", kind: "build.report", ref: "material://report", summary: "Build report",
      files: [{ ref: "cas://" + outputDigest, path: "generated.txt", digest: outputDigest, mediaType: "text/plain" }],
      metadata: {},
    });
    seller.store.registerArtifactFiles(material.id, [{ position: 0, digest: outputDigest, size: outputSize }]);
    seller.store.createBusinessRun(selected.id);
    const exported = await cli(sellerRoot, "export", selected.id, "--package", packageRoot, "--include-sensitive", "platform");
    expect(exported.code).toBe(0);
    expect(readdirSync(packageRoot).sort()).toEqual(["blobs", "business.json", "manifest.json"]);
    expect(JSON.parse(exported.stdout).blobs).toHaveLength(2);
    expect(await Bun.file(join(packageRoot, "business.json")).text()).not.toContain("PRIVATE-UNRELATED-MARKER");

    const verified = await cli(join(root, "isolated"), "verify", packageRoot);
    expect(verified.code).toBe(0);
    expect(JSON.parse(verified.stdout)).toEqual({ ok: true, problems: [], acceptance: "not_run" });
    expect(existsSync(join(root, "isolated"))).toBe(false);
    const imported = await cli(join(root, "isolated"), "import", packageRoot, "--root", buyerRoot);
    expect(imported.code).toBe(0);
    expect(JSON.parse(imported.stdout)).toMatchObject({ root: buyerRoot, system: { name: "Portable factory" }, acceptance: "not_run" });
    const buyer = factory(buyerRoot);
    try {
      const system = buyer.store.listBusinessSystems()[0];
      const [importedProject] = buyer.store.listProjects(system.id);
      expect(system.id).not.toBe(selected.id);
      expect(importedProject.id).not.toBe(project.id);
      expect(buyer.store.listBusinessRunsWithUnits(system.id)).toEqual([]);
      const digest = project.sources[0].fileRef.slice(6);
      const download = await buyer.fetch(new Request(`http://localhost/api/v1/projects/${importedProject.id}/files/${digest}`));
      expect(download.status).toBe(200);
      expect(await download.text()).toBe("source document\n");
      const [importedMaterial] = buyer.store.listArtifacts(importedProject.id);
      expect(importedMaterial.id).not.toBe(material.id);
      expect(importedMaterial.files).toEqual(material.files);
      const grants = buyer.store.artifactFileGrants(system.id, [importedMaterial.id]);
      expect(grants).toEqual([{ artifactId: importedMaterial.id, position: 0, digest: outputDigest, size: outputSize }]);
      const buyerWarehouse = new Warehouse(buyerRoot, buyer.store.db, buyer.store.clock);
      const stage = createMaterialFileStage(buyerWarehouse);
      try {
        const { mounts } = await stage.prepareInputs(grants);
        expect(await Bun.file(mounts[0].source).text()).toBe(outputText);
      } finally { stage.close(); }

      const metadataImport = await buyer.fetch(new Request("http://localhost/api/v1/business-systems/import", {
        method: "POST", headers: { "content-type": "application/json" }, body: await Bun.file(join(packageRoot, "business.json")).text(),
      }));
      expect(metadataImport.status).toBe(201);
      const { system: metadataSystem, records } = await metadataImport.json();
      expect(records[0].files).toEqual(material.files);
      expect(buyer.store.artifactFileGrants(metadataSystem.id, [records[0].id])).toEqual([]);
    } finally { buyer.stop(); }

    await Bun.write(businessPackageBlob(packageRoot, outputDigest), "Changed" + outputText.slice(7));
    const changed = await cli(join(root, "isolated"), "verify", packageRoot);
    expect(changed.code).toBe(1);
    expect(JSON.parse(changed.stdout)).toMatchObject({ ok: false, problems: [{ reason: "blob checksum" }] });
    const rejectedRoot = join(root, "rejected-import");
    expect((await cli(join(root, "isolated"), "import", packageRoot, "--root", rejectedRoot)).code).toBe(1);
    expect(existsSync(rejectedRoot)).toBe(false);
  } finally { seller.stop(); rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); }
});

test("async CLI roundtrip preserves default scheduling and accepts a Registry without the seller's path", { timeout: 60_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-package-async-roundtrip-"));
  const sellerRoot = join(root, "seller");
  const buyerRoot = join(root, "buyer");
  const packageRoot = join(root, "package");
  const registry = join(sellerRoot, "registry");
  cpSync(join(import.meta.dir, "../../tests/fixtures/registry-m2"), registry, { recursive: true });
  try {
    const notes = join(buyerRoot, "notes");
    mkdirSync(notes, { recursive: true });
    await Bun.write(join(notes, "input.txt"), "buyer supplied note\n");
    const line = join(registry, "lines", "note-every.yaml");
    await Bun.write(line, (await Bun.file(line).text()).replace("/tmp/notes", JSON.stringify(notes.replaceAll("\\", "/"))));
    const storage = createAsyncStorageProviders({ root: sellerRoot, env: asyncEnv(sellerRoot) });
    const store = await openAsyncBusinessStore(storage);
    let systemId = "";
    try {
      const system = await store.createBusinessSystem({ name: "Portable async", metadata: {
        kernel: { registry_root: registry, line: "note-every@1" },
      } });
      systemId = system.id;
      const project = await store.createProject({ businessSystemId: system.id, name: "Selected" });
      await store.createBusinessUnit({ id: "work-unit", businessSystemId: system.id, projectId: project.id, kind: "machine", name: "Work", status: "ready", metadata: {} });
    } finally { await store.close(); await closeAsyncStorage(storage); }
    const exported = await providerCli(sellerRoot, true, ["business", "export", systemId, "--package", packageRoot, "--include-sensitive", "platform"]);
    expect(exported.stderr).toBe("");
    expect(exported.code).toBe(0);
    const document = JSON.parse(await Bun.file(join(packageRoot, "business.json")).text());
    expect(document.graphMode).toBe("default");
    expect(document.registry?.treeDigest).toMatch(/^sha256:/);
    expect(JSON.stringify(document)).not.toContain(JSON.stringify(registry).slice(1, -1));
    renameSync(registry, registry + "-offline");
    const verify = await providerCli(buyerRoot, true, ["business", "verify", packageRoot]);
    expect(JSON.parse(verify.stdout)).toMatchObject({ ok: true, acceptance: "not_run" });
    const imported = await providerCli(buyerRoot, true, ["business", "import", packageRoot, "--root", buyerRoot]);
    expect(imported.stderr).toBe("");
    const report = JSON.parse(imported.stdout);
    expect(report.acceptance).toBe("needs_acceptance");
    const bindings = join(root, "bindings.json");
    await Bun.write(bindings, JSON.stringify({ run_key: "buyer-registry" }));
    const start = await providerCli(buyerRoot, true, ["business", "accept", report.system.id, "--bindings", bindings]);
    expect(start.stderr).toBe("");
    expect(start.code).toBe(0);
    const pending = JSON.parse(start.stdout);
    expect(pending).toMatchObject({ state: "needs_acceptance", runStatus: "queued" });
    const buyer = createAsyncApp({ root: buyerRoot, env: asyncEnv(buyerRoot), runtime: new LocalProvider({
      "count-text": [Bun.argv[0], resolve("tests/fakes/tools/count_text.ts")],
      "pull-notes": [Bun.argv[0], resolve("tests/fakes/tools/pull_notes.ts")],
    }) });
    try {
      await buyer.recoverQueuedWork();
      expect((await waitForAcceptanceRun(await buyer.store, pending.runId)).status).toBe("completed");
      const accepted = await providerCli(buyerRoot, true, ["business", "accept", report.system.id, "--bindings", bindings]);
      expect(accepted.stderr).toBe("");
      const acceptance = JSON.parse(accepted.stdout);
      expect(acceptance).toMatchObject({ state: "accepted", admitted: 0, acceptanceRunId: pending.runId });
      expect(acceptance.epoch).toMatch(/^e-/);
      const run = await buyer.fetch(new Request("http://localhost/api/v1/business-systems/" + report.system.id + "/runs", {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ dispatch: false }),
      }));
      expect(run.status).toBe(202);
      const runRecord = await run.json() as { id: string; status: string; metadata: unknown };
      expect(runRecord).toMatchObject({ status: "queued", metadata: { kernel: { line: "Line:note-every@1" } } });
      expect(await (await buyer.store).listUnitRuns(runRecord.id)).toHaveLength(1);
    } finally { await buyer.shutdown(); }
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("rejects extra bytes, unsafe manifest paths and changed bytes before installing", { timeout: 60_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-business-corrupt-"));
  const packageRoot = join(root, "package");
  const target = join(root, "new-factory");
  try {
    await createBusinessPackage(packageRoot, { schema: "mao.business-system/1", system: { name: "Portable" } }, root, []);
    const manifestPath = join(packageRoot, "manifest.json");
    const manifest = JSON.parse(await Bun.file(manifestPath).text());
    await Bun.write(join(packageRoot, "extra.txt"), "extra payload");
    const extra = await cli(root, "verify", packageRoot);
    expect(extra.code).toBe(1);
    expect(JSON.parse(extra.stdout)).toMatchObject({ ok: false, acceptance: "not_run" });
    rmSync(join(packageRoot, "extra.txt"));
    await Bun.write(manifestPath, JSON.stringify({ ...manifest, blobs: [{ digest: `sha256:${"0".repeat(64)}`, size: 0, path: "../outside" }] }));
    expect((await cli(root, "verify", packageRoot)).code).toBe(1);
    await Bun.write(manifestPath, JSON.stringify(manifest));
    await Bun.write(join(packageRoot, "business.json"), "tampered");
    expect((await cli(root, "import", packageRoot, "--root", target)).code).toBe(1);
    expect(existsSync(target)).toBe(false);
    expect(existsSync(join(root, "outside"))).toBe(false);
  } finally { rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); }
});

test("rejects external CAS directories when exporting a closed business package", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-business-package-cas-"));
  try {
    const payload = new TextEncoder().encode("fixture bytes outside the selected warehouse");
    const digest = digestBytes(payload);
    const hex = digest.slice(7);
    const outside = join(root, "external");
    const parts = ["cas", "sha256", hex.slice(0, 2)];
    const externalBucket = join(outside, ...parts);
    mkdirSync(externalBucket, { recursive: true });
    await Bun.write(join(externalBucket, hex.slice(2)), payload);
    const document = { schema: "mao.business-system/1", system: { name: "Portable" }, ref: `cas://${digest}` };

    for (const [index, directory] of parts.entries()) {
      const warehouse = join(root, `warehouse-${index}`);
      const parents = parts.slice(0, index);
      mkdirSync(join(warehouse, ...parents), { recursive: true });
      symlinkSync(join(outside, ...parents, directory), join(warehouse, ...parents, directory), "junction");
      const destination = join(root, `package-${index}`);
      await expect(createBusinessPackage(destination, document, warehouse, []))
        .rejects.toMatchObject({ code: "PACKAGE_CORRUPT", detail: { reason: index === 2 ? "invalid CAS bucket" : "invalid CAS directory" } });
      expect(existsSync(destination)).toBe(false);
      expect(readdirSync(root).some((name) => name.startsWith(`.package-${index}-`))).toBe(false);
    }

    const valid = join(root, "valid");
    await createBusinessPackage(valid, document, outside, []);
    expect((await readBusinessPackage(valid)).blobs).toEqual([{ digest, size: payload.byteLength }]);
    expect(new Uint8Array(await Bun.file(businessPackageBlob(valid, digest)).arrayBuffer())).toEqual(payload);
  } finally { rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); }
});

test("rejects known configured secret bytes inside a selected binary payload", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-business-package-secret-"));
  const path = join(root, "package");
  try {
    const source = join(root, "source.bin");
    const secret = "known-test-credential";
    const bytes = new Uint8Array(200_000);
    bytes.set(new TextEncoder().encode(secret), 65_532);
    await Bun.write(source, bytes);
    const digest = digestBytes(bytes);
    const hex = digest.slice(7);
    mkdirSync(join(root, "cas", "sha256", hex.slice(0, 2)), { recursive: true });
    await Bun.write(join(root, "cas", "sha256", hex.slice(0, 2), hex.slice(2)), Bun.file(source));
    await expect(createBusinessPackage(path, { schema: "mao.business-system/1", system: { name: "Portable" }, ref: `cas://${digest}` }, root, [secret]))
      .rejects.toMatchObject({ code: "ASSET_SECRET" });
    expect(existsSync(path)).toBe(false);
  } finally { rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); }
});

test("exports a business package from an injected blob provider", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-business-package-remote-"));
  try {
    const blobRoot = join(root, "remote-cache");
    const provider = new LocalBlobProvider(blobRoot);
    const payload = new TextEncoder().encode("provider-backed bytes");
    const digest = await provider.put(payload);
    const packageRoot = join(root, "package");
    await createBusinessPackage(packageRoot, { schema: "mao.business-system/1", system: { name: "Remote source" }, ref: `cas://${digest}` }, join(root, "no-local-cas"), [], provider);
    expect((await readBusinessPackage(packageRoot)).blobs).toEqual([{ digest, size: payload.byteLength }]);
    expect(new TextDecoder().decode(await Bun.file(businessPackageBlob(packageRoot, digest)).arrayBuffer())).toBe("provider-backed bytes");
  } finally { rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); }
});

test("exports and imports a business package through the production-mode provider path", { timeout: 60_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-business-package-production-"));
  const packageRoot = join(root, "package");
  const targetRoot = join(root, "target");
  try {
    await createBusinessPackage(packageRoot, { schema: "mao.business-system/1", system: { name: "Production import" } }, root, []);
    const imported = await productionCli(targetRoot, "import", packageRoot, "--root", targetRoot);
    expect(imported.code).toBe(0);
    const document = JSON.parse(imported.stdout);
    expect(document.system.name).toBe("Production import");
    const exported = await productionCli(targetRoot, "export", document.system.id, "--package", join(root, "exported"), "--include-sensitive", "platform");
    expect(exported.code).toBe(0);
    expect((await readBusinessPackage(join(root, "exported"))).document).toBeDefined();
    const localRoot = join(root, "local-roundtrip");
    const roundTrip = await cli(join(root, "isolated"), "import", join(root, "exported"), "--root", localRoot);
    expect(roundTrip.code).toBe(0);
    expect(JSON.parse(roundTrip.stdout).system.name).toBe("Production import");
  } finally { rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); }
});

test("rejects an invalid production graph before publishing CAS objects", { timeout: 60_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-business-package-production-rollback-"));
  const packageRoot = join(root, "package");
  const targetRoot = join(root, "target");
  try {
    const payload = new TextEncoder().encode("rollback payload\n");
    const digest = digestBytes(payload);
    const hex = digest.slice(7);
    mkdirSync(join(root, "cas", "sha256", hex.slice(0, 2)), { recursive: true });
    await Bun.write(join(root, "cas", "sha256", hex.slice(0, 2), hex.slice(2)), payload);
    await createBusinessPackage(packageRoot, {
      schema: "mao.business-system/1",
      system: { name: "Rejected production import" },
      ref: `cas://${digest}`,
      graph: { invalid: true },
    }, root, []);
    const rejected = await productionCli(targetRoot, "import", packageRoot, "--root", targetRoot);
    expect(rejected.code).toBe(1);
    expect(existsSync(join(targetRoot, "cas", "sha256", hex.slice(0, 2), hex.slice(2)))).toBe(false);
  } finally { rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); }
});

test("production export scans secrets from the configured SecretProvider", { timeout: 60_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-business-package-production-secret-"));
  const packageRoot = join(root, "package");
  const app = factory(root);
  try {
    const system = app.store.createBusinessSystem({ name: "Production secret scan" });
    const project = app.store.createIntake({ business_system_id: system.id, name: "Selected project" });
    const secret = "production-export-secret";
    const request = app.store.createSecretRequest({
      projectId: project.id,
      name: "PUBLISH_TOKEN",
      vaultRef: "vault://production-export-secret",
    });
    app.vault.put(request.vaultRef, secret);
    app.store.markSecretAvailable(request.id);

    const payload = new Uint8Array(128 * 1024);
    payload.set(new TextEncoder().encode(secret), 65_531);
    const payloadPath = join(root, "payload.bin");
    await Bun.write(payloadPath, payload);
    const warehouse = new Warehouse(root, app.store.db, app.store.clock);
    const digest = await warehouse.putFile(payloadPath);
    const artifact = app.store.addArtifact({
      projectId: project.id,
      recordType: "material",
      kind: "binary-output",
      ref: "material://binary-output",
      files: [{ ref: "cas://" + digest, path: "payload.bin", digest, mediaType: "application/octet-stream" }],
      metadata: {},
    });
    app.store.registerArtifactFiles(artifact.id, [{ position: 0, digest, size: payload.byteLength }]);

    const exported = await productionCli(root, "export", system.id, "--package", packageRoot, "--include-sensitive", "platform");
    expect(exported.code).toBe(1);
    expect(exported.stdout).toBe("");
    expect(exported.stderr).not.toContain(secret);
    expect(existsSync(packageRoot)).toBe(false);
  } finally {
    app.stop();
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("accepts legacy business package manifests without protection metadata", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-business-package-legacy-manifest-"));
  try {
    const packageRoot = join(root, "package");
    await createBusinessPackage(packageRoot, { schema: "mao.business-system/1", system: { name: "Legacy package" } }, root, []);
    const manifestPath = join(packageRoot, "manifest.json");
    const manifest = JSON.parse(await Bun.file(manifestPath).text());
    delete manifest.protection;
    await Bun.write(manifestPath, `${JSON.stringify(manifest)}\n`);
    expect((await readBusinessPackage(packageRoot)).protection).toEqual({ mode: "plaintext", envelope: "portable" });
  } finally { rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); }
});

test("accepts legacy manifests without isolation and restores the fixed portable contract", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-business-package-legacy-isolation-"));
  try {
    const packageRoot = join(root, "package");
    await createBusinessPackage(packageRoot, { schema: "mao.business-system/1", system: { name: "Legacy package" } }, root, []);
    const manifestPath = join(packageRoot, "manifest.json");
    const manifest = JSON.parse(await Bun.file(manifestPath).text());
    delete manifest.isolation;
    await Bun.write(manifestPath, `${JSON.stringify(manifest)}\n`);
    expect((await readBusinessPackage(packageRoot)).isolation).toEqual({
      scope: "business", identities: "remapped", secrets: "references-only", runtime: "reset", host: "omitted",
    });
  } finally { rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); }
});

test("rejects a package that weakens platform isolation", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-business-package-isolation-"));
  try {
    const packageRoot = join(root, "package");
    await createBusinessPackage(packageRoot, { schema: "mao.business-system/1", system: { name: "Portable package" } }, root, []);
    const manifestPath = join(packageRoot, "manifest.json");
    const manifest = JSON.parse(await Bun.file(manifestPath).text());
    manifest.isolation = { scope: "factory", identities: "preserved", secrets: "included", runtime: "resumed", host: "included" };
    await Bun.write(manifestPath, `${JSON.stringify(manifest)}\n`);
    await expect(readBusinessPackage(packageRoot)).rejects.toMatchObject({ code: "PACKAGE_CORRUPT", detail: { reason: "manifest" } });
  } finally { rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); }
});

test("rejects an unsupported encrypted package envelope instead of treating it as plaintext", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-business-package-protection-"));
  try {
    const packageRoot = join(root, "package");
    await createBusinessPackage(packageRoot, { schema: "mao.business-system/1", system: { name: "Protected package" } }, root, []);
    const manifestPath = join(packageRoot, "manifest.json");
    const manifest = JSON.parse(await Bun.file(manifestPath).text());
    manifest.protection = { mode: "public-key", envelope: "future" };
    await Bun.write(manifestPath, `${JSON.stringify(manifest)}\n`);
    await expect(readBusinessPackage(packageRoot)).rejects.toMatchObject({ code: "PACKAGE_CORRUPT", detail: { reason: "manifest" } });
  } finally { rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); }
});
