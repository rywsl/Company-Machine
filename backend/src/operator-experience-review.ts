import { createHash } from "node:crypto";
import type { PlatformSettingsPatch } from "./platform-settings";
import { defaultPlatformSettings } from "./platform-settings";

export const experienceReviewStateKey = "operator_experience_review";
export const pendingExperienceReview = "SELECT MIN(review_pending_at) AS first_change FROM operator_skill_heads WHERE review_pending_at IS NOT NULL";
export const consumeExperienceChanges = "UPDATE operator_skill_heads SET review_pending_at=NULL WHERE review_pending_at IS NOT NULL AND review_pending_at<=?";
export const activeExperienceReview = "SELECT id FROM foreman_outbox WHERE id=? AND status IN ('queued','claimed')";
export const experienceReviewSkippedEvent = "operator.experience_review.skipped";

export const experienceReviewMessage = {
  role: "system",
  body: "Operator 经验有更新，请巡检。",
  metadata: { kind: "operator_experience_review", title: "Operator 经验巡检" },
};

export type ExperienceReviewOccurrence = { id: string; scheduledAt: string };
type SkippedExperienceReview = ExperienceReviewOccurrence & { skippedAt: string };

export function lastSkippedExperienceReview(value: unknown): SkippedExperienceReview | undefined {
  if (!value || typeof value !== "object") return;
  const { id, scheduledAt, skippedAt } = value as Record<string, unknown>;
  if (typeof id === "string" && typeof scheduledAt === "string" && typeof skippedAt === "string"
    && Number.isFinite(Date.parse(scheduledAt)) && Number.isFinite(Date.parse(skippedAt))) {
    return { id, scheduledAt, skippedAt };
  }
}

export function experienceReviewOccurrence(firstChange: string, state: Record<string, unknown>, settings?: PlatformSettingsPatch): ExperienceReviewOccurrence | undefined {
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
