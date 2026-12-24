import { perceptionWallMs } from "./perception-clock";
import { DesktopExecution } from "./desktop-execution";
import { ExecutionAuthority, type ExecutionApproval, type ExecutionGrant, type VerifiedExecutionScope } from "./execution-authority";
import type { BoundExecutionExperience, ExecutionExperienceRef } from "./execution-experience";
import type { ExecutionCapabilities } from "./execution-capabilities";
import { FactoryError } from "./legacy/errors";
import { canonicalBytes, canonicalJson, digestBytes, randomUuid } from "./legacy/foundation";
import { PerceptionBudgetLedger } from "./perception-budget";
import { buildPerceptionContext, deliveredPerceptionRefs, estimatePerceptionTokens, perceptionRows, type PerceptionChange,
  type PerceptionSummary } from "./perception-context";
import { harnessContextTail, type HarnessContextImage } from "./harness";
import type { NewPerceptionEvent, PerceptionEventService, PerceptionPriority } from "./perception-events";
import { createPerceptionHarnessScheduler, type PerceptionEvent, type PerceptionWakeBoundary } from "./perception-harness";
import { PerceptionImageDelivery, type PerceptionImageHost, type PerceptionImageRequest } from "./perception-images";
import { PerceptionLeaseManager, type PerceptionLeaseGrant, type PerceptionLeaseScope, type PerceptionMode } from "./perception-lease";
import { PerceptionScheduler } from "./perception-scheduler";
import { PerceptionSharing } from "./perception-sharing";
import type { PerceptionTrace } from "./perception-trace";
import { traceTool, PerceptionTraceAdapter, type MarkAction } from "./perception-trace-adapter";
import { samplePerceptionWatch, type PerceptionWatchObservation, type PerceptionWatchRequest, type PerceptionWatchSnapshot } from "./perception-watch";
import type { PerceptionWakeScheduler } from "./perception-wake";

type Args = Record<string, unknown>;
export type PerceptionRuntimeScope = Omit<VerifiedExecutionScope, "kind" | "surfaceId">;
export type PerceptionRuntimeWake = Readonly<{
  leaseId: string; surfaceId: string; kind: "desktop" | "browser"; eventTypes: readonly string[]; through: number;
}>;
export type PerceptionRuntimeGrant = PerceptionLeaseGrant & ExecutionGrant & Readonly<{
  isolationDomain: string;
  memoryBytes?: number;
  gpuBytes?: number;
}>;
export type PerceptionRuntimeControl = Readonly<{
  signal: AbortSignal;
  active(): Promise<boolean>;
  charge?(kind: "capture" | "inference"): boolean;
  markAction?: MarkAction;
  checkpoint?(proof: unknown): Promise<void>;
  leaseId: string;
  taskRevision: number;
  authorityEpoch: number;
  eventCursor: number;
  shareable?: boolean;
  background?: boolean;
  forceCapture?: boolean;
  previousFrame?: number;
  previousRevision?: number;
  previousCaptureSequence?: number;
  includePage?: boolean;
  /** Ask a host to return a read-only delta from a background capture. */
  includeChanges?: boolean;
  deferCorrection?(commit: (refs: readonly string[]) => void): void;
  deferIssuance?(commit: (refs?: readonly string[]) => void): void;
  experts?: readonly string[];
  focus?: readonly string[];
  global?: boolean;
  watch?: PerceptionWatchRequest;
}>;
export type PerceptionRuntimeSnapshot = Readonly<{
  frameId: string;
  observationSeq: number;
  sourceSequence?: number | null;
  captureSequence: number;
  structureRevision: number;
  sourceGeneration: string;
  freshness: object;
  pendingChanges?: boolean;
  continuityGap?: boolean;
  reusedStructure?: boolean;
  value: Readonly<{
    page: object;
    /** Read-only component roles, fresh desktop evidence only. */
    relations?: readonly unknown[];
    scope: object;
    decision: object;
    changes?: readonly PerceptionChange[];
    unchangedObjects?: number;
    baseline?: "initial" | "reset";
    /** Native migration receipts, private to the host. */
    migratedRevisions?: readonly Readonly<{ from: number; to: number }>[];
    revisionChanged?: boolean;
    continuityGap?: boolean;
    watch?: Omit<PerceptionWatchObservation, "observedAt">;
  }>;
}>;
export type PerceptionRuntimeEvent = Readonly<{
  type: string;
  actionId?: string;
  priority: PerceptionPriority;
  evidenceRefs?: readonly string[];
  requiresAck?: boolean;
}>;
export interface PerceptionRuntimeSession {
  readonly metered?: boolean;
  readonly relationVersion?: 1 | 2;
  resolveRelations?(snapshot: PerceptionRuntimeSnapshot, control: PerceptionRuntimeControl): Promise<readonly unknown[]>;
  currentRelations?(snapshot: PerceptionRuntimeSnapshot, control: PerceptionRuntimeControl): Promise<boolean>;
  readonly capabilities?: ExecutionCapabilities;
  observe(request: Args, control: PerceptionRuntimeControl): Promise<{status:string; snapshot?: PerceptionRuntimeSnapshot; evidence?: object}>;
  correct?(request: { frame: number; structureRevision: number; change: unknown },
    control: PerceptionRuntimeControl): Promise<{ status: string; structureRevision?: number; relation?: unknown }>;
  execute(plan: unknown, control: PerceptionRuntimeControl): Promise<{status:string}>;
  recover(request: {segmentId:string}, control: PerceptionRuntimeControl): Promise<{status:string}>;
  close(): Promise<void>;
  onEvent?(listener: (event: PerceptionRuntimeEvent) => void): () => void;
}
export interface PerceptionRuntimeHost {
  open(scope: VerifiedExecutionScope, generation: string, binding: {
    leaseId: string; grant: PerceptionRuntimeGrant; sharing: PerceptionSharing;
  }): Promise<PerceptionRuntimeSession>;
}
export type PerceptionRuntimeOptions = Readonly<{
  host?: PerceptionRuntimeHost;
  authorize?(scope: VerifiedExecutionScope): Promise<PerceptionRuntimeGrant | undefined>;
  approval?: ExecutionApproval;
  authority?: ExecutionAuthority;
  events?: PerceptionEventService;
  wake?: PerceptionWakeScheduler;
  clock?: () => number;
  scheduler?: PerceptionScheduler;
  sharing?: PerceptionSharing;
  images?(scope: VerifiedExecutionScope, snapshot: PerceptionRuntimeSnapshot): PerceptionImageHost<unknown> | undefined;
  experience?: {
    checkpoint?(scope: VerifiedExecutionScope, proof: unknown): Promise<unknown>;
    rebind(scope: VerifiedExecutionScope, ref: ExecutionExperienceRef, published: {scope: object; basis: object}):
      Promise<BoundExecutionExperience | {experience: BoundExecutionExperience; planSuggestion: object} | undefined>;
  };
  trace?(scope: VerifiedExecutionScope): PerceptionTrace;
  tracing?: PerceptionTraceAdapter;
  onEvent?(scope: VerifiedExecutionScope, event: PerceptionEvent): Promise<void> | void;
  /** Disable optional event and background observation details. Safety and wake notices remain available. */
  contextInjection?: boolean;
  /** Native topology sessions default to adaptive evidence. A dedicated
   * correction session can request paired evidence at every admitted step. */
  contextImagePolicy?: "paired" | "adaptive";
}>;

type Live = () => boolean | Promise<boolean>;
type Binding = {
  scope: VerifiedExecutionScope;
  active: Live;
  grant: PerceptionRuntimeGrant;
  manager: PerceptionLeaseManager;
  budget: PerceptionBudgetLedger;
  decisionId: string;
  leaseScope: PerceptionLeaseScope;
  id: string;
  session: PerceptionRuntimeSession;
  subscription: string;
  harness: ReturnType<typeof createPerceptionHarnessScheduler>;
  execution: DesktopExecution;
  images: PerceptionImageDelivery;
  controller: AbortController;
  pinnedDecision?: string;
  lastImage?: { canvas: number; frame: number; revision: number; skipped: number };
  unsubscribe?: () => void;
  timer?: ReturnType<typeof setTimeout>;
  expiry?: ReturnType<typeof setTimeout>;
  watchDeadline?: ReturnType<typeof setTimeout>;
  sampling: boolean;
  observing?: Promise<void>;
  correcting?: boolean;
  correction?: {
    frame: number;
    revision: number;
    decisionRevision: number;
    refs: Set<string>;
    prior: Set<number>;
  };
  written: Set<number>;
  anomaly: boolean;
  needsFresh: boolean;
  stable: number;
  structure?: number;
  frame?: number;
  canvas?: { width?: number; height?: number; epoch?: number };
  canvasVersion: number;
  contextVersion: number;
  pendingBaseline?: boolean;
  baselineRefs?: { frame: number; revision: number; refs: Set<string> };
  migration?: { previous: Set<number>; ceiling: number };
  delivered?: number;
  deliveredRevision?: number;
  deliveredCaptureSequence?: number;
  cursor: number;
  pending: Promise<void>;
  queue: { event: NewPerceptionEvent; confirm?: () => void; terminalWatch?: Binding["watch"] }[];
  draining: boolean;
  blockingWrites: number;
  failure: boolean;
  watch?: { request: PerceptionWatchRequest; sample: PerceptionWatchSnapshot; terminalThrough?: number };
  waiting?: boolean;
  wakeThrough?: number;
  backgroundSnapshot?: {
    resolveRelations?: (control: PerceptionRuntimeControl) => Promise<readonly unknown[]>;
    currentRelations?: (control: PerceptionRuntimeControl) => Promise<boolean>;
    resolved?: { decision: string; relations: Args[] };
    sceneChanged?: boolean;
    summary: PerceptionSummary;
    rows: ReturnType<typeof perceptionRows>;
    confirmCorrection?: (refs: readonly string[]) => void;
    prior: Set<number>;
    imageHost?: PerceptionImageHost<unknown>;
    frame: number;
    structureRevision: number;
    captureSequence: number;
    observationSeq: number;
    receivedAt: number;
    ageMs: number;
    signal: AbortSignal;
    canvasVersion: number;
    decisionRevision: number;
    previous?: number;
    previousRevision?: number;
    previousCaptureSequence?: number;
    pendingChanges: boolean;
  };
};

const intent = ["mode", "purpose", "focus", "durationMs"];
const operations: Record<string, string[]> = {
  start: intent, update: intent, pause: [], resume: [], status: [], stop: [],
  observe: ["consistency", "freshness", "timeoutMs", "actionId", "require", "image", "targetId", "perception", "includePage", "frameSource"],
  watch: ["watch", "waitForWake"], events: ["after"], ack: ["through"], execute: ["plan", "async", "perception"],
  executeAsync: ["plan", "perception"], executionStatus: ["executionId"], interrupt: ["executionId"],
  recover: ["recovery"], experience: ["experience"],
  correct: ["frame", "structureRevision", "change"],
};

