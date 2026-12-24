import { expect, test } from "bun:test";
import { ManagedDatabase } from "../src/sqlite";
import { PerceptionEventService, SyncPerceptionEventStore } from "../src/perception-events";
import { executionCapabilities } from "../src/execution-capabilities";
import { ExecutionAuthority } from "../src/execution-authority";
import { estimatePerceptionTokens } from "../src/perception-context";
import { harnessContextTail } from "../src/harness";
import { PerceptionWakeScheduler } from "../src/perception-wake";
import { PerceptionRuntime, type PerceptionRuntimeGrant, type PerceptionRuntimeOptions,
  type PerceptionRuntimeSession, type PerceptionRuntimeEvent } from "../src/perception-runtime";

const scope = { businessSystemId: "business", projectId: "project", runId: "run", unitId: "agent", unitRunId: "task", attempt: 1 };
const intent = { mode: "on_demand", purpose: "research", durationMs: 10_000 };
const start = { op: "start", ...intent };
const approved: PerceptionRuntimeGrant = {
  authorityEpoch: 1, taskRevision: 3, sourceGeneration: "source", controlDomain: "keyboard", isolationDomain: "private",
  sharingPolicy: "private",
  permissions: { observe: true, pixels: false, input: true, execute: true, persist: true, continuous: true, experience: false, annotate: false },
  budget: {
    maxNewTokensPerDecision: 4096, maxVisualTokensPerMinute: 512, maxImagesPerDecision: 1, maxImagesPerMinute: 3,
    maxCaptureRate: 30, maxInferenceRate: 30, maxGpuMemoryBytes: 0, maxRetainedEvidenceBytes: 1024,
    maxLeaseDurationMs: 60_000, maxTaskCost: 100,
  },
};
function gate() {
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  return { release, pending };
}
type Args = Record<string, unknown>;
function plan(observation: Args) {
  return {
    planId: "demo", basis: observation.decision, scope: observation.scope, preconditions: [], invalidationConditions: [],
    steps: [{ actionId: "act", kind: "observe", risk: "low", verify: { mode: "guard", conditions: [] } }],
    maxSteps: 1, deadlineMs: 1000, deferredPolicy: { maxDeferredSteps: 1, maxDeferredDurationMs: 1, maxVerificationDistance: 1 },
    onUnexpected: "pause",
  };
}
function fixture(options: PerceptionRuntimeOptions = {}) {
  const db = new ManagedDatabase(":memory:");
  const events = new PerceptionEventService(new SyncPerceptionEventStore(db));
  let grant: PerceptionRuntimeGrant | undefined = approved;
  let listener: ((event: PerceptionRuntimeEvent) => void) | undefined;
  const counts = { observed: 0, executed: 0, recovered: 0, closed: 0 };
  const session: PerceptionRuntimeSession = {
    capabilities: executionCapabilities({ supportedActions: ["observe"], supportedEvidence: ["source_confirmed"],
      supportsAsync: true, supportsRecovery: true, supportsCheckpoint: false }),
    async observe(_request, control) {
      const n = ++counts.observed;
      return { status: "ok", snapshot: {
        frameId: "f" + n, observationSeq: n, captureSequence: n, structureRevision: 1, sourceGeneration: "source",
        freshness: { structureAgeMs: 1 },
        value: {
          page: { frame: n, objects: [] },
          scope: { scopeId: "id", agentId: scope.unitId, taskId: scope.unitRunId, surfaceId: "surface", leaseId: control.leaseId },
          decision: { taskRevision: control.taskRevision, authorityEpoch: control.authorityEpoch, eventCursor: control.eventCursor,
            decisionId: "d" + n, topologyRevision: 1, objectDependencies: [], regionDependencies: [], createdAt: Date.now(),
            surfaceGeneration: "source" },
        },
      } };
    },
    async execute() { counts.executed++; return { status: "completed", privateValue: "do not expose" }; },
    async recover() { counts.recovered++; return { status: "unresolved" }; },
    async close() { counts.closed++; },
    onEvent(fn) { listener = fn; return () => { listener = undefined; }; },
  };
  const runtime = new PerceptionRuntime({
    events, host: { async open() { return session; } }, authorize: async () => grant,
    approval: { approve: async () => true, approveRecovery: async () => true }, ...options,
  });
  const call = (args: Args, owner = scope) => runtime.invoke(owner, { surfaceId: "surface", ...args }, () => true);
  const observe = () => call({ op: "observe", perception: intent });
  return {
    runtime, events, counts, session, call, observe, emit: (event: PerceptionRuntimeEvent) => listener?.(event),
    grant(next?: PerceptionRuntimeGrant) { grant = next; },
    close() { runtime.close(); db.close(); },
  };
}

function contextFixture(options: PerceptionRuntimeOptions = {}) {
  const f = fixture(options);
  const original = f.session.observe;
  const controls: { background?: boolean; includeChanges?: boolean; previousFrame?: number; previousCaptureSequence?: number }[] = [];
  let samples = 0, issued = 0;
  f.session.observe = async (args, control) => {
    controls.push({ background: control.background, includeChanges: control.includeChanges,
      previousFrame: control.previousFrame, previousCaptureSequence: control.previousCaptureSequence });
    control.deferIssuance?.(() => { issued++; });
    const result = await original(args, control);
    const snapshot = result.snapshot!;
    if (control.background) samples++;
    return { ...result, snapshot: { ...snapshot, value: { ...snapshot.value,
      page: { frame: (snapshot.value.page as Args).frame, objects: [
        { role: "display", box: [2, 2, 30, 20], publicLabel: "private-text" },
      ] }, changes: [{ index: 0, type: "added", priority: "focus", role: "display", box: [2, 2, 30, 20] }],
    } } };
  };
  return { ...f, controls, issued: () => issued,
    async sampled(count = 1) {
      const until = Date.now() + 3000;
      while (samples < count && Date.now() < until) await new Promise(resolve => setTimeout(resolve, 5));
      expect(samples).toBeGreaterThanOrEqual(count);
      // Finish the authorization and immutable summary projection after the host read.
      await new Promise(resolve => setTimeout(resolve, 0));
    },
  };
}

test("continuous context appends an authorized read-only observation without a wake or a foreground receipt", async () => {
  let now = 1000;
  const f = contextFixture({ clock: () => now });
  try {
    const { leaseId } = await f.call({ ...start, mode: "interactive" });
    await f.sampled();
    now += 25;
    const observed = f.counts.observed;
    const pages = await f.runtime.beforeTurn(scope);
    const end = f.runtime.beginTurn(scope);
    try {
      const context = await f.runtime.contextTail(scope, pages);
      expect(context).toMatchObject({ pending: false, blocked: false, gap: false });
      const tail = JSON.parse(context.contextTail!);
      expect(tail).toMatchObject({ leaseId, surfaceId: "surface", kind: "desktop", observation: {
        frame: 1, ageMs: 26, structureRevision: 1, captureSequence: 1, observationSeq: 1,
        sourceGeneration: "source", readOnly: true, changes: [{ role: "display", box: [2, 2, 30, 20] }],
      } });
      expect(context.contextTail).not.toMatch(/private-text|decisionId|scopeId|evidence|"image"/);
      expect(f.counts.observed).toBe(observed);
      expect(f.controls[0]).toMatchObject({ background: true, includeChanges: true });
      expect(f.issued()).toBe(0);
      expect(f.controls.every(control => control.previousCaptureSequence === undefined)).toBe(true);
      await f.call({ op: "observe", leaseId });
      expect(f.controls.at(-1)).toMatchObject({ background: false });
      expect(f.controls.at(-1)!.previousFrame).toBeUndefined();
      expect(f.issued()).toBe(1);
    } finally { end(); }
  } finally { f.close(); }
});

test("continuous context lazily pairs one authorized current frame with its structure at the Harness turn", async () => {
  let reads = 0, charges = 0;
  const f = contextFixture({ images(_scope, snapshot) {
    const page = snapshot.value.page as Args;
    const owner = snapshot.value.scope as Args;
    return {
      leaseId: String(owner.leaseId), scopeId: String(owner.scopeId), sourceGeneration: snapshot.sourceGeneration,
      frame: Number(page.frame), structureVersion: snapshot.structureRevision,
      width: 2, height: 2, expiresAt: Date.now() + 5000, now: Date.now,
      authorized: () => true, read: () => { reads++; return new Uint8Array(12).fill(Number(page.frame)); },
      estimate: () => 21, charge: () => { charges++; return true; }, attach: png => png,
    };
  } });
  f.grant({ ...approved, permissions: { ...approved.permissions, pixels: true } });
  try {
    await f.call({ ...start, mode: "interactive" });
    await f.sampled();
    const pages = await f.runtime.beforeTurn(scope);
    const end = f.runtime.beginTurn(scope);
    try {
      const context = await f.runtime.contextTail(scope, pages);
      expect(JSON.parse(context.contextTail!).observation).toMatchObject({ frame: 1, structureRevision: 1, captureSequence: 1 });
      expect(context.contextImages).toBeFunction();
      expect(reads).toBe(0);
      const images = await context.contextImages!();
      expect(images).toHaveLength(1);
      expect(images![0]).toMatchObject({ mimeType: "image/png", frame: 1, captureSequence: 1, structureRevision: 1 });
      expect(Buffer.from(images![0].data, "base64").subarray(0, 8)).toEqual(Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]));
      expect(reads).toBe(1);
      expect(charges).toBe(1);
      expect(f.counts.observed).toBe(1);
      expect(await context.contextImages!()).toBeUndefined();
      expect(await context.contextCurrent!()).toBe(true);
      f.grant(undefined);
      expect(await context.contextCurrent!()).toBe(false);
      expect(charges).toBe(1);
    } finally { end(); }
  } finally { f.close(); }
});

test("continuous frame reads return the exact appended structure and authorized PNG within the active turn", async () => {
  let reads = 0;
  const f = correctionFixture({ images(_scope, snapshot) {
    const page = snapshot.value.page as Args;
    const owner = snapshot.value.scope as Args;
    return {
      leaseId: String(owner.leaseId), scopeId: String(owner.scopeId), sourceGeneration: snapshot.sourceGeneration,
      frame: Number(page.frame), structureVersion: snapshot.structureRevision,
      width: 24, height: 16, expiresAt: Date.now() + 5000, now: Date.now,
      authorized: () => true,
      read: box => { reads++; return new Uint8Array((box[2] - box[0]) * (box[3] - box[1]) * 3).fill(180); },
      estimate: () => 21, charge: () => true, attach: png => Buffer.from(png).toString("base64"),
    };
  } });
  f.grant({ ...f.grants, permissions: { ...f.grants.permissions, pixels: true } });
  try {
    const { leaseId } = await f.call({ ...start, mode: "continuous" });
    const until = Date.now() + 3000;
    while (!f.counts.observed && Date.now() < until) await new Promise(resolve => setTimeout(resolve, 5));
    expect(f.counts.observed).toBeGreaterThan(0);
    const pages = await f.runtime.beforeTurn(scope);
    const end = f.runtime.beginTurn(scope);
    try {
      const context = await f.runtime.contextTail(scope, pages);
      const appended = JSON.parse(context.contextTail!).observation;
      expect(appended.objects).toHaveLength(2);
      expect(appended.objects[1]).toMatchObject({ ref: f.hidden(), box: [8, 1, 12, 6] });
      await expect(f.call({ op: "observe", leaseId, frameSource: "continuous", consistency: "fresh" }))
        .rejects.toMatchObject({ code: "PERCEPTION_INVALID" });
      expect(appended.pairedImageRead).toMatchObject({ tool: "mcu.observe", frameSource: "continuous",
        arguments: { frameSource: "continuous", image: { relevant: true, level: 2 } } });
      const observed = await f.call({ op: "observe", leaseId, frameSource: "continuous", image: { relevant: true, level: 2 } });
      expect(observed).toMatchObject({ frame: appended.frame, captureSequence: appended.captureSequence,
        structureRevision: appended.structureRevision, observation: { frame: appended.frame,
          structureRevision: appended.structureRevision, captureSequence: appended.captureSequence } });
      expect(observed.image).toMatchObject({ metadata: { frame: appended.frame,
        captureSequence: appended.captureSequence, structureVersion: appended.structureRevision,
        structureRevision: appended.structureRevision } });
      const attachment = (observed.image as Record<string, unknown>).attachment;
      expect(typeof attachment).toBe("string");
      expect(Buffer.from(attachment as string, "base64").subarray(0, 8))
        .toEqual(Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]));
      expect(reads).toBe(1);
      expect(await f.call(f.correct(leaseId, { op: "update", target: f.visible(), name: "corrected" })))
        .toEqual({ status: "ok", structureRevision: 1 });
      expect(await f.call({ op: "observe", leaseId, consistency: "fresh" }))
        .toMatchObject({ status: "ok", structureRevision: 1, blocked: false });
    } finally { end(); }
  } finally { f.close(); }
});

