import { expect, test } from "bun:test";
import {
  configurationTaskRef,
  createConfigurationTask,
  createMachineRuntimeLifecycle,
  lifecycleReadyForProduction,
  machineRuntimeLifecycleRef,
  machineRuntimeReadyForUse,
  transitionMachineRuntimeLifecycle,
  transitionConfigurationTask,
  lifecycleNeedsSupervision,
} from "../src/machine-lifecycle-contract";

const times = {
  now: "2026-12-26T00:00:00.000Z",
  claimBy: "2026-12-26T00:05:00.000Z",
  progressBy: "2026-12-26T00:15:00.000Z",
  totalDeadline: "2026-12-26T01:00:00.000Z",
};

const operator = { role: "operator" as const, actor: "operator-a", context: "ctx-a" };
const foreman = { role: "foreman" as const, actor: "foreman-a", context: "business-a" };

test("configuration tasks keep a bounded lifecycle and only publish approved revisions", () => {
  let task = createConfigurationTask({ id: "config-1", machineId: "machine-orders", owner: operator, ...times });
  expect(task.status).toBe("draft");
  expect(lifecycleReadyForProduction(task)).toBe(false);
  const initialRef = configurationTaskRef(task);
  task = transitionConfigurationTask(task, { type: "start", actor: operator, at: times.claimBy });
  task = transitionConfigurationTask(task, { type: "begin_testing", actor: operator, at: times.progressBy });
  task = transitionConfigurationTask(task, { type: "approve", actor: operator, revision: "revision-7", at: times.progressBy });
  expect(lifecycleReadyForProduction(task)).toBe(false);
  task = transitionConfigurationTask(task, { type: "publish", actor: operator, releaseId: "release-7", at: times.progressBy });
  expect(lifecycleReadyForProduction(task)).toBe(true);
  expect(configurationTaskRef(task)).toBe(initialRef);
});

test("operator configuration failures hand off to the business Foreman with a new epoch", () => {
  let task = createConfigurationTask({ id: "config-2", machineId: "machine-orders", owner: operator, ...times });
  task = transitionConfigurationTask(task, { type: "start", actor: operator, at: times.claimBy });
  task = transitionConfigurationTask(task, { type: "fail", actor: operator, reason: "mcp_changed", at: times.progressBy });
  const previousEpoch = task.epoch;
  task = transitionConfigurationTask(task, { type: "handoff", actor: operator, target: foreman, reason: "operator_unresolved", at: times.progressBy });
  expect(task.accountableOwner).toEqual(foreman);
  expect(task.epoch).toBe(previousEpoch + 1);
  expect(task.executor).toBeUndefined();
  expect(configurationTaskRef(task)).toBe(configurationTaskRef({ id: "config-2", machineId: "machine-orders" }));
  expect(task.evidence.map(item => item.type)).toEqual(["start", "fail", "handoff", "handoff_reason"]);
});

test("a Foreman-authored task cannot be handed to an Operator and expired deadlines are fenced", () => {
  const task = createConfigurationTask({ id: "config-3", machineId: "machine-orders", owner: foreman, ...times });
  const codeOf = (fn: () => unknown) => {
    try { fn(); } catch (error) { return (error as { code?: string }).code; }
    return undefined;
  };
  expect(codeOf(() => transitionConfigurationTask(task, { type: "start", actor: operator, at: times.claimBy }))).toBe("MACHINE_CONFIGURATION_INVALID");
  expect(codeOf(() => transitionConfigurationTask(task, { type: "start", actor: foreman, at: "2026-12-26T01:01:00.000Z" }))).toBe("MACHINE_CONFIGURATION_INVALID");
  expect(codeOf(() => transitionConfigurationTask(task, { type: "handoff", actor: foreman, target: operator, reason: "delegate", at: times.claimBy }))).toBe("MACHINE_CONFIGURATION_INVALID");
});

test("published and retired configuration tasks cannot reopen accountability through handoff", () => {
  let published = createConfigurationTask({ id: "config-terminal-published", machineId: "machine-orders", owner: foreman, ...times });
  published = transitionConfigurationTask(published, { type: "start", actor: foreman, at: times.claimBy });
  published = transitionConfigurationTask(published, { type: "begin_testing", actor: foreman, at: times.progressBy });
  published = transitionConfigurationTask(published, { type: "approve", actor: foreman, revision: "revision-terminal", at: times.progressBy });
  published = transitionConfigurationTask(published, { type: "publish", actor: foreman, releaseId: "release-terminal", at: times.progressBy });
  expect(() => transitionConfigurationTask(published, { type: "handoff", actor: foreman, target: foreman, reason: "late", at: times.progressBy }))
    .toThrow();

  let retired = createConfigurationTask({ id: "config-terminal-retired", machineId: "machine-orders", owner: foreman, ...times });
  retired = transitionConfigurationTask(retired, { type: "retire", actor: foreman, reason: "superseded", at: times.claimBy });
  expect(() => transitionConfigurationTask(retired, { type: "handoff", actor: foreman, target: foreman, reason: "late", at: times.progressBy }))
    .toThrow();
});

