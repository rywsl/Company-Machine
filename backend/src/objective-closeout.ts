import type { AsyncBusinessStore } from "./async-db";
import { objectiveLogin, type ObjectiveLogin } from "./foreman-host";
import { isLocalObjectiveProfile } from "./objective-discovery";
import { FactoryError } from "./legacy/errors";
import { canonicalBytes, canonicalJson, digestBytes, randomUuid, utcIso } from "./legacy/foundation";
import type { Snapshot } from "./legacy/snapshot";
import { ObjectiveContractAuthority } from "./objective-authority";
import { ObjectiveBudgetLedger } from "./objective-budget";
import type { ObjectiveTaskResult } from "./objective-dispatch";
import { evaluateObjectiveContract } from "./objective-evaluation";
import { insertIgnore } from "./sql";
import type { AsyncStateDatabase } from "./state-database";

type Evaluation = Awaited<ReturnType<typeof evaluateObjectiveContract>>;
type Candidate = { id: string; subject: string; task_id: string; run_id: string; state: string };
type Case = { name: string; kind: "job"; subject: string; tags: string[]; uses_target: boolean; assert: string };

export type ObjectiveCloseoutRequest = {
  cycle_id: string;
  objective_id: string;
  plan_asset: string;
  epoch: string;
  foreman_profile_digest?: string;
  task_results: ObjectiveTaskResult[];
  cases: Case[];
  candidates: Candidate[];
};

type Options = {
  store: AsyncBusinessStore;
  selectEvidence: (snapshot: Snapshot, request: ObjectiveCloseoutRequest, signal: AbortSignal, login?:ObjectiveLogin) => Promise<unknown>;
};
type Cycle = {
  id: string; objective_id: string; asset_id: string; plan_asset: string; context: string; created_at: string; grant_json: string;
};
type Claim = Cycle & { generation: number; claim_until: string; login?:ObjectiveLogin };
type Result = { state: "completed" | "failed"; checks: unknown[]; evidence: Evaluation["evidence"]; reason: string };

const leaseSeconds = 610;
const maxCloseoutAttempts = 3;
const maxCandidates = 64;
const readyCycle = `
  SELECT cycle.id,cycle.objective_id,cycle.context,cycle.created_at,cycle.plan_asset,target.asset_id,target.grant_json
  FROM objective_cycles AS cycle JOIN objectives AS target ON target.id=cycle.objective_id AND target.active_cycle=cycle.id
  LEFT JOIN objective_closeout_claims AS claim ON claim.cycle_id=cycle.id
  WHERE cycle.state='executing' AND target.state='active' AND cycle.plan_asset IS NOT NULL
    AND (claim.cycle_id IS NULL OR (claim.generation<? AND claim.claim_until<=?))
    AND EXISTS (SELECT 1 FROM objective_dispatches AS task WHERE task.cycle_id=cycle.id)
    AND NOT EXISTS (SELECT 1 FROM objective_dispatches AS task WHERE task.cycle_id=cycle.id AND task.state NOT IN ('done','failed'))
    AND NOT EXISTS (
      SELECT 1 FROM objective_dispatches AS task
      LEFT JOIN objective_task_results AS receipt ON receipt.cycle_id=task.cycle_id AND receipt.task_id=task.task_id
      WHERE task.cycle_id=cycle.id AND task.state='done' AND receipt.run_id IS NULL
    )
`;

function failure(reason: string): Result {
  return { state: "failed", reason, checks: [{ passed: false, reason }], evidence: {} };
}

function leaseDeadline(cycle: Cycle): number {
  const grant = JSON.parse(cycle.grant_json) as { expires_at: string; max_cycle_s: number };
  return Math.min(Date.parse(grant.expires_at), Date.parse(cycle.created_at) + grant.max_cycle_s * 1_000);
}

export class OfflineObjectiveCloseout {
  private readonly owner = randomUuid();
  private current?: { controller: AbortController; done: Promise<void> };
  private closed = false;

  private constructor(private readonly options: Options, private readonly authority: ObjectiveContractAuthority, private readonly budget: ObjectiveBudgetLedger) {}

  static async open(options: Options): Promise<OfflineObjectiveCloseout> {
    const { db, clock } = options.store;
    await db.exec(`CREATE TABLE IF NOT EXISTS objective_closeout_claims (
      cycle_id VARCHAR(128) PRIMARY KEY, owner VARCHAR(128) NOT NULL, generation BIGINT NOT NULL, claim_until VARCHAR(64) NOT NULL
    )`);
    const authority = await ObjectiveContractAuthority.open(db, clock);
    const budget = await ObjectiveBudgetLedger.open(db, clock);
    return new OfflineObjectiveCloseout(options, authority, budget);
  }

