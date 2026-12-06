import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { ContainerProvider } from "../../runtime/podman";
import { selectedContainerProvider } from "../../runtime/selected";
import { governanceLimits, object } from "./change-facts";
import { GovernanceSafeMode, runMetrics, sloViolation } from "./change-rollout";
import { changeSignoffPolicy, type ChangeSignoffMode } from "./change-signoff";
import { ChangeStageLease, initChangeStageLeases } from "./change-stage-lease";
import { runShadowWith, type ShadowExecution } from "./change-shadow";
import { verificationReject, verifyChangeSet, type VerificationContracts, type VerificationOutcome } from "./change-verification";
import type { ChangeSet, ChangeSetStore } from "./changesets";
import { ContractRunner } from "./contract";
import { ConversionStore } from "./conversion-requests";
import { hasLateBlockedRuns, prepareConversionRebuild, rebuildResolvedRuns } from "./conversion-rebuild";
import { FactoryError } from "./errors";
import { writeGovernanceEvent } from "./event-sequence";
import { canonicalJson, parseDuration, utcIso } from "./foundation";
import { Runner } from "./runner";
import type { Snapshot } from "./snapshot";
import { ServiceGateway } from "./service-gateway";

type Data = Record<string, unknown>;
type AdvanceMode = "manual" | "tick" | "continue";
type Options = {
  provider?: () => ContainerProvider | Promise<ContainerProvider>;
  contracts?: (snapshot: Snapshot) => VerificationContracts | Promise<VerificationContracts>;
  shadow?: ShadowExecution;
  timeoutSeconds?: number;
};

function observationPending(report: Data): boolean {
  return report.stage !== "observe" || (report.ok !== true && report.ok !== 1);
}

function continuationPending(state: string, report: Data): boolean {
  return (state === "shadow" && report.ok === true) || state === "canary" ||
    (state === "active" && observationPending(report));
}

export class ChangeSetStages {
  private readonly safeMode: GovernanceSafeMode;

  constructor(readonly store: ChangeSetStore, readonly options: Options = {}) {
    initChangeStageLeases(store.context.db);
    this.safeMode = new GovernanceSafeMode(store.context);
  }

  async tick(): Promise<ChangeSet[]> {
    this.safeMode.evaluate();
    await this.store.epochs.syncRefs();
    const rows = this.store.context.db.query<{ id: string; state: string; report: string }>(
      "SELECT id,state,report FROM changesets ORDER BY id",
    ).all().filter((row) => {
      if (["draft", "verifying", "verified", "shadow", "canary"].includes(row.state)) return true;
      if (row.state !== "active") return false;
      try { return observationPending(object(JSON.parse(row.report))); }
      catch { return true; }
    });
    const changed: ChangeSet[] = [];
    for (const { id } of rows) {
      const advanced = await this.advanceOne(id, "tick");
      if (advanced) changed.push(advanced);
    }
    const epoch = this.store.epochs.pointers().active;
    if (epoch) {
      const active = this.store.context.db.query<{ id: string }>("SELECT id FROM changesets WHERE state='active' AND \"commit\"=? ORDER BY activated_at DESC LIMIT 1").get(epoch);
      if (active && hasLateBlockedRuns(this.store.context, epoch, active.id)) {
        const lease = ChangeStageLease.acquire(this.store.context.db, active.id);
        if (lease) {
          try {
            const snapshot = await this.store.epochs.materializeCurrent(epoch);
            const rebuild = prepareConversionRebuild(this.store.context);
            lease.write(() => {
              if (this.store.epochs.pointers().active === epoch) rebuildResolvedRuns(this.store.context, snapshot, active.id, rebuild);
            });
          } finally { lease.close(); }
        }
      }
    }
    return changed;
  }

  async continueAccepted(): Promise<ChangeSet[]> {
    // Retry Git mirror updates even if a prior invocation committed a terminal
    // stage before it could publish the refs.
    await this.store.epochs.syncRefs();
    const rows = this.store.context.db.query<{ id: string; state: string; report: string }>(
      "SELECT id,state,report FROM changesets WHERE state IN ('shadow','canary','active') ORDER BY id",
    ).all();
    const changed: ChangeSet[] = [];
    for (const { id, state, report } of rows) {
      if (!continuationPending(state, object(JSON.parse(report)))) continue;
      const advanced = await this.advanceOne(id, "continue");
      if (advanced) changed.push(advanced);
    }
    return changed;
  }

  async advance(id: string): Promise<ChangeSet> {
    return (await this.advanceOne(id, "manual"))!;
  }

