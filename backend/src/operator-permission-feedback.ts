import { redactHumanActionText } from "./human-action-cards";
import type { Event } from "./models";
import type { OperatorSandboxGrant } from "./runtime-revisions";

export type OperatorPermissionFeedback = {
  signalId: string;
  decision: "granted" | "revise" | "denied" | "platform";
  reason: string;
  nextStep: string;
  requestedGrant?: OperatorSandboxGrant;
  grant?: OperatorSandboxGrant;
};

export type OperatorPermissionResponse = Pick<OperatorPermissionFeedback, "signalId" | "reason" | "nextStep"> & {
  businessSystemId: string;
  runId: string;
  unitRunId: string;
  inboxId: string;
  decision: "revise" | "denied";
};

export type OperatorPermissionResponseResult = { runId: string; unitRunId: string; resumed: boolean; events: Event[] };

export type PermissionSignalRow = {
  id: string;
  requires_action: number;
  unit_kind?: string | null;
  kind: string;
  source: string;
  required_resource: string | null;
  run_id: string;
  unit_run_id: string;
  business_system_id: string;
  project_id: string | null;
  receipt_outcome?: string | null;
  action_payload?: string | null;
  receipt_reason?: string | null;
  receipt_result?: string | null;
  fault_status?: string | null;
};

export const isPlatformNetworkRequest = (signal: Pick<PermissionSignalRow, "kind" | "source" | "required_resource">) =>
  signal.kind === "permission_request" && signal.source === "platform" && signal.required_resource === "sandbox-network";

export const permissionTurnSignals = `
  SELECT signal.id,signal.requires_action,signal.kind,signal.source,signal.required_resource,signal.run_id,signal.unit_run_id,
    definition.kind AS unit_kind,signal.business_system_id,signal.project_id,receipt.outcome AS receipt_outcome,receipt.reason AS receipt_reason,receipt.result AS receipt_result,
    action.payload AS action_payload,fault.status AS fault_status
  FROM operator_foreman_signals AS signal
  LEFT JOIN business_units definition ON definition.id=signal.unit_id AND definition.business_system_id=signal.business_system_id
  LEFT JOIN operator_faults fault ON fault.signal_id=signal.id
  LEFT JOIN action_requests AS action ON action.source_id=signal.id AND action.source='operator_signal'
    AND action.foreman_inbox_id=signal.foreman_inbox_id AND action.run_id=signal.run_id AND action.unit_run_id=signal.unit_run_id
  LEFT JOIN action_receipts AS receipt ON receipt.action_id=action.id
  WHERE signal.foreman_inbox_id=? AND (signal.status IN ('queued','acknowledged') OR receipt.outcome='returned'
    OR (signal.status='resolved' AND receipt.outcome='applied' AND receipt.reason IN ('operator-browser-queued','operator-browser-paused')))`;

export function permissionTurnDisposition(
  signals: PermissionSignalRow[],
  businessStatus: string | undefined,
) {
  const permissions = signals.filter((signal) => signal.requires_action && signal.kind === "permission_request");
  const pending = permissions.filter((signal) => businessStatus !== "failed" && signal.receipt_outcome !== "applied");
  const platform = pending.some(isPlatformNetworkRequest);
  const nativeCapability = pending.some((signal) => signal.receipt_reason === "capability-resolution-required");
  return {
    pending,
    reason: platform ? "sandbox-network-authorization-required" : nativeCapability ? "capability-resolution-required"
      : pending.length ? "operator-permission-returned" : undefined,
  };
}

export const pendingPermissionResponse = (availableGrants = true) => `
  SELECT signal.id,signal.requires_action,signal.kind,signal.source,signal.required_resource,
    signal.run_id,signal.unit_run_id,signal.business_system_id,signal.project_id
  FROM operator_foreman_signals AS signal
  JOIN unit_runs AS unit ON unit.id=signal.unit_run_id AND unit.run_id=signal.run_id AND unit.unit_id=signal.unit_id
  JOIN business_runs AS run ON run.id=signal.run_id AND run.business_system_id=signal.business_system_id
  JOIN foreman_outbox AS inbox ON inbox.id=signal.foreman_inbox_id
  JOIN action_requests AS action ON action.source_id=signal.id AND action.foreman_inbox_id=inbox.id
    AND action.run_id=run.id AND action.unit_run_id=unit.id AND action.source='operator_signal'
  WHERE signal.business_system_id=? AND signal.run_id=? AND signal.unit_run_id=? AND signal.id=? AND signal.foreman_inbox_id=?
    AND signal.kind='permission_request' AND signal.requires_action=1 AND signal.status IN ('queued','acknowledged')
    AND (unit.attempt=signal.attempt OR (signal.attempt IS NULL AND unit.waiting_foreman_id=inbox.id))
    AND run.status IN ('queued','running','failed','paused') AND inbox.status='claimed' AND action.status='open'
    ${availableGrants ? "AND NOT EXISTS (SELECT 1 FROM runtime_permission_grants AS grant_row WHERE grant_row.signal_id=signal.id)" : ""}
    AND (unit.status='running' OR (unit.status='waiting_resources' AND unit.error='waiting-foreman-action'))
    AND (unit.waiting_foreman_id=inbox.id OR (unit.waiting_foreman_id IS NULL AND NOT EXISTS (
      SELECT 1 FROM operator_foreman_signals AS newer WHERE newer.unit_run_id=unit.id
        AND newer.requires_action=1 AND newer.id<>signal.id AND newer.created_at>=signal.created_at)))`;

