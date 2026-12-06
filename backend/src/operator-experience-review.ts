import { createHash } from "node:crypto";
import type { PlatformSettingsPatch } from "./platform-settings";
import { defaultPlatformSettings } from "./platform-settings";

export const experienceReviewStateKey = "operator_experience_review";
export const pendingExperienceReview = "SELECT MIN(review_pending_at) AS first_change FROM operator_skill_heads WHERE review_pending_at IS NOT NULL";
export const consumeExperienceChanges = "UPDATE operator_skill_heads SET review_pending_at=NULL WHERE review_pending_at IS NOT NULL AND review_pending_at<=?";
export const activeForemanPatrol = "SELECT id FROM foreman_outbox WHERE id=? AND status IN ('queued','claimed')";
export const queuedSystemTurns = `SELECT inbox.id,message.metadata FROM foreman_outbox inbox
  JOIN business_talk_messages message ON message.id=inbox.message_id
  WHERE inbox.status='queued' AND message.role='system'`;
export const patrolTurnPaused = { code: "FOREMAN_PATROL_PAUSED", error: "请先在计划任务中开启厂长巡检" };
export const foremanPatrolCancelledEvent = "foreman.patrol.cancelled";
export const foremanPatrolScheduledEvent = "foreman.patrol.scheduled";
export const foremanPatrolSkippedEvent = "foreman.patrol.skipped";
export const foremanPatrolSchema = `
  CREATE TABLE IF NOT EXISTS foreman_patrol_cancellations (
    scheduled_ms BIGINT PRIMARY KEY,
    cancelled_at VARCHAR(64) NOT NULL
  );`;
export const patrolCancellation = "SELECT scheduled_ms,cancelled_at FROM foreman_patrol_cancellations WHERE scheduled_ms=?";
export const upcomingPatrolCancellations = "SELECT scheduled_ms FROM foreman_patrol_cancellations WHERE scheduled_ms>=?";
export const insertPatrolCancellation = "INSERT INTO foreman_patrol_cancellations(scheduled_ms,cancelled_at) VALUES (?,?)";

export const foremanPatrolWork = `
  SELECT MAX(seq) AS event_seq FROM business_events
  WHERE seq>? AND type IN (
    'business-run.created','business-run.completed','business-run.failed','business-run.retried',
    'machine.run.completed','machine.run.failed','machine.run.waiting_foreman',
    'operator.run.completed','operator.run.failed','operator.run.blocked','operator.run.waiting_foreman','operator.run.waiting_resources',
    'operator.configuration.checked','operator.fault.external_woke',
    'artifact.created','business.improvement.created','business.graph.published','business-system.graph.updated'
  )`;

export type ForemanPatrolOccurrence = { id: string; scheduledAt: string };
type SkippedExperienceReview = ForemanPatrolOccurrence & { skippedAt: string };
type PatrolSchedule = { anchor: number; checkedThrough: number; lastEventSeq: number };
export type PatrolCancellationRow = { scheduled_ms: number; cancelled_at: string };

function validTime(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && Number.isFinite(new Date(value).getTime());
}

export function patrolInterval(settings?: PlatformSettingsPatch): number {
  return (settings?.autonomy?.experienceReviewIntervalHours ?? defaultPlatformSettings().autonomy.experienceReviewIntervalHours) * 3_600_000;
}

export function foremanPatrolEnabled(settings?: PlatformSettingsPatch): boolean {
  return settings?.autonomy?.foremanPatrolEnabled !== false;
}

export function isForemanPatrolKind(kind: unknown): boolean {
  return kind === "foreman_patrol" || kind === "operator_experience_review";
}

export function readPatrolSchedule(state: Record<string, unknown>): PatrolSchedule | undefined {
  const { anchor, checkedThrough, lastEventSeq } = state;
  if (validTime(anchor) && validTime(checkedThrough) && typeof lastEventSeq === "number" && Number.isSafeInteger(lastEventSeq)) {
    return { anchor, checkedThrough, lastEventSeq };
  }
}

export function initialPatrolSchedule(state: Record<string, unknown>, now: number, firstChange?: string | null): PatrolSchedule {
  const lastReview = typeof state.lastReview === "string" ? Date.parse(state.lastReview) : NaN;
  const skip = lastSkippedExperienceReview(state.lastSkip);
  const anchor = Math.max(Number.isFinite(lastReview) ? lastReview : firstChange ? Date.parse(firstChange) : now,
    skip ? Math.max(Date.parse(skip.scheduledAt), Date.parse(skip.skippedAt)) : -Infinity);
  const start = validTime(anchor) ? anchor : now;
  return { anchor: start, checkedThrough: start, lastEventSeq: 0 };
}

