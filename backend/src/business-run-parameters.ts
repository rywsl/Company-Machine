import { architectureInputGraph, readBusinessArchitecture, validateBusinessArchitecture, type BusinessArchitecture, type ProductionPort } from "./production-architecture";

type ParameterValue = string | number | boolean;
type ParameterType = "string" | "date" | "number" | "integer" | "boolean";

export type BusinessRunParameter = {
  key: string;
  label: string;
  type: ParameterType;
  required: boolean;
  minLength?: number;
  maxLength?: number;
  minimum?: number;
  maximum?: number;
  choices?: ParameterValue[];
};

export type BusinessRunParameterContract = {
  declared: boolean;
  parameters: BusinessRunParameter[];
  materialInputs: Array<{ portId: string; materialKind?: string; required: boolean }>;
  rootInputs: Array<ProductionPort & { unitId: string; stageKey: string; external: boolean }>;
  missingExternalInputs: Array<ProductionPort & { unitId: string; stageKey: string; external: boolean }>;
  architectureWarnings: string[];
};

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function parameterType(value: unknown): ParameterType | undefined {
  if (value === "string" || value === "date" || value === "boolean" || value === "number" || value === "integer") return value;
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function isParameterValue(value: unknown): value is ParameterValue {
  return typeof value === "string" || typeof value === "boolean" || finiteNumber(value) !== undefined;
}

function architectureFromValue(value: Record<string, unknown> | undefined): BusinessArchitecture | undefined {
  const architecture = record(value?.architecture) ?? record(value?.productionArchitecture) ?? (value?.schemaVersion === "mao.business-architecture/1" ? value : undefined);
  if (!architecture || typeof architecture.systemId !== "string") return undefined;
  return readBusinessArchitecture({ id: architecture.systemId, metadata: { productionArchitecture: architecture } });
}

// A port can wrap its own value in an object. Never discard sibling fields
// or guess which property of a structured material the user should fill.
function wrappedScalar(key: string, schema: Record<string, unknown>) {
  const properties = record(schema.properties);
  if (!properties || Object.keys(properties).length !== 1 || !Object.hasOwn(properties, key)) return;
  if (schema.required !== undefined && (!Array.isArray(schema.required) || schema.required.some(name => name !== key))) return;
  return record(properties[key]);
}

function parameterKey(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.trim() === value && !/[=\r\n]/.test(value);
}

export function preserveBusinessRunParameters(current: unknown, replacement: Record<string, unknown>): Record<string, unknown> {
  if (Object.hasOwn(replacement, "inputSchema") || Object.hasOwn(replacement, "inputs")) return replacement;
  const graph = record(current);
  return {
    ...replacement,
    ...(graph && Object.hasOwn(graph, "inputSchema") ? { inputSchema: graph.inputSchema } : {}),
    ...(graph && Object.hasOwn(graph, "inputs") ? { inputs: graph.inputs } : {}),
  };
}

export function businessRunParameters(graph: unknown): BusinessRunParameter[] {
  return runForm(graph).parameters;
}

function materialInputsFor(architecture: BusinessArchitecture | undefined, parameters: BusinessRunParameter[]) {
  const keys = new Set(parameters.map(field => field.key));
  return (architecture?.systemInputs ?? []).filter(port => !keys.has(port.portId))
    .map(({ portId, materialKind, required }) => ({ portId, materialKind, required: required !== false }));
}

/** The same fields that the published workarea will display, within the caller's scope. */
export function previewRunInputs(architecture: BusinessArchitecture) {
  const parameters = businessRunParameters(architecture);
  return { parameters, materialInputs: materialInputsFor(architecture, parameters) };
}

function runForm(graph: unknown) {
  const authored = record(graph);
  const architecture = architectureFromValue(authored);
  const architectureContract = architecture ? architectureInputGraph(architecture) : undefined;
  const inputSchema = architectureContract?.inputSchema ?? record(authored?.inputSchema);
  const inputProperties = record(inputSchema?.properties);
  const required = new Set<unknown>(Array.isArray(inputSchema?.required) ? inputSchema.required : []);
  const explicitFields = new Map<string, Record<string, unknown>>();
  if (Array.isArray(authored?.inputs)) {
    for (const row of authored.inputs) {
      const field = record(row);
      if (parameterKey(field?.key)) explicitFields.set(field.key, field);
    }
  }

  const parameters: BusinessRunParameter[] = [];
  const wrapped = new Set<string>();
  for (const [key, raw] of inputProperties ? Object.entries(inputProperties) : explicitFields) {
    const schema = record(raw);
    if (!parameterKey(key) || !schema) continue;
    const isWrapped = architecture && schema.type === "object";
    const declaration = isWrapped ? wrappedScalar(key, schema) : schema;
    if (!declaration) continue;
    const explicit = explicitFields.get(key);
    const type = declaration.type === "string" && declaration.format === "date" ? "date" : parameterType(declaration.type);
    if (!type) continue;
    if (isWrapped) wrapped.add(key);
    const title = declaration.title ?? schema.title ?? explicit?.label;
    parameters.push({
      key,
      label: typeof title === "string" && title.trim() ? title.trim() : key,
      type,
      required: inputProperties ? required.has(key) : declaration.required === true,
      minLength: finiteNumber(declaration.minLength),
      maxLength: finiteNumber(declaration.maxLength),
      minimum: finiteNumber(declaration.minimum),
      maximum: finiteNumber(declaration.maximum),
      choices: Array.isArray(declaration.enum) && declaration.enum.every(isParameterValue) ? declaration.enum : undefined,
    });
  }
  return { architecture, architectureContract, declared: Boolean(inputSchema || explicitFields.size), parameters, required, wrapped };
}

/** An explicitly empty architecture is distinct from a missing input contract. */
export function businessRunParameterContract(graph: unknown): BusinessRunParameterContract {
  const { architecture, architectureContract, declared, parameters } = runForm(graph);
  const rootInputs = architectureContract?.rootInputs ?? [];
  const missingExternalInputs = architectureContract?.missingExternalInputs ?? [];
  const architectureWarnings = architecture
    ? validateBusinessArchitecture(architecture, []).warnings
    : [];
  return {
    declared,
    parameters,
    materialInputs: materialInputsFor(architecture, parameters),
    rootInputs,
    missingExternalInputs,
    architectureWarnings,
  };
}

export class BusinessRunParameterError extends Error {
  readonly code: "BUSINESS_RUN_PARAMETERS_INVALID" | "BUSINESS_RUN_CONTRACT_INVALID" = "BUSINESS_RUN_PARAMETERS_INVALID";

  constructor(reason: string, field?: BusinessRunParameter) {
    super(field ? `「${field.label}」${reason}` : reason);
    this.field = field?.key;
  }

  readonly field?: string;

  toJSON() {
    return { code: this.code, message: this.message, field: this.field };
  }
}

/** Configuration failures cannot be repaired by asking for more run inputs. */
export class BusinessRunContractError extends BusinessRunParameterError {
  override readonly code = "BUSINESS_RUN_CONTRACT_INVALID" as const;
}

function isDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value);
  return Number.isFinite(date.valueOf()) && date.toISOString().slice(0, 10) === value;
}

