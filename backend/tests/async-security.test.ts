import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createAsyncApp } from "../src/async-server";
import { openForemanMailbox } from "../src/foreman-mailbox";
import { RunPlan } from "../src/legacy/runplan";
import { LocalKmsProvider, type SecretProvider } from "../src/providers";
import { VaultStore } from "../src/vault";

test("async Foreman timeline pages visible turns and preserves reply scope", async () => {
  const oldScopes = process.env.MAO_AUTH_SCOPES_JSON;
  const root = mkdtempSync(join(tmpdir(), "mao-async-foreman-timeline-"));
  const app = createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", MAO_SQLITE_DSN: "sqlite://:memory:" } });
  try {
    const store = await app.store;
    const system = await store.createBusinessSystem({ name: "Foreman history" });
    const other = await store.createBusinessSystem({ name: "Other history" });
    const project = await store.createProject({ name: "Scoped project", businessSystemId: system.id });
    process.env.MAO_AUTH_SCOPES_JSON = JSON.stringify({
      project: { role: "foreman", projects: [project.id] },
      admin: { role: "admin" },
    });
    const metadata = { business_system_id: system.id, project_id: project.id };
    const { envelope: visible } = await store.enqueueForemanTalk({ body: "Visible turn", metadata });
    const { envelope: privateTurn } = await store.enqueueForemanTalk({
      body: "Private turn", metadata: { business_system_id: other.id },
    });
    const { envelope: systemTurn } = await store.enqueueForemanTalk({
      body: "System turn", metadata: { business_system_id: system.id },
    });
    for (let index = 0; index < 200; index++) {
      await store.appendEvent("foreman.reply.delta", { inbox_id: visible.id, text: String(index), raw: "private trace" });
    }
    await store.appendEvent("foreman.session.tool.finished", {
      inboxId: visible.id, toolName: "Read project /private/project", toolCallId: "tool-1", toolStatus: "completed",
    });
    await store.appendEvent("foreman.reply.delta", { inboxId: privateTurn.id, text: "private turn output" });
    await store.appendEvent("foreman.reply.delta", { inboxId: systemTurn.id, text: "system-only output" });
    expect(await store.replyForemanMessage(visible.id, "Scoped reply", { business_system_id: other.id })).toMatchObject({
      message: { metadata: { ...metadata, inbox_id: visible.id } },
    });
    const get = (path: string, token = "project") => app.fetch(new Request("http://remote.example" + path, {
      headers: { authorization: "Bearer " + token },
    }));
    const timeline = "/api/web/foreman/timeline";
    const query = `${timeline}?inboxId=${visible.id}&inboxId=${privateTurn.id}&inboxId=${systemTurn.id}`;
    const first = await (await get(query)).json();
    expect(first.items).toHaveLength(200);
    expect(first.items[0].data).toEqual({ inboxId: visible.id, text: "0" });
    expect(first.hasMore).toBe(true);
    const second = await (await get(`${query}&after=${first.cursor}`)).json();
    expect(second.items.map((entry: { data: unknown }) => entry.data)).toEqual([
      { inboxId: visible.id, toolName: "Harness Tool", toolCallId: "tool-1", toolStatus: "completed", diagnosticSource: "harness_tool" },
    ]);
    expect(second.hasMore).toBe(false);
    expect((await get(`${timeline}?inboxId=${visible.id}&after=-1`)).status).toBe(400);
    const filtered = await (await get(`${timeline}?business_system_id=${other.id}&inboxId=${visible.id}`, "admin")).json();
    expect(filtered.items).toEqual([]);
  } finally {
    await app.shutdown();
    rmSync(root, { recursive: true, force: true });
    if (oldScopes === undefined) delete process.env.MAO_AUTH_SCOPES_JSON; else process.env.MAO_AUTH_SCOPES_JSON = oldScopes;
  }
});

test("async factory links serialize opposing writes and only project authorized endpoints", async () => {
  const previous = { scopes: process.env.MAO_AUTH_SCOPES_JSON, csrf: process.env.MAO_CSRF_TOKEN };
  const root = mkdtempSync(join(tmpdir(), "mao-async-factory-links-"));
  const app = createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", MAO_SQLITE_DSN: "sqlite://:memory:" } });
  try {
    const store = await app.store;
    const a = await store.createBusinessSystem({ name: "First" });
    const b = await store.createBusinessSystem({ name: "Second" });
    const c = await store.createBusinessSystem({ name: "Third" });
    const project = await store.createProject({ name: "Scoped", businessSystemId: a.id });
    process.env.MAO_AUTH_SCOPES_JSON = JSON.stringify({
      admin: { role: "admin" },
      both: { role: "foreman", business_systems: [a.id, b.id, c.id] },
      one: { role: "foreman", business_systems: [a.id] },
      project: { role: "foreman", projects: [project.id], business_systems: [b.id] },
    });
    process.env.MAO_CSRF_TOKEN = "factory-link-csrf";
    const link = { sourceSystemId: a.id, targetSystemId: b.id };
    const reverse = { sourceSystemId: b.id, targetSystemId: a.id };
    const request = (token: string, path: string, payload?: object) => app.fetch(new Request("http://remote.example" + path, {
      headers: { authorization: "Bearer " + token, "x-mao-csrf": "factory-link-csrf", "content-type": "application/json" },
      ...(payload ? { method: "POST", body: JSON.stringify(payload) } : {}),
    }));
    const path = "/api/v1/factory/links";
    expect((await request("one", path, link)).status).toBe(403);
    expect((await request("project", path, link)).status).toBe(403);
    const contenders = await Promise.all([request("both", path, link), request("both", path, reverse)]);
    expect(contenders.map((result) => result.status).sort()).toEqual([200, 409]);
    const first = (await store.listFactoryLinks())[0];
    expect((await request("both", path, { sourceSystemId: first.targetSystemId, targetSystemId: c.id })).status).toBe(200);
    const indirectCycle = await request("both", path, { sourceSystemId: c.id, targetSystemId: first.sourceSystemId });
    expect(await indirectCycle.json()).toMatchObject({ code: "FACTORY_LINK_CYCLE" });
    expect((await request("admin", path, { sourceSystemId: c.id, targetSystemId: "missing" })).status).toBe(404);
    expect(await (await request("one", path)).json()).toMatchObject({ systems: [{ id: a.id }], links: [] });
    const arrow = { source: first.sourceSystemId, target: first.targetSystemId, metadata: { factory_link: true } };
    const graph = await (await request("both", "/api/web/graph?scope=factory")).json();
    expect(graph.edges.find((edge: { source: string; target: string }) => edge.source === arrow.source && edge.target === arrow.target)).toMatchObject(arrow);
    expect((await (await request("one", "/api/web/graph?scope=factory")).json()).edges).toEqual([]);
    expect((await (await request("one", "/api/web/bootstrap")).json()).graph.factory.edges).toEqual([]);
    expect((await (await request("both", "/api/web/bootstrap")).json()).graph.factory.edges).toEqual(graph.edges);
    expect((await (await request("one", "/api/v1/events?event_type=factory.link.connected")).json()).items).toEqual([]);
    expect((await (await request("both", "/api/v1/events?event_type=factory.link.connected")).json()).items).toHaveLength(2);
    expect((await request("one", path + "/disconnect", first)).status).toBe(403);
    expect((await request("both", path + "/disconnect", first)).status).toBe(200);
  } finally {
    await app.shutdown();
    rmSync(root, { recursive: true, force: true });
    if (previous.scopes === undefined) delete process.env.MAO_AUTH_SCOPES_JSON; else process.env.MAO_AUTH_SCOPES_JSON = previous.scopes;
    if (previous.csrf === undefined) delete process.env.MAO_CSRF_TOKEN; else process.env.MAO_CSRF_TOKEN = previous.csrf;
  }
});