function requireValue(value: unknown, code = "PERCEPTION_INVALID"): asserts value {
  if (!value) throw new FactoryError(code, "感知请求无效或授权已失效");
}
function fields(value: unknown, allowed: string[]): asserts value is Args {
  requireValue(value && typeof value === "object" && !Array.isArray(value) && Object.keys(value).every(k => allowed.includes(k)));
}
function id(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= 512;
}
function count(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}
const roleId = (v: unknown): v is string => typeof v === "string" && /^role\.[a-f0-9]{32}$/.test(v);
function roleName(v: unknown): v is string {
  return id(v) && Buffer.byteLength(v) <= 96 && !/[\u0000-\u001f\u007f-\u009f\ud800-\udfff]/u.test(v);
}
function regionBox(value: unknown, width = 8192, height = 8192): value is number[] {
  return Array.isArray(value) && value.length === 4 && value.every(count) &&
    value[0] < value[2] && value[1] < value[3] && value[2] <= width && value[3] <= height;
}
const partKinds = ["icon", "region", "point", "segment", "polygon"];
const revealKinds = ["always", "hover", "focus", "selected", "expanded", "unknown"];
function validPoints(kind: unknown, points: unknown, box: number[]) {
  if (points === undefined) return kind === "icon" || kind === "region";
  return Array.isArray(points) && points.length <= 8 &&
    (kind === "point" ? points.length === 1 : kind === "segment" ? points.length === 2 :
      kind === "polygon" ? points.length >= 3 : points.length === 0) &&
    points.every(p => Array.isArray(p) && p.length === 2 && p.every((v, k) => count(v) && v >= box[k] && v < box[k + 2]));
}
function validateTopology(change: Args, width = 8192, height = 8192) {
  const {anchor, box, name, alignX, alignY, parents = [], peers = [], points, trigger, motion,
    part = "icon", reveal = "always"} = change;
  requireValue(regionBox(anchor, width, height) && regionBox(box, width, height) && roleName(name) &&
    (alignX === undefined || ["left","center","right","relative"].includes(alignX as string)) &&
    (alignY === undefined || ["top","center","bottom","relative"].includes(alignY as string)) &&
    (motion === undefined || motion === "ordered" || motion === "reorder") &&
    partKinds.includes(part as string) && revealKinds.includes(reveal as string) &&
    Array.isArray(parents) && parents.length <= 4 && Array.isArray(peers) && peers.length <= 2 &&
    [...parents, ...peers].every(b => regionBox(b, width, height)) && validPoints(part, points, box) &&
    (trigger === undefined || (reveal !== "always" && regionBox(trigger, width, height))));
}
function checkedRelations(entry: Binding, items: readonly unknown[]): Args[] {
  const {width, height} = entry.canvas ?? {};
  const code = "PERCEPTION_INVALID_SNAPSHOT";
  requireValue(width && height && Array.isArray(items) && items.length <= 16, code);
  const bounds = (b: unknown) => regionBox(b, width, height);
  return items.map(item => {
    fields(item, ["id","name","anchor","box","via","can_act","part","owner","state","instance",
      "instanceId","taught","trigger","points","reveal"]);
    const { id, name, anchor, box, via, can_act, owner, state, instance, instanceId, taught, trigger, points, part, reveal } = item;
    requireValue(roleId(id) && roleName(name) && bounds(anchor) && can_act === false, code);
    if (state === undefined) {
      fields(item, ["id","name","anchor","box","via","can_act"]);
      requireValue(bounds(box) && (via === "model" || via === "crop"), code);
    } else {
      requireValue(entry.session.relationVersion === 2 && bounds(owner) && partKinds.includes(part as string) &&
        ["verified","selection","latent_role","unverified_slot","ambiguous"].includes(state as string) &&
        ["verified","unresolved","ambiguous","unique_visible"].includes(instance as string) &&
        (instance === "verified" ? typeof instanceId === "string" && instanceId.startsWith(id + ".") &&
          /^[1-9]\d{0,19}$/.test(instanceId.slice(id.length + 1)) : instanceId === undefined) &&
        (taught === undefined || taught === true) && (reveal === undefined || revealKinds.includes(reveal as string)) &&
        (trigger === undefined || bounds(trigger)) &&
        (state !== "latent_role" || ["hover","focus","selected","expanded"].includes(reveal as string)) &&
        (state === "verified" ? part === "icon" && bounds(box) && (via === "model" || via === "crop") && points === undefined :
          via === undefined && (state === "selection" ? part !== "icon" && bounds(box) && validPoints(part, points, box) :
            box === undefined && points === undefined)), code);
    }
    return structuredClone(item);
  });
}
function relationReceipt(value: unknown, change: Args) {
  const code = "PERCEPTION_CORRECTION_FAILED";
  fields(value, ["id","state","storage","via"]);
  const { id, state, storage, via } = value;
  requireValue(typeof state === "string" && (storage === "none" || storage === "lease" || storage === "project"), code);
  if (change.op === "unrelate") {
    requireValue(storage === "none" && via === undefined && ((state === "revoked" && id === change.id) ||
      (state === "not_found" && id === undefined)), code);
  } else {
    requireValue(["verified","selection","no_anchor","no_target","no_model","ambiguous","budget","limit"].includes(state) &&
      (state !== "selection" || (change.part !== undefined && change.part !== "icon" && storage === "lease")) &&
      (storage === "none" ? id === undefined : roleId(id)) &&
      (state === "verified" ? via === "model" || via === "crop" : via === undefined && storage !== "project"), code);
  }
  return { state, storage, ...(id !== undefined && { id }), ...(via !== undefined && { via }) };
}
function validateCorrection(args: Args) {
  requireValue(args.kind !== "browser" && count(args.frame) && count(args.structureRevision));
  const { change } = args;
  if ((change as Args)?.op === "relate") {
    fields(change, ["op","anchor","box","name","alignY","alignX","parents","peers","part","points","trigger","motion","reveal"]);
    validateTopology(change);
    return;
  }
  if ((change as Args)?.op === "unrelate") {
    fields(change, ["op","id"]);
    requireValue(roleId(change.id));
    return;
  }
  const mutable = ["box", "parent", "layer", "kind", "name", "purpose"];
  fields(change, ["op", "target", "revision", "replace", ...mutable]);
  const { op, box, target, parent, layer, replace, revision } = change;
  const prior = op === "revoke" ? revision : replace;
  if (op === "revoke" || prior !== undefined) requireValue(count(prior) && prior > 0 && prior <= 0x7fffffff);
  if (op === "revoke") return fields(change, ["op", "revision"]);
  requireValue(op === "add" || op === "update" || op === "hallucination");
  if (op !== "add") requireValue(id(target));
  if (op === "hallucination") return fields(change, ["op", "target", "replace"]);
  fields(change, ["op", "replace", ...mutable, ...(op === "update" ? ["target"] : [])]);
  if (op === "update") requireValue(mutable.some(key => Object.hasOwn(change, key)));
  if (op === "add" || box !== undefined) {
    requireValue(Array.isArray(box) && box.length === 4 && box.every(x => count(x) && x <= 8192) &&
      box[0] < box[2] && box[1] < box[3]);
  }
  if (parent != null) requireValue(id(parent));
  if (layer !== undefined) requireValue(typeof layer === "string" && ["unknown", "ui", "overlay", "content"].includes(layer));
  for (const [key, limit] of Object.entries({ kind: 64, name: 256, purpose: 1024 })) {
    const value = change[key];
    if (value !== undefined) requireValue(typeof value === "string" && Buffer.byteLength(value) <= limit &&
      !/[\u0000-\u001f\u007f-\u009f\ud800-\udfff]/u.test(value));
  }
}
function validate(args: Args) {
  const op = args.op;
  requireValue(typeof op === "string" && Object.hasOwn(operations, op) && id(args.surfaceId));
  fields(args, ["op", "surfaceId", "kind", ...(op === "start" ? [] : ["leaseId"]), ...operations[op]]);
  requireValue(args.kind === undefined || args.kind === "desktop" || args.kind === "browser");
  if (op !== "start") requireValue(args.perception === undefined ? id(args.leaseId) : args.leaseId === undefined);
  if (op === "correct") validateCorrection(args);
  const options = args.perception ?? args;
  if (args.perception !== undefined) fields(args.perception, intent);
  if (op === "start" || op === "update" || args.perception !== undefined) {
    const { mode, purpose, focus, durationMs } = options as Args;
    if (op !== "update" || mode !== undefined) requireValue(id(mode));
    if (op !== "update" || purpose !== undefined) requireValue(id(purpose));
    if (focus !== undefined) requireValue(Array.isArray(focus) && focus.length <= 64 && focus.every(id));
    if (durationMs !== undefined) requireValue(count(durationMs) && durationMs > 0);
  }
  if (op === "observe") {
    if (args.frameSource !== undefined) requireValue(args.frameSource === "continuous" &&
      args.consistency === undefined && args.freshness === undefined && args.targetId === undefined &&
      args.perception === undefined && (args.image === undefined || !!args.image &&
        (args.image as Args).level === 2 && (args.image as Args).relevant === true &&
        (args.image as Args).regions === undefined && !(args.image as Args).mosaic));
    if (args.includePage !== undefined) requireValue(typeof args.includePage === "boolean");
    if (args.consistency !== undefined) requireValue(typeof args.consistency === "string" && ["latest","fresh","afterAction"].includes(args.consistency));
    if (args.timeoutMs !== undefined) requireValue(count(args.timeoutMs) && args.timeoutMs > 0 && args.timeoutMs <= 2 ** 31 - 1);
    if (args.targetId !== undefined) requireValue(id(args.targetId));
    if (args.consistency === "afterAction") {
      requireValue(id(args.actionId));
      if (args.require !== undefined) requireValue(Array.isArray(args.require) && args.require.every(k =>
        ["captured_after_dispatch","source_confirmed","effect_observed","business_verified"].includes(k)));
    } else requireValue(args.actionId === undefined && args.require === undefined);
    if (args.freshness !== undefined) {
      fields(args.freshness, ["maxPixelAgeMs", "maxEncodingAgeMs", "maxStructureAgeMs", "maxTargetValidationAgeMs"]);
      requireValue(Object.values(args.freshness).every(count));
    }
    if (args.image !== undefined) {
      fields(args.image, ["level","relevant","mosaic","regions"]);
      const { level, relevant, regions, mosaic } = args.image;
      requireValue(count(level) && level <= 5 && typeof relevant === "boolean" && (mosaic === undefined || typeof mosaic === "boolean"));
      if (regions !== undefined) {
        requireValue(Array.isArray(regions) && regions.length <= 16);
        for (const region of regions) {
          fields(region, ["box","ref"]);
          requireValue(id(region.ref) && Array.isArray(region.box) && region.box.length === 4 && region.box.every(count));
        }
      }
    }
  }
  if (op === "watch") {
    if (args.waitForWake !== undefined) requireValue(typeof args.waitForWake === "boolean");
    fields(args.watch, ["timeoutMs", "stallTimeoutMs", "completion", "notify"]);
    const { completion, notify, timeoutMs, stallTimeoutMs } = args.watch;
    requireValue(count(timeoutMs) && timeoutMs > 0 && timeoutMs <= 86_400_000);
    if (stallTimeoutMs !== undefined) requireValue(count(stallTimeoutMs) && stallTimeoutMs > 0 && stallTimeoutMs <= 86_400_000);
    if (notify !== undefined) requireValue(Array.isArray(notify) && notify.every(id));
    if (completion !== undefined) {
      fields(completion, ["onTargetClosed", "expectedArtifact"]);
      if (completion.onTargetClosed !== undefined) requireValue(completion.onTargetClosed === "verify-output");
      if (completion.expectedArtifact !== undefined) requireValue(id(completion.expectedArtifact) && /^[\w.:-]+$/.test(completion.expectedArtifact));
    }
  }
  if (op === "experience") {
    fields(args.experience, ["experienceId","version"]);
    requireValue(id(args.experience.experienceId) && count(args.experience.version));
  }
  if (op === "executionStatus" || op === "interrupt") requireValue(id(args.executionId));
  if (op === "ack") requireValue(count(args.through));
  if (args.after !== undefined) requireValue(count(args.after));
  if (args.async !== undefined) requireValue(typeof args.async === "boolean");
}

function matches(scope: Partial<VerifiedExecutionScope>, partial: Partial<VerifiedExecutionScope>) {
  return Object.entries(partial).every(([key, value]) => scope[key as keyof VerifiedExecutionScope] === value);
}
function attemptScope(scope: PerceptionRuntimeScope): PerceptionRuntimeScope {
  // Decision, minute and task budgets follow the execution attempt across
  // surfaces, sources, and leases. Those are authorization dimensions only.
  return Object.freeze({
    businessSystemId: scope.businessSystemId, projectId: scope.projectId, unitId: scope.unitId,
    runId: scope.runId, unitRunId: scope.unitRunId, attempt: scope.attempt,
  });
}
function budgetKey(scope: PerceptionRuntimeScope) { return canonicalJson(attemptScope(scope)); }
function timer(delay: number, callback: () => void) {
  const handle = setTimeout(callback, Math.max(1, delay));
  (handle as unknown as { unref?(): void }).unref?.();
  return handle;
}

export class PerceptionRuntime {
  private readonly entries = new Map<string, Binding>();
  private readonly opening = new Map<string, VerifiedExecutionScope>();
  private readonly pendingCalls = new Set<VerifiedExecutionScope>();
  private readonly interruptedWaits = new Map<string, PerceptionRuntimeScope>();
  private readonly reservedWaits = new Set<string>();
  private readonly budgets = new Map<string, { scope: PerceptionRuntimeScope; ledger?: PerceptionBudgetLedger; decisionId: string }>();
  private readonly authority: ExecutionAuthority;
  private readonly scheduler: PerceptionScheduler;
  private readonly sharing: PerceptionSharing;
  private readonly now: () => number;
  readonly tracing?: PerceptionTraceAdapter;
  private closed = false;
  private turnSequence = 0;

  get supportsWake() { return !!this.options.wake && !this.closed; }

  constructor(private readonly options: PerceptionRuntimeOptions = {}) {
    this.authority = options.authority ?? new ExecutionAuthority(options.approval ?? { approve: async () => false });
    this.scheduler = options.scheduler ?? new PerceptionScheduler();
    this.sharing = options.sharing ?? new PerceptionSharing();
    this.now = options.clock ?? perceptionWallMs;
    this.tracing = options.tracing ?? (options.trace ? undefined : new PerceptionTraceAdapter());
  }

  private reset(entry: Binding) {
    clearTimeout(entry.timer);
    clearTimeout(entry.watchDeadline);
    entry.controller.abort();
    entry.pinnedDecision = undefined;
    entry.correction = undefined;
    entry.baselineRefs = undefined;
    entry.execution.invalidate();
    this.scheduler.cancel(entry.id);
    this.sharing.revoke(entry.id);
    entry.images.clear();
    entry.lastImage = undefined;
    entry.backgroundSnapshot = undefined;
    entry.contextVersion++;
  }

  private dispose(entry: Binding, cancelled = false) {
    if (!this.entries.delete(entry.id)) return;
    clearTimeout(entry.expiry);
    if (entry.waiting && !cancelled && !this.closed) {
      this.interruptedWaits.set(budgetKey(entry.scope), attemptScope(entry.scope));
    }
    if ((entry.waiting || entry.wakeThrough !== undefined) && !this.closed) {
      void this.options.wake?.release(attemptScope(entry.scope)).catch(() => {});
    }
    entry.manager.close();
    this.reset(entry);
    try { entry.unsubscribe?.(); } catch { /* Already detached. */ }
    void Promise.resolve().then(() => entry.session.close()).catch(() => {});
  }

  release(scope: Partial<VerifiedExecutionScope>, options: { retainBudget?: boolean } = {}) {
    for (const call of this.pendingCalls) if (matches(call, scope)) this.pendingCalls.delete(call);
    for (const [key, value] of this.opening) if (matches(value, scope)) this.opening.delete(key);
    for (const entry of this.entries.values()) if (matches(entry.scope, scope)) this.dispose(entry, true);
    for (const [key, value] of this.interruptedWaits) if (matches(value, scope)) this.interruptedWaits.delete(key);
    if (!options.retainBudget && !scope.surfaceId && !scope.kind) {
      for (const [key, value] of this.budgets) if (matches(value.scope, scope)) this.budgets.delete(key);
    }
  }

  close() {
    this.closed = true;
    this.options.wake?.close();
    this.release({});
  }

  private async live(entry: Binding, paused = false) {
    const present = () => this.entries.get(entry.id) === entry;
    if (!present()) return false;
    try {
      const grant = await this.options.authorize!(entry.scope);
      if (await entry.active() !== true || !grant || canonicalJson(grant) !== canonicalJson(entry.grant)) {
        this.dispose(entry);
        return false;
      }
    } catch {
      this.dispose(entry);
      return false;
    }
    if (!present()) return false;
    const lease = entry.manager.status(entry.id)!;
    if (lease.status === "expired") this.dispose(entry);
    if (lease.status === "active" && entry.watch && !entry.watch.sample.terminal &&
      this.now() >= entry.watch.sample.startedAt + entry.watch.request.timeoutMs) this.sampleWatch(entry);
    return lease.status === "active" || paused && lease.status === "paused";
  }

  private async canAct(entry: Binding) {
    const ready = () => !entry.failure && !entry.blockingWrites && !entry.correcting && this.entries.has(entry.id) &&
      entry.manager.status(entry.id)?.status === "active" && entry.manager.status(entry.id)?.mode !== "off";
    if (!ready() || !await this.live(entry)) return false;
    const { permissions } = entry.grant;
    if (!(permissions.execute && permissions.input && permissions.persist)) return false;
    return !await this.options.events!.hasBlockingEvents(entry.subscription) && ready();
  }

  private control(entry: Binding, signal: AbortSignal, active: () => Promise<boolean>): PerceptionRuntimeControl {
    const { taskRevision, authorityEpoch } = entry.grant;
    const charge = (kind: "capture" | "inference") => {
      const usage = kind === "capture" ? { captureRate: 1 } : { inferenceRate: 1 };
      if (signal.aborted || !entry.budget.charge(usage) || !entry.manager.charge(entry.id, usage)) return false;
      this.scheduler.mark(entry.id, kind);
      if (kind === "capture") this.scheduler.mark(entry.id, "change");
      return true;
    };
    return { leaseId: entry.id, taskRevision, authorityEpoch, signal, active, eventCursor: entry.cursor, charge };
  }

