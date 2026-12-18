import { buildInClause } from "./sql";
import type { AsyncStateDatabase, StateDatabase } from "./state-database";

type RecoveryRow = {
  run_id: string;
  unit_run_id: string;
  signal_id: string;
  inbox_id: string;
  inbox_status: string | null;
  fault_status: string;
  unit_status: string;
  action_payload: string | null;
  replacement: string | null;
  replacement_status: string | null;
  verified_at: string | null;
  verifying: number | string | bigint | boolean;
};

export type RunRecovery = {
  phase: "processing" | "verifying" | "waiting" | "needs_input" | "unresolved" | "verified" | "cancelled";
  replacementRunId?: string;
};

// Project live execution evidence separately from the immutable status of the failed run.
// A completed Foreman response or a published Machine alone cannot prove acceptance.
export function recoveryState(row: RecoveryRow): RunRecovery {
  const link = row.replacement ? { replacementRunId: row.replacement } : {};
  if (row.verified_at || row.fault_status === "resolved") return { ...link, phase: "verified" };
  if (row.fault_status === "cancelled" || row.inbox_status === "cancelled") return { ...link, phase: "cancelled" };
  if (row.fault_status === "waiting_human" || row.inbox_status === "paused") return { ...link, phase: "needs_input" };
  if (row.inbox_status && ["queued", "claimed", "processing"].includes(row.inbox_status)) return { ...link, phase: "processing" };
  if (Number(row.verifying) || ["queued", "running"].includes(row.replacement_status ?? row.unit_status)) {
    return { ...link, phase: "verifying" };
  }
  if (row.action_payload) {
    const wait = JSON.parse(row.action_payload)?.externalWait;
    if (wait && wait.inboxId === row.inbox_id && !wait.wokenAt && !wait.cancelledAt) return { ...link, phase: "waiting" };
  }
  return { ...link, phase: "unresolved" };
}

export const recoveryColumns = `fault.status AS fault_status,unit.status AS unit_status,
  signal.foreman_inbox_id AS inbox_id,inbox.status AS inbox_status,action.payload AS action_payload,
  replacement.id AS replacement,replacement.status AS replacement_status,link.verified_at,
  EXISTS (SELECT 1 FROM operator_fault_verifications proof JOIN business_runs verifying ON verifying.id=proof.run_id
    WHERE proof.fault_unit_run_id=unit.id AND proof.fault_attempt=fault.attempt AND verifying.status IN ('queued','running')) AS verifying`;
export const recoveryJoins = `LEFT JOIN foreman_outbox inbox ON inbox.id=signal.foreman_inbox_id
  LEFT JOIN action_requests action ON action.source_id=signal.id AND action.source='operator_signal'
  LEFT JOIN operator_run_rebuilds link ON link.source_unit_run_id=unit.id AND link.source_attempt=fault.attempt AND link.source_run_id=unit.run_id
  LEFT JOIN business_runs replacement ON replacement.id=link.run_id AND replacement.business_system_id=signal.business_system_id`;
export type RecoveryEvidence = RecoveryRow;

export async function runRecoveryWindow(db: StateDatabase | AsyncStateDatabase,
  page: { items: { id: string; status: string }[]; pinned?: { id: string; status: string } }, projects?: string[]) {
  const runs = buildInClause([...page.items, ...(page.pinned ? [page.pinned] : [])]
    .filter(r => r.status === "failed" || r.status === "cancelled").map(r => r.id));
  const scope = buildInClause(projects ?? []);
  const result = new Map<string, RunRecovery>();
  if (!runs.params.length || projects && !scope.params.length) return result;
  const rows = await db.query<RecoveryRow>(`SELECT unit.run_id,fault.unit_run_id,fault.signal_id,${recoveryColumns}
    FROM unit_runs unit JOIN operator_faults fault ON fault.unit_run_id=unit.id AND fault.attempt=unit.attempt
    JOIN operator_foreman_signals signal ON signal.id=fault.signal_id AND signal.run_id=unit.run_id
    ${recoveryJoins}
    WHERE unit.run_id IN (${runs.sql}) AND (unit.status <> 'cancelled' OR link.run_id IS NOT NULL)
      ${projects ? " AND signal.project_id IN (" + scope.sql + ")" : ""}`)
    .all(...runs.params, ...scope.params);
  const priority = { verified: 0, cancelled: 1, verifying: 2, processing: 3, waiting: 4, unresolved: 5, needs_input: 6 };
  for (const row of rows) {
    const current = result.get(row.run_id);
    const state = recoveryState(row);
    if (!current || priority[state.phase] > priority[current.phase]) result.set(row.run_id, state);
  }
  return result;
}
