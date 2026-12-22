import { expect, test } from "bun:test";
import { DesktopExecution } from "../src/desktop-execution";
import { ExecutionAuthority } from "../src/execution-authority";
import { executionCapabilities, type ExecutionCapabilities } from "../src/execution-capabilities";

const scope = {
  businessSystemId: "b", projectId: "p", unitId: "u", runId: "r", unitRunId: "ur", attempt: 1,
  surfaceId: "desktop", kind: "desktop" as const,
};
const grant = { taskRevision: 2, authorityEpoch: 3, sourceGeneration: "surface", controlDomain: "control" };
const binding = { scopeId: "desktop", agentId: "agent", taskId: "task", surfaceId: "desktop", leaseId: "lease" };
function basis(decisionId: string) {
  return {
    decisionId, taskRevision: 2, authorityEpoch: 3, surfaceGeneration: "surface", topologyRevision: 1,
    objectDependencies: [{ objectId: "button", objectRevision: 1 }], regionDependencies: [], eventCursor: 1, createdAt: 1,
  };
}
const effect = { mode: "effect", conditions: [{ kind: "object_visible", target: "button" }] };
const observe = { actionId: "read", kind: "observe", risk: "low", verify: effect };
const click = { actionId: "input", kind: "click", risk: "low", target: "button", verify: effect };
function plan(id = "basis") {
  return {
    planId: "plan", scope: binding, basis: basis(id), preconditions: [], invalidationConditions: [],
    steps: [observe], maxSteps: 1, deadlineMs: 1000, onUnexpected: "pause",
    deferredPolicy: { maxDeferredSteps: 0, maxDeferredDurationMs: 0, maxVerificationDistance: 0 },
  };
}
function fixture(host: Partial<ExecutionCapabilities> | null = {}, waitForObservation = async () => {}, mayInput = true) {
  const calls: string[] = [];
  const execution = new DesktopExecution({
    scope, grant: { ...grant, permissions: { input: mayInput, execute: true, persist: true } },
    active: async () => true, waitForObservation,
    authority: new ExecutionAuthority({
      async approve() { calls.push("approval"); return true; },
      async approveRecovery() { calls.push("recovery approval"); return true; },
    }),
    control: (signal, active) => ({ signal, active, leaseId: "lease", taskRevision: 2, authorityEpoch: 3, eventCursor: 1 }),
    session: {
      capabilities: host === null ? undefined : {
        ...executionCapabilities({
          supportedActions: ["click", "observe", "wait"], supportedEvidence: [
            "captured_after_dispatch", "effect_observed", "source_confirmed", "business_verified",
          ], supportsRecovery: true, supportsAsync: true, supportsCheckpoint: true,
        }),
        ...host,
      },
      async observe() { throw Error("unexpected capture"); },
      async close() {},
      async execute(received) {
        calls.push("execute:" + (received as ReturnType<typeof plan>).maxSteps);
        return { status: "completed" };
      },
      async recover() { calls.push("recover"); return { status: "unresolved" }; },
    },
  });
  execution.publish(binding, basis("basis"));
  return { execution, calls };
}

test("desktop execution keeps an undeclared session read-only even with a valid grant and decision", async () => {
  const { execution, calls } = fixture(null);
  expect(execution.capabilities).toMatchObject({
    maxSteps: 0, maxDurationMs: 0, maxInputSteps: 0, supportedActions: [], supportedEvidence: [],
    supportsRecovery: false, supportsAsync: false, supportsCheckpoint: false,
  });
  expect(execution.latest()).toEqual({ scope: binding, basis: basis("basis") });
  await expect(execution.run(plan(), false, false)).rejects.toMatchObject({ code: "EXECUTION_INVALID" });
  await expect(execution.run(plan(), false, true)).rejects.toMatchObject({ code: "EXECUTION_INVALID" });
  await expect(execution.run({ segmentId: "segment" }, true, false)).rejects.toMatchObject({ code: "EXECUTION_INVALID" });
  expect(calls).toEqual([]);
});

test("desktop execution caps a trusted declaration and never admits guest capability overrides", async () => {
  const actions = ["observe", "handoff", "external", "observe"];
  const { execution, calls } = fixture({
    maxSteps: 512, maxDurationMs: 90000, maxIssuedObservations: 64,
    supportedActions: actions, supportedEvidence: ["unknown"],
  });
  actions.push("click");
  expect(execution.capabilities).toMatchObject({
    maxSteps: 64, maxDurationMs: 60000, maxIssuedObservations: 32, maxInputSteps: 0,
    supportedActions: ["observe"], supportedEvidence: [],
  });
  expect(Object.isFrozen(execution.capabilities)).toBe(true);
  expect(Object.isFrozen(execution.capabilities.supportedActions)).toBe(true);
  for (const override of [
    { maxSteps: 65 }, { deadlineMs: 60001 }, { capabilities: { maxSteps: 99 } },
    { steps: [click] }, { steps: [{ ...observe, kind: "handoff" }] },
    { deferredPolicy: { ...plan().deferredPolicy, maxDeferredSteps: 4 } },
    { maxSteps: 64, steps: Array.from({ length: 65 }, (_, index) => ({ ...observe, actionId: "read" + index })) },
  ]) {
    await expect(execution.run({ ...plan(), ...override }, false, false)).rejects.toMatchObject({ code: "EXECUTION_INVALID" });
  }
  expect(calls).toEqual([]);
  const steps = Array.from({ length: 64 }, (_, index) => ({ ...observe, actionId: "read" + index }));
  await execution.run({ ...plan(), maxSteps: 64, deadlineMs: 60000, steps }, false, false);
  expect(calls).toEqual(["approval", "execute:64"]);
});

