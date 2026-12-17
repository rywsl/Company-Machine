import { canonicalBytes, digestBytes } from "./legacy/foundation";
import { authoredMachineDefinition } from "./authored-machine";
import type { BusinessUnit } from "./models";
import type { BusinessArchitecture, ProductionPort } from "./production-architecture";

type NumberRule = { path: string; op: string; value: number };
export type Reviewer = { machineId: string; tool?: string; sourceRef?: string; definition?: string; projectId?: string };
export type QualityPolicy = { checks: NumberRule[]; checked?: boolean; reviewer?: Reviewer };
export type QualityDecision = {
  machineId: string; sourceRef: string; callId: string; digest: string; passed: boolean; evidenceDigest?: string;
};
type Machine = BusinessUnit | Pick<BusinessUnit, "id" | "kind" | "businessSystemId">;
const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const identifier = /^[A-Za-z0-9][A-Za-z0-9_.:@-]{0,191}$/;
const comparison = /^([\p{L}_][\p{L}\p{N}_.-]*)\s*(>=|<=|==|!=|>|<|=)\s*(-?(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?)$/iu;
const technical = new Set(["required", "requiredFiles", "required_files", "reviewMachineId", "reviewTool"]);

// A comparison is data, never executable code. All other business criteria
// require a separately published Machine. Apply both unit and system rules.
export function productionQuality(ports: readonly ProductionPort[], primary: string) {
  const checks: NumberRule[] = [];
  const machines = new Set<string>(), tools = new Set<string>();
  let subjective = false;
  let checked = false;
  const errors: string[] = [];
  for (const port of ports) {
    if (port.acceptance === undefined) continue;
    const rules = isRecord(port.acceptance) ? port.acceptance : { criteria: port.acceptance };
    for (const [key, value] of Object.entries(rules)) {
      if (key === "reviewMachineId" || key === "reviewTool") {
        if (typeof value !== "string" || !identifier.test(value)) errors.push("质检 Machine 或工具标识无效");
        else (key === "reviewMachineId" ? machines : tools).add(value);
      }
      if (technical.has(key)) continue;
      if (key === "quality" && value === "checked") { checked = true; continue; }
      if (key !== "criteria") { subjective = true; continue; }
      const criteria = Array.isArray(value) ? value : [value];
      if (!criteria.length) errors.push("验收条件不能为空");
      for (const expression of criteria) {
        if (expression == null || typeof expression === "string" && !expression.trim()) {
          errors.push("验收条件不能为空"); continue;
        }
        const match = typeof expression === "string" && comparison.exec(expression.trim());
        if (!match) { subjective = true; continue; }
        const path = match[1].replace(/^evidence\./, "");
        const number = Number(match[3]);
        if (!Number.isFinite(number) || Number.isInteger(number) && !Number.isSafeInteger(number)
          || path.split(".").some(key => !key)) errors.push("数值验收条件无效");
        else if (!checks.some(rule => rule.path === path && rule.op === match[2] && rule.value === number))
          checks.push({ path, op: match[2], value: number });
      }
    }
  }
  if (machines.size > 1 || tools.size > 1) errors.push("系统和工位的质检 Machine 或工具不一致");
  const machineId = [...machines][0], tool = [...tools][0];
  if (machineId === primary) errors.push("请厂长指定与主 Machine 不同的独立质检 Machine");
  if (!machineId && (subjective || tool)) errors.push("请厂长为主观验收条件配置独立质检 Machine（acceptance.reviewMachineId）");
  const reviewer = machineId ? { machineId, ...(tool && { tool }) } : undefined;
  const policy: QualityPolicy | undefined = checks.length || reviewer || checked ? { checks, ...(checked && { checked }), reviewer } : undefined;
  return { errors, policy };
}

export function qualityReviewerIds(architecture?: BusinessArchitecture) {
  if (!architecture) return [];
  const ports = [...architecture.systemOutputs, ...architecture.units.flatMap(unit => unit.outputs)];
  return [...new Set(ports.flatMap(p => isRecord(p.acceptance) && typeof p.acceptance.reviewMachineId === "string"
    ? [p.acceptance.reviewMachineId] : []))];
}

export function reviewerBinding(reviewer: Reviewer, machine: Machine | undefined, systemId: string) {
  if (!machine || machine.id !== reviewer.machineId || machine.kind !== "machine" || machine.businessSystemId !== systemId
    || !("metadata" in machine) || machine.status !== "ready" || !machine.projectId || !machine.machineRef) return;
  const definition = authoredMachineDefinition(machine);
  if (!definition || reviewer.tool && definition.tools?.filter(t => t.name === reviewer.tool).length !== 1) return;
  return { ...reviewer, sourceRef: machine.machineRef, projectId: machine.projectId,
    definition: digestBytes(canonicalBytes(JSON.parse(JSON.stringify(machine.metadata.authoredMachine)))) };
}

export function checkQualityNumbers(checks: readonly NumberRule[], evidence: unknown) {
  return checks.map(({ path, op, value }) => {
    let actual = evidence;
    for (const key of path.split(".")) actual = isRecord(actual) && Object.hasOwn(actual, key) ? actual[key] : undefined;
    const passed = typeof actual === "number" && Number.isFinite(actual) && (
      op === ">=" ? actual >= value : op === "<=" ? actual <= value : op === ">" ? actual > value :
      op === "<" ? actual < value : op === "!=" ? actual !== value : actual === value);
    return { path, op, value, passed };
  });
}

export function reviewPassed(output: unknown): output is { passed: true; evidence: Record<string, unknown> } {
  return isRecord(output) && output.passed === true && isRecord(output.evidence) && Object.keys(output.evidence).length > 0;
}

export function qualityDecision(machineId: string, sourceRef: string, callId: string, digest: string, output: unknown): QualityDecision {
  const passed = reviewPassed(output);
  return { machineId, sourceRef, callId, digest, passed,
    ...(passed && { evidenceDigest: digestBytes(canonicalBytes(output.evidence)) }) };
}
