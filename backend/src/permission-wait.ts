import type { HumanActionCard } from "./human-action-cards";

export const claimedCapability = `SELECT card.*,u.waiting_foreman_id AS current_inbox,u.attempt AS current_attempt
  FROM human_action_cards card JOIN unit_runs u ON u.id=card.source_ref
  JOIN business_runs r ON r.id=u.run_id AND r.business_system_id=card.business_system_id
  WHERE card.id=? AND card.kind='capability_resolution' AND card.status='claimed' AND card.claim_token=?
    AND (card.expires_at IS NULL OR card.expires_at>?) AND (card.claim_expires_at IS NULL OR card.claim_expires_at>?)
    AND r.status IN ('running','queued','failed','paused') AND u.status='waiting_resources' AND u.error='SANDBOX_GRANT_UNSUPPORTED'`;

export function policyChangeCard(card: HumanActionCard, unitRunId: string) {
  return {
    kind: "constitution_request" as const, title: "沙箱策略变更申请", summary: "当前 Operator 需要人工调整能力策略",
    detail: "请在治理事项中审查该 Operator 的沙箱权限边界。", businessSystemId: card.businessSystemId, projectId: card.projectId,
    sourceRef: card.sourceRef, payload: { option: "change_policy", unit_run_id: unitRunId, source_card_id: card.id },
    answerSchema: { type: "object", required: ["action", "option"], properties: { action: { enum: ["submit"] }, option: { enum: ["change_policy"] }, comment: { type: "string", maxLength: 2000 } } },
    idempotencyKey: `capability-policy:${unitRunId}`,
  };
}

// Finishing a wait clears only that wait. An independent business pause still owns dispatch.
export function readyAfterWait(run: { status: string }) {
  return run.status === "paused" ? "paused" : "queued";
}

export const pauseActiveUnits = `UPDATE unit_runs SET status='paused',error='run-paused',updated_at=?
  WHERE run_id=? AND status IN ('queued','running')`;

// Older versions replaced the wait error with run-paused but retained the inbox identity.
export const resumePausedUnits = `UPDATE unit_runs SET
  status=CASE WHEN waiting_foreman_id IS NULL THEN 'queued' ELSE 'waiting_resources' END,
  error=CASE WHEN waiting_foreman_id IS NULL THEN NULL ELSE 'waiting-foreman-action' END,updated_at=?
  WHERE run_id=? AND status='paused'`;

