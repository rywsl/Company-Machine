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
  recheckCancelled?: true;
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
    if (wait && wait.inboxId === row.inbox_id && !wait.wokenAt) {
      if (wait.cancelledAt) return { ...link, phase: "unresolved", recheckCancelled: true };
      return { ...link, phase: "waiting" };
    }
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

type SignalView = { id?: unknown; runId?: unknown; severity?: unknown; status?: unknown; source?: unknown };

/** Dashboard and workarea use the same incident boundaries as the conversation.
 * Keep the audit stream intact, and count a failed run with its signals only once. */
export async function operatorAttention<T extends SignalView>(db: StateDatabase | AsyncStateDatabase, visible: T[], failed: number) {
  const signals = visible.filter(item => item.status === "queued" || item.status === "acknowledged");
  const ids = signals.flatMap(item => typeof item.id === "string" && (item.severity === "blocking" || item.severity === "error") ? [item.id] : []);
  const quiet = new Set<string>();
  const handled = new Set<string>();
  const additional = new Set<string>();
  const actionable = new Set<string>();
  for (let start = 0; start < ids.length; start += 200) {
    const scope = buildInClause(ids.slice(start, start + 200));
    const rows = await db.query<RecoveryRow & { run_status: string; current_attempt: number; fault_attempt: number | null }>(
      `SELECT signal.id AS signal_id,signal.run_id,signal.unit_run_id,r.status AS run_status,unit.attempt AS current_attempt,
        fault.attempt AS fault_attempt,${recoveryColumns}
       FROM operator_foreman_signals signal JOIN unit_runs unit ON unit.id=signal.unit_run_id AND unit.run_id=signal.run_id
       JOIN business_runs r ON r.id=signal.run_id AND r.business_system_id=signal.business_system_id
       LEFT JOIN operator_faults fault ON fault.signal_id=signal.id AND fault.unit_run_id=unit.id
       ${recoveryJoins} WHERE signal.id IN (${scope.sql})`).all(...scope.params);
    for (const row of rows) {
      const failedRun = row.run_status === "failed";
      const stale = row.fault_attempt != null && Number(row.current_attempt) !== Number(row.fault_attempt);
      const auto = row.fault_attempt != null && ["processing", "waiting", "verifying", "verified"].includes(recoveryState(row).phase);
      if (stale || auto || row.run_status === "cancelled" || row.run_status === "completed") {
        quiet.add(row.signal_id);
        if (failedRun && auto && !stale) handled.add(row.run_id);
      } else {
        actionable.add(row.run_id);
        if (!failedRun) additional.add(row.run_id);
      }
    }
  }
  for (const id of actionable) handled.delete(id);
  return {
    signals: visible.map(item => quiet.has(String(item.id))
      || (item.severity === "blocking" || item.severity === "error") && !["queued", "acknowledged"].includes(String(item.status))
      ? { ...item, internal: true } : item),
    exceptions: Math.max(0, failed - handled.size) + additional.size,
  };
}

export async function runRecoveryWindow(db: StateDatabase | AsyncStateDatabase,
  page: { items: { id: string; status: string }[]; pinned?: { id: string; status: string } }, projects?: string[]) {
  const visible = [...page.items, ...(page.pinned ? [page.pinned] : [])];
  const running = new Set(visible.filter(r => r.status === "running").map(r => r.id));
  const runs = buildInClause(visible.filter(r => r.status === "failed" || r.status === "cancelled" || running.has(r.id)).map(r => r.id));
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
    // A blocked Operator leaves its parent run running. Never project a settled
    // unit's old fault as the outcome of a still-active multi-unit run.
    if (running.has(row.run_id) && (row.unit_status !== "waiting_resources" ||
      !["open", "waiting_human"].includes(row.fault_status))) continue;
    const current = result.get(row.run_id);
    const state = recoveryState(row);
    if (!current || priority[state.phase] > priority[current.phase]) result.set(row.run_id, state);
  }
  return result;
}
