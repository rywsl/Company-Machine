import { officialHarnesses, type HarnessDefinition, type OfficialHarnessName } from "./harness";
import type { BusinessUnit, HarnessProfile } from "./models";

export interface OperatorBinding {
  harnessRuntime: OfficialHarnessName;
  profileId?: string | null;
  model?: string;
}

export interface OperatorHarnessMismatch {
  reason: "operator-harness-mismatch";
  requiredRuntime: OfficialHarnessName;
  configuredRuntimes: OfficialHarnessName[];
}

type BindingProfile = Pick<HarnessProfile, "id" | "runtime" | "harnessAccess"> & { role: string; model?: string; image?: string; secretRef?: string; harness_access?: "standard" | "full_container" };

export type OperatorBindingFailure = OperatorHarnessMismatch
  | { reason: "operator-harness-not-configured" | "operator-harness-unsupported" | "operator-harness-ambiguous" | "operator-model-invalid"
      | "operator-profile-not-configured" | "operator-profile-role-mismatch" | "operator-profile-runtime-mismatch" };

type Resolution<T extends BindingProfile> =
  | { definition: HarnessDefinition; profile: T; model: string; explicitModel: boolean }
  | OperatorBindingFailure;
let definitions: Map<string, HarnessDefinition> | undefined;
const legacyRuntime = /^(?:(?:OperatorRuntime|operator|foreman):)?([a-z][a-z0-9-]*)(?:@[0-9]+)?$/i;
const namedOperatorProfile = /^operator:([a-z][a-z0-9-]*):[a-z0-9][a-z0-9._-]{0,63}$/;

export function validOperatorProfileId(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value);
}

export function operatorProfileRuntime(id: string): string | undefined {
  return namedOperatorProfile.exec(id)?.[1];
}

// Both Codex transports explicitly set env_key for a custom provider. An unmodified
// official endpoint can still use the native login in the user's Codex configuration.
export function missingNamedCodexCredential(profile: { id: string; runtime: string; role: string },
  baseUrl: string | undefined, credentials: Record<string, string>) {
  return profile.role === "operator" && profile.runtime === "codex" && operatorProfileRuntime(profile.id) === "codex"
    && Boolean(baseUrl?.trim()) && !credentials.OPENAI_API_KEY?.trim();
}

export function harnessConfigurationProfileId(role: string, runtime: OfficialHarnessName, requested: unknown): string | undefined {
  const defaultId = `${role}:${runtime}`;
  if (requested === undefined || requested === defaultId) return defaultId;
  if (role === "operator" && typeof requested === "string" && operatorProfileRuntime(requested) === runtime) return requested;
}

export function harnessProfileDirectory(profiles: readonly (BindingProfile & { baseUrl?: string; base_url?: unknown; api_key_configured?: unknown; interfaceType?: string; interface_type?: string; image?: string })[]) {
  return profiles.filter(({ role }) => role === "operator" || role === "foreman").map((profile) => {
    let endpoint: string | undefined;
    const baseUrl = profile.baseUrl ?? profile.base_url;
    if (typeof baseUrl === "string" && baseUrl) {
      try {
        const url = new URL(baseUrl);
        if (["http:", "https:"].includes(url.protocol) && !url.username && !url.password && !url.search && !url.hash) endpoint = url.href.replace(/\/+$/, "");
      } catch { /* A legacy invalid URL has no usable endpoint. */ }
    }
    return { profileId: profile.id, role: profile.role, runtime: profile.runtime, model: profile.model, endpoint,
      interfaceType: profile.interfaceType ?? profile.interface_type, image: profile.image,
      ...(profile.role === "operator" && { harnessAccess: (profile.harnessAccess ?? profile.harness_access) === "full_container" ? "full_container" : "standard" }),
      credentialConfigured: Boolean(profile.secretRef || profile.api_key_configured),
      ...(profile.role === "operator" && { named: Boolean(operatorProfileRuntime(profile.id)) }) };
  });
}

