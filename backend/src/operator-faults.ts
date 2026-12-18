import type { OperatorBindingFailure } from "./operator-binding";
import { createHash } from "node:crypto";
import { dispatchBindingEvidence } from "./operator-dispatch-evidence";
import type { BusinessUnit, UnitRun } from "./models";
import { operatorOutputGate } from "./operator-output-gate";
import { sanitizePortableText } from "./portable-sanitizer";
import { upsert, type SqlDialect } from "./sql";

export const operatorBindingFaultReasons: readonly OperatorBindingFailure["reason"][] = [
  "operator-harness-not-configured", "operator-harness-mismatch", "operator-harness-unsupported",
  "operator-harness-ambiguous", "operator-model-invalid", "operator-profile-not-configured",
  "operator-profile-role-mismatch", "operator-profile-runtime-mismatch",
];

export const operatorFaultSource = "operator-binding-fault";
export const executionFaultReason = "operator-execution-fault";
export type ExecutionFault = { cause: string; summary: string; detail?: string; refs: string[] };
export const resumableProgram = `SELECT 1 FROM operator_programs p WHERE p.unit_run_id=unit.id AND p.attempt=unit.attempt
  AND p.status IN ('queued','waiting','running','needs_agent','completed')`;
export function recordExecutionFault(dialect: SqlDialect, id: string, attempt: number, signalId: string, at: string,
  execution: ExecutionFault, outputContract?: string, evidence?: string) {
  const details: OperatorFaultDetails = { reason: executionFaultReason, execution, outputContract, evidence };
  return {
    sql: upsert(dialect, "operator_faults", ["unit_run_id", "attempt", "reason", "details", "status", "signal_id", "created_at", "updated_at"],
      ["unit_run_id", "attempt"], ["reason", "details", "status", "signal_id", "updated_at"]),
    params: [id, attempt, details.reason, JSON.stringify(details), "open", signalId, at, at],
  };
}
// Keep the execution issue in the existing fault lifecycle. A timed wake must reconstruct
// the same signal and its evidence even if the original Harness and workspace are gone.
export const executionFaultInbox = `
  SELECT 1 FROM operator_faults fault JOIN operator_foreman_signals signal ON signal.id=fault.signal_id
  WHERE signal.foreman_inbox_id=? AND fault.reason='operator-execution-fault'
`;
const waitingFaultReasons = [
  "operator-codex-credential-required",
  ...operatorBindingFaultReasons, "operator-runtime-unavailable", "operator-image-unavailable", "machine-dispatcher-not-configured",
];
export const operatorFaultSchema = `
  CREATE TABLE IF NOT EXISTS operator_faults (
    unit_run_id VARCHAR(191) NOT NULL, attempt INTEGER NOT NULL, reason VARCHAR(64) NOT NULL,
    details TEXT NOT NULL, status VARCHAR(32) NOT NULL, signal_id VARCHAR(191) NOT NULL,
    created_at VARCHAR(64) NOT NULL, updated_at VARCHAR(64) NOT NULL,
    PRIMARY KEY (unit_run_id, attempt)
  );
  CREATE INDEX IF NOT EXISTS operator_fault_signal ON operator_faults(signal_id);
  CREATE TABLE IF NOT EXISTS operator_fault_followups (
    signal_id VARCHAR(191) NOT NULL, evidence_digest VARCHAR(64) NOT NULL,
    created_at VARCHAR(64) NOT NULL, PRIMARY KEY (signal_id,evidence_digest)
  );
  CREATE TABLE IF NOT EXISTS operator_fault_verifications (
    run_id VARCHAR(191) PRIMARY KEY, fault_unit_run_id VARCHAR(191) NOT NULL, fault_attempt INTEGER NOT NULL,
    unit_id VARCHAR(191) NOT NULL, contract TEXT NOT NULL, verified INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS operator_run_rebuilds (
    source_run_id VARCHAR(191) PRIMARY KEY, source_unit_run_id VARCHAR(191) NOT NULL, source_attempt INTEGER NOT NULL,
    source_inbox_id VARCHAR(191) NOT NULL UNIQUE, source_signal_id VARCHAR(191) NOT NULL,
    run_id VARCHAR(191) NOT NULL UNIQUE, unit_id VARCHAR(191) NOT NULL, contract TEXT NOT NULL,
    created_at VARCHAR(64) NOT NULL, verified_at VARCHAR(64)
  );
`;

