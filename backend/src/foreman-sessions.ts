import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { randomUuid } from "./legacy/foundation";
import { insertIgnore } from "./sql";
import type { AsyncStateDatabase, StateDatabase } from "./state-database";

// This table identifies logical conversations. Harness session IDs are private,
// replaceable resume cursors. Neither kind of ID conveys an actor's authority.
export const foremanSessionsSchema = `
  CREATE TABLE IF NOT EXISTS foreman_conversations (
    id VARCHAR(128) PRIMARY KEY, kind VARCHAR(16) NOT NULL, name VARCHAR(128) NOT NULL,
    business_system_id VARCHAR(128), project_id VARCHAR(128), scope_key VARCHAR(64) NOT NULL UNIQUE,
    status VARCHAR(16) NOT NULL, plan_mode INTEGER NOT NULL, created_at VARCHAR(40) NOT NULL
  );`;
export const foremanSessionIndex = "CREATE INDEX IF NOT EXISTS foreman_conversation_queue ON foreman_outbox(conversation_id,status,queue_seq)";
export const activeConversation = `(conversation_id IS NULL OR EXISTS (
  SELECT 1 FROM foreman_conversations c WHERE c.id=foreman_outbox.conversation_id AND c.status='active'))`;
export const pendingConversationScope = `SELECT c.scope_key FROM foreman_outbox t
  JOIN foreman_conversations c ON c.id=t.conversation_id WHERE t.id=?`;
export const excludeConversationCards = ` AND NOT EXISTS (SELECT 1 FROM foreman_outbox t
  WHERE t.id=human_action_cards.source_ref AND t.conversation_id IS NOT NULL)`;
export const retiredQuestion = `DELETE FROM foreman_decisions WHERE scope_key=? AND decision_key=? AND source_turn_id=? AND status='pending'`;

export type Conversation = {
  id: string; kind: "chat" | "arbitration" | "a2a"; name: string; status: "active" | "paused" | "closed";
  business_system_id: string | null; project_id: string | null; scope_key: string; plan_mode: number; created_at: string;
};
type Scope = { businessSystemId?: string; projectId?: string };
type Database = StateDatabase | AsyncStateDatabase;
const columns = ["id", "kind", "name", "business_system_id", "project_id", "scope_key", "status", "plan_mode", "created_at"];
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

export function conversationId(metadata?: Record<string, unknown>): string | undefined {
  const id = metadata?.foreman_session_id;
  if (id === undefined) return;
  if (typeof id !== "string" || !/^(?:(?:fs|a2a)-[0-9a-f-]{36}|arb-[0-9a-f]{64})$/.test(id)) throw new Error("FOREMAN_SESSION_NOT_AVAILABLE");
  return id;
}

export function conversationKey(id: string) { return digest(["foreman", id]); }

export function reviewScope(metadata: Record<string, unknown>, fallback: string) {
  const session = conversationId(metadata);
  return session ? conversationKey(session) : fallback;
}

export async function createForemanConversation(db: Database, at: string, name: string, scope: Scope = {}, planMode = false) {
  const id = "fs-" + randomUuid();
  await db.query(`INSERT INTO foreman_conversations(id,kind,name,business_system_id,project_id,scope_key,status,plan_mode,created_at)
    VALUES (?,?,?,?,?,?,?,?,?)`).run(id, "chat", name, scope.businessSystemId ?? null, scope.projectId ?? null,
      conversationKey(id), "active", Number(planMode), at);
  return id;
}

/** Call on the transaction that opened the conflict. Never mint another Foreman principal. */
export async function insertArbitrationSession(db: AsyncStateDatabase, caseId: string, at: string, scope: Scope = {}) {
  if (!caseId) throw new Error("FOREMAN_CONFLICT_CASE_REQUIRED");
  const id = "arb-" + digest(caseId);
  await db.query(insertIgnore(db.dialect ?? "sqlite", "foreman_conversations", columns, ["id"]))
    .run(id, "arbitration", "裁决", scope.businessSystemId ?? null, scope.projectId ?? null, conversationKey(id), "active", 0, at);
  const row = await db.query<Conversation>("SELECT * FROM foreman_conversations WHERE id=?").get(id);
  if (!row || row.kind !== "arbitration" || row.business_system_id !== (scope.businessSystemId ?? null)
    || row.project_id !== (scope.projectId ?? null)) throw new Error("FOREMAN_ARBITRATION_SCOPE_CHANGED");
  return id;
}

