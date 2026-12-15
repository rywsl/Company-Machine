import type { ForemanEnvelope, TalkMessage } from "./models";
import type { AsyncStateDatabase, StateDatabase } from "./state-database";
import { projectForemanTalkSources } from "./foreman-talk-source";
import { isForemanPatrolKind, patrolTurnPaused } from "./operator-experience-review";

type Database = StateDatabase | AsyncStateDatabase;
type CancelledCursor = { at: string; id: string };
export type CancelledSourceRow = { id: string; role: string; body: string; metadata: string; created_at: string };
type CancelledRow = CancelledCursor & { message_id: string };
type RetryCheck = { code: string; error: string };

export type CancelledRetrySource = {
  signal_inbox: string | null; signal_kind: string; signal_status: string; run_status: string; unit_status: string;
  unit_attempt: number; unit_error: string | null; waiting_inbox: string | null; requires_action: number;
  action_inbox: string | null; action_status: string | null; fault_attempt: number | null;
  fault_status: string | null; business_status: string; archived_unit: string; newer_action: number | string | null;
};

export const cancelledForemanMessage = "SELECT id,role,body,metadata,created_at FROM business_talk_messages WHERE id=?";
export const cancelledRetryKey = (inboxId: string) => "foreman-cancelled-retry:" + inboxId;

export function cancelledSource(row: CancelledSourceRow | null | undefined): TalkMessage | undefined {
  if (!row) return;
  let metadata: unknown;
  try { metadata = JSON.parse(row.metadata); } catch { return; }
  return { id: row.id, body: row.body, role: row.role, createdAt: row.created_at,
    metadata: metadata && typeof metadata === "object" && !Array.isArray(metadata) ? metadata as Record<string, unknown> : {} };
}

export const cancelledRetryContext = `
  SELECT signal.foreman_inbox_id AS signal_inbox,signal.kind AS signal_kind,signal.status AS signal_status,run.status AS run_status,
    unit.status AS unit_status,unit.attempt AS unit_attempt,unit.error AS unit_error,unit.waiting_foreman_id AS waiting_inbox,
    signal.requires_action,action.foreman_inbox_id AS action_inbox,action.status AS action_status,
    fault.attempt AS fault_attempt,fault.status AS fault_status,business.status AS business_status,definition.status AS archived_unit,
    (SELECT 1 FROM operator_foreman_signals newer WHERE newer.unit_run_id=signal.unit_run_id AND newer.id<>signal.id
      AND newer.requires_action=1 AND newer.status IN ('queued','acknowledged','resolved')
      AND (newer.created_at>signal.created_at OR (newer.created_at=signal.created_at AND newer.id>signal.id)) LIMIT 1) AS newer_action
  FROM operator_foreman_signals signal
  JOIN unit_runs unit ON unit.id=signal.unit_run_id AND unit.run_id=signal.run_id AND unit.unit_id=signal.unit_id
  JOIN business_runs run ON run.id=unit.run_id AND run.business_system_id=signal.business_system_id
  JOIN business_systems business ON business.id=run.business_system_id
  JOIN business_units definition ON definition.id=unit.unit_id AND definition.business_system_id=business.id
  LEFT JOIN action_requests action ON action.source_id=signal.id AND action.source='operator_signal' AND action.run_id=run.id AND action.unit_run_id=unit.id
  LEFT JOIN operator_faults fault ON fault.signal_id=signal.id AND fault.unit_run_id=unit.id
  WHERE signal.id=? AND run.id=? AND unit.id=? AND business.id=?
    AND (signal.attempt IS NULL OR signal.attempt=unit.attempt)
`;

export function cancelledRetrySignal(message: TalkMessage) {
  const { signal_id, run_id, unit_run_id, business_system_id } = message.metadata;
  return typeof signal_id === "string" && typeof run_id === "string" && typeof unit_run_id === "string" && typeof business_system_id === "string"
    ? { signalId: signal_id, runId: run_id, unitRunId: unit_run_id, systemId: business_system_id } : undefined;
}

export function foremanResultRun(metadata: Record<string, unknown>) {
  return metadata.kind === "run_result" && typeof metadata.run_id === "string"
    && (metadata.status === "completed" || metadata.status === "failed" || metadata.status === "cancelled")
    ? { id: metadata.run_id, status: metadata.status, systemId: metadata.business_system_id } : undefined;
}

export const retryResultContext = "SELECT status,business_system_id FROM business_runs WHERE id=?";
export type RetryResultContext = { status: string; business_system_id: string };

