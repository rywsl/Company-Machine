import { expect, test } from "bun:test";
import { cpSync, existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { createHmac } from "node:crypto";
import { createAsyncApp, startAsyncServer } from "../src/async-server";
import { controlPlaneMode } from "../src/index";
import { PodmanProvider } from "../runtime/podman";
import { RunPlan } from "../src/legacy/runplan";
import { importAsyncBusinessSystem } from "../src/async-portability";

test("production defaults to the complete control loop and opts into async workers explicitly", () => {
  expect(() => controlPlaneMode({ MAO_STORAGE_MODE: "production" })).toThrow(/MAO_ASYNC_SQL=1/);
  expect(controlPlaneMode({ MAO_STORAGE_MODE: "production", MAO_STATE_PROVIDER: "sqlite" })).toBe("full");
  expect(controlPlaneMode({ MAO_STORAGE_MODE: "production", MAO_ASYNC_SQL: "1" })).toBe("async");
});

test("async asset type filters recognize both metadata formats before pagination", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-async-asset-filter-"));
  const app = createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", FACTORY_ROOT: root, MAO_SQLITE_DSN: "sqlite://:memory:" } });
  try {
    const store = await app.store;
    const system = await store.createBusinessSystem({ name: "Assets" });
    const one = await store.createProject({ name: "A", businessSystemId: system.id });
    const two = await store.createProject({ name: "B", businessSystemId: system.id });
    const insert = store.db.query("INSERT INTO artifacts(id,project_id,kind,ref,metadata,created_at) VALUES(?,?,'report',?,?,'t')");
    await insert.run("a", one.id, "mao://a", JSON.stringify({ record_type: "material" }));
    await insert.run("b", one.id, "mao://b", JSON.stringify({ recordType: "material", metadata: {} }));
    await insert.run("c", one.id, "mao://c", JSON.stringify({ metadata: {} }));
    await insert.run("d", two.id, "mao://d", JSON.stringify({ recordType: "material", metadata: {} }));
    const read = (query: string) => app.fetch(new Request("http://localhost/api/web/assets/page?project_id=" + one.id + "&record_type=" + query));
    const get = async (query: string) => (await read(query)).json() as Promise<any>;
    const first = await get("material&limit=1");
    expect(first).toMatchObject({ items: [{ id: "b", record_type: "material" }], total: 2 });
    expect(typeof first.olderCursor).toBe("string");
    expect(await get("material&limit=1&cursor=" + first.olderCursor))
      .toMatchObject({ items: [{ id: "a", record_type: "material" }], total: 2, olderCursor: null });
    expect(await get("artifact")).toMatchObject({ items: [{ id: "c", record_type: "artifact" }], total: 1, olderCursor: null });
    expect(await get("all")).toMatchObject({ total: 3 });
    expect((await read("unknown")).status).toBe(400);
  } finally { await app.shutdown(); rmSync(root, { recursive: true, force: true }); }
});

test("async web windows apply project visibility before counts and cursors", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-async-windows-"));
  const app = createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", FACTORY_ROOT: root, MAO_SQLITE_DSN: "sqlite://:memory:" } });
  try {
    const store = await app.store;
    const system = await store.createBusinessSystem({ name: "Windows" });
    const one = await store.createProject({ name: "A", businessSystemId: system.id });
    const two = await store.createProject({ name: "B", businessSystemId: system.id });
    const get = async (path: string) => {
      const response = await app.fetch(new Request("http://localhost" + path));
      expect(response.status).toBe(200);
      return await response.json() as any;
    };
    for (const [id, projectId] of [["a", one.id], ["b", two.id], ["c", one.id], ["d", two.id]]) {
      await store.createBusinessUnit({ id: "u-" + id, businessSystemId: system.id, projectId, kind: "operator", name: id, status: "ready", metadata: {} });
      await store.db.query("INSERT INTO artifacts(id,project_id,kind,ref,metadata,created_at) VALUES(?,?,'report',?,?,'t')")
        .run(id, projectId, "mao://" + id, JSON.stringify({ metadata: {} }));
      await store.db.query("INSERT INTO business_runs(id,business_system_id,status,trigger,created_at,updated_at) VALUES(?,?,?,'manual','t','t')")
        .run(id, system.id, projectId === one.id ? "completed" : "failed");
      await store.db.query("INSERT INTO unit_runs(id,run_id,unit_id,status,created_at,updated_at) VALUES(?,?,?,'completed','t','t')")
        .run("ur-" + id, id, "u-" + id);
    }
    const filter = "&project_id=" + one.id;
    const path = "/api/v1/business-systems/" + system.id + "/runs";
    const legacy = await get(path);
    expect(legacy.items.map((item: any) => item.id)).toEqual(["a", "b", "c", "d"]);
    expect(legacy.items[0].units).toBeUndefined();
    store.listUnitRuns = async () => { throw new Error("unexpected per-run query"); };
    const prior = process.env.MAO_AUTH_SCOPES_JSON;
    try {
      process.env.MAO_AUTH_SCOPES_JSON = JSON.stringify({ viewer: { role: "viewer", projects: [one.id] } });
      const response = await app.fetch(new Request("http://remote.example/api/v1/business-systems/" + system.id,
        { headers: { authorization: "Bearer viewer" } }));
      expect(response.status).toBe(200);
      const detail = await response.json() as { runs: unknown[]; projects: { id: string }[] };
      expect(detail.projects.map(project => project.id)).toEqual([one.id]);
      expect(detail.runs).toEqual([legacy.items[0], legacy.items[2]]);
    } finally {
      if (prior === undefined) delete process.env.MAO_AUTH_SCOPES_JSON;
      else process.env.MAO_AUTH_SCOPES_JSON = prior;
    }
    store.listBusinessSystemArtifacts = async () => { throw new Error("unexpected full asset history"); };
    store.listBusinessRuns = async () => { throw new Error("unexpected full run history"); };
    const first = await get("/api/web/bootstrap?assetLimit=1" + filter);
    expect(first.status.runs).toEqual({ completed: 2 });
    expect(first.assetTotal).toBe(2);
    expect(first.assets.map((item: any) => item.id)).toEqual(["c"]);
    const older = await get("/api/web/assets/page?limit=1&cursor=" + first.assetOlderCursor + filter);
    expect(older).toMatchObject({ items: [{ id: "a" }], total: 2, olderCursor: null });
    expect(await get(path + "?limit=1&pinned=a" + filter)).toMatchObject({
      items: [{ id: "c", units: [{ id: "ur-c" }] }], total: 2, pinned: { id: "a", units: [{ id: "ur-a" }] },
    });
    expect((await get(path + "?limit=1&pinned=d" + filter)).pinned).toBeUndefined();
    expect(await get(path + "?limit=2&pinned=a")).toMatchObject({ total: 4, items: [{ id: "c" }, { id: "d" }], pinned: { id: "a" } });
  } finally { await app.shutdown(); rmSync(root, { recursive: true, force: true }); }
});

