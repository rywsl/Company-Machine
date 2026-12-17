import { redactHumanActionText, validateHumanActionAnswer, type HumanActionCard } from "./human-action-cards";
import { builtinConstitutionSource, inspectConstitutionSource, validateConstitutionMrl } from "./mrl-governance-api";
import { FactoryError } from "./legacy/errors";
import type { ConstitutionDraftRecord } from "./constitution-draft";
import { readConfiguredConstitutionAuthority } from "./constitution-authority";
import { basicConstitutionText } from "./constitution-text";
import type { AsyncStateDatabase, StateDatabase } from "./state-database";

export const constitutionActiveKey = "constitution_mrl";
export const constitutionDraftKey = "constitution_mrl_draft";
export const constitutionLegacyKey = "constitution_mrl_legacy";
export const constitutionLockKey = "constitution_mrl_lock";

type PlatformRecord = { value: Record<string, unknown>; updatedAt: string };

export function authenticatedConstitutionAdministrator(request: Request): boolean {
  return Boolean((process.env.MAO_AUTH_TOKEN?.trim() || process.env.MAO_AUTH_SCOPES_JSON?.trim())
    && request.headers.get("authorization")?.startsWith("Bearer "));
}

export function constitutionView(root: string, stored?: PlatformRecord, draft?: PlatformRecord) {
  const ledger = readConfiguredConstitutionAuthority();
  const head = ledger?.entries.at(-1);
  const source = ledger?.source ?? builtinConstitutionSource();
  const active = inspectConstitutionSource(root, { source, updatedAt: head?.signedAt });
  const legacy = typeof stored?.value.source === "string" && stored.value.source !== source;
  return { ...active, sourceKind: ledger ? active.sourceKind : "builtin_reference" as const, version: head?.version ?? 0,
    proposalId: head?.proposalId, draft: draft?.value.draft ?? stored?.value.draft, ...(legacy && { legacyReviewRequired: true }) };
}

// The latest draft can already belong to a different round. Only the signed
// proposal identifies the original conversation for the current constitution.
export async function describedConstitution(db: StateDatabase | AsyncStateDatabase, current: ReturnType<typeof constitutionView>) {
  const { proposalId, ...view } = current;
  if (proposalId) {
    const row = await db.query<{ payload: string; summary: string; body: string | null; metadata: string | null }>(`
      SELECT card.payload, card.summary, message.body, message.metadata FROM human_action_cards card
      LEFT JOIN foreman_outbox inbox ON inbox.id=card.source_ref
      LEFT JOIN business_talk_messages message ON message.id=inbox.message_id
      WHERE card.id=? AND card.kind='constitution_proposal'`).get(proposalId);
    if (row && JSON.parse(row.payload).digest === view.digest) {
      if (row.body && row.metadata && JSON.parse(row.metadata).constitution_draft === true) {
        const text = row.body.replace(/^请处理新的宪法自然语言草案。用 platform\.constitution\.draft\.save 编译校验，再提交签批卡。\r?\n/, "");
        return { ...view, naturalText: redactHumanActionText(text)! };
      }
      if (row.summary && row.summary !== "宪法 MRL 修订草案" && row.summary !== "厂长提交宪法 MRL 修订草案") {
        return { ...view, naturalText: row.summary };
      }
    }
  }
  const rules = view.source.trim().startsWith(builtinConstitutionSource().trim()) ? [basicConstitutionText] : [];
  for (const limit of view.limits) {
    if (limit.name === "station_budget_usd") rules.push(`每个工位的预算不得超过 ${limit.value} 美元。`);
    if (limit.name === "line_budget_usd") rules.push(`每条产线的预算不得超过 ${limit.value} 美元。`);
  }
  return { ...view, naturalText: rules.join("\n") || "工厂遵循已签署的自定义宪法。" };
}

