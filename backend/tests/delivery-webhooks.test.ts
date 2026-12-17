import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { AsyncBusinessStore } from "../src/async-db";
import { AsyncDeliveryWebhookManager, DeliveryWebhookManager, type DeliveryRecord } from "../src/delivery-webhooks";
import { EventBus } from "../src/event-bus";
import { SqliteStore } from "../src/db";
import { createApp } from "../src/server";
import { FakeClock } from "../src/legacy/foundation";
import type { SecretProvider } from "../src/providers";
import { AsyncProviderStateDatabase } from "../src/state-database";
import { BunSqliteStateProvider } from "../src/storage-bun-sql";

const secret: SecretProvider = {
  kind: "local", get: async () => "fixture-key", put: async () => {}, has: async () => true,
  delete: async () => true, status: () => ({ kind: "local", mode: "local", available: true }),
};

function openAsyncStore(clock: FakeClock, path = ":memory:") {
  return AsyncBusinessStore.open(AsyncProviderStateDatabase.from(new BunSqliteStateProvider({ dsn: "sqlite://" + path })), { clock });
}

function subscribe(manager: AsyncDeliveryWebhookManager, businessSystemId: string, settings: { projectId?: string; maxAttempts?: number; backoffSeconds?: number } = {}) {
  return manager.create({ ...settings, businessSystemId, targetUrl: "https://receiver.example/hook", eventTypes: ["run.completed"], secretRef: "vault://test/delivery" });
}

const delay = (milliseconds: number) => new Promise<void>((resolve) => setTimeout(resolve, milliseconds));

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((finish) => { resolve = finish; });
  return { promise, resolve };
}

async function awaitDelivery(manager: AsyncDeliveryWebhookManager, subscriptionId: string, ready: (record: DeliveryRecord) => boolean) {
  const deadline = Date.now() + 3_000;
  while (Date.now() < deadline) {
    const row = (await manager.listDeliveries(subscriptionId)).find(ready);
    if (row) return row;
    await delay(10);
  }
  throw new Error("Expected delivery state did not appear");
}

const runEvents = ["run.created", "run.started", "run.completed", "run.failed"];

test("Foreman block and deliveries roll back together and survive restart before notification", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-foreman-delivery-"));
  const file = join(root, "business.db");
  const sent: string[] = [];
  const open = () => {
    const store = new SqliteStore(file, file);
    const manager = new DeliveryWebhookManager(store, new EventBus(store), secret, async (_, init) => {
      sent.push(JSON.parse(String(init?.body)).event_id);
      return new Response("ok");
    });
    return { store, manager, close() { manager.close(); store.close(); } };
  };
  let service = open();
  try {
    const { store, manager } = service;
    const system = store.createBusinessSystem({ name: "A" });
    const project = store.createIntake({ name: "P", business_system_id: system.id });
    const turn = store.enqueueForemanTalk({ body: "Original", metadata: { project_id: project.id } }).envelope;
    for (const projectId of [undefined, project.id]) manager.create({ businessSystemId: system.id, projectId,
      targetUrl: "https://receiver.example/hook", eventTypes: ["foreman.failed"], secretRef: "secret://fixture" });
    const block = () => service.store.recordForemanRuntimeBlock(turn.id, "offline", "trusted_container");
    // Fail the second insert with a constraint error. Only an existing (subscription, event) is a duplicate.
    store.db.exec(`CREATE TEMP TRIGGER fail_block_delivery BEFORE INSERT ON deliveries
      WHEN NEW.event_type='foreman.failed' AND EXISTS (SELECT 1 FROM deliveries WHERE event_id=NEW.event_id)
      BEGIN SELECT RAISE(ABORT,'fixture constraint failure'); END`);
    expect(block).toThrow("Foreman block delivery was not persisted");
    expect(store.getForemanMessage(turn.id)?.businessStatus).toBe("not_started");
    expect(store.getForemanMessage(turn.id)?.runtimeBlock).toBeUndefined();
    expect(store.eventsAfter().some(event => event.type === "foreman.runtime.blocked")).toBe(false);
    expect(manager.listDeliveries()).toHaveLength(0);
    store.db.exec("DROP TRIGGER fail_block_delivery");
    const committed = block()!;
    expect(manager.listDeliveries().map(row => row.status)).toEqual(["queued", "queued"]);
    await delay(5);
    expect(sent).toEqual([]);
    // Simulate exiting before the coordinator calls notifyCommitted.
    service.close();
    service = open();
    expect(block()).toBeUndefined();
    expect(service.store.getForemanMessage(turn.id)?.runtimeBlock?.count).toBe(2);
    for (let i = 0; i < 100 && service.manager.listDeliveries().some(row => row.status !== "delivered"); i++) await delay(10);
    expect(service.manager.listDeliveries().map(row => row.status)).toEqual(["delivered", "delivered"]);
    expect(sent).toEqual([committed.id, committed.id]);
    expect(service.store.eventsAfter().filter(event => event.type === "foreman.runtime.blocked")).toHaveLength(1);
  } finally {
    service.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 75 });
  }
});

