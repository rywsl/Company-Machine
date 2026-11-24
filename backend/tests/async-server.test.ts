import { expect, test } from "bun:test";
import { cpSync, existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { createHmac } from "node:crypto";
import { createAsyncApp, startAsyncServer } from "../src/async-server";
import { controlPlaneMode } from "../src/index";
import { openForemanMailbox } from "../src/foreman-mailbox";
import { RunPlan } from "../src/legacy/runplan";
import { acceptAsyncBusinessSystem, importAsyncBusinessSystem } from "../src/async-portability";

test("production defaults to the complete control loop and opts into async workers explicitly", () => {
  expect(() => controlPlaneMode({ MAO_STORAGE_MODE: "production" })).toThrow(/MAO_ASYNC_SQL=1/);
  expect(controlPlaneMode({ MAO_STORAGE_MODE: "production", MAO_STATE_PROVIDER: "sqlite" })).toBe("full");
  expect(controlPlaneMode({ MAO_STORAGE_MODE: "production", MAO_ASYNC_SQL: "1" })).toBe("async");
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
    await acceptAsyncBusinessSystem(store, system.id, app.storage.secret, async () => ({ admitted: 0 }));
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

test("a replacement Foreman mailbox returns the original BusinessRun for the same inbox and request", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-async-foreman-run-replay-"));
  const app = createAsyncApp({
    root,
    env: { MAO_STORAGE_MODE: "local", FACTORY_ROOT: root, MAO_SQLITE_DSN: "sqlite://:memory:" },
    dispatchers: { operator: async () => {} },
  });
  try {
    const store = await app.store;
    const system = await store.createBusinessSystem({ name: "Foreman Run replay" });
    const first = await store.enqueueForemanTalk({ body: "First turn" });
    const second = await store.enqueueForemanTalk({ body: "Second turn" });
    const firstRequest = "r-" + "1".repeat(32);
    const secondRequest = "r-" + "2".repeat(32);
    const requestRun = async (inboxId: string, id: string): Promise<string> => {
      const mailbox = openForemanMailbox({ inboxId, systems: new Set([system.id]), projectSystem: () => system.id }, app.fetch);
      try {
        const request = join(mailbox.root, "requests", id + ".json");
        writeFileSync(request + ".part", JSON.stringify({ id, op: "business.run", args: { systemId: system.id } }));
        renameSync(request + ".part", request);
        const response = join(mailbox.root, "responses", id + ".json");
        await mailbox.flush();
        if (!existsSync(response)) await mailbox.flush();
        const reply = JSON.parse(readFileSync(response, "utf8"));
        expect(reply.id).toBe(id);
        expect(reply.ok).toBe(true);
        expect(typeof reply.result?.id).toBe("string");
        return reply.result.id;
      } finally {
        await mailbox.stop();
        mailbox.remove();
      }
    };
    const created = await requestRun(first.envelope.id, firstRequest);
    expect(await requestRun(first.envelope.id, firstRequest)).toBe(created);
    expect((await store.listBusinessRuns(system.id)).map(({ id }) => id)).toEqual([created]);

    const otherRequest = await requestRun(first.envelope.id, secondRequest);
    const otherTurn = await requestRun(second.envelope.id, firstRequest);
    expect(new Set([created, otherRequest, otherTurn]).size).toBe(3);
    expect((await store.listBusinessRuns(system.id)).map(({ id }) => id).sort()).toEqual([created, otherRequest, otherTurn].sort());
  } finally {
    await app.shutdown();
    rmSync(root, { recursive: true, force: true });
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
