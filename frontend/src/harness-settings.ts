import { tr } from "./translations";
import { documentLocale } from "./locale";
import type { Bootstrap, HarnessCredentialOption, HarnessProfile } from "./types";

type HarnessRole = "operator" | "foreman";

export function harnessKeyChoice(source: HarnessCredentialOption) {
  const { profile_id, base_url, delegation } = source;
  if (delegation) return {
    source,
    value: JSON.stringify([profile_id, delegation.unit_id, delegation.profile_id]),
    label: tr(documentLocale(), "授权厂长 Key · {0} / {1} · {2}", delegation.system_name, delegation.unit_name, delegation.profile_id),
  };
  const host = base_url ? new URL(base_url).host : tr(documentLocale(), "默认官方地址");
  return { source, value: profile_id, label: tr(documentLocale(), "使用已保存的 Key · {0} · {1}", profile_id, host) };
}

export function harnessCredentialAnswer(source: HarnessCredentialOption | undefined, model: string, baseUrl: string, value: string) {
  if (source?.delegation) return {
    api_key_profile_id: source.profile_id,
    base_url: source.base_url,
    model: source.model,
    delegate_unit_id: source.delegation.unit_id,
    delegate_profile_id: source.delegation.profile_id,
  };
  return {
    ...(model.trim() ? { model: model.trim() } : {}),
    ...(source
      ? { api_key_profile_id: source.profile_id, base_url: source.base_url }
      : { value, ...(baseUrl.trim() ? { base_url: baseUrl.trim() } : {}) }),
  };
}

export function credentialDraft(
  { harness_profiles, foreman }: Pick<Bootstrap, "harness_profiles" | "foreman">,
  role: HarnessRole,
  runtime: string,
) {
  // The Vault shortcut writes the shared profile, never a named Operator profile.
  const target = `${role}:${runtime}`;
  const profile = harness_profiles?.find(item => item.id === target)
    ?? (foreman.profile?.id === target ? foreman.profile : undefined);
  return { role, runtime, model: profile?.model ?? "", baseUrl: profile?.base_url ?? "", value: "" };
}

export type HarnessForm = {
  runtime: string;
  interface_type: "openai" | "anthropic" | "gemini";
  base_url: string;
  model: string;
  thinking_effort: string;
  context: string;
  image: string;
  network: string;
  mode: string;
  execution_mode: string;
  harness_access: "standard" | "full_container";
};

export function harnessDraft(bootstrap: Pick<Bootstrap, "harnesses" | "platform_settings" | "trusted_foreman_image">,
  role: HarnessRole, runtime: string, profile?: HarnessProfile | null) {
  const local = bootstrap.platform_settings?.runtime.provider === "local" ||
    (profile ? profile.execution_mode === "native_host" : bootstrap.harnesses.find(item => item.id === runtime)?.execution_scope === "local");
  const localMode = local && !profile?.base_url && !profile?.api_key_configured;
  const form: HarnessForm = {
    runtime,
    interface_type: profile?.interface_type === "openai" || profile?.interface_type === "anthropic" || profile?.interface_type === "gemini"
      ? profile.interface_type
      : runtime === "claude-code" ? "anthropic" : runtime === "antigravity-cli" ? "gemini" : "openai",
    base_url: profile?.base_url ?? (!localMode && runtime === "kimi-code" ? "https://api.kimi.com/coding/v1" : ""),
    model: profile?.model || (local ? "default" : ""),
    thinking_effort: profile?.thinking_effort ?? "",
    context: String(profile?.context ?? (role === "foreman" ? 500000 : 256000)),
    image: local ? "" : profile?.image ?? bootstrap.trusted_foreman_image?.image ?? "",
    network: role === "foreman" || local ? "bridge" : profile?.network ?? "bridge",
    mode: role === "foreman" ? (profile?.mode ?? "resident") : "session",
    execution_mode: local ? "native_host" : "trusted_container",
    harness_access: role === "operator" && !local && profile?.harness_access !== "standard" ? "full_container" : "standard",
  };
  return {
    form, localMode,
    profileName: profile?.id.split(":")[2] ?? "",
    apiKeySource: profile?.api_key_configured ? profile.id : "",
  };
}

type Draft = ReturnType<typeof harnessDraft>;

export function harnessChanged(saved: Draft, draft: Draft, newKey: string): boolean {
  return saved.profileName !== draft.profileName || saved.localMode !== draft.localMode ||
    (!draft.localMode && (saved.apiKeySource !== draft.apiKeySource || Boolean(newKey.trim()))) ||
    (Object.keys(saved.form) as (keyof HarnessForm)[]).some(key => saved.form[key] !== draft.form[key]);
}

export function visibleVerification(changed: boolean, persisted?: HarnessProfile["verification"], requested?: HarnessProfile["verification"]) {
  if (changed) return undefined;
  const time = (result: HarnessProfile["verification"]) => result?.checked_at ?? result?.checkedAt ?? "";
  return time(requested) > time(persisted) ? requested : persisted ?? requested;
}

export function containerNetwork(role: HarnessRole, local: boolean, form: HarnessForm) {
  if (local || form.execution_mode === "native_host") return undefined;
  return role === "foreman" ? "bridge" : form.network;
}