export function operatorProfileImpact(units: readonly BusinessUnit[], before: readonly BindingProfile[], after: readonly BindingProfile[], profileId: string) {
  return units.flatMap((unit) => {
    if (unit.kind !== "operator" || unit.status === "archived") return [];
    const previous = operatorBindingView(unit, before);
    const current = operatorBindingView(unit, after);
    if (unit.profileId !== profileId && !("profileId" in previous && previous.profileId === profileId)
      && !("profileId" in current && current.profileId === profileId)
      && JSON.stringify(previous) === JSON.stringify(current)) return [];
    return [{ unitId: unit.id, businessSystemId: unit.businessSystemId, previous, current }];
  });
}

type EnabledAdapters = Partial<Record<OfficialHarnessName, boolean>>;

export function operatorConfigurationState(unit: BusinessUnit, profiles: readonly BindingProfile[], enabled: EnabledAdapters) {
  if (unit.metadata.operator_mode === "script") return { reason: undefined, runtime: undefined, profileId: undefined, effectiveModel: undefined };
  const resolved = resolveOperatorBinding(unit, profiles);
  if ("reason" in resolved) return { reason: resolved.reason, runtime: requestedHarness(unit.harnessRuntime, profiles)?.id,
    profileId: unit.profileId, effectiveModel: undefined };
  return { reason: enabled[resolved.definition.id] === false ? "operator-adapter-disabled" : undefined,
    runtime: resolved.definition.id, profileId: resolved.profile.id, effectiveModel: resolved.model };
}

export function operatorConfigurationImpact(units: readonly BusinessUnit[], before: readonly BindingProfile[], after: readonly BindingProfile[],
  enabledBefore: EnabledAdapters, enabledAfter: EnabledAdapters = enabledBefore) {
  return units.flatMap((unit) => {
    if (unit.kind !== "operator" || unit.status === "archived" || unit.metadata.operator_mode === "script") return [];
    const previous = operatorConfigurationState(unit, before, enabledBefore);
    const current = operatorConfigurationState(unit, after, enabledAfter);
    if (JSON.stringify(previous) === JSON.stringify(current)) return [];
    return [{ unitId: unit.id, unitName: unit.name, businessSystemId: unit.businessSystemId, previous, current }];
  });
}

export function operatorConfigurationTasks(impacts: ReturnType<typeof operatorConfigurationImpact>) {
  const groups = new Map<string, typeof impacts>();
  for (const impact of impacts) {
    if (!impact.current.reason || (impact.previous.reason === impact.current.reason && impact.previous.runtime === impact.current.runtime
      && impact.previous.profileId === impact.current.profileId)) continue;
    const key = JSON.stringify([impact.businessSystemId, impact.current.reason, impact.current.runtime]);
    const targets = groups.get(key) ?? [];
    targets.push(impact);
    groups.set(key, targets);
  }
  return [...groups.values()].map((targets) => {
    const { businessSystemId, current } = targets[0];
    const ids = targets.map(({ unitId }) => unitId).sort();
    return {
      key: JSON.stringify([businessSystemId, current.reason, current.runtime, ids]),
      body: `配置变更影响 ${targets.length} 个 Operator 工位（${current.reason}）。使用 business.units 和 platform.settings.get 核对当前配置。在这些工位的授权范围内修复后，对每个目标使用 business.units 的 unitId 单独复核，报告仍不兼容的工位。本轮因配置变更触发，验证只使用配置状态。\n${JSON.stringify(targets.map(({ unitId, previous, current }) => ({ unitId, previous, current })))}`,
      metadata: { source: "system", signal_kind: "operator_configuration_fault", business_system_id: businessSystemId,
        configuration_targets: targets, references: ids.map((id) => ({ kind: "operator", id })) },
    };
  });
}

export type OperatorConfigurationTask = ReturnType<typeof operatorConfigurationTasks>[number];

export function configurationTaskAllowsProfile(profileId: string, targets: ReadonlySet<string>, units: readonly BusinessUnit[]): boolean {
  return Boolean(operatorProfileRuntime(profileId)) && units.every(({ profileId: bound, id }) => bound !== profileId || targets.has(id));
}

