// A slot is only a presentation index in one published frame. Only trusted
// host evidence may add an object or verified text to a change.
export type PerceptionChange = Readonly<{
  index: number;
  type: "added" | "changed" | "removed" | "text_changed";
  priority: "focus" | "target" | "anomaly" | "plan" | "verification" | "unknown" | "background";
  identity?: Readonly<{ verified: boolean; objectId: string }>;
  text?: Readonly<{ verified: boolean; before: string; after: string }>;
}>;
export type PerceptionContextInput = Readonly<{
  frame: number;
  previous?: number;
  ageMs: number;
  changes?: readonly PerceptionChange[];
  pendingEvents?: readonly string[];
  unchangedObjects?: number;
  page?: unknown;
  maxTokens?: number;
  maxChanges?: number;
  maxSummaryTokens?: number;
  estimate?: (text: string) => number;
}>;
export type PerceptionSummary = Readonly<{
  tail: string;
  newTokens: number;
  pageTokens: number;
  visualTokens: 0;
  images: 0;
  omitted: number;
  overBudget: boolean;
}>;
export type PerceptionHistoryEntry<T> = Readonly<{
  message: T;
  kind: "observation" | "receipt" | "decision" | "critical" | "evidence";
  tokens: number;
  superseded?: boolean;
  reusable?: boolean;
}>;
export type CompressionPolicy = Readonly<{
  stageBoundary: boolean;
  contextTokens: number;
  capacity: number;
  expectedRemainingTokens: number;
  cacheHitRatio?: number;
  hitInputPrice?: number;
  missInputPrice?: number;
  outputPrice?: number;
  expectedReuses?: number;
  rewriteTokens?: number;
  imageCount?: number;
  firstResponseMs?: number;
  latencyTargetMs?: number;
  qualityDegraded?: boolean;
}>;

function count(value: number) {
  if (!Number.isSafeInteger(value) || value < 0) throw new RangeError("Invalid perception counter");
  return value;
}

// UTF-8 bytes are a conservative fallback until a provider supplies an estimate.
// This estimate never substitutes for the provider's actual usage receipt.
export function estimatePerceptionTokens(value: unknown): number {
  if (value === undefined) return 0;
  return Buffer.byteLength(typeof value === "string" ? value : JSON.stringify(value));
}

const order = ["focus", "target", "anomaly", "plan", "verification", "unknown"];

function project(change: PerceptionChange) {
  const identity = change.identity;
  const object = identity?.verified === true && typeof identity.objectId === "string" && identity.objectId.trim()
    ? identity.objectId : undefined;
  const base = { index: count(change.index), object, priority: change.priority };
  const text = change.text;
  // A V6.1 text_changed delta on its own is evidence about a slot only.
  if (object && change.type === "text_changed" && text?.verified === true &&
      typeof text.before === "string" && typeof text.after === "string" && text.before !== text.after) {
    return { ...base, type: "text_changed", before: text.before, after: text.after };
  }
  return { ...base, type: change.type === "added" || change.type === "removed" ? change.type : "changed" };
}

/** Receives host-selected relevance and evidence, never guest-supplied identity.
 * The caller retains the authoritative event queue. An omitted event is not an
 * acknowledgement. A page is accounted for but is never copied into the tail.
 */
