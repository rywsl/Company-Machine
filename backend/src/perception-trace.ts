import { isDeepStrictEqual } from "node:util";
import type { HarnessCostReceipt } from "./harness";
import { FactoryError } from "./legacy/errors";

export type TraceStage = "T0" | "T1" | "T2" | "T3" | "T4" | "T5" | "T6" | "T7" | "T8";
export type TracePoint = Readonly<{ atMs: number; clockDomain: string }>;
export type TraceIds = Readonly<{ requestId?: string; toolCallId?: string; actionId?: string }>;
export type PerceptionUsage = Readonly<{
  requestId: string;
  provider: string;
  model: string;
  modelVersion?: string;
  decisionCount?: number;
  inputTokens?: number;
  cacheHitTokens?: number;
  cacheMissTokens?: number;
  outputTokens?: number;
  visualTokens?: number;
  cancelled?: boolean;
  discarded?: boolean;
  actualCost?: number;
  estimatedCost?: number;
  currency?: string;
}>;
type Times = Partial<Record<TraceStage, TracePoint | null>>;
type Span = { ids: TraceIds; times: Times };
type ToolSpan = Span & { acceptedAt?: TracePoint | null; outcome?: string | null };

function check(value: unknown): asserts value {
  if (!value) throw new FactoryError("PERCEPTION_TRACE_INVALID", "感知计时或费用记录不合法");
}
function named(value: unknown) {
  return typeof value === "string" && value.trim() !== "" && value.length <= 512;
}

function between(from?: TracePoint | null, to?: TracePoint | null) {
  if (!from || !to || from.clockDomain !== to.clockDomain || from.atMs > to.atMs) return null;
  return to.atMs - from.atMs;
}
function sum(values: (number | undefined | null)[]) {
  let result = 0;
  for (const value of values) {
    if (value == null) return null;
    result += value;
  }
  return result;
}
function rate(numerator: number | null, denominator: number | null) {
  return numerator != null && denominator ? numerator / denominator : null;
}
function boundary(values: (number | null)[], select: (a: number, b: number) => number) {
  let value: number | null = null;
  for (const n of values) {
    if (n === null) return null;
    value = value === null ? n : select(value, n);
  }
  return value;
}

/** One recorder per task. Clock domains identify clock instances, not merely units. */
export class PerceptionTrace {
  private task: Times = {};
  private requests = new Map<string, Span>();
  private tools = new Map<string, ToolSpan>();
  private actions = new Map<string, Span>();
  private receipts = new Map<string, PerceptionUsage | null>();
  private sessions = new Map<string, HarnessCostReceipt | null>();
  private cancelled = new Set<string>();
  private discarded = new Set<string>();
  private correlations = new Map<string, string | null>();
  private conflicts = 0;
  private rejectedSamples = 0;

  constructor(readonly taskId: string, readonly startup: "cold" | "warm" | "unknown" = "warm") {
    check(named(taskId) && (startup === "cold" || startup === "warm" || startup === "unknown"));
  }

  /** Malformed host telemetry must not change a dispatch or its receipt. */
  sample(record: () => void) {
    try { record(); }
    catch (error) {
      if (!(error instanceof FactoryError) || error.code !== "PERCEPTION_TRACE_INVALID") throw error;
      this.rejectedSamples++;
    }
  }

  // The provider may send a final receipt after cancellation. A discarded
  // decision still incurred usage. Neither event overwrites billing evidence.
  cancel(requestId: string) {
    check(named(requestId));
    this.span(this.requests, requestId, { requestId });
    this.cancelled.add(requestId);
  }
  cancelPending() {
    for (const [id, { times }] of this.requests) {
      if (times.T1 && times.T2 === undefined && !this.receipts.has(id) && !this.discarded.has(id)) this.cancel(id);
    }
  }
  discard(requestId: string) {
    check(named(requestId));
    this.span(this.requests, requestId, { requestId });
    this.discarded.add(requestId);
  }
  correlate(requestId: string, toolCallId: string) {
    check(named(requestId) && named(toolCallId));
    const old = this.correlations.get(toolCallId);
    if (old === undefined) this.correlations.set(toolCallId, requestId);
    else if (old !== null && old !== requestId) {
      this.correlations.set(toolCallId, null);
      this.conflicts++;
    }
  }