test("async readiness probes SQL every time and refreshes runtime health after five seconds", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-async-ready-"));
  const runtime = new PodmanProvider();
  let probes = 0;
  runtime.health = async () => ({
    available: ++probes === 1, platform: "linux", executable: "podman", machine: null, rootless: true,
  });
  const app = createAsyncApp({ root, runtime,
    env: { MAO_STORAGE_MODE: "local", FACTORY_ROOT: root, MAO_SQLITE_DSN: "sqlite://:memory:" } });
  try {
    const store = await app.store;
    let seconds = 1;
    store.clock.monotonic = () => seconds;
    const request = async (ready: boolean) => {
      const result = await app.fetch(new Request("http://localhost/readyz"));
      expect(result.status).toBe(ready ? 200 : 503);
      expect(await result.json()).toEqual({ ready, runtime: "podman" });
    };
    await request(true);
    const query = store.db.query.bind(store.db);
    store.db.query = (sql: string) => {
      if (sql === "SELECT 1") throw new Error("private database error");
      return query(sql);
    };
    await request(false);
    store.db.query = query;
    seconds += 4;
    await request(true);
    expect(probes).toBe(1);
    seconds += 1;
    await request(false);
    expect(probes).toBe(2);
  } finally { await app.shutdown(); rmSync(root, { recursive: true, force: true }); }
});

test("async HTTP serves the configured Web build and preserves API routing", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-async-web-"));
  const document = "<!doctype html><main>MAO</main>";
  writeFileSync(join(root, "index.html"), document);
  writeFileSync(join(root, "fixture.js"), "export const ready = true;");
  const app = await startAsyncServer({
    root,
    port: 0,
    env: { MAO_STORAGE_MODE: "local", FACTORY_ROOT: root, MAO_SQLITE_DSN: "sqlite://:memory:", MAO_WEB_DIST: root },
  });
  try {
    const index = await fetch(new URL("/", app.server.url));
    expect(index.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(await index.text()).toBe(document);
    const asset = await fetch(new URL("/fixture.js", app.server.url));
    expect(asset.status).toBe(200);
    expect(await asset.text()).toBe("export const ready = true;");
    expect(await fetch(new URL("/api/v1/missing", app.server.url)).then((response) => response.status)).toBe(404);
    expect(await fetch(new URL("/missing.js", app.server.url)).then((response) => response.status)).toBe(404);
  } finally {
    await app.shutdown();
    rmSync(root, { recursive: true, force: true });
  }
});

test("project intake commits a runnable workarea and its Foreman turn", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-async-intake-"));
  const app = createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", FACTORY_ROOT: root, MAO_SQLITE_DSN: "sqlite://:memory:" } });
  const post = (path: string, body: unknown) => app.fetch(new Request("http://localhost" + path, { method: "POST", body: JSON.stringify(body) }));
  try {
    const result = await post("/api/v1/projects/intake", { repo_url: "https://example.test/example.git" });
    expect(result.status).toBe(201);
    const intake = await result.json() as { id: string; name: string; businessSystemId: string; project_id: string; state: string; foreman_inbox_id: string };
    expect(intake).toMatchObject({ name: "example", project_id: intake.id, state: "waiting_foreman" });
    const store = await app.store;
    expect((await store.getForemanMessage(intake.foreman_inbox_id))?.status).toBe("queued");
    const run = await post("/api/v1/business-systems/" + intake.businessSystemId + "/runs", { dispatch: false });
    expect(run.status).toBe(202);
    const runBody = await run.json() as { id: string; status: string };
    expect(runBody.status).toBe("queued");
    expect((await store.listUnitRuns(runBody.id)).map(({ unitId }) => unitId).sort()).toEqual([intake.id + ":machine", intake.id + ":operator"]);
    expect((await store.getBusinessSystem(intake.businessSystemId))?.metadata.graph).toMatchObject({
      edges: [{ source: intake.id + ":machine", target: intake.id + ":operator" }],
    });
    const bootstrap = async () => {
      const response = await app.fetch(new Request("http://localhost/api/web/bootstrap"));
      expect(response.status).toBe(200);
      return response.json();
    };
    expect(await bootstrap()).toMatchObject({
      dashboard: { running: 0, routes: { running: { page: "compose", filter: "running" } } },
      graph: { factory: { nodes: [{ id: intake.businessSystemId, metadata: { active: 0 } }] } },
    });
    const workingRun = await store.createBusinessRun({ businessSystemId: intake.businessSystemId });
    expect(await store.claimUnitRun(workingRun.id, intake.id + ":machine", "test-machine")).toBeDefined();
    expect(await bootstrap()).toMatchObject({
      dashboard: { running: 1 },
      graph: { factory: { nodes: [{ id: intake.businessSystemId, metadata: { active: 1 } }] } },
    });
  } finally {
    await app.shutdown();
    rmSync(root, { recursive: true, force: true });
  }
});

test("createAsyncApp exposes Promise-only business and Foreman routes", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-async-route-"));
  const app = createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", FACTORY_ROOT: root, MAO_SQLITE_DSN: "sqlite://:memory:" } });
  try {
    const created = await app.fetch(new Request("http://localhost/api/async/business-systems", { method: "POST", body: JSON.stringify({ name: "Route factory" }) }));
    expect(created.status).toBe(201);
    const system = await created.json() as { id: string };
    const project = await app.fetch(new Request("http://localhost/api/async/projects", { method: "POST", body: JSON.stringify({ businessSystemId: system.id, name: "Route project" }) }));
    expect(project.status).toBe(201);
    const talk = await app.fetch(new Request("http://localhost/api/async/talk", { method: "POST", body: JSON.stringify({ body: "hello" }) }));
    expect(talk.status).toBe(202);
    const inbox = await app.fetch(new Request("http://localhost/api/async/foreman/inbox"));
    expect((await inbox.json() as { items: unknown[] }).items).toHaveLength(1);
  } finally { await app.shutdown(); rmSync(root, { recursive: true, force: true }); }
});

