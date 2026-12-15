import { expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AsyncBusinessStore } from "../src/async-db";
import { AsyncIngressService } from "../src/ingress";
import { createAsyncApp, startAsyncServer, type AsyncBusinessApp } from "../src/async-server";

type Scope = "unit_only" | "unit_and_projects";
type RecycleBin = {
  items: Array<{ id: string; name: string; scope: Scope; projectCount: number; deletedAt: string; expiresAt: string }>;
  serverTime: string;
};

const binPath = "/api/v1/recycle-bin";
const systemPath = (id: string) => "/api/v1/business-systems/" + encodeURIComponent(id);
const projectPath = (id: string) => "/api/v1/projects/" + encodeURIComponent(id);
const csrf = "recycle-test-csrf";

function request(app: AsyncBusinessApp, path: string, method = "GET", body?: object, token?: string) {
  return app.fetch(new Request("http://localhost" + path, {
    method,
    headers: {
      ...(body && { "content-type": "application/json" }),
      ...(token && { authorization: "Bearer " + token, "x-mao-csrf": csrf }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  }));
}

async function expectStatus(response: Response, status: number) {
  if (response.status !== status) {
    throw new Error(`Expected HTTP ${status}, got ${response.status} with body ${await response.text()}`);
  }
}

function environment(root: string) {
  return { MAO_STORAGE_MODE: "local", FACTORY_ROOT: root, MAO_SQLITE_DSN: `sqlite://${join(root, "factory.db")}` };
}

async function registerUnit(store: AsyncBusinessStore, name: string) {
  const system = await store.createBusinessSystem({ name });
  const project = await store.createProject({ businessSystemId: system.id, name: "源码项目 " + name });
  const unit = await store.createBusinessUnit({
    id: project.id + ":operator", businessSystemId: system.id, projectId: project.id,
    kind: "operator", name: "Operator", status: "ready", metadata: {},
  });
  return { system, project, unit };
}

for (const scope of ["unit_only", "unit_and_projects"] as const) {
  test(`async recycling ${scope} fences scoped Foreman work and retires delayed turns before restore`, async () => {
    const root = mkdtempSync(join(tmpdir(), "mao-recycle-turns-"));
    const interrupted: string[] = [];
    const app = createAsyncApp({ root, env: environment(root), dispatchers: { cancelForeman: id => { interrupted.push(id); } } });
    try {
      const store = await app.store;
      const { system, project } = await registerUnit(store, "Owner");
      const other = await registerUnit(store, "Other");
      await store.saveHarnessProfile({ role: "foreman", runtime: "claude-code", model: "fixture" });
      const profile = (await store.listHarnessProfiles()).find(row => row.role === "foreman")!;
      const enqueue = async (metadata: Record<string, string>) => (await store.enqueueForemanTalk({ body: "Work", metadata })).envelope.id;
      const claimed = await enqueue({ business_system_id: system.id, project_id: project.id });
      expect(await store.claimForemanExecution(claimed, "live", { systemId: system.id, projectId: project.id }, profile)).toBeDefined();
      const queued = await enqueue({ project_id: project.id });
      const unrelated = await enqueue({ project_id: other.project.id });
      const global = await enqueue({});
      const path = systemPath(system.id);
      await expectStatus(await request(app, path, "DELETE", { confirmation: "Confirm delete Owner", scope }), 200);
      expect(interrupted).toContain(claimed);
      expect(await store.ownsForemanClaim(claimed, "live")).toBe(false);
      expect((await store.getForemanMessage(claimed))?.status).toBe("cancelled");
      const survivors = [unrelated, global];
      if (scope === "unit_only") survivors.unshift(queued);
      else expect((await store.getForemanMessage(queued))?.status).toBe("cancelled");
      const late = await enqueue(scope === "unit_only" ? { business_system_id: system.id } : { project_id: project.id });
      expect(await store.listQueuedForemanMessageIds()).toEqual(survivors);
      expect((await store.listForemanInbox()).map(turn => turn.id)).toEqual(survivors);
      expect(await store.claimForemanExecution(late, "hidden", {}, profile)).toBeUndefined();
      expect(await store.claimForemanMessage(late)).toBeUndefined();
      await expectStatus(await request(app, path + "/restore", "POST"), 200);
      expect((await store.getForemanMessage(late))?.status).toBe("cancelled");
      expect(await store.listQueuedForemanMessageIds()).toEqual(survivors);
    } finally {
      await app.shutdown();
      rmSync(root, { recursive: true, force: true });
    }
  });

  test(`async HTTP moves ${scope} to the recycle bin and restores the unit without rerunning it`, async () => {
    const root = mkdtempSync(join(tmpdir(), "mao-async-recycle-"));
    const cancelled: string[] = [];
    const dispatched: string[] = [];
    const app = createAsyncApp({ root, env: environment(root), dispatchers: {
      cancelRun: async (id) => { cancelled.push(id); },
      operator: async (id) => { dispatched.push(id); },
    } });
    try {
      const store = await app.store;
      const { system, project, unit } = await registerUnit(store, scope === "unit_only" ? "订单分析" : "Order analysis");
      const downstream = await store.createBusinessSystem({ name: "Delivery" });
      const relocating = scope === "unit_only"
        ? await store.createProject({ businessSystemId: system.id, name: "Relocated project" })
        : undefined;
      await store.mutateFactoryLink({ sourceSystemId: system.id, targetSystemId: downstream.id }, true);
      const run = await store.createBusinessRun({ businessSystemId: system.id, dispatch: true });
      const claimed = await store.claimUnitRun(run.id, unit.id, "active-run");
      expect(claimed?.status).toBe("running");
      const previousStatus = scope === "unit_only" ? "active" : "disabled";
      if (previousStatus === "disabled") await store.updateBusinessSystemControl(system.id, { status: previousStatus });
      const path = systemPath(system.id);
      const language = scope === "unit_only" ? "确认删除 " : "Confirm delete ";
      const valid = { confirmation: language + system.name, scope };
      expect((await request(app, path, "DELETE", { ...valid, confirmation: language + project.name })).status).toBe(400);
      await expectStatus(await request(app, path, "DELETE", valid), 200);
      expect((await request(app, path, "DELETE", valid)).status).toBe(404);
      expect((await request(app, path)).status).toBe(404);
      expect((await request(app, path + "/runs", "POST", { dispatch: false })).status).toBe(404);
      const bootstrapResponse = await request(app, "/api/web/bootstrap");
      expect(bootstrapResponse.status).toBe(200);
      const bootstrap = await bootstrapResponse.json() as {
        graph: { factory: { nodes: Array<{ id: string }> } };
        hidden_workareas: Array<{ id: string }>;
      };
      expect(bootstrap.graph.factory.nodes.map(({ id }) => id)).toEqual([downstream.id]);
      expect(bootstrap.hidden_workareas.some(({ id }) => id === system.id)).toBe(false);
      const listed = await (await request(app, binPath)).json() as RecycleBin;
      expect(listed.items).toHaveLength(1);
      const entry = listed.items[0]!;
      expect(entry).toMatchObject({ id: system.id, name: system.name, scope, projectCount: relocating ? 2 : 1 });
      expect(Date.parse(entry.expiresAt) - Date.parse(entry.deletedAt)).toBe(24 * 60 * 60 * 1000);
      expect(Date.parse(listed.serverTime)).toBeGreaterThanOrEqual(Date.parse(entry.deletedAt));
      expect(await store.db.query("SELECT status FROM business_runs WHERE id=?").get(run.id)).toEqual({ status: "cancelled" });
      expect(await store.db.query("SELECT status FROM unit_runs WHERE id=?").get(claimed!.id)).toEqual({ status: "cancelled" });
      expect(cancelled).toEqual([run.id]);
      if (relocating) {
        const retained = await request(app, projectPath(project.id));
        expect(retained.status).toBe(200);
        expect((await retained.json() as { businessSystemId?: string }).businessSystemId).toBeUndefined();
        expect(await store.db.query("SELECT business_system_id FROM projects WHERE id=?").get(project.id)).toEqual({ business_system_id: null });
        await store.db.query("UPDATE projects SET business_system_id=? WHERE id=?").run(downstream.id, relocating.id);
      } else {
        expect((await request(app, projectPath(project.id))).status).toBe(404);
      }
      expect((await request(app, path + "/restore", "POST")).status).toBe(200);
      expect((await request(app, path + "/restore", "POST")).status).toBe(404);
      expect((await request(app, path)).status).toBe(200);
      expect(await store.getBusinessSystem(system.id)).toMatchObject({ status: previousStatus });
      expect(await store.getProject(project.id)).toMatchObject({ businessSystemId: system.id });
      if (relocating) expect(await store.getProject(relocating.id)).toMatchObject({ businessSystemId: downstream.id });
      expect(await store.listFactoryLinks(system.id)).toEqual([{ sourceSystemId: system.id, targetSystemId: downstream.id }]);
      expect(await store.getBusinessRun(run.id)).toMatchObject({ status: "cancelled" });
      expect(dispatched).toEqual([]);
      expect((await (await request(app, binPath)).json() as RecycleBin).items).toEqual([]);
      const newRun = await request(app, path + "/runs", "POST", { dispatch: false });
      await expectStatus(newRun, previousStatus === "active" ? 202 : 409);
      if (previousStatus === "active") expect((await newRun.json() as { id: string }).id).not.toBe(run.id);
    } finally {
      await app.shutdown();
      rmSync(root, { recursive: true, force: true });
    }
  });
}

test("an unavailable executor is retried and a pending stop is reported after committing deletion", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-recycle-stop-"));
  const attempts: string[] = [];
  const app = createAsyncApp({ root, env: environment(root), dispatchers: {
    cancelRun: async id => { attempts.push(id); if (attempts.length <= 2) throw new Error("executor offline"); },
  } });
  try {
    const store = await app.store;
    const { system } = await registerUnit(store, "Pending");
    const run = await store.createBusinessRun({ businessSystemId: system.id });
    const path = systemPath(system.id);
    const result = await request(app, path, "DELETE", { confirmation: "Confirm delete Pending", scope: "unit_only" });
    expect(result.status).toBe(200);
    expect(await result.json()).toMatchObject({ stoppedRuns: 0, warning: "RECYCLE_STOP_PENDING" });
    expect(attempts).toEqual([run.id, run.id]);
    await app.recoverQueuedWork();
    await app.recoverQueuedWork();
    expect(attempts).toEqual([run.id, run.id, run.id]);
    expect((await request(app, path + "/restore", "POST")).status).toBe(200);
    expect((await store.getBusinessRun(run.id))?.status).toBe("cancelled");
  } finally {
    await app.shutdown();
    rmSync(root, { recursive: true, force: true });
  }
});

test("a slow stop remains pending and a late failure cannot cancel a manually retried run", { timeout: 10_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-recycle-retry-"));
  let release!: () => void;
  const waiting = new Promise<void>(resolve => { release = resolve; });
  const calls: string[] = [];
  const app = createAsyncApp({ root, env: environment(root), dispatchers: {
    cancelRun: async id => {
      calls.push(id);
      await waiting;
      throw new Error("old executor disconnected");
    },
  } });
  try {
    const store = await app.store;
    const { system } = await registerUnit(store, "Delayed");
    const run = await store.createBusinessRun({ businessSystemId: system.id });
    const path = systemPath(system.id);
    const removed = await request(app, path, "DELETE", { confirmation: "Confirm delete Delayed", scope: "unit_only" });
    expect(await removed.json()).toMatchObject({ stoppedRuns: 0, warning: "RECYCLE_STOP_PENDING" });
    await expectStatus(await request(app, path + "/restore", "POST"), 200);
    expect((await store.retryBusinessRun(run.id))?.status).toBe("queued");
    release();
    await app.recoverQueuedWork();
    expect(calls).toEqual([run.id]);
    expect(await store.db.query("SELECT run_id FROM business_recycle_stops WHERE run_id=?").get(run.id)).toBeNull();
  } finally {
    release();
    await app.shutdown();
    rmSync(root, { recursive: true, force: true });
  }
});

for (const remote of [false, true]) {
  test(`async recycling counts only acknowledged stops for a ${remote ? "remote" : "local"} worker`, { timeout: 15_000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), "mao-recycle-worker-"));
    const options = { root, env: environment(root) };
    let begin!: () => void, signalSeen!: () => void, finish!: () => void;
    const started = new Promise<void>(resolve => { begin = resolve; });
    const interrupted = new Promise<void>(resolve => { signalSeen = resolve; });
    const release = new Promise<void>(resolve => { finish = resolve; });
    const owner = createAsyncApp({ ...options, machine: async (_runId, _unitId, _store, _claim, signal) => {
      signal!.addEventListener("abort", signalSeen, { once: true });
      begin();
      await release;
    } });
    let app = owner;
    try {
      const store = await owner.store;
      const system = await store.createBusinessSystem({ name: "Worker" });
      const project = await store.createProject({ businessSystemId: system.id, name: "Worker project" });
      await store.createBusinessUnit({ id: "busy", businessSystemId: system.id, projectId: project.id,
        kind: "machine", name: "Busy", status: "ready", metadata: {} });
      const path = systemPath(system.id);
      const run = await store.createBusinessRun({ businessSystemId: system.id, dispatch: true });
      await owner.recoverQueuedWork();
      await started;
      if (remote) app = createAsyncApp(options);
      const observer = await app.store;
      let returned = false;
      const response = request(app, path, "DELETE", { confirmation: "Confirm delete Worker", scope: "unit_only" })
        .then(value => { returned = true; return value; });
      await interrupted;
      const pending = observer.db.query("SELECT run_id FROM business_recycle_stops WHERE run_id=?");
      expect(await pending.get(run.id)).toBeTruthy();
      if (remote) expect(await (await response).json()).toMatchObject({ stoppedRuns: 0, warning: "RECYCLE_STOP_PENDING" });
      else expect(returned).toBe(false);
      finish();
      if (remote) {
        await owner.shutdown();
        await app.recoverQueuedWork();
      } else expect(await (await response).json()).toMatchObject({ stoppedRuns: 1 });
      expect(await pending.get(run.id)).toBeNull();
    } finally {
      finish();
      await owner.shutdown();
      if (remote) await app.shutdown();
      rmSync(root, { recursive: true, force: true });
    }
  });
}

