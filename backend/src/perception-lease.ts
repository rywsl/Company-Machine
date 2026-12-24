import { randomUuid, SystemClock, type Clock } from "./legacy/foundation";
import {
  PerceptionBudgetLedger,
  restrictPerceptionBudget,
  type PerceptionBudget,
  type PerceptionBudgetUsage,
} from "./perception-budget";

export type PerceptionMode = "off" | "on_demand" | "watch" | "continuous" | "interactive";
export type PerceptionPermission =
  | "observe"
  | "pixels"
  | "continuous"
  | "annotate"
  | "experience"
  | "input"
  | "execute"
  | "persist";
export type PerceptionPermissions = Readonly<Record<PerceptionPermission, boolean>>;
export type SharingPolicy = "private" | "capture";

/** Complete identity binding for a single task attempt and source generation. */
export type PerceptionLeaseScope = Readonly<{
  businessId: string;
  projectId: string;
  agentId: string;
  taskId: string;
  runId: string;
  attemptId: string;
  surfaceId: string;
  sourceGeneration: string;
  isolationDomain: string;
}>;

/** Authorization is provided by the trusted host and is never agent supplied. */
export type PerceptionLeaseGrant = Readonly<{
  permissions: PerceptionPermissions;
  budget: PerceptionBudget;
  sharingPolicy: SharingPolicy;
  sourceGeneration: string;
  isolationDomain: string;
}>;

export type PerceptionLease = Readonly<{
  leaseId: string;
  businessId: string;
  projectId: string;
  agentId: string;
  taskId: string;
  runId: string;
  attemptId: string;
  surfaceId: string;
  sourceGeneration: string;
  mode: PerceptionMode;
  purpose: string;
  focus: readonly string[];
  permissions: PerceptionPermissions;
  budget: PerceptionBudget;
  isolationDomain: string;
  sharingPolicy: SharingPolicy;
  createdAt: number;
  expiresAt: number;
  status: "active" | "paused" | "expired" | "revoked" | "closed";
}>;

export type PerceptionLeaseManagerOptions = Readonly<{
  authorize: (scope: PerceptionLeaseScope) => Promise<PerceptionLeaseGrant | undefined>;
  clock?: Clock;
  maxDurationMs?: number;
}>;
export type StartPerceptionLease = Readonly<{
  scope: PerceptionLeaseScope;
  mode: PerceptionMode;
  purpose: string;
  focus: readonly string[];
  durationMs?: number;
  budget?: Partial<PerceptionBudget>;
}>;

type Entry = { lease: PerceptionLease; ledger: PerceptionBudgetLedger; hardExpiresAt: number };
const permissions: readonly PerceptionPermission[] = [
  "observe", "pixels", "continuous", "annotate", "experience", "input", "execute", "persist",
];
const modes: readonly PerceptionMode[] = ["off", "on_demand", "watch", "continuous", "interactive"];
const scopeKeys: readonly (keyof PerceptionLeaseScope)[] = [
  "businessId", "projectId", "agentId", "taskId", "runId", "attemptId", "surfaceId", "sourceGeneration", "isolationDomain",
];

export class PerceptionLeaseError extends Error {
  constructor(readonly code: "INVALID" | "DENIED" | "EXPIRED" | "REVOKED" | "CLOSED" | "BUDGET") {
    super(`PERCEPTION_LEASE_${code}`);
    this.name = "PerceptionLeaseError";
  }
}