test("a delivered continuous frame and its paired image authorize correction against that exact structure revision", async () => {
  const f = correctionFixture({ images(_scope, snapshot) {
    const page = snapshot.value.page as Args;
    const owner = snapshot.value.scope as Args;
    return {
      leaseId: String(owner.leaseId), scopeId: String(owner.scopeId), sourceGeneration: snapshot.sourceGeneration,
      frame: Number(page.frame), structureVersion: snapshot.structureRevision,
      width: Number(page.width), height: Number(page.height), expiresAt: Date.now() + 5000, now: Date.now,
      authorized: () => true, read: box => new Uint8Array((box[2] - box[0]) * (box[3] - box[1]) * 3).fill(180),
      estimate: () => 21, charge: () => true, attach: png => Buffer.from(png).toString("base64"),
    };
  } });
  f.grant({ ...f.grants, permissions: { ...f.grants.permissions, pixels: true } });
  try {
    const { leaseId } = await f.call({ ...start, mode: "continuous" });
    const until = Date.now() + 3000;
    while (!f.counts.observed && Date.now() < until) await new Promise(resolve => setTimeout(resolve, 5));
    expect(f.counts.observed).toBeGreaterThan(0);
    const pages = await f.runtime.beforeTurn(scope);
    const end = f.runtime.beginTurn(scope);
    try {
      const context = await f.runtime.contextTail(scope, pages);
      const observation = JSON.parse(context.contextTail!).observation;
      expect(observation).toMatchObject({ frame: 3, structureRevision: 0, readOnly: true });
      const correction = f.correct(leaseId, { op: "update", target: f.visible(), name: "corrected" });
      await expect(f.call(correction)).rejects.toMatchObject({ code: "PERCEPTION_CORRECTION_STALE" });
      const images = await context.contextImages!();
      expect(images).toHaveLength(1);
      expect(images![0]).toMatchObject({ frame: 3, structureRevision: 0 });
      context.confirmDelivery?.();
      expect(await f.call(correction)).toEqual({ status: "ok", structureRevision: 1 });
      const verified = await f.call({ op: "observe", leaseId });
      expect(verified).toMatchObject({ status: "ok", structureRevision: 1, blocked: false });
    } finally { end(); }
  } finally { f.close(); }
});

test("continuous structure without its paired image cannot authorize a desktop correction", async () => {
  const f = correctionFixture();
  f.grant({ ...f.grants, permissions: { ...f.grants.permissions, pixels: true } });
  try {
    const { leaseId } = await f.call({ ...start, mode: "continuous" });
    const until = Date.now() + 3000;
    while (!f.counts.observed && Date.now() < until) await new Promise(resolve => setTimeout(resolve, 5));
    expect(f.counts.observed).toBeGreaterThan(0);
    const pages = await f.runtime.beforeTurn(scope);
    const end = f.runtime.beginTurn(scope);
    try {
      const context = await f.runtime.contextTail(scope, pages);
      expect(context.contextTail).toContain('"observation"');
      expect(context.contextImages).toBeUndefined();
      context.confirmDelivery?.();
      await expect(f.call(f.correct(leaseId, { op: "update", target: f.visible(), name: "unsupported" })))
        .rejects.toMatchObject({ code: "PERCEPTION_CORRECTION_STALE" });
    } finally { end(); }
  } finally { f.close(); }
});

test("native relations default to compact deltas and revalidate explicit images", async () => {
  const f = contextFixture({ images(_scope, snapshot) {
    const owner = snapshot.value.scope as Args;
    return { leaseId: String(owner.leaseId), scopeId: String(owner.scopeId), sourceGeneration: snapshot.sourceGeneration,
      frame: Number((snapshot.value.page as Args).frame), structureVersion: snapshot.structureRevision,
      width: 40, height: 32, expiresAt: Date.now() + 5000, now: Date.now,
      authorized: () => true, read: () => new Uint8Array(40 * 32 * 3), estimate: () => 21, charge: () => true, attach: png => png };
  } });
  const source = f.session.observe;
  f.session.observe = async (args, control) => {
    const result = await source(args, control);
    Object.assign(result.snapshot!.value.page, { width: 40, height: 32 });
    return result;
  };
  Object.assign(f.session, { relationVersion: 2 });
  let current = true, ambiguous = false;
  f.session.currentRelations = async () => current;
  f.session.resolveRelations = async () => [{ id: "role." + "b".repeat(32), name: "Detail", anchor: [1, 2, 35, 21],
    owner: [1, 1, 39, 27], state: "latent_role", part: "icon", reveal: "expanded",
    instance: ambiguous ? "ambiguous" : "unresolved", can_act: false }];
  f.grant({ ...approved, permissions: { ...approved.permissions, pixels: true } });
  try {
    const { leaseId } = await f.call({ ...start, mode: "continuous" });
    await f.sampled();
    const end = f.runtime.beginTurn(scope);
    try {
      const first = (await f.runtime.stepContext(scope))!;
      expect(await first.contextImages?.()).toHaveLength(1);
      first.confirmDelivery?.();
      const next = (await f.runtime.stepContext(scope))!;
      const delta = JSON.parse(next.contextTail!).observation;
      expect(delta).not.toHaveProperty("objects");
      expect(delta.relations[0]).toMatchObject({ state: "latent_role", reveal: "expanded" });
      expect(next.contextImages).toBeUndefined();
      next.confirmDelivery?.();
      current = false;
      await expect(f.call({ op: "observe", leaseId, frameSource: "continuous", image: { relevant: true, level: 2 } }))
        .rejects.toMatchObject({ code: "PERCEPTION_BACKGROUND_UNAVAILABLE" });
      current = true;
      ambiguous = true;
      const uncertain = (await f.runtime.stepContext(scope))!;
      expect(JSON.parse(uncertain.contextTail!).observation.relations[0].instance).toBe("ambiguous");
      expect(await uncertain.contextImages?.()).toHaveLength(1);
      uncertain.confirmDelivery?.();
    } finally { end(); }
  } finally { f.close(); }
});

test("adaptive image delivery keeps first and periodic paired frames for correction", async () => {
  const f = contextFixture({ contextImagePolicy: "adaptive", images(_scope, snapshot) {
    const owner = snapshot.value.scope as Args;
    return { leaseId: String(owner.leaseId), scopeId: String(owner.scopeId), sourceGeneration: snapshot.sourceGeneration,
      frame: Number((snapshot.value.page as Args).frame), structureVersion: snapshot.structureRevision,
      width: 2, height: 2, expiresAt: Date.now() + 5000, now: Date.now,
      authorized: () => true, read: () => new Uint8Array(12), estimate: () => 21, charge: () => true, attach: png => png };
  } });
  f.grant({ ...approved, permissions: { ...approved.permissions, pixels: true } });
  try {
    await f.call({ ...start, mode: "continuous" });
    await f.sampled();
    const end = f.runtime.beginTurn(scope);
    try {
      const received: number[] = [];
      for (let i = 0; i < 9; i++) {
        const context = (await f.runtime.stepContext(scope))!;
        expect(context.contextTail).toBeDefined();
        if ((await context.contextImages?.())?.length) received.push(i);
        context.confirmDelivery?.();
      }
      expect(received).toEqual([0, 8]);
    } finally { end(); }
  } finally { f.close(); }
});

test("topology resolution runs at the admitted step and never turns a hidden role into a target", async () => {
  const f = contextFixture();
  const source = f.session.observe;
  const calls: number[] = [];
  const latent = { id: "role." + "a".repeat(32), name: "Copy", anchor: [1, 2, 35, 21],
    owner: [1, 1, 39, 27], trigger: [24, 4, 35, 19], state: "latent_role", part: "icon",
    reveal: "hover", instance: "unresolved", can_act: false };
  f.session.observe = async (args, control) => {
    const result = await source(args, control);
    Object.assign(result.snapshot!.value.page, { width: 40, height: 32 });
    return result;
  };
  Object.assign(f.session, { relationVersion: 2 });
  let approvedRule = true;
  f.session.currentRelations = async () => approvedRule;
  f.session.resolveRelations = async (snapshot, control) => {
    expect(await control.active()).toBe(true);
    calls.push(snapshot.captureSequence);
    return calls.length === 1 ? [latent] : [{ ...latent, box: [23, 3, 31, 10] }];
  };
  try {
    f.grant({ ...approved, permissions: { ...approved.permissions, pixels: true } });
    await f.call({ ...start, mode: "continuous" });
    await f.sampled(2);
    expect(calls).toHaveLength(0);
    const end = f.runtime.beginTurn(scope);
    try {
      const context = await f.runtime.stepContext(scope);
      const observation = JSON.parse(context!.contextTail!).observation;
      expect(calls).toEqual([observation.captureSequence]);
      expect(observation.relations).toEqual([latent]);
      expect(observation.relations[0]).not.toHaveProperty("ref");
      expect(await context!.contextCurrent!()).toBe(true);
      approvedRule = false;
      expect(await context!.contextCurrent!()).toBe(false);
      context!.confirmDelivery?.();
      const next = await f.runtime.stepContext(scope);
      expect(JSON.parse(next!.contextTail!).observation).not.toHaveProperty("relations");
      expect(calls.length).toBe(2);
    } finally { end(); }
  } finally { f.close(); }
});

test("continuous sampling proceeds through model reasoning without starting decisions or draining events", async () => {
  const f = contextFixture();
  try {
    const { leaseId } = await f.call({ ...start, mode: "continuous" });
    await f.sampled();
    await f.runtime.beforeTurn(scope);
    const beforeTurn = f.counts.observed;
    const end = f.runtime.beginTurn(scope);
    try {
      await new Promise(resolve => setTimeout(resolve, 220));
      expect(f.counts.observed).toBeGreaterThan(beforeTurn);
      const atStep = f.counts.observed;
      const step = await f.runtime.stepContext(scope);
      expect(JSON.parse(step!.contextTail!).observation.captureSequence).toBe(atStep);
      expect(f.counts.observed).toBe(atStep);
      expect(f.issued()).toBe(0);
      const fresh = await f.call({ op: "observe", leaseId });
      expect(fresh).toMatchObject({ status: "ok", blocked: false });
      expect(f.controls.at(-1)).toMatchObject({ background: false });
    } finally { end(); }
    await f.sampled(f.controls.length);
    expect(f.controls.at(-1)).toMatchObject({ background: true });
  } finally { f.close(); }
});

test("context injection can be disabled while sampling and reliable wake notices remain available", async () => {
  const f = contextFixture({ contextInjection: false });
  try {
    const { leaseId } = await f.call({ ...start, mode: "interactive" });
    await f.sampled();
    expect(f.controls[0].includeChanges).toBe(false);
    let pages = await f.runtime.beforeTurn(scope);
    let end = f.runtime.beginTurn(scope);
    expect((await f.runtime.contextTail(scope, pages)).contextTail).toBeUndefined();
    end();
    f.emit({ type: "FAILED", priority: "P1", requiresAck: true });
    pages = await f.runtime.beforeTurn(scope);
    end = f.runtime.beginTurn(scope);
    try {
      const wake = { leaseId: String(leaseId), surfaceId: "surface", kind: "desktop" as const, eventTypes: ["FAILED"], through: 1 };
      const context = await f.runtime.contextTail(scope, pages, wake);
      expect(JSON.parse(context.contextTail!)).toEqual({ delivery: {
        pending: true, blocked: true, gap: false, contextOverBudget: false,
      }, wake });
      await expect(f.call({ op: "ack", leaseId, through: 1 })).rejects.toBeDefined();
      expect(await f.call({ op: "events", leaseId })).toMatchObject({ events: [{ type: "FAILED" }], lastSequence: 1 });
      await f.call({ op: "ack", leaseId, through: 1 });
    } finally { end(); }
  } finally { f.close(); }
});

test("cached background context is discarded on pause, mode changes, closure, expiration and changed authorization", async () => {
  for (const action of ["pause", "off", "intent", "stop", "expire", "revoke", "source"] as const) {
    let now = 1000;
    const f = contextFixture({ clock: () => now });
    try {
      const { leaseId } = await f.call({ ...start, mode: "interactive" });
      await f.sampled();
      const pages = await f.runtime.beforeTurn(scope);
      expect(pages[0].contextTail).toContain('"observation"');
      if (action === "expire") now += 10_001;
      else if (action === "revoke") f.grant();
      else if (action === "source") f.grant({ ...approved, sourceGeneration: "replacement" });
      else if (action === "off" || action === "intent") await f.call({ op: "update", leaseId,
        ...(action === "off" ? { mode: "off" } : { purpose: "changed" }) });
      else await f.call({ op: action, leaseId });
      const end = f.runtime.beginTurn(scope);
      try {
        const context = await f.runtime.contextTail(scope, pages);
        expect(context.contextTail ?? "").not.toContain('"observation"');
        expect(context.contextTail ?? "").not.toContain('"changes"');
      } finally { end(); }
    } finally { f.close(); }
  }
});

