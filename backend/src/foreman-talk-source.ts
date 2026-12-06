import type { TalkMessage } from "./models";
import { buildInClause } from "./sql";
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

const isBackgroundSource = ({ role, metadata }: TalkMessage) => role === "system" || role === "operator"
  || metadata.source === "project-intake";
const id = (value: unknown) => typeof value === "string" ? value : undefined;

export async function restoreForemanTalkSources(db: Database, messages: TalkMessage[],
  visible: (message: TalkMessage) => boolean | Promise<boolean>, includeHistoricalReplies = true): Promise<TalkMessage[]> {
  const visibleIds = new Set(messages.map(message => message.id));
  const replies = includeHistoricalReplies ? messages.filter(message => message.role === "foreman")
    .flatMap(({ metadata }) => id(metadata.inbox_id) ?? id(metadata.turn_id) ?? []) : [];
  const inboxes = buildInClause([...new Set(replies)]);
  const rows = await db.query<TalkSourceRow>(`SELECT message.id,message.role,message.body,message.metadata,message.created_at,inbox.id AS inbox_id
    FROM foreman_outbox inbox JOIN business_talk_messages message ON message.id=inbox.message_id
    WHERE inbox.status IN ('claimed','processing')${inboxes.params.length ? ` OR inbox.id IN (${inboxes.sql})` : ""}`).all(...inboxes.params);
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
  const [projects, units] = await Promise.all([
    projectIds.params.length ? db.query<ProjectName>(`SELECT id,name,business_system_id FROM projects WHERE id IN (${projectIds.sql})`).all(...projectIds.params) : [],
    messageIds.params.length ? db.query<SignalUnitName>(`SELECT inbox.message_id AS id,unit.name,signal.business_system_id,signal.project_id FROM foreman_outbox inbox
      JOIN operator_foreman_signals signal ON signal.foreman_inbox_id=inbox.id
      JOIN business_units unit ON unit.id=signal.unit_id AND unit.business_system_id=signal.business_system_id
      WHERE inbox.message_id IN (${messageIds.sql})`).all(...messageIds.params) : [],
  ]);
  const projectById = new Map(projects.map(project => [project.id, project]));
  const unitByMessage = new Map(units.map(unit => [unit.id, unit]));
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
    const projectId = id(metadata.project_id);
    const project = projectById.get(projectId ?? "");
    const systemId = sourceSystem(metadata);
    const systemName = systemId ? systemById.get(systemId) : undefined;
    const unit = unitByMessage.get(message.id);
    if (unit && unit.business_system_id === systemId && (unit.project_id ?? undefined) === projectId) metadata.unit_name = unit.name;
    if (project) metadata.project_name = project.name;
    if (systemName) metadata.business_system_name = systemName;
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
