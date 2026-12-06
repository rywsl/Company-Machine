import { officialHarnesses, type HarnessDefinition, type OfficialHarnessName } from "./harness";
import type { BusinessUnit, HarnessProfile } from "./models";

export interface OperatorBinding {
  harnessRuntime: OfficialHarnessName;
  model?: string;
}

export interface OperatorHarnessMismatch {
  reason: "operator-harness-mismatch";
  requiredRuntime: OfficialHarnessName;
  configuredRuntimes: OfficialHarnessName[];
}

type BindingProfile = Pick<HarnessProfile, "id" | "runtime"> & { role: string; model?: string; image?: string; secretRef?: string };

export type OperatorBindingFailure = OperatorHarnessMismatch
  | { reason: "operator-harness-not-configured" | "operator-harness-unsupported" | "operator-harness-ambiguous" | "operator-model-invalid" };

type Resolution<T extends BindingProfile> =
  | { definition: HarnessDefinition; profile: T; model: string; explicitModel: boolean }
  | OperatorBindingFailure;
let definitions: Map<string, HarnessDefinition> | undefined;
const legacyRuntime = /^(?:(?:OperatorRuntime|operator|foreman):)?([a-z][a-z0-9-]*)(?:@[0-9]+)?$/i;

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
  if (Object.keys(input).some((key) => key !== "harness_runtime" && key !== "model")) return undefined;
  const definition = typeof input.harness_runtime === "string" ? namedHarness(input.harness_runtime) : undefined;
  if (!definition) return undefined;
  const model = input.model === null || input.model === undefined ? undefined : modelId(input.model);
  if (!model && input.model != null) return undefined;
  return { harnessRuntime: definition.id, model: model === "default" ? undefined : model };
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
  unit: Pick<BusinessUnit, "harnessRuntime" | "model">,
  profiles: readonly T[],
): Resolution<T> {
  const requested = requestedHarness(unit.harnessRuntime, profiles);
  if (unit.harnessRuntime && !requested) return { reason: "operator-harness-unsupported" };
  const candidateProfiles = profiles.some((profile) => profile.role === "operator")
    ? profiles.filter((profile) => profile.role === "operator")
    : profiles.filter((profile) => profile.role === "foreman");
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
    return operatorHarnessMismatch(unit.harnessRuntime, profiles) ?? { reason: "operator-harness-not-configured" };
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
  const configuredRuntimes = [...new Set(profiles.flatMap(profile => profile.role === "operator"
    ? storedHarness(profile.runtime)?.id ?? [] : []))].sort();
  return {
    businessSystemId: unit.businessSystemId,
    requestedRuntime: unit.harnessRuntime ? requested ?? unit.harnessRuntime : undefined,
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