function validateScope(scope: PerceptionLeaseScope) {
  if (!scope || scopeKeys.some((key) => typeof scope[key] !== "string" || !scope[key].trim()))
    throw new PerceptionLeaseError("INVALID");
}
function sameScope(a: PerceptionLeaseScope, b: PerceptionLeaseScope) {
  return scopeKeys.every((key) => a[key] === b[key]);
}
function freezePermissions(value: PerceptionPermissions): PerceptionPermissions {
  if (!value || permissions.some((permission) => typeof value[permission] !== "boolean"))
    throw new PerceptionLeaseError("INVALID");
  return Object.freeze(Object.fromEntries(permissions.map((permission) => [permission, value[permission]])) as Record<PerceptionPermission, boolean>);
}
function validIntent(mode: PerceptionMode, purpose: string, focus: readonly string[]) {
  if (!modes.includes(mode) || typeof purpose !== "string" || !purpose.trim() || !Array.isArray(focus) ||
      focus.some((item) => typeof item !== "string" || !item.trim())) throw new PerceptionLeaseError("INVALID");
}
function narrowerPermissions(old: PerceptionPermissions, next: PerceptionPermissions): PerceptionPermissions {
  return freezePermissions(Object.fromEntries(permissions.map((permission) => [permission, old[permission] && next[permission]])) as Record<PerceptionPermission, boolean>);
}
function activeWithPermission(lease: PerceptionLease, permission: PerceptionPermission) {
  return lease.status === "active" && lease.permissions[permission];
}
function requiresContinuous(mode: PerceptionMode) {
  return mode === "watch" || mode === "continuous" || mode === "interactive";
}

/** Host-owned lease lifecycle and permission boundary for perception work. */
export class PerceptionLeaseManager {
  private readonly entries = new Map<string, Entry>();
  private readonly clock: Clock;
  private readonly maxDurationMs: number;
  private closed = false;

  constructor(private readonly options: PerceptionLeaseManagerOptions) {
    this.clock = options.clock ?? new SystemClock();
    this.maxDurationMs = options.maxDurationMs ?? 60 * 60_000;
    if (!Number.isSafeInteger(this.maxDurationMs) || this.maxDurationMs <= 0)
      throw new RangeError("maxDurationMs must be a positive safe integer");
  }

  private now() {
    const value = this.clock.now().getTime();
    if (!Number.isFinite(value)) throw new PerceptionLeaseError("INVALID");
    return value;
  }

  private expire(entry: Entry) {
    if ((entry.lease.status === "active" || entry.lease.status === "paused") && this.now() >= entry.lease.expiresAt)
      entry.lease = Object.freeze({ ...entry.lease, status: "expired" });
    return entry.lease;
  }

  private async grant(scope: PerceptionLeaseScope, prior?: PerceptionLease): Promise<PerceptionLeaseGrant> {
    validateScope(scope);
    const grant = await this.options.authorize(Object.freeze({ ...scope }));
    if (!grant) throw new PerceptionLeaseError("DENIED");
    if (grant.sourceGeneration !== scope.sourceGeneration || grant.isolationDomain !== scope.isolationDomain)
      throw new PerceptionLeaseError("DENIED");
    if (grant.sharingPolicy !== "private" && grant.sharingPolicy !== "capture")
      throw new PerceptionLeaseError("INVALID");
    const nextPermissions = freezePermissions(grant.permissions);
    const effectivePermissions = prior ? narrowerPermissions(prior.permissions, nextPermissions) : nextPermissions;
    const budget = prior
      ? restrictPerceptionBudget(restrictPerceptionBudget(prior.budget, grant.budget), prior.budget)
      : restrictPerceptionBudget(grant.budget);
    return Object.freeze({
      permissions: effectivePermissions,
      budget,
      sharingPolicy: prior?.sharingPolicy === "private" ? "private" : grant.sharingPolicy,
      sourceGeneration: scope.sourceGeneration,
      isolationDomain: scope.isolationDomain,
    });
  }

  private setStatus(entry: Entry, status: PerceptionLease["status"]) {
    entry.lease = Object.freeze({ ...entry.lease, status });
    return entry.lease;
  }