export function patrolOccurrence(ms: number): ForemanPatrolOccurrence {
  return { id: String(ms), scheduledAt: new Date(ms).toISOString() };
}

export function parsePatrolOccurrenceId(id: string): number | undefined {
  if (!/^-?\d{1,16}$/.test(id)) return;
  const ms = Number(id);
  if (validTime(ms) && id === String(ms)) return ms;
}

export function duePatrol(schedule: PatrolSchedule, interval: number, now: number): number | undefined {
  const due = schedule.anchor + Math.floor((now - schedule.anchor) / interval) * interval;
  if (validTime(due) && due > schedule.checkedThrough) return due;
}

export function futurePatrolStart(schedule: PatrolSchedule, interval: number, now: number): number {
  return duePatrol(schedule, interval, now) ??
    schedule.anchor + (Math.floor((Math.max(now, schedule.checkedThrough) - schedule.anchor) / interval) + 1) * interval;
}

export function scheduledPatrols(start: number, interval: number, limit: number, cancellations: readonly { scheduled_ms: number }[]): ForemanPatrolOccurrence[] {
  const cancelledTimes = new Set(cancellations.map(item => Number(item.scheduled_ms)));
  const items: ForemanPatrolOccurrence[] = [];
  for (let ms = start; items.length < limit && validTime(ms); ms += interval) {
    if (!cancelledTimes.has(ms)) items.push(patrolOccurrence(ms));
  }
  return items;
}

export function cancellablePatrolId(id: string, schedule: PatrolSchedule, interval: number, now: number,
  legacy: ForemanPatrolOccurrence | undefined): number | undefined {
  const ms = legacy?.id === id ? Date.parse(legacy.scheduledAt) : parsePatrolOccurrenceId(id);
  if (ms !== undefined && ms >= futurePatrolStart(schedule, interval, now) && (ms - schedule.anchor) % interval === 0) return ms;
}

export function patrolCancellationReceipt(row: PatrolCancellationRow) {
  return { ...patrolOccurrence(Number(row.scheduled_ms)), cancelledAt: row.cancelled_at };
}

export function foremanPatrolMessage(scheduledMs: number, previous: Record<string, unknown>) {
  const last = typeof previous.lastReview === "string" && Number.isFinite(Date.parse(previous.lastReview)) ? previous.lastReview : undefined;
  return {
    role: "system",
    body: [
      "请巡检工厂。依据业务运行、未处理故障、产物验收和工位变化的实际记录，自行确定本轮要检查和处理的事项。",
      ...(last ? [`上次巡检发起于 ${last}。`] : []),
      "按本轮权限处理并核实结果。可独立验证的重复工位流程可考虑用 Bun 脚本替代。发现值得复用的经验时自行保存。",
    ].join(" "),
    metadata: { kind: "foreman_patrol", title: "厂长巡检", scheduled_at: new Date(scheduledMs).toISOString(),
      previous_patrol_at: previous.lastReview, previous_patrol_event_seq: previous.lastEventSeq },
  };
}

export function lastSkippedExperienceReview(value: unknown): SkippedExperienceReview | undefined {
  if (!value || typeof value !== "object") return;
  const { id, scheduledAt, skippedAt } = value as Record<string, unknown>;
  if (typeof id === "string" && typeof scheduledAt === "string" && typeof skippedAt === "string"
    && Number.isFinite(Date.parse(scheduledAt)) && Number.isFinite(Date.parse(skippedAt))) {
    return { id, scheduledAt, skippedAt };
  }
}

export function legacyExperienceReviewOccurrence(firstChange: string, state: Record<string, unknown>, settings?: PlatformSettingsPatch): ForemanPatrolOccurrence | undefined {
  const firstChangeAt = Date.parse(firstChange);
  const lastReviewAt = typeof state.lastReview === "string" ? Date.parse(state.lastReview) : NaN;
  const skipped = lastSkippedExperienceReview(state.lastSkip);
  const skipAnchor = skipped ? Math.max(Date.parse(skipped.scheduledAt), Date.parse(skipped.skippedAt)) : -Infinity;
  const anchor = Math.max(Number.isFinite(lastReviewAt) ? lastReviewAt : firstChangeAt, skipAnchor);
  const intervalHours = settings?.autonomy?.experienceReviewIntervalHours ?? defaultPlatformSettings().autonomy.experienceReviewIntervalHours;
  const date = new Date(Math.max(firstChangeAt, anchor + intervalHours * 3_600_000));
  if (!Number.isFinite(date.getTime())) return;
  const scheduledAt = date.toISOString();
  const id = createHash("sha256").update(JSON.stringify([scheduledAt, firstChange, state.lastReview, skipped?.id])).digest("hex");
  return { id, scheduledAt };
}