  private async advanceOne(id: string, mode: AdvanceMode): Promise<ChangeSet | undefined> {
    const lease = ChangeStageLease.acquire(this.store.context.db, id);
    if (!lease) {
      if (mode !== "manual") return;
      throw new FactoryError("CHANGESET_STATE_INVALID", "变更已有推进进程", { id });
    }
    try {
      const before = this.store.get(id);
      if (mode === "continue" && !continuationPending(before.state, before.report)) return;
      const after = await this.advanceLocked(lease, before, mode !== "manual");
      if (mode === "manual" || (after && (after.state !== before.state || canonicalJson(after.report) !== canonicalJson(before.report)))) return after;
    } finally {
      lease.close();
    }
  }

  private async advanceLocked(lease: ChangeStageLease, change: ChangeSet, fromTick: boolean): Promise<ChangeSet | undefined> {
    if (change.state === "draft") change = lease.write(() => this.transition(change, "verifying", { stage: "verifying", ok: null, code: null, detail: {} }));
    if (change.state === "verifying") return this.verify(lease, change);
    if (change.state === "verified" || (change.state === "shadow" && change.report.ok !== true)) return this.shadow(lease, change);
    if (change.state === "shadow") return this.afterShadow(lease, change);
    if (change.state === "canary") return this.canary(lease, change);
    if (change.state === "active") return this.observe(lease, change, !fromTick);
    if (change.state === "rolled-back" || change.state === "rejected") await this.store.epochs.syncRefs();
    if (!fromTick) throw new FactoryError("CHANGESET_STATE_INVALID", "当前状态不能推进", { id: change.id, state: change.state });
  }

  private safeModeHolds(change: ChangeSet): boolean {
    return Number(change.risk_tier?.slice(1)) >= 2 && this.safeMode.evaluate().on;
  }

  private async verify(lease: ChangeStageLease, change: ChangeSet): Promise<ChangeSet> {
    const { epochs, context } = this.store;
    const base = await epochs.materializeCurrent(change.base_epoch);
    let candidate: Snapshot;
    try { candidate = await epochs.materializeCurrent(change.commit); }
    catch (error) {
      if (error instanceof FactoryError && error.code === "REGISTRY_INVALID") {
        const rejected = verificationReject(error.code, { diags: error.detail.diags ?? [] });
        return lease.write(() => this.transition(change, rejected.state, rejected.report));
      }
      throw error;
    }
    const outcome = await verifyChangeSet(context, change, base, candidate, () => this.contracts(candidate), this.options.timeoutSeconds ?? 60);
    return lease.write(() => this.transition(change, outcome.state, outcome.report, outcome));
  }

  private async shadow(lease: ChangeStageLease, change: ChangeSet): Promise<ChangeSet> {
    const { epochs, context } = this.store;
    if (this.safeModeHolds(change)) return lease.write(() => this.wait(change, "safe-mode"));
    if (change.base_epoch !== epochs.current()) {
      const rejected = lease.write(() => this.rejectStale(change));
      await epochs.syncRefs();
      return rejected;
    }
    const active = await epochs.materializeCurrent(change.base_epoch);
    const candidate = await epochs.materializeCurrent(change.commit);
    const rollout = object(object(change.document.spec).rollout);
    const shadow = object(rollout.shadow);
    const goldenOnly = change.risk_tier === "T1" && shadow.runs === undefined;
    const claimed = lease.write(() => {
      if (this.safeModeHolds(change)) return { change: this.wait(change, "safe-mode"), run: false };
      if (epochs.current() !== change.base_epoch) return { change: this.rejectStale(change), run: false };
      if (change.state === "verified") {
        const configPath = join(context.root, "factory.json");
        const config = existsSync(configPath) ? object(JSON.parse(readFileSync(configPath, "utf8"))) : {};
        const mode = changeSignoffPolicy(config)(change.risk_tier ?? "");
        if (mode === "review" && change.reviews_required > 0 && this.store.approvals(change.id, candidate).length < change.reviews_required) {
          return { change: this.wait(change, "reviews", mode), run: false };
        }
        if (mode === "human") {
          const signoff = this.store.signoffOf(change.id);
          if (!signoff) return { change: this.wait(change, "signoff", mode), run: false };
          if (signoff.decision === "deny") {
            const { reason: _previousReason, ...report } = change.report;
            return { change: this.transition(change, "rejected", { ...report, signoff: mode, ok: false, code: "SIGNOFF_DENIED", detail: { by: signoff.by } }), run: false };
          }
        }
      }
      const count = context.db.query<{ id: string; state: string; report: string }>(
        "SELECT id,state,report FROM changesets WHERE id <> ?",
      ).all(change.id).filter((row) => {
        if (row.state === "shadow" || row.state === "canary") return true;
        if (row.state !== "active") return false;
        try {
          const report = JSON.parse(row.report) as Record<string, unknown>;
          return !(report.stage === "observe" && (report.ok === true || report.ok === 1));
        } catch { return true; }
      }).length;
      const pointer = epochs.pointers().candidate;
      if (count >= governanceLimits().concurrent_rollouts || (pointer && pointer !== change.commit)) return { change: this.wait(change, "queued"), run: false };
      if (!epochs.updateRolloutPointers(change.base_epoch, change.commit, "stage")) return { change: this.rejectStale(change), run: false };
      const { reason: _previousReason, signoff: _previousSignoff, ...report } = change.report;
      return { change: change.state === "shadow" ? change : this.transition(change, "shadow", { ...report, stage: "shadow", ok: null, code: null }), run: true };
    });
    if (!claimed.run) {
      if (claimed.change.state === "rejected") await epochs.syncRefs();
      return claimed.change;
    }
    change = claimed.change;
    await epochs.syncRefs();
    const run = this.options.shadow ?? runShadowWith(this.runner, (snapshot) => this.contracts(snapshot));
    let detail: Data;
    let ok = false;
    try {
      const result = await run(change, candidate, active, goldenOnly);
      detail = result;
      ok = result.ok && Number.isFinite(result.spent_usd) && result.spent_usd >= 0 &&
        result.spent_usd <= Number(shadow.budget_usd ?? 0) && result.regressions.length === 0;
    } catch (error) {
      if (!(error instanceof FactoryError)) throw error;
      detail = { cause: error.code };
    }
    const result = lease.write(() => {
      if (change.base_epoch !== epochs.current()) return this.rejectStale(change);
      if (!ok) epochs.updateRolloutPointers(change.base_epoch, change.commit, "discard");
      return this.transition(change, ok ? "shadow" : "rejected", { ...change.report, stage: "shadow", ok, code: ok ? null : "SHADOW_FAILED", detail });
    });
    if (result.state === "rejected") await epochs.syncRefs();
    return result;
  }