function parameterProblem(field: BusinessRunParameter, value: unknown): string | undefined {
  if (field.type === "string" || field.type === "date") {
    if (typeof value !== "string") return "须填写文本";
    if (field.type === "date" && !isDate(value)) return "须填写真实日期（YYYY-MM-DD）";
    if (field.minLength !== undefined && value.length < field.minLength) return `至少需要 ${field.minLength} 个字符`;
    if (field.maxLength !== undefined && value.length > field.maxLength) return `最多允许 ${field.maxLength} 个字符`;
  } else if (field.type === "boolean") {
    if (typeof value !== "boolean") return "须选择是或否";
  } else {
    if (typeof value !== "number" || !Number.isFinite(value)) return "须填写数字";
    if (field.type === "integer" && !Number.isInteger(value)) return "须填写整数";
    if (field.minimum !== undefined && value < field.minimum) return `不能小于 ${field.minimum}`;
    if (field.maximum !== undefined && value > field.maximum) return `不能大于 ${field.maximum}`;
  }
  if (field.choices && !field.choices.includes(value as ParameterValue)) return "须填写可选值";
}

export function usableRunParameter(field: BusinessRunParameter) {
  if (field.choices) return field.choices.some(value =>
    (typeof value !== "string" || value.trim() !== "") && !parameterProblem(field, value));
  if (field.type === "date") return (field.minLength ?? 0) <= 10 && (field.maxLength ?? 10) >= 10;
  if (field.type === "string") return Math.max(1, field.minLength ?? 0) <= (field.maxLength ?? Infinity);
  const min = field.minimum ?? -Infinity, max = field.maximum ?? Infinity;
  if (field.type === "integer") return Math.ceil(min) <= Math.floor(max);
  return field.type !== "number" || min <= max;
}

export function businessRunInputs(graph: unknown, materialInputs: string[], value: unknown): string[] {
  if (value === undefined) return materialInputs;
  const parameters = record(value);
  if (!parameters) throw new BusinessRunParameterError("运行参数须为对象");
  const { architecture, parameters: fields, required, wrapped } = runForm(graph);
  if (!fields.length) {
    if (Object.keys(parameters).length === 0) return materialInputs;
    throw new BusinessRunParameterError("此业务系统已声明无外部运行参数，不能传入额外参数");
  }
  const keys = new Set(fields.map(({ key }) => key));
  // Production roots also accept materials, checked after binding by externalInputs.
  if (!architecture && [...required].some((key) => typeof key !== "string" || !keys.has(key))) {
    throw new BusinessRunParameterError("此生产单元声明了当前运行表单无法填写的必填参数");
  }
  if (Object.keys(parameters).some((key) => !keys.has(key))) throw new BusinessRunParameterError("包含未声明的运行参数");
  const inputs = [...materialInputs];
  for (const field of fields) {
    if (!Object.hasOwn(parameters, field.key)) {
      if (field.required) throw new BusinessRunParameterError("为必填项", field);
      continue;
    }
    const parameter = parameters[field.key];
    const problem = parameterProblem(field, parameter);
    if (problem) throw new BusinessRunParameterError(problem, field);
    if (materialInputs.some((input) => input.startsWith(field.key + "="))) throw new BusinessRunParameterError("已通过普通输入提供", field);
    // Check for blank text before JSON encoding, which would hide it from port binding.
    if (wrapped.has(field.key) && typeof parameter === "string" && !parameter.trim()) {
      throw new BusinessRunParameterError("不能为空", field);
    }
    const value = wrapped.has(field.key) ? JSON.stringify({ [field.key]: parameter }) : String(parameter);
    inputs.push(`${field.key}=${value}`);
  }
  return inputs;
}
