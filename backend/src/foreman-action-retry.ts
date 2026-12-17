// Historical waits may lack a direct inbox binding. Only the most recent
// unambiguous blocking signal for that UnitRun can restore the link.
export const waitingActionInbox = `
  SELECT f.id,f.status,f.business_reason,a.status AS action_status
  FROM action_requests a
  JOIN operator_foreman_signals s ON s.id=a.source_id AND s.foreman_inbox_id=a.foreman_inbox_id
  JOIN unit_runs u ON u.run_id=a.run_id AND u.id=a.unit_run_id AND u.unit_id=s.unit_id
  JOIN business_runs r ON r.id=u.run_id AND r.business_system_id=s.business_system_id
  JOIN foreman_outbox f ON f.id=a.foreman_inbox_id
  JOIN action_receipts receipt ON receipt.action_id=a.id
  WHERE a.id=? AND r.id=? AND u.id=? AND r.status IN ('running','queued','failed','paused')
    AND a.source='operator_signal' AND (
      (a.status='failed' AND f.status='failed' AND receipt.outcome='failed')
      OR (a.status='waiting_human' AND f.status='done' AND f.business_status='blocked_input'
        AND s.kind='resource_request' AND (s.required_resource='project-source' OR s.source IN ('harness','script')) AND receipt.outcome='no_change')
      OR (a.status='waiting_human' AND f.status='done' AND f.business_status='no_change' AND s.kind='permission_request'
        AND s.source='platform' AND s.required_resource='sandbox-network' AND receipt.outcome='no_change')
      OR (a.status='waiting_human' AND f.status='done' AND s.kind='question'
        AND receipt.outcome='no_change' AND receipt.reason='operator-question-answer-required')
      OR (a.status='open' AND f.status IN ('queued','claimed') AND receipt.outcome IN ('failed','no_change')))
    AND s.run_id=r.id AND s.unit_run_id=u.id AND (s.attempt IS NULL OR s.attempt=u.attempt) AND s.requires_action=1 AND s.status IN ('queued','acknowledged')
    AND u.status='waiting_resources' AND u.error='waiting-foreman-action'
    AND (u.waiting_foreman_id=f.id OR (r.status='running' AND u.waiting_foreman_id IS NULL AND NOT EXISTS (
      SELECT 1 FROM operator_foreman_signals other WHERE other.unit_run_id=u.id AND other.requires_action=1
        AND other.id<>s.id AND other.created_at>=s.created_at)))`;

export type WaitingActionInbox = { id: string; status: string; business_reason: string | null; action_status: string };
export const requeueForemanSql = "UPDATE foreman_outbox SET status='queued',queued_at=?,claimed_at=NULL,started_at=NULL,last_event_at=?,completed_at=NULL,elapsed_ms=NULL,claim_token=NULL,business_status='not_started',business_reason=? WHERE id=? AND status=?";

const signalsForCancelledTurn = "SELECT id FROM operator_foreman_signals WHERE foreman_inbox_id=? AND status IN ('queued','acknowledged')";
export const cancelForemanFaults = `UPDATE operator_faults SET status='cancelled',updated_at=?
  WHERE status IN ('open','waiting_human') AND signal_id IN (${signalsForCancelledTurn})`;
export const cancelForemanActions = `UPDATE action_requests SET status='cancelled',updated_at=?
  WHERE status IN ('open','waiting_human','failed') AND source='operator_signal' AND source_id IN (${signalsForCancelledTurn})`;
export const cancelForemanSignals = "UPDATE operator_foreman_signals SET status='cancelled',updated_at=? WHERE foreman_inbox_id=? AND status IN ('queued','acknowledged')";

export const currentProjectSourceWait = `
  SELECT signal.id FROM operator_foreman_signals AS signal
  JOIN unit_runs AS unit ON unit.id=signal.unit_run_id AND unit.run_id=signal.run_id AND unit.unit_id=signal.unit_id
  JOIN business_units AS binding ON binding.id=unit.unit_id AND binding.kind='machine' AND binding.project_id=signal.project_id
  WHERE signal.foreman_inbox_id=? AND signal.id=? AND signal.run_id=? AND signal.unit_run_id=?
    AND signal.business_system_id=? AND signal.project_id=? AND signal.source='platform'
    AND signal.kind='resource_request' AND signal.required_resource='project-source' AND signal.requires_action=1
    AND signal.status IN ('queued','acknowledged') AND unit.status='waiting_resources' AND unit.error='waiting-foreman-action'
    AND unit.waiting_foreman_id=signal.foreman_inbox_id`;
