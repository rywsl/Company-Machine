import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FakeClock } from "../src/legacy/foundation";
import { createApp, startServer, type BackendApp } from "../src/server";
import { VaultStore } from "../src/vault";
import { deletionPhrase, guideLocales, isLocale, locales, resolveLocale } from "../../shared/locales";

const bin = "/api/v1/recycle-bin";
const systemPath = (id: string) => "/api/v1/business-systems/" + encodeURIComponent(id);
const projectPath = (id: string) => "/api/v1/projects/" + encodeURIComponent(id);
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "mao-recycle-"));
  const dbPath = join(root, "factory.db");
  const clock = new FakeClock();
  const vault = new VaultStore(join(root, "vault.json"), join(root, "vault.key"), clock, {});
  return { storageRoot: root, dbPath, legacyPath: dbPath, dispatchWork: false, clock, vault };
}

async function request(app: BackendApp, path: string, method = "GET", body?: unknown, token?: string) {
  return app.fetch(new Request("http://localhost" + path, {
    method, headers: { "content-type": "application/json", ...(token ? { authorization: "Bearer " + token, "x-mao-csrf": "test" } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }));
}

test("every README language requires its exact recycle confirmation with the original unit name", async () => {
  const homepage: string = readFileSync("README.md", "utf8").split("\n")[0];
  const guides = ["en", ...Array.from(homepage.matchAll(/\(docs\/README_([\w-]+)\.md\)/g), match => match[1])];
  expect(locales.map(id => guideLocales[id]).sort()).toEqual(guides.sort());
  expect(isLocale("ja")).toBe(false);
  expect(resolveLocale("de_AT.UTF-8")).toBe("de-DE");
  expect(resolveLocale("bogus", "pt-BR")).toBe("pt-BR");
  const options = fixture();
  const app = createApp(options);
  try {
    for (const locale of locales) {
      expect(resolveLocale(guideLocales[locale])).toBe(locale);
      const unit = app.store.createBusinessSystem({ name: "日報 $& {name} " + locale });
      const path = systemPath(unit.id);
      const phrase = deletionPhrase(locale, unit.name);
      expect(phrase).toContain(unit.name);
      const remove = (confirmation: string) => request(app, path, "DELETE", { confirmation, scope: "unit_only" });
      expect((await remove(phrase + " ")).status).toBe(400);
      expect((await remove(unit.name)).status).toBe(400);
      expect((await remove(phrase)).status).toBe(200);
    }
  } finally {
    await app.shutdown();
    rmSync(options.storageRoot, { recursive: true, force: true });
  }
});

for (const scope of ["unit_only", "unit_and_projects"]) {
  test("recycle and restore " + scope + " exactly once, preserving the next unit and cancelling work", async () => {
    const options = fixture();
    const app = createApp(options);
    const { store } = app;
    try {
      const system = store.createBusinessSystem({ name: "日报 $& Report" });
      const first = store.createIntake({ name: "A", business_system_id: system.id, local_folder: options.storageRoot });
      const other = store.createIntake({ name: "B", business_system_id: system.id });
      const asset = store.addArtifact({ projectId: first.id, ref: "report", kind: "text", metadata: {} });
      const downstream = store.createBusinessSystem({ name: "邮件发送" });
      store.createIntake({ name: "C", business_system_id: downstream.id });
      const link = { sourceSystemId: system.id, targetSystemId: downstream.id };
      store.mutateFactoryLink(link, true);
      const unrelated = store.createBusinessRun(downstream.id)!;
      const running = store.createBusinessRun(system.id)!;
      const paused = store.createBusinessRun(system.id)!;
      const queued = store.createBusinessRun(system.id)!;
      const turn = store.enqueueForemanTalk({ body: "Project", metadata: { project_id: first.id } }).envelope;
      const claimed = store.enqueueForemanTalk({ body: "System", metadata: { business_system_id: system.id } }).envelope;
      expect(store.claimForemanMessage(claimed.id, "owner")?.status).toBe("claimed");
      expect(store.claimUnitRun(running.id, first.id + ":operator", "running")?.status).toBe("running");
      expect(store.pauseBusinessRun(paused.id)?.status).toBe("paused");
      const path = systemPath(system.id);
      const deletion = { confirmation: (scope === "unit_only" ? "确认删除 " : "Confirm delete ") + system.name, scope };
      for (const invalid of ["确认删除 A", deletion.confirmation + " ", system.name, "", null]) {
        expect((await request(app, path, "DELETE", { ...deletion, confirmation: invalid })).status).toBe(400);
      }
      expect((await request(app, path, "DELETE", { confirmation: deletion.confirmation })).status).toBe(400);
      expect(store.getBusinessRun(running.id)?.status).toBe("running");
      const results = await Promise.all([request(app, path, "DELETE", deletion), request(app, path, "DELETE", deletion)]);
      expect(results.map(r => r.status).sort()).toEqual([200, 404]);
      expect(store.getBusinessRun(unrelated.id)?.status).toBe("queued");
      expect(store.getForemanMessage(claimed.id)?.status).toBe("cancelled");
      expect(store.getForemanMessage(turn.id)?.status).toBe(scope === "unit_only" ? "queued" : "cancelled");
      const late = store.enqueueForemanTalk({ body: "Delayed", metadata: { business_system_id: system.id } }).envelope;
      expect(store.listQueuedForemanMessageIds()).not.toContain(late.id);
      expect(store.listForemanInbox().some(item => item.id === late.id)).toBe(false);
      expect(store.claimForemanMessage(late.id)).toBeUndefined();
      expect(store.listFactoryLinks()).toEqual([]);
      expect(store.getBusinessSystem(system.id)).toBeUndefined();
      expect(store.createBusinessRun(system.id)).toBeUndefined();
      expect(store.claimUnitRun(queued.id, other.id + ":operator", "late")).toBeUndefined();
      expect((await request(app, path, "PATCH", { status: "active", hidden: false })).status).toBe(404);
      expect((await request(app, path + "/runs", "POST", {})).status).toBe(404);
      expect((await request(app, "/api/web/graph?scope=workarea&workarea=" + system.id)).status).toBe(404);
      const bootstrap = await (await request(app, "/api/web/bootstrap?assetLimit=20")).json();
      expect(bootstrap.graph.factory.nodes.map((node: { id: string }) => node.id)).toEqual([downstream.id]);
      expect(bootstrap.hidden_workareas).toEqual([]);
      expect(bootstrap.assets.some((item: { id: string }) => item.id === asset.id)).toBe(scope === "unit_only");
      for (const project of [first, other]) {
        expect((await request(app, projectPath(project.id))).status).toBe(scope === "unit_only" ? 200 : 404);
        if (scope === "unit_only") expect(store.getProject(project.id)?.businessSystemId).toBeUndefined();
      }
      options.clock.advance(86_399.999);
      const items = (await (await request(app, bin)).json()).items;
      expect(items).toEqual([{ id: system.id, name: system.name, scope, projectCount: 2,
        deletedAt: "2026-01-01T00:00:00.000Z", expiresAt: "2026-01-02T00:00:00.000Z" }]);
      const restored = await Promise.all([request(app, path + "/restore", "POST"), request(app, path + "/restore", "POST")]);
      expect(restored.map(r => r.status).sort()).toEqual([200, 404]);
      expect(store.getForemanMessage(late.id)?.status).toBe("cancelled");
      expect(store.listProjects(system.id).map(p => p.id).sort()).toEqual([first.id, other.id].sort());
      expect(store.listArtifacts(first.id).map(a => a.id)).toEqual([asset.id]);
      expect(store.listFactoryLinks()).toEqual([link]);
      for (const run of [running, paused, queued]) {
        expect(store.getBusinessRun(run.id)?.status).toBe("cancelled");
        expect(store.listUnitRuns(run.id).every(row => row.status === "cancelled")).toBe(true);
      }
      expect((await (await request(app, bin)).json()).items).toEqual([]);
    } finally {
      await app.shutdown();
      rmSync(options.storageRoot, { recursive: true, force: true });
    }
  });
}

test("recycling cancels active sibling work after a different unit has failed", async () => {
  const options = fixture();
  const app = createApp(options);
  const { store } = app;
  try {
    const system = store.createBusinessSystem({ name: "Independent branches" });
    const project = store.createIntake({ name: "Branches source", business_system_id: system.id, skip_default_units: true });
    for (const id of ["denied", "sibling"]) store.createBusinessUnit({ id, businessSystemId: system.id, projectId: project.id,
      kind: "operator", name: id, status: "ready", metadata: {} });
    const run = store.createBusinessRun(system.id)!;
    const sibling = store.claimUnitRun(run.id, "sibling", "running-sibling");
    expect(sibling?.status).toBe("running");
    const denied = store.listUnitRuns(run.id).find(item => item.unitId === "denied")!;
    expect(store.completeUnitRun(denied.id, "waiting_resources", [], "SANDBOX_GRANT_UNSUPPORTED")?.status).toBe("waiting_resources");
    store.resolveCapabilityRun(denied.id, "deny_and_adapt_operator");
    expect(store.getBusinessRun(run.id)?.status).toBe("failed");
    expect(store.getUnitRun(run.id, sibling!.id)?.status).toBe("running");

    const path = systemPath(system.id);
    const removed = await request(app, path, "DELETE", { confirmation: "Confirm delete Independent branches", scope: "unit_only" });
    expect(removed.status).toBe(200);
    expect(await removed.json()).toMatchObject({ stoppedRuns: 1 });
    expect((await request(app, path + "/restore", "POST")).status).toBe(200);
    expect(store.getBusinessRun(run.id)?.status).toBe("cancelled");
    expect(store.getUnitRun(run.id, denied.id)?.status).toBe("blocked");
    expect(store.getUnitRun(run.id, sibling!.id)).toMatchObject({ status: "cancelled", error: "run-cancelled" });
  } finally {
    await app.shutdown();
    rmSync(options.storageRoot, { recursive: true, force: true });
  }
});

test("recycling cancels a recoverable failure before a fault is recorded", async () => {
  const options = fixture();
  const app = createApp(options);
  const { store } = app;
  try {
    const system = store.createBusinessSystem({ name: "Incomplete recovery" });
    const project = store.createIntake({ name: "Source", business_system_id: system.id, skip_default_units: true });
    store.createBusinessUnit({ id: "operator", businessSystemId: system.id, projectId: project.id,
      kind: "operator", name: "Operator", status: "ready", metadata: {} });
    const failedRun = (error: string) => {
      const run = store.createBusinessRun(system.id)!;
      const [unit] = store.listUnitRuns(run.id);
      store.db.query("UPDATE unit_runs SET status='failed',error=? WHERE id=?").run(error, unit!.id);
      store.db.query("UPDATE business_runs SET status='failed' WHERE id=?").run(run.id);
      return run.id;
    };
    const recoverable = failedRun("operator-runtime-unavailable");
    const terminal = failedRun("predecessor-failed");
    const faults = store.db.query("SELECT unit_run_id FROM operator_faults");
    expect(faults.all()).toEqual([]);

    const path = systemPath(system.id);
    const removed = await request(app, path, "DELETE", { confirmation: "Confirm delete Incomplete recovery", scope: "unit_only" });
    expect(removed.status).toBe(200);
    expect(await removed.json()).toMatchObject({ stoppedRuns: 1 });
    expect((await request(app, path + "/restore", "POST")).status).toBe(200);
    store.recoverOperatorFaults();
    expect(store.getBusinessRun(recoverable)?.status).toBe("cancelled");
    expect(store.getBusinessRun(terminal)?.status).toBe("failed");
    expect(faults.all()).toEqual([]);
  } finally {
    await app.shutdown();
    rmSync(options.storageRoot, { recursive: true, force: true });
  }
});

test("24 hours is exclusive and server startup permanently removes only the chosen records", async () => {
  const options = fixture();
  const app = createApp(options);
  const { store } = app;
  let reopened: ReturnType<typeof startServer> | undefined;
  try {
    const source = join(options.storageRoot, "external-source.txt");
    writeFileSync(source, "untouched");
    const create = async (name: string, scope: string) => {
      const system = store.createBusinessSystem({ name, status: "disabled" });
      const project = store.createIntake({ name: name + " project", business_system_id: system.id, local_folder: options.storageRoot });
      const result = await request(app, systemPath(system.id), "DELETE", { scope, confirmation: "确认删除 " + name });
      expect(result.status).toBe(200);
      return { id: system.id, project: project.id };
    };
    const keep = await create("保留项目", "unit_only");
    const purge = await create("删除项目", "unit_and_projects");
    options.clock.advance(1);
    const live = await create("可恢复", "unit_and_projects");
    options.clock.advance(86_399);
    expect((await request(app, systemPath(purge.id) + "/restore", "POST")).status).toBe(410);
    expect((await (await request(app, bin)).json()).items.map((item: { id: string }) => item.id)).toEqual([live.id]);
    await app.shutdown();
    reopened = startServer({ ...options, port: 0, hostname: "127.0.0.1" });
    const db = reopened.store.db;
    for (const { id } of [keep, purge]) {
      expect(db.query("SELECT id FROM business_systems WHERE id=?").get(id)).toBeNull();
      expect(db.query("SELECT * FROM business_recycle_projects WHERE business_system_id=?").get(id)).toBeNull();
      expect(db.query("SELECT * FROM business_recycle_bin WHERE business_system_id=?").get(id)).toBeNull();
    }
    expect(reopened.store.getProject(keep.project)?.sources[0]?.localFolder).toBe(options.storageRoot);
    expect(db.query("SELECT * FROM projects WHERE id=?").get(purge.project)).toBeNull();
    expect(db.query("SELECT * FROM project_sources WHERE project_id=?").get(purge.project)).toBeNull();
    expect(existsSync(source)).toBe(true);
    expect((await request(reopened, systemPath(live.id) + "/restore", "POST")).status).toBe(200);
    expect(reopened.store.getBusinessSystem(live.id)?.status).toBe("disabled");
  } finally {
    await reopened?.shutdown();
    await app.shutdown();
    rmSync(options.storageRoot, { recursive: true, force: true });
  }
});

test("project grants and read-only roles do not authorize deletion or restoration", async () => {
  const options = fixture();
  const app = createApp(options);
  const priorScopes = process.env.MAO_AUTH_SCOPES_JSON;
  const priorCsrf = process.env.MAO_CSRF_TOKEN;
  try {
    const { id } = app.store.createBusinessSystem({ name: "Restricted" });
    const project = app.store.createIntake({ name: "one", business_system_id: id });
    process.env.MAO_AUTH_SCOPES_JSON = JSON.stringify({
      viewer: { role: "viewer", business_systems: [id] }, owner: { role: "foreman", business_systems: [id] },
      project: { role: "foreman", projects: [project.id] },
    });
    process.env.MAO_CSRF_TOKEN = "test";
    const body = { confirmation: "Confirm delete Restricted", scope: "unit_and_projects" };
    for (const token of ["viewer", "project", "owner"]) {
      const graph = await (await request(app, "/api/web/graph?scope=factory", "GET", undefined, token)).json();
      expect(graph.nodes[0].metadata.can_delete).toBe(token === "owner");
      expect((await request(app, systemPath(id), "DELETE", body, token)).status).toBe(token === "owner" ? 200 : 403);
    }
    expect((await (await request(app, bin, "GET", undefined, "project")).json()).items).toEqual([]);
    expect((await request(app, systemPath(id) + "/restore", "POST", undefined, "viewer")).status).toBe(403);
    expect((await request(app, systemPath(id) + "/restore", "POST", undefined, "owner")).status).toBe(200);
  } finally {
    if (priorScopes === undefined) delete process.env.MAO_AUTH_SCOPES_JSON;
    else process.env.MAO_AUTH_SCOPES_JSON = priorScopes;
    if (priorCsrf === undefined) delete process.env.MAO_CSRF_TOKEN;
    else process.env.MAO_CSRF_TOKEN = priorCsrf;
    await app.shutdown();
    rmSync(options.storageRoot, { recursive: true, force: true });
  }
});
