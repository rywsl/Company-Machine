import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { mkdtempSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { createApp } from "../src/server";
import { createAsyncApp } from "../src/async-server";
import { AsyncIngressService } from "../src/ingress";
import { FakeClock } from "../src/legacy/foundation";

test("ingress rate limits survive concurrent publication and restart without charging identical retries", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-rate-"));
  const clock = new FakeClock();
  const open = () => createApp({ storageRoot: root, dbPath: join(root, "state.db"), legacyPath: ":memory:", dispatchWork: false, clock });
  let app = open();
  try {
    const system = app.store.createBusinessSystem({ name: "intake" });
    const project = app.store.createIntake({ name: "orders", business_system_id: system.id });
    const secretRef = "vault://test/orders";
    await app.storage.secret.put(secretRef, "fixture");
    app.ingress.createRoute({ businessSystemId: system.id, projectId: project.id, route: "orders", sourceKind: "order",
      authKind: "bearer", secretRef, bodyLimit: 128, rateLimit: 1, replayWindowSeconds: 300, enabled: true });
    const send = (key: string, body = "{}") => app.fetch(new Request("http://localhost/api/v1/in/orders", {
      method: "POST", body, headers: { "content-length": String(body.length), "content-type": "application/json",
        authorization: "Bearer fixture", "idempotency-key": key, "x-mao-nonce": key },
    }));
    const keys = ["first", "second", "third"];
    const statuses = (await Promise.all(keys.map(key => send(key)))).map(r => r.status);
    const accepted = keys[statuses.indexOf(202)];
    const rejected = keys[statuses.indexOf(429)];
    expect([...statuses].sort()).toEqual([202, 429, 429]);
    expect(app.store.listBusinessRuns(system.id)).toHaveLength(1);
    await app.shutdown();
    app = open();
    expect((await send(accepted)).status).toBe(200);
    expect((await send(accepted, '{"n":1}')).status).toBe(409);
    expect((await send(rejected)).status).toBe(429);
    clock.advance(60);
    expect((await send(rejected)).status).toBe(202);
    expect(app.store.listBusinessRuns(system.id)).toHaveLength(2);
  } finally {
    await app.shutdown();
    await rm(root, { recursive: true, force: true });
  }
});

test("async ingress compares the body digest both before upload and under the route lock", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-digest-"));
  const app = createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", FACTORY_ROOT: root, MAO_SQLITE_DSN: "sqlite://:memory:" }, dispatchers: {} });
  try {
    const store = await app.store;
    const system = await store.createBusinessSystem({ name: "intake" });
    const project = await store.createProject({ businessSystemId: system.id, name: "orders" });
    const secretRef = "vault://test/orders";
    await app.storage.secret.put(secretRef, "fixture");
    await store.createIngressRoute({ businessSystemId: system.id, projectId: project.id, route: "orders", sourceKind: "order",
      authKind: "bearer", secretRef, bodyLimit: 128, rateLimit: 1, replayWindowSeconds: 300, enabled: true });
    const send = (body: string, key = "order") => app.fetch(new Request("http://localhost/api/v1/in/orders", {
      method: "POST", body, headers: { "content-length": String(body.length), "content-type": "application/json",
        authorization: "Bearer fixture", "idempotency-key": key },
    }));
    const accept = store.acceptIngressRequest.bind(store);
    let both!: () => void;
    const ready = new Promise<void>(resolve => { both = resolve; });
    let calls = 0;
    store.acceptIngressRequest = async (...args) => {
      if (++calls === 2) both();
      await ready;
      return accept(...args);
    };
    const bodies = ['{"amount":10}', '{"amount":99}'];
    const statuses = (await Promise.all(bodies.map(body => send(body)))).map(r => r.status);
    expect([...statuses].sort()).toEqual([202, 409]);
    expect((await send(bodies[statuses.indexOf(202)])).status).toBe(200);
    expect((await send(bodies[statuses.indexOf(409)])).status).toBe(409);
    expect((await send("{}", "another")).status).toBe(429);
    expect(await store.listBusinessRuns(system.id)).toHaveLength(1);
    expect(await store.listArtifacts(project.id)).toHaveLength(1);
  } finally {
    await app.shutdown();
    await rm(root, { recursive: true, force: true });
  }
});

