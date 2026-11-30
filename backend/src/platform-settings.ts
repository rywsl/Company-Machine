import { officialHarness, type HarnessTransportKind, type OfficialHarnessName } from "./harness";

export type PlatformContainerRuntime = "podman" | "kiri";
export type PlatformKiriMode = "auto" | "linux-socket" | "wsl";
export type PlatformAutonomyMode = "standard" | "bypass";
export type PlatformSignoffMode = "auto" | "review" | "human";

export interface HarnessRuntimeOverride {
  executable?: string;
  acpExecutable?: string;
  acpArgs?: string[];
  transportPreference?: HarnessTransportKind;
  cliFallback?: boolean;
}

export interface PlatformSettings {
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
    pidsLimit: number;
    foremanClaimTimeoutSeconds: number;
    foremanUnavailableGraceSeconds: number;
  };
  acp: {
    npmRegistry?: string;
    startTimeoutMs: number;
    enableSessionResume: boolean;
    enabled: Partial<Record<OfficialHarnessName, boolean>>;
    scope: Partial<Record<OfficialHarnessName, "local" | "container">>;
    overrides: Partial<Record<OfficialHarnessName, HarnessRuntimeOverride>>;
  };
  autonomy: {
    mode: PlatformAutonomyMode;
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
  if (cleaned.length > 512 || !safePathPattern.test(cleaned) || cleaned.split(/[\\/]/).includes("..")) {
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
  const provider: PlatformContainerRuntime = rawProvider === "kiri" ? "kiri" : "podman";
  const rawKiriMode = env.MAO_KIRI_MODE?.trim().toLowerCase();
  const kiriMode: PlatformKiriMode = rawKiriMode === "linux-socket" || rawKiriMode === "wsl" ? rawKiriMode : "auto";
  const envHosts = (env.MAO_HARNESS_EGRESS_HOSTS ?? "")
    .split(",")
    .map((host) => host.trim().toLowerCase().replace(/\.$/, ""))
    .filter((host) => host.length > 0 && host.length <= 253 && domainPattern.test(host));
  return {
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
      pidsLimit: 256,
      foremanClaimTimeoutSeconds: boundedInt(env.MAO_FOREMAN_CLAIM_TIMEOUT_S, 900, 30, 86_400),
      foremanUnavailableGraceSeconds: boundedInt(env.MAO_FOREMAN_UNAVAILABLE_GRACE_S, 0, 0, 86_400),
    },
    acp: {
      npmRegistry: cleanString(env.MAO_NPM_REGISTRY),
      startTimeoutMs: 30_000,
      enableSessionResume: true,
      enabled: { ...DEFAULT_HARNESS_ENABLED },
      scope: {},
      overrides: {},
    },
    autonomy: {
      mode: "standard",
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

  if (source.runtime !== undefined) {
    if (!source.runtime || typeof source.runtime !== "object" || Array.isArray(source.runtime)) {
      throw new Error("runtime settings must be an object");
    }
    const rt = source.runtime as Record<string, unknown>;
    const runtimePatch: Partial<PlatformSettings["runtime"]> = {};
    if (rt.provider !== undefined) {
      if (rt.provider !== "podman" && rt.provider !== "kiri") throw new Error("runtime.provider must be podman or kiri");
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
    if ("pidsLimit" in sb || "pids_limit" in sb) {
      sandboxPatch.pidsLimit = boundedInt(sb.pidsLimit ?? sb.pids_limit, 256, 32, 65_536, "sandbox.pidsLimit");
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
    if ("startTimeoutMs" in acp || "start_timeout_ms" in acp) {
      acpPatch.startTimeoutMs = boundedInt(acp.startTimeoutMs ?? acp.start_timeout_ms, 30_000, 1_000, 600_000, "acp.startTimeoutMs");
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
        if ("cliFallback" in item || "cli_fallback" in item) {
          const fb = item.cliFallback ?? item.cli_fallback;
          if (fb !== undefined && typeof fb !== "boolean") throw new Error(`acp.overrides.${def.id}.cliFallback must be a boolean`);
          if (fb !== undefined) next.cliFallback = fb;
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
      pidsLimit: patch.sandbox?.pidsLimit ?? base.sandbox.pidsLimit,
      foremanClaimTimeoutSeconds: patch.sandbox?.foremanClaimTimeoutSeconds ?? base.sandbox.foremanClaimTimeoutSeconds,
      foremanUnavailableGraceSeconds: patch.sandbox?.foremanUnavailableGraceSeconds ?? base.sandbox.foremanUnavailableGraceSeconds,
    },
    acp: {
      npmRegistry: patch.acp && "npmRegistry" in patch.acp ? patch.acp.npmRegistry : base.acp.npmRegistry,
      startTimeoutMs: patch.acp?.startTimeoutMs ?? base.acp.startTimeoutMs,
      enableSessionResume: patch.acp?.enableSessionResume ?? base.acp.enableSessionResume,
      enabled,
      scope: { ...base.acp.scope, ...patch.acp?.scope },
      overrides,
    },
    autonomy: {
      mode: patch.autonomy?.mode ?? base.autonomy.mode,
      changesets: {
        ...base.autonomy.changesets,
        ...(patch.autonomy?.changesets ?? {}),
      },
    },
    updatedAt: updatedAt ?? base.updatedAt,
  };
}

export function setActivePlatformSettingsOverride(patch: PlatformSettingsPatch): void {
  activeOverride = patch;
}

export function getActivePlatformSettings(env: NodeJS.ProcessEnv = process.env): PlatformSettings {
  return mergePlatformSettings(defaultPlatformSettings(env), activeOverride);
}
