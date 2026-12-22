/**
 * MAO's boundary between perception evidence and official Harness sessions.
 * This module intentionally schedules host work only. It never calls a model
 * endpoint or turns perception events into tool/input authorization.
 */
import type { PerceptionEvent, PerceptionEventService } from "./perception-events";
import type { HarnessEvent } from "./harness";
export type { PerceptionEvent } from "./perception-events";

export type PerceptionHarnessTransport = "official-cli" | "acp";
export type PerceptionHarnessCapabilities = Readonly<{
  transport: PerceptionHarnessTransport;
  eventWakeup: "between-turns";
  midTurnMessageInjection: false;
  inFlightCancel: "close-session";
  resume: boolean;
  imageDelivery: "host-authorized-only";
  controlPlaneLlmCalls: false;
  supportsOfflineUsageReplay: boolean;
}>;

/** Returns MAO's declared transport boundary for a real Harness. */
export function perceptionHarnessCapabilities(input: {
  transport: PerceptionHarnessTransport;
  supportsResume: boolean;
  id?: string;
}): PerceptionHarnessCapabilities {
  return Object.freeze({
    transport: input.transport,
    eventWakeup: "between-turns",
    midTurnMessageInjection: false,
    inFlightCancel: "close-session",
    resume: input.supportsResume,
    imageDelivery: "host-authorized-only",
    controlPlaneLlmCalls: false,
    supportsOfflineUsageReplay: input.id === "deepseek-harness",
  });
}

export type ObjectDecisionDependency = Readonly<{ objectId: string; objectRevision: number }>;
export type RegionDecisionDependency = Readonly<{ regionId: string; regionRevision: number }>;
export type PerceptionDecisionBasis = Readonly<{
  decisionId: string;
  taskRevision: number;
  authorityEpoch: number;
  surfaceGeneration: string;
  topologyRevision: number;
  objectDependencies: readonly ObjectDecisionDependency[];
  regionDependencies: readonly RegionDecisionDependency[];
  eventCursor: number;
  createdAt: number;
}>;
export type PerceptionDecisionCurrent = Readonly<{
  taskRevision: number;
  authorityEpoch: number;
  surfaceGeneration: string;
  topologyRevision: number;
  eventCursor: number;
  now: number;
  maxAgeMs: number;
}>;
export type DecisionDependencyCheck = Readonly<{
  objectRevision: (objectId: string) => number | undefined;
  regionRevision: (regionId: string) => number | undefined;
  /** A newer event cursor expires only decisions marked by this check as relevant. */
  relevantEventAfter: (cursor: number) => boolean;
  /** Whole-topology consumers can opt in. Local object/region decisions remain valid. */
  dependsOnWholeTopology?: boolean;
}>;
export type PerceptionDecisionValidation = Readonly<{
  valid: boolean;
  expired: boolean;
  reasons: readonly string[];
  invalidObjects: readonly string[];
  invalidRegions: readonly string[];
}>;

/**
 * Reject stale task, authority, source, expiry, or explicitly declared local
 * dependencies. Unrelated topology revisions do not expire local decisions.
 */
export function validatePerceptionDecision(
  basis: PerceptionDecisionBasis,
  current: PerceptionDecisionCurrent,
  dependencies: DecisionDependencyCheck,
): PerceptionDecisionValidation {
  const reasons: string[] = [];
  const invalidObjects: string[] = [];
  const invalidRegions: string[] = [];
  if (basis.taskRevision !== current.taskRevision) reasons.push("task-revision-changed");
  if (basis.authorityEpoch !== current.authorityEpoch) reasons.push("authority-epoch-changed");
  if (basis.surfaceGeneration !== current.surfaceGeneration) reasons.push("surface-generation-changed");
  if (dependencies.dependsOnWholeTopology && basis.topologyRevision !== current.topologyRevision) reasons.push("topology-revision-changed");
  if (current.now < basis.createdAt || current.now - basis.createdAt > current.maxAgeMs) reasons.push("decision-expired");
  if (current.eventCursor > basis.eventCursor && dependencies.relevantEventAfter(basis.eventCursor)) reasons.push("relevant-event-arrived");
  for (const item of basis.objectDependencies) {
    if (dependencies.objectRevision(item.objectId) !== item.objectRevision) invalidObjects.push(item.objectId);
  }
  for (const item of basis.regionDependencies) {
    if (dependencies.regionRevision(item.regionId) !== item.regionRevision) invalidRegions.push(item.regionId);
  }
  if (invalidObjects.length) reasons.push("object-dependency-changed");
  if (invalidRegions.length) reasons.push("region-dependency-changed");
  return Object.freeze({ valid: reasons.length === 0, expired: reasons.includes("decision-expired"), reasons, invalidObjects, invalidRegions });
}