test("async factory counts are project scoped and refresh when visible workstations stop", async () => {
  const oldScopes = process.env.MAO_AUTH_SCOPES_JSON;
  const root = mkdtempSync(join(tmpdir(), "mao-async-factory-counts-"));
  const app = createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", MAO_SQLITE_DSN: "sqlite://:memory:" } });
  try {
    const store = await app.store;
    const system = await store.createBusinessSystem({ name: "Production unit" });
    const owned = await store.createProject({ name: "Visible project", businessSystemId: system.id });
    const sibling = await store.createProject({ name: "Sibling project", businessSystemId: system.id });
    for (const [id, projectId] of [["own", owned.id], ["sibling", sibling.id], ["unassigned", undefined]] as const) {
      await store.createBusinessUnit({ id, businessSystemId: system.id, projectId, kind: "operator", name: id, status: "ready", metadata: {} });
    }
    process.env.MAO_AUTH_SCOPES_JSON = JSON.stringify({
      whole: { role: "viewer", business_systems: [system.id] },
      viewer: { role: "viewer", projects: [owned.id] },
    });
    const request = (token: string, path: string) => app.fetch(new Request("http://remote.example" + path, { headers: { authorization: "Bearer " + token } }));
    const counts = async (token: string, path = "/api/web/graph?scope=factory") => {
      const response = await request(token, path);
      expect(response.status).toBe(200);
      const value = await response.json();
      return (value.graph?.factory ?? value).nodes.map(({ id, metadata }: { id: string; metadata: unknown }) => ({ id, metadata }));
    };
    const queued = await store.createBusinessRun({ businessSystemId: system.id });
    const second = await store.createBusinessRun({ businessSystemId: system.id });
    await expect(counts("whole")).resolves.toMatchObject([{ id: system.id, metadata: { active: 0, project_count: 2 } }]);
    const first = (await store.claimUnitRun(queued.id, "own", "first"))!;
    await store.claimUnitRun(second.id, "own", "second");
    await store.claimUnitRun(second.id, "sibling", "sibling");
    await store.claimUnitRun(queued.id, "unassigned", "unassigned");
    await expect(counts("whole")).resolves.toMatchObject([{ id: system.id, metadata: { active: 3, project_count: 2 } }]);
    await expect(counts("viewer")).resolves.toMatchObject([{ id: system.id, metadata: { active: 1, project_count: 1 } }]);
    await expect(counts("viewer", "/api/web/bootstrap")).resolves.toMatchObject([{ id: system.id, metadata: { active: 1, project_count: 1 } }]);
    await expect(counts("whole", "/api/web/bootstrap?project_id=" + owned.id)).resolves.toMatchObject([{ id: system.id, metadata: { active: 1, project_count: 1 } }]);
    await store.completeUnitRun(first.id, "waiting_resources", [], undefined, "first");
    await expect(counts("viewer")).resolves.toMatchObject([{ id: system.id, metadata: { active: 1, project_count: 1 } }]);
    await store.cancelBusinessRun(second.id);
    await expect(counts("viewer")).resolves.toMatchObject([{ id: system.id, metadata: { active: 0, project_count: 1 } }]);
    const events = await (await request("viewer", "/api/v1/events?event_type=business-unit.activity.changed")).json();
    expect(events.items.map(({ data }: { data: unknown }) => data)).toEqual(
      Array.from({ length: 4 }, () => ({ businessSystemId: system.id, projectId: owned.id })),
    );
  } finally {
    await app.shutdown();
    rmSync(root, { recursive: true, force: true });
    if (oldScopes === undefined) delete process.env.MAO_AUTH_SCOPES_JSON;
    else process.env.MAO_AUTH_SCOPES_JSON = oldScopes;
  }
});