export const recoverableOperatorFaults = `
  SELECT unit.* FROM unit_runs AS unit
  JOIN business_runs AS run ON run.id=unit.run_id
  JOIN business_units AS definition ON definition.id=unit.unit_id
  LEFT JOIN operator_faults AS fault ON fault.unit_run_id=unit.id AND fault.attempt=unit.attempt
  LEFT JOIN operator_foreman_signals AS fault_signal ON fault_signal.id=fault.signal_id
  LEFT JOIN foreman_outbox AS envelope ON envelope.id=fault_signal.foreman_inbox_id
  LEFT JOIN business_talk_messages AS message ON message.id=envelope.message_id
  LEFT JOIN action_requests AS fault_action ON fault_action.source_id=fault_signal.id AND fault_action.source='operator_signal'
  WHERE run.status IN ('queued','running','failed') AND definition.status<>'archived'
    AND ((unit.status IN ('failed','blocked') AND unit.error IS NOT NULL AND unit.error NOT IN ('predecessor-failed','BROWSER_AUTHORIZATION_CANCELLED'))
      OR (unit.status='waiting_resources' AND unit.error IN ('operator-execution-fault',${waitingFaultReasons.map(() => "?").join(",")}))
      OR (unit.status='queued' AND (unit.error='operator-image-unavailable'
        OR (unit.error='worker-stale-recovered' AND NOT EXISTS (${resumableProgram})))))
    AND (fault.signal_id IS NULL OR (fault.status IN ('open','waiting_human')
      AND (fault_signal.status IS NULL OR fault_signal.status<>'cancelled')
      AND (envelope.status IS NULL OR envelope.status<>'cancelled')
      AND (message.id IS NULL OR fault_action.id IS NULL)))
`;
export const recoverableOperatorFaultParams = waitingFaultReasons;

export function faultTurnOutcome(fault: string | null | undefined, verifying: boolean) {
  if (fault === "resolved") return "verified";
  if (fault === "open" || fault === "waiting_human") return verifying ? "verification_pending" : "diagnosis_pending";
}

export const faultVerificationStarted = `SELECT 1 FROM operator_faults f
  JOIN unit_runs u ON u.id=f.unit_run_id WHERE f.signal_id=? AND (
    u.attempt>f.attempt OR EXISTS (SELECT 1 FROM operator_run_rebuilds b WHERE b.source_signal_id=f.signal_id)
    OR EXISTS (SELECT 1 FROM operator_fault_verifications v JOIN business_runs r ON r.id=v.run_id
      WHERE v.fault_unit_run_id=u.id AND v.fault_attempt=f.attempt AND r.status IN ('running','queued','paused')))`;

export const verifiedFaultEnvelope = `
  UPDATE foreman_outbox SET business_status='verified',business_reason='operator-fault-verified'
  WHERE id=(SELECT foreman_inbox_id FROM operator_foreman_signals WHERE id=?)
    AND status='done' AND business_status IN ('diagnosis_pending','verification_pending')
`;