test("async Foreman pause responds before external session cancellation drains", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-async-foreman-pause-"));
  const app = createAsyncApp({
    root,
    env: { MAO_STORAGE_MODE: "local", FACTORY_ROOT: root, MAO_SQLITE_DSN: "sqlite://:memory:" },
    dispatchers: { cancelForeman: async () => await new Promise<void>(() => {}) },
  });
  try {
    const store = await app.store;
    const queued = await store.enqueueForemanTalk({ body: "pause without waiting", metadata: {} });
    await store.claimForemanMessage(queued.envelope.id, "pause-claim");
    const response = await Promise.race([
      app.fetch(new Request(`http://localhost/api/async/foreman/inbox/${queued.envelope.id}/pause`, { method: "POST" })),
      new Promise<Response>((_, reject) => setTimeout(() => reject(new Error("pause response timed out")), 250)),
    ]);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ foremanTurn: { id: queued.envelope.id, status: "paused" } });
    expect((await store.getForemanMessage(queued.envelope.id))?.status).toBe("paused");
  } finally { await app.shutdown(); rmSync(root, { recursive: true, force: true }); }
});

test("human Foreman retry requeues the failed turn and dispatches it again", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-async-foreman-retry-"));
  let dispatches = 0;
  const app = createAsyncApp({
    root,
    env: { MAO_STORAGE_MODE: "local", FACTORY_ROOT: root, MAO_SQLITE_DSN: "sqlite://:memory:" },
    dispatchers: { foreman: async () => { dispatches += 1; } },
  });
  try {
    const store = await app.store;
    const queued = await store.enqueueForemanTalk({ body: "会失败的 Foreman 轮次", metadata: {} });
    await store.claimForemanMessage(queued.envelope.id, "failed-claim");
    await store.failForemanMessage(queued.envelope.id, "official-harness-failed", "failed-claim");
    const card = (await store.listHumanActionCards()).find(({ sourceRef }) => sourceRef === queued.envelope.id)!;
    const claimed = await app.fetch(new Request(`http://localhost/api/async/human-actions/${card.id}/claim`, { method: "POST", body: JSON.stringify({ by: "tester" }) }));
    const claim = await claimed.json() as { claimToken: string };
    const answered = await app.fetch(new Request(`http://localhost/api/async/human-actions/${card.id}/answer`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ claim_token: claim.claimToken, answer: { action: "retry" }, by: "tester" }),
    }));
    expect(answered.status).toBe(200);
    expect(await answered.json()).toMatchObject({ status: "answered", answer: { action: "retry" }, answeredBy: "tester" });
    expect((await store.getForemanMessage(queued.envelope.id))?.status).toBe("queued");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(dispatches).toBe(1);
  } finally { await app.shutdown(); rmSync(root, { recursive: true, force: true }); }
});

test("createAsyncApp dispatches a legacy Run through the Promise-only facade", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-async-legacy-route-"));
  const app = createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", FACTORY_ROOT: root, MAO_SQLITE_DSN: "sqlite://:memory:" } });
  try {
    const runtime = await app.legacy;
    const plan = new RunPlan({
      line: "Line:async-route@1.0", epoch: "epoch-async-route", inputs: { source: "text@1.0" }, inputRequires: {},
      budgetCapUsd: 1, budgetItems: [["node", 1]], outputs: {}, keep: [],
      nodes: [{ id: "node", kind: "station", step: "node", station: "Station:async-route@1.0", role: "worker", params: {}, templated: [], inputs: [], deps: [], budgetUsd: 1, implicit: false, resolution: null }],
    });
    const run = await runtime.lineRunner.start(plan, { inputs: { source: "material://route" }, budgetCapUsd: 1 });
    const dispatched = await app.fetch(new Request(`http://localhost/api/async/legacy/runs/${run.id}/dispatch`, { method: "POST" }));
    expect(dispatched.status).toBe(200);
    expect((await dispatched.json() as { run_id: string; submitted_job_ids: string[] }).submitted_job_ids).toHaveLength(1);
  } finally { await app.shutdown(); rmSync(root, { recursive: true, force: true }); }
});

test("async Registry approval accepts distinct Runtime votes through the HTTP route", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-async-review-"));
  const app = createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", FACTORY_ROOT: root, MAO_SQLITE_DSN: "sqlite://:memory:" } });
  try {
    const registry = join(root, "registry");
    cpSync(resolve("tests/fixtures/registry-m2"), registry, { recursive: true });
    const constitution = join(registry, "constitution", "invariants.mrl");
    await Bun.write(constitution, (await Bun.file(constitution).text()) + '\nlimit("approval_review_quorum", 2.0).\n');
    const store = await app.store;
    const system = await store.createBusinessSystem({ name: "Review fixture", metadata: { kernel: { registry_root: registry, line: "note-trigger@1" } } });
    const created = await app.fetch(new Request(`http://localhost/api/async/business-systems/${system.id}/runs`, {
      method: "POST", body: JSON.stringify({ dispatch: false }),
    }));
    expect(created.status).toBe(202);
    const { metadata } = await created.json() as { metadata: { kernel: { epoch: string } } };
    const { jobs, approvals } = await app.legacy;
    const job = await jobs.create({ station: "Station:upper@1", epoch: metadata.kernel.epoch, inputs: {}, params: {} });
    const request = { jobId: job.id, attempt: 1, phase: "propose" as const, kind: "proposal", summary: "Proposal", costUsd: 0, payload: {} };
    const review = await approvals.open({ ...request, route: "review" });
    const approve = (id: string, by?: string) => app.fetch(new Request(`http://localhost/api/async/legacy/approvals/${id}/approve`, {
      method: "POST", body: JSON.stringify({ by }),
    }));

    const missing = await approve(review.id);
    expect(missing.status).toBe(409);
    expect(await missing.json()).toMatchObject({ code: "APPROVAL_BY_INVALID" });
    const first = await approve(review.id, "runtime:codex@1");
    expect(first.status).toBe(200);
    expect(await first.json()).toMatchObject({ status: "pending" });
    const duplicate = await approve(review.id, "runtime:codex@2");
    expect(duplicate.status).toBe(409);
    expect(await duplicate.json()).toMatchObject({ code: "APPROVAL_STATE_INVALID" });
    const second = await approve(review.id, "runtime:claude-code@1");
    expect(second.status).toBe(200);
    const approved = await second.json() as { status: string; decidedBy: string };
    expect(approved.status).toBe("approved");
    expect(approved.decidedBy.split(",").sort()).toEqual(["runtime:claude-code@1", "runtime:codex@1"]);

    const ordinary = await approvals.open({ ...request, route: "foreman" });
    const decided = await approve(ordinary.id, "runtime:codex@1");
    expect(decided.status).toBe(200);
    expect(await decided.json()).toMatchObject({ status: "approved", decidedBy: "human:control-plane" });
  } finally { await app.shutdown(); rmSync(root, { recursive: true, force: true }); }
});

