import { foremanTimelineInboxSql, foremanTimelineKindsSql } from "./foreman-timeline";
import type { Event } from "./models";
import type { WebLogCategory } from "./web-log-category";

// SQLite matches expression indexes by syntax. The expressions below are shared by
// the migration and the reads. Older databases can contain non-JSON records.
export const sqliteEventRunId = "CASE WHEN json_valid(data) THEN json_extract(data,'$.runId') END";
const system = `CASE WHEN json_valid(data) THEN coalesce(
  json_extract(data,'$.businessSystemId'),json_extract(data,'$.business_system_id'),
  json_extract(data,'$.systemId'),json_extract(data,'$.system_id'),
  json_extract(data,'$.metadata.business_system_id'),json_extract(data,'$.binding.businessSystemId'),
  CASE WHEN type GLOB 'business-system.*' THEN json_extract(data,'$.id') END) END`;
const project = `CASE WHEN json_valid(data) THEN coalesce(json_extract(data,'$.projectId'),
  json_extract(data,'$.project_id'),json_extract(data,'$.metadata.project_id'),
  CASE WHEN type GLOB 'project.*' THEN json_extract(data,'$.id') END) END`;
const otherRun = `CASE WHEN json_valid(data) THEN coalesce(json_extract(data,'$.run_id'),
  json_extract(data,'$.metadata.run_id'),CASE WHEN type GLOB 'business-run.*' THEN json_extract(data,'$.id') END) END`;
const inbox = `CASE WHEN json_valid(data) THEN coalesce(json_extract(data,'$.inboxId'),
  json_extract(data,'$.inbox_id'),json_extract(data,'$.metadata.inbox_id'),
  CASE WHEN type GLOB 'foreman.*' THEN json_extract(data,'$.id') END) END`;
const messageSystem = "CASE WHEN json_valid(metadata) THEN json_extract(metadata,'$.business_system_id') END";
const messageProject = "CASE WHEN json_valid(metadata) THEN json_extract(metadata,'$.project_id') END";
const messageRun = "CASE WHEN json_valid(metadata) THEN json_extract(metadata,'$.run_id') END";

const reviewTypes = `type IN ('operator.fault.external_wait','operator.fault.external_woke',
  'operator.fault.external_wait_cancelled','operator.signal.recovered')`;
// Leave the final category check to webLogCategoryMatches, including review
// exclusions, exact suffixes and non-scalar status values in historical payloads.
const failureStates = "('failed','error','crashed','blocked','timed_out')";
const exceptionTypes = `(lower(type) GLOB '*failed' OR lower(type) GLOB '*failure' OR lower(type) GLOB '*error'
  OR lower(type) GLOB '*crashed' OR lower(type) GLOB '*blocked' OR lower(type) GLOB '*denied'
  OR lower(type) GLOB '*timeout' OR lower(type) GLOB '*missing' OR lower(type) GLOB '*conflict'
  OR CASE WHEN json_valid(data) THEN (
    lower(json_extract(data,'$.status')) IN ${failureStates} OR lower(json_extract(data,'$.state')) IN ${failureStates}
    OR json_type(data,'$.status')='array' OR json_type(data,'$.state')='array'
    OR json_extract(data,'$.severity') IN ('error','blocking')
    OR (json_type(data,'$.exitCode') IN ('integer','real') AND json_extract(data,'$.exitCode')<>0)
  ) END)`;
const categories: Record<WebLogCategory, string> = {
  all: "1",
  review: reviewTypes,
  exception: exceptionTypes,
  security: "(lower(type) GLOB '*secret*' OR lower(type) GLOB '*constitution*' OR lower(type) GLOB '*human-action*' OR lower(type) GLOB '*ingress*')",
  foreman: "(lower(type) GLOB '*foreman*' OR lower(type) GLOB '*talk*' OR lower(type) GLOB '*improvement*')",
  run: "(lower(type) GLOB '*run*' OR lower(type) GLOB '*machine*' OR lower(type) GLOB '*operator*' OR lower(type) GLOB '*artifact*')",
};

// Special events derive ownership from another table, two endpoints, or a
// global setting. Ambiguous legacy aliases are rechecked in the caller too.
const special = `(${reviewTypes} OR type IN ('foreman.plan-mode.updated','factory.link.connected',
  'factory.link.disconnected','factory.link.dispatched') OR CASE WHEN json_valid(data) THEN (
    json_extract(data,'$.businessSystemId')<>json_extract(data,'$.business_system_id')
    OR json_extract(data,'$.projectId')<>json_extract(data,'$.project_id')
    OR (type='talk.message.created' AND json_extract(data,'$.metadata.project_id')<>
        coalesce(json_extract(data,'$.projectId'),json_extract(data,'$.project_id')))
    OR (type GLOB 'foreman.*' AND json_extract(data,'$.id')<>json_extract(data,'$.metadata.inbox_id'))
    OR (type GLOB 'business-system.*' AND json_extract(data,'$.id')<>json_extract(data,'$.binding.businessSystemId'))
    OR (coalesce(json_extract(data,'$.systemId'),json_extract(data,'$.system_id')) IS NOT NULL
        AND json_extract(data,'$.metadata.business_system_id') IS NOT NULL)
  ) END)`;