// A finished conversation can leave the same business attempt blocked. Keep the original
// conversation and signal, and deliver a follow-up once per distinct set of repair evidence.
export type UnattendedFault = {
  unit_run_id: string; run_id: string; unit_id: string; attempt: number;
  signal_id: string; inbox_id: string; details: string; last_card_change: string | null; action_payload: string;
  unsafe_at: string | null;
};
// Only a completed platform rejection can suppress a configuration-only follow-up.
// A scheduled wake or a new card decision takes precedence over that old receipt.
export function checkFollowupEffects(fault: UnattendedFault, wakeReason: FaultExternalWait["wakeReason"]) {
  return !wakeReason && !!fault.unsafe_at && (!fault.last_card_change || fault.last_card_change < fault.unsafe_at);
}
export const unattendedFaults = `
  SELECT fault.unit_run_id,unit.run_id,unit.unit_id,fault.attempt,fault.signal_id,
    inbox.id AS inbox_id,fault.details,action.payload AS action_payload,
    CASE WHEN inbox.status='done' AND inbox.business_status='diagnosis_pending'
      AND inbox.business_reason='RUN_REBUILD_UNSAFE' THEN inbox.completed_at END AS unsafe_at,
    (SELECT MAX(card.updated_at) FROM human_action_cards card
      WHERE card.correlation_id=action.correlation_id) AS last_card_change
  FROM operator_faults fault
  JOIN unit_runs unit ON unit.id=fault.unit_run_id AND unit.attempt=fault.attempt
  JOIN business_runs run ON run.id=unit.run_id
  JOIN business_units definition ON definition.id=unit.unit_id AND definition.status<>'archived'
  JOIN business_systems business ON business.id=run.business_system_id AND business.status='active'
  JOIN operator_foreman_signals fault_signal ON fault_signal.id=fault.signal_id
  JOIN action_requests action ON action.source_id=fault.signal_id AND action.source='operator_signal'
  JOIN foreman_outbox inbox ON inbox.id=fault_signal.foreman_inbox_id
  WHERE fault.status IN ('open','waiting_human') AND run.status IN ('failed','running','queued')
    AND unit.status IN ('failed','blocked','waiting_resources','queued')
    AND inbox.status IN ('done','failed') AND inbox.completed_at<=?
    AND action.status IN ('open','waiting_human') AND fault_signal.status IN ('queued','acknowledged')
    AND NOT EXISTS (SELECT 1 FROM human_action_cards card WHERE card.status IN ('open','claimed')
      AND card.source_ref IN (fault.signal_id,inbox.id))
    AND NOT EXISTS (SELECT 1 FROM human_action_cards card WHERE card.status IN ('open','claimed')
      AND card.correlation_id=action.correlation_id)
    AND NOT EXISTS (SELECT 1 FROM operator_fault_verifications proof JOIN business_runs verifying ON verifying.id=proof.run_id
      WHERE proof.fault_unit_run_id=unit.id AND proof.fault_attempt=unit.attempt AND verifying.status IN ('queued','running'))
`;

export function operatorImplementation(unit: BusinessUnit) {
  const script = unit.metadata.script as { source?: string } | undefined;
  return createHash("sha256").update(JSON.stringify([unit.metadata.operator_mode, unit.harnessRuntime,
    unit.profileId, unit.model, unit.metadata.operator_mode === "script" ? script?.source : undefined])).digest("hex");
}

export function followupEvidence(unit: BusinessUnit, profiles: Parameters<typeof dispatchBindingEvidence>[1], grant: unknown,
  cardChange: string | null, primaryMachineId?: string | null) {
  const binding = dispatchBindingEvidence(unit, profiles);
  const effective = profiles.find(profile => profile.id === binding.selectedProfileId);
  // Existing external waits still compare against their original digest until they wake.
  const evidence = primaryMachineId === undefined ? [binding] : [
    binding.selectedProfileId, binding.effectiveModel, binding.credentialConfigured, binding.reason,
    binding.selectedProfileId ? null : binding.configuredRuntimes, operatorImplementation(unit), primaryMachineId,
  ];
  return createHash("sha256").update(JSON.stringify([...evidence, effective?.image, unit.metadata.output_gate, grant, cardChange])).digest("hex");
}

export const faultFollowUpOwner = "厂长";
export type FaultExternalWaitInput = { dependency: string; wakeAt: string; wakeOnEvidenceChange: boolean };
export type FaultExternalWait = FaultExternalWaitInput & {
  responsible: string;
  waitId?: string;
  inboxId: string;
  evidence: string;
  evidenceVersion?: number;
  registeredAt: string;
  cancelledAt?: string;
  wokenAt?: string;
  wakeReason?: "deadline" | "evidence_changed";
};

