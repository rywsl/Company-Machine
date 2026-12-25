import { canonicalJson, canonicalBytes, digestBytes } from "./legacy/foundation";
import type { AsyncStateDatabase, StateDatabase } from "./state-database";
import type { OperatorSkillScope, ScriptOrigin } from "./operator-skills";
import type { decideScriptExit } from "./script-boundary";

export const supervisionSchema = `
  CREATE TABLE IF NOT EXISTS supervised_work (
    id VARCHAR(71) PRIMARY KEY, business_system_id VARCHAR(255) NOT NULL, unit_run_id VARCHAR(255) NOT NULL,
    attempt INTEGER NOT NULL, kind VARCHAR(32) NOT NULL, incident_id VARCHAR(71) NOT NULL,
    revision INTEGER NOT NULL, epoch INTEGER NOT NULL, phase VARCHAR(32) NOT NULL,
    owner_role VARCHAR(16) NOT NULL, owner_ref VARCHAR(255) NOT NULL, context_ref VARCHAR(71),
    next_wake_at VARCHAR(32), deadline VARCHAR(32) NOT NULL, disposition VARCHAR(32) NOT NULL,
    created_at VARCHAR(32) NOT NULL, updated_at VARCHAR(32) NOT NULL, evidence TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS supervised_work_due ON supervised_work(next_wake_at,id);
  CREATE INDEX IF NOT EXISTS supervised_work_attempt ON supervised_work(unit_run_id,attempt);
  CREATE INDEX IF NOT EXISTS supervised_work_incident ON supervised_work(incident_id,phase);
  CREATE TABLE IF NOT EXISTS script_repair_claims (
    context_ref VARCHAR(71) PRIMARY KEY, work_id VARCHAR(71) NOT NULL UNIQUE, unit_run_id VARCHAR(255) NOT NULL
  );
  CREATE TABLE IF NOT EXISTS supervision_events (
    event_id VARCHAR(71) PRIMARY KEY, work_id VARCHAR(71) NOT NULL, unit_run_id VARCHAR(255) NOT NULL,
    revision INTEGER NOT NULL, event_type VARCHAR(32) NOT NULL, created_at VARCHAR(32) NOT NULL,
    evidence TEXT NOT NULL, UNIQUE(work_id,revision)
  );`;

export type SupervisedWrite = { sql: string; params: unknown[] };
type Write = SupervisedWrite;
type Boundary = ReturnType<typeof decideScriptExit>;
type Exit = {
  scope: OperatorSkillScope; origin?: ScriptOrigin; decision: Boundary; snapshot: string;
  versionId: string; entry: string; scriptId: string; revision: number; reason: string; at: string;
};

export const idOf = (v: unknown) => digestBytes(canonicalBytes(v));
const after = (at: string, seconds: number) => new Date(Date.parse(at) + seconds * 1000).toISOString();
const lost = () => new Error("SUPERVISION_REVISION_CONFLICT");

export function scriptExitWrites(x: Exit): Write[] {
  const { scope, decision, origin, at } = x;
  if (decision.action === "retry" || !decision.claimSeconds || (decision.responsible === "author" && !origin)) {
    throw new Error("SCRIPT_EXIT_OWNER_REQUIRED");
  }
  const id = idOf(["script-exit", scope, x.scriptId, x.revision]);
  const incident = idOf(["script-repair", scope.businessSystemId, origin?.originId ?? x.versionId, x.entry, decision.revision, x.reason]);
  const owner = decision.responsible === "author" && origin?.context.businessSystemId === scope.businessSystemId
    ? origin.context : undefined;
  const evidence = canonicalJson({
    policy: decision.revision, scriptId: x.scriptId, versionId: x.versionId, entry: x.entry,
    origin: origin ?? null, execution: scope, programRevision: x.revision, snapshot: x.snapshot, reason: x.reason,
  });
  return [
    { sql: `INSERT INTO supervised_work(id,business_system_id,unit_run_id,attempt,kind,incident_id,revision,epoch,phase,
        owner_role,owner_ref,context_ref,next_wake_at,deadline,disposition,created_at,updated_at,evidence)
        VALUES(?,?,?,?,?,?,1,1,'offered',?,?,?,?,?,?,?,?,?)`,
      params: [id, scope.businessSystemId, scope.unitRunId, scope.attempt, "script_repair", incident,
        owner ? "operator" : "foreman", owner?.unitId ?? scope.businessSystemId, owner ? origin!.contextRef : null,
        after(at, decision.claimSeconds), after(at, 900), decision.action, at, at, evidence] },
    { sql: `INSERT INTO supervision_events(event_id,work_id,unit_run_id,revision,event_type,created_at,evidence)
        VALUES(?,?,?,1,'boundary_exit',?,?)`, params: [id, id, scope.unitRunId, at, evidence] },
  ];
}

/** The claim type is determined by the coordinator. No Promise is allowed to escape a sync transaction. */
export async function commitSupervisedWrites(db: StateDatabase | AsyncStateDatabase, local: boolean, writes: Write[]) {
  if (local) {
    const sync = db as StateDatabase;
    sync.transaction(() => {
      for (const {sql, params} of writes) if (sync.query(sql).run(...params).changes !== 1) throw lost();
    }).immediate();
  } else {
    await (db as AsyncStateDatabase).transaction(async tx => {
      for (const {sql, params} of writes) if ((await tx.query(sql).run(...params)).changes !== 1) throw lost();
    });
  }
}

