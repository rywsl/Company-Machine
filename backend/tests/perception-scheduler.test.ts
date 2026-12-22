import { expect, test } from "bun:test";
import { PerceptionScheduler, type PerceptionPriority } from "../src/perception-scheduler";
import { PerceptionSharing, type CaptureIdentity } from "../src/perception-sharing";

const lease = {
  mode: "continuous", purpose: "observe", status: "active", focus: ["toolbar"],
  permissions: { observe: true, continuous: true },
  budget: { maxCaptureRate: 30, maxInferenceRate: 15 },
} as const;

function gate() {
  let release!: () => void;
  const ready = new Promise<void>(resolve => { release = resolve; });
  return { ready, release };
}

test("perception adapts cadence while retaining global safety and independent rates", () => {
  let time = 0;
  const scheduler = new PerceptionScheduler({}, () => time);
  expect(scheduler.plan(lease).intervalMs).toBe(150);
  expect(scheduler.plan({ ...lease, purpose: "study-application" }).intervalMs).toBe(80);
  expect(scheduler.plan({ ...lease, mode: "interactive" }).intervalMs).toBe(50);
  for (const interaction of ["drag", "scroll"] as const) {
    const motion = scheduler.plan(lease, { interaction });
    expect(motion.intervalMs).toBe(40);
    expect(motion.experts).toContain("tracker");
  }
  const stable = { changed: false, stableFrames: 60 };
  const quiet = scheduler.plan(lease, stable);
  expect(quiet.intervalMs).toBe(1000);
  expect(quiet.inference).toBe(false);
  expect(quiet.experts).toEqual(["change"]);
  const watch = { ...lease, mode: "watch" } as const;
  expect(scheduler.plan(watch).experts).toEqual(["change", "ocr"]);
  expect(scheduler.plan({ ...lease, mode: "interactive", purpose: "拖拽" }).intervalMs).toBe(40);
  expect(scheduler.plan({ ...lease, focus: ["export-progress"] }).experts).toContain("ocr");
  expect(scheduler.plan(watch, stable).experts).toEqual(["change"]);
  expect(scheduler.plan(watch, stable).intervalMs).toBe(5000);
  const alert = scheduler.plan(watch, { ...stable, anomaly: true });
  expect(alert.intervalMs).toBe(0);
  expect(alert.priority).toBe("anomaly");
  expect(alert.experts[0]).toBe("anomaly");
  expect(alert.global).toBe(true);
  expect(alert.focus).toEqual(["toolbar"]);
  expect(scheduler.plan({ ...lease, budget: { ...lease.budget, maxCaptureRate: 1 } }).intervalMs).toBe(1000);
  for (const mode of ["off", "on_demand"] as const)
    expect(scheduler.plan({ ...lease, mode }, { anomaly: true }).intervalMs).toBeNull();
  expect(scheduler.plan({ ...lease, mode: "on_demand" }, { foreground: true }).intervalMs).toBe(150);
  expect(scheduler.plan({ ...lease, status: "paused" }, { anomaly: true }).intervalMs).toBeNull();
  expect(scheduler.plan({ ...lease, permissions: { observe: false, continuous: true } }).global).toBe(false);
  for (const event of ["capture", "capture", "change", "inference", "delivery"] as const) scheduler.mark("a", event);
  expect(scheduler.rates("a").capture).toEqual({ count: 2, hz: 2 / 60 });
  expect(scheduler.rates("a").change.count).toBe(1);
  expect(scheduler.rates("a").inference.count).toBe(1);
  expect(scheduler.rates("a").delivery.count).toBe(1);
  expect(scheduler.rates("b").capture.count).toBe(0);
  time += 60_000;
  expect(scheduler.rates("a").delivery.count).toBe(0);
});

test("expert routing enforces available evidence cost and per-frame limits", () => {
  const scheduler = new PerceptionScheduler();
  expect(scheduler.plan(lease, {
    unknown: true, text: true, example: true, occluded: true, layout: true, deadlineMs: 3,
    estimates: {
      discovery: { quality: 1 }, example: { success: 0 }, recovery: { costMs: 10 },
      layout: { relevance: 0.8, gain: 0.9, risk: 1 },
    },
  }).experts).toEqual(["change", "layout", "ocr"]);
  expect(scheduler.plan(lease, { unknown: true, available: ["discovery"], deadlineMs: 0 }).experts).toEqual([]);
  expect(scheduler.plan({ ...lease, budget: { ...lease.budget, maxInferenceRate: 0 } },
    { unknown: true, text: true }).experts).toEqual(["change", "review"]);
  expect(scheduler.claimExperts("a", 1, ["change", "change", "layout", "ocr", "example"]))
    .toEqual(["change", "layout", "ocr"]);
  expect(scheduler.claimExperts("a", 1, ["example", "ocr"])).toEqual(["ocr"]);
  expect(scheduler.claimExperts("a", 1, ["ocr"])).toEqual([]);
  expect(scheduler.claimExperts("b", 1, ["ocr"])).toEqual(["ocr"]);
  expect(scheduler.claimExperts("a", 2, ["example"])).toEqual(["example"]);
  expect(scheduler.claimExperts("a", 1, ["example"])).toEqual([]);
});

