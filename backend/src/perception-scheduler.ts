import { perceptionMonotonicMs } from "./perception-clock";
import { FactoryError } from "./legacy/errors";
import type { PerceptionBudget } from "./perception-budget";
import type { PerceptionLease } from "./perception-lease";

const priorities = ["stop", "revalidate", "verify", "anomaly", "foreground", "watch", "research"] as const;
export type PerceptionPriority = typeof priorities[number];
const experts = ["change", "anomaly", "discovery", "tracker", "ocr", "example", "recovery", "layout", "review"] as const;
export type Expert = typeof experts[number];
type Resources = Pick<PerceptionBudget, "maxGpuMemoryBytes" | "maxRetainedEvidenceBytes">;
type Intent = Pick<PerceptionLease, "mode" | "purpose" | "status" | "focus"> & Readonly<{
  permissions: Pick<PerceptionLease["permissions"], "observe" | "continuous">;
  budget: Pick<PerceptionBudget, "maxCaptureRate" | "maxInferenceRate">;
}>;
type Estimate = Partial<{ costMs: number; relevance: number; gain: number; quality: number; success: number; risk: number }>;
export type ScheduleSignals = Readonly<{
  stableFrames?: number;
  changed?: boolean;
  interaction?: "drag" | "scroll" | "active";
  anomaly?: boolean;
  foreground?: boolean;
  unknown?: boolean;
  text?: boolean;
  example?: boolean;
  occluded?: boolean;
  layout?: boolean;
  deadlineMs?: number;
  available?: readonly Expert[];
  estimates?: Partial<Record<Expert, Estimate>>;
}>;
export type PerceptionSchedule = Readonly<{
  intervalMs: number | null;
  priority: PerceptionPriority;
  experts: Expert[];
  focus: readonly string[];
  global: boolean;
  inference: boolean;
}>;

type Limits = {
  concurrency: number; gpuBytes: number; memoryBytes: number; maxPending: number; starvationMs: number;
};
type Request = Readonly<{
  leaseId: string;
  priority: PerceptionPriority;
  timeoutMs: number;
  gpuBytes?: number;
  memoryBytes?: number;
  budget?: Resources;
  signal?: AbortSignal;
}>;
type Job = {
  leaseId: string; priority: number; enqueued: number; deadline: number; gpu: number; memory: number;
  start(): void; cancel(reason: "TIMEOUT" | "CANCELLED" | "BUSY"): void;
};
type Meter = "capture" | "change" | "inference" | "delivery";
type Bucket = Record<Meter, number> & { second: number };
type Claim = { frame: number; counts: Map<Expert, number> };

function requireValid(value: unknown): asserts value {
  if (!value) throw new FactoryError("PERCEPTION_SCHEDULER_INVALID", "感知调度参数不合法");
}
const bytes = (n: number) => Number.isSafeInteger(n) && n >= 0;
const finite = (n: number) => Number.isFinite(n) && n >= 0;

function route(signals: ScheduleSignals, interaction: boolean, discovery: boolean, inference: boolean) {
  const { available, estimates, deadlineMs = 50 } = signals;
  requireValid(finite(deadlineMs));
  const triggers: Record<Expert, boolean> = {
    change: true, anomaly: !!signals.anomaly, tracker: interaction && signals.changed !== false,
    discovery, ocr: !!signals.text, example: !!signals.example, recovery: !!signals.occluded,
    layout: !!signals.layout, review: !!signals.unknown && !inference,
  };
  // Host estimates are advisory. No model or Agent call is made by the router.
  const options = experts.flatMap((expert, index) => {
    if (!triggers[expert] || (available && !available.includes(expert))) return [];
    if (!inference && !["change", "anomaly", "review"].includes(expert)) return [];
    const { costMs = 1, relevance = 1, gain = 1, quality = 0, success = 1, risk = 0 } = estimates?.[expert] ?? {};
    requireValid(finite(costMs) && [relevance, gain, quality, success, risk].every(n => finite(n) && n <= 1));
    const safety = expert === "anomaly" ? 3 : expert === "change" ? 2 : expert === "tracker" && interaction ? 1 : 0;
    const score = relevance * gain * (1 - quality) * success * (1 + risk) / (1 + costMs);
    return safety || score ? [{ expert, index, safety, score, costMs }] : [];
  });
  options.sort((a, b) => b.safety - a.safety || b.score - a.score || a.index - b.index);
  const selected: Expert[] = [];
  let left = deadlineMs;
  for (const option of options) {
    if (selected.length >= 3) break;
    if (left <= 0 || option.costMs > left) continue;
    selected.push(option.expert);
    left -= option.costMs;
  }
  return selected;
}