test("continuous context, merged sources and subsequent tools debit one decision allowance", async () => {
  for (const contextInjection of [true, false]) {
    const f = contextFixture({ contextInjection });
    f.grant({ ...approved, budget: { ...approved.budget, maxNewTokensPerDecision: 1100 } });
    try {
      const { leaseId } = await f.call({ ...start, mode: "interactive" });
      await f.call({ ...start, mode: "interactive", kind: "browser" });
      await f.sampled(2);
      const pages = await f.runtime.beforeTurn(scope);
      expect(pages).toHaveLength(2);
      const end = f.runtime.beginTurn(scope);
      try {
        const context = await f.runtime.contextTail(scope, pages);
        if (contextInjection) {
          expect(context.contextTail).toBeDefined();
          expect(estimatePerceptionTokens(harnessContextTail(context.contextTail))).toBeLessThanOrEqual(1100);
          const body = JSON.parse(context.contextTail!);
          const observations = (body.batches ?? [body]).filter((item: Args) => item.observation);
          expect(observations.length).toBeGreaterThan(0);
          expect(new Set(observations.map((item: Args) => item.leaseId)).size).toBe(observations.length);
          if (observations.length < 2) expect(body.delivery.contextOverBudget).toBe(true);
          await expect(f.call({ op: "observe", leaseId })).rejects.toMatchObject({ code: "PERCEPTION_BUDGET" });
        } else {
          expect(context.contextTail).toBeUndefined();
          expect(await f.call({ op: "observe", leaseId })).toMatchObject({ status: "ok" });
        }
      } finally { end(); }
    } finally { f.close(); }
  }
});

test("event previews survive a failed dispatch and cannot confirm their visible or omitted sequence", async () => {
  const f = fixture();
  try {
    const { leaseId } = await f.call(start);
    for (let i = 0; i < 6; i++) f.emit({ type: "FAILED", priority: "P1", requiresAck: true });
    const pages = await f.runtime.beforeTurn(scope);
    const end = f.runtime.beginTurn(scope);
    try {
      const context = await f.runtime.contextTail(scope, pages);
      expect(JSON.parse(context.contextTail!)).toMatchObject({ eventsOmitted: 2, events: [{ sequence: 1 }, { sequence: 2 }, { sequence: 3 }, { sequence: 4 }] });
      await expect(f.call({ op: "ack", leaseId, through: 1 })).rejects.toBeDefined();
      await expect(f.call({ op: "ack", leaseId, through: 6 })).rejects.toBeDefined();
    } finally { end(); }
    const retry = await f.runtime.beforeTurn(scope);
    expect(retry[0].events).toHaveLength(6);
    expect(retry[0].events[0].sequence).toBe(1);
    expect(await f.call({ op: "events", leaseId })).toMatchObject({ lastSequence: 6 });
    await f.call({ op: "ack", leaseId, through: 6 });
  } finally { f.close(); }
});

test("a critical event between preparation and dispatch removes the old background observation", async () => {
  const f = contextFixture();
  try {
    await f.call({ ...start, mode: "interactive" });
    await f.sampled();
    const pages = await f.runtime.beforeTurn(scope);
    f.emit({ type: "takeover", priority: "P0" });
    const end = f.runtime.beginTurn(scope);
    try {
      const context = await f.runtime.contextTail(scope, pages);
      expect(context).toMatchObject({ pending: true, blocked: true });
      expect(context.contextTail).not.toContain('"observation"');
      await expect(f.runtime.beforeTurn(scope)).rejects.toThrow("between Harness turns");
    } finally { end(); }
  } finally { f.close(); }
});

test("perception runtime requires a trusted host and rejects guest grants and cross-attempt leases", async () => {
  await expect(new PerceptionRuntime().invoke(scope, start, () => true)).rejects.toMatchObject({ code: "PERCEPTION_DISABLED" });
  const f = fixture();
  try {
    await expect(f.call({ ...start, authorityEpoch: 99 })).rejects.toMatchObject({ code: "PERCEPTION_INVALID" });
    await expect(f.call({ op: "observe", perception: { ...intent, budget: {} } })).rejects.toMatchObject({ code: "PERCEPTION_INVALID" });
    const { leaseId } = await f.call(start);
    await expect(f.call({ op: "observe", leaseId }, { ...scope, attempt: 2 })).rejects.toMatchObject({ code: "PERCEPTION_LEASE_DENIED" });
    await expect(f.call({ op: "observe", leaseId, surfaceId: "other" })).rejects.toMatchObject({ code: "PERCEPTION_LEASE_DENIED" });
    f.runtime.release({ attempt: 2 });
    expect(await f.call({ op: "status", leaseId })).toMatchObject({ status: "active" });
    f.runtime.release({ attempt: 1 });
    await expect(f.call({ op: "status", leaseId })).rejects.toMatchObject({ code: "PERCEPTION_LEASE_DENIED" });
    expect(f.counts.closed).toBe(1);
  } finally { f.close(); }
});

test("perception runtime discards late frames after revoked grants and closes pending sessions", async () => {
  const f = fixture();
  try {
    const original = f.session.observe, started = gate(), resume = gate();
    f.session.observe = async (args, control) => { started.release(); await resume.pending; return original(args, control); };
    const frame = f.observe();
    await started.pending;
    f.grant();
    resume.release();
    await expect(frame).rejects.toBeDefined();
    expect(f.counts.closed).toBe(1);
  } finally { f.close(); }
});

test("perception runtime accepts only published decisions and approved frozen requests", async () => {
  const f = fixture({ approval: { approve: async (_scope, request) => Object.isFrozen(request) } });
  try {
    const frame = await f.observe();
    expect(frame.summary).toMatchObject({ images: 0, overBudget: false });
    const request = { op: "execute", leaseId: frame.leaseId, plan: plan(frame) };
    await expect(f.call({ ...request, plan: { ...request.plan, scope: { leaseId: frame.leaseId } } })).rejects.toMatchObject({ code: "EXECUTION_INVALID" });
    await expect(f.call({ ...request, plan: { ...request.plan, approved: true } })).rejects.toMatchObject({ code: "EXECUTION_INVALID" });
    const task = f.call(request);
    request.plan.steps[0].kind = "click";
    const result = await task;
    expect(result.status).toBe("completed");
    expect(result.privateValue).toBeUndefined();
    await expect(f.call(request)).rejects.toMatchObject({ code: "EXECUTION_INVALID" });
    expect(f.counts.executed).toBe(1);
  } finally { f.close(); }
});

test("perception runtime rechecks grants after approval and denies input without persistent receipts", async () => {
  let change!: () => void;
  const f = fixture({ approval: { approve: async () => { change(); return true; } } });
  change = () => f.grant({ ...approved, authorityEpoch: 2 });
  try {
    const frame = await f.observe();
    await expect(f.call({ op: "execute", leaseId: frame.leaseId, plan: plan(frame) })).rejects.toBeDefined();
    f.grant({ ...approved, permissions: { ...approved.permissions, persist: false } });
    const second = await f.observe();
    await expect(f.call({ op: "execute", leaseId: second.leaseId, plan: plan(second) })).rejects.toMatchObject({ code: "PERCEPTION_INPUT_DENIED" });
    expect(f.counts.executed).toBe(0);
  } finally { f.close(); }
});

test("perception runtime interrupts asynchronous work and recovers without replay", async () => {
  const f = fixture();
  try {
    const started = gate(), stopped = gate();
    f.session.execute = async (_plan, control) => {
      f.counts.executed++;
      started.release();
      await new Promise<void>(resolve => control.signal.addEventListener("abort", () => resolve(), { once: true }));
      stopped.release();
      return { status: "interrupted" };
    };
    const frame = await f.observe();
    const { leaseId } = frame;
    const { executionId } = await f.call({ op: "executeAsync", leaseId, plan: plan(frame) });
    await started.pending;
    expect(await f.call({ op: "executionStatus", leaseId, executionId })).toMatchObject({ status: "running" });
    await f.call({ op: "interrupt", leaseId, executionId });
    await stopped.pending;
    expect(await f.call({ op: "executionStatus", leaseId, executionId })).toMatchObject({ status: "unknown" });
    await expect(f.call({ op: "recover", leaseId, recovery: { segmentId: "pending", evidence: true } })).rejects.toBeDefined();
    expect(await f.call({ op: "recover", leaseId, recovery: { segmentId: "pending" } })).toMatchObject({ status: "unresolved" });
    expect(f.counts).toMatchObject({ executed: 1, recovered: 1 });
  } finally { f.close(); }
});

test("perception runtime bounds full observation text, gates pixels and forwards afterAction evidence", async () => {
  const f = fixture();
  try {
    const original = f.session.observe;
    const requests: Args[] = [];
    f.session.observe = async (args, control) => {
      requests.push(args);
      const result = await original(args, control);
      const snapshot = result.snapshot!;
      const page = { ...snapshot.value.page, objects: [{ label: "x".repeat(5000) }] };
      return { ...result, snapshot: { ...snapshot, value: { ...snapshot.value, page } } };
    };
    const frame = await f.observe();
    expect(frame.page).toBeUndefined();
    expect(frame.summary).toMatchObject({ objectCount: 1 });
    const { leaseId } = frame;
    await expect(f.call({ op: "observe", leaseId, includePage: true })).rejects.toMatchObject({ code: "PERCEPTION_BUDGET" });
    await expect(f.call({ op: "observe", leaseId, image: { relevant: true, level: 2 } })).rejects.toMatchObject({ code: "PERCEPTION_PIXELS_DENIED" });
    const after = { consistency: "afterAction", actionId: "act", require: ["source_confirmed"], targetId: "obj" };
    await f.call({ op: "observe", leaseId, ...after });
    expect(requests.at(-1)).toMatchObject(after);
    f.session.observe = original;
    expect((await f.call({ op: "observe", leaseId, includePage: true })).page).toMatchObject({ objects: [] });
    f.session.observe = async (args, control) => {
      const result = await original(args, control);
      const snapshot = result.snapshot!;
      const decision = { ...snapshot.value.decision, objectDependencies: [{ objectId: "x".repeat(5000), objectRevision: 1 }] };
      return { ...result, snapshot: { ...snapshot, value: { ...snapshot.value, decision } } };
    };
    await expect(f.call({ op: "observe", leaseId })).rejects.toMatchObject({ code: "PERCEPTION_BUDGET" });
  } finally { f.close(); }
});

test("perception runtime ties image attachments to the current lease and charges once per digest", async () => {
  let attached = 0;
  const f = fixture({
    images(_scope, snapshot) {
      const { scopeId, leaseId } = snapshot.value.scope as {scopeId:string;leaseId:string};
      return {
        scopeId, leaseId, frame: snapshot.captureSequence, sourceGeneration: "source", structureVersion: 1,
        width: 2, height: 2, expiresAt: Date.now() + 2000, now: Date.now,
        authorized: () => true, read: () => new Uint8Array(12), charge: () => true, estimate: () => 20,
        attach() { attached++; return { ref: "attachment" }; },
      };
    },
  });
  f.grant({ ...approved, permissions: { ...approved.permissions, pixels: true } });
  try {
    const { leaseId } = await f.call(start);
    const args = { op: "observe", leaseId, image: { level: 1, relevant: true } };
    const frame = await f.call(args);
    expect(frame.image).toMatchObject({ metadata: { inputAllowed: false }, attachment: { ref: "attachment" } });
    expect((await f.call(args)).image).toBeUndefined();
    expect(attached).toBe(1);
  } finally { f.close(); }
});

test("perception runtime blocks stale decisions until reliable events are read and acknowledged", async () => {
  const f = fixture();
  try {
    const first = await f.observe();
    const { leaseId } = first;
    const end = f.runtime.beginTurn(scope);
    f.emit({ type: "dialog", priority: "P1" });
    const execute = { op: "execute", leaseId, plan: plan(first) };
    await expect(f.call(execute)).rejects.toMatchObject({ code: "PERCEPTION_INPUT_DENIED" });
    await expect(f.call({ op: "ack", leaseId, through: 1 })).rejects.toBeDefined();
    const page = await f.call({ op: "events", leaseId });
    expect(page).toMatchObject({ blocked: true, lastSequence: 1, events: [{ type: "dialog" }] });
    await f.call({ op: "ack", leaseId, through: 1 });
    end();
    expect((await f.runtime.beforeTurn(scope))[0].inputBlocked).toBe(false);
    await expect(f.call(execute)).rejects.toMatchObject({ code: "EXECUTION_INVALID" });
    const second = await f.observe();
    expect((await f.call({ ...execute, plan: plan(second) })).status).toBe("completed");
    f.emit({ type: "takeover", priority: "P0" });
    await f.call({ op: "events", leaseId });
    await f.call({ op: "ack", leaseId, through: 2 });
    const third = await f.observe();
    await expect(f.call({ ...execute, plan: plan(third) })).rejects.toMatchObject({ code: "EXECUTION_AUTHORITY_DENIED" });
  } finally { f.close(); }
});

test("perception runtime fails closed on event persistence loss and bounds event backlog", async () => {
  const f = fixture();
  try {
    const frame = await f.observe();
    const { leaseId } = frame;
    const original = f.events.append.bind(f.events);
    let writes = 0;
    f.events.append = (sub, event) => {
      writes++;
      if (event.type === "critical") throw new Error("storage unavailable");
      return original(sub, event);
    };
    for (let i = 0; i < 1000; i++) f.emit({ type: "noise", priority: "P4" });
    f.emit({ type: "critical", priority: "P1" });
    const page = await f.call({ op: "events", leaseId });
    expect(page).toMatchObject({ blocked: true, error: "PERCEPTION_EVENT_PERSISTENCE_FAILED" });
    expect((page.events as Args[])[0].type).toBe("EVENT_GAP");
    expect(writes).toBeLessThanOrEqual(128);
    await expect(f.call({ op: "execute", leaseId, plan: plan(frame) })).rejects.toMatchObject({ code: "PERCEPTION_EVENT_PERSISTENCE_FAILED" });
  } finally { f.close(); }
});