  private failEvents(entry: Binding) {
    entry.failure = true;
    entry.backgroundSnapshot = undefined;
    clearTimeout(entry.timer);
    if (entry.waiting) void this.options.wake?.release(attemptScope(entry.scope)).catch(() => {});
    entry.execution.invalidate();
    this.authority.takeover(entry.grant.controlDomain, entry.grant.authorityEpoch);
  }

  private publish(entry: Binding, event: PerceptionRuntimeEvent, confirm?: () => void, terminalWatch?: Binding["watch"]) {
    if (!this.entries.has(entry.id)) return;
    const blocking = event.priority === "P0" || event.priority === "P1" || event.requiresAck === true;
    if (blocking) {
      this.unpin(entry);
      entry.backgroundSnapshot = undefined;
      entry.anomaly = true;
      entry.needsFresh = true;
      entry.blockingWrites++;
      entry.execution.invalidate();
      if (event.priority === "P0") this.authority.takeover(entry.grant.controlDomain, entry.grant.authorityEpoch);
    }
    const input: NewPerceptionEvent = {
      type: event.type === "VERIFIED" && !confirm ? "COMPLETION_CANDIDATE" : event.type,
      priority: event.priority, requiresAck: blocking, observedAt: this.now(),
      ...(id(event.actionId) && { actionId: event.actionId }),
      sourceGeneration: entry.grant.sourceGeneration,
      evidenceRefs: entry.grant.permissions.persist ? [...(event.evidenceRefs ?? [])] : [],
    };
    // Reserve the final slots for urgent messages. One outstanding database
    // write per binding keeps a slow provider from building a promise chain.
    const limit = blocking ? 128 : 96;
    if (entry.queue.length >= limit || !id(input.type) || input.evidenceRefs.length > 64 || !input.evidenceRefs.every(id)) {
      if (!entry.failure && entry.queue.length < 128) {
        entry.blockingWrites++;
        entry.queue.unshift({ event: { ...input, type: "EVENT_GAP", priority: "P1", requiresAck: true, evidenceRefs: [] } });
      }
      this.failEvents(entry);
      if (blocking) entry.blockingWrites--;
    } else {
      const position = entry.queue.findIndex(({ event: other }) => (blocking && !other.requiresAck) ||
        blocking === other.requiresAck && input.priority < other.priority);
      entry.queue.splice(position < 0 ? entry.queue.length : position, 0, { event: input, confirm, terminalWatch });
    }
    if (entry.draining) return;
    entry.draining = true;
    entry.pending = Promise.resolve().then(async () => {
      let finishCompletion: ((success: boolean) => void) | undefined;
      while (entry.queue.length) {
        const { event: next, confirm, terminalWatch } = entry.queue.shift()!;
        try {
          if (confirm && (await this.options.events!.hasBlockingEvents(entry.subscription) ||
            entry.blockingWrites !== 1 || entry.failure || !this.entries.has(entry.id))) continue;
          const service = this.options.events!;
          if (confirm) finishCompletion = service.beginCompletion(entry.subscription);
          let saved = await service.append(entry.subscription, next);
          entry.cursor = Math.max(entry.cursor, saved.sequence);
          if (confirm) {
            if (!entry.failure && entry.blockingWrites === 1 && this.entries.has(entry.id) &&
                terminalWatch && entry.watch === terminalWatch) confirm();
            if (!terminalWatch?.sample.terminal || terminalWatch.sample.state !== "VERIFIED")
              saved = await service.demoteCompletion(saved);
          }
          if (terminalWatch && entry.watch === terminalWatch && terminalWatch.sample.terminal &&
            terminalWatch.sample.state === saved.type) terminalWatch.terminalThrough = saved.sequence;
          // Keep readers behind the fence until the overtaking blocker is visible.
          if (confirm && saved.type !== "VERIFIED" && entry.queue.some(item => item.event.requiresAck && !item.confirm))
            continue;
          finishCompletion?.(true);
          finishCompletion = undefined;
          if (entry.waiting) await this.options.wake?.event(entry.scope, entry.subscription, saved);
        } catch {
          finishCompletion?.(false);
          finishCompletion = undefined;
          this.failEvents(entry);
        } finally {
          if (next.requiresAck) entry.blockingWrites--;
        }
      }
      finishCompletion?.(false);
      entry.draining = false;
    });
  }

  private async open(scope: VerifiedExecutionScope, args: Args, active: Live,
    restore?: {sourceGeneration: string; grantDigest?: string; subscriptionId?: string}) {
    const { host, authorize, events } = this.options;
    requireValue(host && authorize && events, "PERCEPTION_DISABLED");
    const key = canonicalJson(scope);
    requireValue(!this.opening.has(key) && ![...this.entries.values()].some(e => matches(e.scope, scope)), "PERCEPTION_LEASE_EXISTS");
    this.opening.set(key, scope);
    const opening = () => this.opening.get(key) === scope;
    let session: PerceptionRuntimeSession | undefined;
    let entry: Binding | undefined;
    try {
      const initial = await authorize(scope);
      requireValue(initial && id(initial.sourceGeneration) && id(initial.isolationDomain) && id(initial.controlDomain) &&
        count(initial.authorityEpoch) && count(initial.taskRevision) && await active() === true && opening(), "PERCEPTION_DENIED");
      const grant: PerceptionRuntimeGrant = JSON.parse(canonicalJson(initial));
      requireValue(!restore || grant.sourceGeneration === restore.sourceGeneration &&
        (!restore.grantDigest || restore.grantDigest === digestBytes(canonicalBytes(grant))), "PERCEPTION_SOURCE_CHANGED");
      const leaseScope = {
        businessId: scope.businessSystemId, projectId: scope.projectId, agentId: scope.unitId,
        taskId: scope.unitRunId, runId: scope.runId, attemptId: String(scope.attempt), surfaceId: scope.surfaceId,
        sourceGeneration: grant.sourceGeneration, isolationDomain: grant.isolationDomain,
      };
      const manager = new PerceptionLeaseManager({
        clock: { now: () => new Date(this.now()), monotonic: () => this.now() / 1000,
          sleep: seconds => new Promise(resolve => setTimeout(resolve, seconds * 1000)) },
        authorize: async () => {
          const current = await authorize(scope);
          return current && canonicalJson(current) === canonicalJson(grant) && await active() === true ? grant : undefined;
        },
      });
      const lease = await manager.start({
        scope: leaseScope, mode: args.mode as PerceptionMode, purpose: args.purpose as string,
        focus: (args.focus ?? []) as string[], durationMs: args.durationMs as number | undefined,
      });
      requireValue(opening(), "PERCEPTION_REVOKED");
      const subscription = (await events.bind({ ...scope, attempt: String(scope.attempt), isolationDomain: grant.isolationDomain },
        grant.sourceGeneration, this.now())).subscriptionId;
      requireValue(!restore?.subscriptionId || subscription === restore.subscriptionId, "PERCEPTION_SOURCE_CHANGED");
      const page = await events.read(subscription, 0, 1);
      const initialCursor = page.acknowledgedThrough;
      requireValue(await active() === true && opening(), "PERCEPTION_REVOKED");
      session = await host.open(scope, grant.sourceGeneration, {
        leaseId: lease.leaseId, grant: structuredClone(grant), sharing: this.sharing,
      });
      requireValue(opening(), "PERCEPTION_REVOKED");
      const execution = new DesktopExecution({
        scope, grant, session, authority: this.authority, active: () => this.canAct(created),
        waitForObservation: async () => { await created.observing; },
        control: (signal, live) => ({
          ...this.control(created, signal, live),
          ...(grant.permissions.experience && grant.permissions.persist && this.options.experience?.checkpoint && {
            checkpoint: async (proof: unknown) => {
              // The host submits an index into its committed journal. The
              // experience service independently verifies the business result.
              if (signal.aborted || !await this.live(created) || created.failure || created.blockingWrites) return;
              try { await this.options.experience!.checkpoint!(scope, proof); }
              catch { this.publish(created, { type: "experience_unavailable", priority: "P3" }); }
            },
          }),
        }),
      });
      // All sources of an attempt debit one ledger, even across lease restarts.
      const sharedBudgetScope = attemptScope(scope);
      const sharedBudgetKey = budgetKey(scope);
      const budget = this.budgets.get(sharedBudgetKey)?.ledger ?? new PerceptionBudgetLedger(grant.budget, this.now);
      budget.restrictBudget(grant.budget);
      const decisionId = this.budgets.get(sharedBudgetKey)?.decisionId ?? "initial";
      budget.beginDecision(decisionId);
      manager.beginDecision(lease.leaseId, decisionId);
      this.budgets.set(sharedBudgetKey, { scope: sharedBudgetScope, ledger: budget, decisionId });
      const created: Binding = {
        scope, active, grant, leaseScope, manager, budget, decisionId, session, id: lease.leaseId, subscription, execution,
        written: new Set(), canvasVersion: 0, contextVersion: 0,
        harness: createPerceptionHarnessScheduler({
          store: events, sourceGeneration: grant.sourceGeneration, subscriptionId: subscription,
          contextMaxTokens: grant.budget.maxNewTokensPerDecision,
          injectContext: this.options.contextInjection !== false,
          clock: this.now,
          initialCursor, usageRecorder: this.tracing?.recorder(scope) ?? this.options.trace?.(scope),
          onEvent: this.options.onEvent ? event => this.options.onEvent!(scope, event) : undefined,
        }),
        controller: new AbortController(), sampling: false, anomaly: false, needsFresh: page.blocked || page.acknowledgedThrough > 0,
        stable: 0, cursor: page.highWatermark,
        images: new PerceptionImageDelivery(), pending: Promise.resolve(), queue: [], draining: false, blockingWrites: 0, failure: false,
      };
      entry = created;
      this.entries.set(lease.leaseId, created);
      created.unsubscribe = session.onEvent?.(event => this.publish(created, event));
      requireValue(await this.live(created), "PERCEPTION_REVOKED");
      this.schedule(created);
      return created;
    } catch (error) {
      if (entry) this.dispose(entry);
      else if (session) await session.close().catch(() => {});
      throw error;
    } finally {
      if (opening()) this.opening.delete(key);
    }
  }

  private schedule(entry: Binding) {
    clearTimeout(entry.timer);
    clearTimeout(entry.expiry);
    clearTimeout(entry.watchDeadline);
    if (!this.entries.has(entry.id)) return;
    const lease = entry.manager.status(entry.id)!;
    if (lease.status === "expired") return this.dispose(entry);
    const expire = () => {
      if (!this.entries.has(entry.id)) return;
      const left = lease.expiresAt - this.now();
      if (left > 0) entry.expiry = timer(left, expire);
      else this.dispose(entry);
    };
    entry.expiry = timer(lease.expiresAt - this.now(), expire);
    if (entry.watch && !entry.watch.sample.terminal && lease.status === "active") {
      const due = entry.watch.sample.startedAt + entry.watch.request.timeoutMs;
      const timeout = () => {
        if (!this.entries.has(entry.id) || entry.watch?.sample.terminal) return;
        const left = due - this.now();
        if (left > 0) entry.watchDeadline = timer(left, timeout);
        else this.sampleWatch(entry);
      };
      entry.watchDeadline = timer(due - this.now(), timeout);
    }
    if (entry.pinnedDecision || entry.sampling || entry.failure || (lease.mode === "watch" && entry.watch?.sample.terminal)) return;
    const { intervalMs } = this.scheduler.plan(lease, { stableFrames: entry.stable, changed: !entry.stable,
      anomaly: entry.anomaly && !entry.execution.running });
    if (intervalMs === null) return;
    entry.timer = timer(intervalMs, () => {
      entry.sampling = true;
      const previous = entry.controller;
      void this.observe(entry, {}, true).catch(error => {
        if (previous.signal.aborted || !this.entries.has(entry.id)) return;
        entry.backgroundSnapshot = undefined;
        entry.correction = undefined;
        this.sampleWatch(entry, { observationAvailable: false });
        if (error instanceof FactoryError && error.code === "PERCEPTION_BUDGET") {
          entry.manager.pause(entry.id);
          this.reset(entry);
          this.publish(entry, { type: "budget_exhausted", priority: "P2", requiresAck: true });
        }
      }).finally(() => {
        entry.sampling = false;
        this.schedule(entry);
      });
    });
  }

  private sampleWatch(entry: Binding, observation?: Omit<PerceptionWatchObservation, "observedAt">, allowVerification = false) {
    const watch = entry.watch;
    if (!watch || watch.sample.terminal) return;
    const previous = watch.sample;
    const sample = samplePerceptionWatch(previous, { ...observation, observedAt: this.now() }, watch.request);
    if (sample.state === "VERIFIED") {
      // A positive frame is provisional until the event store is clear and
      // our own acknowledgement-required completion has been persisted.
      const candidate: PerceptionWatchSnapshot = { ...sample, state: "COMPLETION_CANDIDATE",
        terminal: false, reason: "awaiting_reliable_completion" };
      watch.sample = candidate;
      if (allowVerification && !entry.failure && !entry.blockingWrites) {
        this.publish(entry, { type: "VERIFIED", priority: "P2", requiresAck: true, evidenceRefs: sample.evidenceRefs }, () => {
          if (entry.watch !== watch || watch.sample !== candidate || entry.controller.signal.aborted) return;
          watch.sample = sample;
          clearTimeout(entry.watchDeadline);
          clearTimeout(entry.timer);
        }, watch);
        return entry.pending;
      }
      return;
    }
    watch.sample = sample;
    if (sample.terminal) {
      clearTimeout(entry.watchDeadline);
      clearTimeout(entry.timer);
    }
    if (sample.state !== previous.state && (sample.notify || sample.terminal ||
      ["OBSERVATION_LOST", "STALLED", "TARGET_CLOSED", "COMPLETION_CANDIDATE"].includes(sample.state))) {
      const urgent = sample.terminal || sample.state === "OBSERVATION_LOST" ||
        (sample.state === "STALLED" && (!watch.request.notify || sample.notify));
      const priority = sample.state === "FAILED" ? "P1" : urgent ? "P2" : "P3";
      this.publish(entry, { type: sample.state, priority, requiresAck: urgent, evidenceRefs: sample.evidenceRefs },
        undefined, sample.terminal ? watch : undefined);
    }
  }

