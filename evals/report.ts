import type { runStep } from "./runners/harness";
import type { Scenario } from "./scenarios";
import type { PlatformLocale } from "../backend/src/platform-settings";
export type Observation = Awaited<ReturnType<typeof runStep>>;
export type Sample = {
  id: string; level: Scenario["level"]; locale: PlatformLocale; iteration: number; variant: "current" | "base";
  status: "pass" | "fail" | "unavailable"; targets: string[]; steps: Observation[];
  digest: string; fixture: string; message?: string;
};
export function summarize(rows: Sample[]) {
  const steps = rows.flatMap(row => row.steps);
  const attempted = steps.filter(s => !s.error);
  const decisions = attempted.filter(s => s.grade.firstDecision !== null);
  const sum = (numbers: number[]) => numbers.reduce((a,b) => a+b, 0);
  const tokens = steps.map(s => s.usage?.totalTokens);
  const costs = steps.map(s => s.usage?.cost);
  const currencies = new Set(steps.map(s => s.usage?.currency));
  const stats = (samples: Sample[]) => ({
    total: samples.length, pass: samples.filter(row => row.status === "pass").length,
    fail: samples.filter(row => row.status === "fail").length,
    unavailable: samples.filter(row => row.status === "unavailable").length,
  });
  const unique = (fn: (row: Sample) => string) => [...new Set(rows.map(fn))];
  const group = (fn: (row: Sample) => string) => Object.fromEntries(unique(fn).map(k => [k, stats(rows.filter(r => fn(r) === k))]));
  return { ...stats(rows), locales: group(row => row.locale), levels: group(row => row.level),
    roles: group(row => row.id.split(".")[0]),
    cleanupWarnings: steps.flatMap(s => s.cleanupWarning ? [s.cleanupWarning] : []),
    advance: {
      sessions: steps.length, firstDecisions: decisions.length, firstCorrect: decisions.filter(s => s.grade.firstDecision).length,
      passedWithoutRejection: attempted.filter(s => s.passed && s.grade.autonomous).length,
      rejectedCalls: sum(steps.map(s => s.grade.rejected)), nativeTools: sum(steps.map(s => s.toolCount)),
      nativeErrors: sum(steps.map(s => s.toolErrors)), mailbox: sum(steps.map(s => s.trace.length)),
      humanRequests: sum(steps.map(s => s.grade.humanRequests)), scriptStarts: sum(steps.map(s => s.grade.starts)),
      reused: attempted.filter(s => s.grade.reused).length,
      programs: attempted.filter(s => !!s.execution).length, verifiedPrograms: attempted.filter(s => s.execution?.passed).length,
      sessionMs: sum(steps.map(s => s.elapsedMs)),
      // ACP context occupancy is not a cumulative billable token count.
      reportedTokens: tokens.length && tokens.every(t => typeof t === "number") ? sum(tokens as number[]) : null,
      billedCost: costs.length && costs.every(t => typeof t === "number") && currencies.size === 1 && steps[0].usage?.currency
        ? { amount: sum(costs as number[]), currency: steps[0].usage.currency } : null,
      platformHandoffs: steps.filter(s => !!s.platformHandoff).length,
    }, failures: rows.filter(r => r.status !== "pass").map(r => ({
      id: r.id, locale: r.locale, iteration: r.iteration, status: r.status, targets: r.targets, error: r.message,
      checks: r.steps.flatMap(s => [s.error, ...[...s.grade.checks, ...s.execution?.checks ?? []].filter(c => !c.passed).map(c => c.name)].filter(Boolean)),
    })) };
}

export function compareResults(rows: Sample[]) {
  const key = (r: Sample) => [r.id, r.locale, r.iteration, r.fixture].join("/");
  const prior = new Map(rows.filter(row => row.variant === "base").map(row => [key(row), row]));
  return rows.filter(r => r.variant === "current").map(r => {
    const base = prior.get(key(r));
    const delta = !base || base.status === "unavailable" || r.status === "unavailable" ? "unavailable"
      : base.status === r.status ? "same" : r.status === "pass" ? "improved" : "regressed";
    return { id: r.id, locale: r.locale, iteration: r.iteration, base: base?.status, current: r.status, delta };
  });
}