  async start(input: StartPerceptionLease): Promise<PerceptionLease> {
    if (this.closed) throw new PerceptionLeaseError("CLOSED");
    validateScope(input.scope);
    validIntent(input.mode, input.purpose, input.focus);
    const grant = await this.grant(input.scope);
    if (this.closed) throw new PerceptionLeaseError("CLOSED");
    if (!grant.permissions.observe || (requiresContinuous(input.mode) && !grant.permissions.continuous))
      throw new PerceptionLeaseError("DENIED");
    const now = this.now();
    const ceiling = Math.min(grant.budget.maxLeaseDurationMs, this.maxDurationMs);
    const duration = input.durationMs ?? ceiling;
    if (!Number.isSafeInteger(duration) || duration <= 0 || duration > ceiling) throw new PerceptionLeaseError("DENIED");
    const budget = input.budget ? restrictPerceptionBudget(grant.budget, input.budget) : grant.budget;
    const lease: PerceptionLease = Object.freeze({
      leaseId: randomUuid(), ...input.scope, mode: input.mode, purpose: input.purpose.trim(), focus: Object.freeze([...input.focus]),
      permissions: grant.permissions, budget, isolationDomain: input.scope.isolationDomain,
      sharingPolicy: grant.sharingPolicy, createdAt: now, expiresAt: now + duration, status: "active",
    });
    const entry: Entry = {
      lease, hardExpiresAt: now + ceiling,
      ledger: new PerceptionBudgetLedger(budget, () => this.now()),
    };
    this.entries.set(lease.leaseId, entry);
    return lease;
  }

  private entry(leaseId: string) {
    const entry = this.entries.get(leaseId);
    if (!entry) throw new PerceptionLeaseError("DENIED");
    return entry;
  }

  async update(leaseId: string, update: Partial<Pick<StartPerceptionLease, "mode" | "purpose" | "focus" | "durationMs" | "budget">>) {
    const entry = this.entry(leaseId);
    const lease = this.expire(entry);
    if (lease.status !== "active") throw new PerceptionLeaseError(lease.status === "expired" ? "EXPIRED" : "REVOKED");
    const scope = this.scopeOf(lease);
    const grant = await this.grant(scope, lease);
    if (this.entries.get(leaseId) !== entry || entry.lease !== lease || this.closed)
      throw new PerceptionLeaseError(this.closed ? "CLOSED" : "REVOKED");
    const mode = update.mode ?? lease.mode;
    const purpose = update.purpose ?? lease.purpose;
    const focus = update.focus ?? lease.focus;
    validIntent(mode, purpose, focus);
    if (!grant.permissions.observe || (requiresContinuous(mode) && !grant.permissions.continuous))
      throw new PerceptionLeaseError("DENIED");
    const budget = update.budget ? restrictPerceptionBudget(grant.budget, update.budget) : grant.budget;
    const expiresAt = update.durationMs === undefined
      ? Math.min(lease.expiresAt, lease.createdAt + budget.maxLeaseDurationMs, entry.hardExpiresAt)
      : this.expiryFrom(lease, budget, update.durationMs, entry.hardExpiresAt);
    if (expiresAt <= this.now()) throw new PerceptionLeaseError("EXPIRED");
    entry.ledger.restrictBudget(budget);
    entry.lease = Object.freeze({ ...lease, mode, purpose: purpose.trim(), focus: Object.freeze([...focus]), permissions: grant.permissions, budget, expiresAt });
    return entry.lease;
  }

  private expiryFrom(lease: PerceptionLease, budget: PerceptionBudget, durationMs: number, hardExpiresAt: number) {
    if (!Number.isSafeInteger(durationMs) || durationMs <= 0 || durationMs > budget.maxLeaseDurationMs)
      throw new PerceptionLeaseError("DENIED");
    const expiresAt = Math.min(this.now() + durationMs, hardExpiresAt);
    if (expiresAt <= this.now() || expiresAt <= lease.createdAt) throw new PerceptionLeaseError("EXPIRED");
    return expiresAt;
  }

  async renew(leaseId: string, durationMs?: number) {
    const entry = this.entry(leaseId);
    const lease = this.expire(entry);
    if (lease.status !== "active") throw new PerceptionLeaseError(lease.status === "expired" ? "EXPIRED" : "REVOKED");
    const grant = await this.grant(this.scopeOf(lease), lease);
    if (this.entries.get(leaseId) !== entry || entry.lease !== lease || this.closed)
      throw new PerceptionLeaseError(this.closed ? "CLOSED" : "REVOKED");
    if (!grant.permissions.observe) throw new PerceptionLeaseError("DENIED");
    const duration = durationMs ?? lease.budget.maxLeaseDurationMs;
    const expiresAt = this.expiryFrom(lease, grant.budget, duration, entry.hardExpiresAt);
    entry.lease = Object.freeze({ ...lease, expiresAt, permissions: grant.permissions, budget: grant.budget });
    entry.ledger.restrictBudget(grant.budget);
    return entry.lease;
  }