test("async run diagnosis and action retry honor Foreman's project scope", async () => {
  const previous = { scopes: process.env.MAO_AUTH_SCOPES_JSON, csrf: process.env.MAO_CSRF_TOKEN };
  const root = mkdtempSync(join(tmpdir(), "mao-async-source-action-"));
  process.env.MAO_AUTH_SCOPES_JSON = JSON.stringify({ foreman: { role: "foreman", projects: ["source-action-project"] } });
  process.env.MAO_CSRF_TOKEN = "source-action-csrf";
  const dispatched: string[] = [];
  const app = createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", MAO_SQLITE_DSN: "sqlite://:memory:" }, dispatchers: {
    foreman: (inboxId) => { dispatched.push(inboxId); },
  } });
  try {
    const store = await app.store;
    const system = await store.createBusinessSystem({ name: "Source recovery" });
    const owned = "source-action-project";
    const sibling = "source-action-sibling";
    for (const projectId of [owned, sibling]) {
      await store.createProject({ id: projectId, businessSystemId: system.id, name: projectId });
      await store.createBusinessUnit({ id: projectId + ":machine", businessSystemId: system.id, projectId, kind: "machine", name: projectId, status: "ready", metadata: {} });
    }
    const run = await store.createBusinessRun({ businessSystemId: system.id, dispatch: false });
    const units = await store.listUnitRuns(run.id);
    const waitForSource = async (projectId: string) => {
      const unit = units.find(({ unitId }) => unitId === projectId + ":machine")!;
      await store.completeUnitRun(unit.id, "waiting_resources", [], "waiting-foreman-action");
      const { envelope, signal } = await store.recordOperatorSignalAndWake({
        runId: run.id, unitRunId: unit.id, unitId: unit.unitId, businessSystemId: system.id, projectId,
        kind: "resource_request", source: "platform", summary: "Prepare the project source", requiredResource: "project-source", requiresAction: true,
      });
      await store.claimForemanMessage(envelope!.id);
      await store.failForemanMessage(envelope!.id, "Source preparation interrupted");
      return { unit, envelope: envelope!, actionId: "action:" + signal.id };
    };
    const target = await waitForSource(owned);
    const hidden = await waitForSource(sibling);
    const path = `/api/v1/business-systems/${system.id}/runs`;
    const headers = { authorization: "Bearer foreman", "x-mao-csrf": "source-action-csrf" };
    const request = (suffix = "", method = "GET") => app.fetch(new Request("http://remote.example" + path + suffix, { method, headers }));
    const listing = await request();
    expect(await listing.json()).toMatchObject({ items: [{ id: run.id, units: [{ id: target.unit.id }] }] });
    const diagnosis = await request(`/${run.id}/diagnosis`);
    const result = await diagnosis.json() as { units: unknown[] };
    expect(result.units).toHaveLength(1);
    expect(result).toMatchObject({ units: [{ id: target.unit.id, wait: {
      actions: [{ id: target.actionId, resource: "project-source", foremanStatus: "failed", receipt: { outcome: "failed" } }],
    } }] });
    expect((await request(`/${run.id}/diagnosis?unit_run_id=${hidden.unit.id}`)).status).toBe(403);
    expect((await request(`/${run.id}/diagnosis?unit_run_id=${target.unit.id}`)).status).toBe(200);
    await store.appendEvent("operator.session.tool.started", { runId: run.id, unitRunId: target.unit.id, metadata: { toolName: "Visible call" } });
    await store.appendEvent("operator.session.tool.started", { runId: run.id, unitRunId: hidden.unit.id, metadata: { toolName: "Hidden call" } });
    const workLog = await request(`/${run.id}/work-log`);
    expect(workLog.status).toBe(200);
    const logged = await workLog.json() as { items: unknown[] };
    expect(logged.items).toMatchObject([{ unitRunId: target.unit.id, name: "Visible call" }]);
    expect(logged.items).toHaveLength(1);
    expect((await request(`/${run.id}/work-log?unit_run_id=${hidden.unit.id}`)).status).toBe(403);
    expect((await request(`/${run.id}/unit-runs/${hidden.unit.id}/actions/${hidden.actionId}/retry`, "POST")).status).toBe(403);
    const receipt = await store.getActionReceipt(target.actionId);
    const retry = `/${run.id}/unit-runs/${target.unit.id}/actions/${target.actionId}/retry`;
    expect((await request(retry, "POST")).status).toBe(202);
    expect((await request(retry, "POST")).status).toBe(202);
    expect(await store.getActionReceipt(target.actionId)).toEqual(receipt);
    expect((await store.getForemanMessage(hidden.envelope.id))?.status).toBe("failed");
    expect((await store.eventsAfter()).filter((event) => event.type === "foreman.message.requeued")).toHaveLength(1);
    expect(dispatched).toContain(target.envelope.id);
  } finally {
    await app.shutdown();
    rmSync(root, { recursive: true, force: true });
    if (previous.scopes === undefined) delete process.env.MAO_AUTH_SCOPES_JSON; else process.env.MAO_AUTH_SCOPES_JSON = previous.scopes;
    if (previous.csrf === undefined) delete process.env.MAO_CSRF_TOKEN; else process.env.MAO_CSRF_TOKEN = previous.csrf;
  }
});