test("async dispatch rejects a failed run instead of reporting a no-op success", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-async-dispatch-state-"));
  let dispatches = 0;
  const app = createAsyncApp({
    root,
    env: { MAO_STORAGE_MODE: "local", FACTORY_ROOT: root, MAO_SQLITE_DSN: "sqlite://:memory:" },
    dispatchers: { operator: async () => { dispatches += 1; } },
  });
  try {
    const created = await app.fetch(new Request("http://localhost/api/async/business-systems", { method: "POST", body: JSON.stringify({ name: "Failed dispatch" }) }));
    const system = await created.json() as { id: string };
    const runResponse = await app.fetch(new Request(`http://localhost/api/async/business-systems/${system.id}/runs`, { method: "POST", body: JSON.stringify({}) }));
    expect(runResponse.status).toBe(202);
    const run = await runResponse.json() as { id: string; status: string };
    expect(run.status).toBe("failed");

    const dispatch = await app.fetch(new Request(`http://localhost/api/async/runs/${run.id}/dispatch`, { method: "POST" }));
    expect(dispatch.status).toBe(409);
    expect(await dispatch.json()).toMatchObject({ code: "RUN_NOT_DISPATCHABLE" });
    expect(dispatches).toBe(0);
    const current = await app.fetch(new Request(`http://localhost/api/async/runs/${run.id}`));
    expect((await current.json() as { status: string }).status).toBe("failed");
  } finally { await app.shutdown(); rmSync(root, { recursive: true, force: true }); }
});

test("createAsyncApp exposes scoped platform backup create, verify and restore routes", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-async-platform-backup-"));
  const app = createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", FACTORY_ROOT: root, MAO_SQLITE_DSN: "sqlite://:memory:", MAO_PLATFORM_BACKUP_ROOT: join(root, "backups") } });
  try {
    const created = await app.fetch(new Request("http://localhost/api/async/business-systems", { method: "POST", body: JSON.stringify({ name: "API backup" }) }));
    const system = await created.json() as { id: string };
    const backup = await app.fetch(new Request("http://localhost/api/async/platform-backups", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "api-package" }) }));
    expect(backup.status).toBe(201);
    const verified = await app.fetch(new Request("http://localhost/api/async/platform-backups/api-package"));
    expect(verified.status).toBe(200);
    expect((await verified.json() as { ok: boolean }).ok).toBe(true);
    const restored = await app.fetch(new Request("http://localhost/api/async/platform-backups/api-package/restore", { method: "POST" }));
    expect(restored.status).toBe(200);
    expect((await restored.json() as { imported: Array<{ name: string }> }).imported).toHaveLength(1);
    expect(system.id).toBeString();
  } finally { await app.shutdown(); rmSync(root, { recursive: true, force: true }); }
});

test("async workareas validate declared typed run parameters and use the existing worker inputs", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-async-run-parameters-"));
  const app = createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", FACTORY_ROOT: root, MAO_SQLITE_DSN: "sqlite://:memory:" } });
  try {
    const store = await app.store;
    const system = await store.createBusinessSystem({ name: "Parameterized queue", metadata: { graph: {
      nodes: [{ id: "formatter" }], edges: [],
      inputSchema: { type: "object", required: ["count"], properties: {
        count: { type: "integer", minimum: 1 }, format: { type: "string", enum: ["PDF", "PNG"] },
      } },
    } } });
    const project = await store.createProject({ businessSystemId: system.id, name: "Measurement data" });
    await store.createArtifact({
      projectId: project.id, kind: "measurement", recordType: "material", ref: "material://registered",
      summary: "Registered measurement", status: "produced", metadata: {},
    });
    await store.createArtifact({
      projectId: project.id, kind: "report", recordType: "material", ref: "material://generated",
      summary: "Generated report", status: "produced", producer: { machine: "report-machine" }, metadata: { run_id: "report-run" },
    });
    const { items: assets } = await (await app.fetch(new Request("http://localhost/api/web/assets/page"))).json() as { items: Array<{ ref: string }> };
    expect(assets.find(({ ref }) => ref === "material://registered")).toMatchObject({ status: "produced", source: null });
    expect(assets.find(({ ref }) => ref === "material://generated")).toMatchObject({ source: { node: "report-machine", run: "report-run" } });
    const latest = await (await app.fetch(new Request("http://localhost/api/web/bootstrap?assetLimit=1"))).json() as {
      assets: Array<{ id: string }>;
      assetOlderCursor: string;
    };
    expect(latest.assets).toEqual(assets.slice(0, 1));
    const older = await (await app.fetch(new Request("http://localhost/api/web/assets/page?limit=1&cursor=" + latest.assetOlderCursor))).json() as { items: Array<{ id: string }> };
    expect(older.items).toEqual(assets.slice(1));
    await store.createBusinessUnit({ id: "formatter", businessSystemId: system.id, kind: "operator", name: "Formatter", status: "ready", metadata: {} });
    const appUrl = "http://localhost";
    const graph = await app.fetch(new Request(`${appUrl}/api/web/graph?scope=workarea&workarea=${system.id}`));
    expect(await graph.json()).toMatchObject({ metadata: { inputParameters: [
      { key: "count", label: "count", type: "integer", required: true, minimum: 1 },
      { key: "format", label: "format", type: "string", required: false, choices: ["PDF", "PNG"] },
    ] } });
    const draft = await store.changeGraphRelease(system.id, { kind: "draft", graph: { nodes: [{ id: "formatter" }], edges: [] } });
    expect(draft.release?.graph).toMatchObject({ inputSchema: { required: ["count"] } });
    expect((await store.changeGraphRelease(system.id, { kind: "publish", id: draft.release!.id })).release?.status).toBe("published");
    const post = (parameters: object) => app.fetch(new Request(`${appUrl}/api/v1/business-systems/${system.id}/runs`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ mode: "start", dispatch: false, inputs: ["existing-input"], parameters }),
    }));
    expect((await post({ count: "2" })).status).toBe(400);
    expect((await post({ count: 2, format: "unknown" })).status).toBe(400);
    expect(await store.listBusinessRuns(system.id)).toEqual([]);
    const accepted = await post({ count: 2, format: "PDF" });
    expect(accepted.status).toBe(202);
    const run = await accepted.json() as { id: string; metadata: Record<string, unknown> };
    expect(run.metadata.factoryMode).toBe("start");
    expect(await store.listUnitRuns(run.id)).toMatchObject([{ inputs: ["existing-input", "count=2", "format=PDF"] }]);
  } finally { await app.shutdown(); rmSync(root, { recursive: true, force: true }); }
});

