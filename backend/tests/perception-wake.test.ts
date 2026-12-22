import { expect, test } from "bun:test";
import { ManagedDatabase } from "../src/sqlite";
import { AsyncPerceptionEventStore, PerceptionEventService, SyncPerceptionEventStore, type PerceptionEvent, type PerceptionEventRead } from "../src/perception-events";
import { hasWaitingPerception, PerceptionWakeScheduler, type PerceptionWakeBinding, type PerceptionWakeScope } from "../src/perception-wake";
import type { AsyncStateDatabase } from "../src/state-database";

function asyncDb(db: ManagedDatabase): AsyncStateDatabase {
  return {
    dialect: "sqlite",
    async exec(sql) { db.exec(sql); },
    query<T = any>(sql: string) {
      const statement = db.query<T>(sql);
      return { async all(...args: any[]) { return statement.all(...args); }, async get(...args: any[]) { return statement.get(...args) ?? null; }, async run(...args: any[]) { const result = statement.run(...args); return { changes: result.changes, lastInsertRowid: Number(result.lastInsertRowid) }; } };
    },
    async transaction<T>(work: (database: AsyncStateDatabase) => Promise<T>) { return db.transaction(() => work(this as unknown as AsyncStateDatabase)).immediate(); },
    async close() { db.close(); },
  };
}

const scope: PerceptionWakeScope = { businessSystemId: "biz", projectId: "project", unitId: "operator", runId: "run", unitRunId: "attempt-row", attempt: 1 };
const binding: PerceptionWakeBinding = {
  sessionId: "official-session", leaseId: "lease", surfaceId: "surface", kind: "desktop", sourceGeneration: "generation-1",
  expiresAt: 20_000, eventTypes: ["VERIFIED", "FAILED"], watch: { completion: "settled" }, focus: ["export"], purpose: "await export", startedAt: 100,
};
const completion = { sourceGeneration: "generation-1", priority: "P2" as const, type: "VERIFIED", observedAt: 200, evidenceRefs: ["frame:2"], requiresAck: true };

test("durable append pulses a registered waiter and returns only a wake receipt", async () => {
  const db = new ManagedDatabase(":memory:");
  const events = new PerceptionEventService(new SyncPerceptionEventStore(db));
  const sub = await events.bind({ runId: scope.runId, unitRunId: scope.unitRunId, surfaceId: binding.surfaceId }, binding.sourceGeneration, 100);
  const wake = new PerceptionWakeScheduler(db, events, () => 100);
  await wake.watch(scope, sub.subscriptionId, binding);
  expect(hasWaitingPerception(db, scope, 100)).toBe(true);
  const pending = wake.waitForWake(scope, { active: () => true });
  const saved = await events.append(sub.subscriptionId, completion);
  await wake.event(scope, sub.subscriptionId, saved);
  await expect(pending).resolves.toEqual({ sessionId: "official-session", leaseId: "lease", surfaceId: "surface", kind: "desktop", eventTypes: ["VERIFIED"], through: saved.sequence });
  db.close();
});

test("restart recovery finds committed events without a live pulse", async () => {
  const db = new ManagedDatabase(":memory:");
  const events = new PerceptionEventService(new SyncPerceptionEventStore(db));
  const sub = await events.bind({ runId: scope.runId, unitRunId: scope.unitRunId, surfaceId: binding.surfaceId }, binding.sourceGeneration, 100);
  const beforeRestart = new PerceptionWakeScheduler(db, events, () => 100);
  await beforeRestart.watch(scope, sub.subscriptionId, binding);
  await events.append(sub.subscriptionId, completion);
  beforeRestart.close();
  const afterRestart = new PerceptionWakeScheduler(db, new PerceptionEventService(new SyncPerceptionEventStore(db)), () => 100);
  await expect(afterRestart.restoreWait(scope, { active: () => true })).resolves.toMatchObject({ sessionId: "official-session", through: 1, eventTypes: ["VERIFIED"] });
  afterRestart.close();
  db.close();
});

test("events committed during model reasoning remain queued until the turn ends", async () => {
  const db = new ManagedDatabase(":memory:");
  const events = new PerceptionEventService(new SyncPerceptionEventStore(db));
  const sub = await events.bind({ runId: scope.runId }, binding.sourceGeneration, 100);
  const wake = new PerceptionWakeScheduler(db, events, () => 100);
  await wake.watch(scope, sub.subscriptionId, binding);
  const endTurn = wake.beginTurn(scope);
  let resumed = false;
  const pending = wake.waitForWake(scope).then(value => { resumed = true; return value; });
  const saved = await events.append(sub.subscriptionId, completion);
  await wake.event(scope, sub.subscriptionId, saved);
  await Promise.resolve();
  expect(resumed).toBe(false);
  endTurn();
  await expect(pending).resolves.toMatchObject({ through: 1, sessionId: "official-session" });
  wake.close();
  db.close();
});

test("cancellation and authority release stop waits without granting input", async () => {
  const db = new ManagedDatabase(":memory:");
  const events = new PerceptionEventService(new SyncPerceptionEventStore(db));
  const sub = await events.bind({ runId: scope.runId }, binding.sourceGeneration, 100);
  const wake = new PerceptionWakeScheduler(db, events, () => 100);
  await wake.watch(scope, sub.subscriptionId, binding);
  const controller = new AbortController();
  const pending = wake.waitForWake(scope, { signal: controller.signal });
  controller.abort();
  await expect(pending).resolves.toBeUndefined();
  const second = wake.waitForWake(scope);
  await wake.release({ unitRunId: scope.unitRunId, attempt: scope.attempt });
  await expect(second).resolves.toBeUndefined();
  expect(hasWaitingPerception(db, scope)).toBe(false);
  wake.close();
  db.close();
});

