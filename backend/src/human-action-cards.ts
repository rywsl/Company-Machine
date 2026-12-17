import { validateOperatorSandboxGrant } from "./runtime-revisions";
import { getActivePlatformSettings } from "./platform-settings";

export type HumanActionCardKind = "secret_request" | "browser_authorization" | "foreman_unavailable" | "foreman_failed" | "foreman_question" | "capability_resolution" | "constitution_request" | "harness_credential" | "constitution_proposal";
export type HumanActionCardStatus = "open" | "claimed" | "answered" | "validated" | "applied" | "cancelled" | "expired" | "rejected";

export interface HumanActionCard {
  id: string;
  correlationId: string;
  kind: HumanActionCardKind;
  status: HumanActionCardStatus;
  businessSystemId?: string;
  projectId?: string;
  sourceRef?: string;
  title: string;
  summary: string;
  detail?: string;
  payload: Record<string, unknown>;
  answerSchema: Record<string, unknown>;
  idempotencyKey: string;
  expiresAt?: string;
  claimExpiresAt?: string;
  claimToken?: string;
  claimedBy?: string;
  answer?: Record<string, unknown>;
  answeredBy?: string;
  createdAt: string;
  updatedAt: string;
  /** Presentation hints are persisted inside payload for old database compatibility. */
  priority?: "normal" | "important" | "blocking";
  presentation?: "inline" | "modal" | "inbox";
  deferredUntil?: string;
  affectedRoutes?: Array<{ label: string; page: string; params?: Record<string, string> }>;
}

function boundedSeconds(value: string | undefined, fallback: number, maximum: number): number {
  const parsed = value === undefined ? Number.NaN : Number(value);
  return Number.isFinite(parsed) && parsed >= 0 && parsed <= maximum ? Math.trunc(parsed) : fallback;
}

/** Delay before a missing Foreman becomes a user-facing card. Zero preserves immediate handling. */
export function foremanUnavailableGraceSeconds(env: NodeJS.ProcessEnv = process.env): number {
  if (env.MAO_FOREMAN_UNAVAILABLE_GRACE_S !== undefined) {
    return boundedSeconds(env.MAO_FOREMAN_UNAVAILABLE_GRACE_S, 0, 86_400);
  }
  return getActivePlatformSettings(env).sandbox.foremanUnavailableGraceSeconds;
}

/** Lifetime of an unanswered card. Zero disables automatic expiry. */
export function humanActionCardTtlSeconds(env: NodeJS.ProcessEnv = process.env): number {
  return boundedSeconds(env.MAO_HUMAN_ACTION_CARD_TTL_S, 7 * 86_400, 31 * 86_400);
}

/** Lease duration for a claimed card before it is returned to the open queue. */
export function humanActionClaimTimeoutSeconds(env: NodeJS.ProcessEnv = process.env): number {
  return boundedSeconds(env.MAO_HUMAN_ACTION_CLAIM_TIMEOUT_S, 15 * 60, 7 * 86_400);
}

