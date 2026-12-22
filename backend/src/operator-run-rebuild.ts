import { canonicalBytes, digestBytes } from "./legacy/foundation";
import { authoredMachineForCaller } from "./authored-machine";
import { BusinessRunContractError, BusinessRunParameterError } from "./business-run-parameters";
import type { BusinessRun, BusinessSystem } from "./models";
import { operatorImplementation, type OperatorFaultVerification } from "./operator-faults";
import { externalInputs, frozenProduction, frozenUnitDesign, type FrozenProduction, type FrozenRow } from "./production-delivery";
import type { SqliteStore } from "./db";
import type { AsyncBusinessStore } from "./async-db";
import { buildInClause, type SqlDialect } from "./sql";
import type { StateDatabase, AsyncStateDatabase } from "./state-database";
import { sqliteEventRunId } from "./sqlite-event-log";
import { readBusinessArchitecture } from "./production-architecture";
import { getActivePlatformSettings, type PlatformLocale } from "./platform-settings";
import { renderPrompt } from "./prompt-library";

const messages = {
  REQUIRED: "foreman.feedback-run-required",
  UNAVAILABLE: "foreman.feedback-run-unavailable",
  UNCHANGED: "foreman.feedback-run-unchanged",
  UNSAFE: "foreman.feedback-run-unsafe",
  INCOMPATIBLE: "foreman.feedback-run-incompatible",
  INPUT_INVALID: "foreman.feedback-run-input-invalid",
};

export class RunRebuildError extends Error {
  readonly code: string;
  constructor(readonly reason: keyof typeof messages, locale: PlatformLocale = getActivePlatformSettings().promptLocale) {
    super(renderPrompt(messages[reason], locale));
    this.code = "RUN_REBUILD_" + reason;
  }
}

export function rebuildRejection(error: unknown, locale?: PlatformLocale) {
  if (error instanceof RunRebuildError) return locale ? new RunRebuildError(error.reason, locale) : error;
  if (error instanceof BusinessRunContractError) return new RunRebuildError("INCOMPATIBLE", locale);
  if (error instanceof BusinessRunParameterError) return new RunRebuildError("INPUT_INVALID", locale);
  if (error instanceof Error && ["FACTORY_LINE_SCOPE_REQUIRED", "BUSINESS_SYSTEM_DISABLED", "BUSINESS_ACCEPTANCE_REQUIRED",
    "BUSINESS_BUNDLE_ACCEPTANCE_REQUIRED", "BUSINESS_INPUT_CONTRACT_MISSING"].includes(error.message)) return new RunRebuildError("UNAVAILABLE", locale);
  throw error;
}

type Intent = Pick<FrozenProduction, "primaryMachineId" | "name" | "purpose" | "automation" | "design">;
function intentDigest({ primaryMachineId, name, purpose, automation, design }: Intent) {
  return digestBytes(canonicalBytes(JSON.parse(JSON.stringify([primaryMachineId, name, purpose, automation, design]))));
}

/** A fault retry keeps the old snapshot. Give the Foreman a recoverable error before consuming another attempt. */
export function checkFaultRetryBinding(system: BusinessSystem, row: FrozenRow | null) {
  const frozen = frozenProduction(row);
  if (!frozen) return;
  const current = readBusinessArchitecture(system)?.units.find(item => item.primaryOperatorId === frozen.primaryOperatorId);
  if (!current || intentDigest(current) !== intentDigest(frozen)) throw new RunRebuildError("REQUIRED");
}

export type RebuildSource = OperatorFaultVerification & { projectId?: string };
export type RebuildOwner = { signal_id: string; unit_id: string; project_id: string | null; source: string;
  kind: string; required_resource: string | null; waiting_foreman_id: string | null; status: string; fault_status: string | null;
  signal_status: string; action_status: string; inbox_status: string; login_config: string | null; login_key: string | null; login_account: string | null };
export type RebuildUnit = { id: string; unit_id: string; status: string; attempt: number; production_contract: string | null;
  inputs: string; outputs: string; error: string | null; accepted_output_contract: string | null; context_ref: string | null; coordination_id: string | null };
export type RebuildLink = { run_id: string; source_run_id: string; source_unit_run_id: string; source_attempt: number;
  source_inbox_id: string; source_signal_id: string; unit_id: string; contract: string; verified_at: string | null };