export function parseFaultExternalWait(input: Record<string, unknown>, now: string): FaultExternalWaitInput | undefined {
  const dependency = typeof input.dependency === "string" ? sanitizePortableText(input.dependency.trim()) : undefined;
  if (!dependency || typeof input.wakeAt !== "string" || typeof input.wakeOnEvidenceChange !== "boolean"
    || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(input.wakeAt)) return;
  const time = Date.parse(input.wakeAt);
  if (!Number.isFinite(time) || time <= Date.parse(now)) return;
  return { dependency, wakeAt: new Date(time).toISOString(), wakeOnEvidenceChange: input.wakeOnEvidenceChange };
}

export function isSameFaultExternalWait(prior: FaultExternalWait | undefined, inboxId: string, wait: FaultExternalWaitInput): prior is FaultExternalWait {
  return prior?.inboxId === inboxId && prior.responsible === faultFollowUpOwner
    && prior.dependency === wait.dependency && prior.wakeAt === wait.wakeAt && prior.wakeOnEvidenceChange === wait.wakeOnEvidenceChange;
}

export function faultExternalWake(wait: FaultExternalWait, at: string, evidence: string): FaultExternalWait["wakeReason"] {
  if (wait.cancelledAt || wait.wokenAt) return;
  if (wait.wakeAt <= at) return "deadline";
  if (wait.wakeOnEvidenceChange && wait.evidence !== evidence) return "evidence_changed";
}

function faultExternalWaitId(wait: FaultExternalWait) {
  return wait.waitId ?? createHash("sha256").update(JSON.stringify([wait.inboxId, wait.registeredAt, wait.dependency, wait.wakeAt,
    wait.wakeOnEvidenceChange, wait.evidence])).digest("hex");
}

export function cancelFaultExternalWaitRecord(wait: FaultExternalWait | undefined, inboxId: string, waitId: string, at: string) {
  if (!wait || wait.inboxId !== inboxId || wait.wokenAt || faultExternalWaitId(wait) !== waitId) return;
  return wait.cancelledAt ? wait : { ...wait, waitId, cancelledAt: at };
}

export function publicFaultExternalWait(wait?: FaultExternalWait) {
  if (!wait) return;
  const { dependency, wakeAt, wakeOnEvidenceChange, registeredAt, cancelledAt, wokenAt, wakeReason } = wait;
  const status = cancelledAt ? "cancelled" : wokenAt ? "woken" : "pending";
  return { waitId: faultExternalWaitId(wait), status, responsible: faultFollowUpOwner, dispatch: "none" as const,
    dependency, wakeAt, wakeOnEvidenceChange, registeredAt, cancelledAt, wokenAt, wakeReason };
}

export function wakeDigest(evidence: string, wait: FaultExternalWait) {
  return createHash("sha256").update(JSON.stringify([evidence, faultExternalWaitId(wait), wait.wakeReason])).digest("hex");
}

export const faultExternalAction = `
  SELECT id,payload,(SELECT MAX(card.updated_at) FROM human_action_cards card
    WHERE card.correlation_id=action.correlation_id) AS last_card_change
  FROM action_requests action WHERE action.source='operator_signal' AND action.source_id=?
`;
export type FaultExternalAction = { id: string; payload: string; last_card_change: string | null };
export type FaultExternalWaitCancellation = { runId: string; unitRunId: string; attempt: number; waitId: string; projectId?: string };

export function parseFaultWaitCancellation(input: Record<string, unknown>, runId: string): FaultExternalWaitCancellation | undefined {
  const { unitRunId, attempt, waitId, projectId } = input;
  const validId = (value: unknown): value is string => typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9_.:@-]{0,191}$/.test(value);
  if (!validId(unitRunId) || typeof attempt !== "number" || !Number.isSafeInteger(attempt) || attempt < 1
    || typeof waitId !== "string" || !/^(?:[a-f0-9]{64}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/.test(waitId)
    || (projectId !== undefined && !validId(projectId))) return;
  return { runId, unitRunId, attempt, waitId, projectId };
}

export const faultWaitNotCancellable = { code: "OPERATOR_FAULT_WAIT_NOT_CANCELLABLE", message: "这条定时复查已变化，请刷新运行详情" };

