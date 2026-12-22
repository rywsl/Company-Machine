import { expect, test } from "bun:test";
import { PerceptionEventService, SyncPerceptionEventStore } from "../src/perception-events";
import { PerceptionLeaseManager } from "../src/perception-lease";
import { PerceptionScheduler } from "../src/perception-scheduler";
import { PerceptionSharing, type CaptureIdentity } from "../src/perception-sharing";
import { ManagedDatabase } from "../src/sqlite";

const width = 160, height = 90, agents = 32, rounds = 24;
const reservation = { memoryBytes: 128 * 1024, gpuBytes: 64 * 1024 };
const idle = { active: 0, pending: 0, gpuBytes: 0, memoryBytes: 0 };
const indices = (length: number) => Array.from({ length }, (_, i) => i);

function gate() {
  let open!: () => void;
  const ready = new Promise<void>(resolve => { open = resolve; });
  return { open, ready };
}

function report(scenario: string, result: object) {
  // Ordinary acceptance runs do not write files or produce benchmark output.
  if (process.env.MAO_SHARING_STRESS_REPORT === "1")
    process.stdout.write(JSON.stringify({ scenario, ...result }) + "\n");
}

function limits(slots: number, maxPending: number) {
  return { concurrency: slots, maxPending,
    memoryBytes: reservation.memoryBytes * slots, gpuBytes: reservation.gpuBytes * slots };
}

function identity(source: object, agent: number): CaptureIdentity {
  return { source, sourceId: "screen", generation: "g1", scope: "business/project/window",
    isolationDomain: "main", permissions: "observe", sharingPolicy: "capture", leaseId: "agent-" + agent };
}

function request(signal: AbortSignal) {
  return { sourceGeneration: "g1", signal, shareable: true };
}

function sample(sequence: number, group: number, producer: number) {
  // Identical adjacent frames deliberately come from different source reads.
  const pixel = group * 16 + Math.floor((sequence - 1) / 2);
  return {
    sourceGeneration: "g1", sourceSequence: sequence, independent: true,
    input: { width, height, rgb: new Uint8Array(width * height * 3).fill(pixel),
      elements: [{ role: "button", box: [group, 0, 10, 12], publicLabel: "panel-" + group, teaching: producer }],
      previous: producer },
    memory: producer, topology: producer, encoding: producer, experience: producer,
  };
}

