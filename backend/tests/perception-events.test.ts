import { expect, test } from "bun:test";
import { ManagedDatabase } from "../src/sqlite";
import { AsyncPerceptionEventStore, PerceptionEventService, SyncPerceptionEventStore } from "../src/perception-events";
import type { AsyncStateDatabase } from "../src/state-database";
import { samplePerceptionWatch } from "../src/perception-watch";

function asyncDb(db: ManagedDatabase): AsyncStateDatabase {
  return {
    dialect: "sqlite",
    async exec(sql) { db.exec(sql); },
    query<T = any>(sql: string) {
      const statement = db.query<T>(sql);
      return { async all(...args: any[]) { return statement.all(...args); }, async get(...args: any[]) { return statement.get(...args) ?? null; }, async run(...args: any[]) { const r = statement.run(...args); return { changes: r.changes, lastInsertRowid: Number(r.lastInsertRowid) }; } };
    },
    async transaction<T>(work: (database: AsyncStateDatabase) => Promise<T>) { return db.transaction(() => work(this as unknown as AsyncStateDatabase)).immediate(); },
    async close() { db.close(); },
  };
}
const event = (priority: "P0" | "P1" | "P2" | "P3" | "P4", type = "change", requiresAck = false) => ({
  sourceGeneration: "generation-1", priority, type, observedAt: 100, evidenceRefs: ["frame:2"], requiresAck,
});

test("subscriptions persist and bind to the scope and source generation", async () => {
  const db = new ManagedDatabase(":memory:");
  const service = new PerceptionEventService(new SyncPerceptionEventStore(db));
  const a = await service.bind({ runId: "run-a", surfaceId: "surface-a" }, "generation-1", 1);
  const b = await service.bind({ runId: "run-a", surfaceId: "surface-a" }, "generation-1", 2);
  const c = await service.bind({ runId: "run-a", surfaceId: "surface-a" }, "generation-2", 3);
  expect(a).toMatchObject({ status: "active", sourceGeneration: "generation-1" });
  expect(b.subscriptionId).toBe(a.subscriptionId);
  expect(c.subscriptionId).not.toBe(a.subscriptionId);
  db.close();
});

test("critical events are at-least-once, block execution, and ack advances only through a valid range", async () => {
  const db = new ManagedDatabase(":memory:");
  const service = new PerceptionEventService(new SyncPerceptionEventStore(db));
  const sub = await service.bind({ runId: "run-a" }, "generation-1", 1);
  const p3 = await service.append(sub.subscriptionId, event("P3", "progress"));
  const p1 = await service.append(sub.subscriptionId, event("P1", "dialog.error"));
  expect(p1.requiresAck).toBe(true);
  expect(await service.read(sub.subscriptionId, 0)).toMatchObject({ events: [{ sequence: p3.sequence }, { sequence: p1.sequence }], blocked: true });
  expect(() => service.ack(sub.subscriptionId, 3)).toThrow();
  expect(await service.ack(sub.subscriptionId, p1.sequence)).toEqual({ acknowledgedThrough: 2, blocked: false });
  expect(await service.read(sub.subscriptionId, 0)).toMatchObject({ events: [], acknowledgedThrough: 2, highWatermark: 2 });
  const reopened = new PerceptionEventService(new SyncPerceptionEventStore(db));
  const rebound = await reopened.bind({ runId: "run-a" }, "generation-1", 2);
  expect(rebound.subscriptionId).toBe(sub.subscriptionId);
  expect(await reopened.read(rebound.subscriptionId, 0)).toMatchObject({ acknowledgedThrough: 2, highWatermark: 2 });
  expect((await service.append(sub.subscriptionId, event("P2", "next-stage", true))).sequence).toBe(3);
  expect((await service.read(sub.subscriptionId, 2)).lastSequence).toBe(3);
  db.close();
});

test("buffer overflow reports EVENT_GAP and preserves queued critical events", async () => {
  const db = new ManagedDatabase(":memory:");
  const service = new PerceptionEventService(new SyncPerceptionEventStore(db), { maxBufferedEvents: 2 });
  const sub = await service.bind({ runId: "run-a" }, "generation-1", 1);
  const first = await service.append(sub.subscriptionId, event("P3", "progress-1"));
  await service.append(sub.subscriptionId, event("P1", "alert"));
  await service.append(sub.subscriptionId, event("P3", "progress-2"));
  const read = await service.read(sub.subscriptionId, 0);
  expect(read.gap).toMatchObject({ code: "EVENT_GAP", from: first.sequence, to: first.sequence });
  expect(read.events.map(e => e.type)).toEqual(["alert", "progress-2"]);
  expect(read.blocked).toBe(true);
  expect((await service.ack(sub.subscriptionId, read.lastSequence)).blocked).toBe(false);
  db.close();
});