export type CancellableFaultExternalWait = { id: string; payload: string; inbox_id: string };
const faultExternalWaitsFrom = `
  FROM operator_faults fault
  JOIN unit_runs unit ON unit.id=fault.unit_run_id AND unit.attempt=fault.attempt
  JOIN business_runs run ON run.id=unit.run_id
  JOIN business_units definition ON definition.id=unit.unit_id AND definition.status<>'archived'
  JOIN operator_foreman_signals signal ON signal.id=fault.signal_id
  JOIN foreman_outbox inbox ON inbox.id=signal.foreman_inbox_id
  JOIN action_requests action ON action.source_id=fault.signal_id AND action.source='operator_signal'
`;
const activeFaultExternalWaits = `
  WHERE run.status IN ('queued','running','failed') AND unit.status IN ('queued','failed','blocked','waiting_resources')
    AND fault.status IN ('open','waiting_human') AND action.status IN ('open','waiting_human')
    AND inbox.status<>'cancelled' AND signal.status IN ('queued','acknowledged')
`;
export const cancellableFaultExternalWait = `
  SELECT action.id,action.payload,inbox.id AS inbox_id
  ${faultExternalWaitsFrom}
  ${activeFaultExternalWaits}
    AND run.business_system_id=? AND run.id=? AND unit.id=? AND fault.attempt=?
`;

export const scheduledFaultExternalWaits = `
  SELECT action.payload,inbox.id AS inbox_id,run.id AS run_id,run.business_system_id AS system_id,
    system.name AS system_name,unit.id AS unit_run_id,definition.name AS unit_name,
    definition.project_id,unit.attempt
  ${faultExternalWaitsFrom}
  JOIN business_systems system ON system.id=run.business_system_id AND system.status='active'
  ${activeFaultExternalWaits}
    AND action.payload LIKE ?
`;

export type OperatorFaultDetails = { reason: string; requiredRuntime?: string; configuredRuntimes?: readonly string[];
  outputContract?: string; execution?: ExecutionFault; evidence?: string; foremanRetryTo?: number };

export type OperatorFaultVerification = { runId: string; unitRunId: string; attempt: number; inboxId: string };
export const operatorFaultVerificationUnavailable = "OPERATOR_FAULT_VERIFICATION_UNAVAILABLE";

export function operatorFaultContract(unit: BusinessUnit): string | undefined {
  if (unit.metadata.operator_mode === "script" || unit.metadata.operator_role === "developer") return;
  try {
    const gate = operatorOutputGate(unit.metadata.output_gate);
    return JSON.stringify(gate ? { ...gate, required_files: [...gate.required_files].sort() } : null);
  } catch {
    return undefined;
  }
}

export const operatorFaultVerificationSource = `
  SELECT fault.details,fault.signal_id,unit.unit_id FROM operator_faults AS fault
  JOIN unit_runs AS unit ON unit.id=fault.unit_run_id AND unit.attempt=fault.attempt
  JOIN business_runs AS run ON run.id=unit.run_id
  JOIN operator_foreman_signals AS fault_signal ON fault_signal.id=fault.signal_id
  JOIN foreman_outbox AS inbox ON inbox.id=fault_signal.foreman_inbox_id
  WHERE run.business_system_id=? AND run.id=? AND unit.id=? AND fault.attempt=? AND inbox.id=?
    AND inbox.status='claimed' AND run.status IN ('running','failed') AND unit.status IN ('failed','blocked','waiting_resources')
    AND fault.status IN ('open','waiting_human')
`;

export const retryFaultedUnit = `
  UPDATE unit_runs SET status='queued',attempt=attempt+1,session_id=NULL,outputs='[]',error=NULL,
    waiting_foreman_id=NULL,accepted_output_contract=NULL,production_receipt=NULL,updated_at=?
  WHERE run_id=? AND (id=? OR (status='blocked' AND error='predecessor-failed'))
`;

export const insertOperatorFaultVerification = `
  INSERT INTO operator_fault_verifications(run_id,fault_unit_run_id,fault_attempt,unit_id,contract) VALUES (?,?,?,?,?)
`;