  async hasReady(): Promise<boolean> {
    if (this.closed || this.current) return false;
    const { db, clock } = this.options.store;
    return Boolean(await db.query(readyCycle + " LIMIT 1").get(maxCloseoutAttempts, utcIso(clock.now())));
  }

  /** Await the entire turn while the caller retains its active snapshot checkout. */
  async tick(snapshot: Snapshot): Promise<void> {
    if (this.closed || this.current) return;
    const controller = new AbortController();
    const done = this.run(snapshot, controller).finally(() => { this.current = undefined; });
    this.current = { controller, done };
    return done;
  }

  async close(): Promise<void> {
    this.closed = true;
    const current = this.current;
    if (!current) return;
    current.controller.abort();
    await Promise.allSettled([current.done]);
  }

  private async lockEpoch(db: AsyncStateDatabase, snapshot: Snapshot): Promise<boolean> {
    await db.query('UPDATE epoch_pointers SET "commit"="commit" WHERE name=?').run("active");
    return (await db.query<{ epoch: string }>('SELECT "commit" AS epoch FROM epoch_pointers WHERE name=?').get("active"))?.epoch === snapshot.epoch;
  }

  private async claim(snapshot: Snapshot): Promise<Claim | undefined> {
    const { store } = this.options;
    const now = store.clock.now();
    const at = utcIso(now);
    const pending = await store.db.query<Cycle>(readyCycle + " ORDER BY cycle.created_at,cycle.id LIMIT 1").get(maxCloseoutAttempts, at);
    if (!pending) return;
    return store.transaction(async (db) => {
      if (!await this.lockEpoch(db, snapshot)) return;
      await db.query("UPDATE objectives SET state=state WHERE id=?").run(pending.objective_id);
      const cycle = await db.query<Cycle>(readyCycle + " AND cycle.id=?").get(maxCloseoutAttempts, at, pending.id);
      if (!cycle) return;
      const deadline = Math.min(leaseDeadline(cycle), now.getTime() + leaseSeconds * 1_000);
      if (!Number.isFinite(deadline) || deadline <= now.getTime()) return;
      const reserve = await db.query<{ amount_microusd: string | number | bigint }>(
        "SELECT amount_microusd FROM budget_entries WHERE scope=? AND operation_id=? AND kind='reserve'",
      ).get("objective:" + cycle.objective_id, "objective-closeout:" + cycle.id);
      if (!reserve || Number(reserve.amount_microusd) !== 0) return;
      const prior = await db.query<{ generation: number | string | bigint }>("SELECT generation FROM objective_closeout_claims WHERE cycle_id=?").get(cycle.id);
      const generation = Number(prior?.generation ?? 0) + 1;
      if (!Number.isSafeInteger(generation)) throw new Error("objective closeout generation exhausted");
      const claim_until = utcIso(new Date(deadline));
      let login:ObjectiveLogin;
      if(store.harnessHost) {
        const profile=(await store.listHarnessProfiles(db)).find(item=>item.role==="foreman");
        if(!profile)return;
        if(isLocalObjectiveProfile(profile)) {
          login=await objectiveLogin(store,db,profile,"factory",claim_until);
          if(!login)return;
        }
      }
      if (prior) await db.query("UPDATE objective_closeout_claims SET owner=?,generation=?,claim_until=? WHERE cycle_id=?")
        .run(this.owner, generation, claim_until, cycle.id);
      else await db.query("INSERT INTO objective_closeout_claims(cycle_id,owner,generation,claim_until) VALUES (?,?,?,?)")
        .run(cycle.id, this.owner, generation, claim_until);
      return { ...cycle, generation, claim_until, login };
    });
  }