export const returnedPermissionForResume = `
  SELECT signal.id FROM operator_foreman_signals AS signal
  JOIN action_requests AS action ON action.source_id=signal.id AND action.foreman_inbox_id=signal.foreman_inbox_id
    AND action.run_id=signal.run_id AND action.unit_run_id=signal.unit_run_id AND action.source='operator_signal'
  JOIN action_receipts AS receipt ON receipt.action_id=action.id AND receipt.outcome='returned'
  WHERE signal.run_id=? AND signal.unit_run_id=? AND signal.foreman_inbox_id=?
    AND signal.kind='permission_request' AND signal.status='denied'
    AND (signal.foreman_inbox_id=? OR NOT EXISTS (
      SELECT 1 FROM operator_foreman_signals AS newer WHERE newer.unit_run_id=signal.unit_run_id
        AND newer.requires_action=1 AND newer.id<>signal.id AND newer.created_at>=signal.created_at))`;

const decisionText = (value: string | undefined) => redactHumanActionText(value)?.trim().slice(0, 4000);

export function permissionFeedback(
  signalId: string,
  decision: Exclude<OperatorPermissionFeedback["decision"], "granted">,
  reason?: string,
  nextStep?: string,
): OperatorPermissionFeedback {
  return {
    signalId, decision,
    reason: decisionText(reason) || "Foreman did not authorize the requested permission.",
    nextStep: decisionText(nextStep) || (decision === "platform"
      ? "MAO must restore the configured network path before restarting this Operator."
      : "Continue with the current permissions if possible. If still blocked, request only the necessary change and describe why the current permissions are insufficient."),
  };
}

export const operatorPermissionFeedbackQuery = (grantColumn: "grant" | "grant_json", availableGrants = true) => `
  SELECT signal.id,signal.permission_request,receipt.result,signal.status,action.status AS action_status,
    signal.source,signal.required_resource,${availableGrants ? `grant_row.${grantColumn} AS granted,grant_row.reason AS grant_reason` : "NULL AS granted,NULL AS grant_reason"}
  FROM operator_foreman_signals AS signal
  LEFT JOIN action_requests AS action ON action.run_id=signal.run_id AND action.unit_run_id=signal.unit_run_id
    AND action.foreman_inbox_id=signal.foreman_inbox_id AND action.source='operator_signal' AND action.source_id=signal.id
  LEFT JOIN action_receipts AS receipt ON receipt.action_id=action.id
  ${availableGrants ? "LEFT JOIN runtime_permission_grants AS grant_row ON grant_row.signal_id=signal.id AND grant_row.unit_run_id=signal.unit_run_id" : ""}
  JOIN unit_runs current_unit ON current_unit.id=signal.unit_run_id AND current_unit.attempt=signal.attempt
  WHERE signal.unit_run_id=? AND signal.kind='permission_request'
    AND (${availableGrants ? "grant_row.id IS NOT NULL OR " : ""}receipt.outcome IN ('returned','no_change'))
  ORDER BY signal.created_at DESC,signal.id DESC LIMIT 20`;

export type OperatorPermissionFeedbackRow = {
  id: string;
  result: string | null;
  permission_request: string | null;
  granted: string | null;
  grant_reason: string | null;
  status: string;
  action_status: string | null;
  source: string;
  required_resource: string | null;
};

export function readOperatorPermissionFeedback(
  rows: OperatorPermissionFeedbackRow[], parse: (value: unknown) => Record<string, unknown>,
) {
  return rows.flatMap((row): OperatorPermissionFeedback[] => {
    const requestedGrant = row.permission_request ? parse(row.permission_request) as OperatorSandboxGrant : undefined;
    if (row.granted) {
      return [{
        signalId: row.id, decision: "granted", requestedGrant, grant: parse(row.granted) as OperatorSandboxGrant,
        reason: decisionText(row.grant_reason ?? undefined) || "Foreman authorized this permission.",
        nextStep: "Continue this run using the authorized permissions.",
      }];
    }
    const result = parse(row.result);
    if (row.source === "platform" && row.required_resource === "sandbox-network"
      && row.action_status === "applied" && row.status === "resolved") {
      return [{
        ...permissionFeedback(row.id, "platform", typeof result.reason === "string" ? result.reason : undefined,
          typeof result.nextStep === "string" ? result.nextStep : "MAO restored the configured network path. Continue using the current permissions."),
        requestedGrant,
      }];
    }
    const decision = result.decision;
    if (decision !== "revise" && decision !== "denied" && decision !== "platform") return [];
    return [{
      ...permissionFeedback(row.id, decision, typeof result.reason === "string" ? result.reason : undefined,
        typeof result.nextStep === "string" ? result.nextStep : undefined),
      requestedGrant,
    }];
  });
}