  /** CLI session totals can cover many model requests, including requests
   * already billed individually. Keep the two accounting scopes separate. */
  sessionCost(receipt: HarnessCostReceipt) {
    const { source, sessionId, amountMicrousd } = receipt;
    check(source === "claude-cli-result" && named(sessionId) && Number.isSafeInteger(amountMicrousd) && amountMicrousd >= 0);
    const old = this.sessions.get(sessionId);
    if (old === undefined) this.sessions.set(sessionId, { source, sessionId, amountMicrousd });
    else if (old !== null && old.amountMicrousd !== amountMicrousd) {
      this.conflicts++;
      this.sessions.set(sessionId, null);
    }
  }

  private span(map: Map<string, Span>, key: string, ids: TraceIds) {
    let span = map.get(key);
    if (!span) {
      span = { ids, times: {} };
      map.set(key, span);
    }
    return span.times;
  }

  /** An asynchronous acknowledgement is not an execution receipt. A short
   * background job may have settled before its acknowledgement is observed. */
  accepted(toolCallId: string, point: TracePoint) {
    const tool = this.tools.get(toolCallId);
    check(tool && named(point.clockDomain) && Number.isFinite(point.atMs) && point.atMs >= 0);
    if (tool.acceptedAt === undefined) tool.acceptedAt = { atMs: point.atMs, clockDomain: point.clockDomain };
    else if (tool.acceptedAt && !isDeepStrictEqual(tool.acceptedAt, point)) {
      tool.acceptedAt = null;
      this.conflicts++;
    }
  }

  settled(toolCallId: string, point: TracePoint, status: string) {
    check(named(status));
    this.mark("T7", point, { toolCallId });
    const tool = this.tools.get(toolCallId)!;
    if (tool.outcome === undefined) tool.outcome = status;
    else if (tool.outcome !== null && tool.outcome !== status) {
      tool.outcome = null;
      this.conflicts++;
    }
  }

  mark(stage: TraceStage, point: TracePoint, { requestId, toolCallId, actionId }: TraceIds = {}) {
    check(/^T[0-8]$/.test(stage) && named(point.clockDomain) && Number.isFinite(point.atMs) && point.atMs >= 0);
    check([requestId, toolCallId, actionId].every((id) => id === undefined || named(id)));
    let times: Times;
    if (stage === "T0" || stage === "T8") {
      check(!requestId && !toolCallId && !actionId);
      times = this.task;
    } else if (stage === "T1" || stage === "T2") {
      check(requestId && !toolCallId && !actionId);
      times = this.span(this.requests, requestId, { requestId });
    } else {
      check(toolCallId && (actionId || stage === "T3" || stage === "T7"));
      if (requestId) this.correlate(requestId, toolCallId);
      times = this.span(this.tools, toolCallId, { toolCallId });
      if (actionId) {
        times = this.span(this.actions, JSON.stringify([toolCallId, actionId]), { toolCallId, actionId });
      }
    }
    const old = times[stage];
    if (old === undefined) times[stage] = { atMs: point.atMs, clockDomain: point.clockDomain };
    else if (old && (old.atMs !== point.atMs || old.clockDomain !== point.clockDomain)) {
      // Never let a contradictory duplicate silently move an observed boundary.
      times[stage] = null;
      this.conflicts++;
    }
  }

  /** One final receipt per request. Retries use their own request ID. */
  usage(receipt: PerceptionUsage) {
    const { requestId, provider, model, currency, modelVersion } = receipt;
    check(named(requestId) && named(provider) && named(model) && (modelVersion === undefined || named(modelVersion)));
    check(currency === undefined || /^[A-Z]{3}$/.test(currency));
    for (const n of [receipt.inputTokens, receipt.cacheHitTokens, receipt.cacheMissTokens,
      receipt.outputTokens, receipt.visualTokens, receipt.decisionCount]) {
      check(n === undefined || (Number.isSafeInteger(n) && n >= 0));
    }
    for (const cost of [receipt.actualCost, receipt.estimatedCost]) {
      check(cost === undefined || (Number.isFinite(cost) && cost >= 0));
    }
    if (receipt.inputTokens !== undefined) {
      check((receipt.cacheHitTokens ?? 0) + (receipt.cacheMissTokens ?? 0) <= receipt.inputTokens);
    }
    check([receipt.cancelled, receipt.discarded].every((flag) => flag === undefined || typeof flag === "boolean"));
    this.span(this.requests, requestId, { requestId });
    const old = this.receipts.get(requestId);
    if (old === undefined) this.receipts.set(requestId, { ...receipt });
    else if (old && !isDeepStrictEqual(old, receipt)) {
      this.conflicts++;
      this.receipts.set(requestId, null);
    }
  }