test("perception queue respects priorities resource caps fairness and cancellation", async () => {
  let now = 0;
  const scheduler = new PerceptionScheduler({ concurrency: 2, memoryBytes: 8, gpuBytes: 4, starvationMs: 100 }, () => now);
  const request = { leaseId: "a", priority: "watch", gpuBytes: 4, memoryBytes: 8, timeoutMs: 10_000 } as const;
  const work = async () => {};
  await expect(scheduler.run({ ...request, gpuBytes: 5 }, work)).rejects.toMatchObject({ code: "PERCEPTION_SCHEDULER_BUDGET" });
  await expect(scheduler.run({ ...request, memoryBytes: 9 }, work)).rejects.toMatchObject({ code: "PERCEPTION_SCHEDULER_BUDGET" });
  await expect(scheduler.run({ ...request, budget: { maxGpuMemoryBytes: 3, maxRetainedEvidenceBytes: 10 } }, work))
    .rejects.toMatchObject({ code: "PERCEPTION_SCHEDULER_BUDGET" });
  const hold = gate();
  let signal!: AbortSignal;
  const running = scheduler.run(request, async (_, controller) => { signal = controller; await hold.ready; });
  await Promise.resolve();
  const order: string[] = [];
  const start = (priority: PerceptionPriority, leaseId: string = priority) =>
    scheduler.run({ ...request, leaseId, priority }, async remaining => {
      order.push(leaseId);
      if (leaseId === "research") expect(remaining()).toBe(9850);
    });
  const early = start("research");
  now += 150;
  const late = (["watch", "foreground", "anomaly", "verify", "stop", "revalidate"] as const).map(p => start(p));
  expect(scheduler.stats()).toEqual({ active: 1, pending: 7, gpuBytes: 4, memoryBytes: 8 });
  scheduler.cancel("a");
  await expect(running).rejects.toMatchObject({ code: "PERCEPTION_SCHEDULER_CANCELLED" });
  expect(signal.aborted).toBe(true);
  expect(scheduler.stats().memoryBytes).toBe(8);
  hold.release();
  await Promise.all([early, ...late]);
  expect(order).toEqual(["stop", "revalidate", "verify", "anomaly", "research", "foreground", "watch"]);
  expect(scheduler.stats()).toEqual({ active: 0, pending: 0, gpuBytes: 0, memoryBytes: 0 });
});

test("perception queue serializes one lease and expires work before dispatch", async () => {
  const scheduler = new PerceptionScheduler({ concurrency: 2, maxPending: 1 });
  const hold = gate();
  const request = { leaseId: "a", priority: "watch", timeoutMs: 5000 } as const;
  const held = scheduler.run(request, () => hold.ready);
  let called = false;
  const track = async () => { called = true; };
  await expect(scheduler.run({ ...request, timeoutMs: 5 }, track))
    .rejects.toMatchObject({ code: "PERCEPTION_SCHEDULER_TIMEOUT" });
  const queued = scheduler.run(request, track);
  await expect(scheduler.run(request, track)).rejects.toMatchObject({ code: "PERCEPTION_SCHEDULER_BUSY" });
  const stop = scheduler.run({ ...request, priority: "stop", leaseId: "b" }, async () => {});
  await expect(queued).rejects.toMatchObject({ code: "PERCEPTION_SCHEDULER_BUSY" });
  await stop;
  expect(called).toBe(false);
  hold.release();
  await held;
});

const key: CaptureIdentity = {
  source: {}, sourceId: "screen", generation: "g1", isolationDomain: "domain",
  scope: "business/project/window", permissions: "observe", sharingPolicy: "capture", leaseId: "a",
};
const capture = () => ({ sourceGeneration: "g1", signal: new AbortController().signal, shareable: true });
const raw = () => ({
  sourceGeneration: "g1", sourceSequence: 10, independent: true,
  input: {
    width: 1, height: 1, rgb: new Uint8Array([12, 13, 14]),
    elements: [{ role: "button", box: [0, 0, 1, 1], publicLabel: "save", topology: "private" }],
    previous: "private",
  }, encoding: "private",
});

test("compatible captures share one change digest without sharing history", async () => {
  const sharing = new PerceptionSharing();
  const source = raw();
  const a = sharing.wrap(key, () => true, async () => source);
  const b = sharing.wrap({ ...key, leaseId: "b" }, () => true, async () => source);
  const [first, second] = await Promise.all([a(capture()), b(capture())]);
  expect(sharing.stats()).toEqual({ captures: 1, checks: 1, joined: 1, inFlight: 0 });
  expect(first.pixelDigest).toEqual(second.pixelDigest);
  expect(first.pixelDigest).toHaveLength(64);
  expect("encoding" in second).toBe(false);
  expect("previous" in second.input).toBe(false);
  expect("topology" in second.input.elements![0]).toBe(false);
  first.input.rgb[0] = 100;
  first.input.elements![0].box![0] = 100;
  expect(second.input.rgb[0]).toBe(12);
  expect(second.input.elements![0].box![0]).toBe(0);
  source.input.rgb[2]++;
  expect((await b(capture())).pixelDigest).not.toEqual(first.pixelDigest);
  expect(sharing.stats().captures).toBe(2);
});