export const resumePausedRun = `UPDATE business_runs SET status=CASE
  WHEN EXISTS (SELECT 1 FROM unit_runs u WHERE u.run_id=business_runs.id AND u.status='queued') THEN 'queued'
  WHEN EXISTS (SELECT 1 FROM unit_runs u WHERE u.run_id=business_runs.id AND u.status='waiting_resources') THEN 'running'
  WHEN EXISTS (SELECT 1 FROM unit_runs u WHERE u.run_id=business_runs.id AND u.status IN ('failed','blocked')) THEN 'failed'
  ELSE 'queued' END,updated_at=? WHERE id=? AND status='paused'`;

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
    AND run.status IN ('queued','running','failed','paused')
    AND (unit.attempt=signal.attempt OR (signal.attempt IS NULL AND unit.waiting_foreman_id=inbox.id))
    AND (unit.waiting_foreman_id=inbox.id OR (unit.waiting_foreman_id IS NULL AND NOT EXISTS (
      SELECT 1 FROM operator_foreman_signals other WHERE other.unit_run_id=unit.id AND other.id<>signal.id
        AND other.requires_action=1 AND other.status IN ('queued','acknowledged'))))`;

export const currentPermissionWait = currentPermission + `
  AND signal.id=? AND unit.id=? AND unit.status='waiting_resources'
  AND unit.error IN ('waiting-foreman-action','SANDBOX_GRANT_UNSUPPORTED')`;

export const resumePermissionWait = `UPDATE unit_runs SET status=?,session_id=NULL,error=NULL,waiting_foreman_id=NULL,updated_at=?
  WHERE id=? AND status='waiting_resources' AND error IN ('waiting-foreman-action','SANDBOX_GRANT_UNSUPPORTED')
    AND EXISTS (SELECT 1 FROM operator_foreman_signals signal WHERE signal.id=?
      AND signal.run_id=unit_runs.run_id AND signal.unit_run_id=unit_runs.id AND signal.unit_id=unit_runs.unit_id
      AND (signal.attempt=unit_runs.attempt OR (signal.attempt IS NULL AND signal.foreman_inbox_id=unit_runs.waiting_foreman_id))
      AND (unit_runs.waiting_foreman_id IS NULL OR signal.foreman_inbox_id=unit_runs.waiting_foreman_id)
      AND signal.status IN ('queued','acknowledged'))`;

// Ordinary requests, project preparation and resource dispatch share the same wait.
// Operator fault verification has a separate lifecycle and may outlive this attempt.
export function retireOperatorWaits(cancel: boolean, asyncStore: boolean, at: string, runId: string) {
  const predicate = `run_id=? AND source IN ('harness','script','platform','resource_dispatch') AND requires_action=1
    AND status IN ('queued','acknowledged')` + (cancel ? "" : `
    AND EXISTS (SELECT 1 FROM unit_runs u WHERE u.id=operator_foreman_signals.unit_run_id AND u.run_id=operator_foreman_signals.run_id
      AND (u.attempt>operator_foreman_signals.attempt OR (operator_foreman_signals.attempt IS NULL
        AND u.status='queued' AND u.attempt>1 AND u.waiting_foreman_id IS NULL)))`);
  const inboxes = `SELECT foreman_inbox_id FROM operator_foreman_signals WHERE ${predicate}`;
  const work: [string, ...string[]][] = [
    // Fence new card creation before cancelling the outstanding claims.
    [`UPDATE human_action_cards SET status='cancelled',claim_token=NULL,claim_expires_at=NULL,claimed_by=NULL,updated_at=?
      WHERE kind='browser_authorization' AND status IN ('open','claimed') AND source_ref IN (
        SELECT id FROM operator_foreman_signals WHERE ${predicate} AND source='resource_dispatch' AND requested_action='browser.authorization.request')`, at, runId],
    [`UPDATE foreman_outbox SET status='cancelled',claim_token=NULL,claimed_at=NULL,business_status='no_change',completed_at=?,
      business_reason='${cancel ? "run-cancelled" : "operator-attempt-retried"}'
      WHERE status IN ('queued','claimed','paused','failed') AND id IN (${inboxes})`, at, runId],
    [`UPDATE human_action_cards SET status='cancelled',claim_token=NULL,claim_expires_at=NULL,claimed_by=NULL,updated_at=?
      WHERE status IN ('open','claimed') AND kind IN ('foreman_question','foreman_failed','foreman_unavailable') AND source_ref IN (${inboxes})`, at, runId],
    [`UPDATE human_action_cards SET status='cancelled',claim_token=NULL,claim_expires_at=NULL,claimed_by=NULL,updated_at=?
      WHERE status IN ('open','claimed') AND kind='capability_resolution' AND source_ref IN (
        SELECT id FROM unit_runs WHERE run_id=? AND ${cancel ? "status='cancelled'" : "status='queued' AND attempt>1"})`, at, runId],
  ];
  if (asyncStore) {
    work.push(
      [`UPDATE async_foreman_sessions SET inbox_id=NULL,source_inbox_id=NULL,profile_key=NULL,official_session_id=NULL
        WHERE inbox_id IN (${inboxes}) OR (inbox_id IS NULL AND source_inbox_id IN (${inboxes}))`, runId, runId],
      [`UPDATE async_foreman_execution SET official_session_id=NULL WHERE inbox_id IN (${inboxes})`, runId],
    );
  } else {
    work.push([`DELETE FROM business_foreman_sessions WHERE source_inbox_id IN (${inboxes})`, runId]);
  }
  work.push(
    [`UPDATE action_requests SET status='cancelled',updated_at=? WHERE source='operator_signal' AND status IN ('open','waiting_human','failed')
      AND source_id IN (SELECT id FROM operator_foreman_signals WHERE ${predicate})`, at, runId],
    [`UPDATE operator_foreman_signals SET status='cancelled',updated_at=? WHERE ${predicate}`, at, runId],
  );
  return work;
}