export const rebuildOwner = `SELECT s.id AS signal_id,s.unit_id,s.project_id,s.source,s.kind,s.required_resource,
    ticket.config AS login_config,card.idempotency_key AS login_key,granted.resource_id AS login_account,
    u.waiting_foreman_id,u.status,f.status AS fault_status,s.status AS signal_status,a.status AS action_status,i.status AS inbox_status
  FROM operator_foreman_signals s JOIN unit_runs u ON u.run_id=s.run_id AND u.id=s.unit_run_id AND u.attempt=s.attempt AND u.unit_id=s.unit_id
  JOIN business_units b ON b.id=u.unit_id AND b.business_system_id=s.business_system_id AND b.kind='operator' AND b.status<>'archived'
  JOIN foreman_outbox i ON i.id=s.foreman_inbox_id
  JOIN action_requests a ON a.source_id=s.id AND a.run_id=u.run_id AND a.unit_run_id=u.id AND a.foreman_inbox_id=i.id AND a.source='operator_signal'
  LEFT JOIN operator_faults f ON f.signal_id=s.id AND f.unit_run_id=u.id AND f.attempt=u.attempt
  LEFT JOIN browser_authorizations ticket ON ticket.id=s.id AND ticket.status='applied'
  LEFT JOIN human_action_cards card ON card.source_ref=ticket.id AND card.kind='browser_authorization' AND card.status='applied'
    AND card.business_system_id=s.business_system_id AND card.project_id=s.project_id
  LEFT JOIN business_resource_resolutions proof ON proof.signal_id=card.source_ref AND proof.name=s.required_resource AND proof.kind='browser_account'
  LEFT JOIN business_resource_grants granted ON granted.unit_id=s.unit_id AND granted.binding_name=proof.name
    AND granted.kind=proof.kind AND granted.resource_id=proof.resource_id AND granted.revoked_at IS NULL
  WHERE s.business_system_id=? AND u.run_id=? AND u.id=? AND u.attempt=? AND i.id=? AND s.requires_action=1
    AND (s.project_id=b.project_id OR (s.project_id IS NULL AND b.project_id IS NULL))`;
export const rebuildUnits = "SELECT * FROM unit_runs WHERE run_id=? ORDER BY unit_id";
export const rebuildLink = "SELECT * FROM operator_run_rebuilds WHERE source_run_id=?";
export async function replacedRunConflict(db: StateDatabase | AsyncStateDatabase, id: string) {
  const link = await db.query<RebuildLink>(rebuildLink).get(id);
  if (link) return { code: "RUN_ALREADY_REBUILT", replacementRunId: link.run_id,
    message: renderPrompt("shared.run-already-rebuilt", getActivePlatformSettings().uiLocale) };
}

export async function readRunBindings(db: StateDatabase | AsyncStateDatabase, runId: string, unitIds: string[]) {
  const result = new Map<string, { frozenPrimaryMachineId?: string; frozenDesign?: ReturnType<typeof frozenUnitDesign>; replacementRunId?: string; rebuiltFrom?: string }>();
  if (!unitIds.length) return result;
  const visible = buildInClause(unitIds);
  const rows = await db.query<FrozenRow & { id: string; replacement: string | null; original: string | null }>(`
    SELECT u.id,u.production_contract,next_link.run_id AS replacement,prior_link.source_run_id AS original FROM unit_runs u
    LEFT JOIN operator_run_rebuilds next_link ON next_link.source_unit_run_id=u.id AND next_link.source_run_id=u.run_id
    LEFT JOIN operator_run_rebuilds prior_link ON prior_link.run_id=u.run_id AND prior_link.unit_id=u.unit_id
    WHERE u.run_id=? AND u.id IN (${visible.sql})`).all(runId, ...visible.params);
  for (const row of rows) {
    const contract = frozenProduction(row);
    result.set(row.id, { frozenPrimaryMachineId: contract?.primaryMachineId, frozenDesign: frozenUnitDesign(contract),
      replacementRunId: row.replacement ?? undefined, rebuiltFrom: row.original ?? undefined });
  }
  return result;
}

