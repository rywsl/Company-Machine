import { perceptionWallMs } from "./perception-clock";
export type PerceptionWatchState =
  | "RUNNING" | "PROGRESS" | "STALLED" | "TARGET_CLOSED" | "OBSERVATION_LOST"
  | "COMPLETION_CANDIDATE" | "VERIFIED" | "FAILED" | "TIMEOUT" | "CANCELLED";
export type PerceptionWatchRequest = Readonly<{
  timeoutMs: number;
  stallTimeoutMs?: number;
  completion?: Readonly<{ onTargetClosed?: "verify-output"; expectedArtifact?: string }>;
  notify?: readonly PerceptionWatchState[];
}>;
export type PerceptionWatchObservation = Readonly<{
  observedAt: number;
  progress?: string | number;
  targetClosed?: boolean;
  observationAvailable?: boolean;
  completed?: boolean;
  failed?: boolean;
  unexpected?: boolean;
  cancelled?: boolean;
  artifactVerified?: boolean;
  evidenceRefs?: string[];
}>;
export type PerceptionWatchSnapshot = Readonly<{
  state: PerceptionWatchState;
  startedAt: number;
  since: number;
  lastProgressAt: number;
  lastObservedAt?: number;
  lastProgress?: string | number;
  terminal: boolean;
  notify: boolean;
  reason?: string;
  evidenceRefs: string[];
}>;

const terminalStates = new Set<PerceptionWatchState>(["VERIFIED", "FAILED", "TIMEOUT", "CANCELLED"]);
const finitePositive = (n: number) => Number.isSafeInteger(n) && n > 0 && n <= 86_400_000;

/** One deterministic step for long-running watches. A closed target is only a completion candidate until verified. */
export function samplePerceptionWatch(
  previous: PerceptionWatchSnapshot | undefined,
  observation: PerceptionWatchObservation,
  request: PerceptionWatchRequest,
): PerceptionWatchSnapshot {
  if (!finitePositive(request.timeoutMs) || request.stallTimeoutMs !== undefined && !finitePositive(request.stallTimeoutMs)) throw new Error("PERCEPTION_WATCH_INVALID");
  if (!Number.isSafeInteger(observation.observedAt) || observation.observedAt < 0) throw new Error("PERCEPTION_WATCH_INVALID");
  const now = observation.observedAt;
  const state = previous ?? { state: "RUNNING" as const, startedAt: now, since: now, lastProgressAt: now, terminal: false, notify: false, evidenceRefs: [] as string[] };
  if (state.terminal) return state;
  if (now < (previous?.lastObservedAt ?? state.startedAt) ||
      typeof observation.progress === "number" && !Number.isFinite(observation.progress) ||
      typeof observation.progress === "string" && observation.progress.length > 512) {
    throw new Error("PERCEPTION_WATCH_INVALID");
  }
  // A snapshot is a bounded readout. Durable critical receipts live in the
  // event journal, independently of routine progress samples.
  const refs = observation.evidenceRefs ?? [];
  if (refs.length > 64 || refs.some(ref => typeof ref !== "string" || !ref || ref.length > 512))
    throw new Error("PERCEPTION_WATCH_INVALID");
  let next: PerceptionWatchState = "RUNNING";
  let reason: string | undefined;
  let lastProgressAt = state.lastProgressAt;
  let lastProgress = state.lastProgress;
  if (observation.cancelled) { next = "CANCELLED"; reason = "task_or_authority_cancelled"; }
  else if (now - state.startedAt >= request.timeoutMs) { next = "TIMEOUT"; reason = "watch_timeout"; }
  else if (observation.observationAvailable === false) { next = "OBSERVATION_LOST"; reason = "reliable_observation_unavailable"; }
  else if (observation.failed) { next = "FAILED"; reason = "failure_observed"; }
  else if (observation.unexpected) { next = "FAILED"; reason = "unexpected_state_observed"; }
  else if (observation.completed && observation.artifactVerified) { next = "VERIFIED"; reason = "completion_and_artifact_verified"; }
  else if (observation.completed || (observation.targetClosed && request.completion?.onTargetClosed === "verify-output")) {
    next = "COMPLETION_CANDIDATE"; reason = "completion_requires_output_verification";
  }
  else if (observation.targetClosed) { next = "TARGET_CLOSED"; reason = "closed_without_confirmation"; }
  else if (observation.progress !== undefined && !Object.is(observation.progress, state.lastProgress)) {
    next = "PROGRESS"; lastProgressAt = now; lastProgress = observation.progress;
  } else if (request.stallTimeoutMs !== undefined && now - lastProgressAt >= request.stallTimeoutMs) {
    next = "STALLED"; reason = "progress_stalled_requires_diagnosis";
  }
  const terminal = terminalStates.has(next);
  const requested = request.notify?.includes(next) ?? false;
  return {
    state: next,
    startedAt: state.startedAt,
    since: next === state.state ? state.since : now,
    lastProgressAt,
    lastObservedAt: now,
    ...(lastProgress !== undefined ? { lastProgress } : {}),
    terminal,
    notify: requested,
    ...(reason ? { reason } : {}),
    evidenceRefs: [...new Set([...refs, ...state.evidenceRefs])].slice(0, 64),
  };
}

export function cancelPerceptionWatch(previous: PerceptionWatchSnapshot, now = perceptionWallMs()): PerceptionWatchSnapshot {
  if (previous.terminal) return previous;
  return { ...previous, state: "CANCELLED", since: now, terminal: true, notify: true, reason: "task_or_authority_cancelled" };
}