const inactive = { code: "FOREMAN_RETRY_SOURCE_INACTIVE", error: "原运行、故障或操作已经结束，无法重新处理" };
const replaced = { code: "FOREMAN_RETRY_SOURCE_REPLACED", error: "该故障或操作已由后续轮次接替" };
const unfinished = new Set(["failed", "blocked", "waiting_resources", "queued"]);

export function cancelledRetryFailure(inboxId: string, message: TalkMessage, context?: CancelledRetrySource | null,
  run?: RetryResultContext | null): RetryCheck | undefined {
  const metadata = message.metadata;
  if (typeof metadata.signal_id !== "string") {
    if (metadata.kind === "run_result") {
      const result = foremanResultRun(metadata);
      if (message.role !== "system" || !result || !run || run.status !== result.status || run.business_system_id !== result.systemId) {
        return { code: "FOREMAN_RETRY_INTENT_STALE", error: "原运行结果已变化，无法重新提交此通知" };
      }
    } else if (metadata.objective_rule_request_id || metadata.objective_discovery_request_id || metadata.foreman_plan_source) {
      return { code: "FOREMAN_RETRY_INTENT_STALE", error: "此轮使用原审批或目标任务身份，请从原业务入口重新发起" };
    }
    return;
  }
  if (!context || context.business_status !== "active" || context.archived_unit === "archived"
    || !unfinished.has(context.unit_status)) return inactive;
  const waitingAction = Number(context.requires_action) && context.fault_attempt == null;
  if (!["failed", "running", "queued"].includes(context.run_status)
    && !(context.run_status === "paused" && waitingAction)) return inactive;
  if (context.signal_inbox !== inboxId || (context.action_inbox && context.action_inbox !== inboxId)
    || (context.waiting_inbox && context.waiting_inbox !== inboxId) || context.newer_action) return replaced;
  if (!["cancelled", "queued", "acknowledged"].includes(context.signal_status)) return inactive;
  if (context.fault_attempt != null && (Number(context.fault_attempt) !== Number(context.unit_attempt)
    || !["open", "waiting_human", "cancelled"].includes(context.fault_status ?? ""))) return inactive;
  if (Number(context.requires_action)) {
    if (!["cancelled", "open", "waiting_human", "failed"].includes(context.action_status ?? "")) return inactive;
    const capability = context.signal_kind === "permission_request" && context.unit_error === "SANDBOX_GRANT_UNSUPPORTED";
    if (waitingAction && (context.unit_status !== "waiting_resources"
      || (context.unit_error !== "waiting-foreman-action" && !capability) || !context.action_inbox || context.waiting_inbox !== inboxId)) return inactive;
  }
}

export const cancelInboxCards = `UPDATE human_action_cards SET status='cancelled',claim_token=NULL,claim_expires_at=NULL,
  claimed_by=NULL,updated_at=? WHERE status IN ('open','claimed') AND (
    (kind IN ('foreman_question','foreman_unavailable','foreman_failed') AND source_ref=?) OR
    (kind='capability_resolution' AND source_ref IN (
      SELECT u.id FROM unit_runs u JOIN operator_foreman_signals s ON s.unit_run_id=u.id AND s.run_id=u.run_id
      WHERE s.foreman_inbox_id=? AND u.waiting_foreman_id=s.foreman_inbox_id AND s.kind='permission_request'
        AND u.status='waiting_resources' AND u.error='SANDBOX_GRANT_UNSUPPORTED'
        AND (s.attempt IS NULL OR s.attempt=u.attempt) AND s.status IN ('queued','acknowledged'))))`;

// A failed/no-change disposition belongs to the cancelled inbox. Never discard a successful business receipt.
export const clearCancelledDisposition = "DELETE FROM action_receipts WHERE action_id=? AND outcome IN ('failed','no_change')";
export const retryCancelledSignal = "UPDATE operator_foreman_signals SET foreman_inbox_id=?,status='queued',updated_at=? WHERE id=? AND foreman_inbox_id=? AND status IN ('cancelled','queued','acknowledged')";
export const retryCancelledAction = "UPDATE action_requests SET foreman_inbox_id=?,status='open',updated_at=? WHERE source='operator_signal' AND source_id=? AND foreman_inbox_id=? AND status IN ('cancelled','open','waiting_human','failed')";
export const retryCancelledFault = "UPDATE operator_faults SET status='open',updated_at=? WHERE signal_id=? AND status IN ('cancelled','open','waiting_human')";
export const retryCancelledWait = `UPDATE unit_runs SET waiting_foreman_id=?,
  error=CASE WHEN error='SANDBOX_GRANT_UNSUPPORTED' THEN 'waiting-foreman-action' ELSE error END
  WHERE id=? AND status='waiting_resources' AND waiting_foreman_id=?`;

