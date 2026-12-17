import { authoredMachineForCaller } from "./authored-machine";
import { browserMachineDefinition } from "./browser-machine";
import type { BusinessUnit } from "./models";
import type { PermissionSignalRow } from "./operator-permission-feedback";
import { readBusinessArchitecture } from "./production-architecture";
import { frozenProduction } from "./production-delivery";
import { primaryMachineReadiness } from "./production-machine";
import { resourceTurnReply } from "./foreman-resource-reply";

export function operatorResourceRequest(signal: PermissionSignalRow) {
  return signal.unit_kind === "operator" && signal.requires_action && signal.kind === "resource_request" && signal.required_resource !== "project-source"
    && ["harness", "script"].includes(signal.source);
}

const resourceRequestPredicate = `signal.kind='resource_request' AND signal.source IN ('harness','script') AND signal.requires_action=1
  AND (signal.required_resource IS NULL OR signal.required_resource<>'project-source')
  AND EXISTS (SELECT 1 FROM business_units definition WHERE definition.id=signal.unit_id
    AND definition.business_system_id=signal.business_system_id AND definition.kind='operator')`;

// All the ordinary resource fences share one fixed predicate. Runtime values are bound by the stores.
export const resourceWaitFence = `SELECT 1 FROM operator_foreman_signals signal WHERE signal.unit_run_id=? AND ${resourceRequestPredicate}
  AND (signal.foreman_inbox_id=? OR (signal.status IN ('queued','acknowledged') AND signal.attempt=?))`;
export const finishNonResourceSignals = `UPDATE operator_foreman_signals AS signal SET status='resolved',updated_at=?
  WHERE foreman_inbox_id=? AND status IN ('queued','acknowledged') AND NOT (${resourceRequestPredicate})`;
export const lockResourceRuns = `SELECT id FROM business_runs WHERE id IN (
  SELECT signal.run_id FROM operator_foreman_signals signal WHERE signal.foreman_inbox_id=? AND ${resourceRequestPredicate}
) FOR UPDATE`;
export const appliedNonResourceSignal = `SELECT signal.id,signal.kind,signal.source,signal.required_resource
FROM operator_foreman_signals AS signal JOIN foreman_outbox AS reply ON reply.id=signal.foreman_inbox_id
WHERE signal.run_id=? AND signal.unit_run_id=? AND signal.foreman_inbox_id=? AND signal.status IN ('queued','acknowledged')
  AND signal.requires_action=1 AND reply.business_status='applied' AND signal.source<>'resource_dispatch'
  AND NOT (${resourceRequestPredicate})
  AND (signal.kind<>'permission_request' OR EXISTS (SELECT 1 FROM runtime_permission_grants AS grant_row WHERE grant_row.signal_id=signal.id))`;

export const operatorResourceTurn = `SELECT 1 FROM operator_foreman_signals signal
  WHERE signal.foreman_inbox_id=? AND signal.id=? AND signal.run_id=? AND signal.unit_run_id=? AND ${resourceRequestPredicate}`;

// A turn may publish a Machine, edit the graph and bind unrelated resources.
// Only this attempt's request can authorize a transition out of its wait.
const ordinaryWait = `
  SELECT signal.id,signal.required_resource,signal.unit_id,signal.run_id,signal.unit_run_id,signal.business_system_id,
    signal.project_id,signal.foreman_inbox_id,signal.detail,signal.requested_action,signal.refs,inbox.status AS foreman_status,
    signal.attempt AS signal_attempt,unit.attempt,unit.production_contract,run.status AS run_status,system_row.metadata AS system_metadata
  FROM operator_foreman_signals signal
  JOIN foreman_outbox inbox ON inbox.id=signal.foreman_inbox_id
  JOIN action_requests action ON action.source='operator_signal' AND action.source_id=signal.id
    AND action.foreman_inbox_id=inbox.id AND action.run_id=signal.run_id AND action.unit_run_id=signal.unit_run_id
  JOIN unit_runs unit ON unit.id=signal.unit_run_id AND unit.unit_id=signal.unit_id AND unit.run_id=signal.run_id
  JOIN business_runs run ON run.id=unit.run_id AND run.business_system_id=signal.business_system_id
  JOIN business_systems system_row ON system_row.id=run.business_system_id AND system_row.status='active'
  JOIN business_units op ON op.id=unit.unit_id AND op.kind='operator' AND op.business_system_id=run.business_system_id
    AND (op.project_id=signal.project_id OR (op.project_id IS NULL AND signal.project_id IS NULL))
  WHERE op.status<>'archived'
    AND ${resourceRequestPredicate} AND signal.status IN ('queued','acknowledged')
    AND unit.waiting_foreman_id=inbox.id AND unit.status='waiting_resources' AND unit.error='waiting-foreman-action'
    AND run.status IN ('queued','running','failed','paused')`;

