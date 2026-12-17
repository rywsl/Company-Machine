import type { AsyncBusinessStore } from "./async-db";
import type { SqliteStore } from "./db";
import { harnessEndpointEnv, officialHarness } from "./harness";
import type { HumanActionCard } from "./human-action-cards";
import { harnessConfigurationProfileId, operatorProfileRuntime } from "./operator-binding";
import type { BusinessUnit } from "./models";
import { modelCredentialEndpoint, operatorCredentialKey, resolveOperatorCredentialGrant, type OperatorCredentialGrant } from "./operator-credential-delegation";
import type { AsyncSecretProvider } from "./storage-bun-sql";
import { isDeploymentVaultReference } from "./vault";

type Store = SqliteStore | AsyncBusinessStore;
type CredentialOption = {
  profile_id: string;
  model: string;
  base_url: string;
  delegation?: { unit_id: string; unit_name: string; system_id: string; system_name: string; profile_id: string };
};
type Choice = { option: CredentialOption; ref: string; grant?: OperatorCredentialGrant };

function credentialTarget(input: Record<string, unknown>) {
  const role = input.role === "operator" || input.role === "foreman" ? input.role : undefined;
  const definition = typeof input.runtime === "string" ? officialHarness(input.runtime) : undefined;
  if (!role || !definition) return;
  const id = harnessConfigurationProfileId(role, definition.id, input.profile_id);
  if (id) return { id, role, definition } as const;
}

export function harnessCredentialPrompt(input: Record<string, unknown>, summary?: string, inboxId?: string) {
  const target = credentialTarget(input);
  if (!target) return;
  const { id, role, definition } = target;
  return {
    kind: "harness_credential" as const,
    title: `${definition.displayName} 凭据配置`,
    summary: summary || `为 ${role === "foreman" ? "厂长 (Foreman)" : "操作工 (Operator)"} 配置 ${definition.displayName} 保险箱凭据`,
    detail: "密钥由保险箱保管，不会进入对话或日志。",
    sourceRef: inboxId,
    payload: {
      role, runtime: definition.id, display_name: definition.displayName, inbox_id: inboxId,
      ...(input.profile_id !== undefined && { profile_id: id }),
      model: typeof input.model === "string" ? input.model : undefined,
      base_url: typeof input.base_url === "string" ? input.base_url : undefined,
    },
    answerSchema: {
      type: "object", oneOf: [{ required: ["value"] }, { required: ["api_key_profile_id"] }],
      properties: {
        value: { type: "string", minLength: 1 }, api_key_profile_id: { type: "string", minLength: 1 },
        model: { type: "string" }, base_url: { type: "string" },
        delegate_unit_id: { type: "string" }, delegate_profile_id: { type: "string" },
      },
    },
    idempotencyKey: input.profile_id === undefined
      ? `harness-credential:${id}:${inboxId ?? "manual"}`
      : `harness-credential-profile:${id}:${inboxId ?? "manual"}`,
  };
}

export function operatorCredentialWait(unit: BusinessUnit, profile: { id: string; role: string; runtime: string; model?: string } | undefined,
  baseUrl: string | undefined, inboxId: string, signalId: string, at: string) {
  const endpoint = modelCredentialEndpoint(baseUrl);
  if (!endpoint || !profile || profile.role !== "operator" || profile.runtime !== "codex" || unit.profileId !== profile.id
    || operatorProfileRuntime(profile.id) !== "codex" || unit.status === "archived") return;
  const prompt = harnessCredentialPrompt({ role: profile.role, runtime: profile.runtime, profile_id: profile.id,
    model: profile.model, base_url: endpoint }, `请为工位「${unit.name}」的专用 Codex 配置 ${profile.id} 授权模型凭据`, inboxId);
  if (!prompt) return;
  const card = { ...prompt, businessSystemId: unit.businessSystemId, projectId: unit.projectId,
    payload: { ...prompt.payload, unit_id: unit.id } };
  const changes: [string, ...string[]][] = [
    ["UPDATE foreman_outbox SET status='done',business_status='blocked_input',business_reason='operator-codex-credential-required',completed_at=?,last_event_at=?,elapsed_ms=0 WHERE id=? AND status='queued'", at, at, inboxId],
    ["UPDATE action_requests SET status='waiting_human' WHERE source_id=? AND foreman_inbox_id=?", signalId, inboxId],
    ["UPDATE operator_faults SET status='waiting_human' WHERE signal_id=?", signalId],
  ];
  return { card, changes };
}

// Reopen only this attempt's original diagnosis. Its claim fences concurrent wakeups.
export function wakeCredentialDiagnosis(inboxId: string, at: string): [string, ...string[]][] {
  const target = `SELECT s.id FROM operator_foreman_signals s JOIN unit_runs u ON u.id=s.unit_run_id AND u.attempt=s.attempt
    WHERE s.foreman_inbox_id=? AND s.status IN ('queued','acknowledged')
      AND u.status='waiting_resources' AND u.error='operator-codex-credential-required'`;
  return [
    [`UPDATE foreman_outbox SET status='queued',business_status='not_started',
  business_reason='operator-credential-answered',queued_at=?,completed_at=NULL,elapsed_ms=NULL
  WHERE id=? AND status='done' AND business_reason='operator-codex-credential-required'
      AND EXISTS (${target})`, at, inboxId, inboxId],
    [`UPDATE operator_faults SET status='open',updated_at=? WHERE status='waiting_human' AND signal_id IN (${target})`, at, inboxId],
    [`UPDATE action_requests SET status='open',updated_at=? WHERE status='waiting_human' AND source_id IN (${target})`, at, inboxId],
  ];
}