export function webConstitution(view: Awaited<ReturnType<typeof describedConstitution>>) {
  const version = view.digest.slice(0, 19);
  return {
    available: view.available, status: view.status, epoch: view.updatedAt ? version : null, version,
    recent_change: view.updatedAt ? { kind: "constitution.updated", at: view.updatedAt, digest: view.digest } : null,
    naturalText: view.naturalText, source_kind: view.sourceKind, limits: view.limits,
  };
}

export function constitutionDraftUpdate(previous: Record<string, unknown> | undefined, inboxId: string, input: Record<string, unknown>, current: ReturnType<typeof constitutionView>) {
  const draft = previous?.draft as ConstitutionDraftRecord | undefined;
  const compiled = input.compiled_mrl;
  if (!draft || previous?.inboxId !== inboxId || typeof previous.initiator !== "string" || previous.baseDigest !== current.digest || previous.baseVersion !== current.version
    || input.natural_text !== draft.naturalText || typeof compiled !== "string" || !compiled.trim()) {
    throw new FactoryError("CONSTITUTION_DRAFT_STALE", "请处理当前真人发起的宪法草案");
  }
  return { natural_text: draft.naturalText, variables: draft.variables, references: draft.references, compiled_mrl: compiled };
}

export function constitutionProposalOrigin(previous: Record<string, unknown> | undefined, inboxId: string, source: string, current: ReturnType<typeof constitutionView>) {
  const draft = previous?.draft as ConstitutionDraftRecord | undefined;
  if (previous?.inboxId !== inboxId || typeof previous.initiator !== "string" || previous.baseDigest !== current.digest || previous.baseVersion !== current.version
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
    payload: { source, previous_source: current.source, base_digest: current.digest, base_version: current.version, initiator, digest: check.digest, rules: check.rules, limits: check.limits, inbox_id: inboxId },
    answerSchema: { type: "object", required: ["action"], properties: { action: { enum: ["approve", "reject", "defer"] }, comment: { type: "string", maxLength: 2000 } } },
    idempotencyKey: `constitution-proposal:${current.version}:${current.digest}:${check.digest}:${inboxId ?? id}`,
  } };
}

export function constitutionSignoff(card: HumanActionCard, token: string, input: unknown, by: string, now: string) {
  const conflict = () => new FactoryError("CONSTITUTION_SIGNOFF_INVALID", "宪法签批领取已失效");
  if (!token || card.claimToken !== token || card.claimedBy !== by) throw conflict();
  let answer: Record<string, unknown>;
  try { answer = validateHumanActionAnswer(card, input); }
  catch { throw new FactoryError("HUMAN_ACTION_ANSWER_INVALID", "宪法签批回答格式无效"); }
  if (card.status === "answered" && card.answeredBy === by && card.answer?.action === answer.action) return { answer, replay: true as const };
  if (card.status !== "claimed" || (card.claimExpiresAt && card.claimExpiresAt <= now) || (card.expiresAt && card.expiresAt <= now)) throw conflict();
  if (answer.action !== "approve") return { answer };
  const source = typeof card.payload.source === "string" ? card.payload.source : "";
  const check = validateConstitutionMrl(source);
  if (!check.ok || check.digest !== card.payload.digest) throw new FactoryError("CONSTITUTION_MRL_INVALID", "宪法 MRL 校验未通过");
  const ledger = readConfiguredConstitutionAuthority();
  const revision = ledger?.entries.find(entry => entry.proposalId === card.id && entry.digest === check.digest);
  if (!ledger || !revision) throw new FactoryError("CONSTITUTION_HOST_SIGNATURE_REQUIRED", "此草案等待宿主宪法签批");
  const baseDigest = revision.version === 1 ? validateConstitutionMrl(ledger.trust.baseline).digest : ledger.entries[revision.version - 2].digest;
  if (typeof card.payload.initiator !== "string" || card.payload.base_digest !== baseDigest || card.payload.base_version !== revision.version - 1) {
    throw new FactoryError("CONSTITUTION_PROPOSAL_STALE", "宪法签批所依据的版本已变化，请重新提交草案");
  }
  return { answer, revision, check };
}
