import type { BusinessResourceWait } from "./business-resource-grants";

// A cancelled direct ticket is durable. Cleanup can replay this after a crash, but
// only the exact waiting attempt can transition. Preserve other runs and grants.
export function cancelledLoginWait(wait: BusinessResourceWait, at: string) {
  const inbox = wait.foreman_inbox_id;
  const error = "BROWSER_AUTHORIZATION_CANCELLED";
  return {
    event: { runId: wait.run_id, unitRunId: wait.unit_run_id, unitId: wait.unit_id,
      businessSystemId: wait.business_system_id, projectId: wait.project_id, status: "blocked", error },
    transition: `UPDATE unit_runs SET status='blocked',error=?,session_id=NULL,waiting_foreman_id=NULL,updated_at=?
      WHERE id=? AND run_id=? AND unit_id=? AND waiting_foreman_id=? AND status='waiting_resources'
        AND EXISTS (SELECT 1 FROM operator_foreman_signals s JOIN browser_authorizations t ON t.id=s.id
          WHERE t.status='cancelled' AND s.id=? AND (
            (s.source='resource_dispatch' AND s.requested_action='browser.authorization.request')
            OR (s.source IN ('harness','script') AND s.kind='resource_request' AND s.requires_action=1 AND s.required_resource<>'project-source'))
            AND s.project_id=? AND s.foreman_inbox_id=unit_runs.waiting_foreman_id
            AND s.unit_run_id=unit_runs.id AND s.run_id=unit_runs.run_id AND s.unit_id=unit_runs.unit_id
            AND s.attempt=unit_runs.attempt AND s.status IN ('queued','acknowledged'))`,
    params: [error, at, wait.unit_run_id, wait.run_id, wait.unit_id, inbox, wait.id, wait.project_id],
    writes: [
      ["UPDATE operator_foreman_signals SET status='cancelled',updated_at=? WHERE id=?", at, wait.id],
      [`UPDATE action_requests SET status='cancelled',updated_at=? WHERE source='operator_signal'
        AND source_id=? AND foreman_inbox_id=? AND status IN ('open','waiting_human','failed')`, at, wait.id, inbox],
      [`UPDATE foreman_outbox SET status='cancelled',claim_token=NULL,claimed_at=NULL,completed_at=?,
        business_status='no_change',business_reason=? WHERE id=? AND status<>'cancelled'`, at, error, inbox],
      [`UPDATE human_action_cards SET status='cancelled',claim_token=NULL,claimed_by=NULL,claim_expires_at=NULL,updated_at=?
        WHERE source_ref=? AND kind IN ('foreman_question','foreman_failed','foreman_unavailable') AND status IN ('open','claimed')`, at, inbox],
      ["UPDATE business_units SET status='blocked',updated_at=? WHERE id=? AND status='waiting_resources'", at, wait.unit_id],
    ] as const,
    remaining: "SELECT 1 FROM unit_runs WHERE run_id=? AND status IN ('running','waiting_resources') LIMIT 1",
  };
}