export type SupervisedRecord = {
  id: string; business_system_id: string; unit_run_id: string; attempt: number;
  revision: number; epoch: number; phase: string; owner_role: string; owner_ref: string;
  context_ref: string | null; next_wake_at: string; deadline: string; disposition: string; evidence: string;
};
type RecordRow = SupervisedRecord;
export type SupervisionAlert = { role: "system"; body: string; metadata: Record<string,unknown> };
type Trial = { unit_run_id: string; attempt: number; evidence: string; trial_version_id: string; document: string };
const independentTrial = `SELECT a.unit_run_id,a.attempt,a.evidence,a.trial_version_id,v.document
    FROM operator_skill_attempts a
    JOIN operator_skill_versions v ON a.trial_version_id=v.id AND v.unit_id=a.unit_id
    JOIN unit_runs u ON u.id=a.unit_run_id AND u.unit_id=a.unit_id AND u.attempt=a.attempt
    JOIN operator_programs p ON p.unit_run_id=a.unit_run_id AND p.attempt=a.attempt
    WHERE a.trial_version_id=? AND v.business_system_id=? AND a.unit_id=? AND a.unit_run_id<>?
      AND p.status='completed' AND u.status='completed' AND u.accepted_output_contract IS NOT NULL
      AND a.outcome='promoted' AND a.evidence IS NOT NULL`;
const replacement = "SELECT evidence FROM supervision_events WHERE work_id=? AND event_type='replacement' AND revision=?";
function trialArgs(row: RecordRow, log?: {evidence:string} | null) {
  if (!log || row.phase !== "verifying") return;
  const change = JSON.parse(log.evidence);
  const exit = JSON.parse(row.evidence);
  if (!change.replacement || change.replacement === exit.versionId || change.entry !== exit.entry) return;
  return [change.replacement, row.business_system_id, row.owner_ref, row.unit_run_id];
}
function verifiedRepair(row: RecordRow, trial: Trial | null | undefined, at: string) {
  if (!trial || row.deadline<=at) return;
  const observation = JSON.parse(trial.evidence);
  const exit = JSON.parse(row.evidence);
  const files = JSON.parse(trial.document).files as { path: string; digest: string }[];
  const digests = files.filter(file => /\.(?:m?js|ts)$/.test(file.path)).map(file => file.digest).sort();
  if (!exit.origin || exit.origin.codeDigest === idOf(digests) || observation.kind !== "managed-script" ||
      observation.success !== true || observation.path !== exit.entry ||
      !files.some(file => file.path === exit.entry && file.digest === observation.digest)) return;
  const change: Write = { sql: `UPDATE supervised_work SET phase='resolved',revision=revision+1,
    epoch=epoch+1,next_wake_at=NULL,updated_at=? WHERE id=? AND revision=? AND epoch=? AND phase='verifying'`,
    params: [at, row.id, row.revision, row.epoch] };
  return { change, alert: undefined, event: () => logTransition(row, "verified", at,
    { trial: trial.unit_run_id, attempt: Number(trial.attempt), versionId: trial.trial_version_id }) };
}

// Wake only the parked consumer of the verified revision. Pausing the business
// wins over the repair, and never requeues a historical or cancelled attempt.
const returnAttempt = `UPDATE unit_runs SET status=CASE WHEN EXISTS
  (SELECT 1 FROM business_runs r WHERE r.id=unit_runs.run_id AND r.status='paused') THEN 'paused' ELSE 'queued' END,
  error=NULL,session_id=NULL,updated_at=? WHERE id=? AND attempt=? AND status='waiting_resources'
  AND error='waiting-script-repair' AND waiting_foreman_id IS NULL
  AND EXISTS (SELECT 1 FROM business_runs r WHERE r.id=unit_runs.run_id AND r.status IN ('queued','running','paused'))
  AND EXISTS (SELECT 1 FROM operator_programs p WHERE p.unit_run_id=unit_runs.id AND p.attempt=unit_runs.attempt
    AND p.status='needs_agent' AND p.snapshot=?)`;
export const dueRepairs = `SELECT w.* FROM supervised_work w JOIN business_systems s ON w.business_system_id=s.id
  WHERE w.kind='script_repair' AND s.status='active' AND w.next_wake_at<=?
  ORDER BY w.next_wake_at,w.id LIMIT 100`;
export const logTransition = (row: RecordRow, event: string, at: string, data: object): Write => {
  const revision = Number(row.revision) + 1;
  return { sql: `INSERT INTO supervision_events(event_id,work_id,unit_run_id,revision,event_type,created_at,evidence)
    VALUES(?,?,?,?,?,?,?)`, params: [idOf([row.id, revision]), row.id, row.unit_run_id, revision, event, at, canonicalJson(data)] };
};