export function buildPerceptionContext(input: PerceptionContextInput): PerceptionSummary {
  const estimate = input.estimate ?? estimatePerceptionTokens;
  function tokens(text: string) {
    if (!text) return 0;
    const n = count(estimate(text));
    if (!n) throw new RangeError("No token estimate for nonempty context");
    return n;
  }
  const pageTokens = input.page === undefined ? 0 : tokens(JSON.stringify(input.page));
  const limit = count(input.maxTokens ?? 2048);
  const maxChanges = Math.min(32, count(input.maxChanges ?? 32));
  const budget = Math.min(count(input.maxSummaryTokens ?? 256), Math.max(0, limit - pageTokens));
  if (!Number.isFinite(input.ageMs) || input.ageMs < 0) throw new RangeError("Invalid perception age");
  const events = [...new Set(input.pendingEvents ?? [])];
  if (events.some((id) => typeof id !== "string" || !id.trim())) throw new TypeError("Invalid perception event ID");
  const relevant = (input.changes ?? []).filter((change) => order.includes(change.priority));
  relevant.sort((a, b) => order.indexOf(a.priority) - order.indexOf(b.priority));
  const body = {
    frame: count(input.frame),
    previous: input.previous === undefined ? undefined : count(input.previous),
    ageMs: Math.ceil(input.ageMs),
    unchangedObjects: input.unchangedObjects === undefined ? undefined : count(input.unchangedObjects),
    pendingEvents: events,
    changes: [] as ReturnType<typeof project>[],
  };
  let tail = events.length ? JSON.stringify(body) : "";
  let added = tokens(tail);
  if (added > budget || pageTokens > limit) {
    // Leave safety events pending for the authoritative channel. Never truncate
    // IDs or split a JSON object into a seemingly valid partial observation.
    return { tail: "", pageTokens, newTokens: pageTokens, visualTokens: 0, images: 0,
      omitted: relevant.length + events.length, overBudget: true };
  }
  const seen = new Set<string>();
  for (const change of relevant) {
    if (body.changes.length >= maxChanges) break;
    // Large verified text can still fit as a visual delta. Preserve focus
    // before trying less important observations and never truncate a value.
    const item = project(change);
    const variants = item.type === "text_changed" ? [item, project({ ...change, type: "changed" })] : [item];
    for (const variant of variants) {
      const key = JSON.stringify(variant);
      if (seen.has(key)) break;
      seen.add(key);
      body.changes.push(variant);
      const next = JSON.stringify(body);
      const cost = tokens(next);
      if (cost > budget) {
        body.changes.pop();
        continue;
      }
      tail = next;
      added = cost;
      break;
    }
  }
  return { tail, pageTokens, newTokens: pageTokens + added, visualTokens: 0, images: 0,
    omitted: relevant.length - body.changes.length, overBudget: false };
}

export function appendPerceptionTail<T>(
  history: readonly T[], summary: PerceptionSummary, wrap: (tail: string) => T,
): readonly T[] {
  return summary.tail && !summary.overBudget ? [...history, wrap(summary.tail)] : history;
}

/** Called on the dynamic history only. Pinned evidence, actions, outstanding
 * events, decisions and the stable prefix are never condensed by this helper.
 * Prices use the same per-token unit. No requests or rewrites are performed.
 */
export function compactPerceptionHistory<T>(
  history: readonly PerceptionHistoryEntry<T>[], policy: CompressionPolicy,
): readonly PerceptionHistoryEntry<T>[] {
  if (!policy.stageBoundary) return history;
  const eligible = (entry: PerceptionHistoryEntry<T>) =>
    entry.kind === "observation" && entry.superseded === true && !entry.reusable;
  const removable = history.reduce((n, item) => n + (eligible(item) ? count(item.tokens) : 0), 0);
  if (!removable) return history;
  const remaining = count(policy.capacity) - count(policy.contextTokens) - count(policy.expectedRemainingTokens);
  const hit = policy.cacheHitRatio ?? 0;
  const missPrice = policy.missInputPrice ?? 0;
  const hitPrice = policy.hitInputPrice ?? 0;
  const outputPrice = policy.outputPrice ?? 0;
  const reuses = count(policy.expectedReuses ?? 0);
  const rewrite = count(policy.rewriteTokens ?? 0);
  const latency = policy.firstResponseMs ?? 0;
  const target = policy.latencyTargetMs ?? 0;
  if (hit > 1 || [latency, target, hit, hitPrice, missPrice, outputPrice].some((n) => !Number.isFinite(n) || n < 0))
    throw new RangeError("Invalid compression inputs");
  const saved = removable * reuses * (hit * hitPrice + (1 - hit) * missPrice);
  const rewriteCost = rewrite * outputPrice + Math.max(0, policy.contextTokens - removable) * hit * Math.max(0, missPrice - hitPrice);
  const capacityPressure = remaining <= 0;
  const qualityPressure = policy.qualityDegraded || (target > 0 && latency > target && count(policy.imageCount ?? 0) > 0);
  if (!capacityPressure && !qualityPressure && !(saved > rewriteCost)) return history;
  return history.filter((entry) => !eligible(entry));
}