// A fallback belongs to the currently claimed fault. A failed replacement or retry
// requires a new decision and must never start a self-sustaining repair loop.
export async function readFaultRepair(store: SqliteStore | AsyncBusinessStore, inboxId: string) {
  const row = await store.db.query<FrozenRow & { run_id: string; unit_run_id: string; unit_id: string; business_system_id: string; project_id: string | null }>(`
    SELECT s.run_id,s.unit_run_id,s.unit_id,s.business_system_id,s.project_id,u.production_contract
    FROM operator_foreman_signals s JOIN operator_faults f ON f.signal_id=s.id
    JOIN unit_runs u ON u.id=f.unit_run_id AND u.attempt=f.attempt AND u.run_id=s.run_id AND u.id=s.unit_run_id AND u.unit_id=s.unit_id
    JOIN foreman_outbox i ON i.id=s.foreman_inbox_id
    JOIN action_requests a ON a.source='operator_signal' AND a.source_id=s.id AND a.foreman_inbox_id=i.id
    WHERE i.id=? AND i.status='claimed' AND f.status='open' AND a.status='open' AND u.attempt=1
      AND u.status IN ('failed','blocked','waiting_resources') AND s.status IN ('queued','acknowledged')
      AND NOT EXISTS (SELECT 1 FROM operator_run_rebuilds previous WHERE previous.run_id=u.run_id)
      AND NOT EXISTS (SELECT 1 FROM operator_fault_verifications v WHERE v.run_id=u.run_id OR v.fault_unit_run_id=u.id)
      AND NOT EXISTS (SELECT 1 FROM human_action_cards c WHERE c.status IN ('open','claimed')
        AND (c.correlation_id=a.correlation_id OR c.source_ref IN (s.id,i.id)))`).get(inboxId);
  if (!row) return;
  const system = await store.getBusinessSystem(row.business_system_id);
  const unit = await store.getBusinessUnit(row.unit_id);
  if (!system || system.status !== "active" || !unit || unit.kind !== "operator" || unit.status === "archived") return;
  const active = readBusinessArchitecture(system)?.units.find(item => item.primaryOperatorId === unit.id);
  const previous = frozenProduction(row);
  const primary = active && intentDigest(active);
  const frozen = previous && intentDigest(previous);
  if (Boolean(primary) !== Boolean(frozen)) return;
  // Only a change to the code the failed unit can actually invoke qualifies. A Web release,
  // source upload, timestamp, display name or usage description alone does not change that code.
  const machine = active && active.primaryMachineId === previous?.primaryMachineId && row.project_id
    && row.project_id === unit.projectId && unit.businessSystemId === system.id
    ? await store.getBusinessUnit(active.primaryMachineId) : undefined;
  const definition = machine && machine.projectId === row.project_id && machine.businessSystemId === system.id
    ? authoredMachineForCaller(machine, system.id) : undefined;
  const callable = definition && machine ? {
    unitId: machine.id, projectId: machine.projectId, sourceRef: definition.sourceRef, entrypoint: definition.entrypoint,
    digest: digestBytes(canonicalBytes([definition.sourceRef, definition.entrypoint, Boolean(definition.usesPostgres),
      [...(definition.tools ?? [])].sort((a, b) => a.name.localeCompare(b.name)).map(tool => [
        tool.name, tool.entrypoint, tool.inputSchema ?? null, tool.outputSchema ?? null,
        [...(tool.effects ?? [])].sort(), [...(tool.productKinds ?? [])].sort(),
      ])])),
  } : undefined;
  return { unitId: unit.id, primary, frozen, implementation: operatorImplementation(unit), callable,
    args: { runId: row.run_id, unitRunId: row.unit_run_id, systemId: system.id, attempt: 1 } };
}

const effectEvents = `('operator.machine.call.started','operator.machine.call.finished','operator.machine.exec.started',
  'operator.a2a.send.started','operator.a2a.send.finished',
  'operator.mcu.action.started','operator.mcu.action.finished',
  'operator.machine.exec.finished','operator.machine.review.finished','operator.machine.development.started',
  'operator.browser.action.started','operator.browser.action.finished','operator.script.call.started','operator.script.call.finished')`;

