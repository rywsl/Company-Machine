import { sqliteEventRunId } from "./sqlite-event-log";
import type { BusinessUnit } from "./models";
import { operatorBindingView, operatorProfileRuntime, resolveOperatorBinding } from "./operator-binding";
import { buildInClause } from "./sql";
import type { StateDatabase, AsyncStateDatabase } from "./state-database";

type Profile = Parameters<typeof operatorBindingView>[1][number] & { api_key_configured?: unknown };
type Row = { seq: number; type: string; created_at: string; data: string };

export function dispatchBindingEvidence(unit: BusinessUnit, profiles: readonly Profile[]) {
  const view = operatorBindingView(unit, profiles);
  const selected = "profileId" in view ? profiles.find(profile => profile.id === view.profileId) : undefined;
  const hasOperator = profiles.some(profile => profile.role === "operator" && !operatorProfileRuntime(profile.id));
  const candidates = profiles.map(profile => {
    let disposition: string;
    if (profile === selected) disposition = "selected";
    else if (unit.profileId && profile.id !== unit.profileId) disposition = "different-profile-id";
    else if (!unit.profileId && operatorProfileRuntime(profile.id)) disposition = "requires-explicit-binding";
    else if (!unit.profileId && profile.role !== (hasOperator ? "operator" : "foreman")) disposition = "role-precedence";
    else {
      const candidate = resolveOperatorBinding(unit, [profile]);
      disposition = "reason" in candidate ? candidate.reason : selected ? "lower-priority" : "ambiguous";
    }
    return { profileId: profile.id, role: profile.role, runtime: profile.runtime, disposition };
  }).sort((a, b) => a.profileId.localeCompare(b.profileId));
  return {
    requestedRuntime: view.requestedRuntime ?? null,
    configuredRuntimes: view.configuredRuntimes,
    candidates,
    selectedProfileId: selected?.id ?? null,
    profileRole: selected?.role ?? null,
    effectiveModel: "effectiveModel" in view ? view.effectiveModel : null,
    reason: "reason" in view ? view.reason : null,
    credentialConfigured: selected ? Boolean(selected.secretRef || selected.api_key_configured) : null,
    buildRevision: process.env.MAO_BUILD_REVISION ?? null,
  };
}

/** Read dispatch facts recorded for this run. A legacy event has no trustworthy attempt number. */
export async function readDispatchEvidence(db: StateDatabase | AsyncStateDatabase, runId: string, unitIds: string[]) {
  const evidence = new Map<string, Record<string, unknown>[]>();
  if (!unitIds.length) return evidence;
  const field = (name: string) => db.dialect === "postgres" ? `CAST(data AS jsonb)->>'${name}'`
    : db.dialect === "mysql" ? `JSON_UNQUOTE(JSON_EXTRACT(data,'$.${name}'))`
    : name === "runId" ? sqliteEventRunId : `json_extract(data,'$.${name}')`;
  const visible = buildInClause(unitIds);
  const rows = await db.query<Row>(`SELECT seq,type,created_at,data FROM business_events
    WHERE type IN ('operator.binding.evaluated','operator.harness.opened','operator.run.blocked','operator.credential.checked')
    AND ${field("runId")}=? AND ${field("unitRunId")} IN (${visible.sql}) ORDER BY seq`).all(runId, ...visible.params);
  for (const row of rows) {
    const data = JSON.parse(row.data);
    const facts: Record<string, unknown> = { seq: Number(row.seq), at: row.created_at, type: row.type, attempt: data.attempt ?? null };
    for (const key of ["requestedRuntime", "requiredRuntime", "configuredRuntimes", "selectedProfileId", "profileRole",
      "effectiveModel", "credentialConfigured", "credentialGrant", "candidates", "buildRevision", "reason", "transport", "officialSessionId"]) {
      if (Object.hasOwn(data, key)) facts[key] = data[key];
    }
    if (data.reason === "operator-harness-mismatch" || (row.type === "operator.binding.evaluated" && data.selectedProfileId === null)) {
      facts.selectedProfileId = null;
      facts.sessionStarted = false;
    }
    if (row.type === "operator.harness.opened") facts.sessionStarted = true;
    const entries = evidence.get(data.unitRunId) ?? [];
    entries.push(facts);
    evidence.set(data.unitRunId, entries);
  }
  const faults = await db.query<{ unit_run_id: string; attempt: number; reason: string; status: string; phase: string; updated_at: string }>(`SELECT fault.unit_run_id,fault.attempt,fault.reason,fault.status,fault.updated_at,
    CASE WHEN fault.status<>'open' THEN fault.status
      WHEN unit.attempt>fault.attempt OR EXISTS (SELECT 1 FROM operator_fault_verifications proof
        JOIN business_runs verifying ON verifying.id=proof.run_id
        WHERE proof.fault_unit_run_id=unit.id AND proof.fault_attempt=fault.attempt AND verifying.status IN ('queued','running'))
        THEN 'verifying'
      WHEN inbox.status='claimed' THEN 'diagnosing'
      WHEN inbox.business_status='verification_pending' THEN 'repair_recorded'
      WHEN inbox.status IN ('failed','done') THEN 'awaiting_evidence'
      ELSE 'queued' END AS phase
    FROM operator_faults fault JOIN unit_runs unit ON unit.id=fault.unit_run_id
    LEFT JOIN operator_foreman_signals fault_signal ON fault_signal.id=fault.signal_id
    LEFT JOIN foreman_outbox inbox ON inbox.id=fault_signal.foreman_inbox_id
    WHERE unit.run_id=? AND unit.id IN (${visible.sql}) ORDER BY fault.attempt`).all(runId, ...visible.params);
  for (const fault of faults) {
    const entries = evidence.get(fault.unit_run_id) ?? [];
    entries.push({ type: "factory.fault", at: fault.updated_at, attempt: Number(fault.attempt), reason: fault.reason, status: fault.status, phase: fault.phase });
    evidence.set(fault.unit_run_id, entries);
  }
  return evidence;
}