test("perception runtime cancels a pending open on attempt release and expires live leases", async () => {
  const entered = gate(), resume = gate();
  const f = fixture({ host: { async open() { entered.release(); await resume.pending; return f.session; } } });
  try {
    const pending = f.call(start);
    await entered.pending;
    f.runtime.release(scope);
    resume.release();
    await expect(pending).rejects.toMatchObject({ code: "PERCEPTION_REVOKED" });
    expect(f.counts.closed).toBe(1);
    const { leaseId } = await f.call({ ...start, durationMs: 20 });
    await new Promise(resolve => setTimeout(resolve, 50));
    await expect(f.call({ op: "status", leaseId })).rejects.toBeDefined();
    expect(f.counts.closed).toBe(2);
  } finally { f.close(); }
});

test("perception runtime serializes continuous capture and verifies watch output only from the host", async () => {
  const f = fixture();
  const entered = gate(), resume = gate();
  try {
    const original = f.session.observe;
    let calls = 0;
    f.session.observe = async (args, control) => {
      calls++;
      entered.release();
      await resume.pending;
      const result = await original(args, control);
      const snapshot = result.snapshot!;
      return { ...result, snapshot: { ...snapshot, value: { ...snapshot.value,
        watch: { targetClosed: true, completed: true, artifactVerified: calls > 2 } } } };
    };
    const { leaseId } = await f.call({ ...start, mode: "interactive" });
    await entered.pending;
    await new Promise(resolve => setTimeout(resolve, 80));
    expect(calls).toBe(1);
    resume.release();
    await f.call({ op: "pause", leaseId });
    expect((await f.call({ op: "status", leaseId })).status).toBe("paused");
    await f.call({ op: "resume", leaseId });
    await expect(f.call({ op: "watch", leaseId, watch: { timeoutMs: 5000, completed: true } })).rejects.toBeDefined();
    await f.call({ op: "watch", leaseId, watch: { timeoutMs: 5000 } });
    await f.call({ op: "observe", leaseId });
    expect((await f.call({ op: "status", leaseId })).watch).toMatchObject({ state: "COMPLETION_CANDIDATE" });
    await f.call({ op: "observe", leaseId });
    expect((await f.call({ op: "status", leaseId })).watch).toMatchObject({ state: "VERIFIED" });
  } finally { resume.release(); f.close(); }
});

test("perception runtime resumes a fully acknowledged subscription without resetting capture rates", async () => {
  const f = fixture();
  f.grant({ ...approved, budget: { ...approved.budget, maxCaptureRate: 1 / 60 } });
  try {
    const first = await f.observe();
    f.emit({ type: "warning", priority: "P1" });
    await f.call({ op: "events", leaseId: first.leaseId });
    await f.call({ op: "ack", leaseId: first.leaseId, through: 1 });
    await f.call({ op: "stop", leaseId: first.leaseId });
    const { leaseId } = await f.call(start);
    f.emit({ type: "second", priority: "P1" });
    const result = await f.call({ op: "events", leaseId });
    expect(result).toMatchObject({ blocked: true, events: [{ sequence: 2, type: "second" }] });
    await f.call({ op: "ack", leaseId, through: 2 });
    await expect(f.call({ op: "observe", leaseId })).rejects.toMatchObject({ code: "PERCEPTION_BUDGET" });
    expect(f.counts.observed).toBe(1);
  } finally { f.close(); }
});

test("perception runtime records only metered captures, defers execution for reads and skips competing observations", async () => {
  const f = fixture();
  const started = gate(), captured = gate(), executing = gate(), finish = gate();
  try {
    Object.assign(f.session, { metered: true });
    const original = f.session.observe;
    f.session.observe = async (args, control) => {
      if (args.consistency !== "latest") {
        expect(control.charge?.("capture")).toBe(true);
        expect(control.charge?.("inference")).toBe(true);
      }
      if (args.consistency === "latest") {
        started.release();
        await captured.pending;
      }
      return original(args, control);
    };
    f.session.execute = async () => {
      f.counts.executed++;
      executing.release();
      await finish.pending;
      return { status: "completed" };
    };
    const frame = await f.observe();
    const { leaseId } = frame;
    const read = f.call({ op: "observe", leaseId, consistency: "latest" });
    await started.pending;
    const exec = await f.call({ op: "executeAsync", leaseId, plan: plan(frame) });
    expect(exec.status).toBe("running");
    expect(f.counts.executed).toBe(0);
    captured.release();
    await read;
    await executing.pending;
    expect(await f.call({ op: "observe", leaseId })).toMatchObject({ status: "busy" });
    const result = await f.call({ op: "status", leaseId });
    expect(result.rates).toMatchObject({ capture: { count: 1 }, inference: { count: 1 } });
  } finally { captured.release(); finish.release(); f.close(); }
});

test("perception runtime records the real tool and action identities without inferring missing observations", async () => {
  const f = fixture();
  try {
    f.session.execute = async (_plan, control) => {
      control.markAction?.("T4", "act", { atMs: 15, clockDomain: "test-driver" });
      return { status: "completed" };
    };
    const frame = await f.observe();
    await f.runtime.invoke(scope, {
      op: "execute", surfaceId: "surface", leaseId: frame.leaseId, plan: plan(frame),
    }, () => true, "tool-123");
    const trace = f.runtime.tracing!.report(scope)!;
    const action = trace.actions.find(a => a.actionId === "act");
    expect(action).toMatchObject({ toolCallId: "tool-123", times: { T4: { atMs: 15, clockDomain: "test-driver" } } });
    expect(action!.times.T5).toBeUndefined();
    expect(trace.tools.find(item => item.toolCallId === "tool-123")!.times.T7).toBeDefined();
  } finally { f.close(); }
});

test("perception runtime rebinds advisory experience to a published frame and still requires approval", async () => {
  const f = fixture({
    experience: {
      async rebind(_scope, ref, published) {
        return {
          experience: { ...ref, summary: "observe", canAct: false, plan: {
            preconditions: [], steps: [{ action: "observe", target: "view" }],
            expectedEffects: [], failureConditions: [], recovery: "pause",
          } },
          planSuggestion: plan({ decision: published.basis, scope: published.scope }),
        };
      },
    },
    approval: { approve: async () => false },
  });
  try {
    f.grant({ ...approved, permissions: { ...approved.permissions, experience: true } });
    const { leaseId } = await f.call(start);
    const args = { op: "experience", leaseId, experience: { experienceId: "history", version: 1 } };
    await expect(f.call(args)).rejects.toMatchObject({ code: "PERCEPTION_OBSERVATION_REQUIRED" });
    const frame = await f.observe();
    const suggestion = await f.call(args);
    expect(suggestion.experience).toMatchObject({ canAct: false });
    expect(suggestion.planSuggestion).toMatchObject({ basis: frame.decision, scope: frame.scope });
    await expect(f.call({ op: "execute", leaseId, plan: suggestion.planSuggestion })).rejects.toMatchObject({ code: "EXECUTION_AUTHORITY_DENIED" });
    expect(f.counts.executed).toBe(0);
  } finally { f.close(); }
});

test("perception runtime times out a short watch without waiting for a capture or model turn", async () => {
  const f = fixture();
  try {
    const { leaseId } = await f.call(start);
    await f.call({ op: "watch", leaseId, watch: { timeoutMs: 15 } });
    await new Promise(resolve => setTimeout(resolve, 40));
    expect((await f.call({ op: "status", leaseId })).watch).toMatchObject({ state: "TIMEOUT", terminal: true });
    expect(await f.call({ op: "events", leaseId })).toMatchObject({ blocked: true, events: [{ type: "TIMEOUT" }] });
    expect(f.counts.observed).toBe(0);
  } finally { f.close(); }
});

test("perception runtime accepts candidate evidence only from the authorized execution checkpoint", async () => {
  const seen: unknown[] = [];
  const f = fixture({ experience: {
    rebind: async () => undefined,
    async checkpoint(owner, proof) { seen.push({ owner, proof }); },
  } });
  try {
    const proof = { planId: "demo", segmentId: "done", receiptDigest: "host-index", sourceGeneration: "source" };
    f.session.execute = async (_plan, control) => { await control.checkpoint?.(proof); return { status: "completed" }; };
    f.session.recover = async (_request, control) => { expect(control.checkpoint).toBeUndefined(); return { status: "unresolved" }; };
    const frame = await f.observe();
    await f.call({ op: "execute", leaseId: frame.leaseId, plan: plan(frame) });
    expect(seen).toHaveLength(0);
    await f.call({ op: "stop", leaseId: frame.leaseId });
    f.grant({ ...approved, permissions: { ...approved.permissions, experience: true } });
    const next = await f.observe();
    await expect(f.call({ op: "execute", leaseId: next.leaseId, plan: plan(next), checkpoint: proof })).rejects.toBeDefined();
    await f.call({ op: "execute", leaseId: next.leaseId, plan: plan(next) });
    expect(seen).toMatchObject([{ owner: scope, proof }]);
    await f.call({ op: "recover", leaseId: next.leaseId, recovery: { segmentId: "done" } });
    expect(seen).toHaveLength(1);
  } finally { f.close(); }
});

test("perception runtime checks elapsed watch deadlines before concurrent calls can dispatch", async () => {
  let now = 1000;
  const f = fixture({ clock: () => now });
  try {
    const frame = await f.observe();
    const { leaseId } = frame;
    await f.call({ op: "watch", leaseId, watch: { timeoutMs: 100 } });
    // Move the trusted clock without yielding to the timer queue. A delayed
    // timer cannot allow even one operation after the watch deadline.
    now += 100;
    const execute = f.call({ op: "execute", leaseId, plan: plan(frame) });
    const statuses = await Promise.all(Array.from({ length: 64 }, () => f.call({ op: "status", leaseId })));
    await expect(execute).rejects.toMatchObject({ code: "PERCEPTION_INPUT_DENIED" });
    expect(statuses.every(status => (status.watch as Args).state === "TIMEOUT")).toBe(true);
    const events = await f.call({ op: "events", leaseId });
    expect(events.events).toHaveLength(1);
    expect(f.counts.executed).toBe(0);
  } finally { f.close(); }
});

test("perception runtime needs a new verified frame after a critical event or observation loss", async () => {
  const f = fixture();
  const waiting = gate(), resume = gate();
  try {
    let state: "closed" | "lost" | "verified" = "closed";
    const observe = f.session.observe;
    f.session.observe = async (args, control) => {
      if (state === "lost") return { status: "capture_failed" };
      const snapshot = (await observe(args, control)).snapshot!;
      const watch = state === "closed" ? { targetClosed: true } : { completed: true, artifactVerified: true };
      return { status: "ok", snapshot: { ...snapshot, value: { ...snapshot.value, watch } } };
    };
    const { leaseId } = await f.call(start);
    const status = async () => (await f.call({ op: "status", leaseId })).watch;
    const read = async () => (await f.call({ op: "events", leaseId })).events as Args[];
    const sample = async (consistency = "fresh") => f.call({ op: "observe", leaseId, consistency });
    await f.call({ op: "watch", leaseId, watch: { timeoutMs: 5000 } });
    await sample();
    expect(await status()).toMatchObject({ state: "TARGET_CLOSED" });
    state = "lost";
    await sample();
    expect(await status()).toMatchObject({ state: "OBSERVATION_LOST" });
    state = "verified";
    await sample();
    expect(await status()).toMatchObject({ state: "COMPLETION_CANDIDATE", terminal: false });
    const loss = await read();
    expect(loss.map(event => event.type)).toEqual(["TARGET_CLOSED", "OBSERVATION_LOST"]);
    await f.call({ op: "ack", leaseId, through: loss.at(-1)!.sequence });
    f.runtime.beginDecision(scope, "after-loss");
    const append = f.events.append.bind(f.events);
    f.events.append = async (sub, input) => {
      if (input.priority === "P1") { waiting.release(); await resume.pending; }
      return append(sub, input);
    };
    f.emit({ type: "dialog", priority: "P1" });
    await waiting.pending;
    await sample();
    expect(await status()).toMatchObject({ state: "COMPLETION_CANDIDATE" });
    resume.release();
    const critical = await read();
    await sample();
    expect(await status()).toMatchObject({ state: "COMPLETION_CANDIDATE" });
    expect((await read()).map(event => event.type)).toEqual(["dialog"]);
    await f.call({ op: "ack", leaseId, through: critical.at(-1)!.sequence });
    f.runtime.beginDecision(scope, "after-dialog");
    await sample("latest");
    expect(await status()).toMatchObject({ state: "COMPLETION_CANDIDATE" });
    await sample();
    expect(await status()).toMatchObject({ state: "VERIFIED", terminal: true });
    expect(await read()).toMatchObject([{ type: "VERIFIED", priority: "P2", requiresAck: true }]);
  } finally { resume.release(); f.close(); }
});