export function acceptsConversation(row: Conversation | null, system: unknown, project: unknown) {
  return row?.status === "active" && row.business_system_id === (system ?? null) && row.project_id === (project ?? null);
}

// Only the oldest queued turn of an active session can run. Lock the
// conversation before checking for another claimant in a different process.
const claimOrder = `SELECT id FROM foreman_outbox WHERE conversation_id=?
  AND status IN ('queued','claimed','processing')
  ORDER BY CASE WHEN status='queued' THEN 1 ELSE 0 END,queue_seq,id LIMIT 1`;

// Dispatch notifications can arrive out of order. Drain predecessors up to
// this exact turn, without taking work added later or spinning on a blocked head.
// The transactional claim still arbitrates races against other coordinators.
export async function runInConversationOrder(db: Database, session: string, target: string, run: (id: string) => Promise<void>) {
  const head = db.query<{ id: string }>(`SELECT t.id FROM foreman_outbox t
    JOIN foreman_outbox requested ON requested.conversation_id=t.conversation_id
    JOIN foreman_conversations c ON c.id=t.conversation_id
    WHERE t.conversation_id=? AND c.status='active' AND requested.id=? AND requested.status='queued'
      AND t.status='queued' AND (t.queue_seq,t.id)<=(requested.queue_seq,requested.id)
    ORDER BY t.queue_seq,t.id LIMIT 1`);
  let previous: string | undefined;
  while (true) {
    const next = (await head.get(session, target))?.id;
    if (!next || previous === next) return;
    await run(next);
    if (next === target) return;
    previous = next;
  }
}

export function syncConversationAvailable(db: StateDatabase, inboxId: string) {
  const id = db.query<{ conversation_id: string | null }>("SELECT conversation_id FROM foreman_outbox WHERE id=?").get(inboxId)?.conversation_id;
  if (!id) return true;
  return Boolean(db.query("SELECT id FROM foreman_conversations WHERE id=? AND status='active'").get(id)
    && db.query<{ id: string }>(claimOrder).get(id)?.id === inboxId);
}

export async function lockConversationTurn(db: AsyncStateDatabase, inboxId: string, id: string) {
  const lock = db.dialect === "postgres" || db.dialect === "mysql" ? " FOR UPDATE" : "";
  const session = await db.query<Conversation>("SELECT * FROM foreman_conversations WHERE id=?" + lock).get(id);
  if (session?.status !== "active") return false;
  // MySQL's repeatable-read snapshot may precede the session lock.
  return (await db.query<{ id: string }>(claimOrder + lock).get(id))?.id === inboxId;
}

export function conversationProfile(profile: string, id?: string) {
  return id ? "chat:" + digest([profile, id]) : profile;
}

export function foremanDirectories(root: string | undefined, profile: string, project: string | undefined,
  session: string | undefined, container: boolean, capture: boolean) {
  if (!root) return {};
  const key = (value: string) => value.replace(/[^A-Za-z0-9_.-]/g, "_");
  const parts = session ? [".sessions", digest([profile, session])] : [key(profile)];
  const projectDir = session ? "workspace" : key(project ?? "general");
  const workspace = container || capture || session ? join(root, ...parts, projectDir) : undefined;
  const home = container ? join(root, ...parts, ".home") : undefined;
  const tmp = session && !container ? join(root, ...parts, ".tmp") : undefined;
  for (const path of [workspace, home, tmp]) if (path) mkdirSync(path, { recursive: true, mode: 0o700 });
  return { workspace, home, tmp, contract: join(root, ".platform", ...parts, projectDir) };
}
