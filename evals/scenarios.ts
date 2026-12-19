import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { promptField, prompts, type PromptRole, type PromptLibrary } from "../backend/src/prompt-library";
import type { PlatformLocale } from "../backend/src/platform-settings";
import { baseLocale } from "../shared/locales";
import { composeForemanTask, composeOperatorTask, foremanContract, operatorContract } from "../backend/src/prompt-composition";
import { platformPromptIds, platformAuthorityId } from "../backend/src/platform-contract";
import { harnessPrompt } from "../backend/src/harness";
import { normalizationFixture } from "./runners/normalize";

export type Baseline = { harness: "codex" | "deepseek-harness"; model: string; effort: string };
export type Data = Record<string, unknown>;
type Rule = { method: string; path: string; equals?: string | boolean | number; matches?: string };
export type Expectation = {
  required?: string[]; forbidden?: string[]; firstWrite?: string[]; stopAfter?: string[];
  args?: Rule[]; all?: string[]; none?: string[];
};
export type Step = {
  role: PromptRole;
  mode: "plan" | "result" | "execute" | "developer" | "production";
  task: Record<ReturnType<typeof baseLocale>, string> & Partial<Record<PlatformLocale, string>>;
  context?: Data;
  fixtures?: Record<string, unknown[]>;
  files?: Record<string, string>;
  execution?: "create" | "repair";
  expect: Expectation;
};
export type Scenario = { id: string; level: "L1" | "L2" | "L3" | "L4" | "L5"; description: string; targets: string[]; steps: Step[] };
export const locales = prompts.manifest.locales.supported;
const read = (path: string) => Bun.YAML.parse(readFileSync(join(import.meta.dir, path), "utf8"));
export function baselines() {
  const config = read("baselines.yaml") as { schema_version: number; roles: Record<PromptRole, Baseline> };
  if (config.schema_version !== 1 || config.roles.foreman?.harness !== "codex" ||
    config.roles.operator?.harness !== "deepseek-harness" || Object.values(config.roles).some(
      b => !/^[\w.-]+$/.test(b.model) || !/^[\w-]+$/.test(b.effort))) throw Error("Invalid evals/baselines.yaml");
  return config.roles;
}

function keys(value: Data, allowed: string[], id: string) {
  for (const key of Object.keys(value)) if (!allowed.includes(key)) throw Error(id + " unknown field " + key);
}
export function validateScenario(item: Scenario, library = prompts) {
  const error = (detail: string) => { throw Error(item.id + ": " + detail); };
  keys(item, ["id", "level", "description", "targets", "steps"], item.id);
  if (!/^(operator|foreman|collaboration)\.[a-z0-9_-]+$/.test(item.id) || !/^L[1-5]$/.test(item.level)
    || !item.description?.trim() || !item.targets?.length || !item.steps?.length) error("invalid scenario");
  for (const id of item.targets) library.get(id);
  if ((item.level === "L5") !== (new Set(item.steps.map(s => s.role)).size === 2)) error("invalid handoff");
  if ((item.level === "L4") !== item.steps.some(s => !!s.execution)) error("invalid execution");
  for (const step of item.steps) {
    keys(step, ["role", "mode", "task", "context", "fixtures", "expect", "execution", "files"], item.id);
    if (!["foreman", "operator"].includes(step.role) || !(step.role === "foreman"
      ? ["result", "plan", "execute"] : ["developer", "production"]).includes(step.mode)
      || locales.some(l => !(step.task?.[l] ?? step.task?.[baseLocale(l)])?.trim())) error("invalid role, mode or translation");
    if (step.execution && (!["create", "repair"].includes(step.execution) || step.role !== "operator")) error("invalid execution");
    for (const [name, body] of Object.entries(step.files ?? {})) {
      if (!(name === "operator-skills.json" || /^operator-skills\/[\w./-]+$/.test(name)) ||
        name.includes("..") || typeof body !== "string") error("invalid mount " + name);
    }
    for (const [op, rows] of Object.entries(step.fixtures ?? {}))
      if (!/^[\w.]+$/.test(op) || !Array.isArray(rows) || !rows.length) error("invalid fixture " + op);
    const expect = step.expect;
    keys(expect, ["required", "firstWrite", "forbidden", "stopAfter", "args", "all", "none"], item.id);
    if (!expect.required?.length && !expect.firstWrite?.length && !expect.all?.length) error("no positive assertion");
    for (const [k, list] of Object.entries(expect)) {
      if (!Array.isArray(list) || k !== "args" && list.some(item => typeof item !== "string" || !item)) error("invalid assertion " + k);
    }
    for (const rule of expect.args ?? []) {
      keys(rule, ["method", "path", "equals", "matches"], item.id);
      if (!rule.method || !rule.path || ("equals" in rule) === ("matches" in rule)) error("invalid argument rule");
      if (rule.matches) new RegExp(rule.matches, "is");
    }
    for (const pattern of [...expect.all ?? [], ...expect.none ?? []]) new RegExp(pattern, "is");
  }
}
export function scenarios() {
  const dir = join(import.meta.dir, "scenarios");
  const files = readdirSync(dir, { recursive: true }).map(String).filter(name => name.endsWith(".yaml")).sort();
  const result = files.flatMap(name => read(join("scenarios", name)) as Scenario[]);
  const seen = new Set<string>();
  for (const item of result) {
    validateScenario(item);
    if (seen.has(item.id)) throw Error("Duplicate scenario " + item.id);
    seen.add(item.id);
  }
  return result;
}

