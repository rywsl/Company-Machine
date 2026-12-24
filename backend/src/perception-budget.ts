import { perceptionWallMs } from "./perception-clock";
/** Host-controlled perception limits from V6.2 section 16.3. */
export type PerceptionBudget = Readonly<{
  maxNewTokensPerDecision: number;
  maxVisualTokensPerMinute: number;
  maxImagesPerDecision: number;
  maxImagesPerMinute: number;
  /** Maximum events per second, enforced as a rolling 60 second event count. */
  maxCaptureRate: number;
  /** Maximum events per second, enforced as a rolling 60 second event count. */
  maxInferenceRate: number;
  maxGpuMemoryBytes: number;
  maxRetainedEvidenceBytes: number;
  maxLeaseDurationMs: number;
  maxTaskCost: number;
}>;

export type PerceptionBudgetUsage = Readonly<{
  newTokens?: number;
  visualTokens?: number;
  images?: number;
  captureRate?: number;
  inferenceRate?: number;
  gpuMemoryBytes?: number;
  retainedEvidenceBytes?: number;
  leaseSeconds?: number;
  taskCost?: number;
}>;

const budgetKeys = [
  "maxNewTokensPerDecision",
  "maxVisualTokensPerMinute",
  "maxImagesPerDecision",
  "maxImagesPerMinute",
  "maxCaptureRate",
  "maxInferenceRate",
  "maxGpuMemoryBytes",
  "maxRetainedEvidenceBytes",
  "maxLeaseDurationMs",
  "maxTaskCost",
] as const satisfies readonly (keyof PerceptionBudget)[];

function validLimit(value: number) {
  return Number.isFinite(value) && value >= 0;
}

export function validatePerceptionBudget(value: PerceptionBudget): PerceptionBudget {
  for (const key of budgetKeys) {
    if (!validLimit(value[key])) throw new RangeError(`Invalid perception budget: ${key}`);
  }
  return Object.freeze({ ...value });
}

/** An agent may lower a host grant. Missing requested fields inherit the grant. */
export function restrictPerceptionBudget(
  host: PerceptionBudget,
  requested?: Partial<PerceptionBudget>,
): PerceptionBudget {
  validatePerceptionBudget(host);
  if (!requested) return Object.freeze({ ...host });
  const result = {} as Record<keyof PerceptionBudget, number>;
  for (const key of budgetKeys) {
    const lower = requested[key];
    if (lower !== undefined && !validLimit(lower)) throw new RangeError(`Invalid perception budget: ${key}`);
    result[key] = lower === undefined ? host[key] : Math.min(host[key], lower);
  }
  return Object.freeze(result);
}

type TimedUsage = { at: number; amount: number };

/**
 * Atomic in-memory accounting for one execution-attempt budget. The host
 * supplies trusted decision IDs. Rolling limits use the supplied clock.
 */
export class PerceptionBudgetLedger {
  private decisionTokens = 0;
  private decisionImages = 0;
  private visualTokens: TimedUsage[] = [];
  private images: TimedUsage[] = [];
  private captures: TimedUsage[] = [];
  private inferences: TimedUsage[] = [];
  private gpuMemoryBytes = 0;
  private retainedEvidenceBytes = 0;
  private leaseSeconds = 0;
  private taskCost = 0;
  private decisionId = "initial";

  private currentBudget: PerceptionBudget;

  get budget() { return this.currentBudget; }

  constructor(budget: PerceptionBudget, private readonly now: () => number = perceptionWallMs) {
    this.currentBudget = validatePerceptionBudget(budget);
  }

  /** Tighten a live lease without resetting any accumulated usage. */
  restrictBudget(budget: PerceptionBudget) {
    this.currentBudget = restrictPerceptionBudget(this.currentBudget, budget);
  }

  beginDecision(decisionId?: string) {
    const next = decisionId ?? `decision:${this.decisionId}`;
    if (next === this.decisionId) return;
    this.decisionId = next;
    this.decisionTokens = 0;
    this.decisionImages = 0;
  }

  private prune(entries: TimedUsage[], at: number) {
    const cutoff = at - 60_000;
    while (entries.length && entries[0].at <= cutoff) entries.shift();
  }

  private sum(entries: TimedUsage[]) {
    return entries.reduce((total, item) => total + item.amount, 0);
  }

