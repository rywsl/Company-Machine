import { expect, test } from "bun:test";
import { createApp } from "../src/server";

test("scoped legacy secret governance protects persisted deployment references", async () => {
  const previous = { scopes: process.env.MAO_AUTH_SCOPES_JSON, csrf: process.env.MAO_CSRF_TOKEN };
  const projectId = "legacy-vault-scope";
  process.env.MAO_AUTH_SCOPES_JSON = JSON.stringify({ "fixture-foreman": { role: "foreman", projects: [projectId] } });
  process.env.MAO_CSRF_TOKEN = "legacy-vault-csrf";
  const writes: string[] = [];
  const app = createApp({ dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false, vault: {
    put(ref) { writes.push(ref); },
    delete(ref) { writes.push(ref); return true; },
    get() { return undefined; },
    has() { return false; },
    refs() { return []; },
  } });
  try {
    const system = app.store.createBusinessSystem({ name: "Legacy vault fixture" });
    app.store.createIntake({ business_system_id: system.id, name: "Legacy vault project" }, { projectId, sourceIds: [] });
    const historical = app.store.createSecretRequest({ projectId, name: "HISTORICAL", vaultRef: "vault://shadow/fixture", metadata: { kind: "source-tool" } });
    const headers = { authorization: "Bearer fixture-foreman", "x-mao-csrf": "legacy-vault-csrf", "content-type": "application/json" };
    for (const action of ["value", "ready", "deny", "revoke", "rotate"]) {
      const response = await app.fetch(new Request("http://localhost/api/v1/secrets/requests/" + historical.id + "/" + action, {
        method: "POST", headers, body: JSON.stringify({ project_id: projectId, value: "synthetic" }),
      }));
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ code: "FORBIDDEN_SECRET_NAMESPACE" });
    }
    expect(writes).toEqual([]);
    expect(app.store.getSecretRequest(historical.id)?.status).toBe("requested");
  } finally {
    app.stop();
    if (previous.scopes === undefined) delete process.env.MAO_AUTH_SCOPES_JSON; else process.env.MAO_AUTH_SCOPES_JSON = previous.scopes;
    if (previous.csrf === undefined) delete process.env.MAO_CSRF_TOKEN; else process.env.MAO_CSRF_TOKEN = previous.csrf;
  }
});