for (const kind of ["local", "openbao"] as const) {
  test(`project secret mutations respect the ${kind} deployment namespace`, async () => {
    const previous = { scopes: process.env.MAO_AUTH_SCOPES_JSON, csrf: process.env.MAO_CSRF_TOKEN };
    const root = mkdtempSync(join(tmpdir(), "mao-deployment-vault-scope-"));
    const projectId = "vault-scope-project";
    const operator = "vault-scope-operator";
    const foreman = "vault-scope-foreman";
    const admin = "vault-scope-admin";
    process.env.MAO_AUTH_SCOPES_JSON = JSON.stringify({ [operator]: { role: "operator", projects: [projectId] }, [foreman]: { role: "foreman", projects: [projectId] }, [admin]: { role: "admin" } });
    process.env.MAO_CSRF_TOKEN = "vault-scope-csrf";
    const providerCalls: string[] = [];
    const syntheticValues = new Map<string, string>();
    const secret: SecretProvider = {
      kind,
      async put(ref, value) { providerCalls.push("put:" + ref); syntheticValues.set(ref, value); },
      async get(ref) { providerCalls.push("get:" + ref); return syntheticValues.get(ref); },
      async has(ref) { providerCalls.push("has:" + ref); return syntheticValues.has(ref); },
      async delete(ref) { providerCalls.push("delete:" + ref); return syntheticValues.delete(ref); },
      status() { return { kind, mode: "local", available: true }; },
    };
    const kms = new LocalKmsProvider(new VaultStore(join(root, "kms.json"), join(root, "kms.key"), undefined, {}));
    const app = createAsyncApp({ root, secret, kms, env: { MAO_STORAGE_MODE: "local", MAO_SQLITE_DSN: "sqlite://:memory:" } });
    try {
      const store = await app.store;
      await store.createProject({ id: projectId, name: "Vault scope fixture" });
      const requests = "/api/async/secrets/requests";
      const post = async (path: string, payload: object, token = operator) => {
        const response = await app.fetch(new Request("http://remote.example" + path, {
          method: "POST", body: JSON.stringify(payload),
          headers: { authorization: "Bearer " + token, "x-mao-csrf": "vault-scope-csrf", "content-type": "application/json" },
        }));
        return { status: response.status, body: await response.json() as { id: string; vaultRef: string; code?: string } };
      };
      const forbidden = { status: 403, body: { code: "FORBIDDEN_SECRET_NAMESPACE" } };
      expect(await post(requests, { projectId, name: "OPERATOR_DIRECT" })).toMatchObject({ status: 403, body: { code: "FORBIDDEN_ROLE" } });
      const reserved = ["vault://shadow/fixture", "vault://kms/key/fixture"];
      if (kind === "openbao") reserved.push("vault://secret/shadow/fixture", "vault:///./kms/key/fixture");
      for (const vaultRef of reserved) {
        expect(await post(requests, { projectId, name: "RESERVED", vaultRef }, foreman)).toMatchObject(forbidden);
        const historical = await store.createSecretRequest({ projectId, name: "HISTORICAL", vaultRef });
        for (const action of ["value", "ready", "deny", "revoke", "rotate"]) {
          expect(await post(requests + "/" + historical.id + "/" + action, { value: "synthetic" })).toMatchObject(forbidden);
        }
        expect((await store.getSecretRequest(historical.id))?.status).toBe("requested");
      }
      expect(providerCalls).toEqual([]);
      expect((await store.listSecretRequests(projectId)).map(({ name }) => name)).toEqual(reserved.map(() => "HISTORICAL"));

      const ordinaryRef = kind === "local" ? "vault://secret/shadow/ordinary" : "vault://project/historical-fixture";
      const ordinary = await post(requests, { projectId, name: "ORDINARY", vaultRef: ordinaryRef }, foreman);
      expect(ordinary).toMatchObject({ status: 201, body: { vaultRef: ordinaryRef } });
      expect((await post(requests + "/" + ordinary.body.id + "/value", { value: "ordinary-fixture" })).status).toBe(200);
      const generated = await post(requests, { projectId, name: "GENERATED" }, foreman);
      expect(generated.status).toBe(201);
      expect(generated.body.vaultRef).toStartWith("vault://secret/");

      const adminRef = "vault://shadow/admin-fixture";
      const privileged = await post(requests, { projectId, name: "ADMIN", vaultRef: adminRef }, admin);
      expect(privileged).toMatchObject({ status: 201, body: { vaultRef: adminRef } });
      expect((await post(requests + "/" + privileged.body.id + "/value", { value: "admin-fixture" }, admin)).status).toBe(200);
      expect(syntheticValues.get(ordinaryRef)).toBe("ordinary-fixture");
      expect(syntheticValues.get(adminRef)).toBe("admin-fixture");
    } finally {
      await app.shutdown();
      rmSync(root, { recursive: true, force: true });
      if (previous.scopes === undefined) delete process.env.MAO_AUTH_SCOPES_JSON; else process.env.MAO_AUTH_SCOPES_JSON = previous.scopes;
      if (previous.csrf === undefined) delete process.env.MAO_CSRF_TOKEN; else process.env.MAO_CSRF_TOKEN = previous.csrf;
    }
  });
}

test("async control plane requires bearer auth and CSRF on protected writes", async () => {
  const previous = {
    token: process.env.MAO_AUTH_TOKEN,
    csrf: process.env.MAO_CSRF_TOKEN,
    scopes: process.env.MAO_AUTH_SCOPES_JSON,
  };
  const root = mkdtempSync(join(tmpdir(), "mao-async-security-"));
  process.env.MAO_AUTH_TOKEN = "async-auth";
  process.env.MAO_CSRF_TOKEN = "async-csrf";
  delete process.env.MAO_AUTH_SCOPES_JSON;
  const app = createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", FACTORY_ROOT: root, MAO_SQLITE_DSN: "sqlite://:memory:" } });
  try {
    const unauthenticated = await app.fetch(new Request("http://remote.example/api/async/business-systems"));
    expect(unauthenticated.status).toBe(401);
    const authenticated = await app.fetch(new Request("http://remote.example/api/async/business-systems", {
      headers: { authorization: "Bearer async-auth" },
    }));
    expect(authenticated.status).toBe(200);
    const missingCsrf = await app.fetch(new Request("http://remote.example/api/async/business-systems", {
      method: "POST",
      headers: { authorization: "Bearer async-auth", "content-type": "application/json" },
      body: JSON.stringify({ name: "blocked" }),
    }));
    expect(missingCsrf.status).toBe(401);
    const foreignPage = await app.fetch(new Request("http://remote.example/api/async/business-systems", {
      method: "POST",
      headers: { origin: "https://machine.example", authorization: "Bearer async-auth", "x-mao-csrf": "async-csrf", "content-type": "application/json" },
      body: JSON.stringify({ name: "foreign-page" }),
    }));
    expect(foreignPage.status).toBe(401);
    const created = await app.fetch(new Request("http://remote.example/api/async/business-systems", {
      method: "POST",
      headers: { authorization: "Bearer async-auth", "x-mao-csrf": "async-csrf", "content-type": "application/json" },
      body: JSON.stringify({ name: "allowed" }),
    }));
    expect(created.status).toBe(201);
  } finally {
    await app.shutdown();
    rmSync(root, { recursive: true, force: true });
    if (previous.token === undefined) delete process.env.MAO_AUTH_TOKEN; else process.env.MAO_AUTH_TOKEN = previous.token;
    if (previous.csrf === undefined) delete process.env.MAO_CSRF_TOKEN; else process.env.MAO_CSRF_TOKEN = previous.csrf;
    if (previous.scopes === undefined) delete process.env.MAO_AUTH_SCOPES_JSON; else process.env.MAO_AUTH_SCOPES_JSON = previous.scopes;
  }
});