export const operatorResourceWait = ordinaryWait + `
    AND inbox.id=? AND inbox.status='claimed' AND action.status='open'
    AND (signal.attempt=unit.attempt OR signal.attempt IS NULL)`;

export const ordinaryBrowserWait = ordinaryWait + `
    AND inbox.status IN ('claimed','done') AND action.status IN ('open','waiting_human')
    AND signal.attempt=unit.attempt AND signal.project_id IS NOT NULL AND signal.required_resource IS NOT NULL`;

export type ResourceWait = {
  id: string; required_resource: string | null; unit_id: string; run_id: string; unit_run_id: string;
  project_id: string | null; signal_attempt: number | null; foreman_status: string;
  business_system_id: string; attempt: number; production_contract: string | null; run_status: string; system_metadata: string;
};

export type ResourceProof = { name: string; kind: string; resourceId: string };

export const browserTicketForWait = `SELECT ticket.config,ticket.status,card.status AS card_status
  FROM browser_authorizations ticket LEFT JOIN human_action_cards card ON card.source_ref=ticket.id
    AND card.kind='browser_authorization' AND card.idempotency_key=? AND card.business_system_id=? AND card.project_id=?
  WHERE ticket.id=?`;
export type BrowserTicketForWait = { config: string; status: string; card_status: string | null };

export function ordinaryLoginState(wait: ResourceWait, ticket?: BrowserTicketForWait | null, proof?: ResourceProof | null) {
  if (!ticket) return;
  if (!ticket.card_status || !wait.project_id || wait.signal_attempt === null
    || Number(wait.signal_attempt) !== Number(wait.attempt) || wait.required_resource === frozenProduction(wait)?.primaryMachineId) return "invalid";
  const config = JSON.parse(ticket.config);
  if (config.mode !== "web" || config.projectId !== wait.project_id || config.signalId !== wait.id
    || config.name !== wait.required_resource || !config.accountId) return "invalid";
  if (["finishing", "applied"].includes(ticket.status) && ["open", "claimed", "applied"].includes(ticket.card_status)
    && proof?.kind === "browser_account" && proof.name === config.name && proof.resourceId === config.accountId) return "verified";
  if (["created", "opening", "pending", "verified", "finishing"].includes(ticket.status)
    && ["open", "claimed"].includes(ticket.card_status)) return "pending";
  return "invalid";
}

export const waitingForBrowser = "UPDATE action_requests SET status='waiting_human',updated_at=? WHERE id=? AND status='open'";
export const completedBrowserTurn = `UPDATE foreman_outbox SET business_status=?,business_reason=?
  WHERE id=? AND status='done' AND (business_reason IS NULL OR business_reason<>?)`;

export function resumedBrowserOutcome(signal: PermissionSignalRow) {
  const reason = signal.receipt_reason;
  if (signal.receipt_outcome !== "applied" || (reason !== "operator-browser-queued" && reason !== "operator-browser-paused")) return;
  return { businessStatus: "applied" as const, reason,
    body: resourceTurnReply({ status: reason === "operator-browser-paused" ? "paused" : "queued", login: "verified" }) };
}

