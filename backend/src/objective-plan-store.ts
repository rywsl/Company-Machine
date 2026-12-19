import type { AsyncBusinessStore } from "./async-db";
import { AsyncWarehouse } from "./legacy/async-warehouse";
import { FactoryError } from "./legacy/errors";
import { canonicalBytes, canonicalJson, digestBytes, utcIso } from "./legacy/foundation";
import type { Snapshot } from "./legacy/snapshot";
import { ObjectiveContractAuthority } from "./objective-authority";
import { ObjectiveBudgetLedger } from "./objective-budget";
import { ObjectiveTaskDispatchStore, type ObjectiveWorkerBinding } from "./objective-dispatch";
import { validateObjectivePlan, type ObjectivePlanContext } from "./objective-plan";
import { insertIgnore } from "./sql";
import type { AsyncStateDatabase } from "./state-database";

type Claim = { cycleId: string; inboxId: string; claimToken: string };
type Grant = ObjectivePlanContext["grant"] & { expires_at: string; max_cycle_s: number; extensions?: { policies: string[] } };
type ObjectiveRow = { id: string; asset_id: string; grant_json: string; standards: string; state: string; active_cycle: string | null; next_due_at: string };
type CycleRow = { id: string; objective_id: string; number: number; state: string; plan_asset: string | null;
  checks: string; evidence: string; context: string; watermark: number | string | bigint; created_at: string };
type RunSample = { id: string; epoch: string; line: string; state: string };
type Observation = {
  kind: string; requires: string[]; evidence: { kind: string; id: string }[];
  data: { objective_id: string; cycle_id: string; watermark: number; epoch: string; recent_runs: RunSample[] };
};

function invalidState(cycle: CycleRow): never {
  throw new FactoryError("OBJECTIVE_STATE_INVALID", "目标周期不能提交此计划", { id: cycle.id, state: cycle.state, operation: "commit_plan" });
}

function forbidden(cycleId: string, reason: string): never {
  throw new FactoryError("OBJECTIVE_FORBIDDEN", "目标计划提交未获授权", { id: cycleId, reason });
}

async function readObservation(db: AsyncStateDatabase, target: ObjectiveRow, cycle: CycleRow, epoch: string, id: string) {
  await db.query("UPDATE asset_records SET id=id WHERE id=?").run(id);
  const row = await db.query<{ document: string; by_actor: string }>(
    "SELECT document,by_actor FROM asset_records WHERE id=? AND released_at IS NULL",
  ).get(id);
  const observation = row && JSON.parse(row.document) as Observation;
  const data = observation?.data;
  const stale = row?.by_actor !== "system:objective-discovery" || observation?.kind !== "evidence"
    || "asset:" + digestBytes(canonicalBytes(observation)) !== id || data?.objective_id !== target.id || data.cycle_id !== cycle.id
    || data.epoch !== epoch || data.watermark !== Number(cycle.watermark) || canonicalJson(observation.requires) !== canonicalJson([target.asset_id]);
  if (stale) throw new FactoryError("OBJECTIVE_EVIDENCE_INVALID", "目标周期没有有效的系统观察", { cycle_id: cycle.id, reason: "observation-unavailable" });
  const rows = await db.query<{ kind: string; ref_id: string }>("SELECT kind,ref_id FROM asset_edges WHERE asset_id=?").all(id);
  const edges = new Set(rows.map(({ kind, ref_id }) => kind + ":" + ref_id));
  const samples = new Map(data.recent_runs.map((sample) => [sample.id, sample]));
  if (!edges.has("requires:" + target.asset_id) || observation.evidence.some((item) => item.kind !== "run"
    || !edges.has("run:" + item.id) || !samples.has(item.id)) || samples.size !== observation.evidence.length) {
    throw new FactoryError("OBJECTIVE_EVIDENCE_INVALID", "系统观察的来源索引已损坏", { cycle_id: cycle.id, reason: "observation-lineage-mismatch" });
  }
  return samples;
}

async function readSample(db: AsyncStateDatabase, sample: RunSample, grant: Grant) {
  if (!grant.lines.includes(sample.line) || !["SUCCEEDED", "FAILED", "CANCELLED"].includes(sample.state)) return;
  return db.query<{ outputs: string }>(
    "SELECT outputs FROM runs WHERE id=? AND line=? AND epoch=? AND state=? AND sink_mode<>'dry-run'",
  ).get(sample.id, sample.line, sample.epoch, sample.state);
}