test("createAsyncApp accepts an authenticated ingress and exposes delivery controls", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-async-ingress-"));
  const app = createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", FACTORY_ROOT: root, MAO_SQLITE_DSN: "sqlite://:memory:" } });
  try {
    const system = await (await app.fetch(new Request("http://localhost/api/async/business-systems", { method: "POST", body: JSON.stringify({ name: "Async ingress" }) }))).json() as { id: string };
    const project = await (await app.fetch(new Request("http://localhost/api/async/projects", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ business_system_id: system.id, name: "Ingress project" }) }))).json() as { id: string };
    await app.fetch(new Request(`http://localhost/api/async/business-systems/${system.id}/units`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: "ingress-operator", kind: "operator", name: "Ingress operator", project_id: project.id, status: "ready" }) }));
    await app.storage.secret.put("vault://async-ingress", "async-secret");
    const route = await (await app.fetch(new Request(`http://localhost/api/async/business-systems/${system.id}/ingress`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ project_id: project.id, route: "async-events", auth_kind: "hmac-sha256", secret_ref: "vault://async-ingress" }) }))).json() as { route: string };
    const body = JSON.stringify({ hello: "async" });
    const signature = createHmac("sha256", "async-secret").update(body).digest("hex");
    const accepted = await app.fetch(new Request(`http://localhost/api/async/in/${route.route}`, { method: "POST", headers: { "content-type": "application/json", "content-length": String(body.length), "x-mao-signature": signature, "idempotency-key": "async-1" }, body }));
    expect(accepted.status).toBe(202);
    const result = await accepted.json() as { request_id: string; material_ref: string; run_id: string };
    expect(result.material_ref).toStartWith("material://ingress/");
    expect(result.run_id).toBeString();
    const status = await app.fetch(new Request(`http://localhost/api/async/ingress/${result.request_id}`));
    expect(status.status).toBe(200);
    expect((await status.json() as { status: string }).status).toBe("queued");
  } finally { await app.shutdown(); rmSync(root, { recursive: true, force: true }); }
});

test("pending business acceptance blocks connector creation and delivery activation", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-async-connector-acceptance-"));
  const app = createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", FACTORY_ROOT: root, MAO_SQLITE_DSN: "sqlite://:memory:" } });
  const send = (path: string, method: string, input: Record<string, unknown>) =>
    app.fetch(new Request("http://localhost" + path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(input) }));
  try {
    const store = await app.store;
    const sellerProjectId = "seller-project";
    const system = await importAsyncBusinessSystem(store, {
      schema: "mao.business-system/1", system: { name: "Pending connectors" },
      projects: [{ id: sellerProjectId, name: "Project" }],
      units: [{ id: "seller-unit", name: "Machine", kind: "machine", projectId: sellerProjectId, status: "ready" }],
      deliveryWebhooks: [{
        targetUrl: "https://example.com/imported", eventTypes: ["run.completed"], projectId: sellerProjectId, authKind: "bearer",
        enabled: true, maxAttempts: 3, backoffSeconds: 2, timeoutSeconds: 10,
      }],
    }, { requireAcceptance: true });
    const [project] = await store.listProjects(system.id);
    const [subscription] = await store.listDeliveryWebhooks(system.id);
    const base = "/api/async/business-systems/" + system.id;
    const deliveryPath = "/api/async/delivery-webhooks/" + subscription.id;
    const route = { route: "new-ingress", project_id: project.id, secret_ref: "vault://new-ingress" };
    const delivery = { target_url: "https://example.com/new", event_types: ["run.completed"], secret_ref: "vault://new-delivery" };
    for (const [path, method, payload] of [[base + "/ingress", "POST", route], [base + "/delivery-webhooks", "POST", delivery], [deliveryPath, "PATCH", { enabled: true }]] as const) {
      const rejected = await send(path, method, payload);
      expect(rejected.status).toBe(409);
      expect(await rejected.json()).toMatchObject({ code: "BUSINESS_ACCEPTANCE_REQUIRED" });
    }
    expect((await send(deliveryPath, "PATCH", { enabled: false, max_attempts: 5 })).status).toBe(200);
    expect((await store.getDeliveryWebhook(String(subscription.id)))?.enabled).toBe(0);
    expect(await store.listIngressRoutes(system.id)).toHaveLength(0);
    expect(await store.listDeliveryWebhooks(system.id)).toHaveLength(1);

    const [request] = await store.listSecretRequests(project.id);
    await app.storage.secret.put(request.vaultRef, "configured-buyer-key");
    await store.markSecretAvailable(request.id);
    const started = await send(base + "/accept", "POST", { run_key: "connectors" });
    expect(started.status).toBe(202);
    const { runId } = await started.json() as { runId: string };
    for (let tick = 0; tick < 50 && (await store.getBusinessRun(runId))?.status !== "completed"; tick++) {
      await new Promise<void>((resolve) => setTimeout(resolve, 20));
    }
    expect(await (await send(base + "/accept", "POST", {})).json()).toMatchObject({ state: "accepted", acceptanceRunId: runId });
    expect((await send(deliveryPath, "PATCH", { enabled: true })).status).toBe(200);
    expect((await send(base + "/ingress", "POST", route)).status).toBe(201);
    expect((await send(base + "/delivery-webhooks", "POST", delivery)).status).toBe(201);
  } finally {
    await app.shutdown();
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("createAsyncApp keeps production business writes on the Promise-only path", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-async-complete-"));
  const app = createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", FACTORY_ROOT: root, MAO_SQLITE_DSN: "sqlite://:memory:" } });
  const json = async (path: string, init: RequestInit = {}) => {
    const result = await app.fetch(new Request(`http://localhost${path}`, { headers: { "content-type": "application/json" }, ...init }));
    return { status: result.status, body: await result.json() as Record<string, any> };
  };
  try {
    const system = await json("/api/v1/business-systems", { method: "POST", body: JSON.stringify({ name: "Production graph" }) });
    expect(system.status).toBe(201);
    const systemId = system.body.id as string;
    const intake = await json("/api/v1/projects/intake", { method: "POST", body: JSON.stringify({ name: "Audio line", business_system_id: systemId, repo_url: "https://github.com/example/audio-line.git" }) });
    expect(intake.status).toBe(201);
    const projectId = intake.body.id as string;
    const unit = await json(`/api/v1/business-systems/${systemId}/units`, { method: "POST", body: JSON.stringify({ id: "operator-1", kind: "operator", name: "Audio Operator", project_id: projectId }) });
    expect(unit.status).toBe(201);
    const graph = await json(`/api/v1/business-systems/${systemId}/graph`, { method: "POST", body: JSON.stringify({ nodes: [{ id: "operator-1", type: "operator" }], edges: [] }) });
    expect(graph.status).toBe(200);
    const artifact = await json(`/api/v1/projects/${projectId}/artifacts`, { method: "POST", body: JSON.stringify({ kind: "audio", ref: "material://audio-1", summary: "Audio source" }) });
    expect(artifact.status).toBe(400);
    expect(artifact.body).toMatchObject({ code: "MACHINE_PRODUCER_REQUIRED" });
    const run = await json(`/api/v1/business-systems/${systemId}/runs`, { method: "POST", body: JSON.stringify({ trigger: "foreman" }) });
    expect(run.status).toBe(202);
    const secret = await json("/api/v1/secrets/requests", { method: "POST", body: JSON.stringify({ project_id: projectId, name: "AUDIO_API_KEY" }) });
    expect(secret.status).toBe(201);
    const conversions = await json(`/api/v1/business-systems/${systemId}/conversions`);
    expect(conversions.status).toBe(200);
  } finally { await app.shutdown(); rmSync(root, { recursive: true, force: true }); }
});