test("run evidence uses persisted Registry links and keeps sibling projects out of HTTP and feedback mail", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-run-evidence-"));
  const previousScopes = process.env.MAO_AUTH_SCOPES_JSON;
  process.env.MAO_AUTH_SCOPES_JSON = JSON.stringify({
    "project-reader": { role: "operator", projects: ["visible-project"] },
    "system-reader": { role: "viewer", business_systems: ["linked-system"] },
  });
  const app = createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", FACTORY_ROOT: root, MAO_SQLITE_DSN: "sqlite://:memory:" } });
  try {
    const store = await app.store;
    const { runs, jobs, receipts } = await app.legacy;
    const system = await store.createBusinessSystem({ id: "linked-system", name: "Registry linked" });
    for (const projectId of ["visible-project", "hidden-project"]) {
      await store.createProject({ id: projectId, businessSystemId: system.id, name: projectId });
      await store.createBusinessUnit({ id: projectId + "-unit", projectId, businessSystemId: system.id, name: projectId, kind: "machine", status: "ready", metadata: {} });
    }
    const run = await store.createBusinessRun({ businessSystemId: system.id, dispatch: false, metadata: { secret: "root-secret" } });
    const units = await store.listUnitRuns(run.id);
    const station = "Station:sink@1";
    const output = "sha256:" + "f".repeat(64);
    const plan = new RunPlan({
      line: "Line:publish@1", epoch: "fixture-epoch", inputs: {}, inputRequires: {}, budgetCapUsd: 2, budgetItems: [], outputs: {}, keep: [],
      nodes: ["z-first", "a-second"].map((id) => ({ id, kind: "station", step: id, station, role: "sink",
        params: {}, templated: [], inputs: [], deps: [], budgetUsd: 0, implicit: false, resolution: null })),
    });
    const link = async (unitId: string, tail: string) => {
      const unit = units.find((item) => item.unitId === unitId)!;
      const internal = await runs.create(plan, { inputs: {}, trigger: { on: "business", token: "trigger-secret" } });
      await runs.transition(internal.id, "RUNNING");
      const job = await jobs.create({ station, epoch: plan.epoch, inputs: {}, params: {} });
      await runs.submitNode(internal.id, "z-first", { jobId: job.id, reservedUsd: 0.25 });
      await runs.settleNode(internal.id, "z-first", { id: job.id, state: "SEALED", costUsd: 0.125, outputs: { result: [output] } });
      await runs.completeNode(internal.id, "a-second", { result: [output] });
      await runs.transition(internal.id, "FAILING", "provider failed", undefined, { code: "SINK_FAILED", secret: "failure-secret" });
      await runs.transition(internal.id, "FAILED");
      const { receipt } = await receipts.claim({ station, key: "receipt-key-" + tail, jobId: job.id, runId: internal.id, inputs: {}, verifyMethod: "fixture" });
      await receipts.publish(receipt.id, { target: "provider-secret", locator: { token: "locator-secret" } });
      await store.db.query("INSERT INTO async_business_registry_runs(unit_run_id,business_run_id,legacy_run_id) VALUES (?,?,?)")
        .run(unit.id, run.id, internal.id);
      return { internal, unit, job, receipt, sequence: (await runs.events(internal.id)).at(-1)!.seq };
    };
    const visible = await link("visible-project-unit", "visible");
    const hidden = await link("hidden-project-unit", "hidden");
    const { receipt: duplicate } = await receipts.claim({ station, key: "reused-key", jobId: "previous-job", inputs: {}, verifyMethod: "fixture" });
    await jobs.appendEvent(visible.job.id, "sink.duplicate", { receipt: duplicate.id });
    const fetch = (path: string, token: string) => app.fetch(new Request("http://remote.example" + path, { headers: { authorization: "Bearer " + token } }));
    const path = "/api/v1/runs/" + run.id + "/evidence";
    const response = await fetch(path, "project-reader");
    expect(response.status).toBe(200);
    const raw = await response.text();
    expect(raw.includes(hidden.internal.id)).toBe(false);
    expect(raw.includes("-secret")).toBe(false);
    expect(raw.includes("receipt-key")).toBe(false);
    const value = JSON.parse(raw);
    expect(value.units.map((item: { id: string }) => item.id)).toEqual([visible.unit.id]);
    expect(value.registry_runs).toEqual([{
      unit_run_id: visible.unit.id, id: visible.internal.id, line: plan.line, epoch: plan.epoch, state: "FAILED",
      trigger: { on: "business", business_run_id: run.id, unit_run_id: visible.unit.id }, outputs: {}, error: { code: "SINK_FAILED" },
      nodes: [
        { node_id: "z-first", job_id: visible.job.id, state: "DONE", outputs: { result: [output] }, error: null, cache_hit: false },
        { node_id: "a-second", job_id: null, state: "DONE", outputs: { result: [output] }, error: null, cache_hit: false },
      ],
      budget: { cap_usd: 2, spent_usd: 0.125, reserved_usd: 0, remaining_usd: 1.875 },
      receipts: [visible.receipt.id, duplicate.id].sort(), as_of_seq: visible.sequence,
    }]);
    expect((await fetch(path + "?project_id=hidden-project", "project-reader")).status).toBe(403);
    expect((await fetch("/api/v1/runs/" + visible.internal.id + "/evidence", "system-reader")).status).toBe(404);
    const broad = await fetch(path, "system-reader");
    expect(broad.status).toBe(200);
    expect((await broad.json() as { registry_runs: unknown[] }).registry_runs).toHaveLength(2);

    const mailbox = openForemanMailbox({ inboxId: "trusted-result", readOnly: true, resultRunId: run.id, projectId: "visible-project",
      systems: new Set([system.id]), projectSystem: () => system.id }, (request) => {
      const url = new URL(request.url);
      return fetch(url.pathname + url.search, "system-reader");
    });
    try {
      const request = async (id: string, runId: string) => {
        const input = join(mailbox.root, "requests", id + ".json");
        const output = join(mailbox.root, "responses", id + ".json");
        writeFileSync(input + ".part", JSON.stringify({ id, op: "business.run.show", args: { runId } }));
        renameSync(input + ".part", input);
        await mailbox.flush();
        if (!existsSync(output)) await mailbox.flush();
        return JSON.parse(readFileSync(output, "utf8"));
      };
      expect(await request("r-" + "1".repeat(32), run.id)).toEqual({ id: "r-" + "1".repeat(32), ok: true, result: value, error: null });
      expect(await request("r-" + "2".repeat(32), visible.internal.id)).toMatchObject({ ok: false, error: { code: "FOREMAN_OPERATION_INVALID" } });
    } finally {
      await mailbox.stop();
      mailbox.remove();
    }
  } finally {
    await app.shutdown();
    rmSync(root, { recursive: true, force: true });
    if (previousScopes === undefined) delete process.env.MAO_AUTH_SCOPES_JSON; else process.env.MAO_AUTH_SCOPES_JSON = previousScopes;
  }
});