test("Foreman runtime blocks notify only verified subscriptions once per state change", async () => {
  let reason = "private runtime error";
  const health = async () => ({ available: false, platform: "linux", executable: "fixture", machine: null, rootless: null, reason });
  const app = createApp({ dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false, runtime: { health, ensureReady: health } });
  app.deliveries.close();
  const sent: Array<Record<string, unknown>> = [];
  const manager = new DeliveryWebhookManager(app.store, app.events, secret, async (_, init) => {
    sent.push(JSON.parse(String(init?.body)));
    return new Response("ok");
  });
  try {
    const store = app.store;
    store.saveHarnessProfile({ runtime: "codex", role: "foreman", baseUrl: "", model: "fixture", mode: "session",
      executionMode: "trusted_container", image: "registry.example/foreman@sha256:" + "a".repeat(64) });
    const system = store.createBusinessSystem({ name: "A" });
    const other = store.createBusinessSystem({ name: "B" });
    const project = store.createIntake({ name: "P", business_system_id: system.id });
    const neighbor = store.createIntake({ name: "Q", business_system_id: system.id, skip_default_units: true });
    const run = store.createBusinessRun(system.id)!;
    const watch = (businessSystemId: string, projectId?: string) => manager.create({ businessSystemId, projectId,
      eventTypes: ["foreman.failed"], targetUrl: "https://receiver.example/hook", secretRef: "secret://fixture" });
    const watches = [watch(system.id), watch(system.id, project.id), watch(system.id, neighbor.id), watch(other.id)];
    const counts = () => watches.map(sub => manager.listDeliveries(sub.id).length);
    const queue = (metadata: Record<string, unknown>) => store.enqueueForemanTalk({ body: "private source", metadata }).envelope.id;
    const id = queue({ project_id: project.id });
    const live: string[] = [];
    app.events.subscribe(event => { if (event.type === "foreman.runtime.blocked") live.push(event.id); });
    await app.foreman.dispatch(id);
    await app.foreman.dispatch(id);
    expect(live).toHaveLength(1);
    expect(counts()).toEqual([1, 1, 0, 0]);
    reason = "private environment changed";
    await app.foreman.dispatch(id);
    expect(counts()).toEqual([2, 2, 0, 0]);
    await app.foreman.dispatch(queue({ business_system_id: system.id }));
    expect(counts()).toEqual([3, 2, 0, 0]);
    await app.foreman.dispatch(queue({ business_system_id: system.id, project_id: project.id, run_id: run.id }));
    expect(counts()).toEqual([4, 3, 0, 0]);
    for (const metadata of [{}, { business_system_id: "missing" }, { project_id: "missing", business_system_id: system.id },
      { business_system_id: other.id, project_id: project.id }, { business_system_id: other.id, run_id: run.id },
      { project_id: project.id, run_id: run.id, unit_run_id: "missing" },
      { run_id: run.id, project_id: neighbor.id }]) await app.foreman.dispatch(queue(metadata));
    expect(counts()).toEqual([4, 3, 0, 0]);
    for (let n = 0; sent.length < 7 && n < 100; n++) await delay(10);
    expect(sent).toHaveLength(7);
    expect(sent.every(row => row.business_system_id === system.id && row.event_type === "foreman.failed" && row.status === "blocked_environment")).toBe(true);
    expect(sent.filter(row => row.run_id === run.id)).toHaveLength(2);
    expect(JSON.stringify(sent)).not.toContain("private");
  } finally { manager.close(); await app.shutdown(); }
});

test("full HTTP dispatch sends a single business result after both serial Machines finish", async () => {
  const app = createApp({ dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: true });
  app.deliveries.close();
  const seen: Array<Record<string, unknown>> = [];
  const manager = new DeliveryWebhookManager(app.store, app.events, secret, async (_, init) => {
    seen.push(JSON.parse(String(init?.body)));
    return new Response("ok");
  });
  try {
    const system = app.store.createBusinessSystem({ name: "serial" });
    const project = app.store.createIntake({ name: "pipeline", business_system_id: system.id, skip_default_units: true });
    for (const id of ["first", "last"]) app.store.createBusinessUnit({ id, name: id, businessSystemId: system.id,
      projectId: project.id, kind: "machine", status: "ready", metadata: {} });
    app.store.updateBusinessSystemMetadata(system.id, { graph: { nodes: [{ id: "first" }, { id: "last" }], edges: [{ source: "first", target: "last" }] } });
    manager.create({ businessSystemId: system.id, targetUrl: "https://receiver.example/hook", eventTypes: runEvents, secretRef: "secret://fixture" });
    const start = async (body = {}) => app.fetch(new Request("http://localhost/api/v1/business-systems/" + system.id + "/runs",
      { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));
    expect((await start({ trigger: "package-acceptance" })).status).toBe(400);
    const response = await start();
    expect(response.status).toBe(201);
    const run = await response.json() as { id: string };
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline && !seen.some(item => item.event_type === "run.completed")) await delay(10);
    expect(app.store.eventsAfter().filter(e => e.type === "machine.run.completed")).toHaveLength(2);
    expect(seen.map(item => [item.event_type, item.run_id, item.status])).toEqual([
      ["run.created", run.id, "queued"], ["run.started", run.id, "running"], ["run.completed", run.id, "completed"],
    ]);
    const empty = app.store.createBusinessSystem({ name: "empty HTTP" });
    manager.create({ businessSystemId: empty.id, targetUrl: "https://receiver.example/hook", eventTypes: runEvents, secretRef: "secret://fixture" });
    const failed = await app.fetch(new Request("http://localhost/api/v1/business-systems/" + empty.id + "/runs", { method: "POST", body: "{}" }));
    const { id } = await failed.json() as { id: string };
    await delay(10);
    expect(app.store.eventsAfter().filter(event => (event.data as { runId?: string })?.runId === id).map(event => event.type))
      .toEqual(["business-run.created", "run.failed"]);
    expect(seen.slice(3).map(item => [item.event_type, item.run_id])).toEqual([["run.created", id], ["run.failed", id]]);
  } finally { manager.close(); await app.shutdown(); }
});