test("perception runtime keeps completion provisional when its durable receipt cannot be written", async () => {
  const f = fixture();
  try {
    const observe = f.session.observe;
    f.session.observe = async (args, control) => {
      const snapshot = (await observe(args, control)).snapshot!;
      const watch = { completed: true, artifactVerified: true };
      return { status: "ok", snapshot: { ...snapshot, value: { ...snapshot.value, watch } } };
    };
    const { leaseId } = await f.call(start);
    await f.call({ op: "watch", leaseId, watch: { timeoutMs: 5000 } });
    let attempts = 0;
    f.events.append = () => { attempts++; throw new Error("storage unavailable"); };
    await f.call({ op: "observe", leaseId });
    await f.call({ op: "observe", leaseId });
    expect(attempts).toBe(1);
    expect(await f.call({ op: "status", leaseId })).toMatchObject({
      error: "PERCEPTION_EVENT_PERSISTENCE_FAILED", watch: { state: "COMPLETION_CANDIDATE", terminal: false },
    });
    expect(await f.call({ op: "events", leaseId })).toMatchObject({ events: [], blocked: true });
  } finally { f.close(); }
});

test("perception runtime charges watch details across status and resume without hiding the terminal state", async () => {
  const f = fixture();
  f.grant({ ...approved, budget: { ...approved.budget, maxNewTokensPerDecision: 2048 } });
  try {
    const original = f.session.observe;
    const evidenceRefs = Array.from({ length: 18 }, (_, i) => i + "-" + "a".repeat(64));
    f.session.observe = async (...args) => {
      const snapshot = (await original(...args)).snapshot!;
      const watch = { completed: true, artifactVerified: true, evidenceRefs };
      return { status: "ok", snapshot: { ...snapshot, value: { ...snapshot.value, watch } } };
    };
    f.runtime.beginDecision(scope, "one");
    const { leaseId } = await f.call(start);
    await f.call({ op: "watch", leaseId, watch: { timeoutMs: 5000 } });
    await f.call({ op: "observe", leaseId, consistency: "fresh" });
    const status = async (op = "status") => (await f.call({ op, leaseId })).watch;
    const redacted = { state: "VERIFIED", terminal: true, detailsOmitted: true };
    expect(await status()).toMatchObject(redacted);
    expect(await status("pause")).toMatchObject(redacted);
    expect(await status("resume")).toMatchObject(redacted);
    f.runtime.beginDecision(scope, "two");
    expect(await status()).toMatchObject({ state: "VERIFIED", evidenceRefs });
    const repeated = await status();
    expect(repeated).toMatchObject(redacted);
    expect(repeated).not.toHaveProperty("evidenceRefs");
    expect(repeated).not.toHaveProperty("lastProgress");
  } finally { f.close(); }
});

test("perception runtime pages an event backlog without starving observations or acknowledging hidden events", async () => {
  const f = fixture();
  f.grant({ ...approved, budget: { ...approved.budget, maxNewTokensPerDecision: 2048 } });
  try {
    const { leaseId } = await f.call(start);
    for (let i = 0; i < 32; i++) {
      f.emit({ type: "progress", priority: "P3", evidenceRefs: ["receipt-" + i] });
    }
    const observation = await f.call({ op: "observe", leaseId });
    expect(observation).toMatchObject({ status: "ok", summary: { pendingEventsOmitted: true } });
    const tail = JSON.parse((observation.summary as Args).tail as string);
    expect(tail.pendingEvents.length).toBeLessThanOrEqual(3);
    await expect(f.call({ op: "ack", leaseId, through: 1 })).rejects.toBeDefined();
    const read = (after: number) => f.call({ op: "events", leaseId, after });
    let delivered = 0;
    for (let round = 0; delivered < 32 && round < 32; round++) {
      f.runtime.beginDecision(scope, "batch-" + round);
      const page = await read(delivered);
      const items = page.events as Args[];
      expect(items.length).toBeGreaterThan(0);
      expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThanOrEqual(2048);
      for (const item of items) {
        expect(item.evidenceRefs).toEqual(["receipt-" + delivered]);
        expect(item.sequence).toBe(++delivered);
      }
      expect(page.lastSequence).toBe(delivered);
      if (delivered < 32) {
        expect(page.more).toBe(true);
        await expect(f.call({ op: "ack", leaseId, through: delivered + 1 })).rejects.toBeDefined();
        expect(await read(delivered)).toMatchObject({ events: [], lastSequence: delivered, more: true, detailsOmitted: true });
      }
      await f.call({ op: "ack", leaseId, through: delivered });
    }
    expect(delivered).toBe(32);
    expect((await read(delivered)).events).toEqual([]);
  } finally { f.close(); }
});

test("perception runtime previews a blocked event without granting acknowledgement until budgeted delivery", async () => {
  const f = fixture();
  f.grant({ ...approved, budget: { ...approved.budget, maxNewTokensPerDecision: 2048 } });
  try {
    const { leaseId } = await f.call(start);
    const refs = Array.from({ length: 4 }, (_, i) => String(i).repeat(350));
    f.emit({ type: "TIMEOUT", priority: "P2", requiresAck: true, evidenceRefs: refs });
    await f.call({ op: "observe", leaseId });
    const read = () => f.call({ op: "events", leaseId });
    const preview = await read();
    expect(preview).toMatchObject({ blocked: true, lastSequence: 0, detailsOmitted: true, more: true,
      events: [{ preview: true, priority: "P2", type: "TIMEOUT" }] });
    expect(JSON.stringify(preview)).not.toContain("evidenceRefs");
    await expect(f.call({ op: "ack", leaseId, through: 1 })).rejects.toBeDefined();
    f.runtime.beginDecision(scope, "event-details");
    expect(await read()).toMatchObject({ lastSequence: 1, events: [{ sequence: 1, evidenceRefs: refs }] });
    await f.call({ op: "ack", leaseId, through: 1 });
    f.runtime.beginDecision(scope, "oversized");
    f.emit({ type: "dialog", priority: "P1", evidenceRefs: [...refs, ...refs] });
    const compact = await read();
    expect(compact).toMatchObject({ blocked: true, lastSequence: 2, detailsOmitted: true,
      events: [{ sequence: 2, type: "dialog", requiresAck: true }] });
    expect(JSON.stringify(compact)).not.toContain("evidenceRefs");
    expect((await f.call({ op: "ack", leaseId, through: 2 })).blocked).toBe(false);
  } finally { f.close(); }
});

test("perception runtime shares one decision budget across five requests, sources and renewed leases", async () => {
  const f = fixture();
  f.grant({ ...approved, budget: { ...approved.budget, maxNewTokensPerDecision: 2048 } });
  try {
    f.runtime.beginDecision(scope, "harness-decision");
    const first = await f.call(start);
    const second = await f.call({ ...start, kind: "browser" });
    const reads = [
      { op: "observe", leaseId: first.leaseId },
      { op: "observe", kind: "browser", leaseId: second.leaseId },
    ];
    const outcomes = await Promise.allSettled(Array.from({length: 5}, (_, i) => f.call(reads[i % 2])));
    const successful = outcomes.filter(result => result.status === "fulfilled");
    expect(successful.length).toBeGreaterThan(0);
    expect(successful.length).toBeLessThan(5);
    expect(successful.reduce((n, result) => n + Buffer.byteLength(JSON.stringify(result.value)), 0)).toBeLessThanOrEqual(2048);
    for (const result of outcomes) if (result.status === "rejected") expect(result.reason.code).toBe("PERCEPTION_BUDGET");
    f.runtime.beginDecision(scope, "harness-decision");
    await expect(f.call(reads[0])).rejects.toMatchObject({ code: "PERCEPTION_BUDGET" });
    await f.call({ op: "stop", leaseId: first.leaseId });
    const { leaseId } = await f.call(start);
    await expect(f.call({ op: "observe", leaseId })).rejects.toMatchObject({ code: "PERCEPTION_BUDGET" });
    await expect(f.call({ op: "observe", leaseId, decisionId: "guest" })).rejects.toMatchObject({ code: "PERCEPTION_INVALID" });
    const end = f.runtime.beginTurn(scope);
    expect(await f.call({ op: "observe", leaseId })).toMatchObject({ status: "ok" });
    end();
  } finally { f.close(); }
});

test("perception runtime neither charges a later decision nor commits an undelivered observation", async () => {
  const f = fixture();
  const entered = gate(), resume = gate();
  let commits = 0;
  try {
    f.runtime.beginDecision(scope, "old");
    const { leaseId } = await f.call(start);
    const original = f.session.observe;
    f.session.observe = async (args, control) => {
      control.deferIssuance?.(() => { commits++; });
      entered.release();
      await resume.pending;
      return original(args, control);
    };
    const pending = f.call({ op: "observe", leaseId });
    await entered.pending;
    f.runtime.beginDecision(scope, "new");
    resume.release();
    await expect(pending).rejects.toMatchObject({ code: "PERCEPTION_BUDGET" });
    expect(commits).toBe(0);
    expect(await f.call({ op: "observe", leaseId })).toMatchObject({ status: "ok" });
    expect(commits).toBe(1);
  } finally { resume.release(); f.close(); }
});

test("perception runtime shares the image allowance across browser and desktop sources", async () => {
  const f = fixture({ images(_scope, snapshot) {
    const { scopeId, leaseId } = snapshot.value.scope as {scopeId:string;leaseId:string};
    return {
      scopeId, leaseId, frame: snapshot.captureSequence, sourceGeneration: "source", structureVersion: 1,
      width: 2, height: 2, expiresAt: Date.now() + 2000, now: Date.now,
      authorized: () => true, read: () => new Uint8Array(12), charge: () => true, estimate: () => 20,
      attach() { return { ref: "attachment" }; },
    };
  } });
  try {
    f.grant({ ...approved, permissions: { ...approved.permissions, pixels: true } });
    const first = await f.call(start);
    const second = await f.call({ ...start, kind: "browser" });
    const args = { op: "observe", image: { level: 1, relevant: true } };
    const browser = { ...args, kind: "browser", leaseId: second.leaseId };
    expect((await f.call({ ...args, leaseId: first.leaseId })).image).toBeDefined();
    expect((await f.call(browser)).image).toBeUndefined();
    f.runtime.beginDecision(scope, "next");
    expect((await f.call(browser)).image).toBeDefined();
  } finally { f.close(); }
});

test("perception runtime preserves a pending watch across restart and resumes the original session once", async () => {
  const db = new ManagedDatabase(":memory:");
  const events = new PerceptionEventService(new SyncPerceptionEventStore(db));
  const wake = new PerceptionWakeScheduler(db, events);
  const f = fixture({ wake, events });
  const active = () => true;
  const control = { active, signal: new AbortController().signal };
  let next: ReturnType<typeof fixture> | undefined;
  try {
    const { leaseId } = await f.call(start);
    await f.call({ op: "watch", leaseId, waitForWake: true, watch: { timeoutMs: 5000 } });
    const pending = f.runtime.waitForWake(scope, { ...control, sessionId: "official-session" });
    for (let i = 0; i < 100 && !(await wake.binding(scope))?.sessionId; i++) await Promise.resolve();
    expect((await wake.binding(scope))?.sessionId).toBe("official-session");
    f.runtime.close();
    await expect(pending).rejects.toBeDefined();
    const restored = new PerceptionWakeScheduler(db, events);
    next = fixture({ wake: restored, events });
    const original = next.session.observe;
    next.session.observe = async (args, context) => {
      const snapshot = (await original(args, context)).snapshot!;
      return { status: "ok", snapshot: { ...snapshot, value: { ...snapshot.value, watch: { completed: true, artifactVerified: true } } } };
    };
    const receipt = await next.runtime.restoreWait(scope, control);
    expect(receipt).toMatchObject({ sessionId: "official-session", eventTypes: ["VERIFIED"], through: 1 });
    expect(receipt!.leaseId).not.toBe(leaseId);
    expect(await next.runtime.waitForWake(scope, { ...control, sessionId: "official-session" })).toBeUndefined();
    expect((await restored.binding(scope))?.sessionId).toBe("official-session");
    const page = await next.call({ op: "events", leaseId: receipt!.leaseId });
    expect(page).toMatchObject({ blocked: true, events: [{ type: "VERIFIED", requiresAck: true }] });
    next.close();
    const unacknowledged = new PerceptionWakeScheduler(db, events);
    next = fixture({ wake: unacknowledged, events });
    const replay = await next.runtime.restoreWait(scope, control);
    expect(replay).toMatchObject({ sessionId: "official-session", eventTypes: ["VERIFIED"], through: 1 });
    expect(next.counts.observed).toBe(0);
    expect((await next.call({ op: "status", leaseId: replay!.leaseId })).watch)
      .toMatchObject({ state: "VERIFIED", terminal: true });
    await next.call({ op: "events", leaseId: replay!.leaseId });
    await next.call({ op: "ack", leaseId: replay!.leaseId, through: replay!.through });
    expect(await unacknowledged.binding(scope)).toBeUndefined();
    const reread = next.session.observe;
    next.session.observe = async (args, context) => {
      const snapshot = (await reread(args, context)).snapshot!;
      return { status: "ok", snapshot: { ...snapshot, value: { ...snapshot.value, watch: { completed: true, artifactVerified: true } } } };
    };
    await next.call({ op: "observe", leaseId: replay!.leaseId });
    expect((await next.call({ op: "events", leaseId: replay!.leaseId })).events).toEqual([]);
  } finally { next?.close(); f.close(); db.close(); }
});