test("all Machine capability kinds share a generation-fenced runtime lifecycle", () => {
  const owner = { role: "foreman" as const, actor: "foreman-a", context: "business-a" };
  const now = "2026-12-26T00:00:00.000Z";
  const readyRef = "sha256:" + "a".repeat(64);
  for (const kind of ["web", "desktop", "inside", "application_mcp", "native_app", "local"] as const) {
    let record = createMachineRuntimeLifecycle({ id: `runtime-${kind}`, machineId: "machine-orders", kind, owner, now, totalDeadline: times.totalDeadline });
    expect(machineRuntimeLifecycleRef(record)).toMatch(/^sha256:[0-9a-f]{64}$/);
    record = transitionMachineRuntimeLifecycle(record, { type: "start", actor: owner, expectedGeneration: 0, at: times.claimBy });
    record = transitionMachineRuntimeLifecycle(record, { type: "ready", actor: owner, expectedGeneration: 0, configurationRef: readyRef, releaseId: "release-1", at: times.progressBy });
    expect(machineRuntimeReadyForUse(record)).toBe(true);
    expect(record.status).toBe("ready");
    expect(() => transitionMachineRuntimeLifecycle(record, { type: "degrade", actor: owner, expectedGeneration: 99, reason: "stale", at: times.progressBy })).toThrow();
  }
});

test("runtime readiness cannot replace its bound configuration revision", () => {
  const owner = { role: "foreman" as const, actor: "foreman-a", context: "business-a" };
  const first = "sha256:" + "a".repeat(64);
  const second = "sha256:" + "b".repeat(64);
  let record = createMachineRuntimeLifecycle({ id: "runtime-bound", machineId: "machine-orders", kind: "desktop", owner,
    now: times.now, totalDeadline: times.totalDeadline, configurationRef: first });
  record = transitionMachineRuntimeLifecycle(record, { type: "start", actor: owner, expectedGeneration: 0, at: times.claimBy });
  expect(() => transitionMachineRuntimeLifecycle(record, { type: "ready", actor: owner, expectedGeneration: 0,
    configurationRef: second, at: times.progressBy })).toThrow();
});

test("runtime lifecycle blocks unsafe recovery and preserves Foreman accountability", () => {
  const operator = { role: "operator" as const, actor: "operator-a", context: "ctx-a" };
  const foreman = { role: "foreman" as const, actor: "foreman-a", context: "business-a" };
  let record = createMachineRuntimeLifecycle({ id: "runtime-1", machineId: "machine-orders", kind: "desktop", owner: operator,
    now: times.now, totalDeadline: times.totalDeadline });
  record = transitionMachineRuntimeLifecycle(record, { type: "start", actor: operator, expectedGeneration: 0, at: times.claimBy });
  record = transitionMachineRuntimeLifecycle(record, { type: "block", actor: operator, expectedGeneration: 0, incidentId: "incident-1", reason: "crossdesk_lost", at: times.progressBy });
  record = transitionMachineRuntimeLifecycle(record, { type: "handoff", actor: operator, expectedGeneration: 0, target: foreman, reason: "operator_unresolved", at: times.progressBy });
  expect(record.accountableOwner).toEqual(foreman);
  expect(record.generation).toBe(1);
  expect(() => transitionMachineRuntimeLifecycle(record, { type: "start", actor: operator, expectedGeneration: 0, at: times.progressBy })).toThrow();
  expect(() => transitionMachineRuntimeLifecycle(record, { type: "start", actor: foreman, expectedGeneration: 0, at: times.progressBy })).toThrow();
  const resumed = transitionMachineRuntimeLifecycle(record, { type: "start", actor: foreman, expectedGeneration: 1, at: times.progressBy });
  expect(resumed.generation).toBe(2);
});

test("runtime ready keeps an existing configuration digest stable", () => {
  const owner = { role: "foreman" as const, actor: "foreman-a", context: "business-a" };
  const firstRef = "sha256:" + "a".repeat(64);
  const secondRef = "sha256:" + "b".repeat(64);
  let record = createMachineRuntimeLifecycle({ id: "runtime-config", machineId: "machine-orders", kind: "desktop", owner,
    now: times.now, totalDeadline: times.totalDeadline, configurationRef: firstRef });
  record = transitionMachineRuntimeLifecycle(record, { type: "start", actor: owner, expectedGeneration: 0, at: times.claimBy });
  expect(() => transitionMachineRuntimeLifecycle(record, { type: "ready", actor: owner, expectedGeneration: 0,
    configurationRef: secondRef, at: times.progressBy })).toThrow();
  record = transitionMachineRuntimeLifecycle(record, { type: "ready", actor: owner, expectedGeneration: 0,
    configurationRef: firstRef, at: times.progressBy });
  expect(record.configurationRef).toBe(firstRef);
});

test("lifecycle supervision is due only for non-terminal missed wakes or deadlines", () => {
  const now = "2026-12-26T02:00:00.000Z";
  expect(lifecycleNeedsSupervision({ status: "configuring", nextWakeAt: "2026-12-26T01:00:00.000Z", totalDeadline: "2026-12-26T03:00:00.000Z" }, now)).toBe(true);
  expect(lifecycleNeedsSupervision({ status: "testing", nextWakeAt: "2026-12-26T03:00:00.000Z", totalDeadline: "2026-12-26T03:00:00.000Z" }, now)).toBe(false);
  expect(lifecycleNeedsSupervision({ status: "published", nextWakeAt: "2026-12-26T00:00:00.000Z", totalDeadline: "2026-12-26T01:00:00.000Z" }, now)).toBe(false);
  expect(lifecycleNeedsSupervision({ status: "ready", nextWakeAt: "2026-12-26T03:00:00.000Z", totalDeadline: "2026-12-26T01:00:00.000Z" }, now)).toBe(true);
  expect(lifecycleNeedsSupervision({ status: "stopped", nextWakeAt: "2026-12-26T00:00:00.000Z", totalDeadline: "2026-12-26T01:00:00.000Z" }, now)).toBe(false);
});