  private async correct(entry: Binding, args: Args, decisionId: string): Promise<Args> {
    const { session, manager, grant, execution, scope } = entry;
    manager.assert(entry.id, entry.leaseScope, "annotate");
    requireValue(scope.kind === "desktop" && session.correct, "PERCEPTION_CORRECTION_UNSUPPORTED");
    requireValue(!execution.running && !entry.correcting, "EXECUTION_CONTROL_BUSY");
    const shown = entry.correction;
    const { frame, structureRevision, change } = args as { frame: number; structureRevision: number; change: Args };
    const relation = change.op === "relate" || change.op === "unrelate";
    if (relation) {
      manager.assert(entry.id, entry.leaseScope, "pixels");
      if (change.op === "relate") {
        requireValue(entry.canvas?.width && entry.canvas.height);
        validateTopology(change, entry.canvas.width, entry.canvas.height);
      }
    }
    const prior = (change.op === "revoke" ? change.revision : change.replace) as number | undefined;
    const stale = "PERCEPTION_CORRECTION_STALE";
    requireValue(shown && shown.frame === frame && shown.revision === structureRevision &&
      (prior === undefined || shown.prior.has(prior)), stale);
    for (const ref of [change.target, change.parent]) if (ref != null) requireValue(shown.refs.has(String(ref)), stale);
    const controller = entry.controller;
    const fresh = () => !entry.needsFresh && entry.correction === shown && entry.frame === frame &&
      entry.structure === structureRevision && shown.decisionRevision === execution.decisionRevision;
    requireValue(fresh(), stale);
    this.unpin(entry);
    entry.correcting = true;
    try {
      return await this.scheduler.run({
        leaseId: entry.id, priority: "revalidate", timeoutMs: 10_000, signal: controller.signal,
        memoryBytes: grant.memoryBytes, gpuBytes: grant.gpuBytes, budget: grant.budget,
      }, async (_remaining, cancel) => {
        requireValue(fresh(), stale);
        let revision = execution.decisionRevision;
        const ready = () => !cancel.aborted && !controller.signal.aborted && !entry.failure && !entry.blockingWrites &&
          entry.decisionId === decisionId && !execution.running && execution.decisionRevision === revision;
        const active = async () => ready() && await this.live(entry) &&
          !await this.options.events!.hasBlockingEvents(entry.subscription) && ready();
        const permit = await this.authority.reserveCorrection(scope, grant, active);
        try {
          requireValue(await permit.active() && fresh(), stale);
          // Reserve the full bounded receipt before authorizing a native edit.
          // A rejected or ambiguous write never restores old input decisions.
          const usage = { newTokens: relation ? 192 : estimatePerceptionTokens({ status: "ok", structureRevision: 0x7fffffff }) };
          requireValue(entry.budget.charge(usage, decisionId) && manager.charge(entry.id, usage, decisionId), "PERCEPTION_BUDGET");
          const signal = AbortSignal.any([controller.signal, cancel, permit.signal]);
          const control = this.control(entry, signal, permit.active);
          if (!session.metered) requireValue(control.charge!("capture"), "PERCEPTION_BUDGET");
          execution.invalidate();
          revision = execution.decisionRevision;
          entry.correction = undefined;
          entry.backgroundSnapshot = undefined;
          entry.contextVersion++;
          entry.needsFresh = true;
          entry.images.clear();
          const result = await session.correct!({ frame, structureRevision, change }, control);
          requireValue(await permit.active(), "PERCEPTION_REVOKED");
          if (result.status === "stale" || result.status === "source_changed") throw new FactoryError(stale, "请重新观察当前页面");
          if (relation) {
            requireValue(result.status === "ok", "PERCEPTION_CORRECTION_FAILED");
            const receipt = relationReceipt(result.relation, change);
            const changesWorld = session.relationVersion === 2 && (receipt.storage !== "none" || receipt.state === "revoked");
            requireValue(result.structureRevision === structureRevision + Number(changesWorld) &&
              result.structureRevision <= 0x7fffffff, "PERCEPTION_CORRECTION_FAILED");
            if (receipt.storage === "project") requireValue(grant.permissions.experience && grant.permissions.persist, "PERCEPTION_CORRECTION_FAILED");
            return { status: "ok", structureRevision: result.structureRevision, relation: receipt };
          }
          requireValue(result.status === "ok" && count(result.structureRevision) &&
            result.structureRevision > structureRevision && result.structureRevision <= 0x7fffffff, "PERCEPTION_CORRECTION_FAILED");
          if (prior !== undefined) entry.written.delete(prior);
          if (change.op !== "revoke") entry.written.add(result.structureRevision);
          return { status: "ok", structureRevision: result.structureRevision };
        } finally { permit.release(); }
      });
    } finally { entry.correcting = false; }
  }

  /** The desktop driver can replace its coordinate system without rotating
   * the outer lease. Fence the old canvas even if presentation later fails. */
  private checkCanvas(entry: Binding, snapshot: PerceptionRuntimeSnapshot) {
    if (entry.scope.kind !== "desktop") return;
    const { value } = snapshot;
    const page = value.page as Args;
    const canvas = { ...entry.canvas };
    let changed = false;
    for (const key of ["width", "height", "epoch"] as const) {
      const value = page[key];
      if (value === undefined) continue;
      requireValue(count(value) && (key === "epoch" || value > 0), "PERCEPTION_INVALID_SNAPSHOT");
      if (canvas[key] !== undefined && canvas[key] !== value) changed = true;
      canvas[key] = value;
    }
    entry.canvas = canvas;
    if (!changed && !snapshot.continuityGap && !value.continuityGap && value.baseline !== "reset") return;
    entry.canvasVersion++;
    entry.pendingBaseline = true;
    entry.needsFresh = true;
    entry.execution.invalidate();
    entry.images.clear();
    entry.correction = entry.baselineRefs = undefined;
    if (changed) {
      let ceiling = entry.structure ?? 0;
      for (const revision of entry.written) ceiling = Math.max(ceiling, revision);
      entry.migration = entry.written.size ? { previous: new Set(entry.written), ceiling } : undefined;
    }
    entry.written.clear();
    entry.delivered = entry.deliveredRevision = entry.deliveredCaptureSequence = undefined;
    entry.frame = entry.structure = undefined;
    entry.stable = 0;
  }

  private receiveMigrations(entry: Binding, snapshot: PerceptionRuntimeSnapshot, tail: string, full: boolean) {
    const migration = entry.migration;
    const { page, migratedRevisions } = snapshot.value;
    const { active } = page as Args;
    if (!migration || !migratedRevisions?.length || !Array.isArray(active)) return;
    const visible = new Set<number>();
    if (full) {
      for (const revision of active) if (count(revision)) visible.add(revision);
    } else if (tail) {
      for (const change of JSON.parse(tail).changes) {
        if (Array.isArray(change.sources)) for (const revision of change.sources) visible.add(revision);
      }
    }
    for (const { from, to } of migratedRevisions) {
      // A copied label or an active number alone cannot transfer edit rights.
      if (count(to) && to > migration.ceiling && to <= snapshot.structureRevision && active.includes(to) &&
          visible.has(to) && migration.previous.delete(from)) entry.written.add(to);
    }
    if (!migration.previous.size) entry.migration = undefined;
  }