  /** Check and apply a complete usage delta atomically. Returns false unchanged on rejection. */
  charge(usage: PerceptionBudgetUsage, decisionId?: string): boolean {
    return this.applyUsage(usage, decisionId, true);
  }

  /** Validate a shared delivery before charging its component lease ledgers. */
  canCharge(usage: PerceptionBudgetUsage, decisionId?: string): boolean {
    return this.applyUsage(usage, decisionId, false);
  }

  private applyUsage(usage: PerceptionBudgetUsage, decisionId: string | undefined, commit: boolean): boolean {
    if (decisionId !== undefined && decisionId !== this.decisionId) return false;
    const at = this.now();
    if (!Number.isFinite(at)) return false;
    const amounts = Object.values(usage);
    if (amounts.some((amount) => amount !== undefined && (!Number.isFinite(amount) || amount < 0))) return false;
    const delta = {
      newTokens: usage.newTokens ?? 0,
      visualTokens: usage.visualTokens ?? 0,
      images: usage.images ?? 0,
      captureRate: usage.captureRate ?? 0,
      inferenceRate: usage.inferenceRate ?? 0,
      gpuMemoryBytes: usage.gpuMemoryBytes ?? 0,
      retainedEvidenceBytes: usage.retainedEvidenceBytes ?? 0,
      leaseSeconds: usage.leaseSeconds ?? 0,
      taskCost: usage.taskCost ?? 0,
    };
    const visualTokens = this.visualTokens.filter((item) => item.at > at - 60_000);
    const images = this.images.filter((item) => item.at > at - 60_000);
    const captures = this.captures.filter((item) => item.at > at - 60_000);
    const inferences = this.inferences.filter((item) => item.at > at - 60_000);
    const within =
      this.decisionTokens + delta.newTokens <= this.currentBudget.maxNewTokensPerDecision &&
      this.decisionImages + delta.images <= this.currentBudget.maxImagesPerDecision &&
      this.sum(visualTokens) + delta.visualTokens <= this.currentBudget.maxVisualTokensPerMinute &&
      this.sum(images) + delta.images <= this.currentBudget.maxImagesPerMinute &&
      this.sum(captures) + delta.captureRate <= this.currentBudget.maxCaptureRate * 60 &&
      this.sum(inferences) + delta.inferenceRate <= this.currentBudget.maxInferenceRate * 60 &&
      delta.gpuMemoryBytes <= this.currentBudget.maxGpuMemoryBytes &&
      delta.retainedEvidenceBytes <= this.currentBudget.maxRetainedEvidenceBytes &&
      this.leaseSeconds + delta.leaseSeconds <= this.currentBudget.maxLeaseDurationMs / 1000 &&
      this.taskCost + delta.taskCost <= this.currentBudget.maxTaskCost;
    if (!within) return false;
    if (!commit) return true;

    this.visualTokens = visualTokens;
    this.images = images;
    this.captures = captures;
    this.inferences = inferences;
    this.decisionTokens += delta.newTokens;
    this.decisionImages += delta.images;
    if (delta.visualTokens) this.visualTokens.push({ at, amount: delta.visualTokens });
    if (delta.images) this.images.push({ at, amount: delta.images });
    if (delta.captureRate) this.captures.push({ at, amount: delta.captureRate });
    if (delta.inferenceRate) this.inferences.push({ at, amount: delta.inferenceRate });
    this.gpuMemoryBytes = delta.gpuMemoryBytes;
    this.retainedEvidenceBytes = delta.retainedEvidenceBytes;
    this.leaseSeconds += delta.leaseSeconds;
    this.taskCost += delta.taskCost;
    return true;
  }

  snapshot() {
    return Object.freeze({
      decisionTokens: this.decisionTokens,
      decisionImages: this.decisionImages,
      visualTokensPerMinute: this.sum(this.visualTokens),
      imagesPerMinute: this.sum(this.images),
      captureEventsPerMinute: this.sum(this.captures),
      inferenceEventsPerMinute: this.sum(this.inferences),
      gpuMemoryBytes: this.gpuMemoryBytes,
      retainedEvidenceBytes: this.retainedEvidenceBytes,
      leaseSeconds: this.leaseSeconds,
      taskCost: this.taskCost,
    });
  }
}