function cycleResult(cycle: CycleRow, target: ObjectiveRow) {
  return { id: cycle.id, objective_id: cycle.objective_id, number: Number(cycle.number), state: cycle.state,
    plan_asset: cycle.plan_asset, checks: JSON.parse(cycle.checks), evidence: JSON.parse(cycle.evidence), next_due_at: target.next_due_at };
}

export async function commitObjectivePlan(store: AsyncBusinessStore, snapshot: Snapshot, claim: Claim, input: unknown, closeoutBoundUsd: number | null,
  validateWorker?: (snapshot: Snapshot, worker: ObjectiveWorkerBinding) => void, foremanProfileDigest?: string) {
  const assets = await ObjectiveContractAuthority.open(store.db, store.clock);
  const budget = await ObjectiveBudgetLedger.open(store.db, store.clock);
  const dispatches = closeoutBoundUsd === null ? undefined : await ObjectiveTaskDispatchStore.open(store.db, store.clock);
  return store.transaction(async (db) => {
    await db.query('UPDATE epoch_pointers SET "commit"="commit" WHERE name=?').run("active");
    const active = await db.query<{ epoch: string }>('SELECT "commit" AS epoch FROM epoch_pointers WHERE name=?').get("active");
    if (active?.epoch !== snapshot.epoch) throw new FactoryError("ASSET_CONTEXT_STALE", "目标周期提交时 Registry 已变化", { id: claim.cycleId });
    const relation = await db.query<{ objective_id: string }>("SELECT objective_id FROM objective_cycle_inboxes WHERE cycle_id=? AND inbox_id=?")
      .get(claim.cycleId, claim.inboxId);
    if (!relation) forbidden(claim.cycleId, "foreman-cycle-mismatch");
    await db.query("UPDATE objectives SET state=state WHERE id=?").run(relation.objective_id);
    await db.query("UPDATE foreman_outbox SET status=status WHERE id=?").run(claim.inboxId);
    const owner = await db.query("SELECT id FROM foreman_outbox WHERE id=? AND status='claimed' AND claim_token=?")
      .get(claim.inboxId, claim.claimToken);
    if (!owner || !await store.validHarnessHost("foreman",claim.inboxId,db)) forbidden(claim.cycleId, "foreman-claim-lost");
    const target = await db.query<ObjectiveRow>("SELECT * FROM objectives WHERE id=?").get(relation.objective_id);
    const cycle = await db.query<CycleRow>("SELECT * FROM objective_cycles WHERE id=? AND objective_id=?").get(claim.cycleId, relation.objective_id);
    if (!target || !cycle) throw new FactoryError("OBJECTIVE_NOT_FOUND", "找不到目标周期", { id: claim.cycleId });
    const grant = JSON.parse(target.grant_json) as Grant;
    const at = utcIso(store.clock.now());
    if (target.state !== "active" || grant.expires_at <= at) forbidden(cycle.id, "authorization-stopped");
    if (!cycle.plan_asset && (target.active_cycle !== cycle.id || cycle.state !== "discovering"
      || Date.parse(at) - Date.parse(cycle.created_at) >= grant.max_cycle_s * 1_000)) invalidState(cycle);
    const context = JSON.parse(cycle.context) as { epoch: string; observation_asset: string };
    if (context.epoch !== snapshot.epoch) throw new FactoryError("ASSET_CONTEXT_STALE", "目标周期固定的 Registry 已变化", { id: cycle.id });
    const objective = await assets.getObjective(target.asset_id, db);
    const { standards_digest: contract } = await assets.requireAuthorized(objective.document.data.contract, snapshot, db);
    const policies = Object.fromEntries((grant.extensions?.policies ?? []).map((key) => [key, digestBytes(canonicalBytes(snapshot.doc(key)))]));
    if (canonicalJson({ contract, policies }) !== target.standards) {
      throw new FactoryError("ASSET_CONTEXT_STALE", "目标固定的验收标准已变化", { id: target.id });
    }
    const samples = await readObservation(db, target, cycle, context.epoch, context.observation_asset);
    const approvedRuns = new Map<string, { outputs: string }>();
    for (const sample of samples.values()) {
      const run = await readSample(db, sample, grant);
      if (!run) throw new FactoryError("OBJECTIVE_EVIDENCE_INVALID", "观察引用的运行已无法核验", { cycle_id: cycle.id, reason: "run-unavailable" });
      approvedRuns.set(sample.id, run);
    }
    const outputIds = new Set([...approvedRuns.values()].flatMap(({ outputs }) =>
      Object.values(JSON.parse(outputs) as Record<string, string[]>).flat()));
    // Read only sealed Warehouse entries linked to a run in the original observation.
    const warehouse = new AsyncWarehouse(snapshot.root, db, store.clock);
    const validated = await validateObjectivePlan(input, {
      cycleId: cycle.id, objectiveAssetId: target.asset_id, epoch: context.epoch, snapshot, grant,
      canReference: async ({ kind, id }) => kind === "asset" ? id === target.asset_id || id === context.observation_asset
        : kind === "run" && approvedRuns.has(id),
      readInputBean: async ({ id }) => outputIds.has(id) ? warehouse.get(id) : undefined,
    });
    const plan = validated.document;
    if (plan.data.observations.some(({ asset_id }) => asset_id !== context.observation_asset)
      || plan.data.candidates.some(({ evidence }) => evidence.some((id) => id !== context.observation_asset))) {
      throw new FactoryError("OBJECTIVE_EVIDENCE_INVALID", "计划必须引用本周期的系统观察", { cycle_id: cycle.id, reason: "observation-scope-mismatch" });
    }
    if (cycle.plan_asset) {
      if (cycle.plan_asset !== validated.id) invalidState(cycle);
      return cycleResult(cycle, target);
    }
    const work = plan.data.disposition === "work";
    if (work) {
      if (closeoutBoundUsd === null || !dispatches || !validateWorker) forbidden(cycle.id, "objective-dispatch-unavailable");
      await budget.reserve(target.id, "objective-closeout:" + cycle.id, closeoutBoundUsd, db);
      for (const task of plan.data.tasks) {
        await dispatches.stage(db, snapshot, { cycleId: cycle.id, objectiveId: target.id, planAsset: validated.id, grant }, task, validateWorker);
      }
    }
    await db.query(insertIgnore(db.dialect ?? "sqlite", "asset_records", ["id", "document", "by_actor", "created_at"], ["id"]))
      .run(validated.id, canonicalJson(plan), "foreman", at);
    const edgeInsert = insertIgnore(db.dialect ?? "sqlite", "asset_edges", ["asset_id", "kind", "ref_id"], ["asset_id", "kind", "ref_id"]);
    for (const id of plan.requires) await db.query(edgeInsert).run(validated.id, "requires", id);
    for (const id of plan.beans) await db.query(edgeInsert).run(validated.id, "bean", id);
    for (const reference of plan.evidence) await db.query(edgeInsert).run(validated.id, reference.kind, reference.id);
    const state = work ? "executing" : plan.data.disposition;
    await db.query("UPDATE objective_cycles SET state=?,plan_asset=?,finished_at=?,context=? WHERE id=? AND state='discovering'")
      .run(state, validated.id, work ? null : at,
        work && foremanProfileDigest ? canonicalJson({ ...context, foreman_profile_digest: foremanProfileDigest }) : cycle.context, cycle.id);
    const nextDue = work ? target.next_due_at : utcIso(new Date(Date.parse(at) + plan.data.review_after_s * 1_000));
    if (!work) await db.query("UPDATE objectives SET active_cycle=NULL,reason=?,next_due_at=?,updated_at=? WHERE id=?")
      .run(state, nextDue, at, target.id);
    await store.appendEventInTransaction(db, "objective.plan.committed", {
      objective_id: target.id, cycle_id: cycle.id, plan_asset: validated.id, state,
    });
    if (state === "blocked") await store.appendEventInTransaction(db, "objective.cycle.blocked", { objective_id: target.id, cycle_id: cycle.id });
    return cycleResult({ ...cycle, state, plan_asset: validated.id }, { ...target, next_due_at: nextDue });
  });
}