async function withLocalIngress(check: (fixture: {
  app: ReturnType<typeof createApp>; systemId: string; projectId: string;
  send: (route: string, key: string, body?: string, binary?: boolean) => Promise<Response>;
  control: (id: string, action: string) => Promise<Response>;
}) => Promise<void>) {
  const root = mkdtempSync(join(tmpdir(), "mao-ingress-local-"));
  const app = createApp({ storageRoot: root, dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false });
  try {
    const system = app.store.createBusinessSystem({ name: "Intake" });
    const project = app.store.createIntake({ business_system_id: system.id, name: "Orders", skip_default_units: true });
    app.store.createBusinessUnit({ id: "intake", businessSystemId: system.id, projectId: project.id, kind: "operator", name: "Process", status: "ready", metadata: {} });
    const secretRef = "vault://test/local-ingress";
    await app.storage.secret.put(secretRef, "test-local-ingress");
    for (const route of ["first", "second"]) app.ingress.createRoute({
      businessSystemId: system.id, projectId: project.id, route, sourceKind: "external.event",
      authKind: "bearer", secretRef, bodyLimit: 1024, rateLimit: 40, replayWindowSeconds: 300, enabled: true,
    });
    const send = async (route: string, key: string, body = "{}", binary = false) => app.fetch(new Request("http://localhost/api/v1/in/" + route, {
      method: "POST", body, headers: { "content-type": binary ? "application/octet-stream" : "application/json",
        "content-length": String(Buffer.byteLength(body)), authorization: "Bearer test-local-ingress",
        "idempotency-key": key, "x-event-id": "event-" + key, "x-mao-nonce": "nonce-" + key },
    }));
    const control = async (id: string, action: string) => app.fetch(new Request("http://localhost/api/v1/ingress/" + id + "/" + action, { method: "POST" }));
    await check({ app, systemId: system.id, projectId: project.id, send, control });
  } finally {
    await app.shutdown();
    await rm(root, { recursive: true, force: true });
  }
}

type Receipt = { request_id: string; material_ref: string; run_id: string };

test("local ingress keeps JSON in the material and out of persisted and live event data", () =>
  withLocalIngress(async ({ app, systemId, projectId, send }) => {
    const marker = "private-order-note-4301";
    const received: unknown[] = [];
    const unsubscribe = app.events.subscribe(event => received.push(event));
    const response = await send("first", "order", JSON.stringify({ note: marker }));
    unsubscribe();
    expect(response.status).toBe(202);
    const receipt = await response.json() as Receipt;
    const [material] = app.store.listBusinessSystemArtifacts(systemId);
    expect(material.metadata.payload).toEqual({ note: marker });
    const events = app.store.eventsAfter();
    expect(events.find(event => event.type === "material.created")?.data).toMatchObject({
      artifactId: material.id, businessSystemId: systemId, projectId, ingress_request_id: receipt.request_id,
      material_refs: [receipt.material_ref], file_refs: [],
    });
    expect(JSON.stringify(received)).toContain(receipt.material_ref);
    for (const items of [events, received, receipt]) expect(JSON.stringify(items)).not.toContain(marker);
  }));

test("local ingress scopes run and event identity to the route and preserves actual status on duplicate", () =>
  withLocalIngress(async ({ app, systemId, send }) => {
    for (const route of ["first", "second"]) {
      const body = JSON.stringify({ source: route });
      const first = await send(route, "order-1", body);
      expect(first.status).toBe(202);
      const receipt = await first.json() as Receipt;
      const [unit] = app.store.listUnitRuns(receipt.run_id);
      expect(unit.inputs).toEqual([receipt.material_ref]);
      app.store.completeUnitRun(unit.id, "completed");
      const repeat = await send(route, "order-1", body);
      expect(repeat.status).toBe(200);
      expect(await repeat.json()).toMatchObject({ ...receipt, duplicate: true, status: "completed" });
      expect(app.ingress.get(receipt.request_id)?.status).toBe("completed");
    }
    expect(app.store.listBusinessRuns(systemId)).toHaveLength(2);
    expect(app.ingress.list(systemId).map(row => row.status)).toEqual(["completed", "completed"]);
    expect(app.store.listBusinessSystemArtifacts(systemId)).toHaveLength(2);
    expect((await send("first", "order-1", '{"source":"changed"}')).status).toBe(409);
  }));