  /** Called inside the stage lease's transaction. */
  private wait(change: ChangeSet, reason: string, signoff?: ChangeSignoffMode): ChangeSet {
    if (change.report.reason === reason && change.report.signoff === signoff) return change;
    const { db, clock } = this.store.context;
    if (this.store.get(change.id).state !== change.state) throw new FactoryError("CHANGESET_STATE_INVALID", "变更已被其他进程推进", { id: change.id });
    const { signoff: _previousSignoff, ...report } = change.report;
    db.query("UPDATE changesets SET report=?, updated_at=? WHERE id=?")
      .run(canonicalJson({ ...report, reason, ...(signoff ? { signoff } : {}) }), utcIso(clock.now()), change.id);
    return this.store.get(change.id);
  }

  private async afterShadow(lease: ChangeStageLease, change: ChangeSet): Promise<ChangeSet> {
    if (this.store.freezeUntil()) return lease.write(() => this.wait(change, "freeze"));
    if (!Array.isArray(change.report.stages) || !change.report.stages.includes("canary")) return this.completeRollout(lease, change, "promote");
    const canary = lease.write(() => {
      if (this.safeModeHolds(change)) return this.wait(change, "safe-mode");
      const pointers = this.store.epochs.pointers();
      if (pointers.active !== change.base_epoch || pointers.candidate !== change.commit) {
        return this.rejectStale(change);
      }
      return this.transition(change, "canary", { ...change.report, stage: "canary", ok: null, code: null, detail: {} }, undefined, "stage");
    });
    await this.store.epochs.syncRefs();
    return canary;
  }

  private async canary(lease: ChangeStageLease, change: ChangeSet): Promise<ChangeSet> {
    const rollout = object(object(change.document.spec).rollout);
    const minimum = Number(object(rollout.canary).min_runs ?? 1) * Number(change.report.multiplier ?? 1);
    const metrics = runMetrics(this.store.context, change.commit, change.stage_started_at ?? change.updated_at);
    const violation = metrics.runs >= minimum ? sloViolation(metrics, object(rollout.slo)) : undefined;
    if (violation) return this.completeRollout(lease, change, "discard", violation);
    if (this.safeModeHolds(change)) return lease.write(() => this.wait(change, "safe-mode"));
    if (metrics.runs < minimum) return lease.write(() => this.wait(change, "samples"));
    if (this.store.freezeUntil()) return lease.write(() => this.wait(change, "freeze"));
    return this.completeRollout(lease, change, "promote");
  }