  private async observe(entry: Binding, args: Args, background = false,
    deferDelivery?: (publish: () => void) => void): Promise<Args> {
    const { manager, grant } = entry;
    const decisionId = entry.decisionId;
    const lease = manager.status(entry.id)!;
    if (entry.execution.running || entry.correcting) return { status: "busy" };
    const plan = this.scheduler.plan(lease, { foreground: !background, changed: !background || !entry.stable, stableFrames: entry.stable,
      anomaly: entry.anomaly, unknown: entry.frame === undefined, deadlineMs: args.timeoutMs as number | undefined });
    requireValue(plan.intervalMs !== null, "PERCEPTION_BUDGET");
    const image = args.image as PerceptionImageRequest | undefined;
    if (image?.relevant && image.level) requireValue(grant.permissions.pixels && this.options.images, "PERCEPTION_PIXELS_DENIED");
    const request: Args = { consistency: args.consistency ?? "fresh" };
    for (const field of ["freshness","actionId","require","targetId"]) if (args[field] !== undefined) request[field] = args[field];
    const signal = entry.controller.signal;
    const timeoutMs = Math.min(Number(args.timeoutMs ?? 10_000), lease.expiresAt - this.now());
    requireValue(timeoutMs > 0, "PERCEPTION_REVOKED");
    return this.scheduler.run({
      leaseId: entry.id, priority: args.actionId ? "verify" : plan.priority,
      timeoutMs, memoryBytes: grant.memoryBytes, gpuBytes: grant.gpuBytes, budget: lease.budget, signal,
    }, async (remaining, cancel) => {
      const active = async () => !cancel.aborted && !signal.aborted && await this.live(entry) && !cancel.aborted && !signal.aborted;
      requireValue(await active(), "PERCEPTION_REVOKED");
      if (entry.execution.running || entry.correcting) return { status: "busy" };
      if (entry.needsFresh && request.consistency === "afterAction") return { status: "unknown_action" };
      entry.anomaly = false;
      requireValue(manager.charge(entry.id, { gpuMemoryBytes: grant.gpuBytes, retainedEvidenceBytes: grant.memoryBytes }), "PERCEPTION_BUDGET");
      const experts = this.scheduler.claimExperts(entry.id, entry.frame ?? 0, plan.experts);
      let commit: ((refs?: readonly string[]) => void) | undefined;
      let confirmCorrection: ((refs: readonly string[]) => void) | undefined;
      const control = {
        ...this.control(entry, cancel, active), experts, focus: plan.focus, global: plan.global,
        background, forceCapture: entry.needsFresh, previousFrame: entry.delivered, previousRevision: entry.deliveredRevision,
        previousCaptureSequence: entry.deliveredCaptureSequence,
        includePage: args.includePage === true,
        includeChanges: background && this.options.contextInjection !== false,
        deferCorrection: (issue: (refs: readonly string[]) => void) => { confirmCorrection = issue; },
        deferIssuance: (issue: (refs?: readonly string[]) => void) => { commit = issue; },
        shareable: background && ["continuous", "watch"].includes(lease.mode) && grant.sharingPolicy === "capture",
        watch: entry.watch?.request,
      };
      const revision = entry.execution.decisionRevision;
      const acknowledged = entry.harness.cursor;
      if (!entry.session.metered) {
        requireValue(control.charge!("capture") && (!plan.inference || control.charge!("inference")), "PERCEPTION_BUDGET");
      }
      // Any new foreground capture can invalidate the native pixel handle,
      // even if the requested expansion or budget check later fails.
      if (!background) entry.backgroundSnapshot = undefined;
      const read = entry.session.observe({ ...request, timeoutMs: Math.ceil(remaining()) }, control);
      entry.observing = read.then(() => {}, () => {});
      const result = await read;
      if (result.status === "ok" && result.snapshot) this.checkCanvas(entry, result.snapshot);
      requireValue(await active(), "PERCEPTION_REVOKED");
      if (result.status === "busy") return { status: "busy" };
      const snapshot = result.snapshot;
      if (result.status !== "ok" || !snapshot) {
        entry.backgroundSnapshot = undefined;
        entry.correction = undefined;
        this.sampleWatch(entry, { observationAvailable: false });
        if (result.status === "revoked" || result.status === "source_changed") this.dispose(entry);
        return { status: result.status };
      }
      const { value, freshness, structureRevision } = snapshot;
      const { decision, page, scope } = value;
      const canvasVersion = entry.canvasVersion;
      const reset = entry.pendingBaseline === true;
      const latestBlocked = entry.needsFresh && request.consistency === "latest";
      const basis = decision as Args;
      const owner = scope as Args;
      requireValue(snapshot.sourceGeneration === grant.sourceGeneration && basis.surfaceGeneration === grant.sourceGeneration &&
        basis.taskRevision === grant.taskRevision && basis.authorityEpoch === grant.authorityEpoch &&
        basis.eventCursor === control.eventCursor && owner.leaseId === entry.id && owner.surfaceId === lease.surfaceId &&
        owner.agentId === lease.agentId && owner.taskId === lease.taskId && id(owner.scopeId), "PERCEPTION_SOURCE_CHANGED");
      const frame = (page as Args).frame;
      requireValue(count(frame) && count(structureRevision) && count(snapshot.observationSeq) && count(snapshot.captureSequence), "PERCEPTION_INVALID_SNAPSHOT");
      if (entry.correction && (entry.correction.frame !== frame || entry.correction.revision !== structureRevision ||
        snapshot.pendingChanges || snapshot.continuityGap || value.continuityGap)) entry.correction = undefined;
      entry.stable = entry.structure === structureRevision ? entry.stable + 1 : 0;
      entry.structure = structureRevision;
      entry.frame = frame;
      if (reset && request.consistency === "afterAction") return { status: "unknown_action" };
      if (entry.watch && control.watch === entry.watch.request) {
        await this.sampleWatch(entry, value.watch, !reset && request.consistency !== "latest" &&
          !snapshot.continuityGap && !snapshot.pendingChanges && entry.execution.decisionRevision === revision &&
          acknowledged === entry.harness.cursor);
        requireValue(await active(), "PERCEPTION_REVOKED");
      }
      if (background) {
        // Retain a bounded, immutable projection only. This cannot publish a
        // decision, issue references, or advance the foreground delta baseline.
        entry.backgroundSnapshot = undefined;
        if (this.options.contextInjection !== false && entry.execution.decisionRevision === revision &&
            canvasVersion === entry.canvasVersion && !entry.failure && !entry.blockingWrites) {
          const ageMs = Number((freshness as Args).structureAgeMs ?? 0);
          requireValue(Number.isFinite(ageMs) && ageMs >= 0, "PERCEPTION_INVALID_SNAPSHOT");
          const summaryInput = {
            frame, previous: entry.delivered, structure: page, changes: value.changes,
            revision: structureRevision, previousRevision: entry.deliveredRevision,
            revisionChanged: value.revisionChanged, baseline: value.baseline,
            continuityGap: reset || snapshot.continuityGap || value.continuityGap,
            unchangedObjects: value.unchangedObjects, ageMs, includeObservation: true,
            maxTokens: lease.budget.maxNewTokensPerDecision,
          };
          // Keep just the most recent sample. Projection and media setup are
          // lazy so discarded samples never pay prompt serialization costs.
          let summary: PerceptionSummary | undefined;
          let rows: ReturnType<typeof perceptionRows>;
          let imageHost: PerceptionImageHost<unknown> | undefined;
          const media = !reset && !snapshot.pendingChanges && !snapshot.continuityGap && !value.continuityGap
            ? () => this.backgroundImageHost(entry, snapshot) : undefined;
          const visible = (page as Args).active;
          entry.backgroundSnapshot = {
            sceneChanged: value.baseline === "reset" || (Array.isArray(value.changes) && value.changes.length >= 8 &&
              value.changes.length >= Number(value.unchangedObjects ?? 0)),
            ...(media && entry.scope.kind === "desktop" && grant.permissions.pixels && entry.session.resolveRelations && {
              resolveRelations: (control: PerceptionRuntimeControl) => entry.session.resolveRelations!(snapshot, control),
              ...(entry.session.currentRelations && {
                currentRelations: (control: PerceptionRuntimeControl) => entry.session.currentRelations!(snapshot, control),
              }),
            }),
            get summary() { return summary ??= buildPerceptionContext(summaryInput); },
            get rows() {
              return rows ??= perceptionRows(page, frame, structureRevision,
                Math.min(16_384, Math.floor(lease.budget.maxNewTokensPerDecision * 0.55)));
            },
            get imageHost() { return imageHost ??= media?.(); },
            confirmCorrection, prior: new Set(Array.isArray(visible) ? visible.filter(n => entry.written.has(n)) : []),
            frame, structureRevision, captureSequence: snapshot.captureSequence,
            observationSeq: snapshot.observationSeq, receivedAt: this.now(), ageMs, signal,
            canvasVersion, decisionRevision: revision, previous: entry.delivered,
            previousRevision: entry.deliveredRevision, previousCaptureSequence: entry.deliveredCaptureSequence,
            pendingChanges: snapshot.pendingChanges === true,
          };
        }
        return { status: result.status };
      }
      const events = await this.options.events!.read(entry.subscription, entry.harness.cursor, 32);
      requireValue(await active(), "PERCEPTION_REVOKED");
      const context = {
        page: args.includePage ? page : undefined, frame, previous: entry.delivered, changes: value.changes, ageMs: Number((freshness as Args).structureAgeMs ?? 0),
        structure: page, revision: structureRevision, previousRevision: entry.deliveredRevision,
        baseline: value.baseline, unchangedObjects: value.unchangedObjects, revisionChanged: value.revisionChanged,
        continuityGap: reset || snapshot.continuityGap || value.continuityGap,
        maxTokens: lease.budget.maxNewTokensPerDecision,
      };
      // These IDs are hints only. Keep the structural delta intact, and never
      // advance the event consumer for a hint, including a blocking one.
      const hints = [...events.events].sort((a, b) => Number(b.requiresAck) - Number(a.requiresAck)).slice(0, 3);
      let summary = buildPerceptionContext(context);
      const baselineRefs = deliveredPerceptionRefs(summary);
      let included = 0;
      for (let n = 1; n <= hints.length; n++) {
        const next = buildPerceptionContext({ ...context, pendingEvents: hints.slice(0, n).map(e => e.eventId) });
        const refs = deliveredPerceptionRefs(next);
        if (next.overBudget || next.omitted > summary.omitted || baselineRefs.some(ref => !refs.includes(ref))) break;
        summary = next;
        included = n;
      }
      const pendingEventsOmitted = included < events.events.length || events.highWatermark > events.lastSequence || !!events.gap;
      requireValue(!summary.overBudget, "PERCEPTION_BUDGET");
      const response: Args = {
        leaseId: entry.id, status: result.status, ...(args.includePage === true && { page }), decision, scope, freshness,
        ...(args.perception !== undefined && { capabilities: entry.execution.capabilities }),
        summary: { ...summary, frame, ...(pendingEventsOmitted && { pendingEventsOmitted: true }),
          objectCount: Array.isArray((page as Args).objects) ? (page as { objects: unknown[] }).objects.length : 0 }, frameId: snapshot.frameId,
        observationSeq: snapshot.observationSeq, sourceSequence: snapshot.sourceSequence ?? null, captureSequence: snapshot.captureSequence,
        sourceGeneration: snapshot.sourceGeneration, structureRevision,
        blocked: reset || latestBlocked || events.blocked || entry.failure || !!entry.blockingWrites,
      };
      for (const key of ["continuityGap","reusedStructure","pendingChanges"] as const) if (snapshot[key] !== undefined) response[key] = snapshot[key];
      if (reset) response.continuityGap = true;
      if (!reset && !latestBlocked && result.evidence) response.evidence = result.evidence;
      if (!reset && !latestBlocked && image?.relevant && image.level) {
        for (const { ref } of image.regions ?? []) {
          if (entry.scope.kind !== "desktop" || !ref.startsWith("r_6_")) continue;
          const rows = (page as Args).objects;
          requireValue(ref.startsWith(`r_6_${frame}_${structureRevision}_`) && Array.isArray(rows) &&
            rows.some(row => row?.ref === ref && row.source === "vision" && row.can_act === false), "PERCEPTION_PIXELS_DENIED");
        }
        const host = this.options.images!(entry.scope, snapshot);
        requireValue(host && host.leaseId === entry.id && host.scopeId === owner.scopeId && host.sourceGeneration === grant.sourceGeneration &&
          host.frame === frame && host.structureVersion === structureRevision &&
          (entry.canvas?.width === undefined || host.width === entry.canvas.width) &&
          (entry.canvas?.height === undefined || host.height === entry.canvas.height), "PERCEPTION_PIXELS_DENIED");
        const delivered = entry.images.deliver(image, {
          ...host, authorized: (box, ref) => !cancel.aborted && manager.assert(entry.id, entry.leaseScope, "pixels") && host.authorized(box, ref),
          charge: usage => entry.budget.charge(usage, decisionId) && manager.charge(entry.id, usage, decisionId) && host.charge(usage),
        });
        if (delivered) response.image = delivered;
      }
      if (value.relations?.length && request.consistency === "fresh" && entry.scope.kind === "desktop" &&
          grant.permissions.pixels && !response.blocked && !snapshot.pendingChanges && !snapshot.continuityGap &&
          !value.continuityGap && entry.execution.decisionRevision === revision && acknowledged === entry.harness.cursor) {
        const relations = checkedRelations(entry, value.relations);
        // Optional annotations may never crowd out the observation itself.
        const ceiling = Math.min(lease.budget.maxNewTokensPerDecision, entry.budget.budget.maxNewTokensPerDecision);
        if (estimatePerceptionTokens({ ...response, relations }) <= ceiling - entry.budget.snapshot().decisionTokens)
          response.relations = relations;
      }
      requireValue(entry.budget.charge({ newTokens: estimatePerceptionTokens(response) }, decisionId) &&
        manager.charge(entry.id, { newTokens: estimatePerceptionTokens(response) }, decisionId), "PERCEPTION_BUDGET");
      if (entry.execution.decisionRevision !== revision ||
        (entry.needsFresh && (request.consistency === "latest" || acknowledged !== entry.harness.cursor))) response.blocked = true;
      deferDelivery?.(() => {
        requireValue(!signal.aborted && !cancel.aborted && this.entries.has(entry.id) &&
          canvasVersion === entry.canvasVersion && entry.decisionId === decisionId &&
          entry.manager.status(entry.id)?.status === "active", "PERCEPTION_REVOKED");
        const publish = !response.blocked && !snapshot.continuityGap && !value.continuityGap && !snapshot.pendingChanges &&
          entry.execution.decisionRevision === revision && !entry.correcting && !entry.execution.running;
        if (!publish || entry.failure || entry.blockingWrites || acknowledged !== entry.harness.cursor) delete response.relations;
        if (publish || reset) {
          const previous = entry.correction;
          const { objects, active, suspended } = page as Args;
          const available = new Set<string>();
          if (Array.isArray(objects)) for (const row of objects) {
            if (row?.source === "vision" && row.can_act === false && id(row.ref) &&
              row.ref.startsWith(`r_6_${frame}_${structureRevision}_`) &&
              /^r_6_[1-9]\d*_\d+_(?:0_[1-9]\d*|1_[1-9]\d*_(?:[0-9]|1[0-5]))$/.test(row.ref)) available.add(row.ref);
          }
          const refs = new Set(args.includePage ? available : deliveredPerceptionRefs(summary).filter(ref => available.has(ref)));
          if (previous?.frame === frame && previous.revision === structureRevision && previous.decisionRevision === revision) {
            for (const ref of previous.refs) if (available.has(ref)) refs.add(ref);
          }
          // The reset view is read-only. Its actually displayed references
          // become eligible only after a fresh cut confirms the same rows.
          this.receiveMigrations(entry, snapshot, summary.tail, args.includePage === true);
          if (reset) {
            entry.pendingBaseline = false;
            entry.baselineRefs = { frame, revision: structureRevision, refs };
          } else {
            if (entry.baselineRefs?.frame === frame && entry.baselineRefs.revision === structureRevision) {
              for (const ref of entry.baselineRefs.refs) if (available.has(ref)) refs.add(ref);
            }
            entry.baselineRefs = undefined;
            commit?.([...refs]);
            entry.needsFresh = false;
            entry.execution.publish(scope, decision);
            if (entry.grant.permissions.annotate && entry.session.correct && entry.scope.kind === "desktop") {
              const prior = new Set<number>();
              for (const revisions of [active, suspended]) if (Array.isArray(revisions)) {
                for (const n of revisions) if (entry.written.has(n)) prior.add(n);
              }
              entry.correction = { frame, revision: structureRevision, decisionRevision: revision, refs, prior };
            }
          }
        }
        entry.delivered = frame;
        entry.deliveredRevision = structureRevision;
        entry.deliveredCaptureSequence = snapshot.captureSequence;
        entry.backgroundSnapshot = undefined;
        this.scheduler.mark(entry.id, "delivery");
      });
      return response;
    });
  }

  async beforeTurn(scope: PerceptionRuntimeScope): Promise<PerceptionWakeBoundary[]> {
    const batches: PerceptionWakeBoundary[] = [];
    for (const entry of this.entries.values()) {
      if (!matches(entry.scope, scope) || !await this.live(entry, true)) continue;
      await entry.pending;
      const batch = await entry.harness.beforeTurn();
      await this.finishWake(entry);
      requireValue(await this.live(entry, true), "PERCEPTION_REVOKED");
      const body: Args = batch.contextTail ? JSON.parse(batch.contextTail) : {};
      const background = this.backgroundContext(entry);
      if (background?.tail) body.observation = JSON.parse(background.tail);
      const contextTail = Object.keys(body).length ? JSON.stringify({
        leaseId: entry.id, surfaceId: entry.scope.surfaceId, kind: entry.scope.kind, ...body,
      }) : undefined;
      batches.push({ ...batch, leaseId: entry.id, eventCursor: entry.cursor, contextVersion: entry.contextVersion, contextTail,
        ...(background?.overBudget && { contextOverBudget: true }),
        ...(entry.failure && { inputBlocked: true, nextTurnWake: true }),
      });
    }
    return batches;
  }

  private compactEvidence(entry: Binding, cached: NonNullable<Binding["backgroundSnapshot"]>) {
    const policy = this.options.contextImagePolicy ?? (entry.session.relationVersion === 2 ? "adaptive" : "paired");
    const seen = entry.lastImage;
    return policy === "adaptive" && seen && seen.canvas === entry.canvasVersion &&
      seen.revision === cached.structureRevision && seen.skipped < 7 && !entry.anomaly &&
      (!cached.sceneChanged || cached.frame === seen.frame) &&
      !cached.resolved?.relations.some(row => row.state === "ambiguous" ||
        row.state === "unverified_slot" || row.instance === "ambiguous");
  }

  private backgroundContext(entry: Binding): Pick<PerceptionSummary, "tail" | "overBudget"> | undefined {
    const cached = entry.backgroundSnapshot;
    const lease = entry.manager.status(entry.id);
    if (this.options.contextInjection === false || entry.sampling || !cached || !lease || lease.status !== "active" ||
        !["continuous", "watch", "interactive"].includes(lease.mode) || cached.signal.aborted ||
        cached.signal !== entry.controller.signal || cached.canvasVersion !== entry.canvasVersion ||
        cached.decisionRevision !== entry.execution.decisionRevision || entry.execution.running || entry.correcting ||
        entry.failure || entry.blockingWrites || entry.needsFresh || cached.previous !== entry.delivered ||
        cached.previousRevision !== entry.deliveredRevision || cached.previousCaptureSequence !== entry.deliveredCaptureSequence) return;
    if (cached.summary.overBudget || !cached.summary.tail) return { tail: "", overBudget: true };
    return { overBudget: false, tail: JSON.stringify({
      ...JSON.parse(cached.summary.tail), ...(!this.compactEvidence(entry, cached) && cached.rows),
      ageMs: Math.ceil(cached.ageMs + Math.max(0, this.now() - cached.receivedAt)),
      structureRevision: cached.structureRevision, captureSequence: cached.captureSequence,
      observationSeq: cached.observationSeq, sourceGeneration: entry.grant.sourceGeneration,
      readOnly: true, ...(cached.pendingChanges && { pendingChanges: true }),
      ...(cached.imageHost && { pairedImageRead: {
        tool: "mcu.observe", frameSource: "continuous",
        arguments: { frameSource: "continuous", image: { relevant: true, level: 2 } },
      } }),
      ...(cached.summary.omitted && { omitted: cached.summary.omitted }),
    }) };
  }

  private confirmPair(entry: Binding, cached: NonNullable<Binding["backgroundSnapshot"]>, observation: Args) {
    if (!entry.grant.permissions.annotate || !entry.session.correct || entry.scope.kind !== "desktop" ||
        cached.pendingChanges || entry.needsFresh || entry.failure || entry.blockingWrites) return;
    const refs = deliveredPerceptionRefs({ ...cached.summary, tail: JSON.stringify(observation) });
    cached.confirmCorrection?.(refs);
    entry.correction = { frame: cached.frame, revision: cached.structureRevision,
      decisionRevision: cached.decisionRevision, refs: new Set(refs), prior: new Set(cached.prior) };
  }