test("local ingress retries a failed blob or SQL publication without consuming the nonce or emitting partial results", () =>
  withLocalIngress(async ({ app, systemId, send }) => {
    const put = app.storage.blob.put.bind(app.storage.blob);
    const createRun = app.store.createBusinessRun.bind(app.store);
    const sendBytes = () => send("first", "original", "raw-bytes", true);
    app.storage.blob.put = async () => { throw new Error("fixture blob unavailable"); };
    expect((await sendBytes()).status).toBe(500);
    app.storage.blob.put = put;
    app.store.createBusinessRun = () => { throw new Error("fixture SQL unavailable"); };
    expect((await sendBytes()).status).toBe(500);
    expect(app.ingress.list(systemId)).toHaveLength(0);
    expect(app.store.listBusinessSystemArtifacts(systemId)).toHaveLength(0);
    expect(app.store.eventsAfter().some(event => event.type === "material.created")).toBe(false);
    app.store.createBusinessRun = createRun;
    const responses = await Promise.all([sendBytes(), sendBytes()]);
    expect(responses.map(r => r.status).sort()).toEqual([200, 202]);
    const receipts = await Promise.all(responses.map(r => r.json() as Promise<Receipt>));
    expect(receipts[0].run_id).toBeTruthy();
    expect(receipts[0].run_id).toBe(receipts[1].run_id);
    expect(receipts[0].material_ref).toBe(receipts[1].material_ref);
    expect(app.store.listBusinessRuns(systemId)).toHaveLength(1);
    expect(app.store.listBusinessSystemArtifacts(systemId)).toHaveLength(1);
    expect(app.store.eventsAfter().filter(event => event.type === "material.created")).toHaveLength(1);
  }));

test("local ingress repairs a pre-migration interrupted publication on an identical resend", () =>
  withLocalIngress(async ({ app, systemId, projectId, send }) => {
    const route = app.store.getIngressRouteByPath("first")!;
    const old = app.store.createIngressRequest({ routeId: route.id, projectId, businessSystemId: systemId, status: "materializing",
      contentType: "application/octet-stream", bodyDigest: "sha256:" + createHash("sha256").update("blob").digest("hex"),
      bodySize: 4, idempotencyKey: "old", externalId: "event-old" });
    app.store.recordIngressReplay(route.id, "nonce-old");
    const resend = await send("first", "old", "blob", true);
    expect(resend.status).toBe(202);
    const receipt = await resend.json() as Receipt;
    expect(receipt.request_id).toBe(old.id);
    expect(app.store.listUnitRuns(receipt.run_id)[0].inputs).toEqual([receipt.material_ref]);
    expect(app.ingress.list(systemId)).toHaveLength(1);
  }));