/** A host owns one scheduler across attempts. Queue deadlines include execution time. */
export class PerceptionScheduler {
  private readonly limits: Limits;
  private readonly pending: Job[] = [];
  private readonly active = new Set<Job>();
  private readonly meters = new Map<string, Bucket[]>();
  private readonly claims = new Map<string, Claim>();
  private gpu = 0;
  private memory = 0;

  constructor(limits: Partial<Limits> = {}, private readonly now: () => number = perceptionMonotonicMs) {
    this.limits = {
      concurrency: 2, gpuBytes: 0, memoryBytes: 512 * 1024 ** 2, maxPending: 64, starvationMs: 1000, ...limits,
    };
    requireValid(Object.values(this.limits).every(bytes) && this.limits.concurrency > 0 &&
      this.limits.maxPending > 0 && this.limits.starvationMs > 0);
  }

  plan(lease: Intent, signals: ScheduleSignals = {}): PerceptionSchedule {
    const { mode, permissions, budget } = lease;
    const { stableFrames = 0, anomaly, interaction, foreground } = signals;
    requireValid(bytes(stableFrames) && finite(budget.maxCaptureRate) && finite(budget.maxInferenceRate));
    const research = /research|study|研究/i.test(lease.purpose);
    const active = !!interaction || mode === "interactive";
    const priority = anomaly ? "anomaly" : foreground || active ? "foreground" :
      mode === "watch" ? "watch" : research ? "research" : "foreground";
    const allowed = lease.status === "active" && permissions.observe && mode !== "off" &&
      (mode === "on_demand" ? foreground : permissions.continuous) && budget.maxCaptureRate > 0;
    if (!allowed) return { intervalMs: null, priority, global: false, focus: [], inference: false, experts: [] };
    const motion = interaction === "drag" || interaction === "scroll" ||
      (mode === "interactive" && /drag|scroll|拖动|拖拽|滚动/i.test(lease.purpose));
    const base = motion ? 40 : active ? 50 : mode === "watch" ? 500 : research ? 80 : 150;
    const quiet = signals.changed === false && !interaction && !anomaly ? Math.floor(stableFrames / 3) : 0;
    const paced = Math.min(mode === "watch" ? 5000 : 1000, base * 2 ** Math.min(quiet, 6));
    const intervalMs = anomaly ? 0 : Math.max(paced, Math.ceil(1000 / budget.maxCaptureRate));
    const discovery = !!signals.unknown || (research && signals.changed !== false);
    const text = signals.text ?? (signals.changed !== false && (mode === "watch" ||
      [lease.purpose, ...lease.focus].some(value => /progress|status|text|ocr|进度|文字|状态/i.test(value))));
    const inference = budget.maxInferenceRate > 0 &&
      !!(anomaly || signals.changed !== false || signals.unknown || signals.occluded || signals.layout ||
        text || signals.example);
    return {
      intervalMs, priority, global: true, focus: [...lease.focus], inference,
      experts: route({ ...signals, text }, active, discovery, inference),
    };
  }

  /** Charge only dispatched work. Planning multiple times cannot exhaust the frame. */
  claimExperts(leaseId: string, frame: number, requested: readonly Expert[]): Expert[] {
    requireValid(leaseId && bytes(frame) && requested.every(e => experts.includes(e)));
    let claim = this.claims.get(leaseId);
    if (claim && frame < claim.frame) return [];
    if (claim?.frame !== frame) this.claims.set(leaseId, claim = { frame, counts: new Map() });
    const accepted: Expert[] = [];
    for (const expert of new Set(requested)) {
      const count = claim.counts.get(expert) ?? 0;
      if (count >= 2 || (!count && claim.counts.size === 3)) continue;
      claim.counts.set(expert, count + 1);
      accepted.push(expert);
    }
    return accepted;
  }

  mark(leaseId: string, event: Meter) {
    const second = Math.floor(this.now() / 1000);
    const buckets = this.meters.get(leaseId) ?? [];
    while (buckets.length && buckets[0].second <= second - 60) buckets.shift();
    if (buckets.at(-1)?.second !== second)
      buckets.push({ second, capture: 0, change: 0, inference: 0, delivery: 0 });
    buckets.at(-1)![event]++;
    this.meters.set(leaseId, buckets);
  }

  rates(leaseId: string) {
    const cutoff = Math.floor(this.now() / 1000) - 60;
    const buckets = this.meters.get(leaseId)?.filter(b => b.second > cutoff) ?? [];
    const metric = (key: Meter) => {
      const count = buckets.reduce((n, b) => n + b[key], 0);
      return { count, hz: count / 60 };
    };
    return { capture: metric("capture"), change: metric("change"), inference: metric("inference"), delivery: metric("delivery") };
  }

