// Keep request identity, liveness and the wait predicate identical across both stores.
export const currentPermission = `
  SELECT signal.*,unit.status AS unit_status,unit.error,unit.attempt AS current_attempt,unit.waiting_foreman_id
  FROM operator_foreman_signals signal
  JOIN unit_runs unit ON unit.id=signal.unit_run_id AND unit.run_id=signal.run_id AND unit.unit_id=signal.unit_id
  JOIN business_runs run ON run.id=unit.run_id AND run.business_system_id=signal.business_system_id
  JOIN foreman_outbox inbox ON inbox.id=signal.foreman_inbox_id
  JOIN action_requests request ON request.source='operator_signal' AND request.source_id=signal.id
    AND request.foreman_inbox_id=inbox.id AND request.run_id=run.id AND request.unit_run_id=unit.id
  WHERE signal.business_system_id=? AND signal.unit_id=? AND signal.kind='permission_request'
    AND signal.requires_action=1 AND signal.status IN ('queued','acknowledged')
    AND request.status IN ('open','waiting_human') AND inbox.status<>'cancelled'
    AND run.status IN ('queued','running','failed')
    AND (unit.attempt=signal.attempt OR (signal.attempt IS NULL AND unit.waiting_foreman_id=inbox.id))
    AND (unit.waiting_foreman_id=inbox.id OR (unit.waiting_foreman_id IS NULL AND NOT EXISTS (
      SELECT 1 FROM operator_foreman_signals other WHERE other.unit_run_id=unit.id AND other.id<>signal.id
        AND other.requires_action=1 AND other.status IN ('queued','acknowledged'))))`;

export const currentPermissionWait = currentPermission + `
  AND signal.id=? AND unit.id=? AND unit.status='waiting_resources'
  AND unit.error IN ('waiting-foreman-action','SANDBOX_GRANT_UNSUPPORTED')`;

export const resumePermissionWait = `UPDATE unit_runs SET status='queued',session_id=NULL,error=NULL,waiting_foreman_id=NULL,updated_at=?
  WHERE id=? AND status='waiting_resources' AND error IN ('waiting-foreman-action','SANDBOX_GRANT_UNSUPPORTED')
    AND EXISTS (SELECT 1 FROM operator_foreman_signals signal WHERE signal.id=?
      AND signal.run_id=unit_runs.run_id AND signal.unit_run_id=unit_runs.id AND signal.unit_id=unit_runs.unit_id
      AND (signal.attempt=unit_runs.attempt OR (signal.attempt IS NULL AND signal.foreman_inbox_id=unit_runs.waiting_foreman_id))
      AND (unit_runs.waiting_foreman_id IS NULL OR signal.foreman_inbox_id=unit_runs.waiting_foreman_id)
      AND signal.status IN ('queued','acknowledged'))`;

// Retire only work belonging to the replaced attempt. Fault verification has its own lifecycle.
export function retirePermissionWork(cancel: boolean, asyncStore: boolean) {
  const predicate = `run_id=? AND kind='permission_request' AND requires_action=1
    AND status IN ('queued','acknowledged')` + (cancel ? "" : `
    AND EXISTS (SELECT 1 FROM unit_runs u WHERE u.id=operator_foreman_signals.unit_run_id
      AND (u.attempt>operator_foreman_signals.attempt OR (operator_foreman_signals.attempt IS NULL AND u.waiting_foreman_id IS NULL)))`);
  const inboxes = `SELECT foreman_inbox_id FROM operator_foreman_signals WHERE ${predicate}`;
  return [
    `UPDATE human_action_cards SET status='cancelled',claim_token=NULL,claim_expires_at=NULL,claimed_by=NULL,updated_at=?
      WHERE status IN ('open','claimed') AND kind IN ('foreman_question','foreman_failed','foreman_unavailable') AND source_ref IN (${inboxes})`,
    `UPDATE human_action_cards SET status='cancelled',claim_token=NULL,claim_expires_at=NULL,claimed_by=NULL,updated_at=?
      WHERE status IN ('open','claimed') AND kind='capability_resolution' AND source_ref IN (
        SELECT id FROM unit_runs WHERE run_id=? AND ${cancel ? "status='cancelled'" : "status='queued' AND attempt>1"})`,
    ...(asyncStore ? [`UPDATE async_foreman_sessions SET inbox_id=NULL WHERE CAST(? AS CHAR(40)) IS NOT NULL AND inbox_id IN (${inboxes})`] : []),
    `UPDATE foreman_outbox SET status='cancelled',claim_token=NULL,business_status='no_change',completed_at=?,
      business_reason='${cancel ? "run-cancelled" : "operator-attempt-retried"}'
      WHERE status IN ('queued','claimed','paused') AND id IN (${inboxes})`,
    `UPDATE action_requests SET status='cancelled',updated_at=? WHERE source='operator_signal' AND status IN ('open','waiting_human','failed')
      AND source_id IN (SELECT id FROM operator_foreman_signals WHERE ${predicate})`,
    `UPDATE operator_foreman_signals SET status='cancelled',updated_at=? WHERE ${predicate}`,
  ];
}
