import type { DesktopPerceptionScope } from "./desktop-perception";
import { FactoryError } from "./legacy/errors";
import { canonicalBytes, canonicalJson, digestBytes } from "./legacy/foundation";

export type VerifiedExecutionScope = Readonly<DesktopPerceptionScope & {
  kind: "desktop" | "browser";
  attempt: number;
}>;

export type ExecutionGrant = Readonly<{
  taskRevision: number;
  authorityEpoch: number;
  sourceGeneration: string;
  controlDomain: string;
}>;

type Approval = (scope: VerifiedExecutionScope, request: unknown, digest: string, grant: ExecutionGrant) => Promise<boolean>;
export interface ExecutionApproval {
  approve: Approval;
  approveRecovery?: Approval;
}

type Fence = {
  owner: string;
  epoch: number;
  controller: AbortController;
};

function check(value: unknown): asserts value {
  if (!value) throw new FactoryError("EXECUTION_AUTHORITY_DENIED", "当前任务、来源或控制权已失效，无法继续操作");
}

function freeze(value: unknown, depth = 0): unknown {
  check(depth <= 32);
  if (!value || typeof value !== "object") return value;
  for (const [key, child] of Object.entries(value)) {
    check(key !== "__proto__" && key !== "constructor" && key !== "prototype");
    freeze(child, depth + 1);
  }
  return Object.freeze(value);
}

function owner(scope: VerifiedExecutionScope) {
  const { businessSystemId, projectId, unitId, runId, unitRunId, surfaceId, kind, attempt } = scope;
  const ids = [businessSystemId, projectId, unitId, runId, unitRunId, surfaceId];
  check(ids.every((id) => typeof id === "string" && id.trim() && id.length <= 512));
  check((kind === "desktop" || kind === "browser") && Number.isSafeInteger(attempt) && attempt >= 0);
  return canonicalJson([...ids, kind, attempt]);
}

// One per trusted runtime. A control domain is a real input device or a
// browser channel. Surface aliases and different attempts can share a domain.
// Durable unknown actions remain fenced separately by the MCU segment journal.
export class ExecutionAuthority {
  private readonly pending = new Map<string, Fence>();
  private readonly revoked = new Map<string, number>();

  constructor(private readonly approval: ExecutionApproval) {}

  takeover(controlDomain: string, throughEpoch?: number): void {
    const fence = this.pending.get(controlDomain);
    const epoch = Math.max(fence?.epoch ?? -1, throughEpoch ?? -1);
    if (epoch >= 0) this.revoked.set(controlDomain, Math.max(epoch, this.revoked.get(controlDomain) ?? -1));
    fence?.controller.abort();
  }

  interrupt(scope: VerifiedExecutionScope): void {
    const id = owner(scope);
    for (const fence of this.pending.values()) {
      if (fence.owner === id) fence.controller.abort();
    }
  }

  async reserve(scope: VerifiedExecutionScope, plan: unknown, grant: ExecutionGrant, active: () => Promise<boolean>) {
    const { request, ...control } = await this.acquire("dispatch", scope, plan, grant, active);
    return { ...control, plan: request };
  }

  async reserveRecovery(scope: VerifiedExecutionScope, recovery: unknown, grant: ExecutionGrant, active: () => Promise<boolean>) {
    const { request, ...control } = await this.acquire("reconcile", scope, recovery, grant, active);
    return { ...control, recovery: request };
  }

  /** A topology correction shares the physical control fence, but carries no
   * plan or recovery capability. Only the trusted host can grant annotation. */
  async reserveCorrection(scope: VerifiedExecutionScope, grant: ExecutionGrant & {
    permissions: Readonly<{ observe: boolean; annotate: boolean }>;
  }, active: () => Promise<boolean>) {
    check(scope.kind === "desktop" && grant.permissions.observe === true && grant.permissions.annotate === true);
    const permit = await this.acquire("correction", scope, {}, grant, active);
    return { active: permit.active, signal: permit.signal, release: permit.release };
  }

  private async acquire(
    purpose: "dispatch" | "reconcile" | "correction", caller: VerifiedExecutionScope, value: unknown,
    grant: ExecutionGrant, liveGrant: () => Promise<boolean>,
  ) {
    const scope = Object.freeze({ ...caller });
    const binding = Object.freeze({ ...grant });
    const { sourceGeneration, controlDomain, taskRevision, authorityEpoch } = binding;
    const id = owner(scope);
    check([sourceGeneration, controlDomain].every((v) => typeof v === "string" && v.trim() && v.length <= 512));
    check([taskRevision, authorityEpoch].every((v) => Number.isSafeInteger(v) && v >= 0));
    check(authorityEpoch > (this.revoked.get(controlDomain) ?? -1));
    check(value && typeof value === "object" && !Array.isArray(value));
    // Snapshot before the first await, then approve the exact request handed
    // to the driver. Scope and purpose are part of the approval identity.
    const bytes = canonicalBytes(value);
    check(bytes.length <= 1_048_576);
    const request = freeze(JSON.parse(new TextDecoder().decode(bytes)));
    if (purpose === "dispatch") {
      const basis = (request as { basis?: Record<string, unknown> }).basis;
      check(basis && basis.taskRevision === taskRevision && basis.authorityEpoch === authorityEpoch &&
        basis.surfaceGeneration === sourceGeneration);
    }
    const digest = digestBytes(canonicalBytes({ purpose, scope, binding, request }));
    const authorize = purpose === "dispatch" ? this.approval.approve : this.approval.approveRecovery;
    if (purpose !== "correction") check(typeof authorize === "function");
    if (this.pending.has(controlDomain))
      throw new FactoryError("EXECUTION_CONTROL_BUSY", "同一输入控制范围仍有待核实的执行段");
    const fence = { owner: id, epoch: authorityEpoch, controller: new AbortController() };
    const { signal } = fence.controller;
    this.pending.set(controlDomain, fence);
    const current = () => this.pending.get(controlDomain) === fence && !signal.aborted;
    const release = () => {
      fence.controller.abort();
      if (this.pending.get(controlDomain) === fence) this.pending.delete(controlDomain);
    };
    // Revocation must also wake an approval or grant check that never
    // resolves. The late result cannot re-enter the dispatch path.
    const authorized = async (pending: Promise<boolean>) => {
      let cancel!: () => void;
      const interrupted = new Promise<boolean>((resolve) => {
        cancel = () => resolve(false);
        signal.addEventListener("abort", cancel, { once: true });
        if (signal.aborted) cancel();
      });
      try {
        return await Promise.race([pending, interrupted]) === true && current();
      } finally {
        signal.removeEventListener("abort", cancel);
      }
    };
    const active = async () => {
      try {
        if (current() && await authorized(liveGrant())) return true;
      } catch { /* Lost contact with the authorization service. */ }
      fence.controller.abort();
      return false;
    };
    try {
      check(await active());
      if (purpose !== "correction") {
        check(await authorized(authorize!.call(this.approval, scope, request, digest, binding)));
        check(await active());
      }
      return Object.freeze({ request, digest, active, signal, release });
    } catch (error) {
      release();
      throw error;
    }
  }
}
