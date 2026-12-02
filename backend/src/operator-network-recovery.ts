import { operatorContainerNetwork } from "./operator-binding";
import { validateOperatorSandboxGrant } from "./runtime-revisions";
import { permissionFeedback } from "./operator-permission-feedback";

export interface NetworkWait {
  run_id: string;
  unit_run_id: string;
  unit_id: string;
  signal_id: string;
  action_id: string;
  foreman_inbox_id: string;
  business_system_id: string;
}

// The platform created these requests before the Harness could start. A policy
// change can satisfy one without manufacturing a Foreman grant or rerunning a sibling.
export const selectNetworkWaits = `
  SELECT u.run_id,u.id AS unit_run_id,u.unit_id,s.id AS signal_id,a.id AS action_id,
    s.foreman_inbox_id,s.business_system_id
  FROM action_requests a
  JOIN operator_foreman_signals s ON s.id=a.source_id AND s.foreman_inbox_id=a.foreman_inbox_id
  JOIN unit_runs u ON u.id=a.unit_run_id AND u.id=s.unit_run_id AND u.unit_id=s.unit_id
    AND u.run_id=a.run_id AND u.run_id=s.run_id AND u.waiting_foreman_id=s.foreman_inbox_id
  JOIN business_runs r ON r.id=u.run_id AND r.business_system_id=s.business_system_id
  JOIN business_systems b ON b.id=r.business_system_id
  JOIN foreman_outbox f ON f.id=s.foreman_inbox_id
  JOIN action_receipts receipt ON receipt.action_id=a.id
  WHERE a.source='operator_signal' AND a.status='waiting_human' AND receipt.outcome='no_change'
    AND r.status='running' AND b.status='active' AND f.status='done' AND f.business_status='no_change'
    AND u.status='waiting_resources' AND u.error='waiting-foreman-action'
    AND s.status IN ('queued','acknowledged') AND s.source='platform' AND s.kind='permission_request'
    AND s.required_resource='sandbox-network' AND s.requires_action=1`;

export function canResumeNetworkWait(profile: { network?: string; image?: string }, configuration: Record<string, unknown> = {}): boolean {
  if (!profile.image) return false;
  const raw = configuration.sandboxGrant ?? configuration.sandbox_grant;
  const grant = raw === undefined ? undefined : validateOperatorSandboxGrant(raw);
  return (grant?.network ?? operatorContainerNetwork(profile.network)) === "bridge";
}

export const resumeNetworkWait = `UPDATE unit_runs SET status='queued',session_id=NULL,error=NULL,waiting_foreman_id=NULL,updated_at=?
  WHERE id=? AND run_id=? AND waiting_foreman_id=? AND status='waiting_resources' AND error='waiting-foreman-action'`;
export const resolveNetworkSignal = "UPDATE operator_foreman_signals SET status='resolved',updated_at=? WHERE id=?";
export const resolveNetworkAction = "UPDATE action_requests SET status='applied',updated_at=? WHERE id=?";
export const historicalNetworkReplies = "SELECT metadata,body FROM business_talk_messages WHERE role='foreman' AND metadata LIKE ? ORDER BY created_at DESC,id DESC";
export const fillHistoricalNetworkFeedback = "UPDATE action_receipts SET result=? WHERE action_id=? AND outcome='no_change' AND result='{}'";
export function historicalNetworkFeedback(wait: NetworkWait, replies: Array<{ metadata: string; body: string }>) {
  const reply = replies.find(({ metadata }) => JSON.parse(metadata).inbox_id === wait.foreman_inbox_id);
  return JSON.stringify(permissionFeedback(wait.signal_id, "platform", reply?.body,
    "MAO 已按当前 Operator 网络配置恢复原工位，请继续执行。"));
}
export const networkResumedEvent = (wait: NetworkWait) => ({
  runId: wait.run_id, unitRunId: wait.unit_run_id, businessSystemId: wait.business_system_id,
  signalId: wait.signal_id, actionId: wait.action_id, inboxId: wait.foreman_inbox_id, reason: "operator-network-default",
});