test("recycling preserves projected terminal ingress history and cancels only unfinished work", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-recycle-ingress-"));
  const app = createAsyncApp({ root, env: environment(root), dispatchers: {} });
  try {
    const store = await app.store;
    const ingress = new AsyncIngressService(store, app.storage.secret, app.storage.blob);
    const { system, project, unit } = await registerUnit(store, "History");
    const enqueue = (runId?: string) => store.createIngressRequest({ routeId: "route", businessSystemId: system.id,
      projectId: project.id, status: "queued", bodySize: 1, runId });
    const records = [];
    for (const status of ["completed", "failed", "queued"] as const) {
      const run = await store.createBusinessRun({ businessSystemId: system.id });
      const record = await enqueue(run.id);
      if (status !== "queued") {
        const claimed = await store.claimUnitRun(run.id, unit.id, "worker-" + status);
        await store.completeUnitRun(claimed!.id, status, [], status === "failed" ? "predecessor-failed" : undefined, claimed!.sessionId);
      }
      expect((await store.getIngressRequest(record.id))?.status).toBe("queued");
      expect((await ingress.get(record.id))?.status).toBe(status);
      records.push(record.id);
    }
    records.push((await enqueue()).id);
    const path = systemPath(system.id);
    await expectStatus(await request(app, path, "DELETE", { confirmation: "Confirm delete History", scope: "unit_and_projects" }), 200);
    await expectStatus(await request(app, path + "/restore", "POST"), 200);
    expect(await Promise.all(records.map(async id => (await ingress.get(id))?.status)))
      .toEqual(["completed", "failed", "cancelled", "cancelled"]);
  } finally {
    await app.shutdown();
    rmSync(root, { recursive: true, force: true });
  }
});