const eventKeys = { system, project, inbox, run: sqliteEventRunId, legacy_run: otherRun };
const messageKeys = { system: messageSystem, project: messageProject, run: messageRun };
export const sqliteEventIndexes = [
  "CREATE INDEX IF NOT EXISTS projects_system_created ON projects(business_system_id,created_at,id)",
  "CREATE INDEX IF NOT EXISTS foreman_outbox_message ON foreman_outbox(message_id)",
  ...Object.entries(eventKeys).map(([key, expr]) =>
    `CREATE INDEX IF NOT EXISTS event_${key}_seq ON business_events(${expr},seq) WHERE ${expr} IS NOT NULL`),
  ...Object.entries(messageKeys).map(([key, expr]) =>
    `CREATE INDEX IF NOT EXISTS talk_scope_${key} ON business_talk_messages(${expr},id) WHERE ${expr} IS NOT NULL`),
  `CREATE INDEX IF NOT EXISTS event_special_seq ON business_events(seq) WHERE ${special}`,
  `CREATE INDEX IF NOT EXISTS event_review_seq ON business_events(seq) WHERE ${reviewTypes}`,
  `CREATE INDEX IF NOT EXISTS event_security_seq ON business_events(seq) WHERE ${categories.security}`,
  `CREATE INDEX IF NOT EXISTS event_exception_seq ON business_events(seq) WHERE ${exceptionTypes}`,
  `CREATE INDEX IF NOT EXISTS event_run_kind_seq ON business_events(seq) WHERE ${categories.run}`,
  `CREATE INDEX IF NOT EXISTS event_foreman_kind_seq ON business_events(seq) WHERE ${categories.foreman}`,
  `CREATE INDEX IF NOT EXISTS event_timeline ON business_events(${foremanTimelineInboxSql},seq) WHERE ${foremanTimelineKindsSql}`,
  `CREATE INDEX IF NOT EXISTS event_diagnostic ON business_events(type,created_at,seq)
    WHERE type='foreman.session.permission.mode' OR type='foreman.session.tool.finished' OR type='foreman.mailbox.op'`,
];

type Grants = { scoped: boolean; role: string; businessSystems?: ReadonlySet<string>; projects?: ReadonlySet<string> };
type Candidates = { systems: string[]; projects: string[] } | undefined;

/** A superset only. The authenticated visibility check still decides every result. */
export function logCandidates(systemId?: string | null, projectId?: string | null, principal?: Grants): Candidates {
  if (projectId) return { systems: [], projects: [projectId] };
  if (systemId) return { systems: [systemId], projects: [] };
  if (!principal?.scoped || principal.role === "admin" || principal.businessSystems?.has("*") || principal.projects?.has("*")) return;
  return { systems: [...principal.businessSystems ?? []], projects: [...principal.projects ?? []] };
}

// Resolve message, run and project ownership at read time, including older
// records. Unary + removes TEXT affinity from IDs without changing their values:
// otherwise IN can force a rowid scan instead of seeking the JSON index.
const scopeCtes = `WITH systems(id) AS (SELECT value FROM json_each(?)),
  owned_projects(id) AS (SELECT value FROM json_each(?) UNION SELECT +id FROM projects WHERE business_system_id IN systems),
  owned_runs(id) AS (SELECT +id FROM business_runs WHERE business_system_id IN systems),
  messages(id) AS (
    SELECT id FROM business_talk_messages WHERE ${messageSystem} IN systems
    UNION SELECT id FROM business_talk_messages WHERE ${messageProject} IN owned_projects
    UNION SELECT id FROM business_talk_messages WHERE ${messageRun} IN owned_runs
  ), inboxes(id) AS (SELECT +id FROM foreman_outbox WHERE message_id IN messages)`;

export function sqliteLogQuery(candidates: Candidates, category: WebLogCategory, limit: number, cursor?: number, forward = false,
  firstBatch = false) {
  const order = forward ? "ASC" : "DESC";
  const params: (string | number)[] = [];
  const predicate = categories[category];
  const range = cursor === undefined ? "" : forward ? "AND seq > ?" : "AND seq < ?";
  // Dense pages can stop at the first LIMIT without sorting a workarea's
  // entire matching history. If that window is sparse, seek by scope from
  // its last inspected sequence. The caller authorizes both sets of rows.
  if (firstBatch || !candidates || category === "review") {
    const sql = `SELECT seq,id,type,data,created_at FROM business_events WHERE ${predicate} ${range} ORDER BY seq ${order} LIMIT ?`;
    return { sql, params: cursor === undefined ? [limit] : [cursor, limit] };
  }
  params.push(JSON.stringify(candidates.systems), JSON.stringify(candidates.projects));
  // Merge ordered sequence numbers before reading event bodies. A single event
  // can match several keys, so UNION (not UNION ALL) is essential for paging.
  const selects = [
    `${system} IN systems`, `${project} IN owned_projects`, `${sqliteEventRunId} IN owned_runs`,
    `${otherRun} IN owned_runs`, `${inbox} IN inboxes`, special,
  ].map(condition => {
    if (cursor !== undefined) params.push(cursor);
    const index = condition === special ? "INDEXED BY event_special_seq" : "";
    return `SELECT seq FROM business_events ${index} WHERE ${condition} ${range} AND ${predicate}`;
  });
  params.push(limit);
  const sql = `${scopeCtes}, candidates(seq) AS (
    ${selects.join("\n    UNION ")} ORDER BY seq ${order} LIMIT ?
  ) SELECT e.seq,e.id,e.type,e.data,e.created_at FROM candidates c CROSS JOIN business_events e
    WHERE e.seq=c.seq ORDER BY e.seq ${order}`;
  return { sql, params };
}

export type LogRow = { seq: number; id: string; type: string; data: string; created_at: string };
export function logEvent(row: LogRow): Event {
  return { seq: Number(row.seq), id: row.id, type: row.type, data: JSON.parse(row.data), createdAt: row.created_at };
}

export function cacheLogLookup<T>(read: (id: string) => T) {
  const entries = new Map<string, T>();
  return (id: string) => {
    if (!entries.has(id)) entries.set(id, read(id));
    return entries.get(id)!;
  };
}