// A card can predate named targets. Never infer a profile or unit from its free-text summary.
async function credentialChoices(card: HumanActionCard, store: Store, secret: AsyncSecretProvider, sourceId?: string) {
  const target = credentialTarget(card.payload);
  const choices: Choice[] = [];
  if (!target || card.kind !== "harness_credential" || !["open", "claimed"].includes(card.status)) return { choices, hasForemanKey: false };
  let hasForemanKey = false;
  const runtime = target.definition.id;
  const profiles = "harnessCredentialBindings" in store ? await store.harnessCredentialBindings(runtime)
    : store.listHarnessProfiles().filter(p => p.runtime === runtime).map(p => ({
      id: p.id, runtime, role: p.role, model: p.model, base_url: p.baseUrl, interface_type: p.interfaceType, secret_ref: p.secretRef,
    }));
  for (const profile of profiles) {
    const ref = profile.secret_ref;
    if ((sourceId && profile.id !== sourceId) || !ref || isDeploymentVaultReference(ref, secret.kind)
      || (profile.base_url && !modelCredentialEndpoint(profile.base_url))
      || (profile.role !== target.role && profile.role !== "foreman")) continue;
    if (!await secret.has(ref)) continue;
    const option = { profile_id: profile.id, base_url: profile.base_url, model: profile.model };
    if (profile.role === target.role) {
      choices.push({ option, ref });
      continue;
    }
    // A Foreman credential only authorizes one bound Operator, never a shared profile.
    hasForemanKey = true;
    for (const system of await store.listBusinessSystems()) {
      if (system.status === "archived" || (card.businessSystemId && card.businessSystemId !== system.id)) continue;
      for (const unit of await store.listBusinessUnits(system.id)) {
        if ((card.payload.profile_id !== undefined && unit.profileId !== target.id)
          || (card.payload.unit_id !== undefined && unit.id !== card.payload.unit_id)
          || (card.projectId && card.projectId !== unit.projectId) || unit.metadata.operator_mode === "script") continue;
        const grant = resolveOperatorCredentialGrant(unit, profiles, profile.id);
        if (!grant) continue;
        const previous = (await store.getPlatformRecord(operatorCredentialKey(grant.profileId)))?.value;
        if (previous && (previous.unitId !== unit.id || previous.systemId !== system.id || previous.profileId !== grant.profileId)) continue;
        choices.push({ ref, grant, option: { ...option, delegation: {
          unit_id: unit.id, unit_name: unit.name, system_id: system.id, system_name: system.name, profile_id: grant.profileId,
        } } });
      }
    }
  }
  return { choices, hasForemanKey };
}

export async function harnessCredentialOptions(card: HumanActionCard, store: Store, secret: AsyncSecretProvider) {
  const { choices, hasForemanKey } = await credentialChoices(card, store, secret);
  return { items: choices.map(({ option }) => option),
    ...(hasForemanKey && !choices.some(({ grant }) => grant) && { delegation_unavailable: true }) };
}

export async function prepareHarnessCredential(
  card: HumanActionCard, answer: Record<string, unknown>, raw: unknown, store: Store, secret: AsyncSecretProvider,
) {
  const target = credentialTarget(card.payload);
  if (!target) return { error: "Harness 目标配置无效" } as const;
  if (typeof card.payload.unit_id === "string") {
    const unit = await store.getBusinessUnit(card.payload.unit_id);
    if (!unit || unit.status === "archived" || unit.profileId !== target.id || unit.businessSystemId !== card.businessSystemId
      || unit.projectId !== card.projectId) return { error: "工位绑定已变更，请核对当前配置" } as const;
  }
  const runtime = target.definition.id;
  const model = typeof answer.model === "string" ? answer.model.trim() : "";
  const baseUrl = typeof answer.base_url === "string" ? answer.base_url.trim() : undefined;
  if (baseUrl) {
    try { harnessEndpointEnv(target.definition, baseUrl); }
    catch { return { error: "Harness 服务地址无效" } as const; }
  }
  if (typeof answer.api_key_profile_id === "string") {
    const { choices } = await credentialChoices(card, store, secret, answer.api_key_profile_id);
    const choice = choices.find(({ grant }) => grant?.unitId === answer.delegate_unit_id && grant?.profileId === answer.delegate_profile_id);
    if (!choice) return { error: "此 Key 或工位绑定已不可用，请重新选择" } as const;
    const endpoint = choice.option.base_url;
    if (baseUrl !== undefined && (baseUrl ? modelCredentialEndpoint(baseUrl) : "") !== (endpoint ? modelCredentialEndpoint(endpoint) : "")) {
      return { error: "复用 Key 时须使用原服务地址" } as const;
    }
    if (choice.grant && model && model !== choice.grant.model) return { error: "厂长授权仅适用于工位当前绑定的模型" } as const;
    answer.base_url = endpoint;
    if (choice.grant) answer.model = choice.grant.model;
    return { ...target, runtime, model, baseUrl: endpoint, ref: choice.ref, grant: choice.grant };
  }
  const value = (raw as { value: string }).value.trim();
  const ref = `vault://harness/${target.role}/${runtime}/${store.uuid()}`;
  try { await secret.put(ref, value); }
  catch { return { error: "密钥写入保险箱失败", unavailable: true } as const; }
  return { ...target, runtime, model, baseUrl, ref, grant: undefined };
}
