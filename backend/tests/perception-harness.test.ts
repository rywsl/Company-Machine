import { describe, expect, test } from "bun:test";
import { officialHarness } from "../src/harness";
import {
  createPerceptionHarnessScheduler,
  deliverPerceptionWakeBoundary,
  perceptionHarnessCapabilities,
  recordDeepSeekOfflineReplay,
  validatePerceptionDecision,
  type PerceptionEvent,
  type PerceptionEventRead,
  type PerceptionEventStore,
} from "../src/perception-harness";

const decision = {
  decisionId: "d-1",
  taskRevision: 2,
  authorityEpoch: 5,
  surfaceGeneration: "surface-a",
  topologyRevision: 10,
  objectDependencies: [{ objectId: "target", objectRevision: 4 }],
  regionDependencies: [{ regionId: "toolbar", regionRevision: 8 }],
  eventCursor: 20,
  createdAt: 1000,
} as const;

function event(priority: PerceptionEvent["priority"], sequence: number, sourceGeneration = "surface-a"): PerceptionEvent {
  return {
    eventId: `e-${sequence}`, subscriptionId: "sub", sequence, sourceGeneration, priority,
    type: "change", observedAt: 1100, evidenceRefs: [], requiresAck: priority !== "P4",
  };
}

function readPage(input: Omit<PerceptionEventRead, "acknowledgedThrough" | "highWatermark"> & Partial<Pick<PerceptionEventRead, "acknowledgedThrough" | "highWatermark">>): PerceptionEventRead {
  return { ...input, acknowledgedThrough: input.acknowledgedThrough ?? 0, highWatermark: input.highWatermark ?? input.lastSequence };
}

function store(readPage: PerceptionEventRead, options: { blocked?: boolean } = {}) {
  const calls: string[] = [];
  const value: PerceptionEventStore = {
    read: async () => { calls.push("read"); return readPage; },
    ack: async (_id, through) => { calls.push(`ack:${through}`); return { acknowledgedThrough: through, blocked: false }; },
    hasBlockingEvents: async () => options.blocked ?? false,
  };
  return { value, calls };
}