test("perception runtime binds visible deltas to the last delivered capture and reports effective limits", async () => {
  const f = fixture();
  try {
    const { capabilities, leaseId } = await f.call(start);
    expect(capabilities).toMatchObject({ supportedActions: ["observe"], maxSteps: 64,
      maxDurationMs: 60_000, maxIssuedObservations: 32, supportsAsync: true });
    const original = f.session.observe;
    const captures: (number | undefined)[] = [];
    f.session.observe = async (args, control) => {
      captures.push(control.previousCaptureSequence);
      const snapshot = (await original(args, control)).snapshot!;
      const n = snapshot.captureSequence;
      const page = { frame: 1, objects: [{ role: "display", box: [2, 2, 6, 5], privateLabel: "secret" }] };
      const changes = n !== 2 ? undefined : [{ index: 0, type: "text_changed" as const, priority: "focus" as const,
        identity: { verified: true, objectId: "d" }, text: { verified: true, before: "0", after: "3" } }];
      return { status: "ok", snapshot: { ...snapshot, structureRevision: n === 3 ? 2 : 1, continuityGap: n === 4,
        value: { ...snapshot.value, page, changes } } };
    };
    const read = async () => {
      const frame = await f.call({ op: "observe", leaseId });
      expect(frame.page).toBeUndefined();
      const tail = (frame.summary as Args).tail as string;
      expect(tail.includes("secret")).toBe(false);
      return JSON.parse(tail);
    };
    expect(await read()).toMatchObject({ baseline: "initial", changes: [{ role: "display", type: "added" }] });
    expect(await read()).toMatchObject({ previous: 1, changes: [{ type: "text_changed", before: "0", after: "3" }] });
    f.runtime.beginDecision(scope, "second-inspection");
    expect(await read()).toMatchObject({ revisionChanged: true, previousRevision: 1, revision: 2 });
    expect(await read()).toMatchObject({ baseline: "reset", continuityGap: true });
    expect(captures).toEqual([undefined, 1, 2, 3]);
  } finally { f.close(); }
});

test("perception runtime promotes requested stalls and terminal failures to reliable delivery", async () => {
  let now = 100;
  const f = fixture({ clock: () => now });
  try {
    const { leaseId } = await f.call(start);
    await f.call({ op: "watch", leaseId, watch: { stallTimeoutMs: 20, timeoutMs: 1000, notify: ["STALLED"] } });
    now += 25;
    await f.call({ op: "observe", leaseId });
    const original = f.session.observe;
    f.session.observe = async (args, control) => {
      const snapshot = (await original(args, control)).snapshot!;
      return { status: "ok", snapshot: { ...snapshot, value: { ...snapshot.value, watch: { failed: true } } } };
    };
    await f.call({ op: "observe", leaseId });
    expect((await f.call({ op: "events", leaseId })).events).toMatchObject([
      { type: "STALLED", priority: "P2", requiresAck: true },
      { type: "FAILED", priority: "P1", requiresAck: true },
    ]);
  } finally { f.close(); }
});

test("perception runtime declines unsupported wake sessions and cancels revoked waits", async () => {
  const db = new ManagedDatabase(":memory:");
  const events = new PerceptionEventService(new SyncPerceptionEventStore(db));
  const wake = new PerceptionWakeScheduler(db, events);
  const f = fixture({ wake, events });
  try {
    const control = { active: () => true, signal: new AbortController().signal };
    const { leaseId } = await f.call(start);
    await f.call({ op: "watch", leaseId, waitForWake: true, watch: { timeoutMs: 5000 } });
    await expect(f.runtime.waitForWake(scope, control)).rejects.toMatchObject({ code: "PERCEPTION_SESSION_UNAVAILABLE" });
    const pending = f.runtime.waitForWake(scope, { ...control, sessionId: "official" });
    for (let i = 0; i < 100 && !(await wake.binding(scope))?.sessionId; i++) await Promise.resolve();
    f.grant();
    const rejection = expect(pending).rejects.toMatchObject({ code: "PERCEPTION_WAKE_INTERRUPTED" });
    await expect(f.call({ op: "status", leaseId })).rejects.toMatchObject({ code: "PERCEPTION_REVOKED" });
    await rejection;
    expect(await wake.binding(scope)).toBeUndefined();
    await expect(f.runtime.waitForWake(scope, { ...control, sessionId: "official" }))
      .rejects.toMatchObject({ code: "PERCEPTION_WAKE_INTERRUPTED" });
  } finally { f.close(); db.close(); }
});

test("perception runtime reserves one wake per attempt during concurrent same-source and cross-source registration", async () => {
  const db = new ManagedDatabase(":memory:");
  const events = new PerceptionEventService(new SyncPerceptionEventStore(db));
  const wake = new PerceptionWakeScheduler(db, events);
  const f = fixture({ wake, events });
  const register = (leaseId: unknown, surfaceId: string) => f.call({
    op: "watch", leaseId, surfaceId, waitForWake: true, watch: { timeoutMs: 5000 },
  });
  try {
    const a = await f.call({ ...start, surfaceId: "a" });
    const b = await f.call({ ...start, surfaceId: "b" });
    const pending = await Promise.allSettled([register(b.leaseId, "b"), register(a.leaseId, "a"), register(b.leaseId, "b")]);
    expect(pending.map(result => result.status === "rejected" ? result.reason.code : result.status))
      .toEqual(["fulfilled", "PERCEPTION_WAIT_EXISTS", "PERCEPTION_WAIT_EXISTS"]);
    expect(db.query("SELECT COUNT(*) AS n FROM perception_wake_waits").get()).toEqual({ n: 1 });
    expect(await wake.binding(scope)).toMatchObject({ leaseId: b.leaseId, surfaceId: "b" });
    await expect(register(a.leaseId, "a")).rejects.toMatchObject({ code: "PERCEPTION_WAIT_EXISTS" });
    await register(b.leaseId, "b");
    const control = { active: () => true, signal: new AbortController().signal, sessionId: "official" };
    const receipt = f.runtime.waitForWake(scope, control);
    await expect(f.runtime.waitForWake(scope, control)).rejects.toMatchObject({ code: "PERCEPTION_WAIT_EXISTS" });
    f.emit({ type: "dialog", priority: "P1" });
    await expect(receipt).resolves.toMatchObject({ leaseId: b.leaseId, surfaceId: "b", through: 1 });
    await expect(register(a.leaseId, "a")).rejects.toMatchObject({ code: "PERCEPTION_WAIT_EXISTS" });
    await f.call({ op: "events", leaseId: b.leaseId, surfaceId: "b" });
    await f.call({ op: "ack", leaseId: b.leaseId, surfaceId: "b", through: 1 });
    await register(a.leaseId, "a");
    await f.call({ op: "ack", leaseId: b.leaseId, surfaceId: "b", through: 1 });
    expect(await wake.binding(scope)).toMatchObject({ leaseId: a.leaseId, surfaceId: "a" });
  } finally { f.close(); db.close(); }
});

test("perception runtime clears an acknowledged terminal wake before the registering turn exits", async () => {
  const db = new ManagedDatabase(":memory:");
  const events = new PerceptionEventService(new SyncPerceptionEventStore(db));
  const wake = new PerceptionWakeScheduler(db, events);
  const f = fixture({ wake, events });
  try {
    const { leaseId } = await f.call(start);
    const end = f.runtime.beginTurn(scope);
    await f.call({ op: "watch", leaseId, waitForWake: true, watch: { timeoutMs: 5000 } });
    f.emit({ type: "progress", priority: "P3" });
    const original = f.session.observe;
    f.session.observe = async (args, context) => {
      const snapshot = (await original(args, context)).snapshot!;
      return { status: "ok", snapshot: { ...snapshot, value: { ...snapshot.value, watch: { completed: true, artifactVerified: true } } } };
    };
    await f.call({ op: "observe", leaseId });
    expect((await f.call({ op: "events", leaseId })).events).toMatchObject([
      { sequence: 1, type: "progress" }, { sequence: 2, type: "VERIFIED", requiresAck: true },
    ]);
    await f.call({ op: "ack", leaseId, through: 1 });
    expect(await wake.binding(scope)).toMatchObject({ leaseId });
    await f.call({ op: "ack", leaseId, through: 2 });
    await f.call({ op: "ack", leaseId, through: 2 });
    expect(await wake.binding(scope)).toBeUndefined();
    end();
    await expect(f.runtime.waitForWake(scope, { active: () => true, signal: new AbortController().signal }))
      .resolves.toBeUndefined();
  } finally { f.close(); db.close(); }
});

test("perception runtime releases a wake reservation after storage failure or cancellation during registration", async () => {
  const db = new ManagedDatabase(":memory:");
  const events = new PerceptionEventService(new SyncPerceptionEventStore(db));
  const wake = new PerceptionWakeScheduler(db, events);
  const f = fixture({ wake, events });
  const saved = gate(), resume = gate();
  try {
    const { leaseId } = await f.call(start);
    const register = () => f.call({ op: "watch", leaseId, waitForWake: true, watch: { timeoutMs: 5000 } });
    const watch = wake.watch.bind(wake);
    wake.watch = async () => { throw Error("PERCEPTION_STORAGE_UNAVAILABLE"); };
    await expect(register()).rejects.toMatchObject({ code: "PERCEPTION_STORAGE_UNAVAILABLE" });
    wake.watch = async (...args) => {
      await watch(...args);
      saved.release();
      await resume.pending;
    };
    const pending = register();
    await saved.pending;
    await f.call({ op: "pause", leaseId });
    await f.call({ op: "resume", leaseId });
    resume.release();
    await expect(pending).rejects.toMatchObject({ code: "PERCEPTION_REVOKED" });
    expect(await wake.binding(scope)).toBeUndefined();
    wake.watch = watch;
    await register();
    expect(await wake.binding(scope)).toMatchObject({ leaseId });
  } finally { resume.release(); f.close(); db.close(); }
});

function correctionFixture(options: PerceptionRuntimeOptions = {}) {
  const f = fixture(options);
  const edits: Args[] = [];
  const grants = { ...approved, permissions: { ...approved.permissions, annotate: true } };
  f.grant(grants);
  let revision = 0, frame = 3;
  const active = new Set<number>();
  const observe = f.session.observe;
  const visible = () => "r_6_" + frame + "_" + revision + "_0_1";
  const hidden = () => "r_6_" + frame + "_" + revision + "_0_2";
  const issued: string[][] = [];
  f.session.observe = async (args, control) => {
    const original = (await observe(args, control)).snapshot!;
    const target = { ref: visible(), box: [1, 1, 6, 6], role: "button", source: "vision", can_act: false };
    const page = { frame, revision, width: 24, height: 16, active: [...active], suspended: [],
      objects: [target, { ...target, ref: hidden(), box: [8, 1, 12, 6] }] };
    const changes = [{ index: 0, type: "added" as const, priority: "focus" as const, ...target }];
    control.deferIssuance?.(refs => { issued.push([...(refs ?? [])]); });
    return { status: "ok", snapshot: { ...original, structureRevision: revision,
      value: { ...original.value, page, changes } } };
  };
  f.session.correct = async (request, control) => {
    expect(await control.active()).toBe(true);
    expect(request).toMatchObject({ frame, structureRevision: revision });
    const change = request.change as Args;
    edits.push(change);
    revision++;
    if (change.op === "revoke") active.delete(Number(change.revision));
    else active.add(revision);
    return { status: "ok", structureRevision: revision, hidden: "private" };
  };
  const correct = (leaseId: unknown, change: Args) => ({ op: "correct", leaseId, frame, structureRevision: revision, change });
  return { ...f, grants, edits, issued, visible, hidden, correct, advance() { frame++; } };
}
const addRegion = { op: "add", box: [1, 1, 5, 5], kind: "button", name: "确认", layer: "ui" };

test("native topology selection changes the revision and rejects invalid part geometry and stale edits", async () => {
  const f = correctionFixture();
  try {
    f.grant({ ...f.grants, permissions: { ...f.grants.permissions, pixels: true } });
    const { leaseId } = await f.observe();
    Object.assign(f.session, { relationVersion: 2 });
    const op = { op: "relate", part: "segment", name: "Edge", anchor: [0, 0, 23, 16],
      box: [2, 2, 12, 12], points: [[2, 2], [10, 11]], motion: "ordered" };
    for (const bad of [{ points: [[2, 2], [12, 12]] }, { trigger: [1, 1, 6, 7] },
      { part: "polygon" }, { peers: [[1, 2, 30, 16]] }, { motion: "guess" }])
      await expect(f.call(f.correct(leaseId, { ...op, ...bad }))).rejects.toMatchObject({ code: "PERCEPTION_INVALID" });
    const apply = f.session.correct!;
    f.session.correct = async (request, control) => ({ ...await apply(request, control),
      relation: { id: "role." + "b".repeat(32), state: "selection", storage: "lease" } });
    const request = f.correct(leaseId, op);
    expect(await f.call(request)).toMatchObject({ structureRevision: 1, relation: { state: "selection" } });
    await expect(f.call(request)).rejects.toMatchObject({ code: "PERCEPTION_CORRECTION_STALE" });
    expect(f.edits.length).toBe(1);
  } finally { f.close(); }
});