test("scoped credentials cannot cross business systems or mutate global control", async () => {
  const previous = {
    token: process.env.MAO_AUTH_TOKEN,
    scopes: process.env.MAO_AUTH_SCOPES_JSON,
    csrf: process.env.MAO_CSRF_TOKEN,
  };
  process.env.MAO_AUTH_TOKEN = "scope-token";
  process.env.MAO_AUTH_SCOPES_JSON = JSON.stringify({
    "scope-token": { role: "operator", business_systems: ["allowed-system"], projects: ["allowed-project"] },
  });
  process.env.MAO_CSRF_TOKEN = "scope-csrf";
  const app = createApp({ dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false });
  try {
    const allowed = app.store.createBusinessSystem({ id: "allowed-system", name: "Allowed" });
    const denied = app.store.createBusinessSystem({ id: "denied-system", name: "Denied" });
    const allowedProject = app.store.createIntake({ business_system_id: allowed.id, name: "Allowed project" }, { projectId: "allowed-project", sourceIds: [] });
    const deniedProject = app.store.createIntake({ business_system_id: denied.id, name: "Denied project" }, { projectId: "denied-project", sourceIds: [] });
    const headers = { authorization: "Bearer scope-token", "x-mao-csrf": "scope-csrf", "content-type": "application/json" };
    expect((await app.fetch(new Request(`http://localhost/api/v1/business-systems/${allowed.id}`, { headers }))).status).toBe(200);
    expect((await app.fetch(new Request(`http://localhost/api/v1/business-systems/${denied.id}`, { headers }))).status).toBe(403);
    expect((await app.fetch(new Request(`http://localhost/api/v1/projects/${deniedProject.id}/artifacts`, { headers }))).status).toBe(403);
    expect((await app.fetch(new Request(`http://localhost/api/v1/business-systems/${allowed.id}/graph`, {
      method: "POST", headers, body: JSON.stringify({ graph: { nodes: [], edges: [] } }),
    }))).status).toBe(403);
    expect((await app.fetch(new Request(`http://localhost/api/v1/business-systems/${allowed.id}/runs`, {
      method: "POST", headers, body: JSON.stringify({ dispatch: false }),
    }))).status).toBe(201);
    expect((await app.fetch(new Request("http://localhost/api/v1/secrets/requests", {
      method: "POST", headers, body: JSON.stringify({ project_id: allowedProject.id, name: "ALLOWED_KEY" }),
    }))).status).toBe(403);
    expect((await app.fetch(new Request("http://localhost/api/web/harnesses/configure", {
      method: "POST", headers, body: JSON.stringify({ runtime: "codex", role: "operator", model: "fixture" }),
    }))).status).toBe(403);
    const deniedSecret = app.store.createSecretRequest({ projectId: deniedProject.id, name: "DENIED_KEY", vaultRef: "vault://denied" });
    expect((await app.fetch(new Request(`http://localhost/api/v1/secrets/requests/${deniedSecret.id}/audit`, { headers }))).status).toBe(403);
    expect((await app.fetch(new Request("http://localhost/api/web/secrets", { headers }))).status).toBe(403);
    expect((await app.fetch(new Request("http://localhost/api/web/harnesses", { headers }))).status).toBe(403);
    process.env.MAO_AUTH_SCOPES_JSON = JSON.stringify({
      "scope-token": { role: "viewer", business_systems: [allowed.id], projects: [allowedProject.id] },
    });
    const bootstrap = await app.fetch(new Request("http://localhost/api/web/bootstrap", { headers }));
    expect(bootstrap.status).toBe(200);
    const bootstrapBody = await bootstrap.json() as { graph: { factory: { nodes: Array<{ id: string }> } }; talk: Array<{ body?: string }> };
    expect(bootstrapBody.graph.factory.nodes.map(({ id }) => id)).toEqual([allowed.id]);
    expect(bootstrapBody.talk).toEqual([]);
    expect((await app.fetch(new Request(`http://localhost/api/v1/business-systems/${allowed.id}/runs`, {
      method: "POST", headers, body: JSON.stringify({ dispatch: false }),
    }))).status).toBe(403);
    app.store.addArtifact({ projectId: allowedProject.id, recordType: "material", kind: "allowed", ref: "material://allowed", metadata: {}, status: "sealed" });
    app.store.addArtifact({ projectId: deniedProject.id, recordType: "material", kind: "denied", ref: "material://denied", metadata: {}, status: "sealed" });
    process.env.MAO_AUTH_SCOPES_JSON = JSON.stringify({
      "scope-token": { role: "viewer", projects: [allowedProject.id] },
    });
    const projectAssets = await app.fetch(new Request("http://localhost/api/web/assets", { headers: { authorization: "Bearer scope-token" } }));
    expect(projectAssets.status).toBe(200);
    const projectAssetBody = await projectAssets.json() as Array<{ ref: string }>;
    expect(projectAssetBody.map(({ ref }) => ref)).toEqual(["material://allowed"]);
    expect((await app.fetch(new Request(`http://localhost/api/web/graph?scope=workarea&workarea=${allowed.id}`, { headers: { authorization: "Bearer scope-token" } }))).status).toBe(403);
    const missingCsrf = { authorization: "Bearer scope-token", "content-type": "application/json" };
    expect((await app.fetch(new Request(`http://localhost/api/v1/business-systems/${allowed.id}/graph`, {
      method: "POST", headers: missingCsrf, body: JSON.stringify({ graph: { nodes: [], edges: [] } }),
    }))).status).toBe(401);
    expect(allowedProject.id).toBe("allowed-project");
  } finally {
    app.stop();
    if (previous.token === undefined) delete process.env.MAO_AUTH_TOKEN; else process.env.MAO_AUTH_TOKEN = previous.token;
    if (previous.scopes === undefined) delete process.env.MAO_AUTH_SCOPES_JSON; else process.env.MAO_AUTH_SCOPES_JSON = previous.scopes;
    if (previous.csrf === undefined) delete process.env.MAO_CSRF_TOKEN; else process.env.MAO_CSRF_TOKEN = previous.csrf;
  }
});