test("desktop execution checks every step, evidence, wait, async and recovery before approval", async () => {
  const { execution, calls } = fixture({
    maxSteps: 2, maxDurationMs: 1000, supportedActions: ["click", "observe", "wait"],
    supportedEvidence: ["captured_after_dispatch"], supportsRecovery: false, supportsAsync: false,
    deferredPolicy: { maxDeferredSteps: 1, maxDeferredDurationMs: 100, maxVerificationDistance: 1 },
  });
  const wait = { ...observe, kind: "wait", timeoutMs: 501 };
  const checkpoint = { ...click, risk: "high", verify: { ...effect, mode: "checkpoint" } };
  for (const override of [
    { maxSteps: 3 }, { deadlineMs: 1001 }, { steps: [observe, click] }, { steps: [observe, checkpoint] },
    { deferredPolicy: { ...plan().deferredPolicy, maxDeferredDurationMs: 101 } },
    { steps: [observe, { ...click, kind: "hover" }] }, { steps: [wait, { ...wait, actionId: "next" }] },
  ]) {
    await expect(execution.run({ ...plan(), maxSteps: 2, ...override }, false, false)).rejects.toMatchObject({ code: "EXECUTION_INVALID" });
  }
  await expect(execution.run(plan(), false, true)).rejects.toMatchObject({ code: "EXECUTION_INVALID" });
  await expect(execution.run({ segmentId: "s" }, true, false)).rejects.toMatchObject({ code: "EXECUTION_INVALID" });
  expect(calls).toEqual([]);
  expect(execution.running).toBe(false);
  for (const item of [fixture({ supportsCheckpoint: false }), fixture({ supportedEvidence: [] }), fixture({}, undefined, false)]) {
    await expect(item.execution.run({ ...plan(), steps: [checkpoint] }, false, false)).rejects.toMatchObject({ code: "EXECUTION_INVALID" });
    expect(item.calls).toEqual([]);
  }
});

test("desktop execution limits unmonitored physical inputs separately from read-only steps", async () => {
  const { execution, calls } = fixture({ maxInputSteps: 64, supportsActionMonitoring: false });
  expect(execution.capabilities.maxInputSteps).toBe(1);
  await expect(execution.run({ ...plan(), maxSteps: 3, steps: [click, observe, { ...click, actionId: "next" }] },
    false, false)).rejects.toMatchObject({ code: "EXECUTION_INVALID" });
  expect(calls).toEqual([]);
  await execution.run({ ...plan(), maxSteps: 2, steps: [click, observe] }, false, false);
  expect(calls).toEqual(["approval", "execute:2"]);
});

test("desktop execution evicts the oldest distinct issuance and rechecks after waiting for a foreground read", async () => {
  const { execution, calls } = fixture({ maxIssuedObservations: 2 });
  execution.publish(binding, basis("second"));
  execution.publish(binding, basis("basis"));
  execution.publish(binding, basis("third"));
  await expect(execution.run(plan("second"), false, false)).rejects.toMatchObject({ code: "EXECUTION_INVALID" });
  expect(calls).toEqual([]);
  await execution.run(plan(), false, false);
  expect(calls).toEqual(["approval", "execute:1"]);
  const next = fixture({ maxIssuedObservations: 1 }, async () => { next.execution.publish(binding, basis("replaced")); });
  await expect(next.execution.run(plan(), false, false)).rejects.toMatchObject({ code: "EXECUTION_INVALID" });
  expect(next.calls).toEqual([]);
});

test("desktop execution binds the validated snapshot and reports the terminal background result only once", async () => {
  const { execution, calls } = fixture();
  const original = plan();
  const statuses: string[] = [];
  const pending = execution.run(original, false, false, undefined, status => statuses.push(status));
  original.maxSteps = 999;
  await pending;
  expect(calls).toEqual(["approval", "execute:1"]);
  expect(statuses).toEqual([]);
  execution.publish(binding, basis("new"));
  let complete!: () => void;
  const finished = new Promise<void>(resolve => { complete = resolve; });
  const job = await execution.run(plan("new"), false, true, undefined, status => {
    statuses.push(status);
    complete();
    throw Error("diagnostic callback failed");
  });
  await finished;
  expect(statuses).toEqual(["completed"]);
  expect(execution.status(String(job.executionId))).toMatchObject({ status: "completed" });
});