test("capture isolation rejects stale grants and separates freshness boundaries", async () => {
  const sharing = new PerceptionSharing();
  const a = sharing.wrap(key, () => true, async () => raw());
  for (const different of [
    { source: {} }, { sourceId: "window" }, { generation: "g2" }, { isolationDomain: "other" },
    { scope: "other" }, { permissions: "pixels" }, { sharingPolicy: "private" as const },
  ]) {
    const generation = different.generation ?? key.generation;
    const b = sharing.wrap({ ...key, leaseId: "b", ...different }, () => true,
      async () => ({ ...raw(), sourceGeneration: generation }));
    await Promise.all([a(capture()), b({ ...capture(), sourceGeneration: generation })]);
  }
  const b = sharing.wrap({ ...key, leaseId: "b" }, () => true, async () => raw());
  for (const exclusive of [{ shareable: false }, { action: {} }, { targetId: "target" }, { refreshStructure: true },
    { consistency: "fresh" }, { consistency: "afterAction" }, { freshness: {} }])
    await Promise.all([a(capture()), b({ ...capture(), ...exclusive })]);
  expect(sharing.stats().joined).toBe(0);
  expect(sharing.stats().captures).toBe(28);
  let authorized = true;
  const denied = sharing.wrap(key, () => authorized, async () => { authorized = false; return raw(); });
  await expect(denied(capture())).rejects.toMatchObject({ code: "PERCEPTION_CAPTURE_DENIED" });
  await expect(denied(capture())).rejects.toMatchObject({ code: "PERCEPTION_CAPTURE_DENIED" });
  expect(sharing.stats().captures).toBe(29);
  const changed = sharing.wrap(key, () => true, async () => ({ ...raw(), sourceGeneration: "g2" }));
  await expect(changed(capture())).rejects.toMatchObject({ code: "PERCEPTION_CAPTURE_SOURCE_CHANGED", message: "MCU_SOURCE_CHANGED" });
  const stale = sharing.wrap(key, () => true, async () => ({ ...raw(), independent: false }));
  await expect(stale(capture())).rejects.toMatchObject({ code: "PERCEPTION_CAPTURE_STALE", message: "MCU_STALE_CAPTURE" });
});

test("capture revocation detaches one subscriber and cancels abandoned reads", async () => {
  const sharing = new PerceptionSharing();
  const hold = gate();
  const started = gate();
  let driver!: AbortSignal;
  const read = async (request: ReturnType<typeof capture>) => {
    driver = request.signal;
    started.release();
    await hold.ready;
    return raw();
  };
  const a = sharing.wrap(key, () => true, read);
  const b = sharing.wrap({ ...key, leaseId: "b" }, () => true, read);
  const two = b(capture());
  const one = a(capture());
  await started.ready;
  sharing.revoke("a");
  await expect(one).rejects.toMatchObject({ code: "PERCEPTION_CAPTURE_DENIED" });
  expect(driver.aborted).toBe(false);
  hold.release();
  expect((await two).sourceSequence).toBe(10);
  const entered = gate();
  const pending = sharing.wrap(key, () => true, async (request: ReturnType<typeof capture>) => {
    driver = request.signal;
    entered.release();
    await new Promise<void>(resolve => driver.addEventListener("abort", () => resolve()));
    return raw();
  })(capture());
  await entered.ready;
  sharing.revoke("a");
  await expect(pending).rejects.toMatchObject({ code: "PERCEPTION_CAPTURE_DENIED" });
  expect(driver.aborted).toBe(true);
});

test("the producing driver remains occupied until a cancelled native read settles", async () => {
  const sharing = new PerceptionSharing();
  const started = gate(), aborted = gate(), hold = gate();
  let returned = false;
  const read = sharing.wrap(key, () => true, async (request: ReturnType<typeof capture>) => {
    request.signal.addEventListener("abort", aborted.release, { once: true });
    started.release();
    await hold.ready;
    return raw();
  });
  const controller = new AbortController();
  const pending = read({ ...capture(), signal: controller.signal }).finally(() => { returned = true; });
  await started.ready;
  controller.abort();
  await aborted.ready;
  expect(sharing.stats().inFlight).toBe(1);
  expect(returned).toBe(false);
  hold.release();
  await expect(pending).rejects.toMatchObject({ code: "PERCEPTION_CAPTURE_DENIED" });
  expect(sharing.stats().inFlight).toBe(0);
});
