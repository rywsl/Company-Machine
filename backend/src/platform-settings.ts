import { officialHarness, type HarnessTransportKind, type OfficialHarnessName } from "./harness";
import { isLocale, locales, type Locale } from "../../shared/locales";

export type PlatformContainerRuntime = "local" | "podman" | "kiri";
export type PlatformKiriMode = "auto" | "linux-socket" | "wsl";
export type PlatformAutonomyMode = "standard" | "bypass";
export type PlatformSignoffMode = "auto" | "review" | "human";
export type PlatformLocale = Locale;

export interface HarnessRuntimeOverride {
  executable?: string;
  acpExecutable?: string;
  acpArgs?: string[];
  transportPreference?: HarnessTransportKind;
}

export interface PlatformSettings {
  uiLocale: PlatformLocale;
  promptLocale: PlatformLocale;
  runtime: {
    provider: PlatformContainerRuntime;
    podmanExecutable?: string;
    kiriMode?: PlatformKiriMode;
    kiriSocket?: string;
    dockerhubMirror?: string;
  };
  sandbox: {
    egressRelayImage?: string;
    egressAllowedHosts: string[];
    defaultOperatorNetwork: "none" | "egress";
    foremanClaimTimeoutSeconds: number;
    foremanUnavailableGraceSeconds: number;
  };
  acp: {
    npmRegistry?: string;
    enableSessionResume: boolean;
    enabled: Partial<Record<OfficialHarnessName, boolean>>;
    scope: Partial<Record<OfficialHarnessName, "local" | "container">>;
    overrides: Partial<Record<OfficialHarnessName, HarnessRuntimeOverride>>;
  };
  autonomy: {
    mode: PlatformAutonomyMode;
    foremanPatrolEnabled: boolean;
    experienceReviewIntervalHours: number;
    changesets: {
      T0: PlatformSignoffMode;
      T1: PlatformSignoffMode;
      T2: PlatformSignoffMode;
      T3: PlatformSignoffMode;
    };
  };
  updatedAt?: string;
}

export type PlatformSettingsPatch = {
  uiLocale?: PlatformLocale;
  promptLocale?: PlatformLocale;
  runtime?: Partial<PlatformSettings["runtime"]>;
  sandbox?: Partial<PlatformSettings["sandbox"]>;
  acp?: Partial<Omit<PlatformSettings["acp"], "overrides">> & {
    enabled?: Record<string, boolean>;
    overrides?: Record<string, Partial<HarnessRuntimeOverride> | null>;
  };
  autonomy?: Partial<Omit<PlatformSettings["autonomy"], "changesets">> & {
    changesets?: Partial<PlatformSettings["autonomy"]["changesets"]>;
  };
};

const domainPattern = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i;
const safePathPattern = /^[A-Za-z0-9_./:\\-]+$/;
const safeArgPattern = /^[A-Za-z0-9_./:=@-]+$/;
const pinnedImagePattern = /^[^\s@]+@sha256:[0-9a-f]{64}$/i;

const DEFAULT_HARNESS_ENABLED: Partial<Record<OfficialHarnessName, boolean>> = {
  codex: true,
  "claude-code": false,
  "deepseek-harness": false,
  zcode: false,
  "kimi-code": false,
  pi: false,
  "qwen-code": false,
  "antigravity-cli": false,
};

let activeOverride: PlatformSettingsPatch = {};

function cleanString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function validateExecutablePath(value: unknown, field: string): string | undefined {
  if (value === null || value === "") return undefined;
  const cleaned = cleanString(value);
  if (!cleaned) return undefined;
  if (cleaned.length > 512 || !/^[\p{L}\p{M}\p{N}_./:\\ ()@+-]+$/u.test(cleaned) || cleaned.split(/[\\/]/).includes("..")) {
    throw new Error(`${field} contains invalid path characters`);
  }
  return cleaned;
}

function validateHttpOrigin(value: unknown, field: string): string | undefined {
  if (value === null || value === "") return undefined;
  const cleaned = cleanString(value);
  if (!cleaned) return undefined;
  let parsed: URL;
  try {
    parsed = new URL(cleaned);
  } catch {
    throw new Error(`${field} must be a valid HTTP(S) URL`);
  }
  if ((parsed.protocol !== "https:" && parsed.protocol !== "http:") || parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new Error(`${field} must be an HTTP(S) URL without credentials or query parameters`);
  }
  return cleaned.replace(/\/+$/, "");
}