test("local ingress and Webhook writes require the owning system and the appropriate role", async () => {
  const previous = { scopes: process.env.MAO_AUTH_SCOPES_JSON, csrf: process.env.MAO_CSRF_TOKEN };
  const app = createApp({ dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false, vault: {
    put() {}, delete() { return false; }, has() { return false; }, refs() { return []; },
    get(ref) { return ref === "vault://fixture/ingress" ? "scope-fixture" : undefined; },
  } });
  try {
    const { store } = app;
    const owner = store.createBusinessSystem({ name: "Owned" });
    const other = store.createBusinessSystem({ name: "Other" });
    const project = store.createIntake({ business_system_id: owner.id, name: "Orders", skip_default_units: true });
    store.createBusinessUnit({ id: "intake", businessSystemId: owner.id, projectId: project.id, kind: "operator", name: "Intake", status: "ready", metadata: {} });
    process.env.MAO_AUTH_SCOPES_JSON = JSON.stringify({
      foreman: { role: "foreman", business_systems: [owner.id] },
      operator: { role: "operator", business_systems: [owner.id] },
      viewer: { role: "viewer", business_systems: [owner.id] },
      foreign: { role: "foreman", business_systems: [other.id] },
      projectOnly: { role: "foreman", projects: [project.id] },
      admin: { role: "admin" },
    });
    process.env.MAO_CSRF_TOKEN = "local-scope-csrf";
    const call = async (token: string, method: string, path: string, body?: object) =>
      app.fetch(new Request("http://localhost/api/v1/" + path, {
        method, headers: { authorization: "Bearer " + token, "x-mao-csrf": "local-scope-csrf", "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      }));
    const checkDenied = async (method: string, path: string, body?: object, allowOperator = false) => {
      const count = store.eventsAfter().length;
      for (const token of ["foreign", "projectOnly", "viewer", ...(allowOperator ? [] : ["operator"])]) {
        const response = await call(token, method, path, body);
        expect(response.status).toBe(403);
        expect(await response.json()).toMatchObject({ code: token === "foreign" || token === "projectOnly" ? "FORBIDDEN_SCOPE" : "FORBIDDEN_ROLE" });
      }
      expect(store.eventsAfter()).toHaveLength(count);
    };
    const base = "business-systems/" + owner.id;
    const routeInput = { project_id: project.id, route: "orders", secret_ref: "vault://fixture/ingress" };
    await checkDenied("POST", base + "/ingress", routeInput);
    expect(app.ingress.listRoutes(owner.id)).toHaveLength(0);
    const created = await call("foreman", "POST", base + "/ingress", routeInput);
    expect(created.status).toBe(201);
    const route = await created.json() as { id: string };
    const intake = await app.fetch(new Request("http://localhost/api/v1/in/orders", {
      method: "POST", headers: { authorization: "Bearer scope-fixture", "content-type": "application/json", "content-length": "2" }, body: "{}",
    }));
    expect(intake.status).toBe(202);
    const receipt = await intake.json() as { request_id: string; run_id: string };
    const routePath = "ingress/routes/" + route.id;
    await checkDenied("PATCH", routePath, { enabled: false, business_system_id: other.id });
    expect(app.ingress.getRoute(route.id)?.enabled).toBe(true);
    expect((await call("foreman", "PATCH", routePath, { enabled: false })).status).toBe(200);
    expect(app.ingress.getRoute(route.id)?.enabled).toBe(false);

    const run = store.getBusinessRun(receipt.run_id)!;
    const inbox = "ingress/" + receipt.request_id;
    await checkDenied("POST", inbox + "/cancel");
    expect(store.getBusinessRun(run.id)?.status).toBe("queued");
    expect((await call("foreman", "POST", inbox + "/cancel")).status).toBe(200);
    expect(store.getBusinessRun(run.id)?.status).toBe("cancelled");
    await checkDenied("POST", inbox + "/retry");
    expect(store.getBusinessRun(run.id)?.status).toBe("cancelled");
    expect((await call("foreman", "POST", inbox + "/retry")).status).toBe(200);
    expect(store.getBusinessRun(run.id)?.status).toBe("queued");

    const hookInput = { project_id: project.id, target_url: "https://local.invalid/notify",
      event_types: ["run.created"], secret_ref: "vault://fixture/delivery", enabled: false };
    await checkDenied("POST", base + "/delivery-webhooks", hookInput);
    expect(app.deliveries.list(owner.id)).toHaveLength(0);
    const hook = await call("foreman", "POST", base + "/delivery-webhooks", hookInput);
    expect(hook.status).toBe(201);
    const { id } = await hook.json() as { id: string };
    const subscription = "delivery-webhooks/" + id;
    await checkDenied("PATCH", subscription, { max_attempts: 7, business_system_id: other.id });
    expect(app.deliveries.get(id)?.maxAttempts).toBe(5);
    expect((await call("foreman", "PATCH", subscription, { max_attempts: 7 })).status).toBe(200);
    expect(app.deliveries.get(id)?.maxAttempts).toBe(7);

    // Keep the subscription disabled throughout. No HTTP request can leave this fixture.
    const event = store.appendEvent("business-run.created", { businessSystemId: owner.id, runId: run.id });
    const delivery = store.uuid();
    expect(store.createDelivery({ id: delivery, subscriptionId: id, eventId: event.id,
      eventType: "run.created", payload: "{}", createdAt: event.createdAt, updatedAt: event.createdAt })).toBe(true);
    store.db.query("UPDATE deliveries SET status='failed' WHERE id=?").run(delivery);
    const path = "deliveries/" + delivery;
    expect((await call("viewer", "GET", path)).status).toBe(200);
    await checkDenied("POST", path + "/retry", undefined, true);
    expect(app.deliveries.getDelivery(delivery)?.status).toBe("failed");
    expect((await call("operator", "POST", path + "/retry")).status).toBe(202);
    expect(app.deliveries.getDelivery(delivery)?.status).toBe("queued");
    await checkDenied("POST", path + "/cancel", undefined, true);
    expect(app.deliveries.getDelivery(delivery)?.status).toBe("queued");
    expect((await call("foreman", "POST", path + "/cancel")).status).toBe(200);
    expect(app.deliveries.getDelivery(delivery)?.status).toBe("cancelled");
    await checkDenied("DELETE", subscription);
    expect(app.deliveries.get(id)).toBeDefined();
    expect((await call("admin", "DELETE", subscription)).status).toBe(200);
    expect(app.deliveries.get(id)).toBeUndefined();
  } finally {
    if (previous.scopes === undefined) delete process.env.MAO_AUTH_SCOPES_JSON; else process.env.MAO_AUTH_SCOPES_JSON = previous.scopes;
    if (previous.csrf === undefined) delete process.env.MAO_CSRF_TOKEN; else process.env.MAO_CSRF_TOKEN = previous.csrf;
    await app.shutdown();
  }
});

test("scoped SSE filters foreign events and redacts event payloads", async () => {
  const previous = { scopes: process.env.MAO_AUTH_SCOPES_JSON, csrf: process.env.MAO_CSRF_TOKEN };
  process.env.MAO_AUTH_SCOPES_JSON = JSON.stringify({ viewer: { role: "viewer", business_systems: ["allowed"] } });
  process.env.MAO_CSRF_TOKEN = "csrf";
  const app = createApp({ dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false });
  try {
    app.store.createBusinessSystem({ id: "allowed", name: "Allowed" });
    app.store.createBusinessSystem({ id: "denied", name: "Denied" });
    app.events.publish("business-system.created", { id: "denied", secret: "hidden" });
    app.events.publish("business-system.created", { id: "allowed", api_key: "visible only as redacted" });
    const response = await app.fetch(new Request("http://localhost/api/v1/events", { headers: { authorization: "Bearer viewer" } }));
    expect(response.status).toBe(200);
    const reader = response.body!.getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toBe(": connected\n\n");
    const first = await reader.read();
    await reader.cancel();
    const text = new TextDecoder().decode(first.value);
    expect(text).toContain('"id":"allowed"');
    expect(text).toContain("[REDACTED]");
    expect(text).not.toContain("denied");
    expect(text).not.toContain("hidden");
  } finally {
    app.stop();
    if (previous.scopes === undefined) delete process.env.MAO_AUTH_SCOPES_JSON; else process.env.MAO_AUTH_SCOPES_JSON = previous.scopes;
    if (previous.csrf === undefined) delete process.env.MAO_CSRF_TOKEN; else process.env.MAO_CSRF_TOKEN = previous.csrf;
  }
});

test("scoped Foreman talk requires and enforces a business context", async () => {
  const previous = { scopes: process.env.MAO_AUTH_SCOPES_JSON, csrf: process.env.MAO_CSRF_TOKEN };
  process.env.MAO_AUTH_SCOPES_JSON = JSON.stringify({ foreman: { role: "foreman", business_systems: ["allowed"] } });
  process.env.MAO_CSRF_TOKEN = "csrf";
  const app = createApp({ dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false });
  try {
    app.store.createBusinessSystem({ id: "allowed", name: "Allowed" });
    app.store.createBusinessSystem({ id: "denied", name: "Denied" });
    const headers = { authorization: "Bearer foreman", "x-mao-csrf": "csrf", "content-type": "application/json" };
    const missing = await app.fetch(new Request("http://localhost/api/web/talk", { method: "POST", headers, body: JSON.stringify({ text: "missing scope" }) }));
    expect(missing.status).toBe(400);
    const accepted = await app.fetch(new Request("http://localhost/api/web/talk", { method: "POST", headers, body: JSON.stringify({ text: "allowed scope", business_system_id: "allowed" }) }));
    expect(accepted.status).toBe(201);
    const foreign = await app.fetch(new Request("http://localhost/api/web/talk", { method: "POST", headers, body: JSON.stringify({ text: "foreign scope", business_system_id: "denied" }) }));
    expect(foreign.status).toBe(403);
    const visibleTalk = await app.fetch(new Request("http://localhost/api/web/talk", { headers }));
    expect(visibleTalk.status).toBe(200);
    const visibleTalkBody = await visibleTalk.json() as Array<{ body?: string }>;
    expect(visibleTalkBody.some(({ body }) => body === "allowed scope")).toBe(true);
    expect(visibleTalkBody.some(({ body }) => body === "foreign scope")).toBe(false);
  } finally {
    app.stop();
    if (previous.scopes === undefined) delete process.env.MAO_AUTH_SCOPES_JSON; else process.env.MAO_AUTH_SCOPES_JSON = previous.scopes;
    if (previous.csrf === undefined) delete process.env.MAO_CSRF_TOKEN; else process.env.MAO_CSRF_TOKEN = previous.csrf;
  }
});