test("scoped async principals cannot cross project data or mutate control paths", async () => {
  const previous = {
    token: process.env.MAO_AUTH_TOKEN,
    csrf: process.env.MAO_CSRF_TOKEN,
    scopes: process.env.MAO_AUTH_SCOPES_JSON,
  };
  const root = mkdtempSync(join(tmpdir(), "mao-async-scope-"));
  process.env.MAO_AUTH_TOKEN = "scope-token";
  process.env.MAO_CSRF_TOKEN = "scope-csrf";
  process.env.MAO_AUTH_SCOPES_JSON = JSON.stringify({
    "scope-token": { role: "viewer", projects: ["allowed-project"] },
  });
  const app = createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", FACTORY_ROOT: root, MAO_SQLITE_DSN: "sqlite://:memory:" } });
  try {
    const store = await app.store;
    await store.createBusinessSystem({ id: "shared-system", name: "Shared" });
    await store.createBusinessSystem({ id: "other-system", name: "Other" });
    const allowed = await store.createProject({ id: "allowed-project", businessSystemId: "shared-system", name: "Allowed" });
    const denied = await store.createProject({ id: "denied-project", businessSystemId: "shared-system", name: "Denied" });
    const foreign = await store.createProject({ id: "foreign-project", businessSystemId: "other-system", name: "Foreign" });
    await store.createArtifact({ projectId: allowed.id, recordType: "material", kind: "allowed", ref: "material://allowed", metadata: {}, status: "sealed" });
    await store.createArtifact({ projectId: denied.id, recordType: "material", kind: "denied", ref: "material://denied", metadata: {}, status: "sealed" });
    await store.createArtifact({ projectId: foreign.id, recordType: "material", kind: "foreign", ref: "material://foreign", metadata: {}, status: "sealed" });
    await store.enqueueForemanTalk({ body: "allowed talk", metadata: { project_id: allowed.id } });
    await store.enqueueForemanTalk({ body: "denied talk", metadata: { project_id: denied.id } });
    const headers = { authorization: "Bearer scope-token", "x-mao-csrf": "scope-csrf", "content-type": "application/json" };

    const system = await app.fetch(new Request("http://remote.example/api/async/business-systems/shared-system", { headers }));
    expect(system.status).toBe(200);
    const systemBody = await system.json() as { projects: Array<{ id: string }>; artifacts: Array<{ ref: string }> };
    expect(systemBody.projects.map(({ id }) => id)).toEqual([allowed.id]);
    expect(systemBody.artifacts.map(({ ref }) => ref)).toEqual(["material://allowed"]);

    expect((await app.fetch(new Request(`http://remote.example/api/async/projects/${denied.id}/artifacts`, { headers }))).status).toBe(403);
    expect((await app.fetch(new Request(`http://remote.example/api/async/projects/${denied.id}/artifacts`, { method: "POST", headers, body: JSON.stringify({ kind: "x", ref: "material://x" }) }))).status).toBe(403);
    expect((await app.fetch(new Request("http://remote.example/api/async/business-systems/shared-system/runs", { method: "POST", headers, body: JSON.stringify({}) }))).status).toBe(403);
    expect((await app.fetch(new Request("http://remote.example/api/async/foreman/inbox", { headers }))).status).toBe(403);
    expect((await app.fetch(new Request("http://remote.example/api/async/talk", { headers }))).status).toBe(200);
    expect((await app.fetch(new Request("http://remote.example/api/web/talk", { method: "POST", headers, body: JSON.stringify({ text: "viewer message", business_system_id: "shared-system" }) }))).status).toBe(403);
    const talk = await (await app.fetch(new Request("http://remote.example/api/async/talk", { headers }))).json() as { items: Array<{ body: string }> };
    expect(talk.items.map(({ body }) => body)).toEqual(["allowed talk"]);
    expect((await app.fetch(new Request("http://remote.example/api/web/harnesses/configure", { method: "POST", headers, body: JSON.stringify({ runtime: "codex", role: "operator", model: "fixture" }) }))).status).toBe(403);
    expect((await app.fetch(new Request("http://remote.example/api/async/secrets/requests", { method: "POST", headers, body: JSON.stringify({ project_id: denied.id, name: "DENIED" }) }))).status).toBe(403);
  } finally {
    await app.shutdown();
    rmSync(root, { recursive: true, force: true });
    if (previous.token === undefined) delete process.env.MAO_AUTH_TOKEN; else process.env.MAO_AUTH_TOKEN = previous.token;
    if (previous.csrf === undefined) delete process.env.MAO_CSRF_TOKEN; else process.env.MAO_CSRF_TOKEN = previous.csrf;
    if (previous.scopes === undefined) delete process.env.MAO_AUTH_SCOPES_JSON; else process.env.MAO_AUTH_SCOPES_JSON = previous.scopes;
  }
});