// Debug verification dispatches real work. A failed or cancelled verification can still have
// produced external effects, so its terminal status alone cannot authorize a second execution.
function runEffects(dialect: SqlDialect, withMachineAttempts: boolean, run: "r" | "verification") {
  const eventRun = dialect === "mysql" ? "JSON_UNQUOTE(JSON_EXTRACT(e.data,'$.runId'))"
    : dialect === "postgres" ? "e.data::jsonb ->> 'runId'" : sqliteEventRunId;
  const id = run + ".id";
  return `EXISTS (SELECT 1 FROM business_events e WHERE e.type IN ${effectEvents} AND ${eventRun}=${dialect === "sqlite" ? "+" : ""}${id})
    OR EXISTS (SELECT 1 FROM unit_machine_products p JOIN unit_runs target ON p.unit_run_id=target.id WHERE target.run_id=${id})
    ${withMachineAttempts ? "OR EXISTS (SELECT 1 FROM machine_attempts m JOIN unit_runs target ON m.unit_run_id=target.id WHERE target.run_id=" + id + ")" : ""}
    OR EXISTS (SELECT 1 FROM unit_product_reviews review JOIN unit_runs target ON target.id=review.unit_run_id WHERE target.run_id=${id})`;
}

function verificationRisk(dialect: SqlDialect, withMachineAttempts: boolean) {
  return `(verification.status IN ('running','queued','paused') OR ${runEffects(dialect, withMachineAttempts, "verification")})`;
}

// Retrying just one unit keeps successful siblings. Their receipts do not authorize
// repeating an effect in this unit. Treat missing event attribution as unsafe.
export function retryRisk(dialect: SqlDialect = "sqlite", withMachineAttempts = true) {
  return unitRisk(dialect, withMachineAttempts, "retry");
}

// A missing unit ID cannot establish a durable effect on this specific unit.
// It still blocks execution, as does a verification that might finish without effects.
export function recordedUnitEffects(dialect: SqlDialect = "sqlite", withMachineAttempts = true) {
  return unitRisk(dialect, withMachineAttempts, "followup");
}

function unitRisk(dialect: SqlDialect, withMachineAttempts: boolean, purpose: "retry" | "followup") {
  const key = (field: string) => dialect === "mysql" ? `JSON_UNQUOTE(JSON_EXTRACT(e.data,'$.${field}'))`
    : dialect === "postgres" ? `e.data::jsonb ->> '${field}'` : `json_extract(e.data,'$.${field}')`;
  const target = purpose === "retry" ? `COALESCE(${key("unitRunId")},u.id)` : key("unitRunId");
  const verification = purpose === "retry" ? verificationRisk(dialect, withMachineAttempts)
    : `(${runEffects(dialect, withMachineAttempts, "verification")})`;
  return `SELECT u.id FROM unit_runs u WHERE u.id=? AND (
    EXISTS (SELECT 1 FROM business_events e WHERE e.type IN ${effectEvents}
      AND ${dialect === "sqlite" ? sqliteEventRunId : key("runId")}=${dialect === "sqlite" ? "+u.run_id" : "u.run_id"}
      AND ${target}=u.id)
    OR EXISTS (SELECT 1 FROM unit_machine_products p WHERE p.unit_run_id=u.id)
    ${withMachineAttempts ? "OR EXISTS (SELECT 1 FROM machine_attempts m WHERE m.unit_run_id=u.id)" : ""}
    OR EXISTS (SELECT 1 FROM unit_product_reviews review WHERE review.unit_run_id=u.id)
    OR EXISTS (SELECT 1 FROM operator_fault_verifications v JOIN business_runs verification ON verification.id=v.run_id
      WHERE v.fault_unit_run_id=u.id AND ${verification})
  )`;
}