export type PerceptionEventRead = Awaited<ReturnType<PerceptionEventService["read"]>>;
export type PerceptionEventStore = Pick<PerceptionEventService, "read" | "ack" | "hasBlockingEvents">;
export type PerceptionWakeBoundary = Readonly<{
  events: readonly PerceptionEvent[];
  nextTurnWake: boolean;
  inputBlocked: boolean;
  eventGap?: PerceptionEventRead["gap"];
  readThrough?: number;
  acknowledgedThrough?: number;
}>;

/**
 * Drain only at a real Harness turn boundary. Callback failure leaves the
 * cursor unacknowledged, preserving at-least-once delivery.
 */
export async function deliverPerceptionWakeBoundary(input: {
  store: PerceptionEventStore;
  subscriptionId: string;
  afterSequence: number;
  sourceGeneration: string;
  onEvent?: (event: PerceptionEvent) => void | Promise<void>;
  limit?: number;
}): Promise<PerceptionWakeBoundary> {
  const page = await input.store.read(input.subscriptionId, input.afterSequence, input.limit ?? 128);
  // A persisted acknowledgement is the only safe initial cursor. The store
  // has already removed acknowledged rows, so replaying from zero would look
  // like a sequence gap even though no pending event was lost.
  const afterSequence = Math.max(input.afterSequence, page.acknowledgedThrough);
  const events = [...page.events].sort((left, right) => left.sequence - right.sequence);
  if (page.gap) {
    return Object.freeze({ events, nextTurnWake: true, inputBlocked: true, ...(page.gap ? { eventGap: page.gap } : {}) });
  }
  let expected = afterSequence + 1;
  for (const event of events) {
    if (event.sequence !== expected || event.sourceGeneration !== input.sourceGeneration) {
      return Object.freeze({ events, nextTurnWake: true, inputBlocked: true });
    }
    expected += 1;
  }
  if (page.highWatermark > afterSequence && !events.length) {
    return Object.freeze({ events, nextTurnWake: true, inputBlocked: true });
  }
  const decisionEvents = events.filter((event) => event.priority !== "P4" || event.requiresAck);
  if (decisionEvents.length && !input.onEvent) return Object.freeze({ events, nextTurnWake: true, inputBlocked: true });
  for (const event of decisionEvents) await input.onEvent!(event);
  const acknowledgedThrough = events.length ? events.at(-1)!.sequence : undefined;
  if (acknowledgedThrough !== undefined) await input.store.ack(input.subscriptionId, acknowledgedThrough);
  const storeBlocked = await input.store.hasBlockingEvents(input.subscriptionId);
  return Object.freeze({
    events,
    nextTurnWake: page.highWatermark > (acknowledgedThrough ?? afterSequence)
      || events.some((event) => event.priority === "P1" || event.priority === "P2" || event.priority === "P3"),
    inputBlocked: storeBlocked || events.some((event) => event.priority === "P0" || event.priority === "P1"),
    ...(events.length ? { readThrough: events.at(-1)!.sequence } : {}),
    acknowledgedThrough: acknowledgedThrough ?? page.acknowledgedThrough,
  });
}