export function operatorBindingRequestFailure(unit: BusinessUnit, input: OperatorBinding, profiles: readonly BindingProfile[]) {
  const profileId = input.profileId === undefined ? unit.profileId : input.profileId ?? undefined;
  if (!profileId) return;
  const resolution = resolveOperatorBinding({ ...input, profileId }, profiles);
  if ("reason" in resolution) return resolution.reason;
}

function namedHarness(id: string): HarnessDefinition | undefined {
  definitions ??= new Map(officialHarnesses().map((definition) => [definition.id, definition]));
  return definitions.get(id);
}

function storedHarness(runtime: string): HarnessDefinition | undefined {
  const id = legacyRuntime.exec(runtime.trim())?.[1].toLowerCase();
  return id ? namedHarness(id) : undefined;
}

function requestedHarness(runtime: string | undefined, profiles: readonly { id?: unknown; role?: unknown; runtime?: unknown }[]) {
  if (!runtime) return undefined;
  const legacyProfile = profiles.find(profile => profile.id === runtime && (profile.role === "operator" || profile.role === "foreman"));
  return storedHarness(runtime) ?? (typeof legacyProfile?.runtime === "string" ? storedHarness(legacyProfile.runtime) : undefined);
}

export function operatorHarnessMismatch(
  runtime: string | undefined,
  profiles: readonly { id?: unknown; role?: unknown; runtime?: unknown }[],
): OperatorHarnessMismatch | undefined {
  const requiredRuntime = requestedHarness(runtime, profiles)?.id;
  if (!requiredRuntime) return undefined;
  const configured = new Set<OfficialHarnessName>();
  for (const profile of profiles) {
    if (profile.role !== "operator" || typeof profile.runtime !== "string") continue;
    const definition = storedHarness(profile.runtime);
    if (definition) configured.add(definition.id);
  }
  if (!configured.size || configured.has(requiredRuntime)) return undefined;
  return { reason: "operator-harness-mismatch", requiredRuntime, configuredRuntimes: [...configured].sort() };
}

function modelId(value: unknown): string | undefined {
  if (typeof value !== "string" || /[\u0000-\u001f\u007f]/.test(value)) return undefined;
  const id = value.trim();
  return id && !id.startsWith("-") ? id : undefined;
}

export function parseOperatorBinding(value: unknown): OperatorBinding | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const input = value as Record<string, unknown>;
  if (Object.keys(input).some((key) => key !== "harness_runtime" && key !== "profile_id" && key !== "model")) return undefined;
  const definition = typeof input.harness_runtime === "string" ? namedHarness(input.harness_runtime) : undefined;
  if (!definition) return undefined;
  const model = input.model === null || input.model === undefined ? undefined : modelId(input.model);
  if (!model && input.model != null) return undefined;
  if (input.profile_id != null && !validOperatorProfileId(input.profile_id)) return undefined;
  return { harnessRuntime: definition.id, model: model === "default" ? undefined : model,
    ...(input.profile_id !== undefined && { profileId: input.profile_id as string | null }) };
}

export function parseDeveloperOperator(value: Record<string, unknown>): { name: string; requirements?: string; harnessRuntime?: OfficialHarnessName; model?: string } | undefined {
  const { name, requirements, harness, model } = value;
  if (typeof name !== "string" || !name.trim() || name.length > 200 || /[\u0000-\u001f\u007f]/.test(name)) return;
  if (requirements !== undefined && (typeof requirements !== "string" || !requirements.trim() || requirements.length > 20_000 || requirements.includes("\0"))) return;
  const binding = harness === undefined && model === undefined ? {} : parseOperatorBinding({ harness_runtime: harness, model });
  if (!binding) return;
  return { name: name.trim(), requirements: typeof requirements === "string" ? requirements.trim() : undefined, ...binding };
}

export function isDeveloperOperator(unit: Pick<BusinessUnit, "kind" | "projectId" | "metadata">): boolean {
  return unit.kind === "operator" && !unit.projectId && unit.metadata.operator_role === "developer";
}