test("full project subscriptions disambiguate references and limit results after filtering", async () => {
  const store = new SqliteStore(":memory:");
  const events = new EventBus(store);
  const manager = new DeliveryWebhookManager(store, events, secret, async () => new Response("ok"));
  try {
    const system = store.createBusinessSystem({ name: "scoped outputs" });
    const [a, b, c] = ["a", "b", "unrelated"].map(name => store.createIntake({ name, business_system_id: system.id, skip_default_units: true }));
    for (const project of [a, b]) store.createBusinessUnit({ id: project.id, name: project.id, projectId: project.id,
      businessSystemId: system.id, kind: "operator", status: "ready", metadata: {} });
    const [first, second, unrelated] = [a, b, c].map(project => manager.create({ businessSystemId: system.id, projectId: project.id,
      targetUrl: "https://receiver.example/hook", eventTypes: ["run.completed"], secretRef: "secret://fixture" }));
    const run = store.createBusinessRun(system.id)!;
    const one = store.claimUnitRun(run.id, a.id, "a")!, two = store.claimUnitRun(run.id, b.id, "b")!;
    const shared = "artifact://same-name";
    const privateRef = "material://other-project";
    store.addArtifact({ projectId: a.id, kind: "report", recordType: "artifact", ref: shared, metadata: {},
      files: [{ ref: "cas://a" }], lineage: [privateRef] });
    store.addArtifact({ projectId: c.id, kind: "report", recordType: "artifact", ref: shared, metadata: {}, files: [{ ref: "cas://c" }] });
    store.addArtifact({ projectId: c.id, kind: "source", recordType: "material", ref: privateRef, metadata: {} });
    const refs = Array.from({ length: 101 }, (_, i) => store.addArtifact({ projectId: a.id, kind: "report", recordType: "artifact",
      ref: "artifact://a-" + i, metadata: {} }).ref);
    const own = store.addArtifact({ projectId: b.id, kind: "report", recordType: "artifact", ref: "artifact://b", metadata: {} });
    store.completeUnitRun(one.id, "completed", [shared, ...refs]);
    store.completeUnitRun(two.id, "completed", [own.ref]);
    const payload = manager.listDeliveries(first.id)[0].payload;
    expect(payload.artifact_refs).toHaveLength(100);
    expect(payload.artifact_refs).toContain(shared);
    expect(payload.file_refs).toEqual(["cas://a"]);
    expect(payload.lineage).toEqual([]);
    expect(manager.listDeliveries(second.id)[0].payload.artifact_refs).toEqual([own.ref]);
    expect(manager.listDeliveries(unrelated.id)).toEqual([]);
  } finally { manager.close(); store.close(); }
});

test("full terminal events survive restart, roll back with the run and respect project outputs", async () => {
  const store = new SqliteStore(":memory:");
  const events = new EventBus(store);
  const live: string[] = [], sends: string[] = [];
  events.subscribe(event => live.push(event.type));
  const start = () => new DeliveryWebhookManager(store, events, secret, async (_, init) => {
    sends.push(JSON.parse(String(init?.body)).event_id);
    return new Response("ok");
  });
  let manager = start();
  try {
    const system = store.createBusinessSystem({ name: "parallel" });
    const add = (projectId?: string) => manager.create({ projectId, businessSystemId: system.id, targetUrl: "https://receiver.example/hook",
      eventTypes: ["run.completed", "run.failed"], secretRef: "secret://fixture" });
    const sub = add();
    const projects = ["a", "b"].map(id => {
      const project = store.createIntake({ name: id, business_system_id: system.id, skip_default_units: true });
      store.createBusinessUnit({ id, name: id, businessSystemId: system.id, projectId: project.id, kind: "operator", status: "ready", metadata: {} });
      return project;
    });
    const scoped = add(projects[0].id);
    const material = store.addArtifact({ projectId: projects[0].id, kind: "source", recordType: "material", ref: "material://fixture/a", metadata: {} });
    const artifact = store.addArtifact({ projectId: projects[1].id, kind: "report", recordType: "artifact", ref: "artifact://fixture/b",
      files: [{ ref: "cas://report" }], metadata: {} });
    const run = store.createBusinessRun(system.id)!;
    const first = store.claimUnitRun(run.id, "a", "a")!, last = store.claimUnitRun(run.id, "b", "b")!;
    store.completeUnitRun(first.id, "completed", [material.ref]);
    expect(manager.listDeliveries()).toHaveLength(0);
    expect(() => store.db.transaction(() => {
      store.completeUnitRun(last.id, "completed", [artifact.ref]);
      expect(manager.listDeliveries(sub.id)).toHaveLength(1);
      throw new Error("fixture rollback");
    }).immediate()).toThrow("fixture rollback");
    await delay(10);
    expect(live).toEqual(["run.started"]);
    expect(sends).toEqual([]);
    expect(manager.listDeliveries()).toHaveLength(0);
    store.completeUnitRun(last.id, "completed", [artifact.ref]);
    store.listReadyUnitRuns(run.id);
    manager.close(); manager = start();
    await delay(10);
    expect(manager.listDeliveries(sub.id)).toHaveLength(1);
    expect(manager.listDeliveries(sub.id)[0].payload).toMatchObject({ run_id: run.id, status: "completed",
      material_refs: [material.ref], artifact_refs: [artifact.ref], file_refs: ["cas://report"] });
    expect(manager.listDeliveries(scoped.id)[0].payload).toMatchObject({ project_id: projects[0].id,
      material_refs: [material.ref], artifact_refs: [], file_refs: [] });
    expect(store.eventsAfter().filter(event => event.type === "run.completed")).toHaveLength(1);
    expect(sends).toHaveLength(2);
  } finally { manager.close(); store.close(); }
});