export function retryCancelledInput(message: TalkMessage, inboxId: string) {
  const { inbox_id: _inbox, turn_id: _turn, ...metadata } = message.metadata;
  return { body: message.body, role: message.role, metadata: { ...metadata, previous_inbox_id: inboxId } };
}

export function readCancelledCursor(value: string | null): CancelledCursor | null | undefined {
  if (value === null) return;
  if (!/^[a-z0-9_-]{1,512}$/i.test(value)) return null;
  try {
    const [at, id] = JSON.parse(Buffer.from(value, "base64url").toString("utf8"));
    if (typeof at === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(at)
      && typeof id === "string" && /^[a-z0-9_.:-]{1,191}$/i.test(id)) return { at, id };
  } catch { /* Invalid client cursor. */ }
  return null;
}

export async function cancelledRetryInfo(db: Database, inboxId: string, message: TalkMessage,
  wasRetried: (id: string) => boolean | Promise<boolean>, mayRetry: boolean, patrolEnabled: boolean) {
  const signal = cancelledRetrySignal(message);
  const run = foremanResultRun(message.metadata);
  const context = signal && await db.query<CancelledRetrySource>(cancelledRetryContext)
    .get(signal.signalId, signal.runId, signal.unitRunId, signal.systemId);
  const failure = !mayRetry ? { error: "当前凭据没有厂长重试权限" }
    : !patrolEnabled && message.role === "system" && isForemanPatrolKind(message.metadata.kind) ? patrolTurnPaused
    : await wasRetried(inboxId) ? { error: "已重新提交" }
    : cancelledRetryFailure(inboxId, message, context, run && await db.query<RetryResultContext>(retryResultContext).get(run.id));
  return failure ? { retryAvailable: false, retryReason: failure.error }
    : { retryAvailable: true, retryPath: "/api/web/foreman/cancelled/" + encodeURIComponent(inboxId) + "/retry" };
}

export async function cancelledForemanPage(db: Database, now: Date, limit: number, cursor: CancelledCursor | undefined,
  visible: (message: TalkMessage) => boolean | Promise<boolean>,
  readTurn: (id: string) => ForemanEnvelope | undefined | Promise<ForemanEnvelope | undefined>,
  wasRetried: (id: string) => boolean | Promise<boolean>, mayRetry: boolean, patrolEnabled = true) {
  const after = new Date(now.getTime() - 86_400_000).toISOString();
  const count = Number.isSafeInteger(limit) ? Math.max(1, Math.min(100, limit)) : 30;
  const rows: Array<{ row: CancelledRow; message: TalkMessage; turn: ForemanEnvelope }> = [];
  let position = cursor;
  const batchSize = Math.max(50, count + 1);
  while (rows.length <= count) {
    const batch = await db.query<CancelledRow>(`SELECT id,message_id,completed_at AS at FROM foreman_outbox
      WHERE status='cancelled' AND completed_at>=? AND completed_at<=?
      ${position ? "AND (completed_at<? OR (completed_at=? AND id<?))" : ""}
      ORDER BY completed_at DESC,id DESC LIMIT ?`).all(
      after, now.toISOString(), ...(position ? [position.at, position.at, position.id] : []), batchSize);
    for (const row of batch) {
      const message = cancelledSource(await db.query<CancelledSourceRow>(cancelledForemanMessage).get(row.message_id));
      if (!message || !await visible(message)) continue;
      const turn = await readTurn(row.id);
      if (turn?.status !== "cancelled") continue;
      rows.push({ row, message, turn });
      if (rows.length > count) break;
    }
    if (batch.length < batchSize) break;
    position = batch.at(-1);
  }
  const page = rows.slice(0, count);
  const messages = await projectForemanTalkSources(db, page.map(({ message }) => message));
  const items = await Promise.all(page.map(async ({ row, turn }, index) => {
    const message = messages[index];
    const { text: _text, ...state } = turn;
    return { foremanTurn: { ...state, cancellable: false }, message,
      ...await cancelledRetryInfo(db, row.id, message, wasRetried, mayRetry, patrolEnabled) };
  }));
  const last = page.at(-1)?.row;
  return { items, nextCursor: rows.length > count && last ? Buffer.from(JSON.stringify([last.at, last.id])).toString("base64url") : null };
}
