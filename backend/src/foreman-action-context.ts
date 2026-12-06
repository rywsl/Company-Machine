import { sanitizePortableText } from "./portable-sanitizer";
import { validateOperatorSandboxGrant, type OperatorSandboxGrant } from "./runtime-revisions";
import { buildInClause } from "./sql";
import type { AsyncStateDatabase, StateDatabase } from "./state-database";
import { publicFaultExternalWait, type FaultExternalWait } from "./operator-faults";

type ForemanActionScope = {
  systemId?: string;
  projectId?: string;
  runId?: string;
  unitRunIds?: readonly string[];
  metadata?: Record<string, unknown>;
  credential?: string;
  limit?: number;
  canCancelExternalWait?: boolean;
};

type WaitRow = {
  run_id: string;
  unit_run_id: string;
  unit_id: string;
  unit_kind: string | null;
  status: string;
  code: string | null;
  updated_at: string;
  action_id: string | null;
  action_kind: string | null;
  action_status: string | null;
  summary: string | null;
  payload: string | null;
  signal_status: string | null;
  signal_id: string | null;
  signal_kind: string | null;
  signal_summary: string | null;
  required_resource: string | null;
  detail: string | null;
  requested_action: string | null;
  permission_request: string | null;
  foreman_inbox_id: string | null;
  foreman_status: string | null;
  foreman_reason: string | null;
  receipt_outcome: string | null;
  receipt_reason: string | null;
  receipt_result: string | null;
  cancellable_fault_inbox_id: string | null;
};

function referenceId(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 && value.length <= 256 ? value : undefined;
}

function selectWaits(scope: ForemanActionScope) {
  const predicates = ["run.business_system_id=?", "unit.status IN ('waiting_resources','blocked','failed')"];
  const params: unknown[] = [scope.systemId ?? null];
  if (scope.projectId) {
    predicates.push("binding.project_id=?");
    params.push(scope.projectId);
  }
  if (scope.unitRunIds) {
    const values = buildInClause(scope.unitRunIds);
    predicates.push(`unit.id IN (${values.sql})`);
    params.push(...values.params);
  }
  const runId = scope.runId ?? referenceId(scope.metadata?.run_id);
  const unitRunId = referenceId(scope.metadata?.unit_run_id);
  if (runId || unitRunId) {
    if (runId) {
      predicates.push("unit.run_id=?");
      params.push(runId);
    }
    if (unitRunId) {
      predicates.push("unit.id=?");
      params.push(unitRunId);
    }
  } else {
    const targets: Record<string, string[]> = { "unit.run_id": [], "unit.id": [], "unit.unit_id": [] };
    const references = scope.metadata?.references;
    for (const reference of Array.isArray(references) ? references.slice(0, 16) : []) {
      if (!reference || typeof reference !== "object") continue;
      const id = referenceId(reference.id);
      if (!id) continue;
      if (reference.kind === "run") targets["unit.run_id"].push(id);
      if (reference.kind === "unit_run") targets["unit.id"].push(id);
      if (reference.kind === "machine" || reference.kind === "operator") targets["unit.unit_id"].push(id);
    }
    const targetsSql = Object.entries(targets).flatMap(([column, ids]) => {
      if (!ids.length) return [];
      const values = buildInClause(ids);
      params.push(...values.params);
      return `${column} IN (${values.sql})`;
    });
    if (targetsSql.length) predicates.push(`(${targetsSql.join(" OR ")})`);
  }
  const limit = scope.limit && Number.isInteger(scope.limit) ? Math.max(1, Math.min(32, scope.limit)) : 8;
  params.push(limit);
  const sql = `
    SELECT waiting.run_id,waiting.unit_run_id,waiting.unit_id,waiting.unit_kind,waiting.status,waiting.code,waiting.updated_at,
      action.id AS action_id,action.kind AS action_kind,action.status AS action_status,action.summary,action.payload,
      signal.id AS signal_id,signal.kind AS signal_kind,signal.summary AS signal_summary,signal.status AS signal_status,
      signal.required_resource,signal.detail,signal.requested_action,signal.permission_request,
      COALESCE(action.foreman_inbox_id,signal.foreman_inbox_id,waiting.waiting_foreman_id) AS foreman_inbox_id, inbox.status AS foreman_status,
      inbox.business_reason AS foreman_reason, receipt.outcome AS receipt_outcome, receipt.reason AS receipt_reason,
      receipt.result AS receipt_result,
      CASE WHEN fault.status IN ('open','waiting_human') AND action.status IN ('open','waiting_human')
        AND waiting.run_status IN ('queued','running','failed') AND waiting.definition_status<>'archived'
        AND signal.status IN ('queued','acknowledged') AND fault_inbox.status<>'cancelled'
        THEN fault_inbox.id END AS cancellable_fault_inbox_id
    FROM (
      SELECT unit.run_id,unit.id AS unit_run_id,unit.unit_id,binding.kind AS unit_kind,
        unit.status,unit.error AS code,unit.updated_at,unit.waiting_foreman_id,
        run.status AS run_status,binding.status AS definition_status,unit.attempt
      FROM business_runs run
      JOIN unit_runs unit ON unit.run_id=run.id
      LEFT JOIN business_units binding ON binding.id=unit.unit_id AND binding.business_system_id=run.business_system_id
      WHERE ${predicates.join(" AND ")}
      ORDER BY unit.updated_at DESC,unit.id DESC
      LIMIT ?
    ) waiting
    LEFT JOIN action_requests action ON action.id=(
      SELECT candidate.id FROM action_requests candidate
      WHERE candidate.unit_run_id=waiting.unit_run_id AND (candidate.run_id IS NULL OR candidate.run_id=waiting.run_id)
        AND (waiting.waiting_foreman_id IS NULL OR candidate.foreman_inbox_id=waiting.waiting_foreman_id)
      ORDER BY candidate.updated_at DESC,candidate.id DESC LIMIT 1
    )
    LEFT JOIN operator_foreman_signals signal ON signal.unit_run_id=waiting.unit_run_id AND signal.run_id=waiting.run_id
      AND signal.id=CASE WHEN action.source='operator_signal' THEN action.source_id WHEN action.id IS NULL THEN (
        SELECT candidate.id FROM operator_foreman_signals candidate
        WHERE candidate.unit_run_id=waiting.unit_run_id AND candidate.run_id=waiting.run_id AND candidate.requires_action=1
          AND (waiting.waiting_foreman_id IS NULL OR candidate.foreman_inbox_id=waiting.waiting_foreman_id)
        ORDER BY candidate.updated_at DESC,candidate.id DESC LIMIT 1
      ) END
    LEFT JOIN foreman_outbox inbox ON inbox.id=COALESCE(action.foreman_inbox_id,signal.foreman_inbox_id,waiting.waiting_foreman_id)
    LEFT JOIN action_receipts receipt ON receipt.action_id=action.id
    LEFT JOIN operator_faults fault ON fault.signal_id=signal.id AND fault.unit_run_id=waiting.unit_run_id AND fault.attempt=waiting.attempt
    LEFT JOIN foreman_outbox fault_inbox ON fault_inbox.id=signal.foreman_inbox_id
    ORDER BY waiting.updated_at DESC,waiting.unit_run_id DESC`;
  return { sql, params };
}

