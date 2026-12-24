// A slot is only a presentation index in one published frame. Only trusted
// host evidence may add an object or verified text to a change.
export type PerceptionChange = Readonly<{
  index: number;
  type: "added" | "changed" | "removed" | "text_changed";
  priority: "focus" | "target" | "anomaly" | "plan" | "verification" | "unknown" | "background";
  identity?: Readonly<{ verified: boolean; objectId: string }>;
  text?: Readonly<{ verified: boolean; before: string; after: string }>;
  box?: readonly number[];
  role?: string;
  ref?: string;
  sources?: readonly number[];
  name?: string;
  purpose?: string;
  group?: number;
  inferred?: boolean;
  interacted?: boolean;
}>;
export type PerceptionContextInput = Readonly<{
  /** Omit for an event-only tail that has no observation frame. */
  frame?: number;
  previous?: number;
  revision?: number;
  previousRevision?: number;
  revisionChanged?: boolean;
  continuityGap?: boolean;
  baseline?: "initial" | "reset";
  /** Local read-only structure for hosts that do not supply a baseline. Never billed as an expanded page. */
  structure?: unknown;
  ageMs: number;
  changes?: readonly PerceptionChange[];
  pendingEvents?: readonly string[];
  /** Ordered, host-authored event details for a dynamic turn tail. */
  pendingEventDetails?: readonly PerceptionEventContext[];
  eventsOmitted?: number;
  eventGap?: Readonly<{ code: "EVENT_GAP"; from: number; to: number }>;
  blocked?: boolean;
  /** Force a compact observation receipt even when no delta was found. */
  includeObservation?: boolean;
  unchangedObjects?: number;
  page?: unknown;
  maxTokens?: number;
  maxChanges?: number;
  maxSummaryTokens?: number;
  estimate?: (text: string) => number;
}>;
export type PerceptionEventContext = Readonly<{
  eventId: string;
  sequence: number;
  type: string;
  priority: "P0" | "P1" | "P2" | "P3" | "P4";
  requiresAck: boolean;
  frameId?: number;
  actionId?: string;
  evidenceRefs?: readonly string[];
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

const eventPriorities = new Set(["P0", "P1", "P2", "P3", "P4"]);

function eventDetails(input: PerceptionContextInput): PerceptionEventContext[] {
  const ids = new Set<string>(), sequences = new Set<number>();
  return [...(input.pendingEventDetails ?? [])].filter(Boolean).sort((a, b) => a.sequence - b.sequence).flatMap((event): PerceptionEventContext[] => {
    if (!event || !Number.isSafeInteger(event.sequence) || event.sequence < 1 ||
        typeof event.eventId !== "string" || !event.eventId.trim() || event.eventId.length > 128 ||
        typeof event.type !== "string" || !event.type.trim() || event.type.length > 128 ||
        !eventPriorities.has(event.priority) || typeof event.requiresAck !== "boolean") return [];
    if (ids.has(event.eventId) || sequences.has(event.sequence)) return [];
    ids.add(event.eventId);
    sequences.add(event.sequence);
    const refs = Array.isArray(event.evidenceRefs)
      ? event.evidenceRefs.filter((ref): ref is string => typeof ref === "string" && ref.length > 0 && ref.length <= 512).slice(0, 8)
      : [];
    return [{
      eventId: event.eventId, sequence: event.sequence, type: event.type, priority: event.priority,
      requiresAck: event.requiresAck,
      ...(Number.isSafeInteger(event.frameId) && event.frameId! > 0 ? { frameId: event.frameId } : {}),
      ...(typeof event.actionId === "string" && event.actionId.length > 0 && event.actionId.length <= 128
        ? { actionId: event.actionId } : {}),
      ...(refs.length ? { evidenceRefs: refs } : {}),
    }];
  }).slice(0, 32);
}

// UTF-8 bytes are a conservative fallback until a provider supplies an estimate.
// This estimate never substitutes for the provider's actual usage receipt.
export function estimatePerceptionTokens(value: unknown): number {
  if (value === undefined) return 0;
  return Buffer.byteLength(typeof value === "string" ? value : JSON.stringify(value));
}

const order = ["focus", "target", "anomaly", "plan", "verification", "unknown"];

// Neither arbitrary DOM role strings nor page labels are public text evidence.
const roles = new Set(("button checkbox radio radiobutton textbox input text link field label list listitem menu menuitem " +
  "menubar toolbar tab tablist slider dialog alert alertdialog modal panel group region container canvas image img " +
  "icon window progressbar status display combobox select option switch searchbox tree treeitem grid row cell " +
  "table heading navigation document separator scrollbar unknown").split(" "));

function geometry(change: PerceptionChange) {
  const { box, role } = change;
  const bounded = Array.isArray(box) && box.length === 4 && Array.from(box).every(Number.isSafeInteger) &&
    box[0] >= 0 && box[1] >= 0 && box[0] < box[2] && box[1] < box[3] && box[2] <= 65536 && box[3] <= 65536;
  return { ...(bounded && { box: [...box] }), ...(role && roles.has(role) && { role }) };
}

function initialStructure(structure: unknown): PerceptionChange[] {
  const objects = (structure as { objects?: unknown } | null)?.objects;
  if (!Array.isArray(objects)) return [];
  return objects.slice(0, 512).flatMap((row, index): PerceptionChange[] => {
    if (!row || typeof row !== "object") return [];
    const { box, role } = row;
    const change: PerceptionChange = { index, box, role, type: "added",
      priority: ["alert", "alertdialog", "modal", "dialog"].includes(role) ? "anomaly" : "unknown" };
    const safe = geometry(change);
    return safe.box || safe.role ? [change] : [];
  });
}

function currentRef(ref: unknown, frame: number | undefined, revision?: number): ref is string {
  return typeof ref === "string" && ref.length <= 61 && typeof frame === "number" && Number.isSafeInteger(frame) && frame > 0 &&
    Number.isSafeInteger(revision) && revision! >= 0 && ref.startsWith("r_6_" + frame + "_" + revision + "_") &&
    /^r_6_[1-9]\d*_\d+_(?:0_[1-9]\d*|1_[1-9]\d*_(?:[0-9]|1[0-5]))$/.test(ref);
}

// A delta must point back to the current read-only desktop row. Names and
// purposes are annotations supported by that workspace's active revisions,
// never OCR, DOM labels, or evidence of identity across captures.
function annotation(change: PerceptionChange, input: PerceptionContextInput) {
  const { ref, sources, name, purpose, group, inferred, interacted } = change;
  if (change.type === "removed" || !currentRef(ref, input.frame, input.revision)) return;
  const page = input.structure as { frame?: number; revision?: number; active?: number[];
    objects?: Array<Partial<PerceptionChange> & { source?: string; can_act?: boolean }> } | undefined;
  const row = page?.objects?.[change.index];
  if (!row || page?.frame !== input.frame || page.revision !== input.revision || !Array.isArray(page.active) ||
      row.source !== "vision" || row.can_act !== false || row.ref !== ref || !geometry(change).box ||
      !Array.isArray(row.box) || row.box.length !== 4 || !change.box!.every((v, i) => v === row.box![i])) return;
  const taught = Array.isArray(sources) && sources.length > 0 && sources.length <= 256 &&
    Array.isArray(row.sources) && sources.length === row.sources.length && Array.from(sources).every((k, i) =>
      Number.isSafeInteger(k) && k > 0 && k <= input.revision! && k === row.sources![i] && page.active!.includes(k));
  return { ref, ...(typeof group === "number" && Number.isSafeInteger(group) && group > 0 && group === row.group && { group }),
    ...(typeof inferred === "boolean" && inferred === row.inferred && { inferred }),
    ...(typeof interacted === "boolean" && interacted === row.interacted && { interacted }),
    ...(taught && { sources: [...sources],
      ...(typeof name === "string" && name && name === row.name && { name }),
      ...(typeof purpose === "string" && purpose && purpose === row.purpose && { purpose }),
    }) };
}

/** Current visual rows remain useful even when the delta is empty. Project
 * only geometry, scoped references and verified workspace annotations. */
export function perceptionRows(structure: unknown, frame: number, revision: number, budget: number) {
  const page = structure as { width?: number; height?: number;
    objects?: Array<Partial<PerceptionChange> & { shape?: string; layer?: string }> };
  if (!Array.isArray(page?.objects) || !Number.isSafeInteger(page.width) || !Number.isSafeInteger(page.height)) return;
  const objects = [];
  for (const [index, row] of page.objects.slice(0, 512).entries()) {
    if (!row || typeof row !== "object") continue;
    const change: PerceptionChange = { ...row, index, type: "added", priority: "unknown" };
    const shape = geometry(change);
    if (!shape.box || shape.box[2] > page.width! || shape.box[3] > page.height!) continue;
    const { inferred, interacted, ...review } = annotation(change, { structure, frame, revision, ageMs: 0 }) ?? {};
    const safe = { ...shape, ...review,
      ...(row.shape && ["model", "outline", "strip", "anchor", "conditional"].includes(row.shape) && { shape: row.shape }),
      ...(row.layer && ["ui", "content", "overlay"].includes(row.layer) && { layer: row.layer }),
      ...(inferred && { inferred }), ...(interacted && { interacted }) };
    const bytes = estimatePerceptionTokens(safe) + 1;
    if (bytes > budget) break;
    budget -= bytes;
    objects.push(safe);
  }
  return { width: page.width, height: page.height, objects, objectCount: page.objects.length,
    objectsOmitted: page.objects.length - objects.length };
}

/** Only the bounded, serialized tail is a delivery receipt. Page expansion
 * and the final decision budget are checked separately by the runtime. */
export function deliveredPerceptionRefs(summary: PerceptionSummary): readonly string[] {
  if (!summary.tail || summary.overBudget) return [];
  const { frame, structureRevision, revision = structureRevision, changes, objects } = JSON.parse(summary.tail);
  const refs = new Set<string>();
  for (const { type, ref } of changes) {
    if (["added", "changed", "text_changed"].includes(type) && currentRef(ref, frame, revision)) refs.add(ref);
  }
  if (Array.isArray(objects)) for (const row of objects) {
    if (currentRef(row?.ref, frame, revision)) refs.add(row.ref);
  }
  return [...refs];
}

function project(change: PerceptionChange) {
  const identity = change.identity;
  const object = identity?.verified === true && typeof identity.objectId === "string" && identity.objectId.trim()
    ? identity.objectId : undefined;
  const base = { index: count(change.index), object, priority: change.priority, ...geometry(change) };
  const text = change.text;
  // A V6.1 text_changed delta on its own is evidence about a slot only.
  if (object && change.type === "text_changed" && text?.verified === true &&
      typeof text.before === "string" && typeof text.after === "string" && text.before !== text.after) {
    return { ...base, type: "text_changed", before: text.before, after: text.after };
  }
  return { ...base, type: change.type === "added" || change.type === "removed" ? change.type : "changed" };
}

type PublishedChange = Omit<ReturnType<typeof project>, "priority"> &
  Partial<Pick<PerceptionChange, "priority" | "ref" | "sources" | "name" | "purpose" | "group" | "inferred" | "interacted">>;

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
  const details = eventDetails(input);
  const gap = input.eventGap && Number.isSafeInteger(input.eventGap.from) && input.eventGap.from > 0 &&
    Number.isSafeInteger(input.eventGap.to) && input.eventGap.to >= input.eventGap.from ? input.eventGap : undefined;
  if (input.blocked !== undefined && typeof input.blocked !== "boolean") throw new TypeError("Invalid perception blocked state");
  const eventsOmitted = (input.eventsOmitted === undefined ? 0 : count(input.eventsOmitted)) +
    (input.pendingEventDetails?.length ?? 0) - details.length;
  const baseline = input.continuityGap || input.baseline === "reset" ? "reset" :
    input.baseline === "initial" || (input.previous === undefined && input.structure !== undefined) ? "initial" : undefined;
  const revisionChanged = input.frame !== undefined && !baseline && (input.revisionChanged === true || (input.previous === input.frame &&
    input.previousRevision !== undefined && input.revision !== undefined && input.previousRevision !== input.revision));
  const source = input.changes ?? (baseline ? initialStructure(input.structure) : []);
  const relevant = source.filter((change) => order.includes(change.priority));
  relevant.sort((a, b) => order.indexOf(a.priority) - order.indexOf(b.priority));
  const annotated = relevant.map(change => annotation(change, input));
  const teaching = annotated.some(Boolean);
  const frame = input.frame === undefined ? undefined : count(input.frame);
  const body = {
    ...(frame !== undefined && { frame }),
    previous: frame === undefined || baseline || input.previous === undefined || (revisionChanged && teaching) ? undefined : count(input.previous),
    ...(baseline && { baseline }),
    ...(baseline === "reset" && { continuityGap: true }),
    ...((teaching || revisionChanged) && input.revision !== undefined && { revision: count(input.revision) }),
    ...(revisionChanged && { revisionChanged: true,
      previousRevision: input.previousRevision === undefined ? undefined : count(input.previousRevision) }),
    ageMs: Math.ceil(input.ageMs),
    unchangedObjects: baseline || input.unchangedObjects === undefined || (revisionChanged && teaching)
      ? undefined : count(input.unchangedObjects),
    pendingEvents: events,
    ...(details.length && { events: details }),
    ...(eventsOmitted > 0 && { eventsOmitted }),
    ...(gap && { eventGap: gap }),
    ...(input.blocked === true && { blocked: true }),
    changes: [] as PublishedChange[],
  };
  let tail = input.includeObservation || events.length || details.length || eventsOmitted || gap || input.blocked === true || baseline || revisionChanged ? JSON.stringify(body) : "";
  let added = tokens(tail);
  if (added > budget || pageTokens > limit) {
    // Leave safety events pending for the authoritative channel. Never truncate
    // IDs or split a JSON object into a seemingly valid partial observation.
    return { tail: "", pageTokens, newTokens: pageTokens, visualTokens: 0, images: 0,
      omitted: relevant.length + events.length + details.length, overBudget: true };
  }
  const seen = new Set<string>();
  for (const [i, change] of relevant.entries()) {
    if (body.changes.length >= maxChanges) break;
    // Large verified text can still fit as a visual delta. Preserve focus
    // before trying less important observations and never truncate a value.
    // A reset invalidates old IDs and text pairs. Only current structure can form the new baseline.
    if (baseline && change.type === "removed") continue;
    const current = baseline ? { ...change, type: "added" as const } : change;
    const item = project(current);
    const compact = { ...current, box: undefined, role: undefined };
    const variants: PublishedChange[] = [];
    const edit = annotated[i];
    if (edit) {
      // Preserve the current address and geometry under the 256-byte fallback.
      // Drop whole optional fields, never a prefix of a name or a source list.
      const { ref, sources, name, purpose, inferred, interacted } = edit;
      variants.push({ ...item, ...edit });
      const concise = { ...item, priority: undefined, ref };
      variants.push({ ...concise, ...edit });
      if (purpose) variants.push({ ...concise, sources, name, purpose });
      if (name) variants.push({ ...concise, sources, name }, { ...concise, role: undefined, sources, name });
      if (interacted !== undefined || inferred !== undefined)
        variants.push({ ...concise, sources, inferred, interacted }, { ...concise, sources, interacted });
      if (sources) variants.push({ ...concise, sources });
      variants.push(concise, { ...concise, role: undefined });
    }
    variants.push(item);
    if (current.box && current.role) variants.push(project({ ...current, role: undefined }));
    if (current.box || current.role) variants.push(project(compact));
    if (item.type === "text_changed") variants.push(project({ ...compact, type: "changed" }));
    for (const variant of variants) {
      const key = JSON.stringify(variant);
      if (seen.has(key)) break;
      body.changes.push(variant);
      const next = JSON.stringify(body);
      const cost = tokens(next);
      if (cost > budget) {
        body.changes.pop();
        continue;
      }
      tail = next;
      seen.add(key);
      added = cost;
      break;
    }
  }
  return { tail, pageTokens, newTokens: pageTokens + added, visualTokens: 0, images: 0,
    omitted: relevant.length - body.changes.length + Math.max(0, details.length - (body.events?.length ?? 0)),
    overBudget: !!relevant.length && !body.changes.length && !tail };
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
