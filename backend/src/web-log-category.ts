type LogEvent = { type: string; data?: unknown };

export const webLogCategories = ["all", "run", "foreman", "review", "security", "exception"] as const;
export type WebLogCategory = typeof webLogCategories[number];

export function isWebLogCategory(category: string): category is WebLogCategory {
  return webLogCategories.some((value) => value === category);
}

export function isExceptionEvent(event: LogEvent): boolean {
  const data = event.data && typeof event.data === "object" ? event.data as Record<string, unknown> : {};
  const failed = /^(failed|error|crashed|blocked|timed_out)$/i;
  return /(?:^|[._-])(failed|failure|error|crashed|blocked|denied|timeout|missing|conflict)$/i.test(event.type)
    || failed.test(String(data.status)) || failed.test(String(data.state))
    || data.severity === "error" || data.severity === "blocking"
    || (typeof data.exitCode === "number" && data.exitCode !== 0);
}

const faultReviewTitles = {
  scheduled: "登记定时复查",
  deadline: "到期唤醒复查",
  evidence_changed: "证据变化唤醒复查",
  woken: "唤醒复查",
  cancelled: "取消定时复查",
  requeued: "重新派发故障信号",
} as const;

export function faultReviewEvent(event: LogEvent) {
  const data = event.data && typeof event.data === "object" ? event.data as Record<string, unknown> : {};
  let kind: keyof typeof faultReviewTitles;
  switch (event.type) {
    case "operator.fault.external_wait": kind = "scheduled"; break;
    case "operator.fault.external_woke":
      kind = data.wakeReason === "deadline" || data.wakeReason === "evidence_changed" ? data.wakeReason : "woken";
      break;
    case "operator.fault.external_wait_cancelled": kind = "cancelled"; break;
    case "operator.signal.recovered":
      if (data.source !== "operator-binding-fault") return;
      kind = "requeued";
      break;
    default: return;
  }
  return { kind, title: faultReviewTitles[kind] };
}

export function faultReviewLocation(event: Pick<LogEvent, "data">) {
  const data = event.data && typeof event.data === "object" ? event.data as Record<string, unknown> : {};
  const runId = data.runId ?? data.run_id;
  const unitRunId = data.unitRunId ?? data.unit_run_id;
  return {
    runId: typeof runId === "string" ? runId : undefined,
    unitRunId: typeof unitRunId === "string" ? unitRunId : undefined,
  };
}

export type FaultReviewScope = { system_id: string; project_id: string | null };
export const selectFaultReviewScope = `SELECT run.business_system_id AS system_id, definition.project_id
  FROM unit_runs unit JOIN business_runs run ON run.id=unit.run_id
  JOIN business_units definition ON definition.id=unit.unit_id AND definition.business_system_id=run.business_system_id
  WHERE run.id=? AND unit.id=?`;

export function webLogCategoryMatches(event: LogEvent, category: WebLogCategory): boolean {
  if (category === "all") return true;
  const review = Boolean(faultReviewEvent(event));
  if (review || category === "review") return review && category === "review";
  if (category === "exception") return isExceptionEvent(event);
  const kind = event.type.toLowerCase();
  if (category === "run") return kind.includes("run") || kind.includes("machine") || kind.includes("operator") || kind.includes("artifact");
  if (category === "foreman") return kind.includes("foreman") || kind.includes("talk") || kind.includes("improvement");
  return kind.includes("secret") || kind.includes("constitution") || kind.includes("human-action") || kind.includes("ingress");
}