test("createAsyncApp exposes the web projection and external Foreman control loop", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-async-web-"));
  const app = createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", FACTORY_ROOT: root, MAO_SQLITE_DSN: "sqlite://:memory:" } });
  try {
    const send = await app.fetch(new Request("http://localhost/api/web/talk", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "开始构建" }) }));
    expect(send.status).toBe(202);
    const queued = await send.json() as { foremanTurn: { id: string } };
    const reply = await app.fetch(new Request(`http://localhost/api/async/foreman/inbox/${queued.foremanTurn.id}/reply`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ body: "已完成规划" }) }));
    expect(reply.status).toBe(200);
    const bootstrap = await app.fetch(new Request("http://localhost/api/web/bootstrap"));
    expect(bootstrap.status).toBe(200);
    const bootstrapBody = await bootstrap.json() as { talk: Array<{ body: string }>; constitution: { status: string; naturalText: string } };
    expect(bootstrapBody.talk.map(({ body }) => body)).toContain("已完成规划");
    expect(bootstrapBody.constitution).toMatchObject({ available: true, status: "active", source_kind: "builtin_reference" });
    expect(bootstrapBody.constitution.naturalText).toContain("核验每次发布的回执");
    const revision = await app.fetch(new Request("http://localhost/api/v1/business-systems/missing/runtime/revisions", { method: "GET" }));
    expect(revision.status).toBe(200);
    const events = await app.fetch(new Request("http://localhost/api/v1/events", { headers: { accept: "text/event-stream" } }));
    expect(events.headers.get("content-type")).toContain("text/event-stream");
    await events.body?.cancel();
  } finally { await app.shutdown(); rmSync(root, { recursive: true, force: true }); }
});

test("the Foreman mailbox replays a pre-upgrade Run and keeps new request identities scoped", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-async-foreman-run-replay-"));
  const legacyRequest = "r-" + "1".repeat(32);
  const newRequest = "r-" + "2".repeat(32);
  let systemId = "";
  let reply: (ids: string[]) => void;
  let commands: string[] = [];
  const app = createAsyncApp({
    root,
    env: { MAO_STORAGE_MODE: "local", FACTORY_ROOT: root, MAO_SQLITE_DSN: "sqlite://:memory:" },
    ensureRuntime: async () => {},
    spawn: async (_, options) => {
      const result: string[] = [];
      for (const id of commands) {
        const request = join(options.foremanMailbox!, "requests", id + ".json");
        const response = join(options.foremanMailbox!, "responses", id + ".json");
        writeFileSync(request + ".part", JSON.stringify({ id, op: "business.run", args: { systemId } }));
        renameSync(request + ".part", request);
        for (let wait = 0; wait < 150 && !existsSync(response); wait++) {
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        const received = JSON.parse(readFileSync(response, "utf8"));
        expect(received).toMatchObject({ id, ok: true });
        expect(typeof received.result?.id).toBe("string");
        result.push(received.result.id);
      }
      reply(result);
      return {
        stdout: new ReadableStream<Uint8Array>({ start(controller) {
          controller.enqueue(new TextEncoder().encode('{"type":"result","result":"done"}\n'));
          controller.close();
        } }),
        exited: Promise.resolve(0), kill() {},
      };
    },
  });
  try {
    const store = await app.store;
    const system = await store.createBusinessSystem({ name: "Foreman Run replay" });
    systemId = system.id;
    await store.createBusinessUnit({ id: "upgrade-unit", businessSystemId: system.id, kind: "operator", name: "Operator", status: "ready", metadata: {} });
    await store.saveHarnessProfile({ role: "foreman", runtime: "claude-code", model: "fixture", image: "local/foreman@sha256:" + "a".repeat(64) });
    const first = await store.enqueueForemanTalk({ body: "First turn" });
    const original = await store.createBusinessRun({ businessSystemId: system.id, trigger: "foreman", dispatch: false });
    const key = `foreman:${first.envelope.id}:${legacyRequest}`;
    await store.db.query("UPDATE business_runs SET idempotency_key=? WHERE id=?").run(key, original.id);
    const reserved = await app.fetch(new Request(`http://localhost/api/v1/business-systems/${system.id}/runs`, {
      method: "POST", body: JSON.stringify({ trigger: "foreman", idempotency_key: key.toUpperCase() }),
    }));
    expect(reserved.status).toBe(400);
    expect(await reserved.json()).toMatchObject({ code: "BUSINESS_IDEMPOTENCY_RESERVED" });
    const processTurn = async (ids: string[]) => {
      commands = ids;
      const complete = new Promise<string[]>((resolve) => { reply = resolve; });
      await app.recoverQueuedWork();
      return complete;
    };
    const [replayed, created] = await processTurn([legacyRequest, newRequest]);
    expect(replayed === original.id).toBe(true);
    expect(created).not.toBe(original.id);
    for (let wait = 0; wait < 150 && (await store.getForemanMessage(first.envelope.id))?.status !== "done"; wait++) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect((await store.getForemanMessage(first.envelope.id))?.status).toBe("done");
    await store.enqueueForemanTalk({ body: "Second turn" });
    const [otherTurn] = await processTurn([legacyRequest]);
    expect(new Set([replayed, created, otherTurn]).size).toBe(3);
    expect((await store.listBusinessRuns(system.id)).map(({ id }) => id).sort()).toEqual([original.id, created, otherTurn].sort());
    await store.cancelBusinessRun(original.id);
    await store.deliverForemanRunResults();
    expect((await store.listTalkMessages()).some(({ metadata }) => metadata.run_id === original.id && metadata.kind === "run_result")).toBe(false);
  } finally {
    await app.shutdown();
    rmSync(root, { recursive: true, force: true });
  }
});

