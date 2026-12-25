import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import referenceConstitution from "../../spec/mrl/constitution/invariants.mrl" with { type: "text" };
import schemaRules from "../../spec/mrl/kernel/schema.mrl" with { type: "text" };
import referenceRules from "../../spec/mrl/kernel/refs.mrl" with { type: "text" };
import codeRules from "../../spec/mrl/kernel/codes.mrl" with { type: "text" };
import typeRules from "../../spec/mrl/kernel/types.mrl" with { type: "text" };
import stationRules from "../../spec/mrl/kernel/stations.mrl" with { type: "text" };
import lineRules from "../../spec/mrl/kernel/lines.mrl" with { type: "text" };
import hostRules from "../../spec/mrl/kernel/host.mrl" with { type: "text" };
import {
  MrlEvalError,
  MrlRuleError,
  MrlStaticError,
  buildRuleProgram,
  compileExpr,
  compileTemplate,
  type MrlValue,
} from "../mrl";
import { constitutionLimits } from "../mrl/factory/constitution-limits";
import { resolutionFunctions } from "../mrl/factory/resolve";
import { mrlJsonReplacer } from "../mrl/numbers";
import { readGovernedRegistry } from "./legacy/registry-config";

const kernelModules = [
  { name: "spec/mrl/kernel/schema.mrl", source: schemaRules },
  { name: "spec/mrl/kernel/refs.mrl", source: referenceRules },
  { name: "spec/mrl/kernel/codes.mrl", source: codeRules },
  { name: "spec/mrl/kernel/types.mrl", source: typeRules },
  { name: "spec/mrl/kernel/stations.mrl", source: stationRules },
  { name: "spec/mrl/kernel/lines.mrl", source: lineRules },
  { name: "spec/mrl/kernel/host.mrl", source: hostRules },
];

export interface ConstitutionValidationResult {
  ok: boolean;
  digest: string;
  relations: number;
  rules: number;
  limits: Array<{ name: string; value: number | string }>;
  warnings: Array<{ code: string; message: string; line?: number }>;
  diagnostics: Array<{ code: string; message: string; line?: number; col?: number }>;
}

export interface ConstitutionSourceView {
  available: boolean;
  status: string;
  sourceKind: "governed_registry" | "factory_custom" | "builtin_reference";
  source: string;
  digest: string;
  limits: Array<{ name: string; value: number | string }>;
  rules: number;
  relations: number;
  updatedAt?: string | null;
}

function digestSource(source: string): string {
  return `sha256:${createHash("sha256").update(source).digest("hex")}`;
}

export function validateConstitutionMrl(source: string): ConstitutionValidationResult {
  return checkConstitution(source, true);
}

// A newly introduced admission rule cannot invalidate the historical signatures
// needed to read the ledger and sign a replacement for an obsolete policy.
export function validateArchivedConstitution(source: string): ConstitutionValidationResult {
  return checkConstitution(source, false);
}

function checkConstitution(source: string, admission: boolean): ConstitutionValidationResult {
  const trimmed = source.trim();
  const digest = digestSource(source);
  const limits: ConstitutionValidationResult["limits"] = [];
  if (!trimmed) {
    return {
      ok: false,
      digest,
      relations: 0,
      rules: 0,
      limits: [],
      warnings: [],
      diagnostics: [{ code: "E-CONSTITUTION", message: "宪法 MRL 内容不能为空", line: 1 }],
    };
  }
  try {
    const program = buildRuleProgram(
      [...kernelModules, { name: "constitution/invariants.mrl", source }],
      resolutionFunctions,
    );
    return {
      ok: true,
      digest,
      relations: program.relations.size,
      rules: program.rules.length,
      limits: admission ? constitutionLimits(program.rules) : [],
      warnings: program.warnings.map((warning) => ({
        code: warning.code,
        message: warning.message,
      })),
      diagnostics: [],
    };
  } catch (error) {
    if (error instanceof MrlRuleError) {
      return {
        ok: false,
        digest,
        relations: 0,
        rules: 0,
        limits,
        warnings: [],
        diagnostics: [{
          code: error.code,
          message: error.message,
          line: error.location?.line,
        }],
      };
    }
    if (error instanceof MrlStaticError) {
      return {
        ok: false,
        digest,
        relations: 0,
        rules: 0,
        limits,
        warnings: [],
        diagnostics: error.diagnostics.map((diag) => ({
          code: diag.code,
          message: diag.message,
        })),
      };
    }
    return {
      ok: false,
      digest,
      relations: 0,
      rules: 0,
      limits,
      warnings: [],
      diagnostics: [{ code: "E-CONSTITUTION", message: error instanceof Error ? error.message : String(error) }],
    };
  }
}

