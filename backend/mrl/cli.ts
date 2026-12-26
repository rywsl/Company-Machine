import { cliText, unknownCommand } from "../src/cli-messages";
import {
  buildRuleProgram,
  compileExpr,
  compileTemplate,
  MrlEvalError,
  MrlRuleError,
  MrlStaticError,
  parseType,
  proveClosedLoop,
  type MrlValue,
} from "./index";
import { mrlJsonReplacer, parseNumericScalar } from "./numbers";
import { dirname, resolve } from "node:path";

type JsonMap = Record<string, MrlValue>;

export const mrlUsage = `mrl (Bun/TypeScript)

  eval EXPR [--env JSON|@FILE] [--types JSON|@FILE] [--budget N] [--json]
  template TEXT [--env JSON|@FILE] [--types JSON|@FILE] [--budget N] [--json]
  check FILE... [--json]
  run FILE... [--facts JSON|@FILE] [--rel NAME]... [--json]
  prove FILE... [--facts JSON|@FILE] [--responsibility NAME] [--decision NAME] [--responsibility-coverage-key INDEX]... [--decision-coverage-key INDEX]... [--require-coverage-keys] [--terminal ACTION]... [--json]
  kernel FILE... [--root DIR] [--json]
`;

function mrlHelp(): string {
  return mrlUsage.replace("mrl (Bun/TypeScript)", "mrl (Bun/TypeScript) " + cliText("commands"));
}

function flag(args: string[], name: string): string | undefined {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
}

function flags(args: string[], name: string): string[] {
  return args.flatMap((value, index) => value === name && args[index + 1] ? [args[index + 1]] : []);
}

function hasFlag(args: string[], name: string): boolean {
  return args.includes(name);
}

function nonNegativeIntegerFlags(args: string[], name: string): number[] | undefined {
  const values = flags(args, name);
  if (!values.length) return undefined;
  const parsed = values.map(value => Number(value));
  if (parsed.some(value => !Number.isSafeInteger(value) || value < 0)) {
    throw new Error(`${name} must be a non-negative integer`);
  }
  return parsed;
}

function positional(args: string[], valueFlags: Set<string>): string[] {
  const values: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const item = args[index];
    if (item.startsWith("--")) {
      if (valueFlags.has(item)) index += 1;
      continue;
    }
    values.push(item);
  }
  return values;
}

