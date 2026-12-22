import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AttemptBrowserVision } from "../src/browser-vision";
import { executionCapabilities } from "../src/execution-capabilities";
import { withPerceptionTurn, invokePerception } from "../src/operator-perception";
import { PerceptionEventService, SyncPerceptionEventStore } from "../src/perception-events";
import { PerceptionRuntime, type PerceptionRuntimeSession } from "../src/perception-runtime";
import { MAO_TRACE_CLOCK, PerceptionTraceAdapter } from "../src/perception-trace-adapter";
import { FakeClock } from "../src/legacy/foundation";
import { perceptionWallMs } from "../src/perception-clock";
import { SqliteStore } from "../src/db";
import { createUnitRunOwner } from "../src/unit-run-owner";

const scope = {
  businessSystemId: "business", projectId: "project", unitId: "unit", runId: "run", unitRunId: "attempt", attempt: 1,
};
const now = () => ({ atMs: performance.now(), clockDomain: MAO_TRACE_CLOCK });
const event = (perceptionTrace: object) => ({ type: "raw" as const, metadata: { perceptionTrace } });

function fixture(execute: PerceptionRuntimeSession["execute"]) {
  const root = mkdtempSync(join(tmpdir(), "mao-trace-"));
  const path = join(root, "trace.sqlite");
  const store = new SqliteStore(path, path);
  const { db } = store;
  const { id: businessSystemId } = store.createBusinessSystem({ name: "Trace" });
  const project = store.createIntake({ business_system_id: businessSystemId, name: "Trace", skip_default_units: true });
  const unit = store.createBusinessUnit({ businessSystemId, projectId: project.id, id: "tester", name: "Test",
    kind: "operator", status: "ready", metadata: {} });
  const run = store.createBusinessRun(businessSystemId)!;
  const owner = createUnitRunOwner();
  const attempt = store.claimUnitRun(run.id, unit.id, "session", owner)!;
  const scope = { businessSystemId, projectId: project.id, unitId: unit.id, runId: run.id,
    unitRunId: attempt.id, attempt: attempt.attempt };
  const vision = new AttemptBrowserVision(root);
  const runtime = new PerceptionRuntime({
    events: new PerceptionEventService(new SyncPerceptionEventStore(db)),
    approval: { approve: async () => true },
    authorize: async () => ({
      authorityEpoch: 1, taskRevision: 2, sourceGeneration: "source", controlDomain: "input",
      isolationDomain: "private", sharingPolicy: "private",
      permissions: { observe: true, input: true, execute: true, persist: true, pixels: false, experience: false,
        continuous: false, annotate: false },
      budget: {
        maxNewTokensPerDecision: 4096, maxVisualTokensPerMinute: 0, maxImagesPerDecision: 0, maxImagesPerMinute: 0,
        maxCaptureRate: 20, maxInferenceRate: 20, maxGpuMemoryBytes: 0, maxRetainedEvidenceBytes: 1024,
        maxLeaseDurationMs: 60_000, maxTaskCost: 1,
      },
    }),
    host: { async open(owner, generation) {
      return {
        capabilities: executionCapabilities({
          supportedActions: ["click"], supportedEvidence: ["captured_after_dispatch", "business_verified"],
          supportsAsync: true, supportsRecovery: false, supportsCheckpoint: true,
        }),
        async observe(_, control) {
          return { status: "ok", snapshot: {
            frameId: "frame", observationSeq: 1, captureSequence: 1, structureRevision: 1, sourceGeneration: generation,
            freshness: { structureAgeMs: 1 }, value: {
              page: { frame: 1, objects: [] },
              scope: { scopeId: "scope", agentId: owner.unitId, taskId: owner.unitRunId, surfaceId: owner.surfaceId,
                leaseId: control.leaseId },
              decision: { taskRevision: control.taskRevision, authorityEpoch: control.authorityEpoch, eventCursor: control.eventCursor,
                decisionId: "decision", topologyRevision: 1, objectDependencies: [], regionDependencies: [],
                createdAt: Date.now(), surfaceGeneration: generation },
            },
          } };
        },
        execute,
        async recover() { throw Error("unexpected"); },
        async close() {},
      };
    } },
  });
  const tracing = runtime.tracing!;
  const call = (tool: string, id: string, args: object) => invokePerception(runtime, scope, db, vision,
    () => store.ownsRunningUnitRun(attempt.id, owner.token),
    () => {}, tool, { surfaceId: "screen", ...args }, id);
  const request = async () => {
    const frame = await call("mcu.observe", "observe-mailbox", { perception: { mode: "on_demand", purpose: "demo" } });
    return { leaseId: frame.leaseId, plan: {
      planId: "plan", scope: frame.scope, basis: frame.decision, preconditions: [], invalidationConditions: [],
      steps: [{ kind: "click", target: "r1", actionId: "click", risk: "low", verify: { mode: "checkpoint", conditions: [] } }],
      deadlineMs: 1000, maxSteps: 1, onUnexpected: "pause",
      deferredPolicy: { maxDeferredSteps: 1, maxDeferredDurationMs: 1, maxVerificationDistance: 1 },
    } };
  };
  return { scope, tracing, runtime, unit, attempt, call, request, close() {
    vision.close();
    runtime.close();
    store.close();
    rmSync(root, { recursive: true, force: true });
  } };
}