  private async request(snapshot: Snapshot, claim: Claim): Promise<ObjectiveCloseoutRequest | undefined> {
    const { db } = this.options.store;
    const context = JSON.parse(claim.context) as { epoch: string; foreman_profile_digest?: string };
    if (context.epoch !== snapshot.epoch) throw new FactoryError("ASSET_CONTEXT_STALE", "目标收尾使用的 Registry 已变化", { id: claim.id });
    const target = await this.authority.getObjective(claim.asset_id);
    const contract = target.document.data.contract;
    await this.authority.requireAuthorized(contract, snapshot);
    const asset = await db.query<{ document: string }>("SELECT document FROM asset_records WHERE id=? AND released_at IS NULL").get(contract);
    if (!asset) return;
    const cases = (JSON.parse(asset.document) as { data: { cases: Case[] } }).data.cases;
    const missingResult = await db.query(`
      SELECT task.task_id FROM objective_dispatches AS task
      LEFT JOIN run_requests AS request ON request.cycle_id=task.cycle_id AND request.task_id=task.task_id
      LEFT JOIN runs AS execution ON execution.id=request.run_id
      LEFT JOIN objective_task_results AS receipt ON receipt.cycle_id=task.cycle_id AND receipt.task_id=task.task_id
        AND receipt.run_id=execution.id AND receipt.state=execution.state AND receipt.epoch=execution.epoch AND receipt.objective_id=?
      LEFT JOIN events AS terminal_event ON terminal_event.id=receipt.event_id AND terminal_event.seq=receipt.event_seq
        AND terminal_event.run_id=receipt.run_id AND terminal_event.kind='run.state'
      WHERE task.cycle_id=? AND (task.state='failed' OR terminal_event.id IS NULL) LIMIT 1
    `).get(claim.objective_id, claim.id);
    if (missingResult) return;
    const receipts = await db.query<Omit<ObjectiveTaskResult, "kind" | "event_seq"> & { event_seq: number | bigint | string }>(`
      SELECT receipt.* FROM objective_task_results AS receipt
      JOIN objective_dispatches AS task ON task.cycle_id=receipt.cycle_id AND task.task_id=receipt.task_id
        AND task.plan_asset=? AND task.epoch=receipt.epoch AND task.state='done'
      WHERE receipt.cycle_id=? AND receipt.objective_id=? AND receipt.epoch=?
      ORDER BY receipt.task_id LIMIT ?
    `).all(claim.plan_asset, claim.id, claim.objective_id, snapshot.epoch, maxCandidates + 1);
    if (!receipts.length || receipts.length > maxCandidates) return;
    const task_results = receipts.map((receipt): ObjectiveTaskResult => ({
      kind: "objective_task_result", ...receipt, event_seq: Number(receipt.event_seq),
    }));
    const rows = await db.query<Omit<Candidate, "subject"> & { station: string }>(`
      SELECT job.id,job.station,job.state,task.task_id,run.id AS run_id
      FROM objective_dispatches AS task
      JOIN run_requests AS request ON request.cycle_id=task.cycle_id AND request.task_id=task.task_id
      JOIN runs AS run ON run.id=request.run_id
      JOIN run_nodes AS node ON node.run_id=run.id AND node.cache_hit=0
      JOIN jobs AS job ON job.id=node.job_id
        AND ((node.state='DONE' AND job.state='SEALED') OR (node.state='FAILED' AND job.state='DEAD'))
      JOIN execution_origins AS origin ON origin.kind='job' AND origin.execution_id=job.id AND origin.parent_kind='run'
        AND origin.parent_id=run.id AND origin.cycle_id=task.cycle_id AND origin.task_id=task.task_id
      WHERE task.cycle_id=? AND task.plan_asset=? AND task.epoch=? AND task.state='done' AND origin.objective_id=?
      ORDER BY task.task_id,job.id LIMIT ?
    `).all(claim.id, claim.plan_asset, snapshot.epoch, claim.objective_id, maxCandidates + 1);
    const candidates = rows.map(({ station, ...info }) => ({ ...info, subject: "station:" + station.replace(/^Station:/, "") }));
    if (candidates.length > maxCandidates || cases.length > maxCandidates || cases.some(({ subject }) => !candidates.some((candidate) => candidate.subject === subject))) return;
    return { cycle_id: claim.id, objective_id: claim.objective_id, plan_asset: claim.plan_asset, epoch: snapshot.epoch,
      ...(context.foreman_profile_digest ? { foreman_profile_digest: context.foreman_profile_digest } : {}), task_results, cases, candidates };
  }

  private async run(snapshot: Snapshot, controller: AbortController) {
    const claim = await this.claim(snapshot);
    if (!claim || controller.signal.aborted) return claim?.login?.release();
    claim.login?.watch(()=>controller.abort());
    const remaining = Date.parse(claim.claim_until) - this.options.store.clock.now().getTime();
    const deadline = setTimeout(() => controller.abort(), Math.max(0, remaining));
    let request: ObjectiveCloseoutRequest | undefined;
    let stale = false;
    let evidence: unknown;
    let reason = "objective-evidence-unavailable";
    try {
      try { request = await this.request(snapshot, claim); }
      catch (error) {
        if (!(error instanceof FactoryError)) throw error;
        if (!["ASSET_CONTEXT_STALE", "ASSET_NOT_AUTHORIZED", "ASSET_NOT_FOUND"].includes(error.code)) throw error;
        stale = true;
      }
      if (request && !controller.signal.aborted) {
        try { evidence = await this.options.selectEvidence(snapshot, request, controller.signal, claim.login); }
        catch { reason = "objective-evidence-selection-failed"; }
      }
      if (controller.signal.aborted) return;
      await this.finish(snapshot, claim, evidence, reason, stale);
    } finally { clearTimeout(deadline); await claim.login?.release(); }
  }