test("scoped async principals cannot cross project state or mutate with viewer role", async () => {
  const previous = { scopes: process.env.MAO_AUTH_SCOPES_JSON, csrf: process.env.MAO_CSRF_TOKEN };
  const root = mkdtempSync(join(tmpdir(), "mao-async-scope-"));
  process.env.MAO_AUTH_SCOPES_JSON = JSON.stringify({ viewer: { role: "viewer", projects: ["allowed-project"] } });
  process.env.MAO_CSRF_TOKEN = "scope-csrf";
  const app = createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", FACTORY_ROOT: root, MAO_SQLITE_DSN: "sqlite://:memory:" } });
  try {
    const store = await app.store;
    await store.createBusinessSystem({ id: "allowed-system", name: "Allowed" });
    await store.createBusinessSystem({ id: "denied-system", name: "Denied" });
    await store.createProject({ id: "allowed-project", businessSystemId: "allowed-system", name: "Allowed" });
    await store.createProject({ id: "denied-project", businessSystemId: "denied-system", name: "Denied" });
    const deniedRun = (await store.createBusinessRunResult({ businessSystemId: "denied-system" })).run;
    const headers = { authorization: "Bearer viewer", "x-mao-csrf": "scope-csrf", "content-type": "application/json" };
    expect((await app.fetch(new Request("http://remote.example/api/async/projects/denied-project", { headers }))).status).toBe(403);
    expect((await app.fetch(new Request("http://remote.example/api/async/projects/denied-project/artifacts", { headers }))).status).toBe(403);
    expect((await app.fetch(new Request("http://remote.example/api/async/secrets/requests", { method: "POST", headers, body: JSON.stringify({ project_id: "denied-project", name: "DENIED" }) }))).status).toBe(403);
    expect((await app.fetch(new Request(`http://remote.example/api/async/runs/${deniedRun.id}`, { headers }))).status).toBe(403);
    expect((await app.fetch(new Request("http://remote.example/api/async/foreman/inbox", { headers }))).status).toBe(403);
  } finally {
    await app.shutdown();
    rmSync(root, { recursive: true, force: true });
    if (previous.scopes === undefined) delete process.env.MAO_AUTH_SCOPES_JSON; else process.env.MAO_AUTH_SCOPES_JSON = previous.scopes;
    if (previous.csrf === undefined) delete process.env.MAO_CSRF_TOKEN; else process.env.MAO_CSRF_TOKEN = previous.csrf;
  }
});