test("component teaching separates receipt, visibility and action rights on fresh desktop frames", async () => {
  const f = correctionFixture();
  const id = "role." + "a".repeat(32);
  const edit = { op: "relate", anchor: [1, 1, 12, 14], box: [14, 2, 23, 11], name: "Copy", alignY: "top" };
  const match = { id, anchor: edit.anchor, box: edit.box, name: edit.name, via: "crop", can_act: false };
  try {
    const denied = await f.observe();
    await expect(f.call(f.correct(denied.leaseId, edit))).rejects.toMatchObject({ code: "PERCEPTION_LEASE_DENIED" });
    await f.call({ op: "stop", leaseId: denied.leaseId });
    f.grant({ ...f.grants, permissions: { ...f.grants.permissions, pixels: true } });
    const { leaseId } = await f.call(start);
    const observe = () => f.call({ op: "observe", leaseId });
    const first = await observe();
    for (const invalid of [{ ...edit, via: "model" }, { ...edit, alignY: "middle" }, { ...edit, box: [8, 1, 25, 11] },
      { ...edit, name: "a\n" }, { op: "unrelate", id: f.visible() }]) {
      await expect(f.call(f.correct(leaseId, invalid))).rejects.toMatchObject({ code: "PERCEPTION_INVALID" });
    }
    f.session.correct = async request => ({ status: "ok", structureRevision: request.structureRevision,
      relation: { id, state: (request.change as Args).op === "relate" ? "no_model" : "revoked",
        storage: (request.change as Args).op === "relate" ? "lease" : "none" } });
    expect(await f.call(f.correct(leaseId, edit))).toEqual({ status: "ok", structureRevision: 0,
      relation: { id, state: "no_model", storage: "lease" } });
    await expect(f.call({ op: "execute", leaseId, plan: plan(first) })).rejects.toMatchObject({ code: "EXECUTION_INVALID" });
    await expect(f.call(f.correct(leaseId, edit))).rejects.toMatchObject({ code: "PERCEPTION_CORRECTION_STALE" });
    f.runtime.beginDecision(scope, "next");
    expect(await observe()).not.toHaveProperty("relations");
    const read = f.session.observe;
    let pendingChanges = false;
    f.session.observe = async (...args) => {
      const { snapshot } = await read(...args);
      return { status: "ok", snapshot: { ...snapshot!, pendingChanges, value: { ...snapshot!.value, relations: [match] } } };
    };
    expect((await observe()).relations).toEqual([match]);
    expect(await f.call({ op: "observe", leaseId, consistency: "latest" })).not.toHaveProperty("relations");
    f.runtime.beginDecision(scope, "hidden");
    pendingChanges = true;
    expect(await observe()).not.toHaveProperty("relations");
    pendingChanges = false;
    match.can_act = true;
    await expect(observe()).rejects.toMatchObject({ code: "PERCEPTION_INVALID_SNAPSHOT" });
    match.can_act = false;
    await observe();
    expect(await f.call(f.correct(leaseId, { op: "unrelate", id }))).toMatchObject({ relation: { state: "revoked" } });
    expect(f.counts.executed).toBe(0);
  } finally { f.close(); }
});

test("desktop corrections require an annotated lease and a successfully delivered current observation", async () => {
  const f = correctionFixture();
  try {
    f.grant(approved);
    const denied = await f.observe();
    await expect(f.call(f.correct(denied.leaseId, addRegion))).rejects.toMatchObject({ code: "PERCEPTION_LEASE_DENIED" });
    await f.call({ op: "stop", leaseId: denied.leaseId });
    f.grant({ ...f.grants, permissions: { ...f.grants.permissions, input: false, execute: false, persist: false } });
    const { leaseId } = await f.call(start);
    const request = f.correct(leaseId, addRegion);
    await expect(f.call(request)).rejects.toMatchObject({ code: "PERCEPTION_CORRECTION_STALE" });
    await f.call({ op: "observe", leaseId });
    await expect(f.call({ ...request, leaseId: denied.leaseId })).rejects.toMatchObject({ code: "PERCEPTION_LEASE_DENIED" });
    await expect(f.call({ ...request, kind: "browser" })).rejects.toMatchObject({ code: "PERCEPTION_INVALID" });
    await expect(f.call({ ...request, frame: 1 })).rejects.toMatchObject({ code: "PERCEPTION_CORRECTION_STALE" });
    await expect(f.call({ ...request, structureRevision: 2 })).rejects.toMatchObject({ code: "PERCEPTION_CORRECTION_STALE" });
    for (const change of [{ ...addRegion, authority: "forged" }, { ...addRegion, box: [5, 1, 4, 2] },
      { op: "update", target: f.visible() }, { op: "revoke", revision: 0 }, { op: "anchor", box: addRegion.box }]) {
      await expect(f.call(f.correct(leaseId, change))).rejects.toMatchObject({ code: "PERCEPTION_INVALID" });
    }
    expect(await f.call(request)).toEqual({ status: "ok", structureRevision: 1 });
    expect(f.counts.executed).toBe(0);
    expect(f.edits).toEqual([addRegion]);
  } finally { f.close(); }
});

test("desktop corrections bind summary refs, consume old plans and revoke only issued revisions", async () => {
  const f = correctionFixture();
  try {
    const { leaseId } = await f.call(start);
    const initial = await f.call({ op: "observe", leaseId });
    expect(f.issued.at(-1)).toEqual([f.visible()]);
    await expect(f.call(f.correct(leaseId, { op: "hallucination", target: f.hidden() })))
      .rejects.toMatchObject({ code: "PERCEPTION_CORRECTION_STALE" });
    const edit = f.correct(leaseId, { op: "update", target: f.visible(), kind: "checkbox" });
    expect(await f.call(edit)).toEqual({ status: "ok", structureRevision: 1 });
    await expect(f.call(edit)).rejects.toMatchObject({ code: "PERCEPTION_CORRECTION_STALE" });
    await expect(f.call({ op: "execute", leaseId, plan: plan(initial) })).rejects.toMatchObject({ code: "EXECUTION_INVALID" });
    await expect(f.call(f.correct(leaseId, { op: "revoke", revision: 1 }))).rejects.toMatchObject({ code: "PERCEPTION_CORRECTION_STALE" });
    expect((await f.call({ op: "observe", leaseId, consistency: "latest" })).blocked).toBe(true);
    f.runtime.beginDecision(scope, "after-edit");
    await f.call({ op: "observe", leaseId, includePage: true });
    expect(f.issued.at(-1)).toEqual([f.visible(), f.hidden()]);
    const remove = f.correct(leaseId, { op: "hallucination", target: f.hidden() });
    expect(await f.call(remove)).toMatchObject({ structureRevision: 2 });
    await f.call({ op: "observe", leaseId });
    await expect(f.call(f.correct(leaseId, { op: "revoke", revision: 99 }))).rejects.toMatchObject({ code: "PERCEPTION_CORRECTION_STALE" });
    expect(await f.call(f.correct(leaseId, { op: "revoke", revision: 2 }))).toMatchObject({ structureRevision: 3 });
    f.runtime.beginDecision(scope, "after-revoke");
    await f.call({ op: "observe", leaseId });
    await expect(f.call(f.correct(leaseId, { op: "revoke", revision: 2 }))).rejects.toMatchObject({ code: "PERCEPTION_CORRECTION_STALE" });
    expect(f.edits).toHaveLength(3);
  } finally { f.close(); }
});

test("desktop corrections serialize against execution and stop on control takeover", async () => {
  const f = correctionFixture();
  const entered = gate(), resume = gate();
  try {
    const first = await f.observe();
    const { leaseId } = first;
    f.session.execute = async () => { entered.release(); await resume.pending; return { status: "completed" }; };
    const running = f.call({ op: "execute", leaseId, plan: plan(first) });
    await entered.pending;
    await expect(f.call(f.correct(leaseId, addRegion))).rejects.toMatchObject({ code: "EXECUTION_CONTROL_BUSY" });
    resume.release();
    await running;
    await f.call({ op: "observe", leaseId });
    const correcting = gate(), respond = gate();
    f.session.correct = async (_request, control) => {
      correcting.release();
      await respond.pending;
      expect(control.signal.aborted).toBe(true);
      expect(await control.active()).toBe(false);
      return { status: "revoked" };
    };
    const request = f.correct(leaseId, addRegion);
    const changing = f.call(request);
    await correcting.pending;
    expect(await f.call({ op: "observe", leaseId })).toMatchObject({ status: "busy" });
    await expect(f.call(request)).rejects.toMatchObject({ code: "EXECUTION_CONTROL_BUSY" });
    f.emit({ type: "takeover", priority: "P0" });
    respond.release();
    await expect(changing).rejects.toMatchObject({ code: "PERCEPTION_REVOKED" });
    expect(f.edits).toHaveLength(0);
  } finally { resume.release(); f.close(); }
});

test("desktop corrections reject a replaced background frame and exhausted decision budget before mutation", async () => {
  const f = correctionFixture();
  try {
    const { leaseId } = await f.call({ ...start, mode: "interactive" });
    const next = gate();
    const original = f.session.observe;
    f.session.observe = async (args, control) => {
      if (control.background) { f.advance(); next.release(); }
      return original(args, control);
    };
    await f.call({ op: "observe", leaseId });
    const edit = f.correct(leaseId, addRegion);
    await next.pending;
    await expect(f.call(edit)).rejects.toMatchObject({ code: "PERCEPTION_CORRECTION_STALE" });
    expect(f.edits).toHaveLength(0);
    const { leaseId: other } = await f.call({ ...start, kind: "browser" });
    await f.call({ op: "observe", leaseId: other, kind: "browser" });
    await expect(f.call({ ...edit, leaseId: other })).rejects.toMatchObject({ code: "PERCEPTION_LEASE_DENIED" });
  } finally { f.close(); }
  const sample = correctionFixture();
  let cost: number;
  try {
    const { leaseId } = await sample.call(start);
    const frame = await sample.call({ op: "observe", leaseId });
    cost = Buffer.byteLength(JSON.stringify(frame));
  } finally { sample.close(); }
  const denied = correctionFixture();
  try {
    denied.grant({ ...denied.grants, budget: { ...denied.grants.budget, maxNewTokensPerDecision: cost + 2 } });
    const { leaseId } = await denied.call(start);
    await denied.call({ op: "observe", leaseId });
    await expect(denied.call(denied.correct(leaseId, addRegion))).rejects.toMatchObject({ code: "PERCEPTION_BUDGET" });
    expect(denied.edits).toHaveLength(0);
  } finally { denied.close(); }
});

test("desktop corrections cannot cross a shared control fence or revive a revoked epoch", async () => {
  let approvals = 0;
  const authority = new ExecutionAuthority({ approve: async () => { approvals++; return true; } });
  const f = correctionFixture({ authority });
  try {
    const { leaseId } = await f.call(start);
    await f.call({ op: "observe", leaseId });
    const other = { ...scope, surfaceId: "alias", kind: "desktop" as const, attempt: 2 };
    const permit = await authority.reserve(other, { basis: { taskRevision: 3, authorityEpoch: 1,
      surfaceGeneration: "source" } }, approved, async () => true);
    try {
      await expect(f.call(f.correct(leaseId, addRegion))).rejects.toMatchObject({ code: "EXECUTION_CONTROL_BUSY" });
      expect(await permit.active()).toBe(true);
    } finally { permit.release(); }
    authority.takeover(approved.controlDomain, approved.authorityEpoch);
    await expect(f.call(f.correct(leaseId, addRegion))).rejects.toMatchObject({ code: "EXECUTION_AUTHORITY_DENIED" });
    expect(f.edits).toHaveLength(0);
    await f.call({ op: "stop", leaseId });
    f.grant({ ...f.grants, authorityEpoch: 2 });
    const next = await f.observe();
    expect(await f.call(f.correct(next.leaseId, addRegion))).toEqual({ status: "ok", structureRevision: 1 });
    expect(approvals).toBe(1);
  } finally { f.close(); }
});

function completedWatch(f: ReturnType<typeof fixture>) {
  const original = f.session.observe;
  f.session.observe = async (args, control) => {
    const snapshot = (await original(args, control)).snapshot!;
    const watch = { completed: true, artifactVerified: true, evidenceRefs: ["artifact"] };
    return { status: "ok", snapshot: { ...snapshot, value: { ...snapshot.value, watch } } };
  };
}

