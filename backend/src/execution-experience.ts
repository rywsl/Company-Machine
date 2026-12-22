import { linkSync, mkdirSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { DesktopPerceptionScope } from "./desktop-perception";
import { FactoryError } from "./legacy/errors";
import { canonicalBytes, canonicalJson, digestBytes, randomUuid } from "./legacy/foundation";

export type ExecutionExperienceRef = Readonly<{ experienceId: string; version: number }>;
type ExperienceScope = DesktopPerceptionScope & { readonly kind?: "desktop" | "browser" };
type Owner = Pick<DesktopPerceptionScope, "businessSystemId" | "projectId" | "unitId" | "surfaceId">
  & { kind: "desktop" | "browser" };
type Step = { action: "click" | "doubleClick" | "hover" | "select" | "observe" | "verify"; target: string };
// All strings are host catalogue keys. Never store typed values, executable
// bodies, absolute coordinates, authority, paths, or previous target handles.
export type ExperienceScript = {
  application: { id: string; version: string; layout: string };
  intent: string;
  dependencies: string[];
  preconditions: string[];
  targetLocators: string[];
  steps: Step[];
  expectedEffects: string[];
  failureConditions: string[];
  recovery: "handoff" | "pause";
};
export type BoundExecutionExperience = ExecutionExperienceRef & {
  summary: string;
  canAct: false;
  plan: Pick<ExperienceScript, "preconditions" | "steps" | "expectedEffects" | "failureConditions" | "recovery">;
};
type Status = "candidate" | "reviewed" | "verified" | "deprecated" | "revoked";
type Invalidation = "upgrade" | "layout" | "lost-target" | "correction" | "result-mismatch" | "evidence-expired" | "revoked";
export type ExecutionExperience = ExecutionExperienceRef & ExperienceScript & {
  scope: Owner;
  revision: number;
  status: Status;
  author: string;
  reviewer?: string;
  evidenceRefs: string[];
  successfulRuns: number;
  failedRuns: number;
  invalidation?: Invalidation;
};
type Operation = "propose" | "review" | "verify" | "reuse" | "record" | "invalidate";
export interface ExecutionExperienceHost {
  // A principal is derived from the current live grant, never from the script.
  authorize(scope: ExperienceScope, operation: Operation, ref: ExecutionExperienceRef): Promise<string | undefined>;
  // Resolve only catalogued, nonsensitive keys and validate all evidence and
  // dependencies against the live application. A run ID is an independent
  // business result, not a screenshot or an execution return status.
  inspect(scope: ExperienceScope, experience: ExecutionExperience): Promise<{
    application: ExperienceScript["application"];
    safeToPersist: boolean;
    dependenciesCurrent: boolean;
    takeoverAndRecovery: boolean;
    preconditionsMet: boolean;
    runs: { runId: string; evidenceRef: string; success: boolean }[];
    targets: { locator: string; target: string }[];
  } | undefined>;
}

function check(value: unknown): asserts value {
  if (!value) throw new FactoryError("EXECUTION_EXPERIENCE_INVALID", "执行经验的权限、证据、版本或适用范围不匹配");
}
function key(value: unknown): value is string {
  return typeof value === "string" && /^[\p{L}\p{N}][\p{L}\p{N}_.-]{0,127}$/u.test(value)
    && !/^(sk-|bearer|password|credential|access.token|api.key|secret|token)/i.test(value);
}
function list(value: string[]) {
  check(Array.isArray(value) && value.length > 0 && value.length <= 128 &&
    value.every(key) && new Set(value).size === value.length);
}
function validate(script: ExperienceScript) {
  const { application, intent, dependencies, preconditions, targetLocators, steps, expectedEffects, failureConditions,
    recovery } = script;
  check(key(intent) && application && key(application.id) && key(application.version) && key(application.layout));
  check(Object.keys(application).length === 3 && (recovery === "handoff" || recovery === "pause"));
  for (const names of [dependencies, preconditions, targetLocators, expectedEffects, failureConditions]) list(names);
  check(Array.isArray(steps) && steps.length > 0 && steps.length <= 128);
  for (const step of steps) {
    check(step && Object.keys(step).length === 2 && targetLocators.includes(step.target) &&
      ["click", "doubleClick", "hover", "select", "observe", "verify"].includes(step.action));
  }
}
function binding(caller: ExperienceScope, reference: ExecutionExperienceRef) {
  const scope = Object.freeze({ ...caller });
  const { businessSystemId, projectId, unitId, surfaceId, runId, unitRunId } = scope;
  const owner: Owner = { businessSystemId, projectId, unitId, surfaceId, kind: scope.kind ?? "desktop" };
  check(owner.kind === "desktop" || owner.kind === "browser");
  const ref = Object.freeze({ experienceId: reference.experienceId, version: reference.version });
  check(key(ref.experienceId) && Number.isSafeInteger(ref.version) && ref.version > 0);
  check([...Object.values(owner), runId, unitRunId].every((s) => typeof s === "string" && s.trim() && s.length <= 512));
  const partition = digestBytes(canonicalBytes([owner, ref.experienceId])).slice(7);
  return { scope, owner, ref, partition };
}
type Binding = ReturnType<typeof binding>;

export interface ExecutionExperienceStore {
  latest(partition: string): ExecutionExperience | undefined;
  append(partition: string, entry: ExecutionExperience): void;
}

/** Private, host-owned directory outside guest workspaces. Revisions are
 * immutable. Linking a completed file into the next slot is the CAS, even
 * when multiple runtime processes propose or revoke the same experience. */
export class FileExecutionExperienceStore implements ExecutionExperienceStore {
  constructor(private readonly directory: string) {}
  private folder(partition: string) {
    check(/^[a-f0-9]{64}$/.test(partition));
    return join(this.directory, partition);
  }
  latest(partition: string): ExecutionExperience | undefined {
    const folder = this.folder(partition);
    let files: string[];
    try { files = readdirSync(folder); }
    catch (error) {
      if ((error as { code?: string }).code === "ENOENT") return undefined;
      throw error;
    }
    const revision = files.filter((name) => name.endsWith(".json")).length;
    if (!revision) return;
    check(files.includes(revision + ".json") && files.every((name) =>
      !name.endsWith(".json") || (/^[1-9]\d*\.json$/.test(name) && Number.parseInt(name, 10) <= revision)));
    const entry: ExecutionExperience = JSON.parse(readFileSync(join(folder, revision + ".json"), "utf8"));
    check(entry.revision === revision);
    return entry;
  }
  append(partition: string, entry: ExecutionExperience) {
    const folder = this.folder(partition);
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    check((this.latest(partition)?.revision ?? 0) + 1 === entry.revision);
    const temp = join(folder, randomUuid() + ".tmp");
    writeFileSync(temp, canonicalJson(entry), { encoding: "utf8", flag: "wx", mode: 0o600, flush: true });
    try { linkSync(temp, join(folder, entry.revision + ".json")); }
    finally { unlinkSync(temp); }
  }
}

export class ExecutionExperienceRegistry {
  constructor(private readonly store: ExecutionExperienceStore, private readonly host: ExecutionExperienceHost) {}

  private async principal({ scope, ref }: Binding, operation: Operation) {
    const actor = await this.host.authorize(scope, operation, ref);
    check(key(actor));
    return actor;
  }
  private current(b: Binding) {
    const entry = this.store.latest(b.partition);
    check(entry && entry.experienceId === b.ref.experienceId && entry.version === b.ref.version &&
      isDeepStrictEqual(entry.scope, b.owner));
    return entry;
  }
  private async inspect(b: Binding, entry: ExecutionExperience) {
    validate(entry);
    list(entry.evidenceRefs);
    const proof = await this.host.inspect(b.scope, structuredClone(entry));
    check(proof && proof.safeToPersist === true && proof.dependenciesCurrent === true &&
      proof.takeoverAndRecovery === true && isDeepStrictEqual(proof.application, entry.application));
    check(proof.runs.length === entry.evidenceRefs.length &&
      new Set(proof.runs.map((run) => run.runId)).size === proof.runs.length);
    for (const ref of entry.evidenceRefs) {
      const run = proof.runs.find((r) => r.evidenceRef === ref);
      check(run && key(run.runId) && typeof run.success === "boolean");
    }
    const targets = new Map(proof.targets.map((item) => [item.locator, item.target]));
    check(proof.targets.length === entry.targetLocators.length &&
      entry.targetLocators.every((locator) => key(targets.get(locator))) &&
      new Set(targets.values()).size === entry.targetLocators.length);
    return { targets, proof };
  }
  private async save(b: Binding, actor: string, operation: Operation, entry: ExecutionExperience) {
    check(await this.principal(b, operation) === actor);
    this.store.append(b.partition, entry);
    return structuredClone(entry);
  }

  async propose(scope: ExperienceScope, ref: ExecutionExperienceRef, draft: ExperienceScript, evidence: string) {
    const b = binding(scope, ref);
    const script: ExperienceScript = JSON.parse(canonicalJson(draft));
    check(Object.keys(script).length === 9 && key(evidence));
    validate(script);
    const author = await this.principal(b, "propose");
    const old = this.store.latest(b.partition);
    check(!old || (old.status !== "revoked" && isDeepStrictEqual(old.scope, b.owner) &&
      old.experienceId === b.ref.experienceId));
    check(b.ref.version === (old?.version ?? 0) + 1);
    const entry: ExecutionExperience = {
      ...script, ...b.ref, author, scope: b.owner, revision: (old?.revision ?? 0) + 1, status: "candidate",
      evidenceRefs: [evidence], successfulRuns: 1, failedRuns: 0,
    };
    const { proof } = await this.inspect(b, entry);
    check(proof.runs[0].success);
    return this.save(b, author, "propose", entry);
  }

  async review(scope: ExperienceScope, ref: ExecutionExperienceRef) {
    const b = binding(scope, ref);
    const reviewer = await this.principal(b, "review");
    const entry = this.current(b);
    check(entry.status === "candidate" && reviewer !== entry.author);
    const { proof } = await this.inspect(b, entry);
    check(proof.runs.every((run) => run.success));
    return this.save(b, reviewer, "review", { ...entry, reviewer, status: "reviewed", revision: entry.revision + 1 });
  }

  /** A fresh run verifies a reviewed script or records the outcome of reuse.
   * Failed outcomes are retained and suspend the script immediately. */
  async record(scope: ExperienceScope, ref: ExecutionExperienceRef, evidence: string) {
    const b = binding(scope, ref);
    check(key(evidence));
    const entry = this.current(b);
    const operation = entry.status === "reviewed" ? "verify" : "record";
    const actor = await this.principal(b, operation);
    check((entry.status === "reviewed" && actor !== entry.author) || entry.status === "verified");
    const next = { ...entry, revision: entry.revision + 1, evidenceRefs: [...entry.evidenceRefs, evidence] };
    const { proof } = await this.inspect(b, next);
    check(proof.runs.every((r) => r.evidenceRef === evidence || r.success));
    if (proof.runs.every((r) => r.success)) {
      next.status = "verified";
      next.successfulRuns++;
    } else {
      next.status = "deprecated";
      next.invalidation = "result-mismatch";
      next.failedRuns++;
    }
    return this.save(b, actor, operation, next);
  }

  async invalidate(scope: ExperienceScope, ref: ExecutionExperienceRef, reason: Invalidation) {
    const b = binding(scope, ref);
    check(["upgrade", "layout", "lost-target", "correction", "result-mismatch", "evidence-expired", "revoked"].includes(reason));
    const actor = await this.principal(b, "invalidate");
    const entry = this.current(b);
    check(entry.status !== "revoked");
    return this.save(b, actor, "invalidate", {
      ...entry, revision: entry.revision + 1, status: reason === "revoked" ? "revoked" : "deprecated", invalidation: reason,
    });
  }

  /** Advisory projection only. The caller still needs a new decision basis
   * and the normal execution authority check at the point of dispatch. */
  async rebind(scope: ExperienceScope, ref: ExecutionExperienceRef): Promise<BoundExecutionExperience | undefined> {
    try {
      const b = binding(scope, ref);
      const actor = await this.principal(b, "reuse");
      const entry = this.current(b);
      check(entry.status === "verified" && entry.reviewer && entry.reviewer !== entry.author &&
        entry.successfulRuns >= 2 && entry.successfulRuns === entry.evidenceRefs.length && entry.failedRuns === 0);
      const { targets, proof } = await this.inspect(b, entry);
      check(proof.preconditionsMet === true && proof.runs.every((r) => r.success));
      check(await this.principal(b, "reuse") === actor && isDeepStrictEqual(this.current(b), entry));
      const { preconditions, expectedEffects, failureConditions, recovery } = entry;
      return {
        ...b.ref, summary: entry.intent, canAct: false,
        plan: { preconditions, expectedEffects, failureConditions, recovery,
          steps: entry.steps.map(({ action, target }) => ({ action, target: targets.get(target)! })) },
      };
    } catch {
      // Missing permission, incompatible version, stale evidence or a damaged
      // store must not disclose another scope's experience or offer a plan.
      return undefined;
    }
  }
}
