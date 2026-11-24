import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createAsyncApp } from "../src/async-server";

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
