import type { AsyncBusinessStore } from "./async-db";
import type { SqliteStore } from "./db";
import { readCancelledCursor } from "./foreman-cancelled";
import { foremanHistoryPage } from "./foreman-history";
import { acceptsConversation, createForemanConversation, type Conversation } from "./foreman-sessions";
import { foremanPatrolEnabled } from "./operator-experience-review";

type Store = SqliteStore | AsyncBusinessStore;
const base = "/api/v1/foreman/sessions";
const error = (code: string, status: number) => Response.json({ code }, { status });
export const conversationUnavailable = () => error("FOREMAN_SESSION_NOT_AVAILABLE", 409);

function publicSession(row: Conversation & { running?: number; queued?: number }) {
  return { id: row.id, foremanId: "foreman", kind: row.kind, name: row.name, createdAt: row.created_at, status: row.status,
    ...(row.running !== undefined && { running: Boolean(Number(row.running)), queued: Boolean(Number(row.queued)) }),
    businessSystemId: row.business_system_id, projectId: row.project_id, planMode: Boolean(Number(row.plan_mode)) };
}

/** Check the selected session before saving attachments, pausing a live turn or applying feedback. */
export async function checkConversationTarget(store: Store, admin: boolean, selected: unknown, system: unknown, project: unknown,
  append?: string) {
  let id = selected;
  if (append) {
    const target = await store.db.query<{ conversation_id: string | null }>("SELECT conversation_id FROM foreman_outbox WHERE id=?").get(append);
    if (target && id !== undefined && target.conversation_id !== id) return conversationUnavailable();
    id ??= target?.conversation_id ?? undefined;
  }
  if (id === undefined) return;
  if (!admin) return error("FORBIDDEN_ROLE", 403);
  if (typeof id !== "string" || !/^fs-[0-9a-f-]{36}$/.test(id)) return conversationUnavailable();
  const session = await store.db.query<Conversation>("SELECT * FROM foreman_conversations WHERE id=?").get(id);
  if (!session || session.kind !== "chat" || !acceptsConversation(session,
    append ? system ?? session.business_system_id : system, append ? project ?? session.project_id : project)) {
    return conversationUnavailable();
  }
}

export function sessionPath(path: string) {
  return path === base || path.startsWith(base + "/") && path !== base + "/reset";
}

export async function handleForemanSessions(request: Request, store: Store, admin: boolean, dispatch: (id: string) => void) {
  if (!admin) return error("FORBIDDEN_ROLE", 403);
  const url = new URL(request.url);
  const parts = url.pathname.slice(base.length + 1).split("/");
  const [id, action] = parts;
  const db = store.db;
  if (parts.length > 2 || id && !/^(?:fs-[0-9a-f-]{36}|arb-[0-9a-f]{64})$/.test(id)) return error("FOREMAN_SESSION_NOT_FOUND", 404);
  if (!id && request.method === "GET") {
    const sessions = await db.query<Conversation>(`SELECT c.*,
      CASE WHEN EXISTS (SELECT 1 FROM foreman_outbox t WHERE t.conversation_id=c.id AND t.status IN ('claimed','processing')) THEN 1 ELSE 0 END AS running,
      CASE WHEN EXISTS (SELECT 1 FROM foreman_outbox t WHERE t.conversation_id=c.id AND t.status='queued') THEN 1 ELSE 0 END AS queued
      FROM foreman_conversations c WHERE c.kind<>'a2a' ORDER BY c.created_at DESC,c.id DESC`).all();
    return Response.json({ foremanId: "foreman", items: sessions.map(publicSession) });
  }
  const lookup = (key: string) => db.query<Conversation>("SELECT * FROM foreman_conversations WHERE id=?").get(key);
  if (!id && request.method === "POST") {
    const body = await request.json().catch(() => null);
    if (!body || typeof body !== "object" || Array.isArray(body)
      || Object.keys(body).some(key => !["name", "business_system_id", "project_id", "planMode"].includes(key))
      || body.name !== undefined && (typeof body.name !== "string" || !body.name.trim() || body.name.length > 128)
      || body.planMode !== undefined && typeof body.planMode !== "boolean") return error("FOREMAN_SESSION_INVALID", 400);
    const projectId = body.project_id, system = body.business_system_id;
    if (projectId !== undefined && (typeof projectId !== "string" || !projectId)
      || system !== undefined && (typeof system !== "string" || !system)) return error("SCOPE_INVALID", 400);
    const project = projectId && await store.getProject(projectId);
    if (projectId && !project || system && project && project.businessSystemId !== system) return error("SCOPE_INVALID", 400);
    const businessSystemId = system ?? project?.businessSystemId;
    if (businessSystemId && !await store.getBusinessSystem(businessSystemId)) return error("BUSINESS_SYSTEM_NOT_FOUND", 404);
    const created = await createForemanConversation(db, store.timestamp(), body.name?.trim() ?? "", { businessSystemId, projectId }, body.planMode);
    return Response.json(publicSession((await lookup(created))!), { status: 201 });
  }
  const session = await lookup(id);
  if (!session) return error("FOREMAN_SESSION_NOT_FOUND", 404);
  if (!action && request.method === "GET") {
    const cursor = readCancelledCursor(url.searchParams.get("cursor"));
    if (cursor === null) return error("INVALID_CURSOR", 400);
    const page = await foremanHistoryPage(store, Number(url.searchParams.get("limit") ?? 30), cursor,
      () => true, session.kind === "chat", foremanPatrolEnabled((await store.getPlatformRecord("platform_settings"))?.value),
      turn => ({ ...turn, cancellable: turn.status === "queued" || turn.status === "claimed" }), id);
    return Response.json({ ...publicSession(session), ...page });
  }
  if (request.method !== "POST") return error("METHOD_NOT_ALLOWED", 405);
  if (session.kind !== "chat" || session.status === "closed") return conversationUnavailable();
  if (action === "plan-mode") {
    const body = await request.json().catch(() => null);
    if (typeof body?.enabled !== "boolean") return error("FOREMAN_SESSION_INVALID", 400);
    await db.query("UPDATE foreman_conversations SET plan_mode=? WHERE id=? AND status<>'closed'").run(Number(body.enabled), id);
  } else if (action === "close") {
    // Closing never abandons queued work, a live claim, a paused question or a pending plan.
    const closed = await db.query(`UPDATE foreman_conversations SET status='closed' WHERE id=? AND status<>'closed'
      AND NOT EXISTS (SELECT 1 FROM foreman_outbox t WHERE t.conversation_id=? AND t.status IN ('queued','claimed','processing','paused'))
      AND NOT EXISTS (SELECT 1 FROM foreman_plans p WHERE p.scope_key=? AND p.status IN ('ready','draft'))`)
      .run(id, id, session.scope_key);
    if (!closed.changes) return error("FOREMAN_SESSION_BUSY", 409);
  } else if (action === "pause" || action === "resume") {
    // Session pause drains the current turn. The turn pause API interrupts a running Harness.
    await db.query("UPDATE foreman_conversations SET status=? WHERE id=? AND status<>'closed'").run(action === "pause" ? "paused" : "active", id);
    if (action === "resume") {
      const queued = await db.query<{ id: string }>("SELECT id FROM foreman_outbox WHERE conversation_id=? AND status='queued' ORDER BY queue_seq,id").all(id);
      for (const row of queued) dispatch(row.id);
    }
  } else return error("FOREMAN_SESSION_NOT_FOUND", 404);
  return Response.json(publicSession((await lookup(id))!));
}