export function resolveConstitutionFilePath(storageRoot: string): { path: string; kind: ConstitutionSourceView["sourceKind"] } {
  const governed = readGovernedRegistry(storageRoot);
  if (governed?.registry) {
    const candidate = join(resolve(storageRoot, governed.registry), "constitution", "invariants.mrl");
    if (existsSync(candidate)) return { path: candidate, kind: "governed_registry" };
  }
  const custom = join(resolve(storageRoot), "constitution", "invariants.mrl");
  if (existsSync(custom)) return { path: custom, kind: "factory_custom" };
  return { path: custom, kind: "builtin_reference" };
}

export function builtinConstitutionSource(): string { return referenceConstitution; }

export function inspectConstitutionSource(storageRoot: string, storedSource?: { source: string; updatedAt?: string } | null, excludedUnverifiedSource?: string): ConstitutionSourceView {
  let source: string | undefined = storedSource?.source;
  let sourceKind: ConstitutionSourceView["sourceKind"] = storedSource ? "factory_custom" : "builtin_reference";
  if (!source) {
    const resolved = resolveConstitutionFilePath(storageRoot);
    sourceKind = resolved.kind;
    if (resolved.kind !== "builtin_reference" && existsSync(resolved.path)) {
      try {
        source = readFileSync(resolved.path, "utf8");
      } catch {
        // Fallback to reference constitution when local file cannot be read.
        source = referenceConstitution;
      }
    } else {
      source = referenceConstitution;
    }
  }
  if (source === excludedUnverifiedSource) {
    source = referenceConstitution;
    sourceKind = "builtin_reference";
  }
  const finalSource = source ?? referenceConstitution;
  const check = validateConstitutionMrl(finalSource);
  return {
    available: true,
    status: check.ok ? "active" : "invalid",
    sourceKind,
    source: finalSource,
    digest: check.digest,
    limits: check.limits,
    rules: check.rules,
    relations: check.relations,
    updatedAt: storedSource?.updatedAt ?? null,
  };
}

export function writeConstitutionFile(storageRoot: string, source: string): { path: string; digest: string } {
  const resolved = resolveConstitutionFilePath(storageRoot);
  const target = resolved.path;
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, source, { encoding: "utf8" });
  return { path: target, digest: digestSource(source) };
}

export interface MrlSandboxRequest {
  mode: "eval" | "template" | "rules";
  source: string;
  env?: Record<string, unknown>;
  types?: Record<string, string>;
  budget?: number;
}

export function evaluateMrlSandbox(input: MrlSandboxRequest): Record<string, unknown> {
  const mode = input.mode ?? "eval";
  const source = typeof input.source === "string" ? input.source : "";
  const budget = typeof input.budget === "number" && Number.isInteger(input.budget) && input.budget >= 1 && input.budget <= 100_000
    ? input.budget
    : 10_000;
  if (!source.trim()) {
    return { ok: false, error: { code: "MRL-EMPTY", message: "请输入要校验或求值的 MRL 表达式或规则源码" } };
  }
  if (mode === "rules") {
    const check = validateConstitutionMrl(source);
    return {
      ok: check.ok,
      mode: "rules",
      digest: check.digest,
      relations: check.relations,
      rules: check.rules,
      limits: check.limits,
      warnings: check.warnings,
      diagnostics: check.diagnostics,
    };
  }
  const values = (input.env && typeof input.env === "object" && !Array.isArray(input.env) ? input.env : {}) as Record<string, MrlValue>;
  const typeSpec = input.types && typeof input.types === "object" && !Array.isArray(input.types) ? input.types : {};
  const names = new Set([...Object.keys(values), ...Object.keys(typeSpec)]);
  const environment = Object.fromEntries([...names].map((name) => [name, typeof typeSpec[name] === "string" ? typeSpec[name] : "dyn"]));
  try {
    if (mode === "template") {
      const compiled = compileTemplate(source, { environment });
      const rendered = compiled.render(values, { budget });
      return { ok: true, mode: "template", value: rendered, warnings: compiled.warnings };
    }
    const compiled = compileExpr(source, { environment, budget });
    const evaluated = compiled.evaluate(values);
    const serialized = JSON.parse(JSON.stringify(evaluated, mrlJsonReplacer));
    return {
      ok: true,
      mode: "eval",
      value: serialized,
      type: compiled.type,
      warnings: compiled.warnings,
    };
  } catch (error) {
    if (error instanceof MrlStaticError) {
      return { ok: false, mode, diagnostics: error.diagnostics };
    }
    if (error instanceof MrlEvalError || error instanceof MrlRuleError) {
      return { ok: false, mode, error: { code: error.code, message: error.message } };
    }
    return { ok: false, mode, error: { code: "MRL-ERROR", message: error instanceof Error ? error.message : String(error) } };
  }
}
