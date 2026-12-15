export const productionId = (value: unknown): value is string =>
  typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9_.:@-]{0,191}$/.test(value);

export const productionReference = (value: unknown): value is string => {
  if (typeof value !== "string" || !value.trim() || value !== value.trim()) return false;
  try {
    const decoded = decodeURIComponent(value);
    return !/^(?:[\\/]|[a-z]:[\\/]|(?:file|vault|secret):)|\\|(?:^|\/)\.\.?(?:\/|$)|[\x00-\x1f]/i.test(decoded)
      && !/^[^:/]+:\/{2}(?:\/|$)/.test(decoded);
  } catch { return false; }
};

export const productionArguments = {
  "business.artifact.record": { projectId: "project", unitId: "unit:collect", kind: "captured", ref: "artifact://captured/1", summary: "采集产物" },
  "business.material.register": { projectId: "project", kind: "source", ref: "material://source/1", summary: "输入材料" },
  "business.conversion.register": { systemId: "system", sourceUnitId: "unit:collect", sourcePortId: "captured", targetUnitId: "unit:review", targetPortId: "source", materialKind: "captured" },
  "business.operator.ensure": { systemId: "system", stageKey: "review", name: "复核" },
};

export function productionArgumentError(op: string, input: Record<string, unknown>) {
  if (!Object.hasOwn(productionArguments, op)) return;
  const example = productionArguments[op as keyof typeof productionArguments];
  const fields = Object.keys(example).filter((field) => {
    const value = input[field];
    if (field.endsWith("Id") || field === "stageKey") return !productionId(value);
    if (field === "ref") return !productionReference(value);
    return typeof value !== "string" || !value.trim();
  });
  for (const key of ["unitId", "runId", "unitRunId"]) {
    if (!(key in example) && input[key] !== undefined && !productionId(input[key])) fields.push(key);
  }
  for (const key of ["inputs", "outputs", "lineage"]) {
    const values = input[key];
    if (values !== undefined && (!Array.isArray(values) || !values.every(productionReference))) fields.push(key);
  }
  if (op === "business.operator.ensure" && input.requestSystemReview !== undefined && typeof input.requestSystemReview !== "boolean") fields.push("requestSystemReview");
  if (input.supersedes !== undefined && !productionReference(input.supersedes)) fields.push("supersedes");
  if (!fields.length) return;
  const code = op === "business.conversion.register" ? "BUSINESS_CONVERSION_SCHEMA_INVALID"
    : op === "business.operator.ensure" ? "BUSINESS_OPERATOR_SCHEMA_INVALID"
    : fields.includes("unitId") && !input.unitId ? "BUSINESS_ARTIFACT_UNIT_REQUIRED" : "BUSINESS_ARTIFACT_SCHEMA_INVALID";
  return { code, op, fields, field: fields[0], example,
    message: op + " 缺少参数或格式无效 " + fields.join(", "),
    format: "实体 ID 用字母或数字开头，可含 . _ : @ - 。物料引用可用 material://source/1、artifact://captured/1 或业务引用，禁止本地路径及秘密引用。" };
}