  report() {
    const { T0, T8 } = this.task;
    const requests = Array.from(this.requests, ([requestId, { times }]) => {
      const usage = this.receipts.get(requestId) ?? null;
      const cancelled = this.cancelled.has(requestId) || usage?.cancelled === true;
      const discarded = this.discarded.has(requestId) || usage?.discarded === true;
      return {
        requestId, times, usage, cancelled, discarded,
        decisionMs: between(times.T1, times.T2),
        decisionCount: usage?.decisionCount ?? (times.T2 || discarded ? 1 : cancelled ? 0 : null),
      };
    });
    const toolMetrics = ({ ids, times }: Span) => {
      const requestId = this.correlations.get(ids.toolCallId!) ?? undefined;
      const decision = requestId ? this.requests.get(requestId)?.times.T2 : undefined;
      return { ...ids, requestId, times, transportMs: between(decision, times.T3), roundTripMs: between(times.T3, times.T7) };
    };
    const tools = Array.from(this.tools.values(), (span) => {
      const { acceptedAt, outcome, times } = span;
      return {
        ...toolMetrics(span), acceptedAt, outcome, acceptanceMs: between(times.T3, acceptedAt),
        pending: acceptedAt !== undefined && times.T7 === undefined,
        cancelled: outcome === "cancelled" || outcome === "interrupted",
        invalidated: ["decision_invalid", "stale", "revoked", "expired", "PERCEPTION_REVOKED",
          "EXECUTION_AUTHORITY_DENIED", "authority_or_evidence_lost"].includes(outcome ?? ""),
      };
    });
    const actions = Array.from(this.actions.values(), (span) => {
      const { T3, T4, T5, T6 } = span.times;
      return {
        ...toolMetrics(span), dispatchMs: between(T3, T4), feedbackMs: between(T4, T5),
        confirmationMs: between(T4, T6), userToVisibleMs: between(T0, T5),
      };
    });
    const receipts = requests.map((r) => r.usage);
    const sessionReceipts = Array.from(this.sessions.values());
    const count = (field: "inputTokens" | "outputTokens" | "visualTokens" | "cacheHitTokens" | "cacheMissTokens") =>
      receipts.length ? sum(receipts.map((r) => r?.[field])) : null;
    const cacheHitTokens = count("cacheHitTokens");
    const cacheMissTokens = count("cacheMissTokens");
    const currencies = new Set(receipts.map((r) => r?.currency));
    const currency = currencies.size === 1 ? receipts[0]?.currency ?? null : null;
    const actualCost = currency ? sum(receipts.map((r) => r?.actualCost)) : null;
    const estimatedCost = currency ? sum(receipts.map((r) => r?.estimatedCost)) : null;
    const combinedCost = currency ? sum(receipts.map((r) => r?.actualCost ?? r?.estimatedCost)) : null;
    const decisionCount = sum(requests.map((r) => r.decisionCount));
    const discardedDecisions = sum(requests.map((r) => r.discarded ? r.decisionCount : 0));
    // Overlapping calls share a wall clock. A partial or foreign-domain branch
    // cannot identify the last receipt on the critical path.
    const ends = tools.map((tool) => between(T0, tool.times.T7));
    const criticalPathMs = boundary(ends, Math.max);
    return structuredClone({
      taskId: this.taskId, startup: this.startup, times: this.task, conflicts: this.conflicts,
      rejectedSamples: this.rejectedSamples, requests, tools, actions,
      toolOutcomes: {
        pending: tools.filter((t) => t.pending).length,
        cancelled: tools.filter((t) => t.cancelled).length,
        invalidated: tools.filter((t) => t.invalidated).length,
      },
      sessionReceipts,
      reportedSessionMicrousd: sessionReceipts.length ? sum(sessionReceipts.map((r) => r?.amountMicrousd)) : null,
      harnessMs: boundary(requests.map((r) => between(T0, r.times.T1)), Math.min),
      userToVisibleMs: boundary(actions.filter((a) => a.times.T5 !== undefined).map((a) => a.userToVisibleMs), Math.min),
      completionMs: between(T0, T8), criticalPathMs,
      criticalToolCallIds: tools.filter((_, i) => criticalPathMs !== null && ends[i] === criticalPathMs).map((t) => t.toolCallId!),
      totals: {
        requestCount: requests.length, toolCallCount: tools.length, decisionCount, discardedDecisions,
        effectiveDecisionCount: decisionCount === null || discardedDecisions === null ? null : decisionCount - discardedDecisions,
        cancelledRequests: requests.filter((r) => r.cancelled).length,
        inputTokens: count("inputTokens"), outputTokens: count("outputTokens"), visualTokens: count("visualTokens"),
        cacheHitTokens, cacheMissTokens, cacheHitRate: rate(cacheHitTokens, sum([cacheHitTokens, cacheMissTokens])),
        currency, actualCost, estimatedCost, combinedCost,
        costSource: combinedCost === null ? "unknown" : actualCost !== null ? "actual"
          : receipts.some((r) => r?.actualCost !== undefined) ? "mixed" : "estimated",
      },
    });
  }
}

