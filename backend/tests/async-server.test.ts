import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createHmac } from "node:crypto";
import { createAsyncApp } from "../src/async-server";
import { controlPlaneMode } from "../src/index";
import { RunPlan } from "../src/legacy/runplan";

test("production defaults to the complete control loop and opts into async workers explicitly", () => {
  expect(() => controlPlaneMode({ MAO_STORAGE_MODE: "production" })).toThrow(/MAO_ASYNC_SQL=1/);
  expect(controlPlaneMode({ MAO_STORAGE_MODE: "production", MAO_STATE_PROVIDER: "sqlite" })).toBe("full");
  expect(controlPlaneMode({ MAO_STORAGE_MODE: "production", MAO_ASYNC_SQL: "1" })).toBe("async");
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
    expect(artifact.status).toBe(201);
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
    const bootstrapBody = await bootstrap.json() as { talk: Array<{ body: string }>; constitution: { status: string } };
    expect(bootstrapBody.talk.map(({ body }) => body)).toContain("已完成规划");
    expect(bootstrapBody.constitution.status).toBe("unconfigured");
    const revision = await app.fetch(new Request("http://localhost/api/v1/business-systems/missing/runtime/revisions", { method: "GET" }));
    expect(revision.status).toBe(200);
    const events = await app.fetch(new Request("http://localhost/api/v1/events", { headers: { accept: "text/event-stream" } }));
    expect(events.headers.get("content-type")).toContain("text/event-stream");
    await events.body?.cancel();
  } finally { await app.shutdown(); rmSync(root, { recursive: true, force: true }); }
});

test("createAsyncApp replays a BusinessRun by external and idempotency identity", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-async-run-idempotency-"));
  let dispatches = 0;
  const app = createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", FACTORY_ROOT: root, MAO_SQLITE_DSN: "sqlite://:memory:" }, dispatchers: { operator: async () => { dispatches += 1; } } });
  try {
    const systemResponse = await app.fetch(new Request("http://localhost/api/async/business-systems", { method: "POST", body: JSON.stringify({ name: "Idempotent runs" }) }));
    const system = await systemResponse.json() as { id: string };
    await app.fetch(new Request(`http://localhost/api/async/business-systems/${system.id}/units`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: "idempotent-operator", kind: "operator", name: "Idempotent operator", status: "ready" }) }));
    const makeRun = () => app.fetch(new Request(`http://localhost/api/async/business-systems/${system.id}/runs`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ external_id: "provider-event-1", idempotency_key: "provider-key-1", trigger: "webhook" }) }));
    const first = await makeRun();
    const second = await makeRun();
    const firstBody = await first.json() as { id: string; idempotent_replay?: boolean; externalId?: string };
    const secondBody = await second.json() as { id: string; idempotent_replay?: boolean; externalId?: string };
    expect(first.status).toBe(202);
    expect(second.status).toBe(200);
    expect(secondBody.id).toBe(firstBody.id);
    expect(secondBody.idempotent_replay).toBe(true);
    expect(secondBody.externalId).toBe("provider-event-1");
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