test("async recycling stops the active sibling of a failed run", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-async-recycle-failed-"));
  const cancellations: string[] = [];
  const app = createAsyncApp({ root, env: environment(root), dispatchers: { cancelRun: async id => { cancellations.push(id); } } });
  try {
    const store = await app.store;
    const { system, project, unit } = await registerUnit(store, "Independent branches");
    const other = await store.createBusinessUnit({ id: "sibling", businessSystemId: system.id, projectId: project.id,
      kind: "operator", name: "Sibling", status: "ready", metadata: {} });
    const run = await store.createBusinessRun({ businessSystemId: system.id, dispatch: true });
    const sibling = await store.claimUnitRun(run.id, other.id, "running-sibling");
    expect(sibling?.status).toBe("running");
    const denied = (await store.listUnitRuns(run.id)).find(item => item.unitId === unit.id)!;
    expect((await store.completeUnitRun(denied.id, "waiting_resources", [], "SANDBOX_GRANT_UNSUPPORTED"))?.status).toBe("waiting_resources");
    await store.resolveCapabilityRun(denied.id, "deny_and_adapt_operator");
    expect((await store.getBusinessRun(run.id))?.status).toBe("failed");
    expect((await store.getUnitRun(run.id, sibling!.id))?.status).toBe("running");

    const path = systemPath(system.id);
    const removed = await request(app, path, "DELETE", { confirmation: "Confirm delete Independent branches", scope: "unit_only" });
    await expectStatus(removed, 200);
    expect(await removed.json()).toMatchObject({ stoppedRuns: 1 });
    expect(cancellations).toEqual([run.id]);
    await expectStatus(await request(app, path + "/restore", "POST"), 200);
    expect((await store.getBusinessRun(run.id))?.status).toBe("cancelled");
    expect((await store.getUnitRun(run.id, denied.id))?.status).toBe("blocked");
    expect(await store.getUnitRun(run.id, sibling!.id)).toMatchObject({ status: "cancelled", error: "run-cancelled" });
  } finally {
    await app.shutdown();
    rmSync(root, { recursive: true, force: true });
  }
});