async function runOrder(shared: boolean, reversed: boolean) {
  const sharing = new PerceptionSharing(), source = {};
  const scheduler = new PerceptionScheduler(limits(agents, agents));
  const db = new ManagedDatabase(":memory:");
  const events = new PerceptionEventService(new SyncPerceptionEventStore(db));
  const manager = new PerceptionLeaseManager({
    authorize: async scope => ({
      sourceGeneration: scope.sourceGeneration, isolationDomain: scope.isolationDomain,
      sharingPolicy: shared && Number(scope.agentId) < 28 ? "capture" : "private",
      permissions: {
        observe: true, continuous: true, pixels: Number(scope.agentId) >= 16 && Number(scope.agentId) < 24,
        annotate: false, experience: false, input: false, execute: false, persist: false,
      },
      budget: {
        maxCaptureRate: 30, maxInferenceRate: 0, maxLeaseDurationMs: 60_000,
        maxGpuMemoryBytes: reservation.gpuBytes, maxRetainedEvidenceBytes: reservation.memoryBytes,
        maxNewTokensPerDecision: 8, maxVisualTokensPerMinute: 0, maxImagesPerDecision: 0,
        maxImagesPerMinute: 0, maxTaskCost: 1,
      },
    }),
  });
  let sequence = 0, peakReads = 0, reads = 0;
  const timings: number[] = [];
  try {
    const consumers = await Promise.all(indices(agents).map(async index => {
      // Compared with agents 0..7, each cohort changes a single boundary.
      const group = index < 24 ? Math.floor(index / 8) : index < 28 ? 3 : index - 24;
      const scope = {
        businessId: "business", projectId: group === 3 ? "other" : "project", agentId: String(index),
        taskId: "task-" + index, runId: "run-" + index, attemptId: "attempt-" + index,
        surfaceId: "screen", sourceGeneration: "g1", isolationDomain: group === 1 ? "other" : "main",
      };
      const lease = await manager.start({ scope, mode: "continuous", purpose: "observe", focus: ["panel-" + group] });
      const { leaseId, isolationDomain, sharingPolicy, permissions } = lease;
      expect(() => manager.assert(leaseId, { ...scope, agentId: "outside" }, "observe")).toThrow("DENIED");
      expect(() => manager.assert(leaseId, scope, "execute")).toThrow("DENIED");
      if (group === 2) expect(manager.assert(leaseId, scope, "pixels")).toBe(true);
      else expect(() => manager.assert(leaseId, scope, "pixels")).toThrow("DENIED");
      const { subscriptionId } = await events.bind(scope, "g1");
      const read = sharing.wrap({
        ...identity(source, index), leaseId, isolationDomain, sharingPolicy,
        scope: JSON.stringify([scope.businessId, scope.projectId, scope.surfaceId]),
        permissions: JSON.stringify(permissions),
      }, () => manager.assert(leaseId, scope, "observe"), async () => {
        reads++;
        peakReads = Math.max(peakReads, sharing.stats().inFlight);
        return sample(sequence, group, index);
      });
      return { index, group, read, lease, subscriptionId, history: index + 1, revision: 0, digest: "" };
    }));
    const order = reversed ? [...consumers].reverse() : consumers;
    // Exhausting one decision and acknowledging one event cannot affect peers.
    expect(manager.charge(consumers[0].lease.leaseId, { newTokens: 8 })).toBe(true);
    expect(manager.charge(consumers[0].lease.leaseId, { newTokens: 1 })).toBe(false);
    for (const consumer of consumers.slice(1)) expect(manager.charge(consumer.lease.leaseId, { newTokens: 8 })).toBe(true);
    const start = performance.now();
    for (sequence = 1; sequence <= rounds; sequence++) {
      const jobs = order.map(consumer => {
        const { leaseId, budget } = consumer.lease;
        const submitted = performance.now();
        return scheduler.run({ leaseId, priority: "watch", timeoutMs: 10_000, budget, ...reservation }, async (_, signal) => {
          expect(manager.charge(leaseId, { captureRate: 1 })).toBe(true);
          const frame = await consumer.read(request(signal));
          const { input, pixelDigest } = frame;
          expect(frame.sourceSequence).toBe(sequence);
          expect(Object.keys(frame).sort()).toEqual(["independent", "input", "pixelDigest", "sourceGeneration", "sourceSequence"]);
          expect("previous" in input).toBe(false);
          const element = input.elements![0];
          expect("teaching" in element).toBe(false);
          const pixel = consumer.group * 16 + Math.floor((sequence - 1) / 2);
          expect([input.rgb[0], input.rgb.at(-1), element.box![0], element.publicLabel])
            .toEqual([pixel, pixel, consumer.group, "panel-" + consumer.group]);
          // Test-only state recurrence. No encoder or live workspace is invoked.
          consumer.history = (Math.imul(consumer.history, 31) + input.rgb[0]) >>> 0;
          if (consumer.digest !== pixelDigest) consumer.revision++;
          consumer.digest = pixelDigest;
          input.rgb.fill(255);
          element.box![0] = 255;
          scheduler.mark(leaseId, "delivery");
          timings.push(performance.now() - submitted);
        });
      });
      await Promise.all(jobs);
      expect(scheduler.stats()).toEqual(idle);
      expect(sharing.stats().inFlight).toBe(0);
    }
    const elapsedMs = performance.now() - start;
    for (const { subscriptionId, index } of order) {
      await events.append(subscriptionId, { type: "alert-" + index, priority: "P1", requiresAck: true,
        sourceGeneration: "g1", observedAt: 1, evidenceRefs: ["private-" + index] });
      if (index % 2 === 0) await events.ack(subscriptionId, 1);
    }
    for (const { subscriptionId, index, revision, lease } of consumers) {
      const record = await events.read(subscriptionId);
      expect(record.acknowledgedThrough).toBe(index % 2 === 0 ? 1 : 0);
      expect(record.events.map(e => e.evidenceRefs)).toEqual(index % 2 === 0 ? [] : [["private-" + index]]);
      expect(scheduler.rates(lease.leaseId).delivery.count).toBe(rounds);
      expect(revision).toBe(rounds / 2);
    }
    const captures = (shared ? 8 : agents) * rounds;
    expect(reads).toBe(captures);
    expect(sharing.stats()).toEqual({ captures, checks: captures, joined: agents * rounds - captures, inFlight: 0 });
    timings.sort((a, b) => a - b);
    const percentile = (p: number) => timings[Math.ceil(timings.length * p) - 1];
    report(!shared ? "private" : reversed ? "sharedReverse" : "sharedForward", {
      agents, rounds, width, height, deliveries: timings.length, peakReads, ...sharing.stats(),
      elapsedMs, latencyMs: { p50: percentile(.5), p95: percentile(.95), p99: percentile(.99) },
      subscriptions: consumers.length, acknowledged: consumers.length / 2,
    });
    return consumers.map(({ history, revision, digest }) => ({ history, revision, digest }));
  } finally {
    manager.close();
    db.close();
  }
}

test("shared captures stay isolated under multi-agent load and reversed ordering", { timeout: 30_000 }, async () => {
  const reference = await runOrder(false, false);
  expect(new Set(reference.slice(0, 8).map(item => item.history)).size).toBe(8);
  expect(await runOrder(true, false)).toEqual(reference);
  expect(await runOrder(true, true)).toEqual(reference);
});