export const markOperatorFaultVerification = `
  UPDATE operator_fault_verifications SET verified=1 WHERE run_id=? AND unit_id=? AND contract=?
`;

export function operatorFaultSignal(unit: BusinessUnit, run: UnitRun, details: OperatorFaultDetails) {
  const execution = details.execution;
  if (execution) return {
    runId: run.runId, unitRunId: run.id, unitId: unit.id, businessSystemId: unit.businessSystemId,
    projectId: unit.projectId, kind: "blocked" as const, severity: "blocking" as const, summary: execution.summary,
    detail: [execution.cause, execution.detail].filter(Boolean).join("\n"),
    source: operatorFaultSource as typeof operatorFaultSource, requiresAction: true,
    refs: [`unit-run:${run.id}:attempt:${run.attempt}`, ...execution.refs],
    dedupeKey: `${run.id}:execution-fault:${run.attempt}`, execution,
  };
  const summary = details.requiredRuntime && details.configuredRuntimes
    ? `此 Operator 需要 ${details.requiredRuntime}，已配置 ${details.configuredRuntimes.join("、")}`
    : faultSummary(details.reason);
  return {
    runId: run.runId, unitRunId: run.id, unitId: unit.id, businessSystemId: unit.businessSystemId,
    projectId: unit.projectId, kind: "blocked" as const, severity: "blocking" as const, summary,
    ...(details.reason === "operator-codex-credential-required" && { requiredResource: unit.profileId, requestedAction: "business.run.retry" }),
    detail: details.reason === "operator-output-gate-missing" ? run.error ?? details.reason : details.reason, source: operatorFaultSource as typeof operatorFaultSource, requiresAction: true,
    refs: [`unit-run:${run.id}:attempt:${run.attempt}`], dedupeKey: `${run.id}:binding-fault:${run.attempt}`,
  };
}

function faultSummary(reason: string): string {
  if (reason === "operator-codex-credential-required") return "Operator 专用 Codex 配置缺少模型凭据";
  if (reason === "codex-acp-missing-openai-api-key") return "Codex 会话缺少 OPENAI_API_KEY";
  if (reason === "codex-acp-system-error") return "Codex 会话报告系统错误";
  if (reason.startsWith("operator-output-gate-")) return "Operator 产出未通过业务验收";
  if (reason.startsWith("machine-")) return "Machine 运行需要处理";
  if (reason === "operator-runtime-unavailable" || reason === "operator-image-unavailable") return "Operator 执行环境暂不可用";
  if (reason === "worker-stale-recovered" || reason === "CONTROL_PLANE_RESTART") return "执行工位的运行连接失效";
  if (operatorBindingFaultReasons.some((candidate) => candidate === reason)) return "Operator Harness 无法绑定";
  return "Operator 执行需要处理";
}

export function unitFaultDetails(unit: BusinessUnit, run: UnitRun): OperatorFaultDetails | undefined {
  const error = run.error;
  if (!error || error === "predecessor-failed" || error === "BROWSER_AUTHORIZATION_CANCELLED") return;
  if (error === executionFaultReason) return { reason: error, outputContract: operatorFaultContract(unit),
    execution: { cause: "script_failed", summary: "Operator 已上报执行故障", refs: [] } };
  const known = waitingFaultReasons.some((reason) => reason === error)
    || error === "codex-acp-missing-openai-api-key" || error === "codex-acp-system-error"
    || error === "worker-stale-recovered" || error === "CONTROL_PLANE_RESTART"
    || /^operator-output-gate-(invalid|kind-mismatch|file-required)$/.test(error);
  if (!known && run.status !== "failed" && run.status !== "blocked") return;
  return {
    reason: error.startsWith("operator-output-gate-missing:") ? "operator-output-gate-missing" : known ? error : `${unit.kind}-execution-failed`,
    outputContract: unit.kind === "machine" ? "machine" : operatorFaultContract(unit),
  };
}

