import { AsyncBusinessStore } from "./async-db";
import { inboxExpression } from "./foreman-history";
import { conversationKey } from "./foreman-sessions";
import { randomUuid } from "./legacy/foundation";
import { type CommandLedger, fingerprint, lockSuffix } from "./management-command";
import type { ForemanEnvelope } from "./models";
import { getActivePlatformSettings } from "./platform-settings";
import { renderPrompt } from "./prompt-library";
import { safeHarnessText } from "./remote-harness";
import type { AsyncStateDatabase } from "./state-database";

export type A2ATurn = { messageId: string; text: string; contextId?: string; taskId?: string };
type Task = { id: string; contextId: string };
type TurnRow = { id: string; status: ForemanEnvelope["status"]; conversation_id: string; metadata: string; name: string };
const missing = (): never => { throw new Error("A2A_NOT_FOUND"); };
const ownerKey = (peer: string, grant?: string) => fingerprint(grant === undefined ? peer : [peer, grant]);

// The peer owns this private context. Its ID is never accepted as an ordinary administrator chat.
async function contextFor(db: AsyncStateDatabase, owner: string, at: number, contextId?: string) {
  if (contextId !== undefined) {
    const session = await db.query<{ id: string; name: string }>(
      "SELECT id,name FROM foreman_conversations WHERE id=? AND kind='a2a' AND status='active'" + lockSuffix(db)
    ).get(contextId);
    if (!session || session.id !== contextId || session.name !== owner) return missing();
    return contextId;
  }
  const id = "a2a-" + randomUuid();
  await db.query(`INSERT INTO foreman_conversations(id,kind,name,scope_key,status,plan_mode,created_at)
    VALUES (?,'a2a',?,?,'active',0,?)`).run(id, owner, conversationKey(id), new Date(at).toISOString());
  return id;
}

async function ownedTurn(db: AsyncStateDatabase, peer: string, id: string, grant?: string) {
  const row = await db.query<TurnRow>(`SELECT t.id,t.status,t.conversation_id,m.metadata,c.name
    FROM foreman_outbox t JOIN foreman_conversations c ON c.id=t.conversation_id
    JOIN business_talk_messages m ON m.id=t.message_id
    WHERE t.id=? AND c.kind='a2a' AND m.role='user'`).get(id);
  if (!row || row.id !== id || row.name !== ownerKey(peer, grant)) return missing();
  const source = JSON.parse(row.metadata);
  if (source?.source !== "a2a" || source.a2a_peer !== peer || source.a2a_grant !== grant || source.inbox_id !== id
    || source.foreman_session_id !== row.conversation_id) return missing();
  return row;
}

export async function enqueueA2A(ledger: CommandLedger, peer: string, input: A2ATurn,
  authorize: (db: AsyncStateDatabase) => Promise<void>, transaction?: AsyncStateDatabase,
  grant?: string): Promise<Task & { replay: boolean }> {
  const binding = ownerKey(peer, grant);
  const owner = "a2a:" + binding;
  const { result, replay } = await ledger.run<Task>({
    actor: owner, scope: owner, operation: "a2a.send", requestId: fingerprint(input.messageId),
    input: { text: input.text, taskId: input.taskId ?? null, contextId: input.contextId ?? null },
  }, async ({ db, now }) => {
    // Each message gets a new claim and review. Never append new instructions to a reviewed task.
    if (input.taskId !== undefined) {
      const turn = await ownedTurn(db, peer, input.taskId, grant);
      if (input.contextId !== undefined && input.contextId !== turn.conversation_id) return missing();
      throw new Error(["done", "failed", "cancelled"].includes(turn.status) ? "A2A_TERMINAL" : "A2A_ACTIVE");
    }
    const contextId = await contextFor(db, binding, now, input.contextId);
    const metadata = { source: "a2a", a2a_peer: peer, foreman_session_id: contextId,
      ...(grant !== undefined && { a2a_grant: grant }) };
    const body = renderPrompt("foreman.a2a-inbound", getActivePlatformSettings().promptLocale, {
      peer: JSON.stringify(peer), message: JSON.stringify(input.text),
    });
    const store = new AsyncBusinessStore(db);
    const queued = await store.enqueueForemanTalk({ role: "user", body, metadata });
    return { result: { id: queued.envelope.id, contextId } };
  }, authorize, transaction);
  return { ...result, replay };
}

const states: Record<ForemanEnvelope["status"], string> = {
  queued: "TASK_STATE_SUBMITTED", claimed: "TASK_STATE_WORKING", processing: "TASK_STATE_WORKING",
  paused: "TASK_STATE_AUTH_REQUIRED", done: "TASK_STATE_COMPLETED", failed: "TASK_STATE_FAILED",
  cancelled: "TASK_STATE_CANCELED",
};

export async function readA2ATask(db: AsyncStateDatabase, peer: string, id: string, grant?: string):
  Promise<Task & { status: { state: string; message?: unknown } }> {
  const turn = await ownedTurn(db, peer, id, grant);
  const contextId = turn.conversation_id;
  if (turn.status !== "done") return { id, contextId, status: { state: states[turn.status] } };
  // Never return a trace, the prompt, an earlier task's answer or a local approval question.
  const reply = await db.query<{ id: string; metadata: string; body: string }>(
    `SELECT id,metadata,body FROM business_talk_messages WHERE role='foreman' AND ${inboxExpression(db.dialect)}=?
      ORDER BY created_at DESC,id DESC LIMIT 1`).get(id);
  const metadata = reply && JSON.parse(reply.metadata);
  if (!reply || metadata?.inbox_id !== id || metadata.foreman_session_id !== contextId || !safeHarnessText(reply.body)) {
    return { id, contextId, status: { state: "TASK_STATE_FAILED" } };
  }
  return { id, contextId, status: { state: states.done, message: {
    role: "ROLE_AGENT", messageId: reply.id, contextId, taskId: id, parts: [{ text: reply.body }],
  } } };
}