test("overflow with only critical backlog records a blocking gap and fails closed", async () => {
  const db = new ManagedDatabase(":memory:");
  const service = new PerceptionEventService(new SyncPerceptionEventStore(db), { maxBufferedEvents: 1 });
  const sub = await service.bind({ runId: "run-a" }, "generation-1", 1);
  await service.append(sub.subscriptionId, event("P0", "user-takeover"));
  expect(() => service.append(sub.subscriptionId, event("P1", "dialog-error"))).toThrow("PERCEPTION_EVENT_PERSISTENCE_FAILED:EVENT_GAP");
  expect(await service.read(sub.subscriptionId, 0)).toMatchObject({ gap: { code: "EVENT_GAP" }, events: [{ type: "user-takeover" }], blocked: true, lastSequence: 1 });
  await service.ack(sub.subscriptionId, 1);
  const gap = await service.read(sub.subscriptionId, 1);
  expect(await service.ack(sub.subscriptionId, gap.lastSequence)).toMatchObject({ blocked: false });
  db.close();
});

test("ack-required P3 completion survives P3 pressure and acknowledgements are idempotent", async () => {
  const db = new ManagedDatabase(":memory:");
  const service = new PerceptionEventService(new SyncPerceptionEventStore(db), { maxBufferedEvents: 2 });
  const sub = await service.bind({ runId: "run-p3-reliable" }, "generation-1", 1);
  const verified = await service.append(sub.subscriptionId, event("P3", "VERIFIED", true));
  const progress = await service.append(sub.subscriptionId, event("P3", "progress-1"));
  await service.append(sub.subscriptionId, event("P3", "progress-2"));
  const read = await service.read(sub.subscriptionId, 0);
  expect(read.gap).toMatchObject({ code: "EVENT_GAP", from: progress.sequence, to: progress.sequence });
  expect(read.events.map(item => item.type)).toEqual(["VERIFIED", "progress-2"]);
  expect(read.events[0]).toMatchObject({ sequence: verified.sequence, requiresAck: true });
  expect(read.blocked).toBe(true);
  expect(await service.ack(sub.subscriptionId, verified.sequence)).toEqual({ acknowledgedThrough: verified.sequence, blocked: true });
  expect(await service.ack(sub.subscriptionId, verified.sequence)).toEqual({ acknowledgedThrough: verified.sequence, blocked: true });
  expect(await service.ack(sub.subscriptionId, read.lastSequence)).toEqual({ acknowledgedThrough: read.lastSequence, blocked: false });
  expect(await service.ack(sub.subscriptionId, read.lastSequence)).toEqual({ acknowledgedThrough: read.lastSequence, blocked: false });
  db.close();
});

test("async storage applies the same durable event and acknowledgement contract", async () => {
  const db = new ManagedDatabase(":memory:");
  const store = new AsyncPerceptionEventStore(asyncDb(db));
  await store.initialize();
  const service = new PerceptionEventService(store);
  const sub = await service.bind({ runId: "run-async" }, "generation-1", 1);
  const saved = await service.append(sub.subscriptionId, event("P2", "stage-complete", true));
  expect(await service.read(sub.subscriptionId)).toMatchObject({ events: [{ eventId: saved.eventId, requiresAck: true }], blocked: true });
  expect(await service.ack(sub.subscriptionId, saved.sequence)).toEqual({ acknowledgedThrough: 1, blocked: false });
  expect(await service.read(sub.subscriptionId, 0)).toMatchObject({ events: [], acknowledgedThrough: 1, highWatermark: 1 });
  const overflow = new PerceptionEventService(store, { maxBufferedEvents: 1 });
  const full = await overflow.bind({ runId: "run-full" }, "generation-1", 2);
  await overflow.append(full.subscriptionId, event("P0", "user-takeover"));
  await expect(overflow.append(full.subscriptionId, event("P1", "dialog-error"))).rejects.toThrow("PERCEPTION_EVENT_PERSISTENCE_FAILED:EVENT_GAP");
  expect(await overflow.read(full.subscriptionId, 0)).toMatchObject({ gap: { code: "EVENT_GAP" }, blocked: true });
  db.close();
});

