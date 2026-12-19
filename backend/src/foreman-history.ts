import type { AsyncBusinessStore } from "./async-db";
import type { SqliteStore } from "./db";
import { cancelledRetryInfo, cancelledRetryKey, cancelledSource, type CancelledSourceRow } from "./foreman-cancelled";
import { projectForemanTalkSources } from "./foreman-talk-source";
import type { ForemanTurnState, TalkMessage } from "./models";
import { buildInClause, type SqlDialect } from "./sql";
import { sqliteTalkInbox } from "./sqlite-business-indexes";

type Store = SqliteStore | AsyncBusinessStore;
type HistoryCursor = { at: string; id: string };
type Source = CancelledSourceRow & { inbox_id: string; at: string };
type Visible = (message: TalkMessage) => boolean | Promise<boolean>;

export function inboxExpression(dialect?: SqlDialect) {
  if (dialect === "postgres") return "COALESCE(metadata::jsonb ->> 'inbox_id',metadata::jsonb ->> 'turn_id')";
  if (dialect === "mysql") return `CASE WHEN JSON_VALID(metadata) THEN COALESCE(
    NULLIF(JSON_UNQUOTE(JSON_EXTRACT(metadata,'$.inbox_id')),'null'),
    NULLIF(JSON_UNQUOTE(JSON_EXTRACT(metadata,'$.turn_id')),'null')) END`;
  return sqliteTalkInbox;
}

