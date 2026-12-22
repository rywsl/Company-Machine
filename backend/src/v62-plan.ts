import { randomUuid } from "./legacy/foundation";
import type { BoundExecutionExperience } from "./execution-experience";

export type V62Condition = Readonly<{
  kind:
    | "object_exists" | "object_visible" | "object_unique" | "object_enabled" | "object_unoccluded"
    | "business_receipt_verified" | "state_equals";
  target: string;
  value?: boolean;
}>;
export type V62DecisionBasis = Readonly<{
  decisionId: string;
  taskRevision: number;
  authorityEpoch: number;
  surfaceGeneration: string;
  topologyRevision: number;
  objectDependencies: readonly Readonly<{ objectId: string; objectRevision: number }>[];
  regionDependencies: readonly Readonly<{ regionId: string; regionRevision: number }>[];
  eventCursor: number;
  createdAt: number;
}>;
export type V62ExecutionScope = Readonly<{
  scopeId: string;
  agentId: string;
  taskId: string;
  surfaceId: string;
  leaseId: string;
}>;
export type V62ActionStep = Readonly<{
  actionId: string;
  kind: "click" | "doubleClick" | "hover" | "observe" | "verify";
  target?: string;
  risk: "low" | "high";
  verify: Readonly<{
    mode: "effect" | "checkpoint";
    conditions: readonly V62Condition[];
  }>;
  preconditions?: readonly V62Condition[];
}>;
export type V62ExecutionPlan = Readonly<{
  planId: string;
  basis: V62DecisionBasis;
  scope: V62ExecutionScope;
  preconditions: readonly V62Condition[];
  steps: readonly V62ActionStep[];
  invalidationConditions: readonly V62Condition[];
  deadlineMs: number;
  maxSteps: number;
  deferredPolicy: Readonly<{
    maxDeferredSteps: 0;
    maxDeferredDurationMs: 0;
    maxVerificationDistance: 0;
  }>;
  onUnexpected: "return-to-agent";
}>;
export type V62PlanBinding = Readonly<{ scope: V62ExecutionScope; basis: V62DecisionBasis; deadlineMs?: number }>;
export type V62ExperiencePlanSuggestion = Readonly<{
  canAct: false;
  experienceId: string;
  version: number;
  plan: V62ExecutionPlan;
}>;

const idPattern = /^[A-Za-z0-9_][A-Za-z0-9_.:@-]{0,255}$/;
function check(value: unknown): asserts value {
  if (!value) throw new TypeError("Invalid V6.2 experience plan binding");
}
function identifier(value: unknown): value is string {
  return typeof value === "string" && idPattern.test(value) && !["constructor", "prototype", "__proto__"].includes(value);
}
function validateBinding(binding: V62PlanBinding) {
  const { scope, basis } = binding;
  check(scope && [scope.scopeId, scope.agentId, scope.taskId, scope.surfaceId, scope.leaseId].every(identifier));
  check(basis && identifier(basis.decisionId) && identifier(basis.surfaceGeneration));
  check([basis.taskRevision, basis.authorityEpoch, basis.topologyRevision, basis.eventCursor].every(Number.isSafeInteger));
  check(typeof basis.createdAt === "number" && Number.isFinite(basis.createdAt) && basis.createdAt >= 0);
  check(Array.isArray(basis.objectDependencies) && Array.isArray(basis.regionDependencies));
  check(binding.deadlineMs === undefined || (Number.isSafeInteger(binding.deadlineMs) && binding.deadlineMs > 0 && binding.deadlineMs <= 60_000));
}

/**
 * Convert an independently verified experience into an advisory V6.2 plan.
 * This is a deliberately narrow subset of MCU's closed plan grammar. It does
 * not contain authority and cannot dispatch. DesktopExecution still sends the
 * plan through ExecutionAuthority, whose live approval and dependency checks
 * run again at dispatch.
 */
export function suggestV62ExperiencePlan(
  experience: BoundExecutionExperience,
  binding: V62PlanBinding,
): V62ExperiencePlanSuggestion | undefined {
  try {
    validateBinding(binding);
    if (experience.canAct !== false || !identifier(experience.experienceId) || !Number.isSafeInteger(experience.version) || experience.version < 1)
      return;
    const { steps, expectedEffects, preconditions, failureConditions } = experience.plan;
    // Only registered state IDs can be translated to executable conditions.
    // Unknown states will stop execution during the next independent read.
    const states = (ids: readonly string[]): V62Condition[] => {
      check(Array.isArray(ids) && ids.length <= 64 && ids.every(identifier));
      return ids.map(target => ({ kind: "state_equals", target, value: true }));
    };
    if (!Array.isArray(steps) || !steps.length || steps.length > 64 || !Array.isArray(expectedEffects) || !expectedEffects.length || expectedEffects.length > 64)
      return;
    const allowed = new Set(["click", "doubleClick", "hover", "observe", "verify"]);
    const dependencyIds = new Set(binding.basis.objectDependencies.map((item) => item.objectId));
    const reboundTargets = steps.map((step) => step.target);
    if (reboundTargets.some((target) => !identifier(target) || !dependencyIds.has(target))) return;
    if (expectedEffects.some((effect) => !identifier(effect))) return;
    if (steps.some((step) => !allowed.has(step.action))) return;

    // A new recommendation must not collide with an earlier afterAction receipt.
    const invocation = randomUuid();
    const finalIndex = steps.length - 1;
    const actions: V62ActionStep[] = steps.map((step, index) => {
      const target = step.target;
      const final = index === finalIndex;
      const kind = step.action as V62ActionStep["kind"];
      const receiptConditions: V62Condition[] = expectedEffects.map((effect) => ({ kind: "business_receipt_verified", target: effect }));
      const liveTarget: V62Condition = { kind: "object_visible", target };
      const targetPreconditions: V62Condition[] = [
        { kind: "object_exists", target },
        { kind: "object_unique", target },
        { kind: "object_visible", target },
      ];
      const common = {
        actionId: `experience_${invocation}_${index + 1}`,
        kind,
        risk: final ? "high" as const : "low" as const,
        verify: Object.freeze({ mode: final ? "checkpoint" as const : "effect" as const, conditions: final ? receiptConditions : [liveTarget] }),
        preconditions: Object.freeze(targetPreconditions),
      };
      return Object.freeze(["click", "doubleClick", "hover"].includes(kind)
        ? { ...common, target }
        : common);
    });
    const plan: V62ExecutionPlan = Object.freeze({
      planId: `experience_${invocation}`,
      basis: structuredClone(binding.basis),
      scope: structuredClone(binding.scope),
      preconditions: Object.freeze(states(preconditions)),
      steps: Object.freeze(actions),
      invalidationConditions: Object.freeze(states(failureConditions)),
      deadlineMs: binding.deadlineMs ?? 30_000,
      maxSteps: actions.length,
      deferredPolicy: Object.freeze({ maxDeferredSteps: 0, maxDeferredDurationMs: 0, maxVerificationDistance: 0 }),
      onUnexpected: "return-to-agent",
    });
    return Object.freeze({ canAct: false, experienceId: experience.experienceId, version: experience.version, plan });
  } catch {
    return undefined;
  }
}