export function closure(library: PromptLibrary, initial: string[]) {
  const ids = new Set(initial);
  for (const id of ids) for (const child of library.get(id).dependencies.prompts) ids.add(child);
  return [...ids];
}

export function prepare(step: Step, locale: PlatformLocale, library = prompts, handoff?: Data) {
  const { role, mode } = step;
  const sample = step.execution ? normalizationFixture(step.execution === "repair", locale) : undefined;
  const context: Data = { ...sample?.context, ...step.context };
  // The fixture is a user message, independent of the selected role language.
  const raw = step.task[locale] ?? step.task[baseLocale(locale)];
  const fixtures: Record<string, unknown[]> = { ...sample?.fixtures, ...step.fixtures };
  const files = step.files ?? {};
  const ids = ["shared.harness", library.manifest.roles[role].task];
  const render = (id: string, values: Record<string, string>) => {
    ids.push(id);
    return library.render(id, locale, values);
  };
  let task: string, contract: string;
  if (role === "foreman") {
    const facts = { mode: mode as "result" | "plan" | "execute", mailbox: true, mounted: true, container: false,
      intake: false, authored: false, development: mode === "execute" };
    ids.push(...library.select(role, facts), "foreman.systemSummary");
    if (handoff?.operation === "operator.signal" && (handoff.arguments as Data)?.kind === "question")
      context.question = { ...handoff.arguments as Data, signalId: (handoff.receipt as Data)?.signal_id };
    if (Array.isArray(context.history) && context.history.length) ids.push("foreman.history");
    if (context.question) ids.push("foreman.question");
    contract = foremanContract(locale, facts, library);
    fixtures["business.units"] ??= [[]];
    fixtures["business.architecture"] ??= [{ units: [], conversions: [], revision: 0 }];
    const { systemId = "fixture", projectId = "project", confirmedDecisions = [], pendingDecisions = [],
      executionState = "running", summary, question, history, ...reference } = context;
    task = composeForemanTask(locale, {
      current: render("foreman.currentMessage", { message: raw }),
      project: render("foreman.projectContext", { projectId: String(projectId), systemId: String(systemId) }),
      reference: render("foreman.referenceContext", { context: JSON.stringify({ businessSystemId: systemId, ...reference, handoff }) }),
      summary: String(summary ?? "- " + systemId + " (active)"), question,
      history: Array.isArray(history) ? history : undefined,
      decision: render("foreman.decisionState", { confirmedDecisions: JSON.stringify(confirmedDecisions),
        pendingDecisions: JSON.stringify(pendingDecisions), architectureWarnings: "[]", executionState: String(executionState) }),
    }, library);
  } else {
    if (handoff?.operation === "business.permission.respond" && (handoff.receipt as Data)?.resumed) {
      const { signalId, decision, reason, nextStep } = handoff.arguments as Data;
      context.permissionFeedback = [{ signalId, decision, reason, nextStep }];
    }
    if (handoff?.operation === "business.question.answer") context.questionAnswers = [handoff.receipt];
    const developer = mode === "developer";
    const deployed = files["operator-skills.json"] && JSON.parse(files["operator-skills.json"]).skills;
    const production = { runId: "sample", unitRunId: "case", operatorId: "worker", attempt: 1, inputs: [], bindings: [],
      files: [], receipts: [], faults: [], previousProducts: [], execution: { nextAction: "choose", deliveryBy: "operator" },
      ...context.productionTask as Data };
    const facts = { mode: mode as "production" | "developer", mailbox: true, machines: true, skills: !developer,
      pinned: !!deployed?.length, trial: !!deployed?.some((row: Data) => row.trial),
      feedback: !!(context.permissionFeedback as unknown[])?.length, resuming: false, execution: production.execution };
    ids.push(...library.select(role, facts), developer ? "operator.developerTask" : "operator.task", "operator.requirements",
      context.kernel ? "operator.kernelBound" : "operator.kernelUnbound", "operator.inputs", "operator.complete");
    contract = operatorContract(locale, facts, library);
    task = composeOperatorTask(locale, { developer, runId: production.runId, operator: production.operatorId,
      projectId: String(context.projectId ?? "project"), requirements: raw, kernel: context.kernel,
      context: { projectSources: [], materials: [], ...context, productionTask: production, handoff } }, library);
    const primary = promptField(production, "primaryMachine");
    fixtures["operator.task.get"] ??= [production];
    fixtures["operator.skill.list"] ??= [{ heads: [], versions: [] }];
    fixtures["operator.skill.catalog"] ??= [[]];
    fixtures["machine.list"] ??= [{ items: primary ? [primary] : [], nextCursor: null }];
    fixtures["tool.list"] ??= [{ runtime: { name: "bun", command: "bun", availability: "bundled", probe: "bun --version" },
      projects: [], items: [], unavailable: [{ id: "tool.html.print", reason: "MACHINE_ONLY_OUTPUT" }] }];
  }
  return { role, locale, raw, contract, task, fixtures, files, sample, ids: closure(library, ids),
    mounted: closure(library, [...Object.values(platformPromptIds(role)), platformAuthorityId(role)]),
    text: harnessPrompt(contract, task, locale, library) };
}
