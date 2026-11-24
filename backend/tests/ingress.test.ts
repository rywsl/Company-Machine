import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { mkdtempSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { createApp } from "../src/server";
import { createAsyncApp } from "../src/async-server";
import { AsyncIngressService } from "../src/ingress";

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
