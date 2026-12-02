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
  const authored = record(graph);
  const inputSchema = record(authored?.inputSchema);
  const inputProperties = record(inputSchema?.properties);
  const required = new Set(Array.isArray(inputSchema?.required) ? inputSchema.required : []);
  const explicitFields = new Map<string, Record<string, unknown>>();
  if (Array.isArray(authored?.inputs)) {
    for (const row of authored.inputs) {
      const field = record(row);
      if (parameterKey(field?.key)) explicitFields.set(field.key, field);
    }
  }

  const result: BusinessRunParameter[] = [];
  for (const [key, raw] of inputProperties ? Object.entries(inputProperties) : explicitFields) {
    const declaration = record(raw);
    const explicit = explicitFields.get(key);
    if (!parameterKey(key) || !declaration) continue;
    const type = declaration.type === "string" && declaration.format === "date" ? "date" : parameterType(declaration.type);
    if (!type) continue;
    const title = declaration.title ?? explicit?.label;
    result.push({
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
  return result;
}

export class BusinessRunParameterError extends Error {
  readonly code = "BUSINESS_RUN_PARAMETERS_INVALID";

  constructor(reason: string, field?: BusinessRunParameter) {
    super(field ? `「${field.label}」${reason}` : reason);
    this.field = field?.key;
  }

  readonly field?: string;

  toJSON() {
    return { code: this.code, message: this.message, field: this.field };
  }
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

export function businessRunInputs(graph: unknown, materialInputs: string[], value: unknown): string[] {
  if (value === undefined) return materialInputs;
  const parameters = record(value);
  if (!parameters) throw new BusinessRunParameterError("运行参数须为对象");
  const fields = businessRunParameters(graph);
  if (!fields.length) throw new BusinessRunParameterError("此生产单元没有声明可填写的运行参数");
  const required = record(record(graph)?.inputSchema)?.required;
  const keys = new Set(fields.map(({ key }) => key));
  if (Array.isArray(required) && required.some((key) => typeof key !== "string" || !keys.has(key))) {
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
    inputs.push(`${field.key}=${String(parameter)}`);
  }
  return inputs;
}
