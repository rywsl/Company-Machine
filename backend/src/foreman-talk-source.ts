import type { TalkMessage } from "./models";
import { recoveryColumns, recoveryJoins, recoveryState, type RecoveryEvidence } from "./web-run-recovery";
import { buildInClause, type SqlDialect } from "./sql";
import { sqliteEventRunId } from "./sqlite-event-log";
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

type FaultParent = {
  child: string; parent: string; business_system_id: string; run_id: string; unit_run_id: string;
  attempt: number | string | bigint; details: string; rebuilt: number | string | bigint;
};

// Older async installations recorded the exact unit and prior attempt only on the
// scoped retry event. A manual retry has neither and must start a separate thread.
async function historicalRetries(db: Database, rows: FaultParent[]) {
  const scope = buildInClause([...new Set(rows.map(row => row.run_id))]);
  const matches = new Set<string>();
  if (!scope.params.length) return matches;
  const run = db.dialect === "mysql" ? "JSON_UNQUOTE(JSON_EXTRACT(data,'$.runId'))"
    : db.dialect === "postgres" ? "data::jsonb ->> 'runId'" : sqliteEventRunId;
  const events = await db.query<{ data: string }>(`SELECT data FROM business_events WHERE type='business.run.retried'
    AND ${run} IN (${scope.sql})`).all(...scope.params);
  for (const row of events) {
    const { businessSystemId, runId, unitRunId, previousAttempt } = JSON.parse(row.data);
    if (unitRunId && Number.isSafeInteger(previousAttempt)) matches.add(JSON.stringify([businessSystemId, runId, unitRunId, previousAttempt]));
  }
  return matches;
}

// Walk persisted links even if the original inbox was outside this cursor page.
// Never infer continuity from the work unit name, consecutive attempts or input text.
export async function faultThreadRoots(db: Database, signals: string[]) {
  const parent = new Map<string, string>();
  const visited = new Set<string>();
  let pending = [...new Set(signals)];
  while (pending.length) {
    const batch = pending.splice(0, 200);
    for (const item of batch) visited.add(item);
    const scope = buildInClause(batch);
    const rows = await db.query<FaultParent>(`SELECT f.signal_id AS child, prior.signal_id AS parent,
      origin.business_system_id,origin.run_id,origin.unit_run_id,prior.attempt,prior.details,
      CASE WHEN link.source_run_id IS NULL THEN 0 ELSE 1 END AS rebuilt
      FROM operator_faults f JOIN operator_foreman_signals s ON s.id=f.signal_id
        AND s.unit_run_id=f.unit_run_id AND s.attempt=f.attempt
      JOIN unit_runs u ON u.id=f.unit_run_id AND u.run_id=s.run_id AND u.unit_id=s.unit_id
      LEFT JOIN operator_run_rebuilds link ON link.run_id=u.run_id AND link.unit_id=u.unit_id AND f.attempt=1
      JOIN operator_faults prior ON prior.unit_run_id=COALESCE(link.source_unit_run_id,u.id)
        AND prior.attempt=COALESCE(link.source_attempt,f.attempt-1)
      JOIN operator_foreman_signals origin ON origin.id=prior.signal_id AND origin.unit_run_id=prior.unit_run_id
        AND origin.attempt=prior.attempt AND origin.run_id=COALESCE(link.source_run_id,u.run_id)
        AND origin.unit_id=u.unit_id AND origin.business_system_id=s.business_system_id
        AND (origin.project_id=s.project_id OR (origin.project_id IS NULL AND s.project_id IS NULL))
      WHERE f.signal_id IN (${scope.sql}) AND (link.source_signal_id=origin.id OR f.attempt>1)`).all(...scope.params);
    const legacy = rows.filter(row => !Number(row.rebuilt) && JSON.parse(row.details).foremanRetryTo === undefined);
    const retries = await historicalRetries(db, legacy);
    for (const row of rows) {
      const next = JSON.parse(row.details).foremanRetryTo;
      if (!Number(row.rebuilt) && (next === undefined
        ? !retries.has(JSON.stringify([row.business_system_id, row.run_id, row.unit_run_id, Number(row.attempt)]))
        : next !== Number(row.attempt) + 1)) continue;
      parent.set(row.child, row.parent);
      if (!visited.has(row.parent) && !pending.includes(row.parent)) pending.push(row.parent);
    }
  }
  const roots = new Map<string, string>();
  for (const signal of signals) {
    const chain = new Set<string>();
    let root = signal;
    while (parent.has(root) && !chain.has(root)) {
      chain.add(root);
      root = parent.get(root)!;
    }
    roots.set(signal, chain.has(root) ? signal : root);
  }
  return roots;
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
  const threads = await faultThreadRoots(db, [...faultBySignal.keys()]);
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
    delete metadata.fault_thread_id;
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
    if (message.role === "operator" && fault && fault.business_system_id === systemId && metadata.business_system_id === systemId
      && (fault.project_id ?? undefined) === projectId &&
      fault.run_id === metadata.run_id && fault.unit_run_id === metadata.unit_run_id) {
      if (fault.unit_name) metadata.unit_name = fault.unit_name;
      metadata.fault_recovery = recoveryState(fault);
      metadata.fault_inbox_id = fault.inbox_id;
      const attempt = Number(fault.attempt);
      if (Number.isSafeInteger(attempt) && attempt > 0) {
        metadata.fault_attempt = attempt;
        metadata.fault_thread_id = threads.get(fault.signal_id);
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