export type HarnessUsageRecorder = {
  usage: (usage: {
    requestId: string;
    provider: string;
    model: string;
    modelVersion?: string;
    inputTokens?: number;
    outputTokens?: number;
    cacheHitTokens?: number;
    cacheMissTokens?: number;
    visualTokens?: number;
    cancelled?: boolean;
    discarded?: boolean;
    decisionCount?: number;
    estimatedCost?: number;
    currency?: string;
  }) => void;
};
export type PerceptionHarnessTrace = HarnessUsageRecorder & {
  mark: (stage: "T1" | "T2", point: { atMs: number; clockDomain: string }, ids: { requestId: string }) => void;
  cancel: (requestId: string) => void;
  discard: (requestId: string) => void;
  correlate: (requestId: string, toolCallId: string) => void;
};

type HarnessTraceMetadata = Readonly<{
  requestId?: unknown;
  stage?: unknown;
  atMs?: unknown;
  clockDomain?: unknown;
  toolCallId?: unknown;
  cancelled?: unknown;
  discarded?: unknown;
  final?: unknown;
  usage?: unknown;
}>;

/** Consume only explicit, namespaced Harness trace metadata. Text and session
 * events never imply a model request, usage value, cancellation, or discard. */
export function recordPerceptionHarnessEvent(trace: PerceptionHarnessTrace, event: HarnessEvent): void {
  const metadata = event.metadata?.perceptionTrace;
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return;
  const value = metadata as HarnessTraceMetadata;
  if (typeof value.requestId !== "string" || !value.requestId.trim()) return;
  const requestId = value.requestId;
  if ((value.stage === "T1" || value.stage === "T2") && Number.isFinite(value.atMs)
      && typeof value.clockDomain === "string" && value.clockDomain.trim()) {
    trace.mark(value.stage, { atMs: value.atMs as number, clockDomain: value.clockDomain }, { requestId });
  }
  if (typeof value.toolCallId === "string" && value.toolCallId.trim()) trace.correlate(requestId, value.toolCallId);
  if (value.cancelled === true) trace.cancel(requestId);
  if (value.discarded === true) trace.discard(requestId);
  if (value.final !== true || !value.usage || typeof value.usage !== "object" || Array.isArray(value.usage)) return;
  const usage = value.usage as Record<string, unknown>;
  if (typeof usage.provider !== "string" || typeof usage.model !== "string") return;
  const optionalNumber = (field: string) => typeof usage[field] === "number" && Number.isFinite(usage[field]) ? usage[field] as number : undefined;
  const optionalFlag = (field: string) => typeof usage[field] === "boolean" ? usage[field] as boolean : undefined;
  const currency = typeof usage.currency === "string" && /^[A-Z]{3}$/.test(usage.currency) ? usage.currency : undefined;
  trace.usage({
    requestId, provider: usage.provider, model: usage.model,
    ...(typeof usage.modelVersion === "string" && { modelVersion: usage.modelVersion }),
    ...(optionalNumber("decisionCount") !== undefined && { decisionCount: optionalNumber("decisionCount") }),
    ...(optionalNumber("inputTokens") !== undefined && { inputTokens: optionalNumber("inputTokens") }),
    ...(optionalNumber("cacheHitTokens") !== undefined && { cacheHitTokens: optionalNumber("cacheHitTokens") }),
    ...(optionalNumber("cacheMissTokens") !== undefined && { cacheMissTokens: optionalNumber("cacheMissTokens") }),
    ...(optionalNumber("outputTokens") !== undefined && { outputTokens: optionalNumber("outputTokens") }),
    ...(optionalNumber("visualTokens") !== undefined && { visualTokens: optionalNumber("visualTokens") }),
    ...(optionalNumber("actualCost") !== undefined && { actualCost: optionalNumber("actualCost") }),
    ...(optionalNumber("estimatedCost") !== undefined && { estimatedCost: optionalNumber("estimatedCost") }),
    ...(currency && { currency }),
    ...(optionalFlag("cancelled") !== undefined && { cancelled: optionalFlag("cancelled") }),
    ...(optionalFlag("discarded") !== undefined && { discarded: optionalFlag("discarded") }),
  });
}