export const perceptionGroups = {
  A: "step-screenshots", B: "v61-continuous", C: "v62-context-budget",
  D: "v62-conditional", E: "v62-verified-experience",
} as const;
export type PerceptionExperiment = {
  group: keyof typeof perceptionGroups;
  // One paired trial per group in the same application and starting state.
  fixed: { application: string; version: string; initialState: string; task: string; permissions: string;
    modelVersion: string; verification: string };
  trace: ReturnType<PerceptionTrace["report"]>;
  success: boolean;
  safetyViolations: number;
  wrongActions: number;
  interventions: number;
  corrections: number;
  plans: number;
  invalidatedPlans: number;
  reuseAttempts: number;
  reuseHits: number;
  resources?: { cpuMs?: number; gpuMs?: number; peakMemoryBytes?: number; peakVramBytes?: number };
};

/** Compare one matched A–E trial. Never silently drop a failed or incomplete run. */
export function comparePerceptionExperiments(trials: readonly PerceptionExperiment[]) {
  const groups = Object.keys(perceptionGroups) as (keyof typeof perceptionGroups)[];
  check(trials.length === groups.length && new Set(trials.map((r) => r.group)).size === groups.length);
  const { fixed, trace: { startup } } = trials[0];
  check([fixed.application, fixed.version, fixed.initialState, fixed.task, fixed.permissions,
    fixed.modelVersion, fixed.verification].every(named));
  const models = new Set<string>();
  const rows = groups.map((group) => {
    const row = trials.find((r) => r.group === group);
    check(row && isDeepStrictEqual(row.fixed, fixed) && row.trace.startup === startup && typeof row.success === "boolean");
    for (const { usage } of row.trace.requests) {
      if (usage) models.add(JSON.stringify([usage.provider, usage.model]));
      check(!usage?.modelVersion || usage.modelVersion === fixed.modelVersion);
    }
    check([row.safetyViolations, row.wrongActions, row.interventions, row.corrections, row.plans,
      row.invalidatedPlans, row.reuseAttempts, row.reuseHits].every((n) => Number.isSafeInteger(n) && n >= 0));
    check(row.invalidatedPlans <= row.plans && row.reuseHits <= row.reuseAttempts);
    check(Object.values(row.resources ?? {}).every((n) => Number.isFinite(n) && n >= 0));
    return {
      ...row, configuration: perceptionGroups[group], invalidationRate: rate(row.invalidatedPlans, row.plans),
      reuseHitRate: rate(row.reuseHits, row.reuseAttempts),
    };
  });
  check(models.size <= 1);
  return {
    rows, successRate: rows.filter((r) => r.success).length / rows.length,
    comparable: startup !== "unknown" && rows.every((r) => r.success && r.safetyViolations === 0 &&
      r.trace.conflicts === 0 && r.trace.rejectedSamples === 0 && r.trace.toolOutcomes.pending === 0 &&
      r.trace.completionMs !== null && r.trace.requests.every(({ usage }) => usage?.modelVersion === fixed.modelVersion)),
  };
}