export const operatorResourceProof = `
  SELECT proof.name,proof.kind,proof.resource_id AS "resourceId"
  FROM business_resource_resolutions proof
  JOIN business_resource_grants binding ON binding.unit_id=? AND binding.binding_name=proof.name
    AND binding.kind=proof.kind AND binding.resource_id=proof.resource_id AND binding.revoked_at IS NULL
  WHERE proof.signal_id=? AND (proof.name=? OR proof.resource_id=?)
    AND (proof.kind='browser_account' OR (proof.kind='secret' AND EXISTS (
      SELECT 1 FROM secret_requests item WHERE item.id=proof.resource_id AND item.status='available'))
      OR (proof.kind='machine' AND EXISTS (
      SELECT 1 FROM business_units machine JOIN business_systems owner_system ON owner_system.id=machine.business_system_id
      WHERE machine.id=proof.resource_id AND owner_system.status='active' AND machine.kind='machine' AND machine.status='ready')))`;

export function requestedBinding(wait: ResourceWait, proof: ResourceProof) {
  const name = wait.required_resource;
  if (!name || (name !== proof.name && name !== proof.resourceId)) return false;
  if (name === frozenProduction(wait)?.primaryMachineId) return proof.kind === "machine" && name === proof.resourceId;
  return true;
}

export const rebuiltTurn = `SELECT link.run_id,link.verified_at,replacement.status
  FROM operator_run_rebuilds link JOIN business_runs replacement ON replacement.id=link.run_id
  WHERE link.source_inbox_id=?`;
export type RebuiltTurn = { run_id: string; verified_at: string | null; status: string };

export function rebuiltResourceOutcome(row: RebuiltTurn) {
  return {
    businessStatus: row.verified_at ? "verified" as const : "verification_pending" as const,
    reason: row.verified_at ? "operator-fault-verified" : "operator-resource-rebuilt",
    body: resourceTurnReply({ status: "rebuilt", replacementRunId: row.run_id, replacementStatus: row.status,
      verified: !!row.verified_at }),
  };
}

export const resumeResourceWait = `UPDATE unit_runs SET status=?,session_id=NULL,error=NULL,waiting_foreman_id=NULL,updated_at=?
  WHERE id=? AND run_id=? AND attempt=? AND waiting_foreman_id=? AND status='waiting_resources' AND error='waiting-foreman-action'`;

export function resourceTurnOutcome(wait: ResourceWait | null,
  proof?: ResourceProof | null, primary?: BusinessUnit, granted?: BusinessUnit,
  login?: ReturnType<typeof ordinaryLoginState>, browserCallback = false) {
  const blocked = (reason = "operator-resource-unverified") => ({
    businessStatus: "blocked_input" as const, reason, binding: undefined,
    body: resourceTurnReply({ status: "waiting", reason, login }),
  });
  if (!wait || !wait.required_resource || login === "invalid") return blocked();
  if (login === "pending") return {
    businessStatus: "applied" as const, reason: "browser-authorization", binding: undefined,
    body: resourceTurnReply({ status: "waiting", login }),
  };
  const contract = frozenProduction(wait);
  let binding = proof && requestedBinding(wait, proof) ? proof : undefined;
  if (contract) {
    const architecture = readBusinessArchitecture({ id: wait.business_system_id, metadata: JSON.parse(wait.system_metadata) });
    const current = architecture?.units.find(item => item.primaryOperatorId === wait.unit_id);
    if (architecture && current?.primaryMachineId !== contract.primaryMachineId) return blocked("operator-resource-rebuild-required");
    if (!primaryMachineReadiness(wait.business_system_id, contract, primary).ready) {
      return blocked(login === "verified" ? "operator-browser-machine-unavailable" : undefined);
    }
    // Same-system primary access is inherent. Publishing the original ID can suffice without another grant.
    if (wait.required_resource === contract.primaryMachineId) {
      binding = { name: wait.required_resource, kind: "machine", resourceId: contract.primaryMachineId };
    }
  }
  if (!binding) return blocked();
  if (binding.kind === "machine" && binding.resourceId !== contract?.primaryMachineId &&
      (!granted || (!authoredMachineForCaller(granted, wait.business_system_id, true) && !browserMachineDefinition(granted)))) return blocked();
  const status = wait.run_status === "paused" ? "paused" : "queued";
  return {
    businessStatus: "applied" as const, reason: browserCallback ? `operator-browser-${status}` : `operator-resource-${status}`, binding,
    body: resourceTurnReply({ status, login }),
  };
}