  private async finish(snapshot: Snapshot, claim: Claim, selection: unknown, noEvidenceReason: string, stale: boolean) {
    const { store } = this.options;
    return store.transaction(async (db) => {
      const epochUnchanged = await this.lockEpoch(db, snapshot);
      await db.query("UPDATE objectives SET state=state WHERE id=?").run(claim.objective_id);
      const now = store.clock.now();
      const at = utcIso(now);
      const current = await db.query<Cycle>(`
        SELECT cycle.id,cycle.objective_id,cycle.context,cycle.created_at,cycle.plan_asset,target.asset_id,target.grant_json
        FROM objective_cycles AS cycle JOIN objectives AS target ON target.id=cycle.objective_id AND target.active_cycle=cycle.id
        JOIN objective_closeout_claims AS lease ON lease.cycle_id=cycle.id
        WHERE cycle.id=? AND cycle.state='executing' AND target.state='active'
          AND lease.owner=? AND lease.generation=? AND lease.claim_until=? AND lease.claim_until>?
      `).get(claim.id, this.owner, claim.generation, claim.claim_until, at);
      if (!current || current.plan_asset !== claim.plan_asset || current.context !== claim.context || leaseDeadline(current) <= now.getTime()) return;
      if(claim.login&&!await claim.login.valid(db))return;
      let result = failure(noEvidenceReason);
      if (!epochUnchanged || stale) {
        stale = true;
        result = failure("standards_stale");
      } else if (selection !== undefined) {
        try {
          const evaluated = await evaluateObjectiveContract(db, this.authority, snapshot, claim.id, selection);
          result = { state: evaluated.passed ? "completed" : "failed", evidence: evaluated.evidence,
            checks: evaluated.checks, reason: evaluated.passed ? "completed" : "contract_failed" };
        } catch (error) {
          if (!(error instanceof FactoryError)) throw error;
          if (["ASSET_CONTEXT_STALE", "ASSET_NOT_AUTHORIZED", "ASSET_NOT_FOUND"].includes(error.code)) {
            stale = true;
            result = failure("standards_stale");
          } else if (error.code === "OBJECTIVE_EVIDENCE_INVALID") {
            // Leave the current lease in place so recovery can retry after it
            // expires. Discovery closes the cycle at its existing deadline.
            await store.appendEventInTransaction(db, "objective.closeout.evidence.rejected", {
              cycle_id: claim.id, objective_id: claim.objective_id, code: error.code,
              generation: claim.generation, retryable: claim.generation < maxCloseoutAttempts,
            });
            return;
          } else throw error;
        }
      }
      const planRecord = await db.query<{ document: string }>("SELECT document FROM asset_records WHERE id=? AND released_at IS NULL").get(claim.plan_asset);
      const plan = planRecord && JSON.parse(planRecord.document) as { data?: { review_after_s?: number } };
      const { every_s: grantInterval } = JSON.parse(current.grant_json) as { every_s: number };
      const review = plan && "asset:" + digestBytes(canonicalBytes(plan)) === claim.plan_asset ? plan.data?.review_after_s : undefined;
      const interval = typeof review === "number" && Number.isSafeInteger(review) && review >= grantInterval && review <= 86_400 ? review : grantInterval;
      const nextDue = utcIso(new Date(now.getTime() + interval * 1_000));
      for (const { kind, id } of Object.values(result.evidence)) {
        await db.query(insertIgnore(db.dialect ?? "sqlite", "asset_edges", ["asset_id", "kind", "ref_id"], ["asset_id", "kind", "ref_id"]))
          .run(claim.plan_asset, kind, id);
      }
      await this.budget.finish(claim.objective_id, "objective-closeout:" + claim.id, "release", 0, db);
      await db.query("UPDATE objective_cycles SET state=?,checks=?,evidence=?,finished_at=? WHERE id=? AND state='executing'")
        .run(result.state, canonicalJson(result.checks), canonicalJson(result.evidence), at, claim.id);
      await db.query("UPDATE objectives SET state=?,active_cycle=NULL,reason=?,next_due_at=?,updated_at=? WHERE id=? AND active_cycle=?")
        .run(stale ? "paused" : "active", result.reason, nextDue, at, claim.objective_id, claim.id);
      await store.appendEventInTransaction(db, "objective.cycle." + result.state, {
        cycle_id: claim.id, objective_id: claim.objective_id, plan_asset: claim.plan_asset, reason: result.reason,
      });
    });
  }
}