test("local ingress cancellation stops the linked run and retries only an executable input", () =>
  withLocalIngress(async ({ app, send, control }) => {
    const result = await (await send("first", "stop")).json() as Receipt;
    const stopped: string[] = [];
    const cancel = app.operator.cancelRun.bind(app.operator);
    let entered!: () => void, finish!: () => void;
    const started = new Promise<void>(resolve => { entered = resolve; });
    const released = new Promise<void>(resolve => { finish = resolve; });
    app.operator.cancelRun = async id => { entered(); await released; await cancel(id); stopped.push(id); };
    const cancelling = control(result.request_id, "cancel");
    await started;
    try {
      expect((await control(result.request_id, "retry")).status).toBe(409);
      expect(app.store.getBusinessRun(result.run_id)?.status).toBe("cancelled");
    } finally { finish(); }
    expect(await (await cancelling).json()).toMatchObject({ status: "cancelled" });
    expect(stopped).toEqual([result.run_id]);
    expect(app.store.getBusinessRun(result.run_id)?.status).toBe("cancelled");
    expect(app.store.listRecoverableBusinessRunIds()).not.toContain(result.run_id);
    expect(app.store.listUnitRuns(result.run_id)[0].status).toBe("cancelled");
    expect(await (await control(result.request_id, "retry")).json()).toMatchObject({ status: "queued", runId: result.run_id });
    expect(app.store.listRecoverableBusinessRunIds()).toContain(result.run_id);
    expect(app.store.listUnitRuns(result.run_id)[0]).toMatchObject({ status: "queued", attempt: 2, inputs: [result.material_ref] });
    expect((await control(result.request_id, "retry")).status).toBe(409);
    const invalid = await send("first", "bad", "{");
    expect(invalid.status).toBe(422);
    const { request_id } = await invalid.json() as Receipt;
    const repeated = await send("first", "bad", "{");
    expect(repeated.status).toBe(422);
    expect(await repeated.json()).toMatchObject({ request_id });
    expect((await send("first", "bad", "{}")).status).toBe(409);
    expect((await control(request_id, "retry")).status).toBe(409);
    expect(app.ingress.get(request_id)?.status).toBe("rejected");
  }));