test("full downstream failure produces one failed result and a successful retry produces its own result", async () => {
  const store = new SqliteStore(":memory:");
  const events = new EventBus(store);
  const seen: Array<Record<string, unknown>> = [];
  const manager = new DeliveryWebhookManager(store, events, secret, async (_, init) => {
    seen.push(JSON.parse(String(init?.body)));
    return new Response("ok");
  });
  try {
    const system = store.createBusinessSystem({ name: "downstream" });
    const project = store.createIntake({ name: "line", business_system_id: system.id });
    const machine = project.id + ":machine", operator = project.id + ":operator";
    store.updateBusinessSystemMetadata(system.id, { graph: { nodes: [{ id: machine }, { id: operator }], edges: [{ source: machine, target: operator }] } });
    manager.create({ businessSystemId: system.id, targetUrl: "https://receiver.example/hook", eventTypes: runEvents, secretRef: "secret://fixture" });
    const run = store.createBusinessRun(system.id)!;
    store.listReadyUnitRuns(run.id);
    const [source] = store.listReadySourceMachineRuns(run.id);
    store.completeUnitRun(source.id, "completed");
    events.publish("machine.run.completed", { runId: run.id, unitRunId: source.id });
    store.listReadyUnitRuns(run.id);
    const downstream = store.claimUnitRun(run.id, operator, "work")!;
    store.completeUnitRun(downstream.id, "failed", [], "fixture downstream failure");
    store.listReadyUnitRuns(run.id);
    events.publish("machine.run.failed", { runId: run.id, unitRunId: source.id });
    await delay(10);
    expect(seen.map(item => item.event_type)).toEqual(["run.started", "run.failed"]);
    const retry = store.retryBusinessRun(run.id)!;
    events.publish("business-run.retried", retry);
    const second = store.claimUnitRun(run.id, operator, "retry")!;
    store.completeUnitRun(second.id, "completed");
    await delay(10);
    expect(seen.map(item => item.event_type)).toEqual(["run.started", "run.failed", "run.created", "run.started", "run.completed"]);
    expect(seen.every(item => item.run_id === run.id)).toBe(true);
    expect(store.eventsAfter().filter(event => event.type === "run.failed")).toHaveLength(1);
    const empty = store.createBusinessSystem({ name: "empty" });
    manager.create({ businessSystemId: empty.id, targetUrl: "https://receiver.example/hook", eventTypes: runEvents, secretRef: "secret://fixture" });
    const failed = store.createBusinessRun(empty.id)!;
    store.createBusinessRun(empty.id, "package-acceptance");
    await delay(10);
    expect(seen.slice(5)).toMatchObject([{ event_type: "run.failed", run_id: failed.id, status: "failed" }]);
  } finally { manager.close(); store.close(); }
});

