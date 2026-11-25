import { FactoryError } from "./legacy/errors";
import { SystemClock, utcIso, type Clock } from "./legacy/foundation";
import { requireObjectiveRestoreAcceptance } from "./objective-grants";
import { asyncTableColumns, type AsyncStateDatabase } from "./state-database";

type Release = { objective_id: string; transfer_id: string; released_by: string; released_at: string };
const operationalTables = [
  "objective_cycles", "objective_cycle_inboxes", "foreman_outbox", "objective_dispatches", "objective_closeout_claims",
  "execution_origins", "run_requests", "run_node_jobs", "runs", "jobs", "job_events", "service_operations", "receipts",
] as const;

function refuse(objective_id: string, reason: string): never {
  throw new FactoryError("OBJECTIVE_STATE_INVALID", "源端目标尚不能释放所有权", { objective_id, reason });
}

async function requireDrained(db: AsyncStateDatabase, id: string, at: string): Promise<void> {
  for (const table of operationalTables) {
    if (!(await asyncTableColumns(db, table)).size) refuse(id, "source_schema_incomplete");
  }
  const remaining = await db.query<{ reason: string }>(`
    WITH owned_runs AS (
      SELECT execution_id AS id FROM execution_origins WHERE objective_id=? AND kind='run'
      UNION
      SELECT request.run_id AS id FROM run_requests AS request
      JOIN objective_cycles AS cycle ON cycle.id=request.cycle_id WHERE cycle.objective_id=?
    ), owned_jobs AS (
      SELECT execution_id AS id FROM execution_origins WHERE objective_id=? AND kind='job'
      UNION
      SELECT node.job_id AS id FROM run_node_jobs AS node JOIN owned_runs AS owned ON owned.id=node.run_id
    ), blockers AS (
      SELECT 'unfinished_cycle' AS reason FROM objective_cycles WHERE objective_id=? AND state IN ('discovering','executing')
      UNION ALL
      SELECT 'planner_pending' FROM objective_cycle_inboxes AS inbox JOIN foreman_outbox AS mail ON mail.id=inbox.inbox_id
      WHERE inbox.objective_id=? AND mail.status IN ('queued','claimed')
      UNION ALL
      SELECT 'dispatch_pending' FROM objective_dispatches AS dispatch JOIN objective_cycles AS cycle ON cycle.id=dispatch.cycle_id
      WHERE cycle.objective_id=? AND dispatch.state IN ('pending','claimed')
      UNION ALL
      SELECT 'closeout_pending' FROM objective_closeout_claims AS claim JOIN objective_cycles AS cycle ON cycle.id=claim.cycle_id
      WHERE cycle.objective_id=? AND claim.claim_until>?
      UNION ALL
      SELECT 'unfinished_run' FROM owned_runs AS owned LEFT JOIN runs ON runs.id=owned.id
      WHERE runs.id IS NULL OR runs.state NOT IN ('SUCCEEDED','FAILED','CANCELLED')
      UNION ALL
      SELECT 'unfinished_job' FROM owned_jobs AS owned LEFT JOIN jobs ON jobs.id=owned.id
      WHERE jobs.id IS NULL OR jobs.state NOT IN ('SEALED','DEAD')
      UNION ALL
      SELECT 'service_unresolved' FROM service_operations AS operation JOIN owned_jobs AS owned ON owned.id=operation.job_id
      WHERE operation.state NOT IN ('prepared','completed')
      UNION ALL
      SELECT 'legacy_service_unverified' FROM job_events AS event JOIN owned_jobs AS owned ON owned.id=event.job_id
      WHERE event.kind IN ('service.submit.started','service.submit')
        AND NOT EXISTS (SELECT 1 FROM service_operations AS operation WHERE operation.job_id=event.job_id)
      UNION ALL
      SELECT 'sink_unresolved' FROM receipts AS receipt JOIN owned_jobs AS owned ON owned.id=receipt.job_id
      WHERE receipt.status IN ('claimed','published','failed')
      UNION ALL
      SELECT 'budget_unsettled' FROM budget_entries AS reservation WHERE reservation.scope=? AND reservation.kind='reserve'
        AND NOT EXISTS (SELECT 1 FROM budget_entries AS terminal WHERE terminal.scope=reservation.scope
          AND terminal.operation_id=reservation.operation_id AND terminal.kind IN ('settle','release'))
    )
    SELECT reason FROM blockers ORDER BY reason LIMIT 1
  `).get(id, id, id, id, id, id, id, at, "objective:" + id);
  if (remaining) refuse(id, remaining.reason);
  if ((await asyncTableColumns(db, "objective_model_requests")).size && await db.query(`
    SELECT 1 FROM objective_model_requests WHERE objective_id=? AND settled_at IS NULL LIMIT 1
  `).get(id)) refuse(id, "model_request_unsettled");
}

export async function releaseObjectiveSource(db: AsyncStateDatabase, objectiveId: string, transferId: string, by: string,
  clock: Clock = new SystemClock()): Promise<Release> {
  if (db.dialect !== "postgres" && db.dialect !== "mysql") refuse(objectiveId, "remote_source_required");
  const actor = by.trim();
  if (!actor || actor.length > 255 || /[\u0000-\u001f\u007f]/.test(actor) || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(transferId)) {
    throw new FactoryError("OBJECTIVE_INVALID", "源端所有权释放的操作者或移交标识无效");
  }
  await db.exec(`CREATE TABLE IF NOT EXISTS objective_source_releases (
    objective_id VARCHAR(128) PRIMARY KEY, transfer_id VARCHAR(128) NOT NULL,
    released_by VARCHAR(255) NOT NULL, released_at VARCHAR(64) NOT NULL
  )`);
  return db.transaction(async (tx) => {
    // The same lock order protects objective authorization, resume and dispatch.
    await tx.query('UPDATE epoch_pointers SET "commit"="commit" WHERE name=?').run("active");
    if (!await tx.query("SELECT 1 FROM epoch_pointers WHERE name=?").get("active")) refuse(objectiveId, "active_registry_missing");
    await tx.query("UPDATE objectives SET state=state WHERE id=?").run(objectiveId);
    const prior = await tx.query<Release>("SELECT * FROM objective_source_releases WHERE objective_id=?").get(objectiveId);
    if (prior) {
      if (prior.transfer_id !== transferId) refuse(objectiveId, "source_already_released");
      return prior;
    }
    await requireObjectiveRestoreAcceptance(tx);
    const grant = await tx.query<{ state: string; active_cycle: string | null }>("SELECT state,active_cycle FROM objectives WHERE id=?").get(objectiveId);
    if (grant?.state !== "paused" || grant.active_cycle) refuse(objectiveId, "source_objective_not_paused");
    const at = utcIso(clock.now());
    await requireDrained(tx, objectiveId, at);
    await tx.query(`
      UPDATE objectives SET state='revoked',reason='source_ownership_released',by_actor=?,updated_at=?
      WHERE id=? AND state='paused' AND active_cycle IS NULL
    `).run(actor, at, objectiveId);
    await tx.query("INSERT INTO objective_source_releases(objective_id,transfer_id,released_by,released_at) VALUES(?,?,?,?)")
      .run(objectiveId, transferId, actor, at);
    return { objective_id: objectiveId, transfer_id: transferId, released_by: actor, released_at: at };
  });
}