export function repairTimeout(row: RecordRow, at: string) {
  if (!row.next_wake_at || row.next_wake_at > at) throw new Error("SUPERVISION_NOT_DUE");
  const review = row.phase === "quarantined";
  const expired = row.deadline <= at;
  const escalate = !expired && row.owner_role === "operator";
  const phase = escalate ? "escalated" : "quarantined";
  const next = escalate ? [row.deadline, after(at, 60)].sort()[0] : after(at, 300);
  const change: Write = { sql: `UPDATE supervised_work SET revision=revision+1,epoch=epoch+1,
    phase=?,owner_role='foreman',owner_ref=business_system_id,context_ref=NULL,next_wake_at=?,updated_at=?
    WHERE id=? AND revision=? AND epoch=? AND next_wake_at<=?`,
    params: [phase, next, at, row.id, row.revision, row.epoch, at] };
  const alert: SupervisionAlert | undefined = review ? undefined : {
    role: "system", body: escalate
      ? "脚本维修已超过期限，请核对原编写者和修复证据后处理。核清未决操作前请勿重放。"
      : "脚本维修仍未确认，已暂停自动恢复。请核对故障及业务效果后决定如何处理。",
    metadata: { kind: "script_repair", work_id: row.id, business_system_id: row.business_system_id,
      unit_run_id: row.unit_run_id, attempt: Number(row.attempt), phase, action: row.disposition, next_wake_at: next },
  };
  return { change, alert, event: (inboxId?: string) =>
    logTransition(row, review ? "review_due" : phase, at, { inboxId: inboxId ?? null, next, previousOwner: row.owner_ref }) };
}

// Link a replacement to the exact failed execution. Author and consumer must coincide
// for the in-place repair path. Other contexts have an independent handoff.
export async function replacementWrites(db: StateDatabase | AsyncStateDatabase, scope: OperatorSkillScope,
  scriptId: string, revision: number, replacement: string, entry: string, at: string): Promise<Write[]> {
  const id = idOf(["script-exit", scope, scriptId, revision]);
  const row = await db.query<RecordRow>("SELECT * FROM supervised_work WHERE id=?").get(id);
  if (!row) throw lost();
  if (row.phase !== "offered" || row.owner_role !== "operator" || row.disposition !== "repair" ||
      row.owner_ref !== scope.unitId || row.next_wake_at <= at || row.deadline <= at) throw lost();
  const next = [row.deadline, after(at, 300)].sort()[0];
  return [
    { sql: `UPDATE supervised_work SET phase='verifying',revision=revision+1,epoch=epoch+1,next_wake_at=?,updated_at=?
        WHERE id=? AND revision=? AND epoch=? AND phase='offered' AND next_wake_at>?`,
      params: [next, at, row.id, row.revision, row.epoch, at] },
    logTransition(row, "replacement", at, { replacement, entry, next }),
  ];
}

export function recoverLocalRepairs(db: StateDatabase, at: string, enqueue: (message: SupervisionAlert) => string) {
  for (const row of db.query<RecordRow>(dueRepairs).all(at)) {
    db.transaction(() => {
      const args = row.phase === "verifying" && trialArgs(row,
        db.query<{ evidence: string }>(replacement).get(row.id, row.revision));
      const proof = args ? db.query<Trial>(independentTrial).get(...args) : undefined;
      const {change, alert, event} = verifiedRepair(row, proof, at) ?? repairTimeout(row, at);
      if (!db.query(change.sql).run(...change.params).changes) return;
      db.query("DELETE FROM script_repair_claims WHERE work_id=?").run(row.id);
      const log = event(alert ? enqueue(alert) : undefined);
      if (db.query(log.sql).run(...log.params).changes !== 1) throw lost();
      if (!alert && row.phase==="verifying" && row.disposition==="dispatch")
        db.query(returnAttempt).run(at,row.unit_run_id,row.attempt,JSON.parse(row.evidence).snapshot);
    }).immediate();
  }
}

export async function recoverProviderRepairs(db: AsyncStateDatabase, at: string,
  atomic: (work: (tx: AsyncStateDatabase) => Promise<void>) => Promise<void>,
  enqueue: (tx: AsyncStateDatabase, message: SupervisionAlert) => Promise<string>) {
  for (const row of await db.query<RecordRow>(dueRepairs).all(at)) {
    await atomic(async tx => {
      const args = row.phase === "verifying" && trialArgs(row,
        await tx.query<{ evidence: string }>(replacement).get(row.id, row.revision));
      const proof = args ? await tx.query<Trial>(independentTrial).get(...args) : undefined;
      const {change, alert, event} = verifiedRepair(row, proof, at) ?? repairTimeout(row, at);
      if (!(await tx.query(change.sql).run(...change.params)).changes) return;
      await tx.query("DELETE FROM script_repair_claims WHERE work_id=?").run(row.id);
      const log = event(alert ? await enqueue(tx, alert) : undefined);
      if ((await tx.query(log.sql).run(...log.params)).changes !== 1) throw lost();
      if (!alert && row.phase==="verifying" && row.disposition==="dispatch")
        await tx.query(returnAttempt).run(at,row.unit_run_id,row.attempt,JSON.parse(row.evidence).snapshot);
    });
  }
}