function validateHosts(value: unknown): string[] {
  const list = Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : typeof value === "string"
      ? value.split(",")
      : [];
  const normalized = [...new Set(list.map((item) => item.trim().toLowerCase().replace(/\.$/, "")).filter(Boolean))];
  for (const host of normalized) {
    if (host.length > 253 || !domainPattern.test(host)) {
      throw new Error(`Invalid egress allowed host: ${host}`);
    }
  }
  return normalized;
}

function boundedInt(value: unknown, fallback: number, min: number, max: number, field?: string): number {
  if (value === undefined || value === null || value === "") return fallback;
  const num = Number(value);
  if (!Number.isInteger(num) || num < min || num > max) {
    if (field) throw new Error(`${field} must be an integer between ${min} and ${max}`);
    return fallback;
  }
  return num;
}

export function defaultPlatformSettings(env: NodeJS.ProcessEnv = process.env): PlatformSettings {
  const rawProvider = env.MAO_CONTAINER_RUNTIME?.trim().toLowerCase();
  if (rawProvider && rawProvider !== "local" && rawProvider !== "podman" && rawProvider !== "kiri") {
    throw new Error("MAO_CONTAINER_RUNTIME must be local, podman or kiri");
  }
  const provider: PlatformContainerRuntime = rawProvider === "kiri" || rawProvider === "podman" ? rawProvider : "local";
  const rawKiriMode = env.MAO_KIRI_MODE?.trim().toLowerCase();
  const kiriMode: PlatformKiriMode = rawKiriMode === "linux-socket" || rawKiriMode === "wsl" ? rawKiriMode : "auto";
  const envHosts = (env.MAO_HARNESS_EGRESS_HOSTS ?? "")
    .split(",")
    .map((host) => host.trim().toLowerCase().replace(/\.$/, ""))
    .filter((host) => host.length > 0 && host.length <= 253 && domainPattern.test(host));
  return {
    uiLocale: "zh-CN",
    promptLocale: "zh-CN",
    runtime: {
      provider,
      podmanExecutable: cleanString(env.MAO_PODMAN_EXECUTABLE),
      kiriMode,
      kiriSocket: cleanString(env.MAO_KIRI_SOCKET),
      dockerhubMirror: cleanString(env.MAO_DOCKERHUB_MIRROR),
    },
    sandbox: {
      egressRelayImage: cleanString(env.MAO_EGRESS_RELAY_IMAGE),
      egressAllowedHosts: [...new Set(envHosts)],
      defaultOperatorNetwork: "none",
      foremanClaimTimeoutSeconds: boundedInt(env.MAO_FOREMAN_CLAIM_TIMEOUT_S, 900, 30, 86_400),
      foremanUnavailableGraceSeconds: boundedInt(env.MAO_FOREMAN_UNAVAILABLE_GRACE_S, 0, 0, 86_400),
    },
    acp: {
      npmRegistry: cleanString(env.MAO_NPM_REGISTRY),
      enableSessionResume: true,
      enabled: { ...DEFAULT_HARNESS_ENABLED },
      scope: {},
      overrides: {},
    },
    autonomy: {
      mode: "standard",
      foremanPatrolEnabled: true,
      experienceReviewIntervalHours: 24,
      changesets: { T0: "auto", T1: "auto", T2: "review", T3: "human" },
    },
  };
}