test("perception runtime keeps a completion provisional when a blocker arrives during persistence", async () => {
  const db = new ManagedDatabase(":memory:");
  const store = new SyncPerceptionEventStore(db);
  const events = new PerceptionEventService(store);
  const wake = new PerceptionWakeScheduler(db, events);
  const f = fixture({ events, wake });
  const persisted = gate(), release = gate();
  try {
    completedWatch(f);
    const { leaseId } = await f.call(start);
    await f.call({ op: "watch", leaseId, waitForWake: true, watch: { timeoutMs: 5000 } });
    const append = events.append.bind(events);
    let receipt!: Awaited<ReturnType<typeof append>>;
    events.append = async (sub, input) => {
      const saved = await append(sub, input);
      if (input.type === "VERIFIED") { receipt = saved; persisted.release(); await release.pending; }
      return saved;
    };
    const control = { active: () => true, sessionId: "official", signal: new AbortController().signal };
    const waiting = f.runtime.waitForWake(scope, control);
    const observing = f.call({ op: "observe", leaseId });
    await persisted.pending;
    const probe = events.read(receipt.subscriptionId, 0);
    f.emit({ priority: "P1", type: "dialog" });
    release.release();
    await observing;
    expect((await probe).events[0].type).toBe("COMPLETION_CANDIDATE");
    expect(await waiting).toMatchObject({ eventTypes: ["COMPLETION_CANDIDATE", "dialog"], through: 2 });
    expect((await f.call({ op: "status", leaseId })).watch).toMatchObject({ state: "COMPLETION_CANDIDATE", terminal: false });
    const expected = { ...receipt, type: "COMPLETION_CANDIDATE" };
    expect(store.read(receipt.subscriptionId, 0, 32).events[0]).toEqual(expected);
    expect(await f.call({ op: "events", leaseId })).toMatchObject({ blocked: true, events: [
      expected, { type: "dialog", priority: "P1", sequence: 2, requiresAck: true },
    ] });
    await f.call({ op: "ack", leaseId, through: 2 });
    await expect(events.demoteCompletion(receipt)).rejects.toThrow("PERCEPTION_EVENT_PERSISTENCE_FAILED");
    expect(store.read(receipt.subscriptionId, 0, 32)).toMatchObject({ events: [], acknowledgedThrough: 2 });
    f.runtime.beginDecision(scope, "after-dialog");
    await f.call({ op: "observe", leaseId, consistency: "latest" });
    expect((await f.call({ op: "status", leaseId })).watch).toMatchObject({ state: "COMPLETION_CANDIDATE" });
    await f.call({ op: "observe", leaseId, consistency: "fresh" });
    expect((await f.call({ op: "events", leaseId })).events).toMatchObject([{ type: "VERIFIED", sequence: 3 }]);
  } finally { release.release(); f.close(); db.close(); }
});

test("perception runtime does not restore a verified terminal past a later unacknowledged blocker", async () => {
  const db = new ManagedDatabase(":memory:");
  const events = new PerceptionEventService(new SyncPerceptionEventStore(db));
  const wake = new PerceptionWakeScheduler(db, events);
  const f = fixture({ events, wake });
  let next: ReturnType<typeof fixture> | undefined;
  try {
    completedWatch(f);
    const control = { active: () => true, sessionId: "official", signal: new AbortController().signal };
    const { leaseId } = await f.call(start);
    await f.call({ op: "watch", leaseId, waitForWake: true, watch: { timeoutMs: 5000 } });
    await f.call({ op: "observe", leaseId });
    expect(await f.runtime.waitForWake(scope, control)).toMatchObject({ eventTypes: ["VERIFIED"], through: 1 });
    const { subscriptionId } = (await wake.binding(scope))!;
    f.runtime.close();
    await events.append(subscriptionId, { type: "dialog", priority: "P1", sourceGeneration: "source",
      requiresAck: true, evidenceRefs: [], observedAt: Date.now() });
    for (let restart = 0; restart < 2; restart++) {
      next = fixture({ events, wake: new PerceptionWakeScheduler(db, events) });
      const resume = await next.runtime.restoreWait(scope, control);
      expect(resume).toMatchObject({ eventTypes: ["COMPLETION_CANDIDATE", "dialog"], through: 2 });
      expect((await next.call({ op: "status", leaseId: resume!.leaseId })).watch)
        .toMatchObject({ state: "COMPLETION_CANDIDATE", terminal: false });
      expect(next.counts.observed).toBe(0);
      expect((await events.read(subscriptionId, 0)).events.map(e => e.sequence)).toEqual([1, 2]);
      next.close();
      next = undefined;
    }
  } finally { next?.close(); f.close(); db.close(); }
});

test("desktop canvas reset retires plans, corrections, revision rights and image receipts inside one lease", async () => {
  let reads = 0, oldImage = false;
  const f = correctionFixture({ images(_scope, snapshot) {
    const { scopeId, leaseId } = snapshot.value.scope as {scopeId:string;leaseId:string};
    const page = snapshot.value.page as {width:number;height:number;frame:number};
    return {
      scopeId, leaseId, frame: page.frame, sourceGeneration: "source", structureVersion: snapshot.structureRevision,
      width: oldImage ? 24 : page.width, height: oldImage ? 16 : page.height, expiresAt: Date.now() + 5000,
      now: Date.now, authorized: () => true, read: () => { reads++; return new Uint8Array(12); },
      charge: () => true, estimate: () => 10, attach: () => ({ ref: "image-" + reads }),
    };
  } });
  try {
    f.grant({ ...f.grants, permissions: { ...f.grants.permissions, pixels: true } });
    const { leaseId } = await f.call(start);
    await f.call({ op: "observe", leaseId });
    await f.call(f.correct(leaseId, addRegion));
    const image = () => ({ relevant: true, level: 3, regions: [{ ref: f.visible(), box: [1, 1, 3, 3] }] });
    f.runtime.beginDecision(scope, "before-resize");
    const first = await f.call({ op: "observe", leaseId, image: image() });
    expect(first.image).toMatchObject({ attachment: { ref: "image-1" } });
    const oldTarget = f.visible();
    const edit = f.correct(leaseId, { op: "update", target: oldTarget, name: "old" });
    const oldPlan = { op: "execute", leaseId, plan: plan(first) };
    const original = f.session.observe;
    let reset = true;
    f.advance();
    f.session.observe = async (args, control) => {
      const snapshot = (await original(args, control)).snapshot!;
      const page = { ...snapshot.value.page, width: 48, height: 32 };
      return { status: "ok", snapshot: { ...snapshot, continuityGap: reset,
        value: { ...snapshot.value, page, changes: reset ? snapshot.value.changes : [],
          ...(reset && { baseline: "reset" as const }) } } };
    };
    f.runtime.beginDecision(scope, "resized");
    const baseline = await f.call({ op: "observe", leaseId, image: image() });
    expect(baseline).toMatchObject({ blocked: true, continuityGap: true });
    expect(JSON.parse((baseline.summary as Args).tail as string)).toMatchObject({
      baseline: "reset", changes: [{ ref: f.visible() }],
    });
    expect(baseline.image).toBeUndefined();
    expect(reads).toBe(1);
    await expect(f.call(oldPlan)).rejects.toMatchObject({ code: "EXECUTION_INVALID" });
    await expect(f.call(edit)).rejects.toMatchObject({ code: "PERCEPTION_CORRECTION_STALE" });
    await expect(f.call(f.correct(leaseId, addRegion))).rejects.toMatchObject({ code: "PERCEPTION_CORRECTION_STALE" });
    reset = false;
    expect(await f.call({ op: "observe", leaseId, consistency: "afterAction", actionId: "old", image: image() }))
      .toEqual({ leaseId, status: "unknown_action" });
    expect(reads).toBe(1);
    await expect(f.call(f.correct(leaseId, addRegion))).rejects.toMatchObject({ code: "PERCEPTION_CORRECTION_STALE" });
    oldImage = true;
    await expect(f.call({ op: "observe", leaseId, image: image() })).rejects.toMatchObject({ code: "PERCEPTION_PIXELS_DENIED" });
    expect(reads).toBe(1);
    oldImage = false;
    f.runtime.beginDecision(scope, "rebound");
    await expect(f.call({ op: "observe", leaseId, image: { ...image(),
      regions: [{ ref: oldTarget, box: [1, 1, 3, 3] }] } })).rejects.toMatchObject({ code: "PERCEPTION_PIXELS_DENIED" });
    expect(reads).toBe(1);
    const fresh = await f.call({ op: "observe", leaseId, image: image() });
    expect(fresh).toMatchObject({ blocked: false, image: { attachment: { ref: "image-2" } } });
    expect(f.issued.at(-1)).toEqual([f.visible()]);
    await expect(f.call(oldPlan)).rejects.toMatchObject({ code: "EXECUTION_INVALID" });
    await expect(f.call(f.correct(leaseId, { op: "update", target: oldTarget, name: "old" })))
      .rejects.toMatchObject({ code: "PERCEPTION_CORRECTION_STALE" });
    await expect(f.call(f.correct(leaseId, { op: "revoke", revision: 1 })))
      .rejects.toMatchObject({ code: "PERCEPTION_CORRECTION_STALE" });
    expect(await f.call(f.correct(leaseId, { op: "update", target: f.visible(), name: "new" })))
      .toMatchObject({ status: "ok", structureRevision: 2 });
    expect(f.counts.executed).toBe(0);
  } finally { f.close(); }
});

test("desktop canvas invalidation survives an over-budget reset and a late foreground delivery", async () => {
  const f = correctionFixture();
  const entered = gate(), resume = gate();
  try {
    const { leaseId } = await f.call(start);
    const first = await f.call({ op: "observe", leaseId });
    let hold = false;
    const previous = f.session.observe;
    f.session.observe = async (args, control) => {
      const result = await previous(args, control);
      if (hold) {
        const snapshot = result.snapshot!;
        return { status: "ok", snapshot: { ...snapshot, value: { ...snapshot.value,
          page: { ...snapshot.value.page, width: 40, height: 20, large: "x".repeat(5000) } } } };
      }
      return result;
    };
    const delayed = f.runtime.invoke(scope, { op: "observe", leaseId, surfaceId: "surface" }, async () => {
      if (f.counts.observed === 2) { entered.release(); await resume.pending; }
      return true;
    });
    await entered.pending;
    hold = true;
    await expect(f.call({ op: "observe", leaseId, includePage: true })).rejects.toMatchObject({ code: "PERCEPTION_BUDGET" });
    resume.release();
    await expect(delayed).rejects.toMatchObject({ code: "PERCEPTION_REVOKED" });
    await expect(f.call({ op: "execute", leaseId, plan: plan(first) })).rejects.toMatchObject({ code: "EXECUTION_INVALID" });
    f.runtime.beginDecision(scope, "new-screen");
    const baseline = await f.call({ op: "observe", leaseId });
    expect(baseline).toMatchObject({ continuityGap: true, blocked: true });
    expect(JSON.parse((baseline.summary as Args).tail as string).baseline).toBe("reset");
    const fresh = await f.call({ op: "observe", leaseId });
    expect(fresh.blocked).toBe(false);
    expect(await f.call({ op: "execute", leaseId, plan: plan(fresh) })).toMatchObject({ status: "completed" });
  } finally { resume.release(); f.close(); }
});

test("desktop canvas migration rebinds only active, delivered replacements for this lease's writes", async () => {
  for (const full of [false, true]) {
    const f = correctionFixture();
    try {
      const { leaseId } = await f.call(start);
      const observe = (includePage = false) => f.call({ op: "observe", leaseId, includePage });
      await observe();
      expect(await f.call(f.correct(leaseId, addRegion))).toMatchObject({ structureRevision: 1 });
      const original = f.session.observe;
      let gap = true;
      let expose = false;
      f.session.observe = async (args, control) => {
        const snapshot = (await original(args, control)).snapshot!;
        const row = { ref: "r_6_4_5_0_1", box: [2, 2, 10, 10], role: "button", source: "vision", can_act: false, sources: [4] };
        const page = { frame: 4, revision: 5, width: 48, height: 32, active: [1, 4, 5], suspended: [3], objects: [row] };
        const changes = expose ? [{ index: 0, type: "added" as const, priority: "focus" as const, ...row }] : [];
        return { status: "ok", snapshot: { ...snapshot, structureRevision: 5, continuityGap: gap,
          value: { ...snapshot.value, page, changes,
            migratedRevisions: [{ from: 1, to: 3 }, { from: 99, to: 5 }, { from: 1, to: 4 }] } } };
      };
      f.runtime.beginDecision(scope, "replacement");
      const reset = await observe();
      expect(reset.blocked).toBe(true);
      expect(reset.migratedRevisions).toBeUndefined();
      gap = false;
      await observe();
      const revoke = (revision: number) => f.call({ op: "correct", leaseId, frame: 4, structureRevision: 5,
        change: { op: "revoke", revision } });
      await expect(revoke(4)).rejects.toMatchObject({ code: "PERCEPTION_CORRECTION_STALE" });
      expose = !full;
      f.runtime.beginDecision(scope, "visible-replacement");
      const visible = await observe(full);
      if (!full) expect(JSON.parse((visible.summary as Args).tail as string).changes[0].sources).toEqual([4]);
      else expect((visible.page as Args).active).toContain(4);
      for (const stale of [1, 3, 5]) await expect(revoke(stale)).rejects.toMatchObject({ code: "PERCEPTION_CORRECTION_STALE" });
      f.session.correct = async request => {
        expect(request.change).toEqual({ op: "revoke", revision: 4 });
        return { status: "ok", structureRevision: 6 };
      };
      expect(await revoke(4)).toMatchObject({ status: "ok", structureRevision: 6 });
    } finally { f.close(); }
  }
});
