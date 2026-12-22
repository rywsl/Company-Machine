import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ExecutionExperienceRegistry, FileExecutionExperienceStore,
  type ExecutionExperienceHost, type ExperienceScript,
} from "../src/execution-experience";
import {
  comparePerceptionExperiments, PerceptionTrace, type PerceptionExperiment,
} from "../src/perception-trace";

const caller = {
  businessSystemId: "org", projectId: "p", unitId: "station", runId: "run", unitRunId: "attempt", surfaceId: "editor",
};
const ref = { experienceId: "save", version: 1 };
const script: ExperienceScript = {
  application: { id: "editor", version: "2.1", layout: "main" },
  intent: "save-file", preconditions: ["document-open"], targetLocators: ["save-button"],
  dependencies: ["save-command-v1"], steps: [{ action: "click", target: "save-button" }],
  expectedEffects: ["file-saved"], failureConditions: ["conflict"], recovery: "handoff",
};

function fixture(directory: string) {
  const state = {
    user: "author" as string | undefined, duplicate: false, safe: true, dependencies: true, ready: true,
    version: "2.1", target: "r1", inspect: async () => {},
  };
  const host: ExecutionExperienceHost = {
    authorize: async () => state.user,
    inspect: async (_, entry) => {
      await state.inspect();
      return {
        application: { ...script.application, version: state.version },
        safeToPersist: state.safe, dependenciesCurrent: state.dependencies, preconditionsMet: state.ready,
        takeoverAndRecovery: true,
        runs: entry.evidenceRefs.map((evidenceRef) => ({
          runId: state.duplicate ? "one" : "run-" + evidenceRef, evidenceRef, success: evidenceRef !== "failed",
        })),
        targets: state.target ? [{ locator: "save-button", target: state.target }] : [],
      };
    },
  };
  const reopen = () => new ExecutionExperienceRegistry(new FileExecutionExperienceStore(directory), host);
  return { state, reopen, registry: reopen() };
}