export function resolveOperatorBinding<T extends BindingProfile>(
  unit: Pick<BusinessUnit, "harnessRuntime" | "profileId" | "model">,
  profiles: readonly T[],
): Resolution<T> {
  const requested = requestedHarness(unit.harnessRuntime, profiles);
  if (unit.harnessRuntime && !requested) return { reason: "operator-harness-unsupported" };
  if (unit.profileId) {
    const profile = profiles.find(({ id }) => id === unit.profileId);
    if (!profile) return { reason: "operator-profile-not-configured" };
    if (profile.role !== "operator") return { reason: "operator-profile-role-mismatch" };
    const definition = storedHarness(profile.runtime);
    if (!definition || !requested || requested.id !== definition.id) return { reason: "operator-profile-runtime-mismatch" };
    const { explicitModel, model } = operatorModelSelection(unit, profile);
    return model ? { definition, profile, model, explicitModel } : { reason: "operator-model-invalid" };
  }
  const compatibilityProfiles = profiles.filter((profile) => !operatorProfileRuntime(profile.id));
  const candidateProfiles = compatibilityProfiles.some((profile) => profile.role === "operator")
    ? compatibilityProfiles.filter((profile) => profile.role === "operator")
    : compatibilityProfiles.filter((profile) => profile.role === "foreman");
  const candidates = candidateProfiles.flatMap((profile) => {
    if (profile.role !== "operator" && profile.role !== "foreman") return [];
    const definition = storedHarness(profile.runtime);
    if (!definition || (requested && definition.id !== requested.id)) return [];
    return [{ profile, definition }];
  });
  const selected = requested
    ? candidates.find(({ profile }) => profile.id === unit.harnessRuntime)
      ?? candidates.find(({ profile }) => profile.id === `operator:${requested.id}`) ?? candidates.find(({ profile }) => profile.id === `foreman:${requested.id}`)
    : undefined;
  const resolved = selected ?? (candidates.length === 1 ? candidates[0] : undefined);
  if (!resolved) {
    if (candidates.length) return { reason: "operator-harness-ambiguous" };
    return operatorHarnessMismatch(unit.harnessRuntime, compatibilityProfiles) ?? { reason: "operator-harness-not-configured" };
  }
  const { explicitModel, model } = operatorModelSelection(unit, resolved.profile);
  return model ? { ...resolved, model, explicitModel } : { reason: "operator-model-invalid" };
}

export function operatorModelSelection(unit: Pick<BusinessUnit, "model">, profile: Pick<BindingProfile, "model">) {
  const requested = unit.model?.trim();
  const explicitModel = Boolean(requested && requested !== "default");
  return { explicitModel, model: modelId(explicitModel ? unit.model : profile.model) };
}

export function operatorBindingView(unit: BusinessUnit, profiles: readonly BindingProfile[]) {
  const resolved = resolveOperatorBinding(unit, profiles);
  const requested = requestedHarness(unit.harnessRuntime, profiles)?.id;
  const model = unit.model?.trim();
  const configuredRuntimes = [...new Set(profiles.flatMap(profile => profile.role === "operator" && (!operatorProfileRuntime(profile.id) || unit.profileId === profile.id)
    ? storedHarness(profile.runtime)?.id ?? [] : []))].sort();
  return {
    businessSystemId: unit.businessSystemId,
    requestedRuntime: unit.harnessRuntime ? requested ?? unit.harnessRuntime : undefined,
    requestedProfileId: unit.profileId,
    configuredRuntimes,
    harnessRuntime: "reason" in resolved ? requested : resolved.definition.id,
    model: model && model !== "default" ? model : undefined,
    ...("reason" in resolved ? resolved : { effectiveModel: resolved.model, profileId: resolved.profile.id, profileRole: resolved.profile.role }),
  };
}

export function operatorContainerNetwork(configured?: unknown): "none" | "egress" | "bridge" {
  if (configured == null) return "bridge";
  return configured === "egress" || configured === "bridge" ? configured : "none";
}
