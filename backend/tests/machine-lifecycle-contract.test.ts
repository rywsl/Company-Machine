import { expect, test } from "bun:test";
import {
  configurationTaskRef,
  createConfigurationTask,
  lifecycleReadyForProduction,
  transitionConfigurationTask,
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