  private async observeBackground(entry: Binding, args: Args, decisionId: string,
    deferDelivery: (publish: () => void) => void): Promise<Args> {
    const cached = entry.backgroundSnapshot;
    const lease = entry.manager.status(entry.id);
    requireValue(args.includePage !== true, "PERCEPTION_BACKGROUND_PAGE_UNAVAILABLE");
    requireValue(this.options.contextInjection !== false && entry.pinnedDecision === decisionId && cached && lease && lease.status === "active" &&
      ["continuous", "watch", "interactive"].includes(lease.mode) && !cached.signal.aborted &&
      cached.signal === entry.controller.signal && cached.canvasVersion === entry.canvasVersion &&
      cached.decisionRevision === entry.execution.decisionRevision && !entry.execution.running && !entry.correcting &&
      !entry.failure && !entry.blockingWrites && !entry.needsFresh &&
      cached.previous === entry.delivered && cached.previousRevision === entry.deliveredRevision &&
      cached.previousCaptureSequence === entry.deliveredCaptureSequence && entry.decisionId === decisionId,
    "PERCEPTION_BACKGROUND_UNAVAILABLE");
    if (cached.resolved?.decision === decisionId && cached.resolved.relations.length && cached.currentRelations) {
      const live = async () => entry.backgroundSnapshot === cached && entry.pinnedDecision === decisionId &&
        !cached.signal.aborted && entry.decisionId === decisionId && await this.live(entry);
      requireValue(await cached.currentRelations(this.control(entry, cached.signal, live)) && await live(),
        "PERCEPTION_BACKGROUND_UNAVAILABLE");
    }
    const ageMs = Math.ceil(cached.ageMs + Math.max(0, this.now() - cached.receivedAt));
    const observation = {
      ...JSON.parse(cached.summary.tail), ...cached.rows, ageMs,
      ...(cached.resolved?.decision === decisionId && cached.resolved.relations.length && {relations: cached.resolved.relations}),
      structureRevision: cached.structureRevision, captureSequence: cached.captureSequence,
      observationSeq: cached.observationSeq, sourceGeneration: entry.grant.sourceGeneration,
      readOnly: true, ...(cached.pendingChanges && { pendingChanges: true }),
      ...(cached.summary.omitted && { omitted: cached.summary.omitted }),
    };
    const response: Args = {
      leaseId: entry.id, status: "ok", frame: cached.frame, observation,
      captureSequence: cached.captureSequence, observationSeq: cached.observationSeq,
      structureRevision: cached.structureRevision, sourceGeneration: entry.grant.sourceGeneration,
      freshness: { structureAgeMs: ageMs }, blocked: false,
    };
    const image = args.image as PerceptionImageRequest | undefined;
    if (image?.relevant && image.level) {
      const source = cached.imageHost;
      requireValue(source && entry.grant.permissions.pixels && this.options.images, "PERCEPTION_PIXELS_DENIED");
      const manager = entry.manager;
      manager.assert(entry.id, entry.leaseScope, "pixels");
      const group = this.budgets.get(budgetKey(entry.scope));
      const charge = (usage: { visualTokens: number; images: number }) => {
        const budgetUsage = { visualTokens: usage.visualTokens, images: usage.images };
        if (this.entries.get(entry.id) !== entry || entry.backgroundSnapshot !== cached ||
            entry.decisionId !== decisionId || group?.decisionId !== decisionId || group.ledger !== entry.budget ||
            entry.manager.status(entry.id)?.status !== "active" || !entry.budget.canCharge(budgetUsage, decisionId) ||
            !manager.canCharge(entry.id, budgetUsage, decisionId) || !source.charge(budgetUsage)) return false;
        return entry.budget.charge(budgetUsage, decisionId) && manager.charge(entry.id, budgetUsage, decisionId);
      };
      const capture = entry.images.capturePng({
        ...source,
        authorized: (box, ref) => {
          if (this.entries.get(entry.id) !== entry || entry.backgroundSnapshot !== cached ||
              entry.decisionId !== decisionId || entry.manager.status(entry.id)?.status !== "active") return false;
          try { manager.assert(entry.id, entry.leaseScope, "pixels"); } catch { return false; }
          return source.authorized(box, ref);
        },
        charge,
      }, image);
      requireValue(capture && capture.metadata.leaseId === entry.id &&
        capture.metadata.sourceGeneration === entry.grant.sourceGeneration &&
        capture.metadata.frame === cached.frame && capture.metadata.structureVersion === cached.structureRevision,
      "PERCEPTION_PIXELS_DENIED");
      response.image = {
        metadata: { ...capture.metadata, captureSequence: cached.captureSequence,
          structureRevision: cached.structureRevision },
        attachment: Buffer.from(capture.png).toString("base64"), usage: capture.usage,
      };
      deferDelivery(() => {
        requireValue(this.entries.get(entry.id) === entry && entry.pinnedDecision === decisionId &&
          entry.backgroundSnapshot === cached && !cached.signal.aborted && entry.decisionId === decisionId &&
          entry.manager.status(entry.id)?.status === "active", "PERCEPTION_BACKGROUND_UNAVAILABLE");
        this.confirmPair(entry, cached, observation);
        entry.lastImage = { canvas: entry.canvasVersion, frame: cached.frame, revision: cached.structureRevision, skipped: 0 };
        this.unpin(entry);
      });
    }
    // Inline image bytes already debit the visual budget. Charge only the
    // metadata and structural evidence as text, never a base64 copy.
    const usage = { newTokens: estimatePerceptionTokens({ ...response,
      image: response.image && { ...(response.image as Args), attachment: undefined } }) };
    requireValue(entry.budget.canCharge(usage, decisionId) && entry.manager.canCharge(entry.id, usage, decisionId) &&
      entry.budget.charge(usage, decisionId) && entry.manager.charge(entry.id, usage, decisionId), "PERCEPTION_BUDGET");
    return response;
  }

  private backgroundImageHost(entry: Binding, snapshot: PerceptionRuntimeSnapshot): PerceptionImageHost<unknown> | undefined {
    if (!entry.grant.permissions.pixels || !this.options.images) return;
    let host;
    try { host = this.options.images(entry.scope, snapshot); }
    catch { return; }
    const { page, scope } = snapshot.value;
    const frame = (page as Args).frame;
    const owner = scope as Args;
    if (!host || host.leaseId !== entry.id || host.scopeId !== owner.scopeId ||
        host.sourceGeneration !== entry.grant.sourceGeneration || snapshot.sourceGeneration !== entry.grant.sourceGeneration ||
        host.frame !== frame || host.structureVersion !== snapshot.structureRevision ||
        entry.canvas?.width !== undefined && host.width !== entry.canvas.width ||
        entry.canvas?.height !== undefined && host.height !== entry.canvas.height) return;
    return host;
  }

  private contextImages(sources: readonly { entry: Binding; cached: NonNullable<Binding["backgroundSnapshot"]> }[],
    decisionId: string | undefined, attached: Set<Binding>): Promise<readonly HarnessContextImage[] | undefined> {
    return Promise.resolve().then(async () => {
      const images: HarnessContextImage[] = [];
      for (const { entry, cached } of sources.slice(0, 4)) {
        if (!await this.live(entry) || entry.pinnedDecision !== decisionId ||
            this.entries.get(entry.id) !== entry || entry.backgroundSnapshot !== cached || !cached.imageHost ||
            !entry.grant.permissions.pixels || cached.pendingChanges || cached.signal.aborted ||
            cached.signal !== entry.controller.signal || cached.canvasVersion !== entry.canvasVersion ||
            cached.decisionRevision !== entry.execution.decisionRevision || entry.execution.running || entry.correcting ||
            entry.failure || entry.blockingWrites || entry.needsFresh || entry.manager.status(entry.id)?.status !== "active") continue;
        const group = this.budgets.get(budgetKey(entry.scope));
        if (!decisionId || entry.decisionId !== decisionId || group?.decisionId !== decisionId) continue;
        const snapshot = cached;
        const source = cached.imageHost;
        const manager = entry.manager;
        const leaseScope = entry.leaseScope;
        const charge = (usage: { visualTokens: number; images: number }) => {
          if (this.entries.get(entry.id) !== entry || entry.backgroundSnapshot !== snapshot ||
              entry.decisionId !== decisionId || group.decisionId !== decisionId ||
              entry.manager.status(entry.id)?.status !== "active") return false;
          const budgetUsage = { visualTokens: usage.visualTokens, images: usage.images };
          // entry.budget is the attempt ledger also stored as group.ledger.
          // Charge it once, then debit the lease-specific manager ledger.
          if (!entry.budget.canCharge(budgetUsage, decisionId) || !manager.canCharge(entry.id, budgetUsage, decisionId) ||
              group.ledger !== entry.budget || !source.charge(budgetUsage)) return false;
          return entry.budget.charge(budgetUsage, decisionId) && manager.charge(entry.id, budgetUsage, decisionId);
        };
        let capture;
        try {
          manager.assert(entry.id, leaseScope, "pixels");
          capture = entry.images.capturePng({
            ...source,
            authorized: (box, ref) => {
              if (this.entries.get(entry.id) !== entry || entry.backgroundSnapshot !== snapshot ||
                  entry.decisionId !== decisionId || entry.manager.status(entry.id)?.status !== "active") return false;
              try { manager.assert(entry.id, leaseScope, "pixels"); } catch { return false; }
              return source.authorized(box, ref);
            },
            charge,
          }, { relevant: true, level: 2 });
        } catch {
          continue;
        }
        if (!capture || capture.metadata.leaseId !== entry.id || capture.metadata.sourceGeneration !== entry.grant.sourceGeneration ||
            capture.metadata.frame !== cached.frame || capture.metadata.structureVersion !== cached.structureRevision) continue;
        attached.add(entry);
        images.push({ leaseId: entry.id, mimeType: "image/png", data: Buffer.from(capture.png).toString("base64"),
          frame: cached.frame, captureSequence: cached.captureSequence, structureRevision: cached.structureRevision });
      }
      return images.length ? images : undefined;
    });
  }