export type DeepSeekOfflineReplayFixture = Readonly<{
  requestId: string;
  model: string;
  modelVersion?: string;
  inputTokens: number;
  outputTokens: number;
  cacheHitTokens?: number;
  cacheMissTokens?: number;
  visualTokens?: number;
  decisionCount?: number;
  cancelled?: boolean;
  discarded?: boolean;
}>;
export type DeepSeekReplayRates = Readonly<{
  currency: string;
  /** Price per one million tokens. */
  cacheHitPerMillion: number;
  cacheMissPerMillion: number;
  outputPerMillion: number;
}>;
export type DeepSeekReplayUsage = Readonly<{
  provider: "deepseek";
  estimatedCost: number;
  currency: string;
  inputTokens: number;
  cacheHitTokens: number;
  cacheMissTokens: number;
  outputTokens: number;
}>;

/** Estimate a fixture-only replay receipt. No provider call is made. */
export function recordDeepSeekOfflineReplay(
  recorder: HarnessUsageRecorder,
  fixture: DeepSeekOfflineReplayFixture,
  rates: DeepSeekReplayRates,
): DeepSeekReplayUsage {
  const values = [fixture.inputTokens, fixture.outputTokens, fixture.cacheHitTokens ?? 0, fixture.cacheMissTokens ?? 0,
    rates.cacheHitPerMillion, rates.cacheMissPerMillion, rates.outputPerMillion];
  if (values.some((value) => !Number.isFinite(value) || value < 0)) throw new Error("Invalid DeepSeek replay usage or rate");
  const cacheHitTokens = fixture.cacheHitTokens ?? 0;
  const cacheMissTokens = fixture.cacheMissTokens ?? Math.max(0, fixture.inputTokens - cacheHitTokens);
  if (cacheHitTokens + cacheMissTokens !== fixture.inputTokens) throw new Error("DeepSeek replay input token split must equal inputTokens");
  if (!rates.currency.trim()) throw new Error("DeepSeek replay currency is required");
  const estimatedCost = (cacheHitTokens * rates.cacheHitPerMillion
    + cacheMissTokens * rates.cacheMissPerMillion
    + fixture.outputTokens * rates.outputPerMillion) / 1_000_000;
  const receipt: DeepSeekReplayUsage = Object.freeze({
    provider: "deepseek", estimatedCost, currency: rates.currency,
    inputTokens: fixture.inputTokens, cacheHitTokens, cacheMissTokens, outputTokens: fixture.outputTokens,
  });
  recorder.usage({
    requestId: fixture.requestId, provider: "deepseek", model: fixture.model, modelVersion: fixture.modelVersion,
    inputTokens: fixture.inputTokens, outputTokens: fixture.outputTokens, cacheHitTokens, cacheMissTokens,
    ...(fixture.visualTokens !== undefined ? { visualTokens: fixture.visualTokens } : {}),
    ...(fixture.cancelled !== undefined ? { cancelled: fixture.cancelled } : {}),
    ...(fixture.discarded !== undefined ? { discarded: fixture.discarded } : {}),
    ...(fixture.decisionCount !== undefined ? { decisionCount: fixture.decisionCount } : {}),
    estimatedCost, currency: rates.currency,
  });
  return receipt;
}