test("async database persists waits for a new scheduler instance", async () => {
  const db = new ManagedDatabase(":memory:");
  const store = new AsyncPerceptionEventStore(asyncDb(db));
  await store.initialize();
  const events = new PerceptionEventService(store);
  const sub = await events.bind({ runId: scope.runId }, binding.sourceGeneration, 100);
  const first = new PerceptionWakeScheduler(asyncDb(db), events, () => 100);
  await first.watch(scope, sub.subscriptionId, binding);
  await events.append(sub.subscriptionId, completion);
  first.close();
  const recovered = new PerceptionWakeScheduler(asyncDb(db), events, () => 100);
  await expect(recovered.restoreWait(scope)).resolves.toMatchObject({ through: 1, sessionId: "official-session" });
  recovered.close();
  db.close();
});

test("high priority revocation wakes even when the watcher filters other event types", async () => {
  const db = new ManagedDatabase(":memory:");
  const events = new PerceptionEventService(new SyncPerceptionEventStore(db));
  const sub = await events.bind({ runId: scope.runId }, binding.sourceGeneration, 100);
  const wake = new PerceptionWakeScheduler(db, events, () => 100);
  await wake.watch(scope, sub.subscriptionId, binding);
  const pending = wake.waitForWake(scope);
  const saved = await events.append(sub.subscriptionId, { ...completion, type: "user_takeover", priority: "P0", requiresAck: true });
  await wake.event(scope, sub.subscriptionId, saved);
  await expect(pending).resolves.toMatchObject({ through: 1, eventTypes: ["user_takeover"] });
  wake.close();
  db.close();
});

test("drains all pages and matches a completion beyond the first event page", async () => {
  const db = new ManagedDatabase(":memory:");
  const pageEvent = (sequence: number, type: string): PerceptionEvent => ({
    eventId: `page-${sequence}`, subscriptionId: "paged-sub", sequence, sourceGeneration: binding.sourceGeneration,
    priority: "P4", type, observedAt: sequence, evidenceRefs: [], requiresAck: false,
  });
  const events = new PerceptionEventService({
    bind: () => { throw new Error("unused"); }, append: () => { throw new Error("unused"); },
    async read(_id, after, limit): Promise<PerceptionEventRead> {
      if (after === 0) return { events: Array.from({ length: Math.min(limit, 4096) }, (_, index) => pageEvent(index + 1, "animation")), lastSequence: 4096, acknowledgedThrough: 0, highWatermark: 4100, blocked: false };
      return { events: [4097, 4098, 4099, 4100].map(sequence => pageEvent(sequence, sequence === 4100 ? "VERIFIED" : "animation")), lastSequence: 4100, acknowledgedThrough: 0, highWatermark: 4100, blocked: false };
    }, ack: () => ({ acknowledgedThrough: 0, blocked: false }), hasBlockingEvents: () => false, close: () => {},
  });
  const sub = { subscriptionId: "paged-sub" };
  const wake = new PerceptionWakeScheduler(db, events, () => 100);
  await wake.watch(scope, sub.subscriptionId, binding);
  const receipt = await wake.restoreWait(scope);
  expect(receipt).toMatchObject({ through: 4100, eventTypes: ["VERIFIED"] });
  wake.close();
  db.close();
});

test("an ordinary event outside the watch criteria does not wake the Operator", async () => {
  const db = new ManagedDatabase(":memory:");
  const events = new PerceptionEventService(new SyncPerceptionEventStore(db));
  const sub = await events.bind({ runId: scope.runId }, binding.sourceGeneration, 100);
  const wake = new PerceptionWakeScheduler(db, events, () => 100);
  await wake.watch(scope, sub.subscriptionId, binding);
  const controller = new AbortController();
  const pending = wake.waitForWake(scope, { signal: controller.signal });
  const saved = await events.append(sub.subscriptionId, { sourceGeneration: binding.sourceGeneration, priority: "P4", type: "animation", observedAt: 150, evidenceRefs: [], requiresAck: false });
  await wake.event(scope, sub.subscriptionId, saved);
  await Promise.resolve();
  controller.abort();
  await expect(pending).resolves.toBeUndefined();
  wake.close();
  db.close();
});

test("acknowledged history is not misreported as an event gap", async () => {
  const db = new ManagedDatabase(":memory:");
  const events = new PerceptionEventService(new SyncPerceptionEventStore(db));
  const sub = await events.bind({ runId: scope.runId }, binding.sourceGeneration, 100);
  const old = await events.append(sub.subscriptionId, { ...completion, type: "VERIFIED" });
  await events.ack(sub.subscriptionId, old.sequence);
  const wake = new PerceptionWakeScheduler(db, events, () => 100);
  await wake.watch(scope, sub.subscriptionId, binding);
  const pending = wake.waitForWake(scope);
  const next = await events.append(sub.subscriptionId, { ...completion, type: "FAILED", priority: "P1" });
  await wake.event(scope, sub.subscriptionId, next);
  await expect(pending).resolves.toMatchObject({ through: 2, eventTypes: ["FAILED"] });
  wake.close();
  db.close();
});