test("perception adapter converts the injected monotonic clock to milliseconds independently of wall time", () => {
  const clock = new FakeClock();
  const started = perceptionWallMs(clock);
  const adapter = new PerceptionTraceAdapter({ clock });
  const tool = adapter.tool(scope, "clock")!;
  clock.advance(0.125);
  tool.finish("running", true);
  clock.advance(0.375);
  tool.settled("completed");
  const result = adapter.report(scope)!.tools[0];
  expect(perceptionWallMs(clock) - started).toBe(500);
  expect(result.acceptanceMs).toBe(125);
  expect(result.roundTripMs).toBe(500);
});

test("perception adapter joins Harness and runtime through a real execution control", async () => {
  const { scope, tracing, runtime, unit, attempt, call, request, close } = fixture(async (_, control) => {
    for (const stage of ["T3", "T4", "T5", "T6"] as const) control.markAction!(stage, "click", now());
    return { status: "completed" };
  });
  try {
    tracing.submitted(scope, now());
    await withPerceptionTurn(runtime, unit, attempt,
      async (_, emit, traceCost) => {
        const args = await request();
        const requestId = "request";
        emit!(event({ requestId, stage: "T1", ...now() }));
        emit!(event({ requestId, stage: "T2", ...now(), toolCallId: "execute-mailbox" }));
        const response = await call("mcu.execute", "execute-mailbox", args);
        expect(response.status).toBe("completed");
        expect(response).not.toHaveProperty("markAction");
        emit!(event({ requestId, final: true, usage: {
          provider: "offline", model: "fixture", modelVersion: "1", actualCost: 0.25, currency: "USD",
          inputTokens: 12, outputTokens: 6,
        } }));
        traceCost!({ source: "claude-cli-result", sessionId: "fixture", amountMicrousd: 250000 });
      });
    tracing.delivered(scope, now());
    const report = tracing.report(scope)!;
    expect(report.totals).toMatchObject({ requestCount: 1, toolCallCount: 2, actualCost: 0.25, visualTokens: null });
    expect(report.reportedSessionMicrousd).toBe(250000);
    expect(report.requests[0].decisionMs).toBeGreaterThanOrEqual(0);
    expect(report.tools[1].transportMs).toBeGreaterThanOrEqual(0);
    expect(report.tools[1].roundTripMs).toBeGreaterThanOrEqual(0);
    expect(report.actions[0]).toMatchObject({ requestId: "request", toolCallId: "execute-mailbox", actionId: "click" });
    expect(report.actions[0].dispatchMs).toBeGreaterThanOrEqual(0);
    expect(report.actions[0].feedbackMs).toBeGreaterThanOrEqual(0);
    expect(report.actions[0].confirmationMs).toBeGreaterThanOrEqual(0);
    expect(report.completionMs).toBeGreaterThanOrEqual(report.userToVisibleMs!);
    expect(report.criticalToolCallIds).toContain("execute-mailbox");
  } finally { close(); }
});

test("perception adapter separates asynchronous acceptance from the terminal receipt and silent verification", async () => {
  let release!: () => void;
  const blocked = new Promise<void>((resolve) => { release = resolve; });
  const { scope, tracing, call, request, close } = fixture(async (_, control) => {
    await blocked;
    control.markAction!("T3", "click", now());
    control.markAction!("T4", "click", { clockDomain: "remote-device", atMs: 100 });
    control.markAction!("T6", "click", { clockDomain: "remote-device", atMs: 128 });
    return { status: "completed" };
  });
  try {
    tracing.submitted(scope, now());
    const args = await request();
    const response = await call("mcu.executeAsync", "job", args);
    expect(response.status).toBe("running");
    const pending = tracing.report(scope)!;
    expect(pending.tools[1].acceptanceMs).toBeGreaterThanOrEqual(0);
    expect(pending.tools[1].times.T7).toBeUndefined();
    expect(pending.tools[1].roundTripMs).toBeNull();
    expect(pending.toolOutcomes.pending).toBe(1);
    expect(pending.criticalPathMs).toBeNull();
    expect(pending.actions).toHaveLength(0);
    release();
    // Completion must arrive through the background worker, with no status
    // tool call or client poll necessary to synthesize a terminal boundary.
    for (let i = 0; i < 50 && tracing.report(scope)!.tools[1].pending; ++i)
      await new Promise((resolve) => setTimeout(resolve, 5));
    const done = tracing.report(scope)!;
    expect(done.toolOutcomes.pending).toBe(0);
    expect(done.tools[1].outcome).toBe("completed");
    expect(done.tools[1].roundTripMs).toBeGreaterThanOrEqual(done.tools[1].acceptanceMs!);
    expect(done.criticalToolCallIds).toContain("job");
    expect(done.actions[0].times.T5).toBeUndefined();
    expect(done.actions[0].feedbackMs).toBeNull();
    expect(done.actions[0].dispatchMs).toBeNull();
    expect(done.actions[0].confirmationMs).toBe(28);
    expect(done.userToVisibleMs).toBeNull();
    expect(done.completionMs).toBeNull();
  } finally { release(); close(); }
});