test("revocation cancellation and failed capture retries isolate concurrent consumers", async () => {
  const sharing = new PerceptionSharing(), source = {};
  const started = gate(), release = gate();
  const controllers = indices(agents).map(() => new AbortController());
  const allowed = new Set(indices(agents));
  let attempt = 0;
  const readers = indices(agents).map(index => sharing.wrap(identity(source, index), () => allowed.has(index), async () => {
    attempt++;
    if (attempt === 1) {
      started.open();
      await release.ready;
    }
    if (attempt === 2) throw new Error("injected capture failure");
    return sample(attempt, 0, index);
  }));
  const read = (index: number) => readers[index](request(controllers[index].signal));
  const first = Promise.allSettled(indices(agents).map(read));
  await started.ready;
  expect(sharing.stats().joined).toBe(agents - 1);
  // Cancel the producer's lease while other authorized readers remain.
  for (const index of [0, 1]) {
    allowed.delete(index);
    sharing.revoke(identity(source, index).leaseId);
  }
  allowed.delete(2); // No notification. Delivery must independently reauthorize.
  controllers[3].abort();
  release.open();
  const outcomes = await first;
  for (const [index, result] of outcomes.entries()) {
    if (index < 4) expect(result).toMatchObject({ status: "rejected", reason: { code: "PERCEPTION_CAPTURE_DENIED" } });
    else expect(result).toMatchObject({ status: "fulfilled", value: { sourceSequence: 1 } });
  }
  expect(sharing.stats().inFlight).toBe(0);
  for (const index of [0, 1, 2]) await expect(read(index)).rejects.toMatchObject({ code: "PERCEPTION_CAPTURE_DENIED" });
  const remaining = indices(agents).slice(4);
  const failed = await Promise.allSettled(remaining.map(read));
  for (const result of failed)
    expect(result).toMatchObject({ status: "rejected", reason: { message: "injected capture failure" } });
  expect(sharing.stats().inFlight).toBe(0);
  // Explicit caller retry of a read only, never an action replay.
  const recovered = await Promise.all(remaining.map(read));
  expect(recovered.every(frame => frame.sourceSequence === 3)).toBe(true);
  expect(sharing.stats()).toEqual({ captures: 3, checks: 2, joined: 85, inFlight: 0 });
  report("faults", {
    consumers: agents, ...sharing.stats(), revoked: 3, cancelled: 1,
    initialSuccess: outcomes.filter(r => r.status === "fulfilled").length,
    deniedBeforeRetry: agents - allowed.size, failedConsumers: failed.length, explicitRetries: remaining.length,
    recovered: recovered.length, driverAttempts: attempt,
  });
});

test("overload applies bounded backpressure and frees reservations after cancellation", async () => {
  const cap = limits(8, 32);
  const scheduler = new PerceptionScheduler(cap), sharing = new PerceptionSharing(), source = {};
  const started = gate(), hold = gate();
  let peakPhysicalReads = 0;
  const submit = (index: number) => {
    const key = identity(source, index);
    return scheduler.run({ leaseId: key.leaseId, priority: "research", timeoutMs: 10_000, ...reservation },
      async (_, signal) => sharing.wrap(key, () => true, async () => {
        peakPhysicalReads = Math.max(peakPhysicalReads, sharing.stats().inFlight);
        started.open();
        await hold.ready;
        return sample(1, 0, index);
      })(request(signal)));
  };
  const burst = indices(256);
  const results = Promise.allSettled(burst.map(submit));
  await started.ready;
  const peak = scheduler.stats();
  expect(peak).toEqual({ active: 8, pending: 32, memoryBytes: cap.memoryBytes, gpuBytes: cap.gpuBytes });
  for (const index of [0, 1, 2, 3, 8, 9, 10, 11]) scheduler.cancel(identity(source, index).leaseId);
  hold.open();
  const outcomes = await results;
  const rejected = (code: string) => burst.filter(i => {
    const result = outcomes[i];
    return result.status === "rejected" && result.reason.code === code;
  });
  const busy = rejected("PERCEPTION_SCHEDULER_BUSY");
  const cancelled = rejected("PERCEPTION_SCHEDULER_CANCELLED");
  expect(busy).toEqual(burst.slice(40));
  expect(cancelled).toEqual([0, 1, 2, 3, 8, 9, 10, 11]);
  const completed = outcomes.filter(result => result.status === "fulfilled").length;
  expect(completed).toBe(32);
  expect(scheduler.stats()).toEqual(idle);
  // Only resubmit work rejected by backpressure after capacity becomes available.
  let recovered = 0;
  for (let i = 0; i < busy.length; i += cap.concurrency) {
    const batch = await Promise.all(busy.slice(i, i + cap.concurrency).map(submit));
    recovered += batch.length;
  }
  expect(recovered).toBe(busy.length);
  expect(peakPhysicalReads).toBeLessThanOrEqual(cap.concurrency);
  expect(scheduler.stats()).toEqual(idle);
  expect(sharing.stats().inFlight).toBe(0);
  report("overload", {
    burst: burst.length, cap, peak, completed, busy: busy.length, cancelled: cancelled.length, recovered,
    peakPhysicalReads, ...sharing.stats(), final: scheduler.stats(),
  });
});
