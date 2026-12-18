import type { TalkMessage } from "./models";
import { recoveryColumns, recoveryJoins, recoveryState, type RecoveryEvidence } from "./web-run-recovery";
import { buildInClause, type SqlDialect } from "./sql";
import type { AsyncStateDatabase, StateDatabase } from "./state-database";

type Database = StateDatabase | AsyncStateDatabase;
type Name = { id: string; name: string };
type ProjectName = Name & { business_system_id: string | null };
type SignalUnitName = ProjectName & { project_id: string | null };
type TalkSourceRow = Pick<TalkMessage, "id" | "role" | "body"> & {
  created_at: string;
  inbox_id: string;
  metadata: string;
};
type SourceFault = RecoveryEvidence & {
  unit_name: string | null;
  project_id: string | null;
  signal_id: string;
  business_system_id: string;
  run_id: string;
  unit_run_id: string;
  attempt: number | string | bigint;
  reason: string;
  current_attempt: number | string | bigint;
  current_error: string | null;
};

const stableUnitErrors = new Set([
  "SESSION_TIMEOUT", "CONTROL_PLANE_RESTART", "SANDBOX_GRANT_UNSUPPORTED",
  "official-harness-failed", "official-harness-did-not-finish", "official-harness-produced-no-record",
  "operator-output-gate-ref-unavailable", "operator-profile-credential-unavailable", "operator-credential-delegation-unavailable",
]);

const isBackgroundSource = ({ role, metadata }: TalkMessage) => role === "system" || role === "operator"
  || metadata.source === "project-intake";
const id = (value: unknown) => typeof value === "string" ? value : undefined;

export const excludeCancelledForemanSource = `NOT EXISTS (SELECT 1 FROM foreman_outbox cancelled
  WHERE cancelled.status='cancelled' AND cancelled.message_id=message.id)`;

export function excludeCancelledForemanTalk(dialect: SqlDialect) {
  const metadataField = (key: "inbox_id" | "turn_id") => {
    if (dialect === "postgres") return `(CAST(message.metadata AS jsonb)->>'${key}')`;
    if (dialect === "mysql") return `CASE WHEN JSON_VALID(message.metadata) THEN NULLIF(JSON_UNQUOTE(JSON_EXTRACT(message.metadata,'$.${key}')),'null') END`;
    return `CASE WHEN json_valid(message.metadata) THEN json_extract(message.metadata,'$.${key}') END`;
  };
  return `${excludeCancelledForemanSource} AND NOT EXISTS (SELECT 1 FROM foreman_outbox cancelled
    WHERE cancelled.status='cancelled' AND cancelled.id IN (${metadataField("inbox_id")},${metadataField("turn_id")}))`;
}

export async function restoreForemanTalkSources(db: Database, messages: TalkMessage[],
  visible: (message: TalkMessage) => boolean | Promise<boolean>, includeHistoricalReplies = true): Promise<TalkMessage[]> {
  const visibleIds = new Set(messages.map(message => message.id));
  const replies = includeHistoricalReplies ? messages.filter(message => message.role === "foreman")
    .flatMap(({ metadata }) => id(metadata.inbox_id) ?? id(metadata.turn_id) ?? []) : [];
  const inboxes = buildInClause([...new Set(replies)]);
  const rows = await db.query<TalkSourceRow>(`SELECT message.id,message.role,message.body,message.metadata,message.created_at,inbox.id AS inbox_id
    FROM foreman_outbox inbox JOIN business_talk_messages message ON message.id=inbox.message_id
    WHERE inbox.status<>'cancelled' AND (inbox.status IN ('queued','claimed','processing','paused')${inboxes.params.length ? ` OR inbox.id IN (${inboxes.sql})` : ""})`).all(...inboxes.params);
  const restored: TalkMessage[] = [];
  for (const row of rows) {
    if (visibleIds.has(row.id)) continue;
    let metadata: unknown;
    try { metadata = JSON.parse(row.metadata); } catch { continue; }
    const source: TalkMessage = { id: row.id, role: row.role, body: row.body, createdAt: row.created_at, metadata: {
      ...(metadata && typeof metadata === "object" && !Array.isArray(metadata) ? metadata : {}),
      inbox_id: row.inbox_id,
    } };
    if (await visible(source)) restored.push(source);
  }
  return restored.length ? [...restored, ...messages]
    .sort((left, right) => left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id)) : messages;
}