  /** Select and charge the final serialized tail once, after beginTurn has
   * established the decision window shared with every subsequent tool read. */
  async contextTail(scope: PerceptionRuntimeScope, batches: readonly PerceptionWakeBoundary[], wake?: PerceptionRuntimeWake) {
    const budget = this.budgets.get(budgetKey(scope));
    const decisionId = budget?.decisionId;
    const delivery = {
      pending: batches.some(page => page.nextTurnWake) || !!wake,
      blocked: batches.some(page => page.inputBlocked),
      gap: batches.some(page => page.eventGap),
      contextOverBudget: batches.some(page => page.contextOverBudget),
    };
    const sourceEntries = new Map<string, Binding>();
    for (const page of batches) {
      const entry = page.leaseId && this.entries.get(page.leaseId);
      if (entry && matches(entry.scope, scope)) sourceEntries.set(entry.id, entry);
    }
    const wakeEntry = wake && this.entries.get(wake.leaseId);
    if (wakeEntry && matches(wakeEntry.scope, scope)) sourceEntries.set(wakeEntry.id, wakeEntry);
    const authorized = new Map(await Promise.all([...sourceEntries.values()].map(async entry =>
      [entry.id, await this.live(entry, true)] as const)));
    const sources: { entry: Binding; body: Args; observation?: unknown; cached?: Binding["backgroundSnapshot"] }[] = [];
    const eligible = (entry: Binding) => authorized.get(entry.id) && this.entries.get(entry.id) === entry &&
      ["active", "paused"].includes(entry.manager.status(entry.id)?.status ?? "");
    for (const page of batches) {
      if (!page.leaseId) continue;
      const entry = this.entries.get(page.leaseId);
      if (!entry || !matches(entry.scope, scope) || !eligible(entry)) {
        delivery.blocked = true;
        continue;
      }
      if (entry.failure || entry.blockingWrites || entry.needsFresh) delivery.blocked = true;
      if (entry.cursor !== page.eventCursor || entry.blockingWrites) {
        delivery.pending = true;
        delivery.blocked = true;
      }
      if (entry.contextVersion !== page.contextVersion) continue;
      if (this.options.contextInjection === false || entry.manager.status(entry.id)?.status !== "active") continue;
      const body: Args = page.contextTail ? JSON.parse(page.contextTail) : {};
      delete body.observation;
      const observation = this.backgroundContext(entry);
      if (observation?.overBudget) delivery.contextOverBudget = true;
      const cached = observation?.tail ? entry.backgroundSnapshot : undefined;
      sources.push({ entry, body: { ...body, leaseId: entry.id, surfaceId: entry.scope.surfaceId, kind: entry.scope.kind },
        ...(observation?.tail && { observation: JSON.parse(observation.tail), cached }),
      });
    }
    const remaining = budget?.ledger ? Math.max(0, budget.ledger.budget.maxNewTokensPerDecision - budget.ledger.snapshot().decisionTokens) : 0;
    const selected = new Map<string, { entry: Binding; body: Args }>();
    let selectedWake: PerceptionRuntimeWake | undefined;
    const serialize = (probe = false) => {
      const bodies = [...selected.values()].map(source => source.body);
      return JSON.stringify({
        ...(bodies.length === 1 ? bodies[0] : bodies.length ? { batches: bodies } : {}),
        delivery: { ...delivery, ...(probe && { contextOverBudget: false }) },
        ...(selectedWake && { wake: selectedWake }),
      });
    };
    const cost = (tail: string) => estimatePerceptionTokens(harnessContextTail(tail));
    const fits = () => cost(serialize(true)) <= remaining;
    if (wake) {
      // Wake metadata only identifies the source to re-read. It grants no
      // acknowledgement or input rights, even when optional details are off.
      const target = this.entries.get(wake.leaseId);
      if (target && matches(target.scope, scope) && eligible(target)) {
        selectedWake = wake;
        if (!fits()) { selectedWake = undefined; delivery.contextOverBudget = true; }
      } else delivery.blocked = true;
    }
    // Retain events before optional observations. Whole events are omitted
    // from the end of the ordered preview and remain in the authoritative queue.
    for (const source of sources) {
      const { entry } = source;
      if (!Object.keys(source.body).some(key => !["leaseId", "surfaceId", "kind"].includes(key))) continue;
      let body = { ...source.body };
      selected.set(entry.id, { entry, body });
      while (!fits() && Array.isArray(body.events) && body.events.length) {
        body = { ...body, events: body.events.slice(0, -1), eventsOmitted: Number(body.eventsOmitted ?? 0) + 1 };
        selected.set(entry.id, { entry, body });
        delivery.contextOverBudget = true;
      }
      if (!fits()) { selected.delete(entry.id); delivery.contextOverBudget = true; }
    }
    for (const source of sources) {
      if (!source.observation) continue;
      const previous = selected.get(source.entry.id);
      const body = { ...(previous?.body ?? { leaseId: source.entry.id, surfaceId: source.entry.scope.surfaceId,
        kind: source.entry.scope.kind }), observation: source.observation };
      selected.set(source.entry.id, { entry: source.entry, body });
      if (!fits()) {
        if (previous) selected.set(source.entry.id, previous);
        else selected.delete(source.entry.id);
        delivery.contextOverBudget = true;
      }
    }
    // The host only resolves optional component evidence for an admitted
    // decision. Never ask for a new capture or consume events from this path.
    const pinned: Binding[] = [];
    for (const {entry, cached} of sources) {
      const observation = selected.get(entry.id)?.body.observation as Args | undefined;
      if (!observation || !decisionId || !cached?.resolveRelations || entry.sampling ||
          entry.backgroundSnapshot !== cached || entry.decisionId !== decisionId || entry.needsFresh ||
          entry.blockingWrites || entry.failure || cached.signal.aborted) continue;
      entry.pinnedDecision = decisionId;
      clearTimeout(entry.timer);
      pinned.push(entry);
      const live = async () => entry.pinnedDecision === decisionId && entry.decisionId === decisionId &&
        entry.backgroundSnapshot === cached && !entry.sampling && !entry.failure && !entry.blockingWrites &&
        !entry.correcting && !entry.execution.running && !cached.signal.aborted && await this.live(entry);
      try {
        if (cached.resolved?.decision !== decisionId) {
          const control = this.control(entry, cached.signal, live);
          const values = await cached.resolveRelations({ ...control, background: true,
            focus: entry.manager.status(entry.id)?.focus });
          if (!await live()) continue;
          cached.resolved = { decision: decisionId, relations: checkedRelations(entry, values) };
        }
        const all = cached.resolved.relations;
        if (!all.length) continue;
        // If resolving the current frame reveals ambiguity, try to restore
        // detector rows for comparison with its image. Role evidence has priority.
        const restoreRows = !this.compactEvidence(entry, cached) && !("objects" in observation);
        for (let count = all.length; count >= 0; count--) {
          if (count) observation.relations = all.slice(0, count);
          else delete observation.relations;
          if (count < all.length) observation.relationsOmitted = all.length - count;
          if (fits()) break;
          delivery.contextOverBudget = true;
          if (!count) delete observation.relationsOmitted;
        }
        if (restoreRows && cached.rows) {
          const original = selected.get(entry.id)!.body;
          original.observation = { ...observation, ...cached.rows };
          if (!fits()) original.observation = observation;
        }
      } catch {
        // Optional evidence cannot replace or invalidate the mandatory notices.
        delete observation.relations;
        delete observation.relationsOmitted;
      }
    }
    let tail = serialize();
    const present = !!(selected.size || selectedWake || delivery.pending || delivery.blocked || delivery.gap || delivery.contextOverBudget);
    if (present) {
      const tokens = cost(tail);
      const charges = [...selected.values()].map(source => ({ entry: source.entry, tokens: estimatePerceptionTokens(JSON.stringify(source.body)) }));
      const overhead = tokens - charges.reduce((total, charge) => total + charge.tokens, 0);
      const target = selectedWake && this.entries.get(selectedWake.leaseId) || charges[0]?.entry ||
        [...sourceEntries.values()].find(entry => eligible(entry) && entry.manager.status(entry.id)?.status === "active");
      const targetCharge = charges.find(charge => charge.entry === target);
      if (targetCharge) targetCharge.tokens += overhead;
      else if (target) charges.push({ entry: target, tokens: overhead });
      const current = this.budgets.get(budgetKey(scope));
      const ready = current === budget && current?.decisionId === decisionId && target && charges.every(({entry, tokens}) =>
        this.entries.get(entry.id) === entry && entry.decisionId === decisionId &&
        entry.manager.canCharge(entry.id, { newTokens: tokens }, decisionId));
      if ((selected.size || selectedWake || target) && (!ready || !budget?.ledger?.charge({ newTokens: tokens }, decisionId) ||
          !charges.every(({entry, tokens}) => entry.manager.charge(entry.id, { newTokens: tokens }, decisionId)))) {
        selected.clear();
        selectedWake = undefined;
        delivery.contextOverBudget = true;
        tail = serialize();
      }
    }
    for (const entry of pinned) if (!selected.has(entry.id) && entry.pinnedDecision === decisionId) this.unpin(entry);
    const imageSources = [...selected.values()].flatMap(({ entry, body }) => {
      const source = sources.find(item => item.entry === entry);
      if (!body.observation || !source?.cached || !decisionId) return [];
      // Freeze the selected sample only until dispatch. Even a text-only
      // source can otherwise change during ACP setup and invalidate the turn.
      entry.pinnedDecision = decisionId;
      clearTimeout(entry.timer);
      if (this.compactEvidence(entry, source.cached)) return [];
      return source.cached.imageHost ? [{ entry, cached: source.cached }] : [];
    });
    const attached = new Set<Binding>();
    let rendered = false;
    const contextImages = imageSources.length ? async () => {
      if (rendered) return;
      rendered = true;
      return this.contextImages(imageSources, decisionId, attached);
    } : undefined;
    let confirmed = false;
    const confirmDelivery = () => {
      if (confirmed) return;
      confirmed = true;
      for (const { entry, body } of selected.values()) {
        if (!body.observation || entry.pinnedDecision !== decisionId || attached.has(entry)) continue;
        if (entry.lastImage) entry.lastImage.skipped++;
        // A transport with no media support may request the pinned image
        // explicitly. Never suspend a running watch for a fallback read.
        if (rendered || entry.watch || !entry.backgroundSnapshot?.imageHost) this.unpin(entry);
      }
      for (const { entry, cached } of imageSources) {
        if (!attached.has(entry) || entry.pinnedDecision !== decisionId || this.entries.get(entry.id) !== entry ||
            entry.decisionId !== decisionId || entry.backgroundSnapshot !== cached || cached.signal.aborted ||
            cached.signal !== entry.controller.signal || cached.canvasVersion !== entry.canvasVersion ||
            cached.decisionRevision !== entry.execution.decisionRevision || entry.execution.running ||
            entry.correcting || entry.manager.status(entry.id)?.status !== "active") continue;
        this.confirmPair(entry, cached, selected.get(entry.id)!.body.observation as Args);
        entry.lastImage = { canvas: entry.canvasVersion, frame: cached.frame, revision: cached.structureRevision, skipped: 0 };
        this.unpin(entry);
      }
    };
    // ACP negotiation can take longer than a lease. Revalidate the entire
    // selection at the transport boundary, including text-only sources.
    const contextCurrent = async () => {
      const entries = new Set([...selected.values()].map(item => item.entry));
      if (selectedWake && wakeEntry) entries.add(wakeEntry);
      if (!(await Promise.all([...entries].map(entry => this.live(entry)))).every(Boolean)) return false;
      for (const {entry, cached} of sources) {
        if (!(selected.get(entry.id)?.body.observation as Args | undefined)?.relations || !cached?.currentRelations) continue;
        const live = async () => entry.backgroundSnapshot === cached && entry.decisionId === decisionId &&
          !cached.signal.aborted && await this.live(entry);
        try {
          if (!await live() || !await cached.currentRelations(this.control(entry, cached.signal, live))) return false;
        } catch { return false; }
      }
      return [...entries].every(entry => {
        const page = batches.find(page => page.leaseId === entry.id);
        const source = sources.find(item => item.entry === entry);
        return this.entries.get(entry.id) === entry && entry.decisionId === decisionId &&
          entry.manager.status(entry.id)?.status === "active" &&
          (!page || page.contextVersion === entry.contextVersion && page.eventCursor === entry.cursor) &&
          (!selected.get(entry.id)?.body.observation || !!source?.cached &&
            source.cached === entry.backgroundSnapshot && !entry.failure && !entry.blockingWrites &&
            !entry.needsFresh && source.cached.decisionRevision === entry.execution.decisionRevision);
      });
    };
    return { ...delivery, ...(present && { contextTail: tail, contextCurrent }),
      ...(contextImages && { contextImages }), ...(selected.size && { confirmDelivery }) };
  }

  private async finishWake(entry: Binding) {
    // A watch can complete and be acknowledged in the registering Harness
    // turn, before waitForWake has had a chance to return a wake receipt.
    const through = entry.wakeThrough ?? (entry.waiting ? entry.watch?.terminalThrough : undefined);
    if (through === undefined || entry.harness.cursor < through) return;
    if (entry.waiting && (entry.failure || entry.blockingWrites ||
      await this.options.events!.hasBlockingEvents(entry.subscription))) return;
    await this.options.wake!.release(attemptScope(entry.scope));
    entry.waiting = false;
    entry.wakeThrough = undefined;
  }

  /** Reserve before the first asynchronous lease or storage operation. */
  private reserveWait(scope: PerceptionRuntimeScope, replacing?: Binding) {
    const key = budgetKey(scope);
    requireValue(!this.reservedWaits.has(key) && ![...this.entries.values()].some(other =>
      (other.wakeThrough !== undefined || other !== replacing && other.waiting) &&
      matches(other.scope, attemptScope(scope))), "PERCEPTION_WAIT_EXISTS");
    this.reservedWaits.add(key);
    return () => { this.reservedWaits.delete(key); };
  }

  /** Finish the current official Harness session first. No model polling,
   * input ownership, or guest-supplied resume cursor is involved here. */
  async waitForWake(scope: PerceptionRuntimeScope, control: { sessionId?: string; active: Live; signal: AbortSignal }) {
    const wake = this.options.wake;
    if (!wake) return;
    const entry = [...this.entries.values()].find(e => e.waiting && matches(e.scope, scope));
    requireValue(!this.interruptedWaits.has(budgetKey(scope)), "PERCEPTION_WAKE_INTERRUPTED");
    if (!entry) return;
    requireValue(id(control.sessionId), "PERCEPTION_SESSION_UNAVAILABLE");
    const release = this.reserveWait(scope, entry);
    try {
      const active = async () => !control.signal.aborted && await control.active() === true && await this.live(entry);
      requireValue(await active() && !entry.failure, "PERCEPTION_REVOKED");
      const receipt = await wake.waitForWake(scope, { ...control, active });
      requireValue(receipt && receipt.sessionId === control.sessionId && receipt.leaseId === entry.id &&
        !entry.failure && await active() && entry.waiting && !control.signal.aborted, "PERCEPTION_WAKE_INTERRUPTED");
      entry.waiting = false;
      entry.wakeThrough = receipt.through;
      return { leaseId: entry.id, surfaceId: entry.scope.surfaceId, kind: entry.scope.kind,
        eventTypes: [...receipt.eventTypes, ...(receipt.gap ? ["EVENT_GAP"] : [])], through: receipt.through };
    } finally { release(); }
  }

  /** Reopen against the original source and remaining duration. A new lease
   * has no issued decisions, and can't continue an old input plan. */
  async restoreWait(scope: PerceptionRuntimeScope, control: { active: Live; signal: AbortSignal }) {
    const wake = this.options.wake;
    if (!wake) return;
    const release = this.reserveWait(scope);
    try {
      return await this.restoreRegisteredWait(scope, control, wake);
    } finally { release(); }
  }

  private async restoreRegisteredWait(scope: PerceptionRuntimeScope, control: { active: Live; signal: AbortSignal },
    wake: PerceptionWakeScheduler) {
    const binding = await wake.binding(scope);
    if (!binding) return;
    requireValue(id(binding.sessionId), "PERCEPTION_SESSION_UNAVAILABLE");
    const active = async () => !control.signal.aborted && await control.active() === true && !control.signal.aborted;
    requireValue(await active() && binding.expiresAt > this.now() && !this.closed, "PERCEPTION_WAKE_INTERRUPTED");
    const request = binding.watch as PerceptionWatchRequest;
    const owner = Object.freeze({ ...attemptScope(scope), surfaceId: binding.surfaceId, kind: binding.kind });
    const entry = await this.open(owner, { mode: "watch", purpose: binding.purpose, focus: binding.focus,
      durationMs: binding.expiresAt - this.now() }, active, binding);
    try {
      requireValue(entry.grant.permissions.persist, "PERCEPTION_DENIED");
      entry.waiting = true;
      entry.watch = await this.restoreWatch(entry, request, binding.startedAt);
      this.schedule(entry);
      const receipt = await wake.restoreWait(scope, { ...control, active: async () => await active() && await this.live(entry) });
      requireValue(receipt && receipt.sessionId === binding.sessionId && receipt.leaseId === binding.leaseId &&
        !entry.failure && await active() && await this.live(entry), "PERCEPTION_WAKE_INTERRUPTED");
      entry.waiting = false;
      entry.wakeThrough = receipt.through;
      return { sessionId: receipt.sessionId, leaseId: entry.id, surfaceId: entry.scope.surfaceId, kind: entry.scope.kind,
        eventTypes: [...receipt.eventTypes, ...(receipt.gap ? ["EVENT_GAP"] : [])], through: receipt.through };
    } catch (error) {
      this.dispose(entry);
      throw error;
    }
  }

  private async restoreWatch(entry: Binding, request: PerceptionWatchRequest, startedAt: number): Promise<NonNullable<Binding["watch"]>> {
    const sample = samplePerceptionWatch(undefined, { observedAt: startedAt }, request);
    // Replay an unacknowledged terminal receipt without rearming its sampling
    // timer. Otherwise the first frame after restart can complete it twice.
    let after = entry.harness.cursor;
    const through = entry.cursor;
    const pending: PerceptionEvent[] = [];
    while (after < through) {
      const page = await this.options.events!.read(entry.subscription, after, 4096);
      if (page.gap || !page.events.length || page.lastSequence <= after) return { request, sample };
      for (const event of page.events) {
        if (event.sequence <= through && event.requiresAck && event.sourceGeneration === entry.grant.sourceGeneration)
          pending.push(event);
      }
      after = page.lastSequence;
    }
    // A legacy journal may have recorded VERIFIED before an interruption
    // reached the writer. Scan all pages before treating success as terminal.
    let candidate: PerceptionEvent | undefined;
    for (const event of pending) {
      const state = event.type;
      if (event.observedAt < startedAt) continue;
      if (state === "VERIFIED" && (pending.length > 1 || entry.blockingWrites || entry.failure)) {
        candidate = await this.options.events!.demoteCompletion(event);
      } else if (state === "COMPLETION_CANDIDATE") candidate = event;
      else if (state === "VERIFIED" || state === "FAILED" || state === "TIMEOUT" || state === "CANCELLED") {
        return { request, terminalThrough: event.sequence, sample: { ...sample, state, terminal: true,
          since: event.observedAt, lastObservedAt: event.observedAt, evidenceRefs: event.evidenceRefs,
          notify: request.notify?.includes(state) ?? false, reason: "restored_terminal_receipt" } };
      }
    }
    if (candidate) return { request, sample: { ...sample, state: "COMPLETION_CANDIDATE",
      since: candidate.observedAt, lastObservedAt: candidate.observedAt, evidenceRefs: candidate.evidenceRefs,
      reason: "awaiting_reliable_completion" } };
    return { request, sample };
  }

  beginDecision(scope: PerceptionRuntimeScope, decisionId: string) {
    requireValue(id(decisionId), "PERCEPTION_INVALID");
    const key = budgetKey(scope);
    const ledger = this.budgets.get(key)?.ledger;
    ledger?.beginDecision(decisionId);
    this.budgets.set(key, { scope: attemptScope(scope), ledger, decisionId });
    for (const entry of this.entries.values()) {
      if (!matches(entry.scope, scope)) continue;
      entry.decisionId = decisionId;
      if (entry.manager.status(entry.id)?.status === "active") entry.manager.beginDecision(entry.id, decisionId);
    }
  }

  private unpin(entry: Binding) {
    if (!entry.pinnedDecision) return;
    entry.pinnedDecision = undefined;
    this.schedule(entry);
  }

