import { publicFaultExternalWait, scheduledFaultExternalWaits, type FaultExternalWait } from "./operator-faults";
import { sanitizePortableText } from "./portable-sanitizer";
import { buildInClause } from "./sql";
import type { AsyncStateDatabase, StateDatabase } from "./state-database";

export const scheduledTasksPath = "/api/web/settings/scheduled-tasks";
export const skipExperienceReviewPath = scheduledTasksPath + "/experience-review/skip";
export const invalidExperienceReview = { code: "EXPERIENCE_REVIEW_INVALID", message: "请选择计划任务中的巡检" };
export const experienceReviewNotSkippable = { code: "EXPERIENCE_REVIEW_NOT_SKIPPABLE", message: "这次巡检已变化，请刷新计划任务" };
export const scheduledTaskAccessDenied = { code: "FORBIDDEN_ROLE", message: "当前身份没有此计划任务操作的权限" };

export function experienceReviewOccurrenceId(input: Record<string, unknown>): string | undefined {
  return typeof input.id === "string" && /^[a-zA-Z0-9_.:@-]{1,192}$/.test(input.id) ? input.id : undefined;
}

type Principal = {
  role: "admin" | "foreman" | "operator" | "viewer";
  scoped: boolean;
  businessSystems?: ReadonlySet<string>;
  projects?: ReadonlySet<string>;
};
type ScheduledFaultWaitRow = {
  payload: string;
  inbox_id: string;
  system_id: string;
  system_name: string;
  run_id: string;
  unit_run_id: string;
  unit_name: string;
  attempt: number;
};
type ExperienceReview = { id: string; scheduledAt: string };

function faultFollowup(row: ScheduledFaultWaitRow, cancellable: boolean) {
  let wait: FaultExternalWait | undefined;
  try { wait = JSON.parse(row.payload)?.externalWait; } catch { return; }
  if (!wait || wait.inboxId !== row.inbox_id || typeof wait.wakeAt !== "string"
    || !Number.isFinite(Date.parse(wait.wakeAt)) || typeof wait.dependency !== "string") return;
  const projected = publicFaultExternalWait(wait);
  if (projected?.status !== "pending") return;
  return {
    kind: "fault_followup" as const,
    id: projected.waitId,
    scheduledAt: projected.wakeAt,
    systemId: row.system_id,
    systemName: sanitizePortableText(row.system_name),
    runId: row.run_id,
    unitRunId: row.unit_run_id,
    unitName: sanitizePortableText(row.unit_name),
    attempt: Number(row.attempt),
    dependency: sanitizePortableText(projected.dependency),
    wakeOnEvidenceChange: projected.wakeOnEvidenceChange === true,
    cancellable,
  };
}

export function readScheduledTasks(database: StateDatabase, principal: Principal, experienceReview?: ExperienceReview): ReturnType<typeof scheduledTaskList>;
export function readScheduledTasks(database: AsyncStateDatabase, principal: Principal, experienceReview?: ExperienceReview): Promise<ReturnType<typeof scheduledTaskList>>;
export function readScheduledTasks(database: StateDatabase | AsyncStateDatabase, principal: Principal, experienceReview?: ExperienceReview) {
  const { role, scoped, businessSystems, projects } = principal;
  const params: unknown[] = ['%"externalWait"%'];
  let sql = scheduledFaultExternalWaits;
  if (scoped && role !== "admin" && !businessSystems?.has("*")) {
    const systemFilter = buildInClause([...(businessSystems ?? [])]);
    const projectFilter = buildInClause([...(projects ?? [])]);
    const projectIds = projects?.has("*") ? "" : ` AND project.id IN (${projectFilter.sql})`;
    sql += ` AND (run.business_system_id IN (${systemFilter.sql}) OR EXISTS (
      SELECT 1 FROM projects project WHERE project.id=definition.project_id
      AND project.business_system_id=run.business_system_id${projectIds}
    ))`;
    params.push(...systemFilter.params, ...(projects?.has("*") ? [] : projectFilter.params));
  }
  const rows = database.query<ScheduledFaultWaitRow>(sql).all(...params);
  const project = (data: ScheduledFaultWaitRow[]) => scheduledTaskList(data, role === "admin" || role === "foreman",
    role === "admin" ? experienceReview : undefined);
  return Array.isArray(rows) ? project(rows) : rows.then(project);
}

function scheduledTaskList(rows: ScheduledFaultWaitRow[], cancellable: boolean, review?: ExperienceReview) {
  const items = rows.flatMap(row => faultFollowup(row, cancellable) ?? []);
  const tasks = review ? [...items, { ...review, kind: "experience_review" as const, cancellable: true }] : items;
  return { items: tasks.sort((a, b) => Date.parse(a.scheduledAt) - Date.parse(b.scheduledAt) || a.id.localeCompare(b.id)) };
}