export const verifiedOperatorFaults = `
  SELECT fault.unit_run_id, fault.attempt, fault.signal_id, fault.details, unit.accepted_output_contract FROM operator_faults AS fault
  JOIN unit_runs AS unit ON unit.id=fault.unit_run_id JOIN business_runs AS run ON run.id=unit.run_id
  WHERE run.id=? AND run.status='completed' AND unit.status='completed' AND unit.attempt>=fault.attempt
    AND fault.status IN ('open','waiting_human') AND unit.accepted_output_contract IS NOT NULL
`;

export function hasMatchingOperatorFaultContract(row: { details: string; accepted_output_contract: string }): boolean {
  const expected = (JSON.parse(row.details) as OperatorFaultDetails).outputContract;
  return expected !== undefined && expected === row.accepted_output_contract;
}

export const linkedVerifiedOperatorFaults = `
  SELECT fault.unit_run_id,fault.attempt,fault.signal_id
  FROM operator_fault_verifications AS proof
  JOIN operator_faults AS fault ON fault.unit_run_id=proof.fault_unit_run_id AND fault.attempt=proof.fault_attempt
  JOIN unit_runs AS original ON original.id=fault.unit_run_id AND original.attempt=fault.attempt
  JOIN business_runs AS run ON run.id=proof.run_id
  WHERE proof.run_id=? AND proof.verified=1 AND run.status='completed' AND fault.status IN ('open','waiting_human')
`;

export type RetryAncestor = { unit_run_id: string; signal_id: string; attempt: number; details: string; source_details: string };
export const retryAncestors = `SELECT older.unit_run_id,older.signal_id,older.attempt,older.details,source.details AS source_details
  FROM operator_faults source JOIN operator_faults older ON older.unit_run_id=source.unit_run_id AND older.attempt<source.attempt
  JOIN operator_foreman_signals current_signal ON current_signal.id=source.signal_id
  JOIN operator_foreman_signals previous_signal ON previous_signal.id=older.signal_id
    AND previous_signal.business_system_id=current_signal.business_system_id AND previous_signal.run_id=current_signal.run_id
    AND previous_signal.unit_id=current_signal.unit_id AND previous_signal.unit_run_id=current_signal.unit_run_id
    AND (previous_signal.project_id=current_signal.project_id OR (previous_signal.project_id IS NULL AND current_signal.project_id IS NULL))
  WHERE source.signal_id=? AND older.status IN ('open','waiting_human') ORDER BY older.attempt DESC`;

// Rebuilding cancels the source run, so it cannot pass verifiedOperatorFaults.
// Close only the contiguous Foreman retries covered by this exact source contract.
export function verifiedRetryAncestors(attempt: number, rows: RetryAncestor[]) {
  const result: RetryAncestor[] = [];
  for (const row of rows) {
    const details = JSON.parse(row.details) as OperatorFaultDetails;
    if (Number(row.attempt) !== attempt - 1 || details.foremanRetryTo !== attempt || !details.outputContract
      || details.outputContract !== JSON.parse(row.source_details).outputContract) break;
    result.push(row);
    attempt--;
  }
  return result;
}

export const operatorFaultEnvelopes = `
  SELECT fault_signal.foreman_inbox_id FROM operator_faults AS fault
  JOIN operator_foreman_signals AS fault_signal ON fault_signal.id=fault.signal_id
  JOIN unit_runs AS unit ON unit.id=fault.unit_run_id
  WHERE unit.run_id=? AND fault.status IN ('open','waiting_human')
`;

export const operatorFaultSignals = `
  SELECT fault.signal_id FROM operator_faults AS fault JOIN unit_runs AS unit ON unit.id=fault.unit_run_id
  WHERE unit.run_id=? AND fault.status IN ('open','waiting_human')
`;

export const cancelOperatorCredentialCards = `UPDATE human_action_cards SET status='cancelled',claim_token=NULL,
  claim_expires_at=NULL,claimed_by=NULL,updated_at=? WHERE kind='harness_credential' AND status IN ('open','claimed')
    AND source_ref IN (${operatorFaultEnvelopes} AND fault.reason='operator-codex-credential-required')`;
