import type { Event } from "./models";

export const webLogCategories = ["all", "run", "foreman", "security", "exception"] as const;
export type WebLogCategory = typeof webLogCategories[number];

export function isWebLogCategory(category: string): category is WebLogCategory {
  return webLogCategories.some((value) => value === category);
}

export function isExceptionEvent(event: Event): boolean {
  const data = event.data && typeof event.data === "object" ? event.data as Record<string, unknown> : {};
  const failed = /^(failed|error|crashed|blocked|timed_out)$/i;
  return /(?:^|[._-])(failed|failure|error|crashed|blocked|denied|timeout|missing|conflict)$/i.test(event.type)
    || failed.test(String(data.status)) || failed.test(String(data.state))
    || data.severity === "error" || data.severity === "blocking"
    || (typeof data.exitCode === "number" && data.exitCode !== 0);
}

export function webLogCategoryMatches(event: Event, category: WebLogCategory): boolean {
  if (category === "all") return true;
  if (category === "exception") return isExceptionEvent(event);
  const kind = event.type.toLowerCase();
  if (category === "run") return kind.includes("run") || kind.includes("machine") || kind.includes("operator") || kind.includes("artifact");
  if (category === "foreman") return kind.includes("foreman") || kind.includes("talk") || kind.includes("improvement");
  return kind.includes("secret") || kind.includes("constitution") || kind.includes("human-action") || kind.includes("ingress");
}