describe("perception Harness boundaries", () => {
  test("declares turn-boundary wakeups and forbids control-plane model calls", () => {
    const capabilities = perceptionHarnessCapabilities({ transport: "acp", supportsResume: false, id: "deepseek-harness" });
    expect(capabilities.eventWakeup).toBe("between-turns");
    expect(capabilities.midTurnMessageInjection).toBe(false);
    expect(capabilities.resume).toBe(false);
    expect(capabilities.controlPlaneLlmCalls).toBe(false);
    expect(capabilities.supportsOfflineUsageReplay).toBe(true);
    const deepseek = officialHarness("deepseek-harness");
    const qwen = officialHarness("qwen-code");
    expect(deepseek?.perceptionCapabilities.supportsOfflineUsageReplay).toBe(true);
    expect(deepseek?.perceptionCapabilities.eventWakeup).toBe("between-turns");
    expect(qwen?.perceptionCapabilities.resume).toBe(false);
  });

  test("keeps a local decision valid across unrelated topology changes", () => {
    const result = validatePerceptionDecision(decision, {
      taskRevision: 2, authorityEpoch: 5, surfaceGeneration: "surface-a", topologyRevision: 11,
      eventCursor: 20, now: 1100, maxAgeMs: 1000,
    }, {
      objectRevision: () => 4, regionRevision: () => 8, relevantEventAfter: () => false,
    });
    expect(result.valid).toBe(true);
  });

  test("invalidates changed authority, expired decisions, and changed local dependencies", () => {
    const result = validatePerceptionDecision(decision, {
      taskRevision: 2, authorityEpoch: 6, surfaceGeneration: "surface-a", topologyRevision: 10,
      eventCursor: 20, now: 2101, maxAgeMs: 1000,
    }, {
      objectRevision: () => 5, regionRevision: () => 8, relevantEventAfter: () => false,
    });
    expect(result.valid).toBe(false);
    expect(result.expired).toBe(true);
    expect(result.reasons).toContain("authority-epoch-changed");
    expect(result.invalidObjects).toEqual(["target"]);
  });

  test("invalidates a decision when a newer event affects its dependencies", () => {
    const result = validatePerceptionDecision(decision, {
      taskRevision: 2, authorityEpoch: 5, surfaceGeneration: "surface-a", topologyRevision: 11,
      eventCursor: 21, now: 1100, maxAgeMs: 1000,
    }, {
      objectRevision: () => 4, regionRevision: () => 8, relevantEventAfter: (cursor) => cursor === 20,
    });
    expect(result.valid).toBe(false);
    expect(result.reasons).toContain("relevant-event-arrived");
  });

  test("delivers urgent events at the turn boundary and blocks on P0", async () => {
    const { value, calls } = store(readPage({ events: [event("P0", 21), event("P3", 22)], lastSequence: 22, blocked: false }));
    const delivered: string[] = [];
    const result = await deliverPerceptionWakeBoundary({
      store: value, subscriptionId: "sub", afterSequence: 20, sourceGeneration: "surface-a",
      onEvent: (item) => { delivered.push(item.eventId); },
    });
    expect(delivered).toEqual(["e-21", "e-22"]);
    expect(result.inputBlocked).toBe(true);
    expect(result.nextTurnWake).toBe(true);
    expect(result.acknowledgedThrough).toBe(22);
    expect(calls).toEqual(["read", "ack:22"]);
  });

  test("does not acknowledge or proceed through event gaps", async () => {
    const { value, calls } = store(readPage({ events: [], lastSequence: 30, blocked: false, gap: { code: "EVENT_GAP", from: 21, to: 23 } }));
    const result = await deliverPerceptionWakeBoundary({ store: value, subscriptionId: "sub", afterSequence: 20, sourceGeneration: "surface-a" });
    expect(result.inputBlocked).toBe(true);
    expect(result.eventGap?.code).toBe("EVENT_GAP");
    expect(calls).toEqual(["read"]);
  });

  test("a reliable low-priority event cannot be auto-acknowledged without a consumer", async () => {
    const calls: string[] = [];
    const value: PerceptionEventStore = {
      read: async () => readPage({ events: [{ ...event("P4", 21), requiresAck: true }], lastSequence: 21, highWatermark: 21, blocked: true }),
      ack: async (_id, through) => { calls.push(`ack:${through}`); return { acknowledgedThrough: through, blocked: false }; },
      hasBlockingEvents: async () => false,
    };
    const input = { store: value, subscriptionId: "sub", afterSequence: 20, sourceGeneration: "surface-a" };
    expect((await deliverPerceptionWakeBoundary(input)).inputBlocked).toBe(true);
    expect(calls).toEqual([]);
    await deliverPerceptionWakeBoundary({ ...input, onEvent: e => { calls.push(`handled:${e.sequence}`); } });
    expect(calls).toEqual(["handled:21", "ack:21"]);
  });

  test("acknowledges only the returned contiguous page when more events remain", async () => {
    const calls: string[] = [];
    const value: PerceptionEventStore = {
      read: async () => readPage({ events: [event("P3", 21), event("P3", 22)], lastSequence: 22, highWatermark: 24, blocked: false }),
      ack: async (_id, through) => { calls.push(`ack:${through}`); return { acknowledgedThrough: through, blocked: false }; },
      hasBlockingEvents: async () => false,
    };
    const result = await deliverPerceptionWakeBoundary({ store: value, subscriptionId: "sub", afterSequence: 20, sourceGeneration: "surface-a", onEvent: () => {} });
    expect(result.acknowledgedThrough).toBe(22);
    expect(result.nextTurnWake).toBe(true);
    expect(calls).toEqual(["ack:22"]);
  });

  test("resumes from the persisted acknowledgement and uses the page high watermark", async () => {
    const calls: string[] = [];
    const value: PerceptionEventStore = {
      read: async (_id, after = 0) => {
        calls.push(`read:${after}`);
        return readPage({ events: [event("P3", 11)], lastSequence: 11, acknowledgedThrough: 10, highWatermark: 14, blocked: false });
      },
      ack: async (_id, through) => { calls.push(`ack:${through}`); return { acknowledgedThrough: through, blocked: false }; },
      hasBlockingEvents: async () => false,
    };
    const delivered: number[] = [];
    const result = await deliverPerceptionWakeBoundary({
      store: value, subscriptionId: "sub", afterSequence: 0, sourceGeneration: "surface-a",
      onEvent: (item) => { delivered.push(item.sequence); },
    });
    expect(delivered).toEqual([11]);
    expect(result.acknowledgedThrough).toBe(11);
    expect(result.nextTurnWake).toBe(true);
    expect(calls).toEqual(["read:0", "ack:11"]);
  });

  test("leaves decision events unacknowledged when there is no delivery handler", async () => {
    const { value, calls } = store(readPage({ events: [event("P2", 21)], lastSequence: 21, blocked: true }));
    const result = await deliverPerceptionWakeBoundary({ store: value, subscriptionId: "sub", afterSequence: 20, sourceGeneration: "surface-a" });
    expect(result.inputBlocked).toBe(true);
    expect(result.acknowledgedThrough).toBeUndefined();
    expect(calls).toEqual(["read"]);
  });

  test("prevents event polling during an active Harness turn", async () => {
    const { value, calls } = store(readPage({ events: [], lastSequence: 0, blocked: false }));
    const scheduler = createPerceptionHarnessScheduler({ store: value, subscriptionId: "sub", sourceGeneration: "surface-a" });
    const endTurn = scheduler.beginTurn();
    await expect(scheduler.beforeTurn()).rejects.toThrow("between Harness turns");
    endTurn();
    await scheduler.beforeTurn();
    expect(calls).toEqual(["read"]);
  });

  test("an event budget publishes only a delivered prefix and never a speculative acknowledgement", async () => {
    const pending = [event("P3", 1), event("P1", 2), event("P2", 3)];
    const value: PerceptionEventStore = {
      read: async (_id, after = 0) => readPage({
        events: pending.filter(e => e.sequence > after), lastSequence: 3, blocked: true,
      }),
      ack: async (_id, through) => ({ acknowledgedThrough: through, blocked: through < 3 }),
      hasBlockingEvents: async () => true,
    };
    const scheduler = createPerceptionHarnessScheduler({ store: value, subscriptionId: "sub", sourceGeneration: "surface-a" });
    let publish!: () => void;
    const page = await scheduler.read(0, 128, () => 1, commit => { publish = commit; });
    expect(page).toMatchObject({ events: [pending[0]], readThrough: 1, inputBlocked: true, nextTurnWake: true });
    await expect(scheduler.ackRequested(1)).rejects.toThrow("outside the delivered cursor");
    publish();
    await expect(scheduler.ackRequested(2)).rejects.toThrow("outside the delivered cursor");
    await expect(scheduler.read(2)).rejects.toThrow("outside the acknowledged or delivered range");
    const exhausted = await scheduler.read(1, 128, () => 0);
    expect(exhausted).toMatchObject({ events: [], nextTurnWake: true, inputBlocked: true });
    expect(exhausted.readThrough).toBeUndefined();
    await expect(scheduler.ackRequested(2)).rejects.toThrow("outside the delivered cursor");
    await scheduler.ackRequested(1);
    const resumed = await scheduler.read();
    expect(resumed.events).toEqual(pending.slice(1));
    await scheduler.ackRequested(3);
    expect(scheduler.cursor).toBe(3);
  });

  test("supports explicit event-tool reads and only acknowledges a delivered cursor", async () => {
    const calls: string[] = [];
    const value: PerceptionEventStore = {
      read: async (_id, after = 0) => {
        calls.push(`read:${after}`);
        return readPage({ events: [event("P2", 1), event("P3", 2)], lastSequence: 2, highWatermark: 5, blocked: false });
      },
      ack: async (_id, through) => { calls.push(`ack:${through}`); return { acknowledgedThrough: through, blocked: false }; },
      hasBlockingEvents: async () => false,
    };
    const scheduler = createPerceptionHarnessScheduler({ store: value, subscriptionId: "sub", sourceGeneration: "surface-a" });
    const endTurn = scheduler.beginTurn();
    const page = await scheduler.read();
    expect(page.events.map((item) => item.sequence)).toEqual([1, 2]);
    expect(page.nextTurnWake).toBe(true);
    await expect(scheduler.acknowledge(3)).rejects.toThrow("outside the delivered cursor");
    await scheduler.acknowledge(2);
    endTurn();
    expect(scheduler.cursor).toBe(2);
    expect(calls).toEqual(["read:0", "ack:2"]);
  });

  test("records DeepSeek replay as estimated cost without claiming actual billing", () => {
    const usage: unknown[] = [];
    const receipt = recordDeepSeekOfflineReplay({ usage: (item) => usage.push(item) }, {
      requestId: "fixture-request", model: "deepseek-chat", modelVersion: "fixture-v1",
      inputTokens: 1000, outputTokens: 200, cacheHitTokens: 400, cacheMissTokens: 600, visualTokens: 0, decisionCount: 1,
    }, { currency: "CNY", cacheHitPerMillion: 0.2, cacheMissPerMillion: 2, outputPerMillion: 3 });
    expect(receipt.estimatedCost).toBeCloseTo(0.00188, 8);
    expect(usage).toHaveLength(1);
    expect(usage[0]).toMatchObject({ provider: "deepseek", estimatedCost: receipt.estimatedCost, currency: "CNY", decisionCount: 1 });
    expect(usage[0]).not.toHaveProperty("actualCost");
  });

  test("rejects inconsistent token splits in replay fixtures", () => {
    expect(() => recordDeepSeekOfflineReplay({ usage: () => {} }, {
      requestId: "bad", model: "deepseek-chat", inputTokens: 10, outputTokens: 0, cacheHitTokens: 4, cacheMissTokens: 4,
    }, { currency: "CNY", cacheHitPerMillion: 1, cacheMissPerMillion: 1, outputPerMillion: 1 })).toThrow("input token split");
  });
});