test("perception adapter isolates attempts and tracks cancellation without guessing timestamps", async () => {
  const live = fixture(async () => ({ status: "decision_invalid" }));
  try {
    await withPerceptionTurn(live.runtime, live.unit, live.attempt, async (_, emit) => {
      emit!(event({ requestId: "existing", stage: "T2", toolCallId: "stale", ...now() }));
      expect((await live.call("mcu.execute", "stale", await live.request())).status).toBe("decision_invalid");
      const before = live.tracing.report(live.scope)!;
      expect(before.toolOutcomes.invalidated).toBe(1);
      expect(before.totals.discardedDecisions).toBe(0);
      emit!(event({ requestId: "existing", discarded: true }));
      emit!(event({ requestId: "waiting", stage: "T1", ...now() }));
      emit!({ type: "raw", metadata: { terminal: true, outcome: "interrupted", stopReason: "cancelled" } });
    });
    const result = live.tracing.report(live.scope)!;
    expect(result.totals).toMatchObject({ requestCount: 2, cancelledRequests: 1, discardedDecisions: 1 });
    expect(result.toolOutcomes).toEqual({ pending: 0, cancelled: 0, invalidated: 1 });
    expect(result.actions).toHaveLength(0);
  } finally { live.close(); }
  const tracing = new PerceptionTraceAdapter({ capacity: 2 });
  tracing.recorder(scope);
  tracing.harness(scope, { type: "session.started" });
  tracing.harness(scope, { type: "tool.started", metadata: { toolCallId: "unrelated" } });
  const empty = tracing.report(scope)!;
  expect(empty.times).toEqual({});
  expect(empty.startup).toBe("unknown");
  expect(empty.requests).toHaveLength(0);
  expect(empty.totals.inputTokens).toBeNull();
  const emit = (requestId: string, fields: object) => tracing.harness(scope, event({ requestId, ...fields }));
  emit("active", { stage: "T1", ...now() });
  emit("finished", { stage: "T2", ...now() });
  emit("finished", { final: true, usage: { provider: "offline", model: "fixture", inputTokens: 9 } });
  emit("finished", { discarded: true });
  emit("finished", { discarded: true });
  tracing.cancelPending(scope);
  tracing.cancelPending(scope);
  const pending = tracing.report(scope)!;
  expect(pending.totals).toMatchObject({ requestCount: 2, cancelledRequests: 1, discardedDecisions: 1,
    effectiveDecisionCount: 0, inputTokens: null, actualCost: null });
  emit("active", { final: true, usage: { provider: "offline", model: "fixture", inputTokens: 4 } });
  const receipt = { source: "claude-cli-result" as const, sessionId: "session", amountMicrousd: 260000 };
  tracing.sessionCost(scope, receipt);
  tracing.sessionCost(scope, receipt);
  const report = tracing.report(scope)!;
  expect(report.reportedSessionMicrousd).toBe(260000);
  expect(report.totals).toMatchObject({ requestCount: 2, cancelledRequests: 1, inputTokens: 13, actualCost: null });
  expect(report.completionMs).toBeNull();
  expect(report.conflicts).toBe(0);
  const fast = tracing.tool(scope, "fast-path")!;
  fast.settled("interrupted");
  fast.finish("running", true);
  tracing.tool(scope, "invalidated")!.finish("decision_invalid");
  const settled = tracing.report(scope)!;
  expect(settled.toolOutcomes).toEqual({ pending: 0, cancelled: 1, invalidated: 1 });
  expect(settled.totals.cancelledRequests).toBe(1);
  expect(settled.totals.discardedDecisions).toBe(1);
  expect(settled.conflicts).toBe(0);
  const malformed = tracing.tool(scope, "invalid-sample")!;
  malformed.markAction("T4", "click", { clockDomain: "device", atMs: -1 });
  malformed.finish();
  expect(tracing.report(scope)!.rejectedSamples).toBe(1);
  const next = { ...scope, attempt: 2 };
  expect(tracing.report(next)).toBeUndefined();
  tracing.tool(next, "async")!.finish();
  expect(tracing.report(next)!.actions).toHaveLength(0);
  tracing.recorder({ ...scope, unitId: "other" });
  expect(tracing.report(scope)).toBeUndefined();
  tracing.forget(next);
  expect(tracing.report(next)).toBeUndefined();
});
