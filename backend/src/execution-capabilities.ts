import { FactoryError } from "./legacy/errors";

const inputKinds = new Set(["click", "doubleClick", "hover", "scroll", "drag", "type", "key", "select"]);
const actionKinds = [...inputKinds, "wait", "observe", "verify", "checkpoint"];
export const isInput = (kind: string) => inputKinds.has(kind);
function check(value: unknown): asserts value {
  if (!value) throw new FactoryError("EXECUTION_INVALID", "宿主执行能力声明无效");
}

const deferredLimits = Object.freeze({ maxDeferredSteps: 3, maxDeferredDurationMs: 2000, maxVerificationDistance: 5 });
export type ExecutionCapabilities = Readonly<{
  maxSteps: number;
  maxDurationMs: number;
  maxIssuedObservations: number;
  supportedActions: readonly string[];
  supportedEvidence: readonly string[];
  supportsAsync: boolean;
  supportsRecovery: boolean;
  maxInputSteps?: number;
  supportsActionMonitoring?: boolean;
  supportsCheckpoint?: boolean;
  deferredPolicy?: Readonly<Record<keyof typeof deferredLimits, number>>;
}>;

const evidenceKinds = ["captured_after_dispatch", "source_confirmed", "effect_observed", "business_verified"] as const;
const planLimits = Object.freeze({ maxSteps: 64, maxDurationMs: 60_000, maxIssuedObservations: 32 });

/** One immutable, bounded capability snapshot per trusted session. Never merge guest plan fields. */
export function executionCapabilities(host: Partial<ExecutionCapabilities> = {}): Required<ExecutionCapabilities> {
  check(host && typeof host === "object" && !Array.isArray(host));
  const limit = (value: number | undefined, ceiling: number, min = 0) => {
    if (value === undefined) return ceiling;
    check(Number.isSafeInteger(value) && value >= min);
    return Math.min(value, ceiling);
  };
  const flag = (value: boolean | undefined, fallback: boolean) => {
    check(value === undefined || typeof value === "boolean");
    return value ?? fallback;
  };
  const actions = host.supportedActions === undefined ? [] : host.supportedActions;
  const evidence = host.supportedEvidence === undefined ? [] : host.supportedEvidence;
  check(Array.isArray(actions) && Array.isArray(evidence));
  const supportedEvidence = Object.freeze(evidenceKinds.filter(kind => evidence.includes(kind)));
  const supportsActionMonitoring = flag(host.supportsActionMonitoring, false);
  const supportsCheckpoint = flag(host.supportsCheckpoint, false);
  const maxSteps = limit(host.maxSteps, planLimits.maxSteps);
  const maxDurationMs = limit(host.maxDurationMs, planLimits.maxDurationMs);
  const maxInputSteps = limit(host.maxInputSteps, supportsActionMonitoring ? maxSteps : Math.min(maxSteps, 1));
  const deferred = host.deferredPolicy === undefined ? deferredLimits : host.deferredPolicy;
  check(deferred && typeof deferred === "object" && !Array.isArray(deferred));
  const deferredPolicy = Object.freeze({
    maxDeferredSteps: limit(deferred.maxDeferredSteps, deferredLimits.maxDeferredSteps),
    maxDeferredDurationMs: limit(deferred.maxDeferredDurationMs, deferredLimits.maxDeferredDurationMs),
    maxVerificationDistance: limit(deferred.maxVerificationDistance, deferredLimits.maxVerificationDistance),
  });
  const supportedActions = Object.freeze(actionKinds.filter(kind =>
    maxSteps > 0 && maxDurationMs > 0 && actions.includes(kind) &&
    (kind !== "checkpoint" || supportsCheckpoint) &&
    (!isInput(kind) || (maxInputSteps > 0 && supportedEvidence.includes("captured_after_dispatch")))));
  return Object.freeze({
    maxSteps: supportedActions.length ? maxSteps : 0,
    maxDurationMs: supportedActions.length ? maxDurationMs : 0,
    maxInputSteps: supportedActions.some(isInput) ? maxInputSteps : 0,
    maxIssuedObservations: limit(host.maxIssuedObservations, planLimits.maxIssuedObservations, 1),
    supportedActions, supportedEvidence, supportsActionMonitoring, supportsCheckpoint, deferredPolicy,
    supportsAsync: flag(host.supportsAsync, false) && supportedActions.length > 0,
    supportsRecovery: flag(host.supportsRecovery, false),
  });
}
