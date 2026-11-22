import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { createApp } from "../src/server";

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