  stats() {
    return { active: this.active.size, pending: this.pending.length, memoryBytes: this.memory, gpuBytes: this.gpu };
  }

  cancel(leaseId: string) {
    this.meters.delete(leaseId);
    this.claims.delete(leaseId);
    for (const job of [...this.pending, ...this.active])
      if (job.leaseId === leaseId) job.cancel("CANCELLED");
    this.drain();
  }

  private drain() {
    const now = this.now();
    for (const job of [...this.pending]) if (job.deadline <= now) job.cancel("TIMEOUT");
    // Age background work ahead of routine foreground traffic. Stop, action
    // checks and critical anomalies retain precedence at every queue age.
    const aged = (j: Job) => now - j.enqueued >= this.limits.starvationMs;
    const rank = (j: Job) => aged(j) ? Math.min(j.priority, priorities.indexOf("foreground")) : j.priority;
    this.pending.sort((a, b) => rank(a) - rank(b) || a.enqueued - b.enqueued);
    while (this.pending.length && this.active.size < this.limits.concurrency) {
      const index = this.pending.findIndex(j => this.gpu + j.gpu <= this.limits.gpuBytes &&
        this.memory + j.memory <= this.limits.memoryBytes &&
        ![...this.active].some(running => running.leaseId === j.leaseId));
      if (index < 0 || (index > 0 && (aged(this.pending[0]) || this.pending[0].priority === 0))) break;
      const job = this.pending.splice(index, 1)[0];
      this.active.add(job);
      this.memory += job.memory;
      this.gpu += job.gpu;
      job.start();
    }
  }

  async run<T>(request: Request, work: (remainingMs: () => number, signal: AbortSignal) => Promise<T>): Promise<T> {
    const { leaseId, priority, timeoutMs, gpuBytes: gpu = 0, memoryBytes: memory = 0, signal, budget } = request;
    requireValid(leaseId && priorities.includes(priority) && finite(timeoutMs) && timeoutMs <= 2 ** 31 - 1 &&
      bytes(gpu) && bytes(memory));
    if (gpu > this.limits.gpuBytes || memory > this.limits.memoryBytes ||
        (budget && !(gpu <= budget.maxGpuMemoryBytes && memory <= budget.maxRetainedEvidenceBytes)))
      throw new FactoryError("PERCEPTION_SCHEDULER_BUDGET", "感知资源额度不足");
    const enqueued = this.now();
    const deadline = enqueued + timeoutMs;
    return new Promise<T>((resolve, reject) => {
      const controller = new AbortController();
      const remaining = () => Math.max(0, deadline - this.now());
      const abort = () => { job.cancel("CANCELLED"); this.drain(); };
      const cleanup = () => { clearTimeout(timer); signal?.removeEventListener("abort", abort); };
      const job: Job = {
        leaseId, enqueued, deadline, gpu, memory, priority: priorities.indexOf(priority),
        cancel: reason => {
          if (controller.signal.aborted) return;
          const position = this.pending.indexOf(job);
          if (position !== -1) this.pending.splice(position, 1);
          cleanup();
          controller.abort();
          reject(new FactoryError("PERCEPTION_SCHEDULER_" + reason, "感知任务未能在资源和时间限制内完成"));
        },
        start: () => {
          void Promise.resolve().then(async () => {
            try {
              if (controller.signal.aborted) return;
              if (remaining() <= 0) return job.cancel("TIMEOUT");
              const result = await work(remaining, controller.signal);
              if (remaining() <= 0) job.cancel("TIMEOUT");
              else if (!controller.signal.aborted) resolve(result);
            } catch (error) {
              reject(error);
            } finally {
              cleanup();
              // Native cancellation may be cooperative. Keep reservations
              // until the original task actually releases its buffers.
              this.active.delete(job);
              this.gpu -= gpu;
              this.memory -= memory;
              this.drain();
            }
          });
        },
      };
      const timer = setTimeout(() => { job.cancel("TIMEOUT"); this.drain(); }, Math.ceil(timeoutMs));
      if (signal?.aborted) return job.cancel("CANCELLED");
      signal?.addEventListener("abort", abort, { once: true });
      if (this.pending.length >= this.limits.maxPending) {
        const victim = this.pending.filter(other => other.priority > job.priority &&
          (job.priority === 0 || enqueued - other.enqueued < this.limits.starvationMs))
          .sort((a, b) => b.priority - a.priority)[0];
        if (!victim) return job.cancel("BUSY");
        victim.cancel("BUSY");
      }
      this.pending.push(job);
      this.drain();
    });
  }
}