test("async recycling cancels a recoverable failure before a fault is recorded", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-async-recycle-recoverable-"));
  const cancellations: string[] = [];
  const app = createAsyncApp({ root, env: environment(root), dispatchers: { cancelRun: async id => { cancellations.push(id); } } });
  try {
    const store = await app.store;
    const { system } = await registerUnit(store, "Incomplete recovery");
    const failedRun = async (error: string) => {
      const run = await store.createBusinessRun({ businessSystemId: system.id, dispatch: true });
      const [unit] = await store.listUnitRuns(run.id);
      await store.db.query("UPDATE unit_runs SET status='failed',error=? WHERE id=?").run(error, unit!.id);
      await store.db.query("UPDATE business_runs SET status='failed' WHERE id=?").run(run.id);
      return run.id;
    };
    const recoverable = await failedRun("operator-runtime-unavailable");
    const terminal = await failedRun("predecessor-failed");
    const faults = store.db.query("SELECT unit_run_id FROM operator_faults");
    expect(await faults.all()).toEqual([]);

    const path = systemPath(system.id);
    const removed = await request(app, path, "DELETE", { confirmation: "Confirm delete Incomplete recovery", scope: "unit_only" });
    await expectStatus(removed, 200);
    expect(await removed.json()).toMatchObject({ stoppedRuns: 1 });
    expect(cancellations).toEqual([recoverable]);
    await expectStatus(await request(app, path + "/restore", "POST"), 200);
    await store.recoverOperatorFaults();
    expect((await store.getBusinessRun(recoverable))?.status).toBe("cancelled");
    expect((await store.getBusinessRun(terminal))?.status).toBe("failed");
    expect(await faults.all()).toEqual([]);
  } finally {
    await app.shutdown();
    rmSync(root, { recursive: true, force: true });
  }
});