// A new run has a new effect identity. Never silently repeat a Machine invocation,
// including one whose result was lost, or fork a factory continuation or upstream grant.
export function replayRisk(dialect: SqlDialect = "sqlite", withMachineAttempts = true) {
  return `SELECT r.id FROM business_runs r WHERE r.id=? AND (
    ${runEffects(dialect, withMachineAttempts, "r")}
    OR EXISTS (SELECT 1 FROM unit_runs active WHERE active.run_id=r.id AND active.status='running')
    OR EXISTS (SELECT 1 FROM business_run_upstream_inputs x WHERE x.run_id=r.id)
    OR EXISTS (SELECT 1 FROM factory_run_continuations c WHERE c.source_run_id=r.id OR c.child_run_id=r.id OR c.root_run_id=r.id)
    OR EXISTS (SELECT 1 FROM operator_fault_verifications v JOIN unit_runs u ON u.id=v.fault_unit_run_id
      JOIN business_runs verification ON verification.id=v.run_id
      WHERE v.run_id=r.id OR (u.run_id=r.id AND ${verificationRisk(dialect, withMachineAttempts)}))
    OR EXISTS (SELECT 1 FROM operator_foreman_signals s JOIN human_action_cards card
      ON card.source_ref IN (s.id,s.foreman_inbox_id,s.unit_run_id)
      WHERE s.run_id=r.id AND card.status IN ('open','claimed'))
  )`;
}

function contract(row: RebuildUnit): FrozenProduction {
  if (!row.production_contract) throw new RunRebuildError("INCOMPATIBLE");
  return JSON.parse(row.production_contract);
}

// The login callback may have supplied the requested account while the primary was being replaced.
function approvedLogin(owner: RebuildOwner) {
  if (owner.login_key !== "browser-auth:" + owner.signal_id || !owner.login_config || !owner.login_account || !owner.project_id) return false;
  const ticket = JSON.parse(owner.login_config);
  return ticket.mode === "web" && ticket.signalId === owner.signal_id && ticket.projectId === owner.project_id
    && ticket.name === owner.required_resource && ticket.accountId === owner.login_account;
}

export function rebuildPlan(system: BusinessSystem | undefined, run: BusinessRun | undefined, source: RebuildSource,
  owner: RebuildOwner | null, units: RebuildUnit[], unsafe: boolean) {
  if (!run || run.id !== source.runId || run.businessSystemId !== system?.id || !owner ||
      (source.projectId && source.projectId !== owner.project_id) || !["failed", "running", "queued"].includes(run.status) ||
      owner.inbox_status !== "claimed" || !["queued", "acknowledged"].includes(owner.signal_status) ||
      !["open", "waiting_human"].includes(owner.action_status)) throw new RunRebuildError("UNAVAILABLE");
  const row = units.find(unit => unit.id === source.unitRunId);
  if (!row || Number(row.attempt) !== source.attempt) throw new RunRebuildError("UNAVAILABLE");
  const prior = contract(row);
  const fault = owner.source === "operator-binding-fault" && ["open", "waiting_human"].includes(owner.fault_status ?? "")
    && ["blocked", "failed", "waiting_resources"].includes(owner.status);
  const request = ["harness", "script"].includes(owner.source) && owner.kind === "resource_request"
    && owner.status === "waiting_resources" && row.error === "waiting-foreman-action" && owner.waiting_foreman_id === source.inboxId
    && (owner.required_resource === prior.primaryMachineId || approvedLogin(owner));
  if (!fault && !request) throw new RunRebuildError("UNAVAILABLE");
  const graphReleaseId = system.metadata.graphReleaseId;
  if (typeof graphReleaseId !== "string" || !graphReleaseId || graphReleaseId === run.metadata.graphReleaseId) throw new RunRebuildError("UNCHANGED");
  if (unsafe || !["manual", "web", "foreman", "foreman-rebuild"].includes(run.trigger) || run.metadata.kernel ||
      run.externalId || run.metadata.coordination || run.metadata.coordination_id || run.metadata.context_ref || run.metadata.source_request_id) throw new RunRebuildError("UNSAFE");
  const inputs = new Set<string>();
  for (const unit of units) {
    if (unit.context_ref || unit.coordination_id || unit.accepted_output_contract || JSON.parse(unit.outputs).length ||
        unit.id !== row.id && !(unit.status === "queued" || unit.status === "blocked" && unit.error === "predecessor-failed")) {
      throw new RunRebuildError("UNSAFE");
    }
    const refs = externalInputs(contract(unit));
    if (JSON.stringify(refs) !== JSON.stringify(JSON.parse(unit.inputs))) throw new RunRebuildError("INPUT_INVALID");
    refs.forEach(ref => inputs.add(ref));
  }
  const mode = run.metadata.factoryMode;
  return { businessSystemId: system.id, trigger: "foreman-rebuild", inputs: [...inputs], dispatch: true,
    metadata: { rebuiltFrom: run.id, sourceUnitRunId: row.id, sourceAttempt: source.attempt },
    mailboxProjectId: source.projectId,
    factory: mode === "start" || mode === "debug" ? { mode, canStartTarget: () => false } as const : undefined };
}

