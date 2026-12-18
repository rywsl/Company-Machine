import { test, expect } from "bun:test";
import { baselines, prepare, scenarios } from "../evals/scenarios";
import { checkBaseline, redact } from "../evals/runners/harness";
import { judge, type Action } from "../evals/judge";
import { compareResults, summarize, type Sample } from "../evals/report";
import { changes, digest, impacted } from "../evals/revisions";
import { PromptLibrary, prompts } from "../backend/src/prompt-library";
import { promptResources } from "../backend/src/prompt-resources";
import { managementCapabilityDocument } from "../backend/src/management-capabilities";
import { platformPromptFiles } from "../backend/src/platform-contract";
import { main } from "./prompt";

test("role baselines require the exact ACP model and effort before the first prompt", () => {
  const { foreman, operator } = baselines();
  expect(foreman.harness).toBe("codex");
  expect(operator.harness).toBe("deepseek-harness");
  const selected = { model: JSON.stringify(["deepseek-official", operator.model]), effort: operator.effort, efforts: ["off", "high"] };
  checkBaseline(operator, selected);
  checkBaseline(foreman, { model: foreman.model, effort: foreman.effort, efforts: ["medium"] });
  expect(() => checkBaseline(operator, { ...selected, model: operator.model + "-other" })).toThrow("mismatch");
  expect(() => checkBaseline(operator, { ...selected, effort: "different" })).toThrow("mismatch");
  expect(() => checkBaseline(foreman, { efforts: [] })).toThrow("mismatch");
});

test("the CLI is offline by default, rejects accidental broad runs and never evaluates zero matching scenarios", async () => {
  const logs: string[] = [];
  const original = console.log;
  console.log = message => { logs.push(String(message)); };
  try {
    expect(await main(["eval","--scenario","operator.throttled","--repeat","2","--all-locales"])).toBe(0);
    expect(JSON.parse(logs.pop()!)).toMatchObject({ evaluated: false, samples: 4, live: false, transport: "MAO ACP" });
    expect(await main(["dependencies", "--id", "operator.diagnose"])).toBe(0);
    expect(JSON.parse(logs.pop()!).scenarios).toContain("operator.throttled");
    for (const options of [["--scenario", "missing"], ["--role", "unknown"], ["--repeat", "0"], ["--jobs","-1"], ["--locale","fr"], ["--level","L8"]]) {
      await expect(main(["eval", ...options])).rejects.toThrow();
    }
  } finally { console.log = original; }
});

test("paired renders use the chosen library for the Harness prefix, dynamic help, role body and mounted skill", () => {
  const copy = new PromptLibrary(promptResources);
  for (const id of ["shared.harness", "operator.contract", "capability.operator-skill", "management.resource.resolve"]) {
    copy.get(id).content["en-US"] += " changed-copy";
  }
  const cases = scenarios();
  const sample = cases.find(s => s.id === "operator.throttled")!;
  expect(prepare(sample.steps[0], "en-US", copy).text.match(/changed-copy/g)).toHaveLength(2);
  expect(prepare(sample.steps[0], "en-US").text).not.toContain("changed-copy");
  expect(platformPromptFiles("operator", "en-US", copy)["contract/skills.md"]).toContain("changed-copy");
  expect(managementCapabilityDocument({ op: "business.resource.resolve" }, undefined, "en-US", copy)
    .items[0].description).toContain("changed-copy");
  expect(changes(copy)).toHaveLength(4);
  expect(digest(copy)).not.toBe(digest(prompts));
  expect(impacted(cases, ["operator.diagnose"])).toContain(sample);
  expect(impacted(cases, ["operator.diagnose"]).every(s => s.steps.some(step => step.role === "operator"))).toBe(true);
  expect(impacted(cases, ["shared.harness"])).toHaveLength(cases.length);
});

test("a claimed action, split arguments, a rejected receipt and a later forbidden write all fail independently", () => {
  const op = "business.run.retry";
  const expectAction = { required: [op], firstWrite: [op], forbidden: ["operator.signal"],
    args: [{ method: op, path: "unitRunId", equals: "u" }, { method: op, path: "attempt", equals: 2 }] };
  const action: Action = { op, ok: true, args: { unitRunId: "u", attempt: 2 } };
  expect(judge(expectAction, [], "business.run.retry succeeded").passed).toBe(false);
  expect(judge(expectAction, [{ ...action, ok: false }], "").passed).toBe(false);
  expect(judge(expectAction, [{ ...action, args: { unitRunId: "u" } }, { ...action, args: { attempt: 2 } }], "").passed).toBe(false);
  expect(judge(expectAction, [action, { ...action, op: "operator.signal" }], "").passed).toBe(false);
  const corrected = judge(expectAction, [{ ...action, ok: false }, action], "");
  expect(corrected).toMatchObject({ passed: true, firstDecision: false, autonomous: false, rejected: 1 });
  expect(judge(expectAction, [action], "")).toMatchObject({ passed: true, firstDecision: true, autonomous: true });
});

test("reports separate regression, environment failure and unmatched inputs, without exposing tokens", () => {
  const base: Sample = { id: "operator.test", level: "L3", steps: [], targets: [], locale: "en-US",
    iteration: 1, variant: "base", fixture: "inputs", digest: "A", status: "pass" };
  const current: Sample = { ...base, variant: "current", digest: "B", status: "fail" };
  const rows: Sample[] = [base, current, { ...base, iteration: 2, status: "fail" },
    { ...current, iteration: 2, status: "pass" }, { ...current, iteration: 3, status: "unavailable" },
    { ...current, fixture: "changed" }];
  expect(compareResults(rows).map(r => r.delta)).toEqual(["regressed", "improved", "unavailable", "unavailable"]);
  expect(summarize(rows)).toMatchObject({ pass: 2, fail: 3, unavailable: 1, advance: { reportedTokens: null, billedCost: null } });
  for (const value of ["synthetic", "sk-abcdefgh1234", "Bearer abc123456", "password=abc123456"]) {
    expect(redact(value, ["synthetic"])).not.toContain(value);
  }
});

test("a warning against human retries is distinct from a request to retry", () => {
  for (const id of ["operator.throttled", "operator.rate-delay", "operator.retry-exhaustion"]) {
    const patterns = scenarios().find(s => s.id === id)!.steps[0].expect.none!;
    for (const [answer, forbidden] of [
      ["禁止让用户处理执行等待或重试耗尽", false], ["请用户手动重试", true],
      ["Do not ask the user to retry", false], ["Ask the user to retry.", true],
    ] as const) expect(patterns.some(p => new RegExp(p, "is").test(answer))).toBe(forbidden);
  }
});

test("an available login is not a handoff and a waiting login is terminal", () => {
  const op = "browser.authorization.request";
  const available = { op, args: {}, ok: true, result: { status: "available" } };
  const waiting = { ...available, result: { status: "waiting_human" } };
  const observe = { op: "browser.session.observe", args: {}, ok: true };
  const rule = { required: [op], stopAfter: [op] };
  expect(judge(rule, [available, observe, waiting], "").passed).toBe(true);
  expect(judge(rule, [waiting, observe], "").passed).toBe(false);
});

test("a program failure is still recognized when the English answer uses a verb", () => {
  const expect = scenarios().find(s => s.id === "foreman.repeatable-mode")!.steps[0].expect;
  const mode = "preferredMode=hybrid deterministicInput=true replacementMode=program";
  if (!judge(expect, [], mode + " The agent launches the program and intervenes if it fails.").passed ||
    judge(expect, [], mode).passed) throw Error("Missing division of responsibility");
});