test("async recycle-bin routes require Foreman access to the entire production unit", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-async-recycle-auth-"));
  const app = createAsyncApp({ root, env: environment(root), dispatchers: {} });
  const scopes = process.env.MAO_AUTH_SCOPES_JSON;
  const previousCsrf = process.env.MAO_CSRF_TOKEN;
  try {
    const store = await app.store;
    const { system, project } = await registerUnit(store, "Owned");
    const other = await store.createBusinessSystem({ name: "Other" });
    process.env.MAO_AUTH_SCOPES_JSON = JSON.stringify({
      admin: { role: "admin" },
      owner: { role: "foreman", business_systems: [system.id] },
      projectOnly: { role: "foreman", projects: [project.id] },
      operator: { role: "operator", business_systems: [system.id] },
    });
    process.env.MAO_CSRF_TOKEN = csrf;
    const ownedBody = { confirmation: "Confirm delete " + system.name, scope: "unit_and_projects" };
    expect((await request(app, systemPath(system.id), "DELETE", ownedBody, "projectOnly")).status).toBe(403);
    expect((await request(app, systemPath(system.id), "DELETE", ownedBody, "operator")).status).toBe(403);
    expect((await request(app, systemPath(system.id), "DELETE", ownedBody, "owner")).status).toBe(200);
    expect((await request(app, systemPath(other.id), "DELETE", { confirmation: "Confirm delete Other", scope: "unit_only" }, "admin")).status).toBe(200);
    for (const [token, expected] of [["admin", [system.id, other.id]], ["owner", [system.id]], ["projectOnly", []]] as const) {
      const bin = await request(app, binPath, "GET", undefined, token);
      expect(bin.status).toBe(200);
      expect((await bin.json() as RecycleBin).items.map(({ id }) => id).sort()).toEqual([...expected].sort());
    }
    expect((await request(app, systemPath(other.id) + "/restore", "POST", undefined, "owner")).status).toBe(403);
    expect((await request(app, systemPath(system.id) + "/restore", "POST", undefined, "projectOnly")).status).toBe(403);
    expect((await request(app, systemPath(system.id) + "/restore", "POST", undefined, "owner")).status).toBe(200);
  } finally {
    if (scopes === undefined) delete process.env.MAO_AUTH_SCOPES_JSON;
    else process.env.MAO_AUTH_SCOPES_JSON = scopes;
    if (previousCsrf === undefined) delete process.env.MAO_CSRF_TOKEN;
    else process.env.MAO_CSRF_TOKEN = previousCsrf;
    await app.shutdown();
    rmSync(root, { recursive: true, force: true });
  }
});

