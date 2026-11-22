import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { DeliveryWebhookManager } from "../src/delivery-webhooks";
import { EventBus } from "../src/event-bus";
import { SqliteStore } from "../src/db";

describe("delivery webhook manager", () => {
  test("AsyncDeliveryWebhookManager uses AsyncBusinessStore Repository methods", async () => {
    const source = await Bun.file(join(import.meta.dir, "..", "src", "delivery-webhooks.ts")).text();
    const start = source.indexOf("export class AsyncDeliveryWebhookManager");
    expect(start).toBeGreaterThanOrEqual(0);
    expect(source.slice(start)).not.toContain("this.store.db");
  });

  test("queues and signs business events", async () => {
    const store = new SqliteStore(":memory:");
    const events = new EventBus(store);
    const seen: Request[] = [];
    const manager = new DeliveryWebhookManager(store, events, { kind: "local", put: async () => {}, get: async (ref) => ref === "secret://delivery" ? "top-secret" : undefined, has: async () => true, delete: async () => true, status: () => ({ kind: "local", mode: "local", available: true }) }, async (input, init) => { seen.push(new Request(input, init)); return new Response("ok", { status: 200 }); });
    const system = store.createBusinessSystem({ name: "delivery" });
    const project = store.createIntake({ name: "project", business_system_id: system.id, skip_default_units: true });
    const subscription = manager.create({ businessSystemId: system.id, projectId: project.id, targetUrl: "https://receiver.example/hook", eventTypes: ["run.completed"], secretRef: "secret://delivery" });
    events.publish("run.completed", { business_system_id: system.id, project_id: project.id, run_id: "run-1", status: "completed" });
    await new Promise((resolve) => setTimeout(resolve, 20));
    const rows = manager.listDeliveries(subscription.id);
    expect(rows).toHaveLength(1);
    expect(rows[0].status).toBe("delivered");
    expect(seen).toHaveLength(1);
    expect(seen[0].headers.get("x-mao-signature")?.startsWith("sha256=")).toBe(true);
    expect(seen[0].headers.get("x-mao-event-id")).toBe(rows[0].eventId);
    manager.close(); store.close();
  });

  test("records failed delivery and supports retry and cancel", async () => {
    const store = new SqliteStore(":memory:");
    const events = new EventBus(store);
    let calls = 0;
    const manager = new DeliveryWebhookManager(store, events, { kind: "local", put: async () => {}, get: async () => "secret", has: async () => true, delete: async () => true, status: () => ({ kind: "local", mode: "local", available: true }) }, async () => { calls++; return new Response("no", { status: 500 }); });
    const system = store.createBusinessSystem({ name: "delivery" });
    const subscription = manager.create({ businessSystemId: system.id, targetUrl: "https://receiver.example/hook", eventTypes: ["run.failed"], secretRef: "secret://delivery", maxAttempts: 1 });
    events.publish("run.failed", { business_system_id: system.id, run_id: "run-1", status: "failed" });
    await new Promise((resolve) => setTimeout(resolve, 20));
    await new Promise((resolve) => setTimeout(resolve, 50));
    const row = manager.listDeliveries(subscription.id)[0];
    expect(calls).toBe(1); expect(row.status).toBe("failed");
    const retried = await manager.retry(row.id); expect(retried?.status).toBe("queued");
    manager.cancel(row.id); expect(manager.getDelivery(row.id)?.status).toBe("cancelled");
    manager.close(); await new Promise((resolve) => setTimeout(resolve, 10)); store.close();
  });
});