  /** Called only by an existing, admitted Harness step. No event draining,
   * capture request, prompt submission or model polling happens here. */
  async stepContext(scope: PerceptionRuntimeScope) {
    if (!this.injectsSteps || this.closed) return;
    const pages: PerceptionWakeBoundary[] = [];
    let active = false;
    for (const entry of this.entries.values()) {
      if (!matches(entry.scope, scope)) continue;
      active = true;
      this.unpin(entry);
      if (!entry.backgroundSnapshot || entry.sampling) continue;
      pages.push({ leaseId: entry.id, contextVersion: entry.contextVersion, eventCursor: entry.cursor,
        events: [], nextTurnWake: false, inputBlocked: entry.failure || !!entry.blockingWrites || entry.needsFresh });
    }
    if (active) this.beginDecision(scope, `step:${++this.turnSequence}`);
    if (pages.length) return this.contextTail(scope, pages);
  }

  get injectsSteps() { return this.options.contextInjection !== false; }

  beginTurn(scope: PerceptionRuntimeScope) {
    const ends: (() => void)[] = [];
    const end = () => { for (const finish of ends.splice(0)) finish(); };
    try {
      if (this.options.wake) ends.push(this.options.wake.beginTurn(scope));
      ends.push(() => {
        for (const entry of this.entries.values()) if (matches(entry.scope, scope)) this.unpin(entry);
      });
      for (const entry of this.entries.values()) {
        if (matches(entry.scope, scope)) {
          ends.push(entry.harness.beginTurn());
        }
      }
      this.beginDecision(scope, `turn:${++this.turnSequence}`);
      return end;
    } catch (error) { end(); throw error; }
  }


  private status(entry: Binding, decisionId: string) {
    const lease = entry.manager.status(entry.id)!;
    const { leaseId, mode, purpose, focus, status, expiresAt } = lease;
    // State and blocking notices remain available when optional evidence no longer fits.
    const sample = entry.watch?.sample;
    let watch: Args | undefined = sample;
    if (sample) {
      const usage = { newTokens: estimatePerceptionTokens(sample) };
      if (status !== "active" || !entry.budget.charge(usage, decisionId) || !entry.manager.charge(leaseId, usage, decisionId)) {
        watch = { state: sample.state, terminal: sample.terminal, notify: sample.notify, detailsOmitted: true };
      }
    }
    return { leaseId, mode, purpose, focus, status, expiresAt, capabilities: entry.execution.capabilities, rates: this.scheduler.rates(entry.id),
      ...(watch && { watch }), ...(entry.failure && { error: "PERCEPTION_EVENT_PERSISTENCE_FAILED" }) };
  }

  async invoke(caller: PerceptionRuntimeScope, request: Args, active: Live, callId?: string): Promise<Args> {
    requireValue(this.options.host && this.options.authorize && this.options.events && !this.closed, "PERCEPTION_DISABLED");
    const raw = canonicalJson(request);
    requireValue(raw.length <= 1_048_576);
    const args: Args = JSON.parse(raw);
    validate(args);
    const scope: VerifiedExecutionScope = Object.freeze({
      businessSystemId: caller.businessSystemId, projectId: caller.projectId, unitId: caller.unitId,
      runId: caller.runId, unitRunId: caller.unitRunId, attempt: caller.attempt,
      surfaceId: args.surfaceId as string, kind: (args.kind ?? "desktop") as VerifiedExecutionScope["kind"],
    });
    requireValue(count(scope.attempt) && [scope.businessSystemId, scope.projectId, scope.unitId, scope.runId, scope.unitRunId].every(id));
    const toolCallId = callId ?? randomUuid();
    const decisionId = this.budgets.get(budgetKey(scope))?.decisionId ?? "initial";
    const tool = this.tracing?.tool(scope, toolCallId) ?? traceTool(this.options.trace?.(scope), toolCallId);
    this.pendingCalls.add(scope);
    let status: string | undefined = "error";
    try {
      requireValue(await active() === true && this.pendingCalls.has(scope), "PERCEPTION_REVOKED");
      let delivered: (() => void) | undefined;
      const result = await this.dispatch(scope, args, active, decisionId, tool?.markAction, tool?.settled, publish => { delivered = publish; });
      requireValue(await active() === true && this.pendingCalls.has(scope), "PERCEPTION_REVOKED");
      delivered?.();
      status = args.op === "executionStatus" || args.op === "interrupt" ? "returned" :
        result.status === "unknown" && result.reason === "authority_or_evidence_lost" ? result.reason :
        typeof result.status === "string" ? result.status : undefined;
      return result;
    } catch (error) {
      status = error instanceof FactoryError ? error.code : "error";
      if (error instanceof FactoryError) throw error;
      const code = error instanceof Error && /^PERCEPTION_[A-Z_]+$/.test(error.message) ? error.message : "PERCEPTION_FAILED";
      throw new FactoryError(code, "感知操作未完成，请检查授权、租约与来源状态");
    } finally {
      this.pendingCalls.delete(scope);
      tool?.finish(status, (args.op === "executeAsync" || args.async === true) && (status === "running" || status === "interrupting"));
    }
  }

  private async dispatch(scope: VerifiedExecutionScope, args: Args, active: Live, decisionId: string, markAction?: MarkAction,
    onSettled?: (status: string) => void, deferDelivery?: (publish: () => void) => void): Promise<Args> {
    const { op, perception } = args;
    if (op === "start") return this.status(await this.open(scope, args, active), decisionId);
    let entry = perception ? [...this.entries.values()].find(e => matches(e.scope, scope)) : this.entries.get(args.leaseId as string);
    if (!entry && perception) entry = await this.open(scope, perception as Args, active);
    requireValue(entry && matches(entry.scope, scope), "PERCEPTION_LEASE_DENIED");
    const { id: leaseId, manager, execution, subscription } = entry;
    if (op === "stop") {
      this.dispose(entry, true);
      return { leaseId, status: "closed" };
    }
    if (op === "interrupt") return execution.interrupt(args.executionId as string);
    requireValue(await this.live(entry, true), "PERCEPTION_REVOKED");
    if (op === "status") return this.status(entry, decisionId);
    if (op === "executionStatus") return execution.status(args.executionId as string);
    if (op === "events" || op === "ack") {
      await entry.pending;
      let result: Args;
      if (op === "events") {
        const after = (args.after as number | undefined) ?? entry.harness.cursor;
        let compact: Args | undefined, preview: Args | undefined;
        const batch = await entry.harness.read(after, 128, page => {
          const { events, inputBlocked: blocked, eventGap: gap } = page;
          if (!events.length) return 0;
          const critical = events.find(event => event.requiresAck);
          if (critical) {
            // Only a bounded safety signal can escape an exhausted quota. It carries
            // no event ID, sequence, evidence, or permission to acknowledge.
            const type = ["TIMEOUT", "FAILED", "VERIFIED", "CANCELLED", "OBSERVATION_LOST", "STALLED",
              "EVENT_GAP", "takeover", "budget_exhausted"].includes(critical.type) ? critical.type : "BLOCKED";
            preview = { preview: true, type, priority: critical.priority, requiresAck: true };
          }
          const ceiling = entry.budget.budget.maxNewTokensPerDecision;
          const remaining = ceiling - entry.budget.snapshot().decisionTokens;
          const envelope = (n: number, abbreviated: boolean) => estimatePerceptionTokens({
            events: [], lastSequence: events[n - 1].sequence, blocked,
            ...((n < events.length || page.nextTurnWake) && { more: true }), ...(gap && { gap }),
            ...(abbreviated && { detailsOmitted: true }),
          });
          let cost = 0, count = 0, items = 0;
          for (const event of events) {
            items += estimatePerceptionTokens(event) + (count ? 1 : 0);
            const next = items + envelope(count + 1, false);
            if (next > remaining) {
              // Keep the full next item for a later decision unless its details
              // would never fit, even at the start of a fresh decision.
              if (!count && next > ceiling) {
                const { eventId, sequence, type, priority, requiresAck } = event;
                const item = { eventId, sequence, type, priority, requiresAck };
                const reduced = estimatePerceptionTokens(item) + envelope(1, true);
                if (reduced <= remaining) { compact = item; cost = reduced; count = 1; }
              }
              break;
            }
            cost = next;
            count++;
          }
          const usage = { newTokens: cost };
          if (!count || manager.status(leaseId)?.status !== "active" ||
              !entry.budget.charge(usage, decisionId) || !manager.charge(leaseId, usage, decisionId)) return 0;
          return count;
        }, deferDelivery);
        const omitted = !batch.events.length && batch.nextTurnWake;
        result = { events: omitted && preview ? [preview] : compact && batch.events.length ? [compact] : batch.events,
          lastSequence: batch.readThrough ?? after, blocked: batch.inputBlocked,
          ...(batch.nextTurnWake && { more: true }), ...(batch.eventGap && { gap: batch.eventGap }),
          ...((compact || omitted) && { detailsOmitted: true }) };
      } else {
        await entry.harness.ackRequested(args.through as number);
        await this.finishWake(entry);
        result = { acknowledgedThrough: entry.harness.cursor, blocked: await this.options.events!.hasBlockingEvents(subscription) };
      }
      requireValue(await this.live(entry, true), "PERCEPTION_REVOKED");
      return { ...result, ...(entry.failure && { blocked: true, error: "PERCEPTION_EVENT_PERSISTENCE_FAILED" }) };
    }
    if (op === "pause") {
      if (entry.waiting) await this.options.wake!.release(attemptScope(scope));
      entry.waiting = false;
      manager.pause(leaseId);
      this.reset(entry);
      return this.status(entry, decisionId);
    }
    if (op === "resume") {
      await manager.resume(leaseId);
      requireValue(await this.live(entry), "PERCEPTION_REVOKED");
      manager.beginDecision(leaseId, entry.decisionId);
      entry.controller = new AbortController();
      this.schedule(entry);
      return this.status(entry, decisionId);
    }
    manager.assert(leaseId, entry.leaseScope, "observe");
    if (op === "update" || perception) {
      const change = (perception ?? args) as Args;
      const options = Object.fromEntries(intent.filter(key => key in change).map(key => [key, change[key]]));
      const old = manager.status(leaseId)!;
      if (op === "update" || Object.keys(options).some(k => k !== "durationMs" && canonicalJson(options[k]) !== canonicalJson(old[k as keyof typeof old]))) {
        await manager.update(leaseId, options);
        requireValue(await this.live(entry), "PERCEPTION_REVOKED");
        if (entry.waiting) await this.options.wake!.release(attemptScope(scope));
        entry.waiting = false;
        this.reset(entry);
        entry.controller = new AbortController();
        entry.watch = undefined;
        this.schedule(entry);
      }
      if (op === "update") return this.status(entry, decisionId);
    }
    requireValue(manager.status(leaseId)?.mode !== "off", "PERCEPTION_DISABLED");
    if (op === "observe" || op === "experience" || op === "correct") requireValue(entry.decisionId === decisionId, "PERCEPTION_BUDGET");
    if (op === "watch" || op === "observe" && !args.frameSource) this.unpin(entry);
    if (op === "correct") return this.correct(entry, args, decisionId);
    if (op === "watch") {
      manager.assert(leaseId, entry.leaseScope, "continuous");
      const request = args.watch as PerceptionWatchRequest;
      if (args.waitForWake) {
        requireValue(this.options.wake && entry.grant.permissions.persist, "PERCEPTION_WAKE_DISABLED");
      }
      const release = args.waitForWake || entry.waiting ? this.reserveWait(scope, entry) : undefined;
      const controller = entry.controller;
      try {
        if (manager.status(leaseId)?.mode !== "watch") await manager.update(leaseId, { mode: "watch" });
        requireValue(await this.live(entry) && !controller.signal.aborted, "PERCEPTION_REVOKED");
        const startedAt = this.now();
        if (args.waitForWake) {
          const lease = manager.status(leaseId)!;
          const eventTypes = ["VERIFIED", "FAILED", "OBSERVATION_LOST", "CANCELLED", "TIMEOUT",
            ...(request.notify ?? ["STALLED", "TARGET_CLOSED"])];
          await this.options.wake!.watch(scope, subscription, { leaseId, surfaceId: scope.surfaceId, kind: scope.kind,
            sourceGeneration: entry.grant.sourceGeneration, expiresAt: lease.expiresAt, startedAt, watch: request,
            grantDigest: digestBytes(canonicalBytes(entry.grant)),
            focus: lease.focus, purpose: lease.purpose, eventTypes });
          if (!await this.live(entry) || controller.signal.aborted) {
            await this.options.wake!.release(attemptScope(scope));
            throw new FactoryError("PERCEPTION_REVOKED", "监听授权已失效");
          }
        } else if (entry.waiting) await this.options.wake!.release(attemptScope(scope));
        entry.waiting = args.waitForWake === true;
        if (entry.waiting) this.interruptedWaits.delete(budgetKey(scope));
        entry.watch = { request, sample: samplePerceptionWatch(undefined, { observedAt: startedAt }, request) };
        this.schedule(entry);
        return this.status(entry, decisionId);
      } finally { release?.(); }
    }
    if (op === "experience") {
      manager.assert(leaseId, entry.leaseScope, "experience");
      requireValue(this.options.experience, "PERCEPTION_EXPERIENCE_DISABLED");
      const published = execution.latest();
      requireValue(published && !execution.running, "PERCEPTION_OBSERVATION_REQUIRED");
      const experience = await this.options.experience.rebind(scope, args.experience as ExecutionExperienceRef, published);
      requireValue(await this.live(entry), "PERCEPTION_REVOKED");
      const current = execution.latest();
      if (!experience || !current || canonicalJson(current) !== canonicalJson(published)) return { status: "unavailable" };
      const output = "planSuggestion" in experience ? experience : { experience };
      requireValue(entry.budget.charge({ newTokens: estimatePerceptionTokens(output) }, decisionId) &&
        manager.charge(leaseId, { newTokens: estimatePerceptionTokens(output) }, decisionId), "PERCEPTION_BUDGET");
      return output;
    }
    if (op === "observe") return args.frameSource === "continuous"
      ? this.observeBackground(entry, args, decisionId, deferDelivery!)
      : { leaseId, ...await this.observe(entry, args, false, deferDelivery) };
    requireValue(op === "execute" || op === "executeAsync" || op === "recover");
    requireValue(!entry.failure, "PERCEPTION_EVENT_PERSISTENCE_FAILED");
    requireValue(await this.canAct(entry), "PERCEPTION_INPUT_DENIED");
    const output = await execution.run(op === "recover" ? args.recovery : args.plan, op === "recover",
      op === "executeAsync" || args.async === true, markAction, onSettled);
    requireValue(await this.live(entry), "PERCEPTION_REVOKED");
    return { leaseId, ...output };
  }
}