  private async observe(lease: ChangeStageLease, change: ChangeSet, syncRefs: boolean): Promise<ChangeSet> {
    // Retry publishing durable SQLite pointers after an interrupted ref update.
    if (syncRefs) await this.store.epochs.syncRefs();
    if (change.report.stage === "observe" && change.report.ok === true) return change;
    const rollout = object(object(change.document.spec).rollout);
    const multiplier = Number(change.report.multiplier ?? 1);
    const minimum = rollout.canary === undefined ? 1 : Number(object(rollout.canary).min_runs ?? 1) * multiplier;
    const started = change.activated_at ?? change.updated_at;
    const elapsedMs = this.store.context.clock.now().getTime() - Date.parse(started);
    const finished = elapsedMs >= parseDuration(String(rollout.observe ?? "1h")) * multiplier * 1_000;
    const metrics = runMetrics(this.store.context, change.commit, started);
    const violation = sloViolation(metrics, object(rollout.slo));
    if (violation && (finished || metrics.runs >= minimum)) return this.completeRollout(lease, change, "rollback", violation);
    if (!finished) return change;
    return lease.write(() => this.transition(change, "active", { ...change.report, stage: "observe", ok: true, code: null, detail: { metrics } }));
  }

  private rejectStale(change: ChangeSet): ChangeSet {
    this.store.epochs.updateRolloutPointers(change.base_epoch, change.commit, "discard");
    return this.transition(change, "rejected", { ...change.report, ok: false, code: "CHANGESET_STALE",
      detail: { base_epoch: change.base_epoch, active: this.store.epochs.current() } });
  }

  private async completeRollout(lease: ChangeStageLease, change: ChangeSet, outcome: "promote" | "discard" | "rollback", violation?: Data): Promise<ChangeSet> {
    const { epochs, context } = this.store;
    const candidate = outcome === "promote" ? await epochs.materializeCurrent(change.commit) : undefined;
    const restored = outcome === "rollback" ? await epochs.materializeCurrent(change.base_epoch) : undefined;
    // MySQL DDL implicitly commits. Finish schema preparation before fencing pointer and stage writes.
    const rebuild = candidate && prepareConversionRebuild(context);
    const conversions = restored && new ConversionStore(context);
    const completed = lease.write(() => {
      if (outcome === "promote" && this.safeModeHolds(change)) return this.wait(change, "safe-mode");
      if (!epochs.updateRolloutPointers(change.base_epoch, change.commit, outcome)) return this.rejectStale(change);
      if (candidate && rebuild) {
        rebuild.conversions.resolveMatching(change.id, candidate);
        rebuildResolvedRuns(context, candidate, change.id, rebuild);
        return this.transition(change, "active", { ...change.report, stage: "active", ok: true, code: null, detail: {} }, undefined, "active");
      }
      if (restored && conversions) conversions.restoreAfterRollback(change.id, restored);
      return this.transition(change, "rolled-back", { ...change.report, ok: false, code: "SLO_ROLLBACK", detail: violation ?? {} });
    });
    await epochs.syncRefs();
    return completed;
  }

  private runner = async (snapshot: Snapshot): Promise<Runner> => {
    const provider = this.options.provider ? await this.options.provider() : selectedContainerProvider();
    return new Runner(this.store.context, snapshot, provider, { gateway: new ServiceGateway(this.store.context, snapshot) });
  };

  private async contracts(snapshot: Snapshot): Promise<VerificationContracts> {
    return this.options.contracts ? this.options.contracts(snapshot) : new ContractRunner(await this.runner(snapshot));
  }

  /** Called inside the stage lease's transaction. */
  private transition(current: ChangeSet, to: string, report: Data, outcome?: VerificationOutcome, stamp?: "stage" | "active"): ChangeSet {
    const { db, clock, ids } = this.store.context;
    const at = utcIso(clock.now());
    if (this.store.get(current.id).state !== current.state) throw new FactoryError("CHANGESET_STATE_INVALID", "变更已被其他进程推进", { id: current.id });
    delete report.reason;
    db.query(`UPDATE changesets SET state = ?, report = ?, updated_at = ?, risk_tier = ?, reviews_required = ?,
      proposer_runtime = ?, stage_started_at = ?, activated_at = ? WHERE id = ?`)
      .run(to, canonicalJson(report), at, outcome?.tier ?? current.risk_tier, outcome?.reviews ?? current.reviews_required,
        outcome?.runtime === undefined ? current.proposer_runtime : outcome.runtime,
        stamp ? at : current.stage_started_at, stamp === "active" ? at : current.activated_at, current.id);
    writeGovernanceEvent(db, ids.new("ev"), at, "changeset.state", { id: current.id, from: current.state, to, code: report.code ?? null });
    return this.store.get(current.id);
  }
}