  private scopeOf(lease: PerceptionLease): PerceptionLeaseScope {
    return Object.freeze({
      businessId: lease.businessId, projectId: lease.projectId, agentId: lease.agentId,
      taskId: lease.taskId, runId: lease.runId, attemptId: lease.attemptId,
      surfaceId: lease.surfaceId, sourceGeneration: lease.sourceGeneration, isolationDomain: lease.isolationDomain,
    });
  }

  status(leaseId: string) {
    const entry = this.entries.get(leaseId);
    return entry ? this.expire(entry) : undefined;
  }

  assert(leaseId: string, scope: PerceptionLeaseScope, permission: PerceptionPermission): boolean {
    const entry = this.entry(leaseId);
    const lease = this.expire(entry);
    validateScope(scope);
    if (!sameScope(this.scopeOf(lease), scope)) throw new PerceptionLeaseError("DENIED");
    if (lease.status === "expired") throw new PerceptionLeaseError("EXPIRED");
    if (lease.status === "revoked" || lease.status === "paused") throw new PerceptionLeaseError("REVOKED");
    if (lease.status !== "active") throw new PerceptionLeaseError("CLOSED");
    if (!permissions.includes(permission) || !activeWithPermission(lease, permission)) throw new PerceptionLeaseError("DENIED");
    return true;
  }

  beginDecision(leaseId: string, decisionId?: string) {
    const entry = this.entry(leaseId);
    if (this.expire(entry).status !== "active") throw new PerceptionLeaseError("EXPIRED");
    entry.ledger.beginDecision(decisionId);
  }

  charge(leaseId: string, usage: PerceptionBudgetUsage, decisionId?: string) {
    const entry = this.entry(leaseId);
    if (this.expire(entry).status !== "active") return false;
    return entry.ledger.charge(usage, decisionId);
  }

  canCharge(leaseId: string, usage: PerceptionBudgetUsage, decisionId?: string) {
    const entry = this.entry(leaseId);
    return this.expire(entry).status === "active" && entry.ledger.canCharge(usage, decisionId);
  }

  pause(leaseId: string) {
    const entry = this.entry(leaseId);
    if (this.expire(entry).status !== "active") throw new PerceptionLeaseError("EXPIRED");
    return this.setStatus(entry, "paused");
  }

  async resume(leaseId: string) {
    const entry = this.entry(leaseId);
    const lease = this.expire(entry);
    if (lease.status !== "paused") throw new PerceptionLeaseError(lease.status === "expired" ? "EXPIRED" : "REVOKED");
    const grant = await this.grant(this.scopeOf(lease), lease);
    if (this.entries.get(leaseId) !== entry || entry.lease !== lease || this.closed)
      throw new PerceptionLeaseError(this.closed ? "CLOSED" : "REVOKED");
    if (!grant.permissions.observe || (requiresContinuous(lease.mode) && !grant.permissions.continuous))
      throw new PerceptionLeaseError("DENIED");
    entry.lease = Object.freeze({ ...lease, status: "active", permissions: grant.permissions, budget: grant.budget });
    entry.ledger.restrictBudget(grant.budget);
    return entry.lease;
  }

  stop(leaseId: string) {
    const entry = this.entry(leaseId);
    if (entry.lease.status !== "closed") this.setStatus(entry, "closed");
    return entry.lease;
  }

  revoke(scope?: PerceptionLeaseScope) {
    if (scope) validateScope(scope);
    let count = 0;
    for (const entry of this.entries.values()) {
      if (entry.lease.status !== "closed" && (!scope || sameScope(this.scopeOf(entry.lease), scope))) {
        this.setStatus(entry, "revoked");
        count++;
      }
    }
    return count;
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    for (const entry of this.entries.values()) if (entry.lease.status !== "closed") this.setStatus(entry, "closed");
  }
}
