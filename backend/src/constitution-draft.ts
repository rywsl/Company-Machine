import { inspectConstitutionSource, validateConstitutionMrl, type ConstitutionValidationResult } from "./mrl-governance-api";

export interface ConstitutionDraftRecord {
  naturalText: string;
  variables: Array<{ name: string; label?: string; type?: string; value?: unknown; editable?: boolean }>;
  references: Array<Record<string, unknown>>;
  compiledMrl: string;
  compiledDigest: string;
  diagnostics: ConstitutionValidationResult["diagnostics"];
  status: "valid" | "invalid" | "pending_review";
  sourceRevision?: string;
  foremanReconciledAt?: string;
}

export function buildConstitutionDraft(input: Record<string, unknown>, currentSource = "", now?: string): { draft?: ConstitutionDraftRecord; check: ConstitutionValidationResult; error?: string } {
  const naturalText = typeof input.natural_text === "string" ? input.natural_text.trim() : typeof input.naturalText === "string" ? input.naturalText.trim() : "";
  if (!naturalText) return { check: validateConstitutionMrl(""), error: "natural_text is required" };
  const variables = Array.isArray(input.variables) ? input.variables.filter((item): item is Record<string, unknown> => Boolean(item && typeof item === "object" && !Array.isArray(item))).slice(0, 128).map((item) => ({
    name: typeof item.name === "string" ? item.name : "parameter",
    label: typeof item.label === "string" ? item.label : undefined,
    type: typeof item.type === "string" ? item.type : undefined,
    value: item.value,
    editable: item.editable !== false,
  })) : [];
  const references = Array.isArray(input.references) ? input.references.filter((item): item is Record<string, unknown> => Boolean(item && typeof item === "object" && !Array.isArray(item))).slice(0, 32) : [];
  const compiledMrl = typeof input.compiled_mrl === "string" ? input.compiled_mrl : typeof input.mrl_source === "string" ? input.mrl_source : typeof input.source === "string" ? input.source : "";
  if (!compiledMrl.trim()) {
    const currentCheck = currentSource.trim() ? validateConstitutionMrl(currentSource) : validateConstitutionMrl("");
    return { check: currentCheck, draft: {
      naturalText: naturalText.slice(0, 100_000), variables, references, compiledMrl: currentSource,
      compiledDigest: currentCheck.digest, diagnostics: [], status: "pending_review",
      foremanReconciledAt: undefined,
    } };
  }
  const check = validateConstitutionMrl(compiledMrl);
  if (!check.ok) return { check, error: "compiled_mrl failed MRL validation" };
  const previous = currentSource ? inspectConstitutionSource(".", { source: currentSource }) : undefined;
  return { check, draft: {
    naturalText: naturalText.slice(0, 100_000), variables, references, compiledMrl,
    compiledDigest: check.digest, diagnostics: check.diagnostics, status: "valid",
    sourceRevision: previous?.digest,
    foremanReconciledAt: now,
  } };
}