test("async storage preserves ack-required P3 completion under pressure", async () => {
  const db = new ManagedDatabase(":memory:");
  const store = new AsyncPerceptionEventStore(asyncDb(db));
  await store.initialize();
  const service = new PerceptionEventService(store, { maxBufferedEvents: 2 });
  const sub = await service.bind({ runId: "run-async-p3" }, "generation-1", 1);
  const verified = await service.append(sub.subscriptionId, event("P3", "VERIFIED", true));
  const progress = await service.append(sub.subscriptionId, event("P3", "progress-1"));
  await service.append(sub.subscriptionId, event("P3", "progress-2"));
  const read = await service.read(sub.subscriptionId, 0);
  expect(read.gap).toMatchObject({ code: "EVENT_GAP", from: progress.sequence, to: progress.sequence });
  expect(read.events.map(item => item.type)).toEqual(["VERIFIED", "progress-2"]);
  expect(read.events[0]).toMatchObject({ sequence: verified.sequence, requiresAck: true });
  expect(await service.ack(sub.subscriptionId, verified.sequence)).toMatchObject({ acknowledgedThrough: verified.sequence, blocked: true });
  expect(await service.ack(sub.subscriptionId, verified.sequence)).toMatchObject({ acknowledgedThrough: verified.sequence, blocked: true });
  expect(await service.ack(sub.subscriptionId, read.lastSequence)).toMatchObject({ acknowledgedThrough: read.lastSequence, blocked: false });
  expect(await service.ack(sub.subscriptionId, read.lastSequence)).toMatchObject({ acknowledgedThrough: read.lastSequence, blocked: false });
  db.close();
});

test("long watches report progress, stall, target closure candidates, and verified completion", () => {
  const request = { timeoutMs: 600_000, stallTimeoutMs: 30_000, completion: { onTargetClosed: "verify-output" as const, expectedArtifact: "approved.zip" }, notify: ["STALLED", "COMPLETION_CANDIDATE", "VERIFIED"] as const };
  const started = samplePerceptionWatch(undefined, { observedAt: 10, progress: 0, observationAvailable: true }, request);
  const progress = samplePerceptionWatch(started, { observedAt: 20, progress: 0.5, observationAvailable: true }, request);
  expect(progress).toMatchObject({ state: "PROGRESS", lastProgressAt: 20 });
  const stalled = samplePerceptionWatch(progress, { observedAt: 30_020, progress: 0.5, observationAvailable: true }, request);
  expect(stalled).toMatchObject({ state: "STALLED", notify: true, terminal: false });
  const closed = samplePerceptionWatch(stalled, { observedAt: 30_030, targetClosed: true, observationAvailable: true }, request);
  expect(closed).toMatchObject({ state: "COMPLETION_CANDIDATE", notify: true, terminal: false });
  const verified = samplePerceptionWatch(closed, { observedAt: 30_040, completed: true, artifactVerified: true, evidenceRefs: ["artifact:sha256:abc"] }, request);
  expect(verified).toMatchObject({ state: "VERIFIED", notify: true, terminal: true, evidenceRefs: ["artifact:sha256:abc"] });
});

test("a watch bounds retained references and distinguishes closure from an unverified result", () => {
  const request = { timeoutMs: 60_000 };
  let state = samplePerceptionWatch(undefined, { observedAt: 0 }, request);
  for (let tick = 1; tick <= 1_000; ++tick) {
    state = samplePerceptionWatch(state, { observedAt: tick, progress: tick, evidenceRefs: ["e" + tick] }, request);
  }
  expect(state.evidenceRefs.length).toBe(64);
  expect(state.evidenceRefs[0]).toBe("e1000");
  expect(() => samplePerceptionWatch(state, { observedAt: 999, completed: true, artifactVerified: true }, request)).toThrow();
  expect(() => samplePerceptionWatch(state, { observedAt: 1_001, progress: NaN }, request)).toThrow();
  expect(samplePerceptionWatch(state, { observedAt: 1_001, targetClosed: true }, request).state).toBe("TARGET_CLOSED");
  expect(samplePerceptionWatch(state, { observedAt: 1_001, completed: true }, request))
    .toMatchObject({ state: "COMPLETION_CANDIDATE", terminal: false });
});

test("watch timeout, lost observation, and cancellation do not imply task success", () => {
  const request = { timeoutMs: 100, stallTimeoutMs: 50 };
  const started = samplePerceptionWatch(undefined, { observedAt: 1, observationAvailable: true }, request);
  expect(samplePerceptionWatch(started, { observedAt: 50, observationAvailable: false }, request).state).toBe("OBSERVATION_LOST");
  expect(samplePerceptionWatch(started, { observedAt: 101, observationAvailable: true }, request)).toMatchObject({ state: "TIMEOUT", terminal: true });
  expect(samplePerceptionWatch(started, { observedAt: 2, cancelled: true }, request)).toMatchObject({ state: "CANCELLED", terminal: true });
});