test("the async Foreman mailbox rolls back a scoped business graph release", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-async-graph-release-mailbox-"));
  let systemId = "";
  let releaseId = "";
  let received: { ok: boolean; result?: Record<string, unknown>; error?: unknown } | undefined;
  const app = createAsyncApp({
    root,
    env: { MAO_STORAGE_MODE: "local", FACTORY_ROOT: root, MAO_SQLITE_DSN: "sqlite://:memory:" },
    ensureRuntime: async () => {},
    spawn: async (_, options) => {
      const id = "r-" + "a".repeat(32);
      const request = join(options.foremanMailbox!, "requests", id + ".json");
      const response = join(options.foremanMailbox!, "responses", id + ".json");
      writeFileSync(request + ".part", JSON.stringify({ id, op: "business.graph.release.rollback", args: { systemId, releaseId } }));
      renameSync(request + ".part", request);
      for (let wait = 0; wait < 150 && !existsSync(response); wait++) await new Promise((resolve) => setTimeout(resolve, 20));
      received = JSON.parse(readFileSync(response, "utf8"));
      return {
        stdout: new ReadableStream<Uint8Array>({ start(controller) {
          controller.enqueue(new TextEncoder().encode('{"type":"result","result":"rolled back"}\n'));
          controller.close();
        } }),
        exited: Promise.resolve(0), kill() {},
      };
    },
  });
  try {
    const store = await app.store;
    const system = await store.createBusinessSystem({ name: "Graph release mailbox" });
    systemId = system.id;
    await store.createBusinessUnit({ id: "graph-machine", businessSystemId: system.id, kind: "machine", name: "Machine", status: "ready", metadata: {} });
    await store.createBusinessUnit({ id: "graph-operator", businessSystemId: system.id, kind: "operator", name: "Operator", status: "ready", metadata: {} });
    const graph = { nodes: [{ id: "graph-machine", type: "machine" }, { id: "graph-operator", type: "operator" }], edges: [{ source: "graph-machine", target: "graph-operator" }] };
    const applied = await store.changeGraphRelease(system.id, { kind: "apply", graph });
    if (!applied.release) throw new Error("Expected graph release");
    releaseId = applied.release.id;
    await store.saveHarnessProfile({ role: "foreman", runtime: "claude-code", model: "fixture", image: "local/foreman@sha256:" + "a".repeat(64) });
    const queued = await store.enqueueForemanTalk({ body: "回滚业务图", metadata: { business_system_id: system.id } });
    await app.recoverQueuedWork();
    for (let wait = 0; wait < 150 && (await store.getForemanMessage(queued.envelope.id))?.status !== "done"; wait++) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect((await store.getForemanMessage(queued.envelope.id))?.status).toBe("done");
    expect(received).toMatchObject({ ok: true, result: { status: "published" } });
    expect((await store.listGraphReleases(system.id))?.activeReleaseId).not.toBe(releaseId);
  } finally {
    await app.shutdown();
    rmSync(root, { recursive: true, force: true });
  }
});

test("the async Foreman replays a committed business update after another control plane takes over", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-mailbox-receipt-"));
  const env = { MAO_STORAGE_MODE: "local", FACTORY_ROOT: root, MAO_SQLITE_DSN: `sqlite://${join(root, "state.db").replaceAll("\\", "/")}` };
  const id = "r-" + "3".repeat(32);
  let projectId = "";
  let systemId = "";
  let resolveFirst!: (reply: unknown) => void;
  let finishFirst!: () => void;
  const firstReply = new Promise<unknown>((resolve) => { resolveFirst = resolve; });
  const firstWait = new Promise<void>((resolve) => { finishFirst = resolve; });
  const send = async (mailbox: string, commandId = id, summary = "Original report") => {
    const input = join(mailbox, "requests", commandId + ".json");
    const output = join(mailbox, "responses", commandId + ".json");
    writeFileSync(input + ".tmp", JSON.stringify({ id: commandId, op: "business.system.update",
      args: { systemId, projectId, status: "active", summary } }));
    renameSync(input + ".tmp", input);
    for (let i = 0; i < 150; i++) {
      if (existsSync(output)) return JSON.parse(readFileSync(output, "utf8"));
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error("Foreman mailbox did not reply");
  };
  const finish = () => ({
    stdout: new ReadableStream<Uint8Array>({ start(controller) {
      controller.enqueue(new TextEncoder().encode('{"type":"result","result":"done"}\n'));
      controller.close();
    } }),
    exited: Promise.resolve(0), kill() {},
  });
  const first = createAsyncApp({ root, env, ensureRuntime: async () => {}, spawn: async (_, options) => {
    resolveFirst(await send(options.foremanMailbox!));
    await firstWait;
    return finish();
  } });
  let second: ReturnType<typeof createAsyncApp> | undefined;
  try {
    const store = await first.store;
    const system = await store.createBusinessSystem({ name: "Mailbox receipt" });
    const project = await store.createProject({ businessSystemId: system.id, name: "Mailbox project" });
    systemId = system.id;
    projectId = project.id;
    await store.saveHarnessProfile({ role: "foreman", runtime: "claude-code", model: "fixture", image: "local/reviewer@sha256:" + "a".repeat(64) });
    const { envelope } = await store.enqueueForemanTalk({ body: "Prepare a report", metadata: { project_id: projectId, business_system_id: system.id } });
    await first.recoverQueuedWork();
    const initial = await firstReply;
    expect(initial).toMatchObject({ ok: true, result: { id: systemId } });
    const owner = await store.db.query<{ claim_token: string }>("SELECT claim_token FROM foreman_outbox WHERE id=?").get(envelope.id);
    expect(owner?.claim_token).toBeDefined();
    const changed = await store.applyForemanMailboxWrite(envelope.id, owner!.claim_token, { id, digest: "different" },
      async () => { throw new Error("Conflicting request ran again"); });
    expect(changed.error?.code).toBe("FOREMAN_REQUEST_CONFLICT");
    const rejected = await store.applyForemanMailboxWrite(envelope.id, owner!.claim_token, { id: "rejected", digest: "test" }, async (transactional) => {
      await transactional.createArtifact({ projectId, ref: "material://rolled-back", kind: "report", metadata: {} });
      return { id: "rejected", ok: false, result: null, error: { code: "FIXTURE_REJECTED", message: "Fixture rejection" } };
    });
    expect(rejected.error?.code).toBe("FIXTURE_REJECTED");
    expect((await store.listArtifacts(projectId)).map(({ ref }) => ref)).toEqual([]);
    await store.db.query("UPDATE foreman_outbox SET claimed_at=? WHERE id=?").run("2000-01-01T00:00:00.000Z", envelope.id);
    let resolveSecond!: (reply: unknown) => void;
    const secondReply = new Promise<unknown>((resolve) => { resolveSecond = resolve; });
    second = createAsyncApp({ root, env, ensureRuntime: async () => {}, spawn: async (_, options) => {
      resolveSecond(await send(options.foremanMailbox!));
      return finish();
    } });
    await second.recoverQueuedWork();
    expect(await secondReply).toEqual(initial);
    const stale = await store.applyForemanMailboxWrite(envelope.id, owner!.claim_token, { id, digest: "different" },
      async () => { throw new Error("Stale request reached handler"); });
    expect(stale.error?.code).toBe("FOREMAN_CLAIM_INACTIVE");
    expect(await store.listArtifacts(projectId)).toEqual([]);
    expect(await store.db.query("SELECT request_id FROM foreman_mailbox_receipts WHERE message_id=?").all(envelope.id)).toEqual([{ request_id: id }]);
  } finally {
    finishFirst();
    await Promise.allSettled([first.shutdown(), second?.shutdown()]);
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  }
});