describe("business ingress", () => {
  test("AsyncIngressService uses AsyncBusinessStore Repository methods", async () => {
    const source = await Bun.file(join(import.meta.dir, "..", "src", "ingress.ts")).text();
    const start = source.indexOf("export class AsyncIngressService");
    expect(start).toBeGreaterThanOrEqual(0);
    expect(source.slice(start)).not.toContain("this.store.db");
  });

  test("accepts HMAC JSON once and creates a material/run", async () => {
    const app = createApp({ dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false });
    const system = app.store.createBusinessSystem({ name: "Ingress system" });
    const project = app.store.createIntake({ name: "Ingress project", business_system_id: system.id, skip_default_units: true });
    const secretRef = "vault://ingress/test";
    await app.storage.secret.put(secretRef, "secret-value");
    const route = app.ingress.createRoute({ businessSystemId: system.id, projectId: project.id, route: "events", sourceKind: "external.event", authKind: "hmac-sha256", secretRef, bodyLimit: 1024, rateLimit: 10, replayWindowSeconds: 300, enabled: true });
    const body = JSON.stringify({ hello: "world" });
    const signature = await new Response(new Blob([body])).arrayBuffer();
    const hmac = await crypto.subtle.importKey("raw", new TextEncoder().encode("secret-value"), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const bytes = new Uint8Array(await crypto.subtle.sign("HMAC", hmac, signature));
    const hex = [...bytes].map((value) => value.toString(16).padStart(2, "0")).join("");
    const request = () => app.fetch(new Request(`http://localhost/api/v1/in/${route.route}`, { method: "POST", headers: { "content-type": "application/json", "content-length": String(body.length), "x-mao-signature": hex, "idempotency-key": "evt-1" }, body }));
    const first = await request();
    expect(first.status).toBe(202);
    const accepted = await first.json() as { request_id: string; material_ref: string; run_id: string };
    expect(accepted.material_ref).toStartWith("material://ingress/");
    expect(app.store.listBusinessSystemArtifacts(system.id)).toHaveLength(1);
    const second = await request();
    expect(second.status).toBe(200);
    expect((await second.json()).duplicate).toBe(true);
    expect(app.ingress.get(accepted.request_id)?.status).toBeDefined();
    await app.shutdown();
  });
});

test("business ingress stores binary payloads in CAS and grants a download", async () => {
  const app = createApp({ dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false });
  const system = app.store.createBusinessSystem({ name: "Binary ingress" });
  const project = app.store.createIntake({ name: "Binary project", business_system_id: system.id, skip_default_units: true });
  const secretRef = "vault://ingress/binary";
  await app.storage.secret.put(secretRef, "binary-secret");
  const route = app.ingress.createRoute({ businessSystemId: system.id, projectId: project.id, route: "binary", sourceKind: "external.binary", authKind: "bearer", secretRef, bodyLimit: 1024, rateLimit: 10, replayWindowSeconds: 300, enabled: true });
  const bytes = new Uint8Array([0, 1, 2, 255]);
  const accepted = await app.fetch(new Request(`http://localhost/api/v1/in/${route.route}`, { method: "POST", headers: { "content-type": "application/octet-stream", "content-length": String(bytes.length), authorization: "Bearer binary-secret", "idempotency-key": "binary-1" }, body: bytes }));
  expect(accepted.status).toBe(202);
  const result = await accepted.json() as { material_ref: string };
  const material = app.store.listBusinessSystemArtifacts(system.id).find((item) => item.ref === result.material_ref)!;
  const digest = material.files?.[0]?.digest!;
  const download = await app.fetch(new Request(`http://localhost/api/v1/projects/${project.id}/artifacts/${material.id}/files/${digest}`));
  expect(download.status).toBe(200);
  expect(new Uint8Array(await download.arrayBuffer())).toEqual(bytes);
  await app.shutdown();
});

test("async ingress retries the frozen Registry binding and grants the original JSON bytes", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-ingress-frozen-target-"));
  const app = createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", FACTORY_ROOT: root, MAO_SQLITE_DSN: "sqlite://:memory:" } });
  const store = await app.store;
  try {
    const system = await store.createBusinessSystem({ name: "Ingress target" });
    const project = await store.createProject({ businessSystemId: system.id, name: "Ingress producer" });
    await store.createBusinessUnit({ id: "ingress-machine", businessSystemId: system.id, projectId: project.id, kind: "machine", name: "Machine", status: "ready", metadata: {} });
    const secretRef = "vault://test/ingress";
    await app.storage.secret.put(secretRef, "test-ingress-key");
    let targetReads = 0;
    const ingress = new AsyncIngressService(store, app.storage.secret, app.storage.blob, undefined, undefined, async (route, materialRef) => {
      targetReads++;
      return { execution: "legacy", epoch: "epoch-" + targetReads, line: route.targetLine, inputs: { [route.inputPort!]: materialRef } };
    });
    const route = await ingress.createRoute({ businessSystemId: system.id, projectId: project.id, route: "frozen-target", sourceKind: "external.event",
      targetLine: "events@1", inputPort: "payload", authKind: "bearer", secretRef, bodyLimit: 1024, rateLimit: 10, replayWindowSeconds: 300, enabled: true });
    expect(route.input_port).toBe("payload");
    const enqueue = store.enqueueStagedIngressRequest.bind(store);
    const body = '{ "payload": "原文" }\n';
    const bytes = new TextEncoder().encode(body);
    const send = (json: string, key: string) => ingress.handle(new Request("http://localhost/api/async/in/frozen-target", { method: "POST", body: json, headers: {
      "content-type": "application/json", "content-length": String(new TextEncoder().encode(json).length), authorization: "Bearer test-ingress-key", "idempotency-key": key,
    } }), route.route);
    const invalid = await send("{", "invalid-json");
    expect(invalid.status).toBe(422);
    const invalidPayload = await invalid.json() as { code: string; request_id: string };
    expect(invalidPayload.code).toBe("INGRESS_PAYLOAD_INVALID");
    const invalidReplay = await send("{", "invalid-json");
    expect(invalidReplay.status).toBe(422);
    expect(await invalidReplay.json()).toEqual(invalidPayload);
    expect(await ingress.get(invalidPayload.request_id)).toMatchObject({ status: "rejected", error: "invalid-json" });
    expect(await store.listArtifacts(project.id)).toEqual([]);
    expect(await store.listBusinessRuns(system.id)).toEqual([]);
    expect(targetReads).toBe(0);
    store.enqueueStagedIngressRequest = async () => { throw new Error("simulated run persistence failure"); };
    const original = await send(body, "test-event");
    expect(original.status).toBe(500);
    const { request_id: requestId } = await original.json() as { request_id: string };
    store.enqueueStagedIngressRequest = enqueue;
    await Promise.all([ingress.recoverStagedRequests(), ingress.recoverStagedRequests()]);
    const result = await ingress.get(requestId);
    expect(result?.status).toBe("queued");
    expect(result?.targetBinding).toBeUndefined();
    expect(targetReads).toBe(1);
    const run = await store.getBusinessRun(result!.runId!);
    expect(run?.metadata.kernel).toEqual({ execution: "legacy", epoch: "epoch-1", line: "events@1", inputs: { payload: result?.materialRef } });
    const [record] = await store.listArtifacts(project.id);
    expect(record.metadata.payload).toEqual({ payload: "原文" });
    const [grant] = await store.artifactFileGrants([record.id], system.id);
    expect(grant.size).toBe(bytes.length);
    expect(await app.storage.blob.get(grant.digest)).toEqual(bytes);

    expect((await store.listBusinessRuns(system.id)).filter(({ metadata }) => metadata.source_request_id === requestId)).toHaveLength(1);

    store.enqueueStagedIngressRequest = async () => { throw new Error("simulated run persistence failure"); };
    const stagedForCancellation = await send(body, "cancelled-event");
    expect(stagedForCancellation.status).toBe(500);
    const { request_id: cancelledId } = await stagedForCancellation.json() as { request_id: string };
    store.enqueueStagedIngressRequest = enqueue;
    expect((await ingress.cancel(cancelledId))?.status).toBe("cancelled");
    await ingress.recoverStagedRequests();
    expect((await ingress.get(cancelledId))?.runId).toBeUndefined();
  } finally {
    await app.shutdown();
    await rm(root, { recursive: true, force: true });
  }
});