function projectWait(row: WaitRow, scope: ForemanActionScope) {
  const { credential, canCancelExternalWait } = scope;
  const text = (value: unknown) => typeof value === "string" && value.length
    ? sanitizePortableText(value, credential ? [credential] : []).slice(0, 200) : undefined;
  let payload: Record<string, unknown> = {};
  if (row.payload) {
    try { payload = JSON.parse(row.payload) ?? {}; } catch { /* Older records may only have signal columns. */ }
  }
  const wait = payload.externalWait as FaultExternalWait | undefined;
  const externalWait = publicFaultExternalWait(wait);
  const cancellable = canCancelExternalWait && externalWait?.status === "pending" && wait?.inboxId === row.cancellable_fault_inbox_id;
  let permissionRequest: OperatorSandboxGrant | undefined;
  let decision: string | undefined;
  let nextStep: string | undefined;
  let decisionReason: string | undefined;
  if (row.signal_kind === "permission_request" || row.action_kind === "permission_request") {
    try {
      const grant = row.permission_request ? JSON.parse(row.permission_request) : payload.permissionRequest;
      permissionRequest = validateOperatorSandboxGrant(grant);
    } catch { /* Older signals can contain only a description of the requested permission. */ }
    if (row.receipt_result) {
      try {
        const result = JSON.parse(row.receipt_result);
        if (result?.decision === "revise" || result?.decision === "denied" || result?.decision === "platform") {
          decision = result.decision;
          decisionReason = text(result.reason);
          nextStep = text(result.nextStep);
        }
      } catch { /* Older receipts can contain only a reason code. */ }
    }
  }
  return {
    runId: row.run_id, unitRunId: row.unit_run_id, unitId: row.unit_id, unitKind: row.unit_kind ?? undefined,
    status: row.status, code: text(row.code), updatedAt: row.updated_at,
    actions: row.action_id || row.signal_id ? [{
      id: row.action_id ?? undefined, signalId: row.signal_id ?? undefined, kind: row.action_kind ?? row.signal_kind,
      status: row.action_status ?? row.signal_status, summary: text(row.summary ?? row.signal_summary),
      resource: text(row.required_resource ?? payload.requiredResource),
      detail: text(row.detail ?? payload.detail),
      externalWait: cancellable ? { ...externalWait, cancellable: true } : externalWait,
      requestedAction: text(row.requested_action ?? payload.requestedAction),
      ...(permissionRequest ? { permissionRequest } : {}),
      signalStatus: row.signal_status ?? undefined,
      foremanInboxId: row.foreman_inbox_id ?? undefined,
      foremanStatus: row.foreman_status ?? undefined,
      foremanReason: text(row.foreman_reason),
      receipt: row.receipt_outcome ? {
        outcome: row.receipt_outcome, reason: decisionReason ?? text(row.receipt_reason),
        ...(decision ? { decision, nextStep } : {}),
      } : undefined,
    }] : [],
  };
}

export function foremanActionContext(database: StateDatabase, scope: ForemanActionScope): ReturnType<typeof projectWait>[];
export function foremanActionContext(database: AsyncStateDatabase, scope: ForemanActionScope): Promise<ReturnType<typeof projectWait>[]>;
export function foremanActionContext(database: StateDatabase | AsyncStateDatabase, scope: ForemanActionScope) {
  const { sql, params } = selectWaits(scope);
  const rows = database.query<WaitRow>(sql).all(...params);
  const project = (items: WaitRow[]) => items.map((item) => projectWait(item, scope));
  return Array.isArray(rows) ? project(rows) : rows.then(project);
}
