import type { PlatformSettingsPatch } from "./platform-settings";
import { defaultPlatformSettings } from "./platform-settings";

export const experienceReviewStateKey = "operator_experience_review";
export const pendingExperienceReview = "SELECT MIN(review_pending_at) AS first_change FROM operator_skill_heads WHERE review_pending_at IS NOT NULL";
export const consumeExperienceChanges = "UPDATE operator_skill_heads SET review_pending_at=NULL WHERE review_pending_at IS NOT NULL AND review_pending_at<=?";

export const experienceReviewMessage = {
  role: "system",
  body: "Operator 经验有更新，请巡检。",
  metadata: { kind: "operator_experience_review", title: "Operator 经验巡检" },
};

export function experienceReviewDue(firstChange: string | null, lastReview: unknown, now: string, settings?: PlatformSettingsPatch) {
  if (!firstChange) return false;
  const interval = settings?.autonomy?.experienceReviewIntervalHours ?? defaultPlatformSettings().autonomy.experienceReviewIntervalHours;
  return (Date.parse(now) - Date.parse(typeof lastReview === "string" ? lastReview : firstChange)) / 3_600_000 >= interval;
}
