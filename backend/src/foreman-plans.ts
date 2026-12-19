import { createHash } from "node:crypto";
import type { HumanActionCard } from "./human-action-cards";

export interface ForemanPlanEntry {
  content: string;
  priority: string;
  status: string;
}

export type ForemanDecisionStatus = "pending" | "confirmed" | "superseded";

export interface ForemanDecision {
  scopeKey: string;
  decisionKey: string;
  value?: unknown;
  sourceTurnId?: string;
  confirmedAt?: string;
  status: ForemanDecisionStatus;
}

export interface ForemanPlan {
  inboxId: string;
  executionInboxId?: string;
  version: number;
  body: string;
  entries: ForemanPlanEntry[];
  status: "draft" | "ready" | "withdrawn" | "executing";
  nativeReview: boolean;
}

export type ForemanPlanPatch = Pick<ForemanPlan, "body" | "entries" | "nativeReview"> & { status: "draft" | "ready" | "withdrawn" };

export const foremanPlanModeKey = "foreman.chat.plan-mode";
export const foremanPlansSchema = `
  CREATE TABLE IF NOT EXISTS foreman_plans (
    id VARCHAR(128) PRIMARY KEY, scope_key VARCHAR(64) NOT NULL, version INTEGER NOT NULL,
    body TEXT NOT NULL, entries TEXT NOT NULL, status VARCHAR(16) NOT NULL,
    review_token VARCHAR(128), execution_id VARCHAR(128)
  );
  CREATE INDEX IF NOT EXISTS foreman_plan_reviews ON foreman_plans(scope_key, review_token);
  CREATE INDEX IF NOT EXISTS foreman_plan_executions ON foreman_plans(execution_id);
  CREATE TABLE IF NOT EXISTS foreman_decisions (
    scope_key VARCHAR(64) NOT NULL, decision_key VARCHAR(256) NOT NULL, value TEXT,
    source_turn_id VARCHAR(128), confirmed_at TEXT, status VARCHAR(16) NOT NULL,
    PRIMARY KEY(scope_key, decision_key)
  );
  CREATE INDEX IF NOT EXISTS foreman_decision_scope ON foreman_decisions(scope_key, status, decision_key);`;

export interface ForemanPlanRow {
  id: string; version: number; body: string; entries: string; status: ForemanPlan["status"];
  review_token: string | null; execution_id: string | null;
}

export const planOwnerQuery = `SELECT t.claim_token,t.status,t.business_reason,t.queue_seq,m.metadata
  FROM foreman_outbox t JOIN business_talk_messages m ON t.message_id=m.id WHERE t.id=?`;

// Once paused or reclaimed, the original turn resumes from the approved plan
// directly. Its former native reviewer must no longer trigger a handoff.
export const clearNativeReview = `UPDATE foreman_plans SET review_token=NULL
  WHERE id=? AND execution_id=? AND status='executing' AND review_token IS NOT NULL`;

export function foremanPlanScope(metadata: Record<string, unknown>): string {
  return createHash("sha256").update(JSON.stringify([metadata.business_system_id ?? null, metadata.project_id ?? null])).digest("hex");
}

export function foremanQuestionScope(card: HumanActionCard): string {
  return foremanPlanScope({ business_system_id: card.businessSystemId, project_id: card.projectId });
}

export function parseForemanDecision(value: string): unknown {
  try { return JSON.parse(value); }
  catch { return undefined; }
}

export function foremanDecisionContext(decisions: readonly ForemanDecision[]) {
  return {
    confirmedDecisions: decisions.filter((item) => item.status === "confirmed").map((item) => ({ decisionKey: item.decisionKey, value: item.value, sourceTurnId: item.sourceTurnId, confirmedAt: item.confirmedAt })),
    pendingDecisions: decisions.filter((item) => item.status === "pending").map((item) => ({ decisionKey: item.decisionKey, value: item.value, sourceTurnId: item.sourceTurnId })),
  };
}

export function projectForemanPlan(row: ForemanPlanRow): ForemanPlan {
  return { inboxId: row.id, version: Number(row.version), body: row.body, entries: JSON.parse(row.entries),
    status: row.status, nativeReview: row.status === "ready" && Boolean(row.review_token),
    ...(row.execution_id ? { executionInboxId: row.execution_id } : {}) };
}

export function nextForemanPlan(inboxId: string, old: ForemanPlan | undefined, patch: ForemanPlanPatch): ForemanPlan {
  if (old?.status === "executing") return old;
  const withdrawalChanged = (old?.status === "withdrawn") !== (patch.status === "withdrawn");
  const version = old ? old.version + Number(withdrawalChanged || old.status === "ready" && old.body !== patch.body) : 1;
  return { inboxId, version, ...patch };
}

export function planExecutionInput(plan: ForemanPlan, original: Record<string, unknown>) {
  const metadata: Record<string, unknown> = { foreman_mode: "default", foreman_plan_source: plan.inboxId, foreman_plan_version: plan.version };
  for (const key of ["business_system_id", "project_id", "references", "run_id", "unit_run_id", "foreman_session_id"]) {
    if (original[key] !== undefined) metadata[key] = original[key];
  }
  const body = plan.body || plan.entries.map((step, i) => `${i + 1}. ${step.content}`).join("\n");
  return { role: "user", body: "执行以下已确认的计划。\n\n" + body, metadata };
}