test("createAsyncApp replays a BusinessRun by external and idempotency identity", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-async-run-idempotency-"));
  let dispatches = 0;
  const app = createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", FACTORY_ROOT: root, MAO_SQLITE_DSN: "sqlite://:memory:" }, dispatchers: { operator: async () => { dispatches += 1; } } });
  try {
    const systemResponse = await app.fetch(new Request("http://localhost/api/async/business-systems", { method: "POST", body: JSON.stringify({ name: "Idempotent runs" }) }));
    const system = await systemResponse.json() as { id: string };
    await app.fetch(new Request(`http://localhost/api/async/business-systems/${system.id}/units`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: "idempotent-operator", kind: "operator", name: "Idempotent operator", status: "ready" }) }));
    const makeRun = () => app.fetch(new Request(`http://localhost/api/async/business-systems/${system.id}/runs`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({
      external_id: "provider-event-1", idempotency_key: "provider-key-1", trigger: "webhook",
      metadata: { kernel: { epoch: "supplied-candidate", registry_route: {} }, registry_route: {}, legacy_run_id: "supplied-run" },
    }) }));
    const first = await makeRun();
    const second = await makeRun();
    const firstBody = await first.json() as { id: string; idempotent_replay?: boolean; externalId?: string; metadata: Record<string, unknown> };
    const secondBody = await second.json() as { id: string; idempotent_replay?: boolean; externalId?: string };
    expect(first.status).toBe(202);
    expect(firstBody.metadata).toEqual({});
    expect(second.status).toBe(200);
    expect(secondBody.id).toBe(firstBody.id);
    expect(secondBody.idempotent_replay).toBe(true);
    expect(secondBody.externalId).toBe("provider-event-1");
    const store = await app.store;
    await store.updateBusinessSystemMetadata(system.id, { portability: { state: "needs_acceptance" } });
    const replayDuringAcceptance = await makeRun();
    expect(replayDuringAcceptance.status).toBe(200);
    expect(await replayDuringAcceptance.json()).toMatchObject({ id: firstBody.id, idempotent_replay: true });
    expect(dispatches).toBe(1);
  } finally { await app.shutdown(); rmSync(root, { recursive: true, force: true }); }
});

test("createAsyncApp keeps an explicitly selected production provider bundle offline when using local overrides", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-async-production-"));
  const app = createAsyncApp({ root, env: { MAO_STORAGE_MODE: "production", MAO_STATE_PROVIDER: "sqlite", MAO_BLOB_PROVIDER: "local", MAO_SECRET_PROVIDER: "local", FACTORY_ROOT: root, MAO_SQLITE_DSN: "sqlite://:memory:" } });
  try {
    const bootstrap = await app.fetch(new Request("http://localhost/api/web/bootstrap"));
    expect(bootstrap.status).toBe(200);
    expect((await bootstrap.json() as { dependencies: { storage: { mode: string } } }).dependencies.storage.mode).toBe("production");
  } finally { await app.shutdown(); rmSync(root, { recursive: true, force: true }); }
});

test("async server recovers authorized queued work and leaves explicit dispatch pending", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-async-restart-"));
  const env = { MAO_STORAGE_MODE: "local", FACTORY_ROOT: root };
  const seed = createAsyncApp({ root, env });
  const store = await seed.store;
  const system = await store.createBusinessSystem({ name: "Recovery" });
  const project = await store.createProject({ businessSystemId: system.id, name: "Machine" });
  await store.createBusinessUnit({ id: "machine", businessSystemId: system.id, projectId: project.id, name: "Machine", kind: "machine", status: "ready", metadata: {} });
  const automatic = await store.createBusinessRunResult({ businessSystemId: system.id });
  const manual = await store.createBusinessRunResult({ businessSystemId: system.id, dispatch: false });
  await seed.shutdown();
  const server = await startAsyncServer({ root, env, port: 0 });
  try {
    const recovered = await server.app.store;
    for (let attempt = 0; attempt < 100 && (await recovered.getBusinessRun(automatic.run.id))?.status !== "completed"; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect((await recovered.getBusinessRun(automatic.run.id))?.status).toBe("completed");
    expect((await recovered.getBusinessRun(manual.run.id))?.status).toBe("queued");
    expect((await recovered.listUnitRuns(manual.run.id))[0]?.status).toBe("queued");
  } finally {
    await server.shutdown();
    rmSync(root, { recursive: true, force: true });
  }
});

test("async shutdown fences an in-flight desktop projection refresh", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-async-desktop-refresh-stop-"));
  let resolveSource!: (value: any[]) => void;
  const source = new Promise<any[]>(resolve => { resolveSource = resolve; });
  const app = createAsyncApp({
    root,
    env: { MAO_STORAGE_MODE: "local", FACTORY_ROOT: root },
    desktopProjectionSource: () => source,
  });
  try {
    await app.shutdown();
    resolveSource([{
      id: "desktop:late", deviceId: "desktop:late", clusterId: "cluster-a", nodeId: "node-a",
      machineId: "machine-a", surfaceId: "surface-a", title: "Linux", platform: "linux",
      endpoint: "https://node.example.invalid/relay", token: "relay-token", status: "active",
      connectionEpoch: 1,
    }]);
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(app.desktop.list().map(item => item.id)).toEqual(["local"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
