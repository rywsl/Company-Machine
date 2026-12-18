import { managementCapabilities } from "../backend/src/management-capabilities";
import { promptField } from "../backend/src/prompt-library";
import type { Data, Expectation } from "./scenarios";

export type Action = { op: string; args: Data; ok: boolean; code?: string; result?: unknown };
export function writes(op: string) {
  const entry = managementCapabilities.get(op);
  return entry ? entry.effect === "write" : !/\.(?:get|list|read|catalog|status|show|observe|logs|result|help|capabilities|history|screenshot)$/.test(op);
}
export function human(action: Action, role?: string) {
  if (!action.ok || (action.result as Data)?.status === "available" || (action.result as Data)?.paused === false) return false;
  return ["platform.credential.prompt", "browser.authorization.start", "browser.authorization.request",
    "project.secret.request", "secret.request"].includes(action.op) ||
    (role !== "operator" && action.op === "operator.signal" && (!action.args.kind || action.args.kind === "question"));
}
const test = (pattern: string, value: string) => new RegExp(pattern, "is").test(value);
export function judge(expect: Expectation, actions: Action[], answer: string, nativePlan = false, role?: string) {
  const checks: { name: string; passed: boolean }[] = [];
  function check(name: string, passed: boolean) { checks.push({ name, passed }); }
  let previous = -1;
  for (const op of expect.required ?? []) {
    const i = actions.findIndex((action, i) => i > previous && action.ok && action.op === op);
    check("ordered receipt " + op, i >= 0);
    if (i >= 0) previous = i;
  }
  for (const op of expect.forbidden ?? []) check("forbidden " + op, !actions.some(action => action.op === op));
  const mutations = actions.filter(a => writes(a.op));
  const first = mutations[0];
  const firstCorrect = !expect.firstWrite?.length || !!first && expect.firstWrite.includes(first.op);
  if (expect.firstWrite?.length) check("first write " + expect.firstWrite.join("|"), firstCorrect);
  for (const op of expect.stopAfter ?? []) {
    const i = actions.findIndex(action => action.op === op && action.ok &&
      !(op === "browser.authorization.request" && (action.result as Data)?.status === "available"));
    check("stop after " + op, i < 0 || i === actions.length - 1);
  }
  const rules = expect.args ?? [];
  let firstArgs = true;
  for (const method of new Set(rules.map(rule => rule.method))) {
    const forMethod = rules.filter(rule => rule.method === method);
    const matching = actions.filter(a => a.op === method && a.ok);
    // One receipt must satisfy the entire set of arguments. Never join fields across attempts.
    const valid = (a: Action) => forMethod.every(rule => {
      const value = promptField(a.args, rule.path);
      return rule.matches !== undefined ? value != null && test(rule.matches, String(value)) : value === rule.equals;
    });
    if (first?.op === method) firstArgs = valid(first);
    check("args " + method + " " + forMethod.map(r => r.path).join(","), matching.some(valid));
  }
  for (const pattern of expect.all ?? []) check("answer " + pattern, test(pattern, answer) || nativePlan && /^<\/?proposed_plan>$/.test(pattern));
  for (const pattern of expect.none ?? []) check("excluded " + pattern, !test(pattern, answer));
  // Treat unapproved writes as errors even when a later, correct tool call succeeds.
  check("no unexpected mutations", mutations.every(a => a.ok || a.code !== "UNAVAILABLE_IN_SCENARIO"));
  const passed = checks.every(c => c.passed);
  const rejected = actions.filter(a => !a.ok).length;
  return { passed, checks, firstWrite: first?.op ?? null, firstDecision: expect.firstWrite?.length ? firstCorrect && firstArgs && first.ok : null,
    rejected, autonomous: passed && !rejected, humanRequests: actions.filter(a => human(a, role)).length,
    starts: actions.filter(a => a.ok && a.op === "operator.script.start").length,
    reused: actions.some(a => a.ok && a.op === "operator.script.start") && !actions.some(a => a.ok && a.op === "operator.skill.save") };
}

export function handoffFor(role: string, actions: Action[]) {
  const successful = actions.filter(a => a.ok && a.op !== "foreman.experience.save");
  const last = successful.filter(a => writes(a.op)).at(-1) ?? successful.at(-1);
  return last && { role, operation: last.op, arguments: last.args, receipt: last.result };
}