export async function projectForemanTalkSources<T extends TalkMessage>(db: Database, messages: T[]): Promise<T[]> {
  const sources = messages.filter(isBackgroundSource);
  if (!sources.length) return messages;

  const projectIds = buildInClause([...new Set(sources.flatMap(({ metadata }) => id(metadata.project_id) ?? []))]);
  const messageIds = buildInClause(sources.filter(({ role }) => role === "operator").map(({ id }) => id));
  const signalIds = buildInClause([...new Set(sources.flatMap(({ metadata }) => id(metadata.signal_id) ?? []))]);
  const [projects, units, faults] = await Promise.all([
    projectIds.params.length ? db.query<ProjectName>(`SELECT id,name,business_system_id FROM projects WHERE id IN (${projectIds.sql})`).all(...projectIds.params) : [],
    messageIds.params.length ? db.query<SignalUnitName>(`SELECT inbox.message_id AS id,unit.name,signal.business_system_id,signal.project_id FROM foreman_outbox inbox
      JOIN operator_foreman_signals signal ON signal.foreman_inbox_id=inbox.id
      JOIN business_units unit ON unit.id=signal.unit_id AND unit.business_system_id=signal.business_system_id
      WHERE inbox.message_id IN (${messageIds.sql})`).all(...messageIds.params) : [],
    signalIds.params.length ? db.query<SourceFault>(`SELECT fault.signal_id,signal.business_system_id,signal.project_id,definition.name AS unit_name,
      unit.run_id,fault.unit_run_id,${recoveryColumns},
      fault.attempt,fault.reason,unit.attempt AS current_attempt,unit.error AS current_error
      FROM operator_faults fault JOIN operator_foreman_signals signal ON signal.id=fault.signal_id
      JOIN unit_runs unit ON unit.id=fault.unit_run_id AND unit.id=signal.unit_run_id AND unit.run_id=signal.run_id
      LEFT JOIN business_units definition ON definition.id=signal.unit_id AND definition.business_system_id=signal.business_system_id
      ${recoveryJoins}
      WHERE fault.signal_id IN (${signalIds.sql})`).all(...signalIds.params) : [],
  ]);
  const projectById = new Map(projects.map(project => [project.id, project]));
  const unitByMessage = new Map(units.map(unit => [unit.id, unit]));
  const faultBySignal = new Map(faults.map(fault => [fault.signal_id, fault]));
  const sourceSystem = (metadata: TalkMessage["metadata"]) => {
    const projectId = id(metadata.project_id);
    return projectId ? projectById.get(projectId)?.business_system_id : id(metadata.business_system_id);
  };
  const systemIds = buildInClause([...new Set(sources.flatMap(({ metadata }) => sourceSystem(metadata) ?? []))]);
  const systems = systemIds.params.length
    ? await db.query<Name>(`SELECT id,name FROM business_systems WHERE id IN (${systemIds.sql})`).all(...systemIds.params) : [];
  const systemById = new Map(systems.map(system => [system.id, system.name]));

  return messages.map(message => {
    if (!isBackgroundSource(message)) return message;
    const metadata = { ...message.metadata };
    delete metadata.unit_name;
    delete metadata.project_name;
    delete metadata.business_system_name;
    delete metadata.fault_attempt;
    delete metadata.fault_code;
    delete metadata.fault_recovery;
    delete metadata.fault_inbox_id;
    const projectId = id(metadata.project_id);
    const project = projectById.get(projectId ?? "");
    const systemId = sourceSystem(metadata);
    const systemName = systemId ? systemById.get(systemId) : undefined;
    const unit = unitByMessage.get(message.id);
    if (unit && unit.business_system_id === systemId && (unit.project_id ?? undefined) === projectId) metadata.unit_name = unit.name;
    if (project) metadata.project_name = project.name;
    if (systemName) metadata.business_system_name = systemName;
    const fault = faultBySignal.get(id(metadata.signal_id) ?? "");
    if (message.role === "operator" && fault && fault.business_system_id === systemId && (fault.project_id ?? undefined) === projectId &&
      fault.run_id === metadata.run_id && fault.unit_run_id === metadata.unit_run_id) {
      if (fault.unit_name) metadata.unit_name = fault.unit_name;
      metadata.fault_recovery = recoveryState(fault);
      metadata.fault_inbox_id = fault.inbox_id;
      const attempt = Number(fault.attempt);
      if (Number.isSafeInteger(attempt) && attempt > 0) {
        metadata.fault_attempt = attempt;
        const code = Number(fault.current_attempt) === attempt && fault.current_error && stableUnitErrors.has(fault.current_error)
          ? fault.current_error : fault.reason;
        if (/^[a-z][a-z0-9_-]{0,63}$/i.test(code)) metadata.fault_code = code;
      }
    }
    return { ...message, metadata };
  });
}

export async function projectForemanTalkEvent(db: Database, data: Record<string, unknown>): Promise<Record<string, unknown>> {
  if (data.type !== "talk.message.created" || typeof data.id !== "string" || typeof data.role !== "string"
    || typeof data.body !== "string" || typeof data.createdAt !== "string" || !data.metadata
    || typeof data.metadata !== "object" || Array.isArray(data.metadata)) return data;
  const [message] = await projectForemanTalkSources(db, [data as TalkMessage & Record<string, unknown>]);
  return message;
}