// Compare the actual snapshots produced by normal admission. Only the broken assignment
// may change. In particular never weaken output acceptance or move inputs to other ports.
export function checkRebuiltUnits(source: RebuildSource, before: RebuildUnit[], after: RebuildUnit[]) {
  if (before.length !== after.length) throw new RunRebuildError("INCOMPATIBLE");
  let result: FrozenProduction | undefined;
  for (const row of before) {
    const replacement = after.find(item => item.unit_id === row.unit_id);
    if (!replacement) throw new RunRebuildError("INCOMPATIBLE");
    const old = contract(row), fresh = contract(replacement);
    if (row.id === source.unitRunId) {
      if (intentDigest(fresh) === intentDigest(old)) throw new RunRebuildError("UNCHANGED");
      result = fresh;
    } else if (intentDigest(fresh) !== intentDigest(old)) throw new RunRebuildError("INCOMPATIBLE");
    const shape = (c: FrozenProduction) => digestBytes(canonicalBytes([c.unitId, c.stageKey, c.primaryOperatorId, c.inputs, c.outputs, c.incoming, c.external]));
    if (shape(old) !== shape(fresh)) throw new RunRebuildError("INCOMPATIBLE");
  }
  if (!result) throw new RunRebuildError("INCOMPATIBLE");
  return result;
}

export function rebuildWrites(source: RebuildSource, owner: RebuildOwner, run: BusinessRun, digest: string, at: string) {
  return [
    [`INSERT INTO operator_run_rebuilds (source_run_id,source_unit_run_id,source_attempt,source_inbox_id,source_signal_id,run_id,unit_id,contract,created_at)
       VALUES (?,?,?,?,?,?,?,?,?)`, source.runId, source.unitRunId, source.attempt, source.inboxId, owner.signal_id, run.id, owner.unit_id, digest, at],
    ["UPDATE business_runs SET status='cancelled',updated_at=? WHERE id=?", at, source.runId],
    [`UPDATE unit_runs SET status='cancelled',session_id=NULL,waiting_foreman_id=NULL,updated_at=?,
      error=COALESCE(error,'run-rebuilt') WHERE run_id=?`, at, source.runId],
    ["UPDATE operator_foreman_signals SET status='acknowledged',updated_at=? WHERE id=?", at, owner.signal_id],
  ] as const;
}

export function rebuildReceipt(source: RebuildSource, run: BusinessRun | undefined, prior?: RebuildLink, projectId?: string, owner?: RebuildOwner | null) {
  if (!run || !run.metadata.graphReleaseId || prior && (owner?.inbox_status !== "claimed" || prior.source_inbox_id !== source.inboxId || prior.source_unit_run_id !== source.unitRunId ||
      Number(prior.source_attempt) !== source.attempt || owner.signal_id !== prior.source_signal_id ||
      projectId && projectId !== owner.project_id)) throw new RunRebuildError("UNAVAILABLE");
  return { id: run.id, status: run.status, sourceRunId: source.runId, sourceUnitRunId: source.unitRunId,
    sourceAttempt: source.attempt, graphReleaseId: run.metadata.graphReleaseId, idempotent: Boolean(prior) };
}

export const verifiedRebuild = `SELECT link.* FROM operator_run_rebuilds link
  JOIN business_runs result_run ON result_run.id=link.run_id
  JOIN unit_runs result_unit ON result_unit.run_id=link.run_id AND result_unit.unit_id=link.unit_id
  LEFT JOIN operator_run_rebuilds successor ON successor.source_run_id=link.run_id AND successor.unit_id=link.unit_id
  JOIN unit_runs original ON original.id=link.source_unit_run_id AND original.attempt=link.source_attempt AND original.status='cancelled'
  WHERE link.run_id=? AND link.verified_at IS NULL AND (
    (result_run.status='completed' AND result_unit.status='completed' AND result_unit.accepted_output_contract=link.contract)
    OR (result_run.status='cancelled' AND successor.verified_at IS NOT NULL))`;