export function validatePlatformSettingsPatch(input: unknown): PlatformSettingsPatch {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new Error("platform settings patch must be an object");
  }
  const source = input as Record<string, unknown>;
  const patch: PlatformSettingsPatch = {};

  const locale = (value: unknown, field: string): PlatformLocale | undefined => {
    if (value === undefined) return undefined;
    if (!isLocale(value)) throw new Error(`${field} must be one of ${locales.join(", ")}`);
    return value;
  };
  patch.uiLocale = locale(source.ui_locale ?? source.uiLocale, "ui_locale");
  patch.promptLocale = locale(source.prompt_locale ?? source.promptLocale, "prompt_locale");

  if (source.runtime !== undefined) {
    if (!source.runtime || typeof source.runtime !== "object" || Array.isArray(source.runtime)) {
      throw new Error("runtime settings must be an object");
    }
    const rt = source.runtime as Record<string, unknown>;
    const runtimePatch: Partial<PlatformSettings["runtime"]> = {};
    if (rt.provider !== undefined) {
      if (rt.provider !== "local" && rt.provider !== "podman" && rt.provider !== "kiri") throw new Error("runtime.provider must be local, podman or kiri");
      runtimePatch.provider = rt.provider;
    }
    if ("podmanExecutable" in rt || "podman_executable" in rt) {
      runtimePatch.podmanExecutable = validateExecutablePath(rt.podmanExecutable ?? rt.podman_executable, "runtime.podmanExecutable");
    }
    if ("kiriMode" in rt || "kiri_mode" in rt) {
      const mode = rt.kiriMode ?? rt.kiri_mode;
      if (mode !== undefined && mode !== null && mode !== "" && mode !== "auto" && mode !== "linux-socket" && mode !== "wsl") {
        throw new Error("runtime.kiriMode must be auto, linux-socket, or wsl");
      }
      runtimePatch.kiriMode = (mode || "auto") as PlatformKiriMode;
    }
    if ("kiriSocket" in rt || "kiri_socket" in rt) {
      runtimePatch.kiriSocket = validateExecutablePath(rt.kiriSocket ?? rt.kiri_socket, "runtime.kiriSocket");
    }
    if ("dockerhubMirror" in rt || "dockerhub_mirror" in rt) {
      runtimePatch.dockerhubMirror = validateHttpOrigin(rt.dockerhubMirror ?? rt.dockerhub_mirror, "runtime.dockerhubMirror");
    }
    patch.runtime = runtimePatch;
  }

  if (source.sandbox !== undefined) {
    if (!source.sandbox || typeof source.sandbox !== "object" || Array.isArray(source.sandbox)) {
      throw new Error("sandbox settings must be an object");
    }
    const sb = source.sandbox as Record<string, unknown>;
    const sandboxPatch: Partial<PlatformSettings["sandbox"]> = {};
    if ("egressRelayImage" in sb || "egress_relay_image" in sb) {
      const rawImage = cleanString(sb.egressRelayImage ?? sb.egress_relay_image);
      if (rawImage && !pinnedImagePattern.test(rawImage) && !safePathPattern.test(rawImage)) {
        throw new Error("sandbox.egressRelayImage must be a valid container image reference");
      }
      sandboxPatch.egressRelayImage = rawImage;
    }
    if ("egressAllowedHosts" in sb || "egress_allowed_hosts" in sb) {
      sandboxPatch.egressAllowedHosts = validateHosts(sb.egressAllowedHosts ?? sb.egress_allowed_hosts);
    }
    if ("defaultOperatorNetwork" in sb || "default_operator_network" in sb) {
      const net = sb.defaultOperatorNetwork ?? sb.default_operator_network;
      if (net !== "none" && net !== "egress") throw new Error("sandbox.defaultOperatorNetwork must be none or egress");
      sandboxPatch.defaultOperatorNetwork = net;
    }
    if ("foremanClaimTimeoutSeconds" in sb || "foreman_claim_timeout_s" in sb) {
      sandboxPatch.foremanClaimTimeoutSeconds = boundedInt(sb.foremanClaimTimeoutSeconds ?? sb.foreman_claim_timeout_s, 900, 30, 86_400, "sandbox.foremanClaimTimeoutSeconds");
    }
    if ("foremanUnavailableGraceSeconds" in sb || "foreman_unavailable_grace_s" in sb) {
      sandboxPatch.foremanUnavailableGraceSeconds = boundedInt(sb.foremanUnavailableGraceSeconds ?? sb.foreman_unavailable_grace_s, 0, 0, 86_400, "sandbox.foremanUnavailableGraceSeconds");
    }
    patch.sandbox = sandboxPatch;
  }

  if (source.acp !== undefined) {
    if (!source.acp || typeof source.acp !== "object" || Array.isArray(source.acp)) {
      throw new Error("acp settings must be an object");
    }
    const acp = source.acp as Record<string, unknown>;
    const acpPatch: NonNullable<PlatformSettingsPatch["acp"]> = {};
    if ("npmRegistry" in acp || "npm_registry" in acp) {
      acpPatch.npmRegistry = validateHttpOrigin(acp.npmRegistry ?? acp.npm_registry, "acp.npmRegistry");
    }
    if ("enableSessionResume" in acp || "enable_session_resume" in acp) {
      const resume = acp.enableSessionResume ?? acp.enable_session_resume;
      if (typeof resume !== "boolean") throw new Error("acp.enableSessionResume must be a boolean");
      acpPatch.enableSessionResume = resume;
    }
    if (acp.scope !== undefined) {
      if (!acp.scope || typeof acp.scope !== "object" || Array.isArray(acp.scope)) throw new Error("acp.scope must be an object");
      acpPatch.scope = {};
      for (const [id, scope] of Object.entries(acp.scope)) {
        const definition = officialHarness(id);
        if (!definition || (scope !== "local" && scope !== "container")) throw new Error("Invalid Harness or execution scope");
        acpPatch.scope[definition.id] = scope;
      }
    }
    if (acp.enabled !== undefined) {
      if (!acp.enabled || typeof acp.enabled !== "object" || Array.isArray(acp.enabled)) {
        throw new Error("acp.enabled must be an object");
      }
      const enabled: Record<string, boolean> = {};
      for (const [runtimeId, value] of Object.entries(acp.enabled as Record<string, unknown>)) {
        if (!officialHarness(runtimeId)) throw new Error(`Unknown official Harness in acp.enabled: ${runtimeId}`);
        if (typeof value !== "boolean") throw new Error(`acp.enabled.${runtimeId} must be a boolean`);
        enabled[runtimeId] = value;
      }
      acpPatch.enabled = enabled;
    }
    if (acp.overrides !== undefined) {
      if (!acp.overrides || typeof acp.overrides !== "object" || Array.isArray(acp.overrides)) {
        throw new Error("acp.overrides must be an object");
      }
      const validatedOverrides: Record<string, Partial<HarnessRuntimeOverride> | null> = {};
      for (const [runtimeId, rawOverride] of Object.entries(acp.overrides as Record<string, unknown>)) {
        const def = officialHarness(runtimeId);
        if (!def) throw new Error(`Unknown official Harness in acp.overrides: ${runtimeId}`);
        if (rawOverride === null) {
          validatedOverrides[def.id] = null;
          continue;
        }
        if (!rawOverride || typeof rawOverride !== "object" || Array.isArray(rawOverride)) {
          throw new Error(`acp.overrides.${def.id} must be an object`);
        }
        const item = rawOverride as Record<string, unknown>;
        const next: Partial<HarnessRuntimeOverride> = {};
        if ("executable" in item) next.executable = validateExecutablePath(item.executable, `acp.overrides.${def.id}.executable`);
        if ("acpExecutable" in item || "acp_executable" in item) {
          next.acpExecutable = validateExecutablePath(item.acpExecutable ?? item.acp_executable, `acp.overrides.${def.id}.acpExecutable`);
        }
        if ("acpArgs" in item || "acp_args" in item) {
          const rawArgs = item.acpArgs ?? item.acp_args;
          if (rawArgs !== undefined && rawArgs !== null) {
            const argsList = Array.isArray(rawArgs)
              ? rawArgs.map((arg) => String(arg).trim()).filter(Boolean)
              : typeof rawArgs === "string"
                ? rawArgs.split(/\s+/).map((arg) => arg.trim()).filter(Boolean)
                : [];
            if (argsList.length > 16 || argsList.some((arg) => !safeArgPattern.test(arg))) {
              throw new Error(`acp.overrides.${def.id}.acpArgs contains invalid arguments`);
            }
            next.acpArgs = argsList;
          }
        }
        if ("transportPreference" in item || "transport_preference" in item) {
          const pref = item.transportPreference ?? item.transport_preference;
          if (pref !== undefined && pref !== "acp" && pref !== "official-cli") {
            throw new Error(`acp.overrides.${def.id}.transportPreference must be acp or official-cli`);
          }
          if (pref) next.transportPreference = pref;
        }
        validatedOverrides[def.id] = next;
      }
      acpPatch.overrides = validatedOverrides;
    }
    patch.acp = acpPatch;
  }

  if (source.autonomy !== undefined) {
    if (!source.autonomy || typeof source.autonomy !== "object" || Array.isArray(source.autonomy)) {
      throw new Error("autonomy settings must be an object");
    }
    const au = source.autonomy as Record<string, unknown>;
    const autonomyPatch: NonNullable<PlatformSettingsPatch["autonomy"]> = {};
    if ("foremanPatrolEnabled" in au) {
      const enabled = au.foremanPatrolEnabled;
      if (typeof enabled !== "boolean") throw new Error("autonomy.foremanPatrolEnabled must be a boolean");
      autonomyPatch.foremanPatrolEnabled = enabled;
    }
    if ("experienceReviewIntervalHours" in au) {
      const hours = au.experienceReviewIntervalHours;
      if (typeof hours !== "number" || !Number.isSafeInteger(hours) || hours < 1) {
        throw new Error("autonomy.experienceReviewIntervalHours must be a positive whole number of hours");
      }
      autonomyPatch.experienceReviewIntervalHours = hours;
    }
    if (au.mode !== undefined) {
      if (au.mode !== "standard" && au.mode !== "bypass") throw new Error("autonomy.mode must be standard or bypass");
      autonomyPatch.mode = au.mode;
    }
    if (au.changesets !== undefined) {
      if (!au.changesets || typeof au.changesets !== "object" || Array.isArray(au.changesets)) {
        throw new Error("autonomy.changesets must be an object");
      }
      const cs = au.changesets as Record<string, unknown>;
      const nextCs: Partial<PlatformSettings["autonomy"]["changesets"]> = {};
      for (const tier of ["T0", "T1", "T2", "T3"] as const) {
        if (cs[tier] !== undefined) {
          if (cs[tier] !== "auto" && cs[tier] !== "review" && cs[tier] !== "human") {
            throw new Error(`autonomy.changesets.${tier} must be auto, review, or human`);
          }
          nextCs[tier] = cs[tier] as PlatformSignoffMode;
        }
      }
      autonomyPatch.changesets = nextCs;
    }
    patch.autonomy = autonomyPatch;
  }

  return patch;
}