test("execution experience requires independent review and fresh bindings across restarts", async () => {
  const directory = mkdtempSync(join(tmpdir(), "mao-experience-"));
  try {
    const { state, registry, reopen } = fixture(directory);
    expect((await registry.propose(caller, ref, script, "first")).status).toBe("candidate");
    expect(await registry.rebind(caller, ref)).toBeUndefined();
    await expect(registry.review(caller, ref)).rejects.toThrow();
    state.user = "reviewer";
    expect((await registry.review(caller, ref)).status).toBe("reviewed");
    expect(await registry.rebind(caller, ref)).toBeUndefined();
    state.duplicate = true;
    await expect(registry.record(caller, ref, "alias")).rejects.toThrow();
    state.duplicate = false;
    await expect(registry.record(caller, ref, "first")).rejects.toThrow();
    expect((await registry.record(caller, ref, "second")).successfulRuns).toBe(2);
    const other = reopen();
    const session = { ...caller, runId: "run2", unitRunId: "new" };
    state.user = "operator";
    state.target = "r99";
    const bound = await other.rebind(session, ref);
    expect(bound).toEqual({
      ...ref, canAct: false, summary: script.intent,
      plan: { preconditions: script.preconditions, expectedEffects: script.expectedEffects,
        steps: [{ action: "click", target: "r99" }], failureConditions: script.failureConditions, recovery: "handoff" },
    });
    expect(await other.rebind({ ...session, unitId: "other" }, ref)).toBeUndefined();
    expect(await other.rebind({ ...session, surfaceId: "other" }, ref)).toBeUndefined();
    expect(await other.rebind({ ...session, kind: "browser" }, ref)).toBeUndefined();
    state.version = "2.2";
    expect(await other.rebind(session, ref)).toBeUndefined();
    state.version = "2.1";
    state.target = "";
    expect(await other.rebind(session, ref)).toBeUndefined();
    state.target = "r3";
    state.dependencies = false;
    expect(await other.rebind(session, ref)).toBeUndefined();
    state.dependencies = true;
    state.ready = false;
    expect(await other.rebind(session, ref)).toBeUndefined();
    state.ready = true;
    state.inspect = async () => { state.user = undefined; };
    expect(await other.rebind(session, ref)).toBeUndefined();
    state.user = "operator";
    state.inspect = async () => { await registry.invalidate(caller, ref, "revoked"); };
    expect(await other.rebind(session, ref)).toBeUndefined();
    state.inspect = async () => {};
    expect(await reopen().rebind(caller, ref)).toBeUndefined();
    await expect(registry.propose(caller, { ...ref, version: 2 }, script, "new")).rejects.toThrow();
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test("execution experience rejects unsafe payloads and stale versions", async () => {
  const directory = mkdtempSync(join(tmpdir(), "mao-experience-"));
  try {
    const { state, registry, reopen } = fixture(directory);
    for (const unsafe of [
      { ...script, intent: "sk-do-not-store" }, { ...script, authorization: "embedded" },
      { ...script, failureConditions: [] }, { ...script, expectedEffects: [] },
      { ...script, steps: [{ action: "click" as const, target: "save-button", x: 100 }] },
      { ...script, steps: [{ action: "click" as const, target: "r1" }] },
    ]) await expect(registry.propose(caller, ref, unsafe, "success")).rejects.toThrow();
    state.safe = false;
    await expect(registry.propose(caller, ref, script, "success")).rejects.toThrow();
    state.safe = true;
    await expect(registry.propose(caller, ref, script, "failed")).rejects.toThrow();
    const competing = await Promise.allSettled([
      registry.propose(caller, ref, script, "first"), reopen().propose(caller, ref, script, "first"),
    ]);
    expect(competing.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    state.user = "reviewer";
    await registry.review(caller, ref);
    await registry.record(caller, ref, "second");
    const failed = await registry.record(caller, ref, "failed");
    expect(failed.status).toBe("deprecated");
    expect(failed.failedRuns).toBe(1);
    expect(await registry.rebind(caller, ref)).toBeUndefined();
    const next = { ...ref, version: 2 };
    await registry.propose(caller, next, script, "next");
    await expect(registry.invalidate(caller, ref, "revoked")).rejects.toThrow();
    state.user = "second-reviewer";
    await registry.review(caller, next);
    await registry.record(caller, next, "independent");
    expect(await registry.rebind(caller, ref)).toBeUndefined();
    expect((await registry.rebind(caller, next))?.version).toBe(2);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

const point = (atMs: number, clockDomain = "local") => ({ atMs, clockDomain });
const receipt = {
  provider: "offline", model: "test", modelVersion: "1", currency: "CNY", inputTokens: 10,
  cacheHitTokens: 7, cacheMissTokens: 3, visualTokens: 2, outputTokens: 1,
};

test("perception trace joins parallel requests and micro-actions without fabricating feedback", () => {
  const trace = new PerceptionTrace("job", "cold");
  const a = { requestId: "a" }, b = { requestId: "b" };
  const tool = { ...a, toolCallId: "t1" }, parallel = { ...b, toolCallId: "t2" };
  const action = { ...tool, actionId: "first" }, silent = { ...tool, actionId: "second" };
  trace.mark("T0", point(0));
  trace.mark("T1", point(8), b);
  trace.mark("T1", point(2), a);
  trace.mark("T2", point(12), a);
  trace.mark("T2", point(13), b);
  trace.mark("T3", point(14), tool);
  trace.mark("T3", point(16), parallel);
  trace.mark("T3", point(14), action);
  trace.mark("T4", point(18), action);
  trace.mark("T5", point(19), action);
  trace.mark("T6", point(23), action);
  trace.mark("T3", point(25), silent);
  trace.mark("T4", point(26), silent);
  trace.mark("T6", point(30), silent);
  trace.mark("T7", point(31), tool);
  trace.mark("T7", point(32), parallel);
  trace.mark("T8", point(35));
  trace.usage({ ...a, ...receipt, actualCost: 2, estimatedCost: 3 });
  trace.usage({ ...b, ...receipt, estimatedCost: 1, discarded: true });
  trace.usage({ ...b, ...receipt, estimatedCost: 1, discarded: true });
  const report = trace.report();
  expect(report.startup).toBe("cold");
  expect(report.harnessMs).toBe(2);
  expect(report.requests[1].decisionMs).toBe(10);
  expect(report.tools[0].transportMs).toBe(2);
  expect(report.actions[0].dispatchMs).toBe(4);
  expect(report.actions[0].feedbackMs).toBe(1);
  expect(report.actions[0].confirmationMs).toBe(5);
  expect(report.actions[1].feedbackMs).toBeNull();
  expect(report.actions[1].confirmationMs).toBe(4);
  expect(report.userToVisibleMs).toBe(19);
  expect(report.completionMs).toBe(35);
  expect(report.criticalPathMs).toBe(32);
  expect(report.criticalToolCallIds).toEqual(["t2"]);
  expect(report.totals).toEqual({
    currency: "CNY", actualCost: null, estimatedCost: 4, combinedCost: 3, costSource: "mixed",
    requestCount: 2, toolCallCount: 2, decisionCount: 2, effectiveDecisionCount: 1, discardedDecisions: 1,
    cancelledRequests: 0, inputTokens: 20, outputTokens: 2, visualTokens: 4,
    cacheHitTokens: 14, cacheMissTokens: 6, cacheHitRate: 0.7,
  });
});

test("perception trace preserves missing receipts and clock boundaries", () => {
  const trace = new PerceptionTrace("cross");
  trace.mark("T0", point(10));
  trace.mark("T1", point(20), { requestId: "missing" });
  trace.usage({ ...receipt, requestId: "cancelled", cancelled: true, estimatedCost: 0.5 });
  const action = { toolCallId: "tool", actionId: "step" };
  trace.mark("T3", point(25), action);
  trace.mark("T4", point(100, "driver"), action);
  trace.mark("T5", point(110, "driver"), action);
  trace.mark("T7", point(200), { toolCallId: "tool" });
  trace.mark("T8", point(8));
  const report = trace.report();
  expect(report.totals.requestCount).toBe(2);
  expect(report.totals.combinedCost).toBeNull();
  expect(report.totals.inputTokens).toBeNull();
  expect(report.actions[0].feedbackMs).toBe(10);
  expect(report.actions[0].dispatchMs).toBeNull();
  expect(report.actions[0].confirmationMs).toBeNull();
  expect(report.userToVisibleMs).toBeNull();
  expect(report.completionMs).toBeNull();
  trace.usage({ ...receipt, requestId: "missing", currency: "USD", actualCost: 0 });
  expect(trace.report().totals.cancelledRequests).toBe(1);
  expect(trace.report().totals.combinedCost).toBeNull();
  trace.mark("T5", point(111, "driver"), action);
  expect(trace.report().conflicts).toBe(1);
  expect(trace.report().actions[0].feedbackMs).toBeNull();
  expect(() => trace.usage({ ...receipt, requestId: "invalid", actualCost: -1 })).toThrow();
  expect(() => trace.usage({ ...receipt, requestId: "invalid", cacheHitTokens: 11 })).toThrow();
  expect(() => trace.mark("T4", point(40), { toolCallId: "tool" })).toThrow();
  const measured = new PerceptionTrace("measured");
  measured.usage({ ...receipt, requestId: "recorded", actualCost: 0, estimatedCost: 10 });
  expect(measured.report().totals.costSource).toBe("actual");
  expect(measured.report().totals.combinedCost).toBe(0);
  measured.usage({ ...receipt, requestId: "recorded", actualCost: 99 });
  expect(measured.report().totals.actualCost).toBeNull();
  expect(measured.report().conflicts).toBe(1);
});

test("perception experiments compare only matched A-E cohorts and retain failures", () => {
  function run(group: string) {
    const trace = new PerceptionTrace(group);
    trace.mark("T0", point(0));
    trace.mark("T8", point(25));
    trace.usage({ ...receipt, requestId: "req", estimatedCost: 1, decisionCount: 1 });
    return trace.report();
  }
  const rows: PerceptionExperiment[] = (["A", "B", "C", "D", "E"] as const).map((group) => ({
    group, trace: run(group),
    fixed: { application: "editor", version: "2.1", initialState: "empty", task: "save",
      permissions: "same", modelVersion: "1", verification: "file-checked" },
    success: group !== "C", safetyViolations: 0, wrongActions: 0, interventions: 0, corrections: 0,
    plans: 2, invalidatedPlans: 1, reuseAttempts: group === "E" ? 1 : 0, reuseHits: group === "E" ? 1 : 0,
    resources: { cpuMs: 25 },
  }));
  const result = comparePerceptionExperiments(rows);
  expect(result.comparable).toBe(false);
  expect(result.rows).toHaveLength(5);
  expect(result.successRate).toBe(0.8);
  expect(result.rows[2].success).toBe(false);
  expect(result.rows[3].reuseHitRate).toBeNull();
  expect(result.rows[4].reuseHitRate).toBe(1);
  expect(result.rows[4].invalidationRate).toBe(0.5);
  expect(() => comparePerceptionExperiments(rows.slice(1))).toThrow();
  rows[2].success = true;
  expect(comparePerceptionExperiments(rows).comparable).toBe(true);
  rows[2].trace = new PerceptionTrace("missing").report();
  expect(comparePerceptionExperiments(rows).comparable).toBe(false);
  rows[2].trace = run("C");
  rows[2].safetyViolations = 1;
  expect(comparePerceptionExperiments(rows).comparable).toBe(false);
  rows[2].fixed.verification = "weaker";
  expect(() => comparePerceptionExperiments(rows)).toThrow();
});