async function readMapping(value: string | undefined, label: string): Promise<JsonMap> {
  if (!value) return {};
  const source = value.startsWith("@") ? await Bun.file(value.slice(1)).text() : value;
  let parsed: unknown;
  try {
    const parse = JSON.parse as (text: string, reviver: (key: string, value: unknown, context?: { source?: string }) => unknown) => unknown;
    parsed = parse(source, (_key, value, context) => {
      if (typeof value !== "number" || !context?.source) return value;
      return parseNumericScalar(context.source);
    });
  } catch (error) {
    throw new Error(`${cliText("json", label)}${error instanceof Error ? `: ${error.message}` : ""}`);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error(cliText("jsonObject", label));
  return parsed as JsonMap;
}

function typeEnvironment(spec: JsonMap, values: JsonMap): Record<string, string> {
  const names = new Set([...Object.keys(values), ...Object.keys(spec)]);
  return Object.fromEntries([...names].map((name) => [name, typeof spec[name] === "string" ? spec[name] : "dyn"]));
}

function output(value: unknown, jsonMode: boolean): void {
  console.log(!jsonMode && typeof value === "string" ? value : JSON.stringify(value, mrlJsonReplacer, 2));
}

function diagnostics(error: MrlStaticError, jsonMode: boolean): number {
  output({ ok: false, diagnostics: error.diagnostics }, jsonMode);
  return 3;
}

function runtimeError(error: MrlEvalError | MrlRuleError, jsonMode: boolean): number {
  output({ ok: false, error: { code: error.code, message: error.message } }, jsonMode);
  return 4;
}

function ruleError(error: MrlRuleError, jsonMode: boolean, command: "check" | "run"): number {
  output({ ok: false, error: { code: error.code, message: error.message } }, jsonMode);
  return command === "check" ? 3 : 4;
}

async function expressionCommand(command: "eval" | "template", args: string[]): Promise<number> {
  const source = positional(args, new Set(["--env", "--types", "--budget"]))[0];
  if (!source) throw new Error(cliText("expression", command));
  const budgetText = flag(args, "--budget");
  const budget = budgetText === undefined ? undefined : Number(budgetText);
  if (budget !== undefined && (!Number.isInteger(budget) || budget < 1)) throw new Error(cliText("positive", "--budget"));
  const jsonMode = hasFlag(args, "--json");
  try {
    const values = await readMapping(flag(args, "--env"), "--env");
    const typeSpec = await readMapping(flag(args, "--types"), "--types");
    const environment = typeEnvironment(typeSpec, values);
    if (command === "template") {
      const compiled = compileTemplate(source, { environment });
      const value = compiled.render(values, { budget });
      output(jsonMode ? { ok: true, value, warnings: compiled.warnings } : value, jsonMode);
      return 0;
    }
    const compiled = compileExpr(source, { environment, budget });
    const value = compiled.evaluate(values);
    output(jsonMode ? { ok: true, value, type: compiled.type, warnings: compiled.warnings } : value, jsonMode);
    return 0;
  } catch (error) {
    if (error instanceof MrlStaticError) return diagnostics(error, jsonMode);
    if (error instanceof MrlEvalError) return runtimeError(error, jsonMode);
    throw error;
  }
}

async function sourceFiles(files: string[]): Promise<Array<{ name: string; source: string }>> {
  if (!files.length) throw new Error(cliText("rulesFile"));
  return Promise.all(files.map(async (file) => ({ name: file, source: await Bun.file(file).text() })));
}

async function ruleCommand(command: "check" | "run", args: string[]): Promise<number> {
  const jsonMode = hasFlag(args, "--json");
  const files = positional(args, new Set(["--facts", "--rel"]));
  try {
    const program = buildRuleProgram(await sourceFiles(files));
    if (command === "check") {
      if (jsonMode) output({ ok: true, relations: program.relations.size, rules: program.rules.length, warnings: program.warnings }, true);
      else {
        output("✔ " + cliText("rules", program.relations.size, program.rules.length), false);
        for (const warning of program.warnings) console.error(warning.code + " " + warning.message);
      }
      return 0;
    }
    const facts = await readMapping(flag(args, "--facts"), "--facts");
    const model = program.evaluate(facts as Record<string, MrlValue[][]>);
    const names = flags(args, "--rel");
    const relations = names.length ? names : [...program.relations.keys()].sort();
    const rows = Object.fromEntries(relations.map((name) => [name, model.rowsOf(name)]));
    output(rows, jsonMode);
    return 0;
  } catch (error) {
    if (error instanceof MrlStaticError) return diagnostics(error, jsonMode);
    if (error instanceof MrlRuleError) return ruleError(error, jsonMode, command);
    if (error instanceof MrlEvalError) return runtimeError(error, jsonMode);
    throw error;
  }
}

async function proofCommand(args: string[]): Promise<number> {
  const jsonMode = hasFlag(args, "--json");
  const files = positional(args, new Set(["--facts", "--responsibility", "--decision", "--budget", "--terminal", "--responsibility-coverage-key", "--decision-coverage-key"]));
  try {
    const program = buildRuleProgram(await sourceFiles(files));
    const facts = await readMapping(flag(args, "--facts"), "--facts");
    const budgetText = flag(args, "--budget");
    const budget = budgetText === undefined ? undefined : Number(budgetText);
    if (budget !== undefined && (!Number.isSafeInteger(budget) || budget < 1)) throw new Error(cliText("positive", "--budget"));
    const responsibilityCoverageKeyColumns = nonNegativeIntegerFlags(args, "--responsibility-coverage-key");
    const decisionCoverageKeyColumns = nonNegativeIntegerFlags(args, "--decision-coverage-key");
    const result = proveClosedLoop(program, facts as Record<string, MrlValue[][]>, {
      ...(flag(args, "--responsibility") && { responsibilityRelation: flag(args, "--responsibility") }),
      ...(flag(args, "--decision") && { decisionRelation: flag(args, "--decision") }),
      ...(responsibilityCoverageKeyColumns && { responsibilityCoverageKeyColumns }),
      ...(decisionCoverageKeyColumns && { decisionCoverageKeyColumns }),
      ...(hasFlag(args, "--require-coverage-keys") && { requireCoverageKeys: true }),
      ...(flags(args, "--terminal").length && { terminalActions: flags(args, "--terminal") }),
      ...(budget !== undefined && { budget }),
    });
    output(jsonMode ? result : (result.ok ? "✔ MRL closed-loop proof passed" : result.obligations.filter(item => item.status === "failed").map(item => `${item.code}: ${item.message}`).join("\n")), jsonMode);
    return result.ok ? 0 : 3;
  } catch (error) {
    if (error instanceof MrlStaticError) return diagnostics(error, jsonMode);
    if (error instanceof MrlRuleError) return ruleError(error, jsonMode, "check");
    if (error instanceof MrlEvalError) return runtimeError(error, jsonMode);
    throw error;
  }
}

export async function main(argv = Bun.argv.slice(2)): Promise<number> {
  const [command, ...args] = argv;
  if (!command || command === "help" || command === "--help") {
    console.log(mrlHelp());
    return 0;
  }
  if (command === "eval" || command === "template") return expressionCommand(command, args);
  if (command === "check" || command === "run") return ruleCommand(command, args);
  if (command === "prove") return proofCommand(args);
  if (command === "kernel") {
    const jsonMode = hasFlag(args, "--json");
    try {
      const files = positional(args, new Set(["--root"]));
      if (!files.length) throw new Error("kernel requires at least one file");
      // An explicit root is preferred. Without it, anchor module resolution
      // to the first entry supplied by the caller instead of consulting the
      // control-plane process working directory implicitly.
      const root = flag(args, "--root") ?? dirname(resolve(files[0]));
      const { MrlKernel, resolveKernelModules } = await import("./kernel");
      const modules = await resolveKernelModules({ root, entries: files });
      const kernel = new MrlKernel(modules);
      output(jsonMode ? { ok: true, modules: modules.map(item => item.name), theorems: modules.flatMap(item => item.theorems.map(theorem => theorem.name)) } : "✔ MRL kernel accepted", jsonMode);
      void kernel;
      return 0;
    } catch (error) {
      if (error instanceof Error) output(jsonMode ? { ok: false, error: { code: (error as { code?: string }).code ?? "MRL-KERNEL", message: error.message } } : error.message, jsonMode);
      return 3;
    }
  }
  console.error(unknownCommand("mrl", command));
  console.error(mrlHelp());
  return 2;
}

if (import.meta.main) process.exit(await main());