/** Explicit image bindings and deployment settings retain their existing trust boundary. */
export function harnessScope(runtime: OfficialHarnessName, image?: string, settings = getActivePlatformSettings()) {
  if (settings.runtime.provider === "local" && !image) return "local";
  return settings.acp.scope[runtime] ?? "container";
}

export function mergePlatformSettings(base: PlatformSettings, patch?: PlatformSettingsPatch, updatedAt?: string): PlatformSettings {
  if (!patch) return base;
  const overrides: Partial<Record<OfficialHarnessName, HarnessRuntimeOverride>> = { ...base.acp.overrides };
  const enabled: Partial<Record<OfficialHarnessName, boolean>> = { ...base.acp.enabled };
  if (patch.acp?.enabled) {
    for (const [key, value] of Object.entries(patch.acp.enabled)) {
      enabled[key as OfficialHarnessName] = value;
    }
  }
  if (patch.acp?.overrides) {
    for (const [key, value] of Object.entries(patch.acp.overrides)) {
      const runtimeKey = key as OfficialHarnessName;
      if (value === null) {
        delete overrides[runtimeKey];
      } else if (value) {
        overrides[runtimeKey] = { ...(overrides[runtimeKey] ?? {}), ...value };
      }
    }
  }
  return {
    uiLocale: patch.uiLocale ?? base.uiLocale,
    promptLocale: patch.promptLocale ?? base.promptLocale,
    runtime: {
      provider: patch.runtime?.provider ?? base.runtime.provider,
      podmanExecutable: patch.runtime && "podmanExecutable" in patch.runtime ? patch.runtime.podmanExecutable : base.runtime.podmanExecutable,
      kiriMode: patch.runtime?.kiriMode ?? base.runtime.kiriMode,
      kiriSocket: patch.runtime && "kiriSocket" in patch.runtime ? patch.runtime.kiriSocket : base.runtime.kiriSocket,
      dockerhubMirror: patch.runtime && "dockerhubMirror" in patch.runtime ? patch.runtime.dockerhubMirror : base.runtime.dockerhubMirror,
    },
    sandbox: {
      egressRelayImage: patch.sandbox && "egressRelayImage" in patch.sandbox ? patch.sandbox.egressRelayImage : base.sandbox.egressRelayImage,
      egressAllowedHosts: patch.sandbox?.egressAllowedHosts ?? base.sandbox.egressAllowedHosts,
      defaultOperatorNetwork: patch.sandbox?.defaultOperatorNetwork ?? base.sandbox.defaultOperatorNetwork,
      foremanClaimTimeoutSeconds: patch.sandbox?.foremanClaimTimeoutSeconds ?? base.sandbox.foremanClaimTimeoutSeconds,
      foremanUnavailableGraceSeconds: patch.sandbox?.foremanUnavailableGraceSeconds ?? base.sandbox.foremanUnavailableGraceSeconds,
    },
    acp: {
      npmRegistry: patch.acp && "npmRegistry" in patch.acp ? patch.acp.npmRegistry : base.acp.npmRegistry,
      enableSessionResume: patch.acp?.enableSessionResume ?? base.acp.enableSessionResume,
      enabled,
      scope: { ...base.acp.scope, ...patch.acp?.scope },
      overrides,
    },
    autonomy: {
      mode: patch.autonomy?.mode ?? base.autonomy.mode,
      foremanPatrolEnabled: patch.autonomy?.foremanPatrolEnabled ?? base.autonomy.foremanPatrolEnabled,
      experienceReviewIntervalHours: patch.autonomy?.experienceReviewIntervalHours ?? base.autonomy.experienceReviewIntervalHours,
      changesets: {
        ...base.autonomy.changesets,
        ...(patch.autonomy?.changesets ?? {}),
      },
    },
    updatedAt: updatedAt ?? base.updatedAt,
  };
}