export function validateHumanActionAnswer(card: Pick<HumanActionCard, "kind" | "payload">, input: unknown): Record<string, unknown> {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("HUMAN_ACTION_ANSWER_INVALID");
  const value = input as Record<string, unknown>;
  if (card.kind === "secret_request") {
    if (typeof value.value !== "string" || !value.value) throw new Error("HUMAN_ACTION_SECRET_REQUIRED");
    return { state: "available", request_id: card.payload.request_id };
  }
  if (card.kind === "harness_credential") {
    if (value.action === "defer") return { action: "defer" };
    const source = typeof value.api_key_profile_id === "string" ? value.api_key_profile_id.trim() : "";
    const delegate = value.delegate_unit_id !== undefined || value.delegate_profile_id !== undefined;
    if (value.api_key_profile_id !== undefined && (!source || value.value !== undefined)) throw new Error("HUMAN_ACTION_ANSWER_INVALID");
    if (!source && (typeof value.value !== "string" || !value.value.trim())) throw new Error("HUMAN_ACTION_SECRET_REQUIRED");
    if (delegate && (!source || typeof value.delegate_unit_id !== "string" || !value.delegate_unit_id
      || typeof value.delegate_profile_id !== "string" || !value.delegate_profile_id)) throw new Error("HUMAN_ACTION_ANSWER_INVALID");
    return {
      action: "set_credential",
      role: card.payload.role,
      runtime: card.payload.runtime,
      ...(source && { api_key_profile_id: source }),
      ...(delegate && { delegate_unit_id: value.delegate_unit_id, delegate_profile_id: value.delegate_profile_id }),
      model: typeof value.model === "string" && value.model.trim() ? value.model.trim() : card.payload.model,
      base_url: typeof value.base_url === "string" ? value.base_url.trim() : card.payload.base_url,
    };
  }
  if (card.kind === "constitution_proposal") {
    const action = value.action;
    if (action !== "approve" && action !== "reject" && action !== "defer") throw new Error("HUMAN_ACTION_OPTION_INVALID");
    const comment = typeof value.comment === "string" ? redactHumanActionText(value.comment)?.slice(0, 2000) : undefined;
    return { action, ...(comment ? { comment } : {}) };
  }
  const action = value.action;
  if (card.kind === "foreman_question") {
    if (value.action === "defer") return { action: "defer" };
    if (value.action !== "select" || typeof value.value !== "string" || !value.value.trim()) throw new Error("HUMAN_ACTION_OPTION_INVALID");
    const options = Array.isArray(card.payload.options) ? card.payload.options : [];
    const allowed = options.flatMap((option) => {
      if (typeof option === "string") return [option];
      if (option && typeof option === "object" && !Array.isArray(option) && typeof (option as Record<string, unknown>).value === "string") return [(option as Record<string, unknown>).value as string];
      return [];
    });
    const selected = value.value.trim();
    const allowCustomInput = card.payload.allowCustomInput === true || card.payload.allow_custom === true;
    if (!allowed.includes(selected) && !allowCustomInput) throw new Error("HUMAN_ACTION_OPTION_INVALID");
    if (selected.length > 4000) throw new Error("HUMAN_ACTION_OPTION_INVALID");
    return { action: "select", value: selected };
  }
  const allowed = card.kind === "foreman_unavailable" ? ["configure", "acknowledge", "defer"]
    : card.kind === "foreman_failed" ? ["retry", "acknowledge", "defer"]
      : card.kind === "capability_resolution" ? ["provision_trusted_image", "narrow_grant", "deny_and_adapt_operator", "human_policy_change", "defer"]
        : card.kind === "constitution_request" ? ["submit", "defer"] : [];
  if (typeof action !== "string" || !allowed.includes(action)) throw new Error("HUMAN_ACTION_OPTION_INVALID");
  if (card.kind === "capability_resolution" && action === "provision_trusted_image") {
    if (typeof value.image !== "string" || !/^.+@sha256:[a-f0-9]{64}$/i.test(value.image.trim())) throw new Error("HUMAN_ACTION_IMAGE_DIGEST_REQUIRED");
    return { action, image: value.image.trim() };
  }
  if (card.kind === "capability_resolution" && action === "narrow_grant") {
    if (!value.grant || typeof value.grant !== "object" || Array.isArray(value.grant)) throw new Error("HUMAN_ACTION_GRANT_REQUIRED");
    return { action, grant: value.grant };
  }
  if (card.kind === "constitution_request" && action === "submit") {
    const option = value.option;
    if (typeof option !== "string" || !["tighten_boundary", "expand_capability", "change_policy", "other"].includes(option)) throw new Error("HUMAN_ACTION_CONSTITUTION_OPTION_INVALID");
    if (value.comment !== undefined && (typeof value.comment !== "string" || value.comment.length > 2000)) throw new Error("HUMAN_ACTION_COMMENT_INVALID");
    const comment = typeof value.comment === "string" ? redactHumanActionText(value.comment) : undefined;
    return { action, option, ...(comment ? { comment } : {}) };
  }
  return { action };
}

export function redactHumanActionText(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  return value.replace(/(api[_-]?key|secret|token|password|authorization|cookie)\s*[:=]\s*\S+/gi, "$1=[REDACTED]");
}
