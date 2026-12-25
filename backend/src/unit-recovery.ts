import type { StateDatabase, AsyncStateDatabase } from "./state-database";
import type { BusinessUnit } from "./models";
import { insertIgnore } from "./sql";
import { randomUuid } from "./legacy/foundation";

// Legacy Machine receipts are keyed by the digest of a call. Persist the
// reverse edge before crossing the execution boundary, never the account or input.
export const unitRecoverySchema = `
  CREATE TABLE IF NOT EXISTS application_effect_keys (
    effect_id VARCHAR(71) PRIMARY KEY, call_id VARCHAR(71) NOT NULL UNIQUE, unit_run_id VARCHAR(191) NOT NULL
  );
  CREATE TABLE IF NOT EXISTS application_changes (
    change_id VARCHAR(71) PRIMARY KEY, unit_run_id VARCHAR(191) NOT NULL, binding_id VARCHAR(71) NOT NULL,
    ordinal INTEGER NOT NULL, status VARCHAR(24) NOT NULL, UNIQUE(binding_id,ordinal)
  );
  CREATE TABLE IF NOT EXISTS capability_effects (
    call_id VARCHAR(71) PRIMARY KEY, unit_run_id VARCHAR(191) NOT NULL, operation_digest VARCHAR(71) NOT NULL,
    state VARCHAR(20) NOT NULL, result_digest VARCHAR(71)
  );
  CREATE TABLE IF NOT EXISTS unit_recovery_calls (
    unit_run_id VARCHAR(191) NOT NULL, attempt INTEGER NOT NULL, call_id VARCHAR(71) NOT NULL, kind VARCHAR(16) NOT NULL,
    PRIMARY KEY(unit_run_id, attempt, call_id)
  );
  CREATE TABLE IF NOT EXISTS unit_recovery_reviews (
    id VARCHAR(64) PRIMARY KEY, unit_run_id VARCHAR(191) NOT NULL, run_id VARCHAR(191) NOT NULL,
    attempt INTEGER NOT NULL, reason VARCHAR(48) NOT NULL, state VARCHAR(24) NOT NULL,
    claim_token VARCHAR(160), expires_at BIGINT, evidence_ref VARCHAR(96), created_at VARCHAR(40) NOT NULL
  );
  CREATE INDEX IF NOT EXISTS unit_recovery_owners ON unit_recovery_reviews(unit_run_id,state);`;
type Kind = "capability" | "browser" | "interactive" | "execution" | "database" | "native";
export type RecoveryCall = { call_id: string; kind: Kind; browser_state?: string | null; receipt?: string | null };
type Source = { unitRunId: string; runId: string; unitId: string };

export async function trackUnitCall(db: StateDatabase | AsyncStateDatabase, caller: Source, call: string, kind: Kind, expectedAttempt?: number) {
  const row = await db.query<{attempt: number}>("SELECT attempt FROM unit_runs WHERE id=? AND run_id=? AND unit_id=? AND status='running'")
    .get(caller.unitRunId, caller.runId, caller.unitId);
  if (expectedAttempt !== undefined && Number(row?.attempt) !== expectedAttempt) throw new Error("unit-run-claim-lost");
  if (!row) return;
  const columns = ["unit_run_id", "attempt", "call_id", "kind"];
  await db.query(insertIgnore(db.dialect ?? "sqlite", "unit_recovery_calls", columns, columns.slice(0, 3)))
    .run(caller.unitRunId, Number(row.attempt), call, kind);
}

export const pendingUnitCalls = `SELECT link.call_id,link.kind,web.state AS browser_state,receipt.id AS receipt
  FROM unit_recovery_calls link
  LEFT JOIN browser_machine_calls web ON web.id=link.call_id AND link.kind='browser'
  LEFT JOIN authored_machine_calls receipt ON receipt.id=link.call_id AND link.kind<>'browser'
  LEFT JOIN capability_effects effect ON effect.call_id=link.call_id AND link.kind='capability'
  WHERE link.unit_run_id=? AND link.attempt=? AND receipt.id IS NULL
  AND (effect.state IS NULL OR effect.state<>'returned')`;
export const pendingExecution = "SELECT state FROM execution_tasks WHERE task_id=?";
export const boundBrowser = "SELECT 1 FROM business_resource_grants WHERE unit_id=? AND kind='browser_account' AND revoked_at IS NULL";
export const recoveryHolds = ["UNIT_RESULT_UNKNOWN", "UNIT_HOST_BOUND"] as const;
export const pendingReview = "SELECT id FROM unit_recovery_reviews WHERE run_id=? AND state<>'released'";
export const insertReview = `INSERT INTO unit_recovery_reviews(id,unit_run_id,run_id,attempt,reason,state,created_at)
  VALUES(?,?,?,?,?,'open',?)`;

export function recoveryReview(unitRunId: string, runId: string, attempt: number, reason: string, at: string) {
  const reviewId = randomUuid();
  return { args: [reviewId, unitRunId, runId, attempt, reason, at] as const,
    event: { runId, unitRunId, reviewId, attempt, error: reason, reason } };
}

export function unitRecoveryHold(unit: BusinessUnit | undefined, calls: RecoveryCall[], tasks: ReadonlyMap<string, string>,
  browser: boolean): typeof recoveryHolds[number] | undefined {
  const metadata = unit?.metadata ?? {};
  const execution = metadata.execution as { recoveryClass?: string; hostId?: string } | undefined;
  const recovery = execution?.recoveryClass ?? metadata.recoveryClass;
  if (recovery === "result_unknown") return "UNIT_RESULT_UNKNOWN";
  let bound = browser || recovery === "host_bound" || Boolean(execution?.hostId || metadata.hostId);
  for (const call of calls) {
    if (call.receipt) continue;
    if (call.kind === "browser") {
      let state;
      try { state = JSON.parse(call.browser_state ?? "null"); }
      catch { return "UNIT_RESULT_UNKNOWN"; }
      if (!state || state.pending) return "UNIT_RESULT_UNKNOWN";
      if (state.phase !== "completed") bound = true;
    } else if (call.kind === "execution") {
      const state = tasks.get(call.call_id);
      if (state && ["host_bound", "allocated", "preparing", "queued", "paused", "conflict"].includes(state)) bound = true;
      else return "UNIT_RESULT_UNKNOWN";
    } else return "UNIT_RESULT_UNKNOWN";
  }
  return bound ? "UNIT_HOST_BOUND" : undefined;
}
