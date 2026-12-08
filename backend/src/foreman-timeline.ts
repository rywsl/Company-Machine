import { foremanMailboxReceipt, foremanResearchTrace, foremanToolReceipt } from "./foreman-tool-diagnostics";
import { projectedForemanTraceDetail } from "./foreman-trace-detail";

export const foremanTimelinePageSize = 200;

export const foremanTimelineQuery = `
  SELECT seq,id,type,data,created_at FROM business_events
  WHERE seq > ? AND created_at >= ? AND type IN (
    'foreman.reply.delta', 'foreman.session.tool.started', 'foreman.session.tool.finished', 'foreman.mailbox.op'
  ) ORDER BY seq LIMIT ?`;

export type ForemanTimelineRow = { seq: number; id: string; type: string; data: string; created_at: string };

export function readForemanTimelineQuery(url: URL) {
  const ids = [...new Set(url.searchParams.getAll("inboxId"))];
  const rawCursor = url.searchParams.get("after") ?? "0";
  const after = Number(rawCursor);
  if (!ids.length || ids.length > 80 || ids.some((id) => !id || id.length > 192) || !/^\d+$/.test(rawCursor) || !Number.isSafeInteger(after)) return;
  return { ids, after };
}

export function projectForemanTimeline(rows: ForemanTimelineRow[], inboxIds: Set<string>, after: number) {
  const items = rows.flatMap((row) => {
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
  return { items, cursor: Number(rows.at(-1)?.seq ?? after), hasMore: rows.length === foremanTimelinePageSize };
}

const timelineTime = (value: unknown) => typeof value === "string" && value.length <= 35 && Number.isFinite(Date.parse(value)) ? value : undefined;
