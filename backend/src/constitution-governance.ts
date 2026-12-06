import { validateHumanActionAnswer, type HumanActionCard } from "./human-action-cards";
import { inspectConstitutionSource, validateConstitutionMrl } from "./mrl-governance-api";
import { FactoryError } from "./legacy/errors";
import type { ConstitutionDraftRecord } from "./constitution-draft";

export const constitutionActiveKey = "constitution_mrl";
export const constitutionDraftKey = "constitution_mrl_draft";
export const constitutionLegacyKey = "constitution_mrl_legacy";
export const constitutionLockKey = "constitution_mrl_lock";

type PlatformRecord = { value: Record<string, unknown>; updatedAt: string };

export function constitutionView(root: string, stored?: PlatformRecord, draft?: PlatformRecord) {
  const legacy = stored?.value.draft === undefined ? undefined : stored;
  const source = typeof stored?.value.source === "string" ? stored.value.source : undefined;
  const active = inspectConstitutionSource(root, source && !legacy ? { source, updatedAt: stored?.updatedAt } : null, legacy ? source : undefined);
  return { ...active, draft: draft?.value.draft ?? legacy?.value.draft, ...(legacy && { legacyReviewRequired: true }) };
}

export function constitutionDraftUpdate(previous: Record<string, unknown> | undefined, inboxId: string, input: Record<string, unknown>, activeDigest: string) {
  const draft = previous?.draft as ConstitutionDraftRecord | undefined;
  const compiled = input.compiled_mrl;
  if (!draft || previous?.inboxId !== inboxId || typeof previous.initiator !== "string" || previous.baseDigest !== activeDigest
    || input.natural_text !== draft.naturalText || typeof compiled !== "string" || !compiled.trim()) {
    throw new FactoryError("CONSTITUTION_DRAFT_STALE", "请处理当前真人发起的宪法草案");
  }
  return { natural_text: draft.naturalText, variables: draft.variables, references: draft.references, compiled_mrl: compiled };
}

export function constitutionProposalOrigin(previous: Record<string, unknown> | undefined, inboxId: string, source: string, digest: string) {
  const draft = previous?.draft as ConstitutionDraftRecord | undefined;
  if (previous?.inboxId !== inboxId || typeof previous.initiator !== "string" || previous.baseDigest !== digest
    || draft?.status !== "valid" || draft.compiledMrl !== source) {
    throw new FactoryError("CONSTITUTION_DRAFT_STALE", "请先处理当前真人发起的宪法草案");
  }
  return previous.initiator;
}

export function constitutionProposal(source: string, summary: string, current: ReturnType<typeof constitutionView>, initiator: string, inboxId: string | undefined, id: string) {
  const check = validateConstitutionMrl(source);
  if (!check.ok) return { check };
  return { check, card: {
    kind: "constitution_proposal" as const,
    title: "确认签署宪法 MRL 修订草案",
    summary,
    detail: `已通过 MRL 静态检查（${check.rules} 条规则，${check.limits.length} 项数值上限）。`,
    sourceRef: inboxId,
    payload: { source, previous_source: current.source, base_digest: current.digest, initiator, digest: check.digest, rules: check.rules, limits: check.limits, inbox_id: inboxId },
    answerSchema: { type: "object", required: ["action"], properties: { action: { enum: ["approve", "reject", "defer"] }, comment: { type: "string", maxLength: 2000 } } },
    idempotencyKey: `constitution-proposal:${current.digest}:${check.digest}:${inboxId ?? id}`,
  } };
}

export function constitutionSignoff(card: HumanActionCard, token: string, input: unknown, by: string, now: string, activeDigest: string) {
  const conflict = () => new FactoryError("CONSTITUTION_SIGNOFF_INVALID", "宪法签批领取已失效");
  if (!token || card.claimToken !== token || card.claimedBy !== by) throw conflict();
  let answer: Record<string, unknown>;
  try { answer = validateHumanActionAnswer(card, input); }
  catch { throw new FactoryError("HUMAN_ACTION_ANSWER_INVALID", "宪法签批回答格式无效"); }
  if (card.status === "answered" && card.answeredBy === by && card.answer?.action === answer.action) return { answer, replay: true as const };
  if (card.status !== "claimed" || (card.claimExpiresAt && card.claimExpiresAt <= now) || (card.expiresAt && card.expiresAt <= now)) throw conflict();
  if (answer.action !== "approve") return { answer };
  if (typeof card.payload.initiator !== "string" || card.payload.base_digest !== activeDigest) {
    throw new FactoryError("CONSTITUTION_PROPOSAL_STALE", "宪法签批所依据的版本已变化，请重新提交草案");
  }
  const source = typeof card.payload.source === "string" ? card.payload.source : "";
  const check = validateConstitutionMrl(source);
  if (!check.ok || check.digest !== card.payload.digest) throw new FactoryError("CONSTITUTION_MRL_INVALID", "宪法 MRL 校验未通过");
  return { answer, active: { source, digest: check.digest, by, proposalId: card.id }, check };
}
