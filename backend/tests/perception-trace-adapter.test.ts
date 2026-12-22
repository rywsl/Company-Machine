import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AttemptBrowserVision } from "../src/browser-vision";
import { withPerceptionTurn, invokePerception } from "../src/operator-perception";
import { PerceptionEventService, SyncPerceptionEventStore } from "../src/perception-events";
import { PerceptionRuntime } from "../src/perception-runtime";
import { MAO_TRACE_CLOCK, PerceptionTraceAdapter } from "../src/perception-trace-adapter";
import { ManagedDatabase } from "../src/sqlite";

const scope = {
  businessSystemId: "business", projectId: "project", unitId: "unit", runId: "run", unitRunId: "attempt", attempt: 1,
};
const now = () => ({ atMs: performance.now(), clockDomain: MAO_TRACE_CLOCK });
const event = (perceptionTrace: object) => ({ type: "raw" as const, metadata: { perceptionTrace } });

test("perception adapter joins Harness and runtime through a real execution control", async () => {
  const db = new ManagedDatabase(":memory:");
  const root = mkdtempSync(join(tmpdir(), "mao-trace-"));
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
        async execute(_, control) {
          for (const stage of ["T3", "T4", "T5", "T6"] as const) control.markAction!(stage, "click", now());
          return { status: "completed" };
        },
        async recover() { throw Error("unexpected"); },
        async close() {},
      };
    } },
  });
  const timestamps = { createdAt: "2026-01-01", updatedAt: "2026-01-01" };
  const tracing = runtime.tracing!;
  const call = (tool: string, id: string, args: object) => invokePerception(runtime, scope, vision, () => true,
    () => {}, tool, { surfaceId: "screen", ...args }, id);
  try {
    tracing.submitted(scope, now());
    await withPerceptionTurn(runtime,
      { ...timestamps, businessSystemId: scope.businessSystemId, projectId: scope.projectId, id: scope.unitId,
        kind: "operator", name: "Test", status: "running", metadata: {} },
      { ...timestamps, id: scope.unitRunId, unitId: scope.unitId, runId: scope.runId, attempt: 1,
        inputs: [], outputs: [], status: "running" },
      async (_, emit, traceCost) => {
        const frame = await call("mcu.observe", "observe-mailbox", { perception: { mode: "on_demand", purpose: "demo" } });
        const requestId = "request";
        emit!(event({ requestId, stage: "T1", ...now() }));
        emit!(event({ requestId, stage: "T2", ...now(), toolCallId: "execute-mailbox" }));
        const plan = {
          planId: "plan", scope: frame.scope, basis: frame.decision, preconditions: [], invalidationConditions: [],
          steps: [{ kind: "click", target: "r1", actionId: "click", risk: "low", verify: { mode: "checkpoint", conditions: [] } }],
          deadlineMs: 1000, maxSteps: 1, onUnexpected: "pause",
          deferredPolicy: { maxDeferredSteps: 1, maxDeferredDurationMs: 1, maxVerificationDistance: 1 },
        };
        const response = await call("mcu.execute", "execute-mailbox", { plan, leaseId: frame.leaseId });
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
  } finally {
    vision.close();
    runtime.close();
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("perception adapter isolates attempts and tracks cancellation without guessing timestamps", () => {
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
