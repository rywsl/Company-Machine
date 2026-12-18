import { getActivePlatformSettings, type PlatformLocale } from "./platform-settings";
import { renderPrompt, prompts } from "./prompt-library";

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

export function productionExamples(locale: PlatformLocale, library = prompts) {
  const renderPrompt = library.render.bind(library);
  return {
    "business.artifact.record": { projectId: "project", unitId: "unit:collect", kind: "captured", ref: "artifact://captured/1", summary: renderPrompt("management.example.business.artifact.record.summary", locale) },
    "business.material.register": { projectId: "project", kind: "source", ref: "material://source/1", summary: renderPrompt("management.example.business.material.register.summary", locale) },
    "business.conversion.register": { systemId: "system", sourceUnitId: "unit:collect", sourcePortId: "captured", targetUnitId: "unit:review", targetPortId: "source", materialKind: "captured" },
    "business.operator.ensure": { systemId: "system", stageKey: "review", name: renderPrompt("management.example.business.operator.ensure.name", locale) },
  };
}
export const productionArguments = productionExamples("zh-CN");

export function productionArgumentError(op: string, input: Record<string, unknown>, promptLocale?: PlatformLocale) {
  if (!Object.hasOwn(productionArguments, op)) return;
  const operation = op as keyof typeof productionArguments;
  const example = productionArguments[operation];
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
  const locale = promptLocale ?? getActivePlatformSettings().promptLocale;
  return { code, op, fields, field: fields[0], example: productionExamples(locale)[operation],
    message: renderPrompt("management.production.error", locale, { op, fields: fields.join(", ") }),
    format: renderPrompt("management.production.format", locale) };
}