/** Scheduler hooks intentionally contain no model invocation callback. */
export function createPerceptionHarnessScheduler(input: {
  store: PerceptionEventStore;
  subscriptionId: string;
  sourceGeneration: string;
  capabilities?: PerceptionHarnessCapabilities;
  initialCursor?: number;
  onEvent?: (event: PerceptionEvent) => void | Promise<void>;
  usageRecorder?: HarnessUsageRecorder;
}) {
  let cursor = input.initialCursor ?? 0;
  let readThrough = cursor;
  let turnActive = false;
  return Object.freeze({
    capabilities: input.capabilities ?? perceptionHarnessCapabilities({ transport: "official-cli", supportsResume: true }),
    get cursor() { return cursor; },
    async beforeTurn(): Promise<PerceptionWakeBoundary> {
      if (turnActive) throw new Error("Perception events may only be drained between Harness turns");
      const result = await deliverPerceptionWakeBoundary({ ...input, afterSequence: cursor });
      if (result.readThrough !== undefined) readThrough = Math.max(readThrough, result.readThrough);
      if (result.acknowledgedThrough !== undefined) cursor = Math.max(cursor, result.acknowledgedThrough);
      return result;
    },
    /** Explicit Agent event-tool read. This is demand-driven and never polls. */
    async read(afterSequence = cursor, limit = 128,
      select?: (page: PerceptionWakeBoundary) => number,
      deferDelivery?: (publish: () => void) => void): Promise<PerceptionWakeBoundary> {
      if (!Number.isSafeInteger(afterSequence) || afterSequence < cursor || afterSequence > readThrough) {
        throw new Error("Perception event read cursor is outside the acknowledged or delivered range");
      }
      const page = await input.store.read(input.subscriptionId, afterSequence, limit);
      const effectiveAfter = Math.max(afterSequence, page.acknowledgedThrough);
      const events = [...page.events].sort((left, right) => left.sequence - right.sequence);
      const discontinuous = !!page.gap || (!events.length && page.highWatermark > effectiveAfter) ||
        events.some((event, i) => event.sequence !== effectiveAfter + i + 1 || event.sourceGeneration !== input.sourceGeneration);
      const inputBlocked = discontinuous || page.blocked || await input.store.hasBlockingEvents(input.subscriptionId) ||
        events.some(event => event.requiresAck || event.priority === "P0" || event.priority === "P1");
      const boundary = {
        events, inputBlocked, nextTurnWake: discontinuous || page.highWatermark > (events.at(-1)?.sequence ?? effectiveAfter),
        ...(page.gap && { eventGap: page.gap }),
      };
      // A database read can be much larger than one decision. Only a contiguous,
      // delivered prefix can authorize later reads or acknowledgement.
      const count = select ? select(boundary) : events.length;
      if (!Number.isSafeInteger(count) || count < 0 || count > events.length) throw new Error("Invalid event prefix");
      const through = !discontinuous && count ? events[count - 1].sequence : undefined;
      if (through !== undefined) {
        const publish = () => { readThrough = Math.max(readThrough, through); };
        if (deferDelivery) deferDelivery(publish);
        else publish();
      }
      return Object.freeze({
        ...boundary, events: events.slice(0, count), nextTurnWake: boundary.nextTurnWake || count < events.length,
        ...(through !== undefined && { readThrough: through }),
      });
    },
    beginTurn(): () => void {
      if (turnActive) throw new Error("Harness turn is already active");
      turnActive = true;
      let ended = false;
      return () => { if (!ended) { ended = true; turnActive = false; } };
    },
    async acknowledge(throughSequence: number): Promise<void> {
      if (!Number.isSafeInteger(throughSequence) || throughSequence < cursor || throughSequence > readThrough) {
        throw new Error("Perception event acknowledgement is outside the delivered cursor");
      }
      if (throughSequence === cursor) return;
      await input.store.ack(input.subscriptionId, throughSequence);
      cursor = throughSequence;
    },
    async ackRequested(throughSequence: number): Promise<void> {
      if (!Number.isSafeInteger(throughSequence) || throughSequence < cursor || throughSequence > readThrough) {
        throw new Error("Perception event acknowledgement is outside the delivered cursor");
      }
      if (throughSequence === cursor) return;
      await input.store.ack(input.subscriptionId, throughSequence);
      cursor = throughSequence;
    },
    recordDeepSeekReplay(fixture: DeepSeekOfflineReplayFixture, rates: DeepSeekReplayRates): DeepSeekReplayUsage {
      if (!input.usageRecorder) throw new Error("Harness usage recorder is required for DeepSeek offline replay");
      return recordDeepSeekOfflineReplay(input.usageRecorder, fixture, rates);
    },
  });
}