test("async startup purges expired entries and keeps unexpired entries and retained projects", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-async-recycle-restart-"));
  const options = { root, env: environment(root), dispatchers: {} };
  const first = createAsyncApp(options);
  let reopened: Awaited<ReturnType<typeof startAsyncServer>> | undefined;
  try {
    const store = await first.store;
    const retained = await registerUnit(store, "Retain project");
    const purge = await registerUnit(store, "Purge project");
    const unexpired = await registerUnit(store, "Can restore");
    const vaultRef = "vault://secret/" + randomUUID();
    await first.storage.secret.put(vaultRef, "fixture-only-secret");
    await store.createSecretRequest({ projectId: purge.project.id, name: "KEY", vaultRef });
    for (const [item, scope] of [[retained, "unit_only"], [purge, "unit_and_projects"], [unexpired, "unit_and_projects"]] as const) {
      const confirmation = "Confirm delete " + item.system.name;
      expect((await request(first, systemPath(item.system.id), "DELETE", { confirmation, scope })).status).toBe(200);
    }
    for (const item of [retained, purge]) {
      // Advance the persisted deletion window without a 24-hour wait.
      await store.db.query("UPDATE business_recycle_bin SET deleted_at=?,expires_at=? WHERE business_system_id=?")
        .run("2000-01-01T00:00:00.000Z", "2000-01-02T00:00:00.000Z", item.system.id);
      expect((await request(first, systemPath(item.system.id) + "/restore", "POST")).status).toBe(410);
      expect(await store.db.query("SELECT id FROM business_systems WHERE id=?").get(item.system.id)).toEqual({ id: item.system.id });
    }
    expect((await (await request(first, binPath)).json() as RecycleBin).items.map(({ id }) => id)).toEqual([unexpired.system.id]);
    await first.shutdown();
    reopened = await startAsyncServer({ ...options, hostname: "127.0.0.1", port: 0 });
    const state = await reopened.app.store;
    for (const item of [retained, purge]) {
      expect(await state.db.query("SELECT id FROM business_systems WHERE id=?").get(item.system.id)).toBeNull();
      expect(await state.db.query("SELECT id FROM business_units WHERE id=?").get(item.unit.id)).toBeNull();
      expect(await state.db.query("SELECT business_system_id FROM business_recycle_bin WHERE business_system_id=?").get(item.system.id)).toBeNull();
    }
    expect(await state.getProject(retained.project.id)).toMatchObject({ id: retained.project.id });
    expect(await state.db.query("SELECT business_system_id FROM projects WHERE id=?").get(retained.project.id)).toEqual({ business_system_id: null });
    expect(await state.db.query("SELECT id FROM projects WHERE id=?").get(purge.project.id)).toBeNull();
    expect(await reopened.app.storage.secret.get(vaultRef)).toBeUndefined();
    const bin = await fetch(new URL(binPath, reopened.server.url));
    expect(bin.status).toBe(200);
    expect((await bin.json() as RecycleBin).items.map(({ id }) => id)).toEqual([unexpired.system.id]);
    const restore = await fetch(new URL(systemPath(unexpired.system.id) + "/restore", reopened.server.url), { method: "POST" });
    expect(restore.status).toBe(200);
    expect(await state.getProject(unexpired.project.id)).toMatchObject({ businessSystemId: unexpired.system.id });
  } finally {
    await reopened?.shutdown();
    await first.shutdown();
    rmSync(root, { recursive: true, force: true });
  }
});
