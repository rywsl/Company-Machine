import { FactoryError } from "./legacy/errors";
import { canonicalBytes, digestBytes } from "./legacy/foundation";
import type { BusinessUnit, OperatorSignalKind, OperatorSignalSeverity, UnitRun } from "./models";
import type { OperatorSignalInput } from "./db";
import { validateOperatorSandboxGrant } from "./runtime-revisions";
import { operatorLoginSignal } from "./operator-browser-login";
import { executionFaultReason, operatorFaultSignal } from "./operator-faults";
import { sanitizePortableText } from "./portable-sanitizer";

const signalKinds = new Set<OperatorSignalKind>([
  "permission_request", "secret_request", "resource_request", "blocked", "failed", "artifact_produced", "completed", "question",
]);
const severities = new Set<OperatorSignalSeverity>(["info", "warning", "blocking", "error"]);
const executionReasons = new Set(["rate_limit", "timeout", "dependency_unavailable", "temporary_unavailable", "script_failed", "retry_exhausted"]);

function invalid(field: string): never {
  throw new FactoryError("OPERATOR_SIGNAL_INVALID",
    `OPERATOR_SIGNAL_INVALID: ${field}. Example: {"kind":"question","summary":"Select the currency","requires_action":true}`, { field });
}

export type OperatorQuestion = {
  attempt: number;
  options: { value: string; label: string }[];
  allowCustomInput: boolean;
};

function choices(raw: unknown) {
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || !raw.length || raw.length > 100) invalid("options");
  const seen = new Set<string>();
  return raw.map((item) => {
    const value = typeof item === "string" ? item.trim() : typeof item?.value === "string" ? item.value.trim() : "";
    const label = typeof item === "string" ? value : typeof item?.label === "string" ? item.label.trim() : "";
    if (!value || value.length > 4000 || !label || label.length > 4000 || seen.has(value)) invalid("options");
    seen.add(value);
    return { value, label };
  });
}

export function operatorSignalForTurn(unit: BusinessUnit, run: UnitRun, source: "harness" | "script",
  value: Record<string, unknown>, questionRound = 0, programReason?: string): OperatorSignalInput {
  const nested = value.metadata;
  const raw = nested && typeof nested === "object" && !Array.isArray(nested) ? { ...value, ...nested } : value;
  const field = (snake: string, camel: string) => {
    if (raw[snake] !== undefined && raw[camel] !== undefined && JSON.stringify(raw[snake]) !== JSON.stringify(raw[camel])) invalid(snake);
    return raw[snake] === undefined ? raw[camel] : raw[snake];
  };
  const text = (v: unknown, key: string) => {
    if (v === undefined) return;
    if (typeof v !== "string" || v.length > 4000) invalid(key);
    return v.trim() || undefined;
  };
  const kind = (raw.kind === undefined ? "question" : raw.kind) as OperatorSignalKind;
  if (!signalKinds.has(kind)) invalid("kind");
  const login = field("browser_authorization", "browserAuthorization");
  if (login !== undefined) {
    if (kind !== "resource_request" || field("requires_action", "requiresAction") === false) invalid("browserAuthorization");
    return operatorLoginSignal(unit, run, login);
  }
  const summary = text(raw.summary ?? raw.message ?? raw.text, "summary");
  if (!summary) invalid("summary");
  const requested = field("requires_action", "requiresAction");
  if (requested !== undefined && typeof requested !== "boolean") invalid("requires_action");
  const notification = kind === "completed" || kind === "artifact_produced";
  const severity = (raw.severity === undefined
    ? (requested ?? !notification) ? (kind === "failed" ? "error" : "blocking") : "info"
    : raw.severity) as OperatorSignalSeverity;
  if (!severities.has(severity)) invalid("severity");
  const requiresAction = severity === "blocking" || severity === "error";
  if (requested !== undefined && requiresAction !== requested) invalid("severity/requires_action");
  const refs = raw.refs ?? [];
  if (!Array.isArray(refs) || refs.some(ref => typeof ref !== "string" || !ref.trim())) invalid("refs");
  // Use the durable program cause ahead of model wording. An independent login,
  // permission or resource request keeps its own authorization flow.
  const reported = typeof raw.reason === "string" && executionReasons.has(raw.reason) ? raw.reason : undefined;
  if (requiresAction && (kind === "blocked" || kind === "failed" || kind === "question" && (reported || programReason))) {
    const cause = programReason ?? reported ?? "script_failed";
    const detail = text(raw.detail, "detail");
    return operatorFaultSignal(unit, run, { reason: executionFaultReason, execution: {
      cause, summary: sanitizePortableText(summary), detail: detail && sanitizePortableText(detail),
      refs: refs.map(ref => sanitizePortableText(ref)),
    } });
  }
  const permission = field("permission_request", "permissionRequest");
  if (permission !== undefined && kind !== "permission_request") invalid("permission_request");
  let permissionRequest;
  try { permissionRequest = permission === undefined ? undefined : validateOperatorSandboxGrant(permission); }
  catch { invalid("permission_request"); }
  const options = choices(raw.options);
  const allowCustomInput = field("allow_custom", "allowCustomInput");
  if ((allowCustomInput !== undefined && typeof allowCustomInput !== "boolean") || (allowCustomInput === false && !options.length)) invalid("allow_custom");
  if (kind !== "question" && (options.length || allowCustomInput !== undefined)) invalid("kind/options");
  const question = kind === "question" ? { attempt: run.attempt, options, allowCustomInput: allowCustomInput !== false } : undefined;
  const detail = text(raw.detail, "detail");
  const requiredResource = text(field("required_resource", "requiredResource"), "required_resource");
  const requestedAction = text(field("requested_action", "requestedAction"), "requested_action");
  // Never trust caller-supplied identity/scope. A notification cannot suppress an escalation.
  const requestId = text(field("request_id", "requestId") ?? field("dedupe_key", "dedupeKey"), "requestId");
  const content = [summary, detail ?? null, requiredResource ?? null, requestedAction ?? null, [...refs].sort(), severity,
    permissionRequest ? JSON.parse(JSON.stringify(permissionRequest)) : null, question ?? null, question ? questionRound : 0];
  const dedupeKey = digestBytes(canonicalBytes([run.id, run.attempt, kind, requiresAction, requestId ?? content]));
  return { runId: run.runId, unitRunId: run.id, unitId: unit.id, businessSystemId: unit.businessSystemId,
    projectId: unit.projectId, source, kind, severity, summary, detail, refs, permissionRequest, requestedAction, requiredResource,
    requiresAction, dedupeKey, ...(question && { question }) };
}
