import { foremanMailboxReceipt, foremanResearchTrace, foremanToolReceipt } from "./foreman-tool-diagnostics";
import { projectedForemanTraceDetail } from "./foreman-trace-detail";
import { buildInClause, type SqlDialect } from "./sql";
import type { AsyncStateDatabase, StateDatabase } from "./state-database";

export const foremanTimelinePageSize = 200;

// Keep these expressions identical to the SQLite partial index, including the legacy key.
export const foremanTimelineInboxSql = "CASE WHEN json_valid(data) THEN coalesce(json_extract(data,'$.inboxId'),json_extract(data,'$.inbox_id')) END";
export const foremanTimelineKindsSql = `type IN (
    'foreman.reply.delta', 'foreman.session.tool.started', 'foreman.session.tool.finished', 'foreman.mailbox.op'
  )`;

function timelineInbox(dialect?: SqlDialect) {
  if (dialect === "postgres") return "COALESCE(data::jsonb ->> 'inboxId',data::jsonb ->> 'inbox_id')";
  if (dialect === "mysql") return `JSON_UNQUOTE(CASE WHEN JSON_TYPE(JSON_EXTRACT(data,'$.inboxId')) <> 'NULL'
    THEN JSON_EXTRACT(data,'$.inboxId') ELSE JSON_EXTRACT(data,'$.inbox_id') END)`;
  return foremanTimelineInboxSql;
}

export type ForemanTimelineRow = { seq: number; id: string; type: string; data: string; created_at: string };

export function readForemanTimelineQuery(url: URL) {
  const ids = [...new Set(url.searchParams.getAll("inboxId"))];
  const rawCursor = url.searchParams.get("after") ?? "0";
  const after = Number(rawCursor);
  const rawLimit = url.searchParams.get("limit") ?? String(foremanTimelinePageSize);
  const limit = Number(rawLimit);
  if (!/^\d+$/.test(rawLimit) || !Number.isSafeInteger(limit) || limit < 1 || limit > 1000) return;
  if (!ids.length || ids.length > 80 || ids.some((id) => !id || id.length > 192) || !/^\d+$/.test(rawCursor) || !Number.isSafeInteger(after)) return;
  return { ids, after, limit };
}

type TimelineTarget = { id: string; created_at: string; metadata: string | null; high: number };

export async function readForemanTimeline(
  db: StateDatabase | AsyncStateDatabase,
  { ids, after, limit }: NonNullable<ReturnType<typeof readForemanTimelineQuery>>,
  visible: (metadata: Record<string, unknown> | undefined) => boolean | Promise<boolean>,
) {
  const requested = buildInClause(ids);
  // Capture the upper bound before scanning. A later commit belongs to the next poll, even on an empty page.
  const targets = await db.query<TimelineTarget>(`
    SELECT turn.id,turn.created_at,message.metadata,(SELECT COALESCE(MAX(seq),0) FROM business_events) AS high
    FROM foreman_outbox turn LEFT JOIN business_talk_messages message ON message.id=turn.message_id
    WHERE turn.id IN (${requested.sql})`).all(...requested.params);
  const high = Number(targets[0]?.high ?? 0);
  if (high <= after) return { items: [], cursor: after, hasMore: false };
  const authorized = new Set<string>();
  let earliest: string | undefined;
  for (const target of targets) {
    if (!ids.includes(target.id)) continue;
    let metadata: Record<string, unknown> | undefined;
    if (target.metadata !== null) {
      metadata = {};
      try {
        const parsed = JSON.parse(target.metadata);
        if (parsed && typeof parsed === "object") metadata = parsed;
      } catch { /* Old messages can lack valid metadata. */ }
    }
    if (!await visible(metadata)) continue;
    authorized.add(target.id);
    if (earliest === undefined || earliest > target.created_at) earliest = target.created_at;
  }
  if (!earliest) return { items: [], cursor: after, hasMore: false };
  const turns = buildInClause([...authorized]);
  const rows = await db.query<ForemanTimelineRow>(`
    SELECT seq,id,type,data,created_at FROM business_events
    WHERE seq > ? AND seq <= ? AND created_at >= ? AND ${foremanTimelineKindsSql}
      AND ${timelineInbox(db.dialect)} IN (${turns.sql})
    ORDER BY seq LIMIT ?`).all(after, high, earliest, ...turns.params, limit + 1);
  return projectForemanTimeline(rows, authorized, after, limit, high);
}

export function projectForemanTimeline(rows: ForemanTimelineRow[], inboxIds: Set<string>, after: number, limit = foremanTimelinePageSize, high?: number) {
  const page = rows.slice(0, limit);
  const items = page.flatMap((row) => {
    const data = JSON.parse(row.data) as Record<string, unknown> | null;
    if (!data) return [];
    const inboxId = data.inboxId ?? data.inbox_id;
    if (typeof inboxId !== "string" || !inboxIds.has(inboxId)) return [];
    const research = row.type === "foreman.mailbox.op" && typeof data.op === "string" ? foremanResearchTrace(data.op, data.detail) : undefined;
    const details = row.type === "foreman.reply.delta" ? typeof data.text === "string" ? { text: data.text } : {}
      : row.type === "foreman.mailbox.op" ? { ...foremanMailboxReceipt(data), ...(research && { research }), diagnosticSource: "mao_mailbox" }
        : foremanToolReceipt(data, row.type === "foreman.session.tool.started" ? "started" : "finished");
    const trace = row.type !== "foreman.reply.delta";
    const detail = trace && !String(data.toolCallId ?? data.callId ?? "").startsWith("guardian_assessment:")
      ? projectedForemanTraceDetail(data.detail) : undefined;
    const startedAt = trace ? timelineTime(data.startedAt) : undefined;
    const completedAt = trace ? timelineTime(data.completedAt) : undefined;
    return [{ id: row.id, seq: Number(row.seq), kind: row.type, at: row.created_at, data: {
      inboxId, ...details, ...(detail && { detail }), ...(startedAt && { startedAt }), ...(completedAt && { completedAt }),
    } }];
  });
  const hasMore = rows.length > limit;
  return { items, cursor: Number(hasMore ? page.at(-1)!.seq : high ?? page.at(-1)?.seq ?? after), hasMore };
}

const timelineTime = (value: unknown) => typeof value === "string" && value.length <= 35 && Number.isFinite(Date.parse(value)) ? value : undefined;