test("project-only async principals cannot cross system resources", async () => {
  const previous = { scopes: process.env.MAO_AUTH_SCOPES_JSON, csrf: process.env.MAO_CSRF_TOKEN };
  const root = mkdtempSync(join(tmpdir(), "mao-async-resource-scope-"));
  process.env.MAO_AUTH_SCOPES_JSON = JSON.stringify({ operator: { role: "operator", projects: ["allowed-project"] } });
  process.env.MAO_CSRF_TOKEN = "scope-csrf";
  const app = createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", FACTORY_ROOT: root, MAO_SQLITE_DSN: "sqlite://:memory:" } });
  try {
    const store = await app.store;
    await store.createBusinessSystem({ id: "shared-system", name: "Shared" });
    await store.createBusinessSystem({ id: "other-system", name: "Other" });
    const allowed = await store.createProject({ id: "allowed-project", businessSystemId: "shared-system", name: "Allowed" });
    const denied = await store.createProject({ id: "denied-project", businessSystemId: "shared-system", name: "Denied" });
    await store.createProject({ id: "foreign-project", businessSystemId: "other-system", name: "Foreign" });
    await store.createBusinessUnit({ id: "denied-unit", businessSystemId: "shared-system", projectId: denied.id, kind: "operator", name: "Denied", status: "ready", metadata: {} });
    const hiddenRun = (await store.createBusinessRunResult({ businessSystemId: "shared-system" })).run;
    await store.createBusinessUnit({ id: "allowed-unit", businessSystemId: "shared-system", projectId: allowed.id, kind: "operator", name: "Allowed", status: "ready", metadata: {} });
    await store.updateBusinessSystemMetadata("shared-system", { graph: { nodes: [{ id: "allowed-unit", type: "operator" }, { id: "denied-unit", type: "operator" }], edges: [] } });
    await store.createBusinessConversion({ businessSystemId: "shared-system", kind: "allowed", summary: "Allowed", status: "planned", inputs: [], outputs: [], metadata: { project_id: allowed.id } });
    await store.createBusinessConversion({ businessSystemId: "shared-system", kind: "denied", summary: "Denied", status: "planned", inputs: [], outputs: [], metadata: { project_id: denied.id } });
    const now = store.timestamp();
    await store.createIngressRoute({ businessSystemId: "shared-system", projectId: allowed.id, route: "allowed-ingress", sourceKind: "external", authKind: "bearer", secretRef: "vault://allowed", bodyLimit: 1024, rateLimit: 10, replayWindowSeconds: 60, enabled: true });
    await store.createIngressRoute({ businessSystemId: "shared-system", projectId: denied.id, route: "denied-ingress", sourceKind: "external", authKind: "bearer", secretRef: "vault://denied", bodyLimit: 1024, rateLimit: 10, replayWindowSeconds: 60, enabled: true });
    await store.createImprovement({ businessSystemId: "shared-system", projectId: allowed.id, feedback: "allowed" });
    await store.createImprovement({ businessSystemId: "shared-system", projectId: denied.id, feedback: "denied" });
    await store.createSecretRequest({ projectId: allowed.id, name: "ALLOWED", vaultRef: "vault://allowed" });
    await store.createSecretRequest({ projectId: denied.id, name: "DENIED", vaultRef: "vault://denied" });
    await store.enqueueForemanTalk({ body: "allowed inbox", metadata: { project_id: allowed.id, business_system_id: "shared-system" } });
    await store.enqueueForemanTalk({ body: "denied inbox", metadata: { project_id: denied.id, business_system_id: "shared-system" } });
    await store.recordOperatorSignalAndWake({ run_id: hiddenRun.id, unit_run_id: "denied-unit-run", unit_id: "denied-unit", business_system_id: "shared-system", project_id: denied.id, summary: "denied signal" });
    await store.appendEvent("system-only.secret", { business_system_id: "shared-system", marker: "system-only" });
    await store.ensureDeliverySchema();
    await store.createDeliveryWebhook({ id: "allowed-delivery", businessSystemId: "shared-system", projectId: allowed.id, targetUrl: "https://example.com/allowed", eventTypes: JSON.stringify(["run.created"]), secretRef: "vault://allowed", authKind: "bearer", enabled: true, maxAttempts: 3, backoffSeconds: 1, timeoutSeconds: 5, createdAt: now, updatedAt: now });
    await store.createDeliveryWebhook({ id: "denied-delivery", businessSystemId: "shared-system", projectId: denied.id, targetUrl: "https://example.com/denied", eventTypes: JSON.stringify(["run.created"]), secretRef: "vault://denied", authKind: "bearer", enabled: true, maxAttempts: 3, backoffSeconds: 1, timeoutSeconds: 5, createdAt: now, updatedAt: now });
    const headers = { authorization: "Bearer operator", "x-mao-csrf": "scope-csrf", "content-type": "application/json" };
    const json = async (path: string, init: RequestInit = {}) => { const result = await app.fetch(new Request(`http://remote.example${path}`, { headers, ...init })); return { status: result.status, body: await result.json() as any }; };
    expect((await json("/api/async/business-systems")).body.items.map((item: any) => item.id)).toEqual(["shared-system"]);
    expect((await json("/api/async/business-systems/shared-system")).body.projects.map((item: any) => item.id)).toEqual([allowed.id]);
    expect((await json("/api/async/business-systems/shared-system")).body.units.map((item: any) => item.id)).toEqual(["allowed-unit"]);
    expect((await json("/api/async/business-systems/shared-system")).body.runs.map((item: any) => item.id)).not.toContain(hiddenRun.id);
    expect((await json("/api/async/business-systems/shared-system/units")).body.items.map((item: any) => item.id)).toEqual(["allowed-unit"]);
    expect((await json("/api/async/business-systems/shared-system/graph")).body.nodes.map((item: any) => item.id)).toEqual(["allowed-unit"]);
    expect((await json("/api/async/business-systems/shared-system/runs")).body.items.map((item: any) => item.id)).not.toContain(hiddenRun.id);
    expect((await json("/api/async/events")).body.items.every((item: any) => JSON.stringify(item).indexOf(hiddenRun.id) === -1)).toBe(true);
    expect((await json("/api/web/logs")).body.every((item: any) => JSON.stringify(item).indexOf(hiddenRun.id) === -1)).toBe(true);
    expect((await json(`/api/async/runs/${hiddenRun.id}`)).status).toBe(403);
    expect((await json("/api/async/business-systems/shared-system/conversions")).body.items.map((item: any) => item.kind)).toEqual(["allowed"]);
    expect((await json("/api/async/business-systems/shared-system/ingress")).body.items.map((item: any) => item.route)).toEqual(["allowed-ingress"]);
    expect((await json("/api/async/business-systems/shared-system/ingress/requests")).body.items).toEqual([]);
    expect((await json("/api/async/business-systems/shared-system/delivery-webhooks")).body.items.map((item: any) => item.id)).toEqual(["allowed-delivery"]);
    expect((await json("/api/async/business-systems/shared-system/improvements")).body.items.every((item: any) => item.projectId === allowed.id)).toBe(true);
    expect((await json("/api/async/secrets")).body.items.map((item: any) => item.projectId)).toEqual([allowed.id]);
    expect((await json("/api/web/assets/page")).body.items.every((item: any) => item.ref !== "material://denied")).toBe(true);
    expect((await json("/api/async/events")).body.items.some((item: any) => item.type === "system-only.secret")).toBe(false);
    expect((await json("/api/web/logs")).body.some((item: any) => item.kind === "system-only.secret")).toBe(false);
    const bootstrap = (await json("/api/web/bootstrap")).body;
    expect(bootstrap.operator_signals.every((item: any) => item.projectId === allowed.id)).toBe(true);
    expect(bootstrap.foremanTurns.every((item: any) => item.text !== "denied inbox")).toBe(true);
    expect(bootstrap.assets.every((item: any) => item.ref !== "material://denied")).toBe(true);
    expect(bootstrap.logs.some((item: any) => item.kind === "system-only.secret")).toBe(false);
    expect((await json("/api/async/business-systems/shared-system/runtime/revisions")).status).toBe(403);
    expect((await json("/api/async/business-systems/shared-system/runtime/controls")).status).toBe(403);
    expect((await json("/api/async/business-systems/shared-system", { method: "PATCH", body: JSON.stringify({ name: "changed" }) })).status).toBe(403);
    expect((await json("/api/async/business-systems/shared-system/graph", { method: "POST", body: JSON.stringify({ nodes: [], edges: [] }) })).status).toBe(403);
    expect((await json("/api/async/business-systems/shared-system/runs", { method: "POST", body: JSON.stringify({}) })).status).toBe(403);
    expect((await json("/api/async/business-systems/shared-system/conversions", { method: "POST", body: JSON.stringify({ kind: "x", summary: "x" }) })).status).toBe(403);
    expect((await json("/api/async/business-systems/shared-system/units", { method: "POST", body: JSON.stringify({ id: "global-unit", kind: "machine", name: "Global" }) })).status).toBe(403);
    expect((await json("/api/async/projects/intake", { method: "POST", body: JSON.stringify({ name: "New project", business_system_id: "shared-system" }) })).status).toBe(403);
    expect((await json("/api/web/talk", { method: "POST", body: JSON.stringify({ text: "system message", business_system_id: "shared-system" }) })).status).toBe(403);
    expect((await json("/api/async/talk", { method: "POST", body: JSON.stringify({ body: "unscoped message" }) })).status).toBe(403);
  } finally {
    await app.shutdown();
    rmSync(root, { recursive: true, force: true });
    if (previous.scopes === undefined) delete process.env.MAO_AUTH_SCOPES_JSON; else process.env.MAO_AUTH_SCOPES_JSON = previous.scopes;
    if (previous.csrf === undefined) delete process.env.MAO_CSRF_TOKEN; else process.env.MAO_CSRF_TOKEN = previous.csrf;
  }
});