describe("delivery webhook manager", () => {
  test("full cancellation during secret lookup prevents sending, including cancellation by another worker", async () => {
    const store = new SqliteStore(":memory:");
    const events = new EventBus(store);
    const credential = deferred<string>();
    let sends = 0;
    const manager = new DeliveryWebhookManager(store, events, { ...secret, get: () => credential.promise },
      async () => { sends++; return new Response("unexpected"); });
    try {
      const system = store.createBusinessSystem({ name: "cancel before claim" });
      const sub = manager.create({ businessSystemId: system.id, targetUrl: "https://receiver.example/hook",
        eventTypes: ["run.completed"], secretRef: "secret://fixture" });
      for (const run_id of ["first", "second"]) events.publish("run.completed", { business_system_id: system.id, run_id });
      const [first, second] = manager.listDeliveries(sub.id);
      expect(manager.cancel(first.id)?.status).toBe("cancelled");
      expect(store.cancelDelivery(second.id)).toBe(true);
      credential.resolve("fixture");
      await delay(10);
      expect(sends).toBe(0);
      for (const item of [first, second]) expect(await manager.retry(item.id)).toMatchObject({ status: "cancelled", attempts: 0 });
      expect(store.eventsAfter().filter(event => event.type.startsWith("delivery."))).toHaveLength(0);
    } finally { manager.close(); store.close(); }
  });

  test("full late success and failure cannot overwrite a cancelled claim", async () => {
    const store = new SqliteStore(":memory:");
    const events = new EventBus(store);
    const responses = [deferred<Response>(), deferred<Response>()];
    const signals: AbortSignal[] = [];
    const manager = new DeliveryWebhookManager(store, events, secret, async (_, init) => {
      signals.push(init!.signal!);
      return responses[signals.length - 1].promise;
    });
    try {
      const system = store.createBusinessSystem({ name: "cancel in flight" });
      const sub = manager.create({ businessSystemId: system.id, targetUrl: "https://receiver.example/hook",
        eventTypes: ["run.completed"], secretRef: "secret://fixture", maxAttempts: 1 });
      for (const run_id of ["first", "second"]) events.publish("run.completed", { business_system_id: system.id, run_id });
      await delay(10);
      const rows = manager.listDeliveries(sub.id);
      expect(rows.map(row => row.status)).toEqual(["delivering", "delivering"]);
      for (const row of rows) {
        if (row.payload.run_id === "first") manager.cancel(row.id);
        else store.cancelDelivery(row.id);
      }
      expect(signals.map(signal => signal.aborted)).toEqual([true, false]);
      responses[0].resolve(new Response("too late", { status: 500 }));
      responses[1].resolve(new Response("too late"));
      await delay(10);
      for (const row of rows) expect(manager.getDelivery(row.id)).toMatchObject({ status: "cancelled", attempts: 1 });
      expect(store.eventsAfter().some(event => event.type.startsWith("delivery."))).toBe(false);
    } finally { manager.close(); store.close(); }
  });

  test("full missing and throwing credential lookups consume the retry budget across restart", async () => {
    const store = new SqliteStore(":memory:");
    const events = new EventBus(store);
    const clock = new FakeClock();
    let reads = 0, sends = 0;
    const start = () => new DeliveryWebhookManager(store, events, { ...secret, get: async (ref) => {
      reads++;
      if (ref.endsWith("throw")) throw new Error("internal provider details");
      return undefined;
    } }, async () => { sends++; return new Response("unexpected"); }, clock);
    let manager = start();
    try {
      const system = store.createBusinessSystem({ name: "no credential" });
      const add = (secretRef: string, maxAttempts: number) => manager.create({ businessSystemId: system.id,
        targetUrl: "https://receiver.example/hook", eventTypes: ["run.completed"], secretRef, maxAttempts, backoffSeconds: 10 });
      const missing = add("secret://missing", 1), throwing = add("secret://throw", 2);
      events.publish("run.completed", { business_system_id: system.id, run_id: "no-credentials" });
      await delay(10);
      expect(manager.listDeliveries(missing.id)[0]).toMatchObject({ status: "failed", attempts: 1 });
      expect(manager.listDeliveries(throwing.id)[0]).toMatchObject({ status: "queued", attempts: 1,
        nextAttemptAt: new Date(clock.now().getTime() + 10_000).toISOString() });
      manager.close(); manager = start();
      await delay(10);
      expect(reads).toBe(2);
      manager.close(); clock.advance(10); manager = start();
      await delay(10);
      expect(manager.listDeliveries(throwing.id)[0]).toMatchObject({ status: "failed", attempts: 2, lastError: "delivery secret is unavailable" });
      expect(reads).toBe(3);
      expect(sends).toBe(0);
      expect(store.eventsAfter().filter(event => event.type === "delivery.failed")).toHaveLength(2);
    } finally { manager.close(); store.close(); }
  });

  test("full PATCH changes only supplied settings and stops new deliveries while disabled", async () => {
    const app = createApp({ dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false });
    try {
      const system = app.store.createBusinessSystem({ name: "partial update" });
      const sub = app.deliveries.create({ businessSystemId: system.id, targetUrl: "https://receiver.example/hook",
        eventTypes: ["run.completed"], secretRef: "secret://fixture", authKind: "bearer", maxAttempts: 3, backoffSeconds: 2, timeoutSeconds: 7 });
      const patch = async (body: object) => app.fetch(new Request("http://localhost/api/v1/delivery-webhooks/" + sub.id,
        { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));
      expect((await patch({ enabled: false })).status).toBe(200);
      const disabled = app.deliveries.get(sub.id)!;
      expect(disabled).toEqual({ ...sub, updatedAt: disabled.updatedAt, enabled: false });
      app.events.publish("run.completed", { business_system_id: system.id, run_id: "disabled" });
      expect(app.deliveries.listDeliveries(sub.id)).toEqual([]);
      expect((await patch({ max_attempts: 4 })).status).toBe(200);
      expect(app.deliveries.get(sub.id)).toMatchObject({ enabled: false, maxAttempts: 4 });
      expect((await patch({ enabled: "false", max_attempts: 2 })).status).toBe(400);
      expect(app.deliveries.get(sub.id)?.maxAttempts).toBe(4);
    } finally { await app.shutdown(); }
  });

  test("AsyncDeliveryWebhookManager uses AsyncBusinessStore Repository methods", async () => {
    const source = await Bun.file(join(import.meta.dir, "..", "src", "delivery-webhooks.ts")).text();
    expect(source).toContain("export class AsyncDeliveryWebhookManager");
    expect(source).not.toContain("this.store.db");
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

test("both delivery panels limit the latest visible history without reordering the dispatch queue", async () => {
  for (const asyncMode of [false, true]) {
    const store = asyncMode ? await openAsyncStore(new FakeClock()) : new SqliteStore(":memory:");
    const manager = store instanceof SqliteStore
      ? new DeliveryWebhookManager(store, new EventBus(store), secret, async () => new Response())
      : new AsyncDeliveryWebhookManager(store, secret, async () => new Response());
    try {
      const system = await store.createBusinessSystem({ name: "history" });
      const other = await store.createBusinessSystem({ name: "outside" });
      const subscribe = (businessSystemId: string) => manager.create({ businessSystemId, secretRef: "vault://fixture",
        targetUrl: "https://receiver.example/hook", eventTypes: ["run.failed"] });
      const main = await subscribe(system.id), outside = await subscribe(other.id);
      for (let i = 1; i <= 103; i++) {
        const at = new Date(Date.UTC(2026, 0, 1, 1, 0, Math.min(i, 101))).toISOString();
        await store.createDelivery({ id: "delivery-" + i, subscriptionId: i === 103 ? outside.id : main.id,
          eventId: "event-" + i, eventType: "run.failed", createdAt: at, updatedAt: at,
          payload: JSON.stringify({ run_id: "run-" + i, project_id: i === 1 ? "first" : "others" }) });
      }
      await store.db.query("UPDATE deliveries SET status='failed' WHERE id=?").run("delivery-102");
      const rows = await manager.listSystemDeliveries(system.id);
      expect(rows).toHaveLength(100);
      expect(rows[0]).toMatchObject({ id: "delivery-102", status: "failed", runId: "run-102" });
      expect(rows[1].id).toBe("delivery-101");
      expect(rows.at(-1)?.id).toBe("delivery-3");
      expect(rows[0]).not.toHaveProperty("payload");
      expect((await manager.listSystemDeliveries(system.id, 1, new Set(["first"]))).map(d => d.id)).toEqual(["delivery-1"]);
      expect(await manager.listSystemDeliveries(system.id, 1, new Set())).toEqual([]);
      expect((await manager.listDeliveries(main.id))[0].id).toBe("delivery-1");
    } finally { await manager.close(); await store.close(); }
  }
});

test("both delivery managers forward the first outcome only and preserve its project and cause", async () => {
  for (const asyncMode of [false, true]) {
    const store = asyncMode ? await openAsyncStore(new FakeClock()) : new SqliteStore(":memory:");
    const events = store instanceof SqliteStore ? new EventBus(store) : undefined;
    const sent: Array<Record<string, unknown>> = [];
    const receiver: typeof fetch = async (_, init) => {
      const payload = JSON.parse(String(init?.body));
      sent.push(payload);
      // Exercise both failure and success on the receipt itself.
      return new Response("private response", { status: payload.event_type === "run.failed" || payload.event_type === "delivery.completed" ? 500 : 200 });
    };
    const manager = store instanceof SqliteStore ? new DeliveryWebhookManager(store, events!, secret, receiver)
      : new AsyncDeliveryWebhookManager(store, secret, receiver);
    try {
      const system = await store.createBusinessSystem({ name: "receipts" });
      const settings = { businessSystemId: system.id, secretRef: "vault://fixture", maxAttempts: 1,
        targetUrl: "https://receiver.example/hook", eventTypes: ["delivery.completed", "delivery.failed"] };
      const source = await manager.create({ ...settings, eventTypes: ["run.failed", "run.completed"] });
      const subscriber = await manager.create({ ...settings, projectId: "project-a" });
      const other = await manager.create({ ...settings, projectId: "project-b" });
      for (const type of ["run.completed", "run.failed"]) {
        const data = { business_system_id: system.id, project_id: "project-a", run_id: "run-1" };
        if (events) events.publish(type, data);
        else await store.appendEvent(type, data);
      }
      const deadline = Date.now() + 3_000;
      while (Date.now() < deadline) {
        const audit = (await store.eventsAfter()).filter(({ type }) => type.startsWith("delivery."));
        if (audit.length >= 4 && (store instanceof SqliteStore || await store.deliveryEventCursor() >= audit.at(-1)!.seq)) break;
        await delay(10);
      }
      const audit = (await store.eventsAfter()).filter(({ type }) => type.startsWith("delivery."));
      expect(audit).toHaveLength(4);
      if (store instanceof AsyncBusinessStore) expect(await store.deliveryEventCursor()).toBeGreaterThanOrEqual(audit.at(-1)!.seq);
      expect(sent).toHaveLength(4);
      expect(await manager.listDeliveries(other.id)).toEqual([]);
      const receipts = await manager.listDeliveries(subscriber.id);
      expect(receipts).toHaveLength(2);
      for (const row of await manager.listDeliveries(source.id)) {
        const success = row.status === "delivered";
        const receipt = receipts.find(item => item.payload.source_delivery_id === row.id)!;
        expect(receipt.status).toBe(success ? "failed" : "delivered");
        expect(receipt.payload).toMatchObject({ event_type: success ? "delivery.completed" : "delivery.failed",
          status: row.status, source_event_id: row.eventId, source_event_type: row.eventType,
          project_id: "project-a", run_id: "run-1", delivery_id: receipt.id });
        expect(receipt.eventId).not.toBe(row.eventId);
        expect(JSON.stringify(receipt.payload)).not.toContain("private response");
      }
    } finally { await manager.close(); await store.close(); }
  }
});

test("async webhook replays committed events after downtime without replaying events predating a subscription", async () => {
  const clock = new FakeClock();
  const store = await openAsyncStore(clock);
  const idle = new AsyncDeliveryWebhookManager(store, secret);
  const system = await store.createBusinessSystem({ name: "delivery" });
  await store.appendEvent("run.completed", { businessSystemId: system.id, runId: "older" });
  const subscription = await subscribe(idle, system.id);
  await idle.close();
  const committed = await store.appendEvent("run.completed", { businessSystemId: system.id, runId: "committed" });
  const requests: Request[] = [];
  const resumed = new AsyncDeliveryWebhookManager(store, secret, async (input, init) => {
    requests.push(new Request(input, init));
    return new Response("ok");
  });
  try {
    const row = await awaitDelivery(resumed, subscription.id, ({ status }) => status === "delivered");
    expect((await resumed.listDeliveries(subscription.id)).map(({ eventId }) => eventId)).toEqual([committed.id]);
    expect(row.attempts).toBe(1);
    expect(requests).toHaveLength(1);
    expect(requests[0]?.headers.get("x-mao-signature")).toStartWith("sha256=");
    expect((await store.eventsAfter()).filter(({ type }) => type === "delivery.completed")).toHaveLength(1);
    expect(await store.deliveryEventCursor()).toBeGreaterThanOrEqual(committed.seq);
  } finally { await resumed.close(); await store.close(); }
});

test("async webhook leaves the event cursor behind when durable enqueue fails and replays after restart", async () => {
  const clock = new FakeClock();
  const store = await openAsyncStore(clock);
  const system = await store.createBusinessSystem({ name: "delivery" });
  const initial = new AsyncDeliveryWebhookManager(store, secret);
  const subscription = await subscribe(initial, system.id);
  const originalCreate = store.createDelivery.bind(store);
  let failed = true;
  store.createDelivery = async (input: Record<string, unknown>) => {
    if (failed) {
      failed = false;
      throw new Error("simulated delivery database outage");
    }
    return originalCreate(input);
  };
  const event = await store.appendEvent("run.completed", { businessSystemId: system.id, runId: "after-outage" });
  await delay(40);
  expect(await store.deliveryEventCursor()).toBeLessThan(event.seq);
  expect(await store.listDeliveries(subscription.id)).toHaveLength(0);
  await initial.close();
  store.createDelivery = originalCreate;
  const resumed = new AsyncDeliveryWebhookManager(store, secret, async () => new Response("ok"));
  try {
    const delivered = await awaitDelivery(resumed, subscription.id, ({ status }) => status === "delivered");
    expect(delivered.eventId).toBe(event.id);
    expect(delivered.attempts).toBe(1);
    expect(await store.deliveryEventCursor()).toBeGreaterThanOrEqual(event.seq);
  } finally { await resumed.close(); await store.close(); }
});

test("async webhook waits across a restart and counts each attempt once", async () => {
  const clock = new FakeClock();
  const store = await openAsyncStore(clock);
  const system = await store.createBusinessSystem({ name: "delivery" });
  let attempts = 0;
  const fetcher: typeof fetch = async () => { attempts++; return new Response("retry", { status: 503 }); };
  const initial = new AsyncDeliveryWebhookManager(store, secret, fetcher);
  const subscription = await subscribe(initial, system.id, { maxAttempts: 2, backoffSeconds: 30 });
  await store.appendEvent("run.completed", { businessSystemId: system.id, runId: "work" });
  try {
    const retry = await awaitDelivery(initial, subscription.id, ({ status, attempts }) => status === "queued" && attempts === 1);
    expect(retry.nextAttemptAt).toBe(new Date(clock.now().getTime() + 30_000).toISOString());
  } finally { await initial.close(); }
  const resumed = new AsyncDeliveryWebhookManager(store, secret, fetcher);
  try {
    await delay(50);
    expect(attempts).toBe(1);
    clock.advance(30);
    expect((await awaitDelivery(resumed, subscription.id, ({ status }) => status === "failed")).attempts).toBe(2);
    expect(attempts).toBe(2);
  } finally { await resumed.close(); await store.close(); }
});

test("async webhook claims a shared database once and does not overwrite cancellation", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-delivery-claim-"));
  const clock = new FakeClock();
  const path = join(root, "factory.db");
  const storeA = await openAsyncStore(clock, path);
  const storeB = await openAsyncStore(clock, path);
  const response = deferred<Response>();
  const entered = deferred<void>();
  let sends = 0;
  const fetcher: typeof fetch = () => { sends++; entered.resolve(); return response.promise; };
  const managerA = new AsyncDeliveryWebhookManager(storeA, secret, fetcher);
  const managerB = new AsyncDeliveryWebhookManager(storeB, secret, fetcher);
  try {
    const system = await storeA.createBusinessSystem({ name: "delivery" });
    const subscription = await subscribe(managerA, system.id);
    await storeA.appendEvent("run.completed", { businessSystemId: system.id, runId: "work" });
    const claimed = await awaitDelivery(managerB, subscription.id, ({ status }) => status === "delivering");
    await entered.promise;
    // The second connection neither steals an active lease nor acquires the claim.
    expect(await storeB.claimDelivery(claimed.id, "second-claim", new Date(clock.now().getTime() + 60_000).toISOString())).toBeUndefined();
    expect((await managerB.cancel(claimed.id))?.status).toBe("cancelled");
    response.resolve(new Response("late receipt"));
    await Promise.all([managerA.close(), managerB.close()]);
    expect(await managerB.getDelivery(claimed.id)).toMatchObject({ status: "cancelled", attempts: 1 });
    expect(await managerB.retry(claimed.id)).toMatchObject({ status: "cancelled", attempts: 1 });
    expect((await storeA.eventsAfter()).some(({ type }) => type === "delivery.completed")).toBe(false);
    expect(sends).toBe(1);
  } finally {
    response.resolve(new Response("cleanup"));
    await Promise.all([managerA.close(), managerB.close()]);
    await Promise.all([storeA.close(), storeB.close()]);
    rmSync(root, { recursive: true, force: true });
  }
});

test("async webhook marks an expired final attempt failed without sending again", async () => {
  const clock = new FakeClock();
  const store = await openAsyncStore(clock);
  const initial = new AsyncDeliveryWebhookManager(store, secret);
  const system = await store.createBusinessSystem({ name: "delivery" });
  const subscription = await subscribe(initial, system.id, { maxAttempts: 1 });
  await initial.close();
  const event = await store.appendEvent("run.completed", { businessSystemId: system.id, runId: "work" });
  const now = store.timestamp();
  await store.createDelivery({ id: "lost-worker", subscriptionId: subscription.id, eventId: event.id,
    eventType: event.type, payload: "{}", createdAt: now, updatedAt: now });
  const until = new Date(clock.now().getTime() + 1_000).toISOString();
  expect(await store.claimDelivery("lost-worker", "lost-claim", until)).toMatchObject({ attempts: 1 });
  clock.advance(2);
  let sends = 0;
  const restarted = new AsyncDeliveryWebhookManager(store, secret, async () => { sends++; return new Response("ok"); });
  try {
    expect((await awaitDelivery(restarted, subscription.id, ({ status }) => status === "failed")).attempts).toBe(1);
    expect((await store.eventsAfter()).filter(({ type }) => type === "delivery.failed")).toHaveLength(1);
    expect(sends).toBe(0);
  } finally { await restarted.close(); await store.close(); }
});

test("async run completion delivery includes artifacts, materials and files from every unit", async () => {
  const store = await openAsyncStore(new FakeClock());
  const manager = new AsyncDeliveryWebhookManager(store, secret, async () => new Response("ok"));
  try {
    const system = await store.createBusinessSystem({ name: "delivery" });
    const project = await store.createProject({ name: "work", businessSystemId: system.id });
    const subscription = await subscribe(manager, system.id, { projectId: project.id });
    for (const id of ["producer", "final"]) {
      await store.createBusinessUnit({ id, name: id, businessSystemId: system.id, projectId: project.id, kind: "operator", status: "ready", metadata: {} });
    }
    const run = await store.createBusinessRun({ businessSystemId: system.id });
    const first = (await store.claimUnitRun(run.id, "producer", "first"))!;
    const last = (await store.claimUnitRun(run.id, "final", "last"))!;
    const material = "material://fixture/a";
    const artifact = "artifact://fixture/b";
    const digest = "sha256:" + "a".repeat(64);
    await store.completeUnitRun(first.id, "completed", [], undefined, "first", [
      { projectId: project.id, kind: "report", recordType: "material", ref: material, metadata: {} },
    ]);
    await store.completeUnitRun(last.id, "completed", [], undefined, "last", [
      { projectId: project.id, kind: "report", recordType: "artifact", ref: artifact, files: [{ ref: "cas://" + digest, digest }], metadata: {} },
    ]);
    const delivery = await awaitDelivery(manager, subscription.id, ({ status }) => status === "delivered");
    expect(delivery.payload).toMatchObject({
      run_id: run.id, project_id: project.id, artifact_refs: [artifact], material_refs: [material], file_refs: ["cas://" + digest],
    });
  } finally { await manager.close(); await store.close(); }
});

test("async delivery separates same-name outputs before limiting each project's references", async () => {
  const clock = new FakeClock();
  const store = await openAsyncStore(clock);
  const manager = new AsyncDeliveryWebhookManager(store, secret, async () => new Response("ok"));
  try {
    const system = await store.createBusinessSystem({ name: "scoped outputs" });
    for (const name of ["one", "two"]) {
      const project = await store.createProject({ name, businessSystemId: system.id });
      await store.createBusinessUnit({ id: project.id, name, projectId: project.id, businessSystemId: system.id,
        kind: "operator", status: "ready", metadata: {} });
    }
    const run = await store.createBusinessRun({ businessSystemId: system.id });
    // The first unit in the persisted event alone fills the old global limit.
    const [a, b] = (await store.listUnitRuns(run.id)).sort((left, right) => left.id < right.id ? -1 : 1);
    const other = await store.createProject({ name: "unrelated", businessSystemId: system.id });
    const first = await subscribe(manager, system.id, { projectId: a.unitId });
    const second = await subscribe(manager, system.id, { projectId: b.unitId });
    const unrelated = await subscribe(manager, system.id, { projectId: other.id });
    const created = await manager.create({ businessSystemId: system.id, projectId: a.unitId, eventTypes: ["artifact.created"],
      targetUrl: "https://receiver.example/hook", secretRef: "vault://test/delivery" });
    const local = await store.createArtifact({ projectId: a.unitId, kind: "source", recordType: "material", ref: "material://local", metadata: {} });
    const foreign = await store.createArtifact({ projectId: b.unitId, kind: "source", recordType: "material", ref: "material://foreign", metadata: {} });
    const shared = { ref: "artifact://same-name", kind: "report", recordType: "artifact" as const, metadata: {} };
    const lineage = [foreign.ref, "material://" + foreign.id, ...Array.from({ length: 100 }, (_, i) => "material://unknown-" + i),
      local.ref, "material://" + local.id];
    const more = Array.from({ length: 401 }, (_, i) => ({ projectId: a.unitId, kind: "input", recordType: "material" as const,
      ref: "material://a-" + i, metadata: {} }));
    for (const material of more) await store.createArtifact(material);
    await store.completeUnitRun(a.id, "completed", [shared.ref, ...more.map(({ ref }) => ref)], undefined, undefined, [
      { ...shared, projectId: a.unitId, files: [{ ref: "cas://a" }], lineage },
    ]);
    clock.advance(1);
    await store.createArtifact({ ...shared, projectId: b.unitId, files: [{ ref: "cas://b" }] });
    clock.advance(1);
    await store.createArtifact({ ...shared, projectId: other.id, files: [{ ref: "cas://unrelated" }] });
    await store.completeUnitRun(b.id, "completed", [shared.ref], undefined, undefined, [
      { ...shared, projectId: b.unitId, ref: "artifact://b" },
    ]);
    const result = await awaitDelivery(manager, first.id, row => row.status === "delivered");
    expect(result.payload).toMatchObject({ artifact_refs: [shared.ref], file_refs: ["cas://a"], lineage: [local.ref, "material://" + local.id] });
    expect(result.payload.material_refs).toEqual(more.slice(0, 100).map(({ ref }) => ref));
    const otherResult = await awaitDelivery(manager, second.id, row => row.status === "delivered");
    expect(otherResult.payload).toMatchObject({ artifact_refs: [shared.ref, "artifact://b"], material_refs: [], file_refs: ["cas://b"], lineage: [] });
    expect(await manager.listDeliveries(unrelated.id)).toEqual([]);
    expect((await manager.listDeliveries(created.id))[0].payload.lineage).toEqual([local.ref, "material://" + local.id]);
  } finally { await manager.close(); await store.close(); }
});

test("async replay after retry keeps the failed attempt's output owners, including a called Machine", async () => {
  const clock = new FakeClock();
  const store = await openAsyncStore(clock);
  let manager = new AsyncDeliveryWebhookManager(store, secret, async () => new Response("ok"));
  try {
    const system = await store.createBusinessSystem({ name: "replay" });
    const owner = await store.createProject({ name: "operator", businessSystemId: system.id });
    const producer = await store.createProject({ name: "machine", businessSystemId: system.id });
    const subscriptions = [];
    for (const project of [owner, producer]) {
      subscriptions.push(await manager.create({ businessSystemId: system.id, projectId: project.id,
        targetUrl: "https://receiver.example/hook", eventTypes: ["run.failed"], secretRef: "vault://test/delivery" }));
    }
    await manager.close();
    await store.createBusinessUnit({ id: "operator", name: "work", projectId: owner.id, businessSystemId: system.id,
      kind: "operator", status: "ready", metadata: {} });
    const run = await store.createBusinessRun({ businessSystemId: system.id });
    const unit = (await store.claimUnitRun(run.id, "operator", "claim"))!;
    const draft = { kind: "report", recordType: "artifact" as const, ref: "artifact://report", metadata: {} };
    await store.createArtifact({ ...draft, projectId: owner.id, files: [{ ref: "cas://own" }] });
    const machine = await store.createArtifact({ ...draft, projectId: producer.id, ref: "artifact://machine",
      producer: { machine: "worker", runId: run.id, unitRunId: unit.id, attempt: 1, callId: "call" } });
    const canonical = "artifact://" + machine.id;
    await store.completeUnitRun(unit.id, "failed", [draft.ref, canonical], "fixture", "claim");
    expect((await store.retryBusinessRun(run.id))?.status).toBe("queued");
    expect((await store.listUnitRuns(run.id))[0].outputs).toEqual([]);
    clock.advance(1);
    await store.createArtifact({ ...draft, projectId: producer.id, files: [{ ref: "cas://other" }],
      producer: { machine: "worker", runId: run.id, unitRunId: unit.id, attempt: 2, callId: "next" } });
    manager = new AsyncDeliveryWebhookManager(store, secret, async () => new Response("ok"));
    const [first, second] = await Promise.all(subscriptions.map(({ id }) => awaitDelivery(manager, id, row => row.status === "delivered")));
    expect(first.payload).toMatchObject({ artifact_refs: [draft.ref], file_refs: ["cas://own"] });
    expect(second.payload).toMatchObject({ artifact_refs: [canonical], file_refs: [] });
  } finally { await manager.close(); await store.close(); }
});