export function mergePlatformSettingsPatches(existing: PlatformSettingsPatch, patch: PlatformSettingsPatch): PlatformSettingsPatch {
  return {
    uiLocale: patch.uiLocale ?? existing.uiLocale,
    promptLocale: patch.promptLocale ?? existing.promptLocale,
    runtime: { ...existing.runtime, ...patch.runtime },
    sandbox: { ...existing.sandbox, ...patch.sandbox },
    acp: {
      ...existing.acp,
      ...patch.acp,
      enabled: { ...existing.acp?.enabled, ...patch.acp?.enabled },
      scope: { ...existing.acp?.scope, ...patch.acp?.scope },
      overrides: { ...existing.acp?.overrides, ...patch.acp?.overrides },
    },
    autonomy: {
      ...existing.autonomy,
      ...patch.autonomy,
      changesets: { ...existing.autonomy?.changesets, ...patch.autonomy?.changesets },
    },
  };
}

export function stripRemovedPlatformSettings(value: unknown): PlatformSettingsPatch {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const source = value as Record<string, unknown>;
  const next = JSON.parse(JSON.stringify(source)) as PlatformSettingsPatch;
  const sandbox = next.sandbox as Record<string, unknown> | undefined;
  const acp = next.acp as Record<string, unknown> | undefined;
  if (sandbox) delete sandbox.pidsLimit;
  if (sandbox) delete sandbox.pids_limit;
  if (acp) delete acp.startTimeoutMs;
  if (acp) delete acp.start_timeout_ms;
  if (acp?.overrides && typeof acp.overrides === "object") {
    for (const override of Object.values(acp.overrides as Record<string, unknown>)) {
      if (!override || typeof override !== "object" || Array.isArray(override)) continue;
      delete (override as Record<string, unknown>).cliFallback;
      delete (override as Record<string, unknown>).cli_fallback;
    }
  }
  return next;
}

/** An administrator selecting local in Settings can temporarily run existing
 * profiles locally. Keep their pinned images intact for a later switch back. */
export function localProfileOverride(settings?: Record<string, unknown>) {
  const saved = settings?.runtime as PlatformSettingsPatch["runtime"];
  return (saved?.provider ?? process.env.MAO_CONTAINER_RUNTIME?.trim().toLowerCase()) === "local";
}

export function setActivePlatformSettingsOverride(patch: PlatformSettingsPatch): void {
  activeOverride = patch;
}

export function getActivePlatformSettings(env: NodeJS.ProcessEnv = process.env): PlatformSettings {
  return mergePlatformSettings(defaultPlatformSettings(env), activeOverride);
}