test("async ingress accepts an identical resend after blob publication fails", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-ingress-blob-retry-"));
  const app = createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", FACTORY_ROOT: root, MAO_SQLITE_DSN: "sqlite://:memory:" } });
  const store = await app.store;
  try {
    const system = await store.createBusinessSystem({ name: "Ingress resend" });
    const project = await store.createProject({ businessSystemId: system.id, name: "Project" });
    const secretRef = "vault://test/ingress-resend";
    await app.storage.secret.put(secretRef, "test-ingress-key");
    const put = app.storage.blob.put.bind(app.storage.blob);
    app.storage.blob.put = async () => { throw new Error("provider unavailable"); };
    const ingress = new AsyncIngressService(store, app.storage.secret, app.storage.blob);
    await ingress.createRoute({ businessSystemId: system.id, projectId: project.id, route: "resend", sourceKind: "external.binary",
      authKind: "bearer", secretRef, bodyLimit: 1024, rateLimit: 10, replayWindowSeconds: 300, enabled: true });
    const send = (key: string) => ingress.handle(new Request("http://localhost/api/async/in/resend", { method: "POST", body: "bytes", headers: {
      "content-type": "application/octet-stream", "content-length": "5", authorization: "Bearer test-ingress-key", "idempotency-key": key, "x-mao-nonce": "original-nonce",
    } }), "resend");
    expect((await send("original-key")).status).toBe(500);
    expect(await store.listIngressRequests(system.id)).toEqual([]);
    app.storage.blob.put = put;
    const responses = await Promise.all([send("original-key"), send("original-key")]);
    expect(responses.map(({ status }) => status).sort()).toEqual([200, 202]);
    const results = await Promise.all(responses.map((response) => response.json() as Promise<{ request_id: string }>));
    expect(results[0].request_id).toBe(results[1].request_id);
    expect(await store.listArtifacts(project.id)).toHaveLength(1);
    expect(await store.listBusinessRuns(system.id)).toHaveLength(1);
    expect((await send("another-key")).status).toBe(409);
  } finally {
    await app.shutdown();
    await rm(root, { recursive: true, force: true });
  }
});