// Page the original inbox, not individual messages. The execution created for
// an approved plan folds into the plan even when they straddle a page boundary.
export async function foremanHistoryPage(store: Store, limit: number, cursor: HistoryCursor | undefined,
  visible: Visible, mayControl: boolean, patrolEnabled: boolean,
  projectTurn: (turn: Omit<ForemanTurnState, "cancellable">) => ForemanTurnState, conversationId?: string) {
  const db = store.db;
  const count = Number.isSafeInteger(limit) ? Math.max(1, Math.min(100, limit)) : 30;
  const batchSize = Math.max(50, count + 1);
  const roots: HistoryCursor[] = [];
  const sources = new Map<string, TalkMessage>();
  const permissions = new Map<string, boolean>();
  const acceptSource = async (row: Source) => {
    const message = cancelledSource(row);
    if (!message) return false;
    if (conversationId && message.metadata.foreman_session_id !== conversationId) return false;
    message.metadata.inbox_id = row.inbox_id;
    const key = JSON.stringify([message.metadata.business_system_id, message.metadata.project_id]);
    if (!permissions.has(key)) permissions.set(key, await visible(message));
    if (!permissions.get(key)) return false;
    sources.set(row.inbox_id, message);
    return true;
  };
  let position = cursor;
  while (roots.length <= count) {
    const batch = await db.query<Source>(`
      SELECT turn.id AS inbox_id,turn.created_at AS at,m.id,m.role,m.body,m.metadata,m.created_at
      FROM foreman_outbox turn JOIN business_talk_messages m ON m.id=turn.message_id
      WHERE NOT EXISTS (SELECT 1 FROM foreman_plans p WHERE p.execution_id=turn.id AND p.id<>turn.id)
      ${conversationId ? "AND turn.conversation_id=?" : "AND turn.conversation_id IS NULL"}
      ${position ? "AND (turn.created_at,turn.id)<(?,?)" : ""}
      ORDER BY turn.created_at DESC,turn.id DESC LIMIT ?`).all(...(conversationId ? [conversationId] : []),
        ...(position ? [position.at, position.id] : []), batchSize);
    for (const row of batch) {
      position = { id: row.inbox_id, at: row.at };
      if (await acceptSource(row)) roots.push(position);
      if (roots.length > count) break;
    }
    if (batch.length < batchSize) break;
  }
  if (!roots.length) return { items: [], nextCursor: null };
  const extra = roots.length > count ? roots.pop() : undefined;
  if (extra) sources.delete(extra.id);
  const plans = await store.listForemanPlans(roots.map(row => row.id));
  const executions = buildInClause(plans.flatMap(plan =>
    plan.executionInboxId && plan.executionInboxId !== plan.inboxId ? [plan.executionInboxId] : []));
  if (executions.params.length) {
    const rows = await db.query<Source>(`
      SELECT turn.id AS inbox_id,turn.created_at AS at,m.id,m.role,m.body,m.metadata,m.created_at
      FROM foreman_outbox turn JOIN business_talk_messages m ON m.id=turn.message_id
      WHERE turn.id IN (${executions.sql})`).all(...executions.params);
    for (const row of rows) await acceptSource(row);
  }
  const inboxes = buildInClause([...sources.keys()]);
  const [envelopes, projected, related] = await Promise.all([
    store.listForemanTurns([...sources.values()].map(source => source.id)),
    projectForemanTalkSources(db, [...sources.values()]),
    db.query<CancelledSourceRow>(`SELECT id,role,body,metadata,created_at FROM business_talk_messages
      WHERE ${inboxExpression(db.dialect)} IN (${inboxes.sql})
      ORDER BY created_at,id`).all(...inboxes.params),
  ]);
  const turns = new Map(envelopes.filter(turn => sources.has(turn.id)).map(({ text: _text, ...state }) => {
    const turn = projectTurn(state);
    return [turn.id, mayControl ? turn : { ...turn, cancellable: false }];
  }));
  const messages = new Map(projected.map(source => [String(source.metadata.inbox_id), [source]]));
  for (const row of related) {
    const message = cancelledSource(row);
    if (!message) continue;
    const id = message.metadata.inbox_id ?? message.metadata.turn_id;
    if (typeof id !== "string") continue;
    const source = sources.get(id);
    if (!source || row.id === source.id || message.metadata.foreman_session_id !== source.metadata.foreman_session_id) continue;
    // Legacy replies carry only turn_id. Explicitly conflicting scope tags
    // must never borrow permission from the requested inbox.
    if (["business_system_id", "project_id"].some(key => message.metadata[key] != null
      && message.metadata[key] !== source.metadata[key])) continue;
    message.metadata.inbox_id = id;
    messages.get(id)!.push(message);
  }
  const cancelled = buildInClause([...turns.values()].filter(turn => turn.status === "cancelled").map(turn => cancelledRetryKey(turn.id)));
  const key = db.dialect === "mysql" ? "`key`" : "key";
  const retried = new Set(cancelled.params.length ? (await db.query<{ retry_key: string }>(
    `SELECT ${key} AS retry_key FROM platform_kv WHERE ${key} IN (${cancelled.sql})`
  ).all(...cancelled.params)).map(row => row.retry_key) : []);
  const byPlan = new Map(plans.map(plan => [plan.inboxId, plan]));
  const items = await Promise.all(roots.map(async ({ id }) => {
    const foremanTurn = turns.get(id);
    if (!foremanTurn) return;
    const plan = byPlan.get(id);
    const executionId = plan?.executionInboxId;
    const executionTurn = executionId && executionId !== id ? turns.get(executionId) : undefined;
    if (plan && executionId && !turns.has(executionId)) delete plan.executionInboxId;
    const conversation = messages.get(id)!;
    const original = conversation[0];
    if (executionTurn) {
      conversation.push(...messages.get(executionTurn.id)!);
      conversation.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    }
    const target = executionTurn ?? foremanTurn;
    const retry = target.status === "cancelled"
      ? await cancelledRetryInfo(db, target.id, sources.get(target.id)!, key => retried.has(cancelledRetryKey(key)), mayControl, patrolEnabled)
      : { retryAvailable: false };
    return { message: original, messages: conversation, foremanTurn, executionTurn, plan, ...retry };
  }));
  const last = roots.at(-1)!;
  return { items: items.filter(item => item !== undefined),
    nextCursor: extra ? Buffer.from(JSON.stringify([last.at, last.id])).toString("base64url") : null };
}
