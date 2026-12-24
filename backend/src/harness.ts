import { prompts, type PromptLibrary } from "./prompt-library";
import { perceptionHarnessCapabilities, type PerceptionHarnessCapabilities } from "./perception-harness";
/** Official Harness declarations and transport boundaries.
 *
 * MAO schedules and observes these processes. The model loop, tool policy and
 * provider authentication remain inside the official Harness.
 */

import { basename, isAbsolute, join, resolve } from "node:path";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { PodmanError, resolveContainerImage, runCommand } from "../runtime/podman";
import { selectedContainerClient, selectedContainerProvider } from "../runtime/selected";
import { isLocalRuntime } from "../runtime/local-mode";
import { findHostExecutable, localHarnessCommand, windowsClaudeExecutable } from "./harness-local";
import { machineBaseImage, openContainerLoopbackPort, type MachineServicePorts } from "../runtime/machine-service-ports";
import { prepareHarnessEgress } from "./harness-sandbox";
import { foremanMailboxTarget } from "./foreman-mailbox";
import { projectSourceRoot, type ProjectSourceMount } from "./project-source-mounts";
import { materialInputRoot, materialOutputRoot, type MaterialInputMount } from "./material-files";
import { randomUuid, SystemClock, type Clock } from "./legacy/foundation";
import { operatorMailboxEnv, operatorMailboxTarget, operatorToolManifestEnv, operatorToolManifestTarget, platformContractEnv, platformContractTarget, writeOperatorToolManifest, type OperatorToolManifest as PlatformOperatorToolManifest } from "./platform-contract";
import { machineWorkspaceEnv, machineWorkspaceTarget } from "./machine-development-types";
import { stageZCodeProfile, zcodeCliPrefix, zcodeContainerProviderFile, zcodeNativeRequirement } from "./zcode-harness";
import { deepSeekContainerHome, identifyDeepSeekCheckpointEngine, openDeepSeekOperatorCheckpoint, requireDeepSeekCheckpointFiles, type DeepSeekOperatorCheckpoint } from "./deepseek-checkpoint";
import { objectiveWorkerMcpBridge, objectiveWorkerMcpTarget, type ObjectiveWorkerMcp } from "./objective-worker-mcp";
import { validateOperatorSandboxGrant, type OperatorSandboxGrant } from "./runtime-revisions";
import { getActivePlatformSettings } from "./platform-settings";
import { stopWindowsProcessTree } from "./windows-harness-process";

export type { OperatorSandboxGrant };

export interface OperatorSandboxMount {
  source: string;
  target: string;
  readonly?: boolean;
}

type CompiledOperatorSandboxGrant = {
  uid: number;
  gid: number;
  capabilities: string[];
  noNewPrivileges: boolean;
  readOnly: boolean;
  sourceWrite: boolean;
  mounts: OperatorSandboxMount[];
  network?: OperatorSandboxGrant["network"];
  tools: PlatformOperatorToolManifest;
};

function validateOperatorPath(path: string, label: string): string {
  if (!isAbsolute(path) || /[,\u0000-\u001f\u007f]/.test(path) || (label !== "mount source" && path.includes(":")) || path.split(/[\\/]/).some((part) => part === "..")) {
    throw new Error(`Invalid Operator sandbox ${label}`);
  }
  return path;
}

export function compileOperatorSandboxGrant(input?: OperatorSandboxGrant, resolvedMounts: readonly OperatorSandboxMount[] = []): CompiledOperatorSandboxGrant {
  if (input === undefined) return {
    uid: 10001, gid: 10001, capabilities: [], noNewPrivileges: true, readOnly: true, sourceWrite: false, mounts: [],
    tools: { mcp: [], services: [] },
  };
  const grant = validateOperatorSandboxGrant(input);
  if (!grant.writableMounts && resolvedMounts.length) throw new Error("Operator sandbox mounts are not authorized");
  if (grant.writableMounts && grant.writableMounts.length !== resolvedMounts.length) throw new Error("Operator sandbox mount sources are unresolved");
  if (grant.writableMounts && grant.writableMounts.some((authorized, index) => authorized.target !== resolvedMounts[index]?.target)) {
    throw new Error("Operator sandbox mount target does not match its grant");
  }
  if (grant.writableMounts && resolvedMounts.some((mount) => mount.readonly !== false)) throw new Error("Operator sandbox writable mount must be read-write");
  const mounts = [...resolvedMounts].map((mount) => {
    if (!mount || typeof mount !== "object" || Array.isArray(mount) || typeof mount.source !== "string" || typeof mount.target !== "string") {
      throw new Error("Invalid Operator sandbox mount");
    }
    const source = validateOperatorPath(mount.source, "mount source");
    const target = validateOperatorPath(mount.target, "mount target");
    if (target === "/" || /(?:^|[\\/])(?:docker|podman)\.sock$/i.test(source) || /(?:^|[\\/])(?:docker|podman)\.sock$/i.test(target)) {
      throw new Error("Operator sandbox socket mounts are forbidden");
    }
    if (realpathSync(source) !== source || !statSync(source, { throwIfNoEntry: false })) throw new Error("Operator sandbox mount source is unavailable");
    return { source, target, readonly: mount.readonly !== false };
  });
  const uid = grant.uid ?? (grant.runAs === "root" ? 0 : 10001);
  const gid = grant.gid ?? (grant.runAs === "root" ? 0 : 10001);
  if ((grant.linuxCapabilities ?? []).some((capability) => !/^CAP_[A-Z0-9_]+$/.test(capability))) throw new Error("Invalid Operator sandbox capability");
  return {
    uid, gid, capabilities: [...(grant.linuxCapabilities ?? [])], noNewPrivileges: grant.noNewPrivileges ?? true, readOnly: grant.readOnly ?? true, sourceWrite: grant.sourceWrite === true,
    mounts, network: grant.network, tools: { mcp: [...(grant.mcpTools ?? [])], services: [...(grant.services ?? [])] },
  };
}

export const harnessControlPlaneRoot = resolve(import.meta.dir, "../..");

export type OfficialHarnessName = "claude-code" | "codex" | "deepseek-harness" | "zcode" | "kimi-code" | "pi" | "qwen-code" | "antigravity-cli";
export type HarnessTransportKind = "acp" | "official-cli";

export type HarnessClientCapabilities = {
  subagents?: Record<string, unknown>;
  session?: {
    cursors?: Record<string, unknown>;
    promptSuggestions?: Record<string, unknown>;
  };
};

/** A single frame attachment supplied by the perception runtime. It is sent
 * only over ACP when the Agent advertises prompt image support. */
export type HarnessContextImage = Readonly<{
  leaseId?: string;
  mimeType: "image/png";
  data: string;
  frame?: number;
  captureSequence?: number;
  structureRevision?: number;
}>;

export type HarnessPerceptionStep = () => Promise<{
  contextTail?: string;
  contextCurrent?: () => Promise<boolean>;
  contextImages?: () => Promise<readonly HarnessContextImage[] | undefined>;
  confirmDelivery?: () => void;
} | undefined>;

export type HarnessMcpServer = Record<string, unknown>;

export interface HarnessDefinition {
  id: OfficialHarnessName;
  displayName: string;
  executable: string;
  /** Official published aliases used by distributions with a different bin name. */
  aliases?: readonly string[];
  /** ACP adapter executable. Adapters are provisioned separately from the CLI. */
  acpExecutable?: string;
  acpAliases?: readonly string[];
  acpArgs?: readonly string[];
  /** ACP executable is a separately injected adapter and is not implied by a CLI image. */
  acpExternal?: boolean;
  transportPreference: HarnessTransportKind;
  transcriptFormat: "json" | "stream-json" | "codex-jsonl" | "acp-events";
  supportsResume: boolean;
  /** MAO's event, cancellation, image, and offline-replay boundaries for this transport. */
  perceptionCapabilities: PerceptionHarnessCapabilities;
  clientCapabilities?: HarnessClientCapabilities;
}

export interface HarnessSessionRequest {
  promptLibrary?: PromptLibrary;
  onAcpConfiguration?: (info: { model?: string; agent?: string; version?: string; effort?: string; efforts: string[] }) => void;
  promptLocale?: import("./platform-settings").PlatformLocale;
  task: string;
  contract: string;
  /** Host-authored perception JSON appended after the complete stable task. */
  contextTail?: string;
  contextCurrent?: () => Promise<boolean>;
  /** A passive callback for native Harness steps that already exist. */
  perceptionStep?: HarnessPerceptionStep;
  /** Lazily rendered at dispatch so unsupported transports do not consume
   * image budget. Images are never converted to filesystem references. */
  contextImages?: () => Promise<readonly HarnessContextImage[] | undefined>;
  model: string;
  requireModelSelection?: boolean;
  /** Requested reasoning depth. Official transports may expose this as a CLI or ACP option. */
  thinkingEffort?: string;
  /** Requested context window in tokens when the official Harness exposes it. */
  contextTokens?: number;
  /** Requested per-session turn limit when the official Harness exposes it. */
  maxTurns?: number;
  /** Requested per-session spend cap when the official Harness exposes it. */
  /** Reject startup when one of the requested execution options is unavailable. */
  requireExecutionParameters?: boolean;
  cwd: string;
  env?: Record<string, string>;
  resumeId?: string;
  requireSessionResume?: boolean;
  /** Permit a single in-session continuation of truncated prose, before any tool or business event. */
  continueTruncatedText?: boolean;
  onOfficialSession?: (sessionId: string) => Promise<void>;
  /** Forward the official Harness tool surface for this Foreman turn. */
  nativeToolPassthrough?: boolean;
  /** An external A2A turn uses the restricted mailbox even in a trusted Foreman container. */
  externalForeman?: boolean;
  operatorPermissionActive?: () => boolean | Promise<boolean>;
  foremanMode?: "plan" | "default";
  /** Enables full external research actions during a trusted Foreman plan turn. */
  foremanResearch?: boolean;
  /** Server-selected execution turn with an active management mailbox. */
  foremanManagement?: boolean;
  foremanPreviousMode?: string;
  onForemanPreviousMode?: (mode: string, sessionId: string) => void | Promise<void>;
  onForemanPlanReview?: (body: string) => Promise<"execute" | "revise">;
  containerImage?: string;
  deepSeekOperatorCheckpoint?: DeepSeekOperatorCheckpoint;
  pullPolicy?: "never";
  network?: "none" | "egress" | "bridge";
  /** Authorizes bridge networking under the Operator profile's baseline policy. */
  allowOperatorBridge?: boolean;
  egressBaseUrl?: string;
  delegatedModelPort?: number;
  egressScope?: "base-url";
  foremanMailbox?: string;
  platformContractRoot?: string;
  operatorMailbox?: string;
  objectiveWorkerMcp?: ObjectiveWorkerMcp;
  /** Additional MCP servers declared for this session. */
  mcpServers?: readonly HarnessMcpServer[];
  /** Foreman-approved Operator container changes. */
  operatorSandboxGrant?: OperatorSandboxGrant;
  /** Canonical host paths resolved from grant writableMounts by the execution context. */
  operatorSandboxMounts?: readonly OperatorSandboxMount[];
  machineWorkspace?: string;
  /** A trusted Foreman container gets a writable private root and root UID. */
  trustedForeman?: boolean;
  /** Enables the confined official CLI to write approved Operator outputs. */
  operatorWritableWorkspace?: boolean;
  /** Explicit Operator Harness capability profile. Full access is confined to a pinned container. */
  operatorHarnessAccess?: "standard" | "full_container";
  /** Host directory isolated for a trusted Foreman container's workspace. */
  foremanWorkspace?: string;
  /** Persistent HOME for a trusted Foreman container's official session data. */
  foremanHome?: string;
  projectSources?: ProjectSourceMount[];
  materialFiles?: { outputDirectory?: string; inputs: MaterialInputMount[] };
}

export interface HarnessPlanEntry {
  content: string;
  priority: "high" | "medium" | "low";
  status: "pending" | "in_progress" | "completed";
}

export interface HarnessEvent {
  type: "session.started" | "text.delta" | "plan.update" | "record" | "secret.request" | "operator.signal" | "tool.started" | "tool.finished" | "session.finished" | "session.failed" | "raw";
  sessionId?: string;
  text?: string;
  plan?: { entries: HarnessPlanEntry[]; body?: string; removed?: boolean; planId?: string };
  metadata?: Record<string, unknown>;
  /** Original decoded event for transports that expose events beyond MAO's projection. */
  raw?: Record<string, unknown>;
}

export function harnessEventTerminal(event: HarnessEvent): boolean {
  return event.type === "session.finished" || event.type === "session.failed"
    || (event.type === "raw" && event.metadata?.terminal === true);
}

export function harnessEventTransportFailure(event: HarnessEvent): boolean {
  return (event.type === "raw" && typeof event.metadata?.transportError === "string")
    || (event.type === "session.failed" && event.metadata?.source === "transport");
}

export function harnessEventOfficialFailure(event: HarnessEvent): boolean {
  return (event.type === "session.failed" && event.metadata?.source !== "transport" && event.metadata?.source !== "process")
    || (event.type === "raw" && event.metadata?.officialFailure === true);
}

export function harnessEventProcessExit(event: HarnessEvent): boolean {
  return (event.type === "session.failed" && event.metadata?.source === "process")
    || (event.type === "raw" && event.metadata?.processExit === true);
}

export function harnessFailureReason(event: HarnessEvent): string {
  const reason = event.metadata?.reason;
  if (typeof reason === "string" && reason.trim()) return reason;
  const message = event.metadata?.message;
  if (typeof message === "string" && message.trim()) return message;
  const stopReason = event.metadata?.stopReason;
  if (typeof stopReason === "string" && stopReason.trim()) return `ACP stop reason: ${stopReason}`;
  const transportError = event.metadata?.transportError;
  if (typeof transportError === "string" && transportError.trim()) return transportError;
  const stderr = event.metadata?.stderr;
  return typeof stderr === "string" && stderr.trim() ? stderr.trim() : "official-harness-session-failed";
}

export function harnessFailurePayload(event: HarnessEvent): string {
  if (event.metadata?.codexThreadStatus === "systemError" && event.metadata.officialFailure === true) {
    return event.metadata.reason === "codex-acp-missing-openai-api-key" ? "codex-acp-missing-openai-api-key" : "codex-acp-system-error";
  }
  const source = harnessEventTransportFailure(event) ? "transport"
    : harnessEventProcessExit(event) ? "process" : "official";
  return JSON.stringify({ source, reason: harnessFailureReason(event), ...(event.raw ? { raw: event.raw } : {}) });
}

export interface HarnessSession {
  readonly id: string;
  readonly officialSessionId?: string;
  /** A result from an exhausted CLI stream. The official CLI reports the amount. */
  readonly reportedCost?: HarnessCostReceipt;
  events(): AsyncIterable<HarnessEvent>;
  close(): Promise<void>;
}

export interface HarnessCostReceipt {
  readonly source: "claude-cli-result";
  readonly sessionId: string;
  readonly amountMicrousd: number;
}

export interface HarnessTransport {
  start(request: HarnessSessionRequest): Promise<HarnessSession>;
}

export type OfficialProcess = {
  stdout: ReadableStream<Uint8Array>;
  stderr?: ReadableStream<Uint8Array>;
  stderrRedactions?: readonly string[];
  exited?: Promise<number>;
  stdin?: {
    write(data: Uint8Array): Promise<void> | void;
    end?(): Promise<void> | void;
  };
  kill(): void | Promise<void>;
};

type SpawnOptions = Pick<HarnessSessionRequest, "cwd" | "containerImage" | "deepSeekOperatorCheckpoint" | "pullPolicy" | "network" | "allowOperatorBridge" | "egressBaseUrl" | "egressScope" | "delegatedModelPort" | "foremanMailbox" | "platformContractRoot" | "operatorMailbox" | "trustedForeman" | "operatorWritableWorkspace" | "operatorHarnessAccess" | "foremanWorkspace" | "foremanHome" | "projectSources" | "materialFiles" | "operatorSandboxGrant" | "operatorSandboxMounts" | "machineWorkspace">
  & { env: Record<string, string>; stdout: "pipe"; stdin?: "pipe" | "ignore"; foremanWorkspaceReadOnly?: boolean; piModelsFile?: string; kimiConfigFile?: string; antigravitySettingsFile?: string; zcodeProviderFile?: string; zcodeModel?: string; objectiveWorkerMailbox?: string; containerImageLaunch?: string; localLaunch?: string[] };
type HarnessRelay = Awaited<ReturnType<typeof prepareHarnessEgress>>;
export type OfficialSpawn = (argv: string[], options: SpawnOptions) => OfficialProcess | Promise<OfficialProcess>;
const SENSITIVE_ENDPOINT_QUERY = /(?:api[_-]?key|secret|token|password|authorization|credential)/i;
export const piContainerMountRequirement = "Pi Base URL profiles require a local Linux container runtime for the private model configuration";
const piContainerConfigRoot = "/tmp";
const kimiContainerConfigRoot = "/tmp";
const kimiDefaultBaseUrl = "https://api.kimi.com/coding/v1";

const acpSubagents: HarnessClientCapabilities = { subagents: {} };
const claudeCapabilities: HarnessClientCapabilities = { subagents: {}, session: { cursors: {}, promptSuggestions: {} } };
const DEFINITIONS: Record<OfficialHarnessName, Omit<HarnessDefinition, "perceptionCapabilities">> = {
  "claude-code": { id: "claude-code", displayName: "Claude Code", executable: "claude", acpExecutable: "claude-agent-acp", acpExternal: true, transportPreference: "acp", transcriptFormat: "stream-json", supportsResume: true, clientCapabilities: claudeCapabilities },
  codex: { id: "codex", displayName: "Codex", executable: "codex", acpExecutable: "codex-acp", acpExternal: true, transportPreference: "acp", transcriptFormat: "codex-jsonl", supportsResume: true, clientCapabilities: acpSubagents },
  "deepseek-harness": { id: "deepseek-harness", displayName: "DeepSeek Harness", executable: "deepseek-harness", aliases: ["dsh-acp", "dsh"], acpExecutable: "dsh-acp", acpAliases: ["dsh"], acpArgs: ["--profile", "acp"], transportPreference: "acp", transcriptFormat: "acp-events", supportsResume: true, clientCapabilities: acpSubagents },
  zcode: { id: "zcode", displayName: "ZCode", executable: "zcode", acpExecutable: "zcode-acp-server", acpExternal: true, transportPreference: "acp", transcriptFormat: "json", supportsResume: true, clientCapabilities: acpSubagents },
  "kimi-code": { id: "kimi-code", displayName: "Kimi Code", executable: "kimi", transportPreference: "acp", transcriptFormat: "acp-events", supportsResume: true, clientCapabilities: acpSubagents },
  pi: { id: "pi", displayName: "Pi", executable: "pi", acpExecutable: "openma-pi-acp", acpExternal: true, transportPreference: "acp", transcriptFormat: "stream-json", supportsResume: true, clientCapabilities: acpSubagents },
  "qwen-code": { id: "qwen-code", displayName: "Qwen Code", executable: "qwen", acpArgs: ["--acp"], transportPreference: "acp", transcriptFormat: "stream-json", supportsResume: false, clientCapabilities: acpSubagents },
  "antigravity-cli": { id: "antigravity-cli", displayName: "Antigravity CLI", executable: "agy", acpArgs: ["acp"], transportPreference: "acp", transcriptFormat: "acp-events", supportsResume: true },
};

export function officialHarnesses(): HarnessDefinition[] {
  return Object.values(DEFINITIONS).map(withPerceptionCapabilities);
}

export function officialHarness(id: string): HarnessDefinition | undefined {
  return Object.hasOwn(DEFINITIONS, id) ? withPerceptionCapabilities(DEFINITIONS[id as OfficialHarnessName]) : undefined;
}

function withPerceptionCapabilities(definition: Omit<HarnessDefinition, "perceptionCapabilities">): HarnessDefinition {
  return {
    ...definition,
    perceptionCapabilities: perceptionHarnessCapabilities({
      transport: definition.transportPreference,
      supportsResume: definition.supportsResume,
      id: definition.id,
    }),
  };
}

/**
 * The official CLI and ACP process supplies its own system prompt. MAO context
 * supplements that prompt and must not replace the Harness's native guidance.
 */
export const perceptionContextTailMarker = "MAO_PERCEPTION_CONTEXT_V1";

/** Keep the complete stable prompt untouched and append dynamic data once. */
export function harnessContextTail(contextTail?: string): string {
  return contextTail?.trim() ? `\n\n[${perceptionContextTailMarker}]\n${contextTail}\n[/${perceptionContextTailMarker}]` : "";
}

export function harnessPrompt(contract: string, task: string, locale = getActivePlatformSettings().promptLocale,
  library = prompts, contextTail?: string): string {
  const stable = [library.render("shared.harness", locale), contract, task].join("\n\n");
  return stable + harnessContextTail(contextTail);
}

export function harnessCatalog(profiles: readonly { runtime?: unknown; image?: unknown; executionMode?: unknown; execution_mode?: unknown }[] = [], settings = getActivePlatformSettings()) {
  return officialHarnesses().map(definition => {
    const matching = profiles.filter(profile => profile.runtime === definition.id);
    const enabled = Boolean(settings.acp.enabled[definition.id]);
    const localOnly = matching.length > 0 && matching.every(profile => !profile.image && (profile.executionMode ?? profile.execution_mode) === "native_host");
    const scope = settings.acp.scope[definition.id] ?? (localOnly || !matching.length && settings.runtime.provider === "local" ? "local" : "container");
    return {
      id: definition.id, name: definition.displayName, kind: "agent-cli", source: "official", roles: ["operator", "foreman"],
      enabled, available: enabled, state: enabled ? "enabled" : "disabled", execution_scope: scope,
      host_available: scope === "local", container_configured: matching.some(profile => Boolean(profile.image)),
      capabilities: { resume: definition.supportsResume, stream: true },
    };
  });
}

/** Resolves an installed official executable while preserving the declared name for containers. */
export function resolveHarnessExecutable(definition: HarnessDefinition, containerImage?: string): string {
  if (containerImage) return definition.executable;
  if (definition.id === "zcode") {
    try { const prefix = zcodeCliPrefix(); if (prefix) return prefix[0]; }
    catch { return definition.executable; }
  }
  return [definition.executable, ...(definition.aliases ?? [])].find((candidate) => Boolean(Bun.which(candidate))) ?? definition.executable;
}

export function resolveHarnessAcpExecutable(definition: HarnessDefinition, containerImage?: string): string {
  if (containerImage) return definition.acpExecutable ?? definition.executable;
  const candidates = [definition.acpExecutable, ...(definition.acpAliases ?? [])].filter((value): value is string => Boolean(value));
  return candidates.find((candidate) => Boolean(findHostExecutable(candidate))) ?? candidates[0] ?? definition.executable;
}

// An explicitly supplied transport owns its subprocess. Normal launches use ACP.
export function useAcpProcess(cli?: OfficialSpawn, acp?: unknown): boolean {
  return Boolean(acp) || !cli;
}

export function harnessCredentialVariable(definition: HarnessDefinition): string | undefined {
  if (definition.id === "deepseek-harness") return "DEEPSEEK_API_KEY";
  if (definition.id === "kimi-code") return "KIMI_API_KEY";
  if (definition.id === "qwen-code" || definition.id === "pi" || definition.id === "zcode") return "OPENAI_API_KEY";
  // Codex CLI reads OpenAI-compatible credentials from OPENAI_API_KEY.
  // Keep the deployment-level MAO_FOREMAN_CODEX_API_KEY source separate.
  if (definition.id === "codex") return "OPENAI_API_KEY";
  if (definition.id === "claude-code") return "ANTHROPIC_API_KEY";
  if (definition.id === "antigravity-cli") return "GEMINI_API_KEY";
}

/** Returns the official ACP process command, unwrapping the published Windows launcher when needed. */
export function officialAcpExecutable(definition: HarnessDefinition, containerImage?: string): string[] {
  const override = containerImage ? undefined : getActivePlatformSettings().acp.overrides[definition.id];
  const executable = override?.acpExecutable ?? resolveHarnessAcpExecutable(definition, containerImage);
  return [executable, ...(override?.acpArgs ?? (definition.id === "deepseek-harness" && basename(executable).startsWith("dsh-acp") ? [] : definition.acpArgs ?? []))];
}

export function chooseTransport(definition: HarnessDefinition, acpAvailable: boolean): HarnessTransportKind {
  if (definition.transportPreference === "acp" && !acpAvailable) throw new Error(`${definition.displayName} ACP transport is unavailable`);
  return definition.transportPreference;
}

/**
 * Selects a transport without inventing a CLI contract for an ACP-only
 * Harness. The compatibility helper above remains available to callers that
 * only need to inspect the declared preference.
 */
export function requireDeclaredTransport(definition: HarnessDefinition, acpAvailable: boolean): HarnessTransportKind {
  if (definition.transportPreference === "acp" && acpAvailable) return "acp";
  throw new Error(`${definition.displayName} has no available declared transport`);
}

export function harnessEndpointEnv(definition: HarnessDefinition, baseUrl: string): Record<string, string> {
  if (!baseUrl) return {};
  const url = new URL(baseUrl);
  if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.hash
    || [...url.searchParams.keys()].some((key) => SENSITIVE_ENDPOINT_QUERY.test(key))) {
    throw new Error("Harness Base URL must be an HTTP(S) address without credentials");
  }
  if (definition.id === "claude-code") return { ANTHROPIC_BASE_URL: baseUrl };
  if (definition.id === "codex" || definition.id === "qwen-code") {
    const endpoint = new URL(baseUrl);
    if (endpoint.pathname === "" || endpoint.pathname === "/") endpoint.pathname = "/v1";
    return { OPENAI_BASE_URL: endpoint.toString().replace(/\/$/, "") };
  }
  // Kimi Code accepts a provider base URL. For a host-only gateway, use its
  // OpenAI-compatible `/v1` route while preserving an explicit path.
  if (definition.id === "kimi-code") {
    const endpoint = new URL(baseUrl);
    if (endpoint.pathname === "" || endpoint.pathname === "/") endpoint.pathname = "/v1";
    const value = endpoint.toString().replace(/\/$/, "");
    return { KIMI_CODE_BASE_URL: value, KIMI_BASE_URL: value };
  }
  if (definition.id === "deepseek-harness") return { DEEPSEEK_BASE_URL: baseUrl };
  if (definition.id === "pi") return { MAO_PI_BASE_URL: baseUrl };
  if (definition.id === "zcode") return { MAO_ZCODE_BASE_URL: baseUrl };
  if (definition.id === "antigravity-cli") return { GOOGLE_GEMINI_BASE_URL: baseUrl };
  return {};
}

function codexCliForemanContainer(request: HarnessSessionRequest): boolean {
  return request.trustedForeman === true
    && /^([^\s@]+)@sha256:[a-f0-9]{64}$/i.test(request.containerImage ?? "")
    && Boolean(request.foremanMailbox);
}

export function officialCliInvocation(definition: HarnessDefinition, request: HarnessSessionRequest): string[] {
  const prompt = harnessPrompt(request.contract, request.task, request.promptLocale, request.promptLibrary, request.contextTail);
  const executable = resolveHarnessExecutable(definition, request.containerImage);
  if (definition.id === "codex") {
    const reasoning = request.thinkingEffort ? ["-c", `model_reasoning_effort=${JSON.stringify(request.thinkingEffort)}`] : [];
    // Codex does not consume OPENAI_BASE_URL as a provider override. Keep the
    // user-supplied OpenAI-compatible endpoint isolated in a named provider so
    // the official CLI sends Responses requests to the configured gateway.
    const provider = request.env?.OPENAI_BASE_URL ? [
      "-c", "model_provider=mao_openai",
      "-c", 'model_providers.mao_openai.name="MAO OpenAI-compatible"',
      "-c", `model_providers.mao_openai.base_url=${JSON.stringify(request.env.OPENAI_BASE_URL)}`,
      "-c", 'model_providers.mao_openai.wire_api="responses"',
      "-c", 'model_providers.mao_openai.env_key="OPENAI_API_KEY"',
    ] : [];
    const foremanContainer = codexCliForemanContainer(request);
    const fullOperatorContainer = request.operatorHarnessAccess === "full_container" && Boolean(request.containerImage) && !request.trustedForeman;
    const unattended = foremanContainer && request.foremanManagement || fullOperatorContainer || request.containerImage && request.operatorWritableWorkspace;
    const mailboxOnly = request.externalForeman || request.foremanMode === "plan" && !foremanContainer;
    const writable = request.foremanMailbox ? [request.containerImage ? foremanMailboxTarget + "/requests" : join(request.foremanMailbox, "requests")] : [];
    const access = mailboxOnly
      ? [
        "-c", 'approval_policy="never"',
        "-c", 'sandbox_mode="workspace-write"',
        "-c", `sandbox_workspace_write.writable_roots=${JSON.stringify(request.externalForeman ? writable : [foremanMailboxTarget + "/requests"])}`,
        "-c", "sandbox_workspace_write.exclude_tmpdir_env_var=true",
        "-c", "sandbox_workspace_write.exclude_slash_tmp=true",
        "-c", `sandbox_workspace_write.network_access=${!request.externalForeman && request.foremanResearch ? "true" : "false"}`,
      ]
      : unattended || request.foremanMode === "plan" && foremanContainer ? ["--dangerously-bypass-approvals-and-sandbox"] : [];
    return [executable, "exec", ...(request.resumeId ? ["resume"] : []), "--json", "--skip-git-repo-check", ...(request.nativeToolPassthrough && !request.externalForeman ? ["--search"] : []), ...access, ...provider, ...reasoning, "--model", request.model, ...(request.resumeId ? [request.resumeId] : []), prompt];
  }
  if (definition.id === "claude-code") {
    const effort = request.thinkingEffort && ["low", "medium", "high", "xhigh", "max"].includes(request.thinkingEffort)
      ? ["--effort", request.thinkingEffort] : [];
    const context = typeof request.contextTokens === "number" && Number.isInteger(request.contextTokens) && request.contextTokens >= 100_000 && request.contextTokens <= 1_000_000
      ? ["--autocompact", String(request.contextTokens)] : [];
    const trust = !request.externalForeman && (request.trustedForeman || request.operatorWritableWorkspace) ? ["--dangerously-skip-permissions"] : [];
    return [executable, "--print", "--model", request.model, ...effort, ...context, ...trust, "--output-format", "stream-json", "--verbose", "--include-partial-messages", ...(request.resumeId ? ["--resume", request.resumeId] : []), "--", prompt];
  }
  if (definition.id === "kimi-code") return [executable, "--model", request.model, "--output-format", "stream-json", ...(request.resumeId ? ["--session", request.resumeId] : []), "--prompt", prompt];
  if (definition.id === "antigravity-cli") return [executable, "--prompt", prompt, "--model", request.model, "--output-format", "stream-json", ...(request.resumeId ? ["--conversation", request.resumeId] : [])];
  if (definition.id === "deepseek-harness") {
    return ["dsh", "--profile", "headless", "--json", ...(request.resumeId ? ["--session-id", request.resumeId] : []), "--", prompt];
  }
  if (definition.id === "pi") return [executable, "--print", "--mode", "json",
    ...(request.env?.MAO_PI_BASE_URL ? ["--provider", "openai", ...(request.containerImage ? ["--no-session"] : [])] : []), "--model", request.model,
    ...(request.resumeId ? ["--session", request.resumeId] : []), prompt];
  if (definition.id === "zcode") return [...(zcodeCliPrefix() ?? [executable]), "--prompt", prompt, "--json", "--no-color",
    "--mode", !request.externalForeman && (request.trustedForeman || request.operatorWritableWorkspace) ? "yolo" : "guarded", ...(request.resumeId ? ["--resume", request.resumeId] : [])];
  if (definition.id === "qwen-code") return [executable, "-p", prompt, "--model", request.model, "--output-format", "stream-json",
    ...(request.env?.OPENAI_API_KEY ? ["--auth-type", "openai"] : [])];
  return [executable, "-p", prompt, "--model", request.model, "--output-format", "stream-json"];
}

function assertOfficialCliExecutionParameters(definition: HarnessDefinition, request: HarnessSessionRequest): void {
  if (request.thinkingEffort && definition.id !== "codex"
    && !(definition.id === "claude-code" && ["low", "medium", "high", "xhigh", "max"].includes(request.thinkingEffort))) {
    throw new Error("官方 Harness CLI 未提供执行参数能力: thinking_effort");
  }
  if (!request.requireExecutionParameters) return;
  const unsupported: string[] = [];
  if (request.contextTokens !== undefined) unsupported.push("context");
  if (request.maxTurns !== undefined) unsupported.push("max_turns");
  if (request.thinkingEffort !== undefined
    && definition.id !== "claude-code" && definition.id !== "codex") unsupported.push("thinking_effort");
  if (request.thinkingEffort !== undefined && definition.id === "claude-code"
    && !["low", "medium", "high", "xhigh", "max"].includes(request.thinkingEffort)) unsupported.push("thinking_effort");
  if (unsupported.length) throw new Error(`官方 Harness CLI 未提供执行参数能力: ${unsupported.join(", ")}`);
}

/** Decode one JSONL record emitted by an official Harness CLI. */
export function decodeOfficialLine(line: string): HarnessEvent | null {
  let value: unknown;
  try { value = JSON.parse(line); } catch { return null; }
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  const item = record.item && typeof record.item === "object" ? record.item as Record<string, unknown> : undefined;
  const message = record.message && typeof record.message === "object" ? record.message as Record<string, unknown> : undefined;
  const assistantMessageEvent = record.assistantMessageEvent && typeof record.assistantMessageEvent === "object"
    ? record.assistantMessageEvent as Record<string, unknown> : undefined;
  const type = typeof record.type === "string" ? record.type : typeof item?.type === "string" ? item.type : "";
  const session = record.session && typeof record.session === "object" ? record.session as Record<string, unknown> : undefined;
  const identifier = record.session_id ?? record.sessionId ?? record.thread_id ?? session?.id;
  const sessionId = typeof identifier === "string" ? identifier : undefined;
  if (type === "stream_event") {
    const event = record.event as { type?: string; delta?: { type?: string; text?: string } } | undefined;
    return event?.type === "content_block_delta" && event.delta?.type === "text_delta" && typeof event.delta.text === "string"
      ? { type: "text.delta", sessionId, text: event.delta.text, metadata: { partial: true }, raw: record }
      : { type: "raw", sessionId, metadata: record, raw: record };
  }
  if (type === "user") return null;
  const content = message?.content;
  const contentText = Array.isArray(content)
    ? content.filter((part) => part && typeof part === "object" && typeof (part as Record<string, unknown>).text === "string").map((part) => (part as Record<string, unknown>).text as string).join("")
    : undefined;
  const role = typeof record.role === "string" ? record.role : "";
  const directContent = typeof record.content === "string" ? record.content : undefined;
  if (!type && role === "assistant" && directContent !== undefined) {
    return { type: "text.delta", sessionId, text: directContent, metadata: record, raw: record };
  }
  const text = typeof record.text === "string" ? record.text : typeof record.delta === "string" ? record.delta
    : typeof assistantMessageEvent?.text === "string" ? assistantMessageEvent.text
      : typeof assistantMessageEvent?.delta === "string" ? assistantMessageEvent.delta
        : typeof item?.text === "string" ? item.text : typeof record.result === "string" ? record.result : contentText;
  const assistantEventType = typeof assistantMessageEvent?.type === "string" ? assistantMessageEvent.type : "";
  if ((type === "item.started" || type === "item.completed") && item?.type !== "agent_message") {
    const itemType = typeof item?.type === "string" ? item.type : "";
    // Codex's high-effort/ultra mode reports delegated workers as
    // `collab_tool_call` items. They are executable calls with their own
    // inputs and outputs, so keep them in the tool stream instead of
    // downgrading them to an opaque reasoning record.
    const toolItem = itemType.includes("tool") || itemType.includes("command") || itemType.includes("collab")
      || itemType.includes("subagent") || itemType === "file_change" || itemType === "web_search";
    return {
      type: toolItem ? type === "item.started" ? "tool.started" : "tool.finished" : "record",
      sessionId,
      text,
      metadata: record,
      raw: record,
    };
  }
  const eventType: HarnessEvent["type"] = type.includes("error") || type.includes("fail") || record.is_error === true ? "session.failed"
    : type === "item.completed" && item?.type === "agent_message" ? "text.delta"
    : type === "message_update" && assistantEventType === "text_delta" ? "text.delta"
      : type.includes("start") || type.includes("init") || type === "session" ? "session.started"
      : type === "mao.record" || type === "record" ? "record"
      : (type === "mao.operator_signal" || type === "operator.signal" || type === "mao.ask" || type === "ask") ? "operator.signal"
      : type.includes("secret") && type.includes("request") ? "secret.request"
      : type.includes("tool") && !type.includes("complete") ? "tool.started"
        : type.includes("complete") || type.includes("finish") || type.endsWith("_end") || type === "agent_settled" || type === "result" ? "session.finished"
          : "text.delta";
  if (eventType === "text.delta" && text === undefined) return { type: "raw", sessionId, metadata: record, raw: record };
  return { type: eventType, sessionId, text, metadata: record, raw: record };
}

function* decodeContentTools(record: Record<string, unknown>): Iterable<HarnessEvent> {
  const parts = (record.message as Record<string, unknown> | undefined)?.content;
  if (!Array.isArray(parts)) return;
  for (const part of parts) {
    if (part?.type === "tool_use" && record.type === "assistant") {
      yield { type: "tool.started", metadata: { toolCallId: part.id, toolName: part.name, input: part.input } };
    } else if (part?.type === "tool_result" && record.type === "user") {
      yield { type: "tool.finished", metadata: { toolCallId: part.tool_use_id,
        status: part.is_error === true ? "failed" : "completed", content: part.content } };
    }
  }
}

async function readDiagnostic(stream: ReadableStream<Uint8Array> | undefined, redactions: readonly string[] = []): Promise<string | undefined> {
  if (!stream) return undefined;
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let text = "";
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      text += decoder.decode(next.value, { stream: true });
    }
    text += decoder.decode();
  } finally {
    reader.releaseLock();
  }
  const scrubbed = redactions.filter(Boolean).reduce((value, secret) => value.replaceAll(secret, "[REDACTED]"), text)
    .replace(/\b(api[_-]?key|token|secret|password|authorization)(\s*[:=]\s*)([^\s,;]+)/gi, "$1$2[REDACTED]");
  return scrubbed.trim() || undefined;
}

function decodePiLine(line: string): HarnessEvent | null {
  let event: { type?: string; id?: string; message?: { role?: string; content?: Array<{ type?: string; text?: string }>; stopReason?: string } } | null;
  try { event = JSON.parse(line); } catch { return null; }
  if (!event || typeof event !== "object") return null;
  const raw = event as unknown as Record<string, unknown>;
  if (event.type === "session") return { type: "session.started", sessionId: typeof event.id === "string" ? event.id : undefined, raw };
  if (event.type === "tool_execution_start") return { type: "tool.started", raw };
  if (event.type === "tool_execution_end") return { type: "tool.finished", raw };
  if (event.type === "agent_end") return { type: "session.finished", raw };
  if (event.type !== "message_end" || event.message?.role !== "assistant") return { type: "raw", sessionId: typeof event.id === "string" ? event.id : undefined, metadata: raw, raw };
  if (event.message.stopReason === "error" || event.message.stopReason === "aborted") {
    return { type: "raw", metadata: { terminal: true, officialFailure: true, stopReason: event.message.stopReason }, raw: event as unknown as Record<string, unknown> };
  }
  const text = Array.isArray(event.message.content)
    ? event.message.content.filter((part) => part?.type === "text" && typeof part.text === "string").map(({ text }) => text).join("") : "";
  return text ? { type: "text.delta", text, raw } : { type: "raw", sessionId: typeof event.id === "string" ? event.id : undefined, metadata: raw, raw };
}

function zcodeResult(body: string): { sessionId: string; response: string } | undefined {
  let value: unknown;
  try { value = JSON.parse(body); } catch { return; }
  if (!value || typeof value !== "object") return;
  const { sessionId, response, projection } = value as { sessionId?: unknown; response?: unknown; projection?: { status?: unknown } };
  if (typeof sessionId === "string" && /^sess_[A-Za-z0-9-]+$/.test(sessionId) && typeof response === "string" && projection?.status === "idle") {
    return { sessionId, response };
  }
}

class OfficialCliSession implements HarnessSession {
  readonly id: string;
  private closed = false;
  private reader?: ReadableStreamDefaultReader<Uint8Array>;
  private closing?: Promise<void>;
  private cost?: HarnessCostReceipt;

  constructor(
    private readonly process: OfficialProcess,
    id: string,
    private readonly runtime: OfficialHarnessName,
    private readonly ephemeralPi: boolean,
    private readonly resumeId?: string,
    private readonly requireCodexThread = false,
  ) { this.id = id; }

  get reportedCost(): HarnessCostReceipt | undefined { return this.cost; }

  async *events(): AsyncIterable<HarnessEvent> {
    if (this.closed) return;
    const reader = this.process.stdout.getReader();
    this.reader = reader;
    const diagnostic = readDiagnostic(this.process.stderr, this.process.stderrRedactions);
    const decoder = new TextDecoder();
    let pending = "";
    let partial = false;
    let failed = false;
    const deepSeekHeadless = this.runtime === "deepseek-harness";
    const pi = this.runtime === "pi";
    const zcode = this.runtime === "zcode";
    const qwen = this.runtime === "qwen-code";
    const claude = this.runtime === "claude-code";
    const ephemeralPi = this.ephemeralPi;
    let qwenCompleted = false;
    let officialSessionId: string | undefined;
    let claudeSessionId = this.resumeId;
    let conflictingClaudeSession = false;
    let lastClaudeCost: HarnessCostReceipt | undefined;
    let resumeConfirmed = !this.requireCodexThread || !this.resumeId;
    const expectedThread = this.resumeId;
    const decode = function* (line: string): Iterable<HarnessEvent> {
      const event = pi ? decodePiLine(line) : decodeOfficialLine(line);
      if (claude || qwen) {
        let record = event?.metadata;
        if (!event) {
          try { record = JSON.parse(line); } catch { /* handled by the existing record decoder below */ }
        }
        if (record?.type === "assistant" || record?.type === "user") {
          yield* decodeContentTools(record);
          if (record.type === "user") return;
        }
      }
      if (!event) {
        yield { type: "raw", metadata: { parseError: "Invalid official Harness record", rawLine: line }, raw: { line } };
        return;
      }
      if (!resumeConfirmed) {
        if (event.type === "session.failed") {
          event.sessionId = undefined;
        } else if (event.metadata?.type !== "thread.started") {
          return;
        } else if (event.sessionId !== expectedThread) {
          failed = true;
          yield { type: "session.failed", metadata: { reason: "foreman-session-resume-mismatch" } };
          return;
        } else {
          resumeConfirmed = true;
        }
      }
      if (claude && event.metadata?.type === "system" && event.metadata.subtype === "init" && typeof event.metadata.session_id === "string") {
        claudeSessionId ??= event.metadata.session_id;
        conflictingClaudeSession ||= claudeSessionId !== event.metadata.session_id;
      }
      if (claude && event.metadata?.type === "result") {
        const { session_id: sessionId, total_cost_usd: amount } = event.metadata;
        lastClaudeCost = undefined;
        if (typeof sessionId === "string" && /^[a-z0-9_-]{1,128}$/i.test(sessionId)
          && (claudeSessionId === undefined || claudeSessionId === sessionId) && typeof amount === "number" && amount >= 0) {
          const amountMicrousd = Math.round(amount * 1_000_000);
          if (Number.isSafeInteger(amountMicrousd)) lastClaudeCost = { source: "claude-cli-result", sessionId, amountMicrousd };
        }
      }
      const deepSeekFinal = deepSeekHeadless && event.metadata?.type === "final";
      if (ephemeralPi) event.sessionId = undefined;
      else if (deepSeekHeadless || pi) {
        officialSessionId = event.sessionId ?? officialSessionId;
        event.sessionId = officialSessionId;
      }
      if (deepSeekHeadless) {
        if (event.metadata?.type === "status") return;
        if (event.metadata?.type === "text") {
          partial = true;
          yield event;
          return;
        }
        if (deepSeekFinal) {
          const reason = event.metadata?.reason as { kind?: string } | undefined;
          if (reason?.kind !== "completed") {
            failed = true;
            yield { type: "raw", sessionId: officialSessionId, metadata: { terminal: true, officialFailure: true, reason: "DeepSeek headless ended without completing the turn" }, raw: event.raw };
            return;
          }
        }
      }
      if (event.type === "session.failed") failed = true;
      if (qwen && event.metadata?.type === "result") qwenCompleted = true;
      if (event.metadata?.partial === true) {
        partial = true;
        yield event;
        return;
      }
      if (event.type === "text.delta" && event.text) {
        const records = event.text.split(/\r?\n/).map((text) => text.trim()).filter(Boolean).map((text) => {
          if (!text.startsWith("{")) return { text };
          const record = decodeOfficialLine(text);
          return record?.type === "record" || record?.type === "secret.request" || record?.type === "operator.signal" ? { record } : { text };
        });
        for (const item of records) if (item.record) yield { ...item.record, sessionId: event.sessionId };
        if (records.some((item) => item.record)) event.text = records.flatMap((item) => item.text ?? []).join("\n");
        if (event.metadata?.type === "assistant" && partial) {
          partial = false;
          return;
        }
      }
      if (deepSeekFinal) {
        yield event;
        yield { type: "raw", sessionId: officialSessionId, metadata: { terminal: true, officialFinal: true }, raw: event.raw };
        return;
      }
      if (event.type !== "text.delta" || event.text || !pi && !zcode && event.sessionId) yield event;
    };
    try {
      while (!this.closed) {
        const chunk = await reader.read();
        if (this.closed) return;
        if (chunk.done) break;
        pending += decoder.decode(chunk.value, { stream: true });
        if (zcode) {
          continue;
        }
        const lines = pending.split(/\r?\n/);
        pending = lines.pop() ?? "";
        for (const line of lines) {
          yield* decode(line);
          // The CLI may keep background handles open after writing its final result.
          if (qwenCompleted || failed && !resumeConfirmed) {
            void diagnostic.catch(() => { /* Closing the process can interrupt stderr. */ });
            return;
          }
        }
      }
      pending += decoder.decode();
      if (pending && !zcode) yield* decode(pending);
      const exitCode = this.process.exited ? await this.process.exited : 0;
      if (!this.closed && !conflictingClaudeSession) this.cost = lastClaudeCost;
      const stderr = await diagnostic;
      if (!this.closed && zcode && exitCode === 0) {
        const result = zcodeResult(pending);
        if (!result) {
          yield { type: "raw", metadata: { terminal: true, transportError: "Official ZCode did not emit a completed JSON result" }, raw: { body: pending } };
          return;
        }
        yield { type: "session.started", sessionId: result.sessionId };
        if (result.response) yield* decode(JSON.stringify({ type: "assistant", text: result.response, sessionId: result.sessionId }));
        yield { type: "raw", sessionId: result.sessionId, metadata: { terminal: true, officialResult: true }, raw: { body: pending, sessionId: result.sessionId, response: result.response } };
        return;
      }
      if (!this.closed && !failed && exitCode !== 0) yield {
        type: "session.failed",
        metadata: { source: "process", exitCode, ...(stderr ? { stderr } : {}) },
      };
      else if (!this.closed && !failed && !resumeConfirmed) {
        yield { type: "session.failed", metadata: { reason: "foreman-session-resume-unconfirmed" } };
      }
    } finally {
      this.reader = undefined;
      reader.releaseLock();
    }
  }

  close(): Promise<void> {
    return this.closing ??= this.stop();
  }

  private async stop(): Promise<void> {
    this.closed = true;
    void this.reader?.cancel().catch(() => {});
    await this.process.kill();
  }
}

export class OfficialCliTransport implements HarnessTransport {
  constructor(private readonly definition: HarnessDefinition, private readonly spawn: OfficialSpawn = defaultOfficialSpawn, private readonly clock: Clock = new SystemClock()) {}

  async start(request: HarnessSessionRequest): Promise<HarnessSession> {
    const codexForeman = this.definition.id === "codex" && codexCliForemanContainer(request);
    const planning = request.foremanMode === "plan";
    if (planning && !codexForeman) throw new Error(this.definition.displayName + " 的 CLI 计划模式需要受信容器和业务邮箱");
    assertOfficialCliExecutionParameters(this.definition, request);
    if (this.definition.id === "zcode" && request.containerImage) throw new Error(zcodeNativeRequirement);
    const ephemeralPi = this.definition.id === "pi" && Boolean(request.env?.MAO_PI_BASE_URL && request.containerImage);
    if (ephemeralPi) {
      if (!supportsContainerMounts()) throw new Error(piContainerMountRequirement);
      if (request.resumeId || request.requireSessionResume) throw new Error("Pi sessions with a custom Base URL in a container are scoped to one launch");
    }
    if (request.contextCurrent && !await request.contextCurrent()) throw new Error("Perception context expired before dispatch");
    const process = await this.spawn(officialCliInvocation(this.definition, request), {
      // The prompt is passed as a CLI argument. Keeping stdin open makes
      // Codex wait for an additional interactive prompt indefinitely.
      cwd: request.cwd, env: request.env ?? {}, stdout: "pipe", stdin: "ignore", containerImage: request.containerImage,
      pullPolicy: request.pullPolicy,
      ...(this.definition.id === "zcode" ? { zcodeModel: request.model } : {}),
      network: request.network, allowOperatorBridge: request.allowOperatorBridge, egressBaseUrl: request.egressBaseUrl, egressScope: request.egressScope,
      delegatedModelPort: request.delegatedModelPort,
      foremanMailbox: request.foremanMailbox, projectSources: request.projectSources,
      ...(planning && !request.trustedForeman ? { foremanWorkspaceReadOnly: true } : {}),
      materialFiles: request.materialFiles, platformContractRoot: request.platformContractRoot, operatorMailbox: request.operatorMailbox,
      trustedForeman: request.trustedForeman, operatorWritableWorkspace: request.operatorWritableWorkspace, operatorHarnessAccess: request.operatorHarnessAccess, foremanWorkspace: request.foremanWorkspace, foremanHome: request.foremanHome, operatorSandboxGrant: request.operatorSandboxGrant, operatorSandboxMounts: request.operatorSandboxMounts, machineWorkspace: request.machineWorkspace,
    });
    return new OfficialCliSession(process, request.resumeId ?? `${this.definition.id}:${this.clock.now().getTime()}`, this.definition.id, ephemeralPi, request.resumeId, codexForeman);
  }
}

export function harnessProcessCommand(
  argv: string[], options: Pick<SpawnOptions, "env" | "containerImage" | "network" | "allowOperatorBridge" | "stdin" | "foremanMailbox" | "platformContractRoot" | "operatorMailbox" | "trustedForeman" | "operatorWritableWorkspace" | "operatorHarnessAccess" | "foremanWorkspace" | "foremanWorkspaceReadOnly" | "foremanHome" | "projectSources" | "materialFiles" | "operatorSandboxGrant" | "operatorSandboxMounts" | "machineWorkspace" | "piModelsFile" | "kimiConfigFile" | "antigravitySettingsFile" | "zcodeProviderFile" | "objectiveWorkerMailbox" | "containerImageLaunch">,
  relay?: Pick<HarnessRelay, "network" | "image">,
): { command: string[]; env: Record<string, string> } {
  const { command, env } = processCommand(argv, options, relay);
  return { command, env };
}

function validateImage(image?: string): void {
  if (image && !/^[^\s@]+(?:\/[^\s@]+)*@sha256:[0-9a-f]{64}$/i.test(image)) throw new Error("Harness image must be pinned by digest");
}

export function supportsLocalProjectMounts(): boolean {
  return process.platform === "linux" && supportsContainerMounts();
}

/** Whether the selected local desktop engine can see host paths for bind mounts. */
export function supportsContainerMounts(client = selectedContainerClient()): boolean {
  if (process.platform !== "win32" && process.platform !== "linux") return false;
  if (client.kind === "kiri" && process.platform === "linux") return client.mode === "linux-socket";
  if (client.env.CONTAINER_HOST || client.env.CONTAINER_CONNECTION) return false;
  return client.kind === "podman" || client.mode === "kiri";
}

/** Trusted Foreman containers must be able to reach the configured provider. */
export function foremanContainerNetwork(image: string | undefined, configured?: string): "none" | "bridge" {
  if (image) return "bridge";
  return configured === "bridge" ? "bridge" : "none";
}

function materialMountPath(path: string) {
  if (!isAbsolute(path) || /[,\u0000-\u001f\u007f]/.test(path) || resolve(path, "..") === path) return;
  const info = statSync(path, { throwIfNoEntry: false });
  if (info && realpathSync(path) === path) return info;
}

function processCommand(
  argv: string[], options: Pick<SpawnOptions, "env" | "containerImage" | "containerImageLaunch" | "pullPolicy" | "network" | "allowOperatorBridge" | "stdin" | "foremanMailbox" | "platformContractRoot" | "operatorMailbox" | "trustedForeman" | "operatorWritableWorkspace" | "operatorHarnessAccess" | "foremanWorkspace" | "foremanWorkspaceReadOnly" | "foremanHome" | "projectSources" | "materialFiles" | "operatorSandboxGrant" | "operatorSandboxMounts" | "machineWorkspace" | "piModelsFile" | "kimiConfigFile" | "antigravitySettingsFile" | "zcodeProviderFile" | "objectiveWorkerMailbox">,
  relay?: Pick<HarnessRelay, "network"> & Partial<Pick<HarnessRelay, "image">>, containerName?: string, checkpoint?: ReturnType<typeof openDeepSeekOperatorCheckpoint>,
  client = options.containerImage ? selectedContainerClient() : undefined,
) {
  const hostEnv = ((globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env ?? {});
  const env: Record<string, string> = {};
  for (const key of ["PATH", "HOME", "USERPROFILE", "SystemRoot", "LOCALAPPDATA", "APPDATA", "PROGRAMDATA", "TMP", "TEMP", "LANG", "LC_ALL",
    ...(!options.containerImage ? ["ComSpec", "PATHEXT", "SHELL", "TMPDIR", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_CACHE_HOME"] : [])]) {
    const value = hostEnv[key];
    if (typeof value === "string") env[key] = value;
  }
  const image = options.containerImage;
  const launchImage = options.containerImageLaunch ?? image ?? "";
  validateImage(image);
  if (options.operatorHarnessAccess === "full_container" && (!image || options.trustedForeman)) {
    throw new Error("OPERATOR_FULL_CONTAINER_REQUIRES_OPERATOR_IMAGE");
  }
  if (options.trustedForeman && !image) throw new Error("Trusted Foreman requires a pinned container image");
  if (options.operatorSandboxGrant && !image) throw new Error("SANDBOX_GRANT_UNSUPPORTED");
  const grant = compileOperatorSandboxGrant(options.operatorSandboxGrant, options.operatorSandboxMounts);
  if (options.trustedForeman && options.operatorSandboxGrant) throw new Error("Trusted Foreman cannot use an Operator sandbox grant");
  if ((grant.tools.mcp.length || grant.tools.services.length) && !options.platformContractRoot) throw new Error("Operator tool grants require a platform contract mount");
  const network = grant.network ?? options.network ?? "none";
  // DeepSeek's Node fetch needs an explicit switch to use the managed proxy.
  const configured = image && network === "egress" && relay?.image && ["deepseek-harness", "dsh-acp", "dsh"].includes(basename(argv[0] ?? ""))
    ? { ...options.env, NODE_USE_ENV_PROXY: "1" }
    : options.env;
  if (network !== "none" && network !== "egress" && network !== "bridge") throw new Error("Harness network must be none, egress, or bridge");
  if (network === "bridge" && !options.trustedForeman && !options.allowOperatorBridge && grant.network !== "bridge") {
    throw new Error("Bridge network requires a trusted Foreman, Operator profile policy, or explicit Operator sandbox grant");
  }
  if (image && network === "egress" && !relay) throw new Error("Harness egress requires a verified isolated relay");
  const scratch = options.trustedForeman
    ? { HOME: "/root", XDG_CONFIG_HOME: "/root/.config", XDG_CACHE_HOME: "/root/.cache" }
    : { HOME: "/tmp", XDG_CONFIG_HOME: "/tmp/.config", XDG_CACHE_HOME: "/tmp/.cache", ...(checkpoint ? { DSH_HOME: deepSeekContainerHome } : {}) };
  const envNames = Object.keys(configured).filter((name) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(name) && !Object.hasOwn(scratch, name) && !Object.hasOwn(client?.env ?? {}, name));
  if (image) for (const name of envNames) env[name] = configured[name];
  else Object.assign(env, configured);
  const canMount = client !== undefined && supportsContainerMounts(client);
  const mounts: string[] = [];
  if (checkpoint) mounts.push("--mount", `type=bind,source=${checkpoint.source},target=${deepSeekContainerHome}/sessions`);
  if (options.piModelsFile !== undefined) {
    if (!canMount) throw new Error(piContainerMountRequirement);
    if (!materialMountPath(options.piModelsFile)?.isFile()) throw new Error("Pi model configuration requires a canonical local file");
    mounts.push("--mount", `type=bind,source=${options.piModelsFile},target=${piContainerConfigRoot}/models.json,readonly`);
  }
  if (options.kimiConfigFile !== undefined) {
    if (!canMount || !materialMountPath(options.kimiConfigFile)?.isFile()) {
      throw new Error("Kimi provider configuration requires a canonical local Linux container file");
    }
    mounts.push("--mount", `type=bind,source=${options.kimiConfigFile},target=${kimiContainerConfigRoot}/config.toml,readonly`);
  }
  if (options.platformContractRoot !== undefined) {
    if ((image && !canMount) || !materialMountPath(options.platformContractRoot)?.isDirectory()) {
      throw new Error("Platform contract mounts require a canonical local Linux container directory");
    }
    if (image) mounts.push("--mount", "type=bind,source=" + options.platformContractRoot + ",target=" + platformContractTarget + ",readonly");
    env[platformContractEnv] = image ? platformContractTarget : options.platformContractRoot;
    if (grant.tools.mcp.length || grant.tools.services.length) {
      writeOperatorToolManifest(options.platformContractRoot, grant.tools);
      env[operatorToolManifestEnv] = operatorToolManifestTarget;
    }
  }
  if (options.objectiveWorkerMailbox !== undefined) {
    if ((image ? !canMount : !isLocalRuntime()) || network !== "none" || options.trustedForeman || options.foremanMailbox || options.operatorMailbox) {
      throw new Error("Objective Worker MCP requires a dedicated mailbox and a compatible local runtime");
    }
    const requests = join(options.objectiveWorkerMailbox, "requests");
    const responses = join(options.objectiveWorkerMailbox, "responses");
    if (!materialMountPath(requests)?.isDirectory() || !materialMountPath(responses)?.isDirectory() || !materialMountPath(objectiveWorkerMcpBridge)?.isFile()) {
      throw new Error("Objective Worker MCP requires canonical mailbox directories and bridge");
    }
    if (image) mounts.push(
      "--mount", "type=bind,source=" + requests + ",target=" + objectiveWorkerMcpTarget + "/requests",
      "--mount", "type=bind,source=" + responses + ",target=" + objectiveWorkerMcpTarget + "/responses,readonly",
      "--mount", "type=bind,source=" + objectiveWorkerMcpBridge + ",target=" + objectiveWorkerMcpTarget + "/bridge.mjs,readonly",
    );
  }
  if (options.operatorMailbox !== undefined) {
    const root = options.operatorMailbox;
    if ((image && !canMount) || !isAbsolute(root) || /[,\u0000]/.test(root)
      || !materialMountPath(root)?.isDirectory()) throw new Error("Operator mailbox requires a canonical local container directory");
    if (image) mounts.push(
      "--mount", "type=bind,source=" + join(root, "requests") + ",target=" + operatorMailboxTarget + "/requests",
      "--mount", "type=bind,source=" + join(root, "responses") + ",target=" + operatorMailboxTarget + "/responses,readonly",
    );
    env[operatorMailboxEnv] = image ? operatorMailboxTarget : root;
  }
  if (options.machineWorkspace) {
    if (!materialMountPath(options.machineWorkspace)?.isDirectory() || /[,\u0000]/.test(options.machineWorkspace) || image && !canMount) {
      throw new Error("Machine development requires a canonical local workspace");
    }
    if (image) mounts.push("--mount", `type=bind,source=${options.machineWorkspace},target=${machineWorkspaceTarget},rw`);
    env[machineWorkspaceEnv] = image ? machineWorkspaceTarget : options.machineWorkspace;
  }
  if (options.materialFiles) {
    if (!canMount) throw new Error("Material file mounts require a local container runtime with host path access");
    if (options.foremanMailbox !== undefined) throw new Error("Material file mounts cannot be combined with a Foreman mailbox");
    const { outputDirectory, inputs } = options.materialFiles;
    if (outputDirectory !== undefined) {
      if (!materialMountPath(outputDirectory)?.isDirectory()) throw new Error("Invalid material output directory");
      // Legacy staged output is retained only for explicitly configured callers.
      mounts.push("--mount", "type=bind,source=" + outputDirectory + ",target=" + materialOutputRoot + ",rw");
    }
    const indexes = new Set<number>();
    for (const { index, source } of inputs) {
      if (!Number.isSafeInteger(index) || index < 1 || indexes.has(index) || !materialMountPath(source)?.isFile()) {
        throw new Error("Invalid material input mount");
      }
      indexes.add(index);
      mounts.push("--mount", "type=bind,source=" + source + ",target=" + materialInputRoot + "/" + index + ",readonly");
    }
  }
  if (options.foremanMailbox !== undefined) {
    const root = options.foremanMailbox;
    if (!isAbsolute(root) || /[,\u0000]/.test(root) || !materialMountPath(root)?.isDirectory()) {
      throw new Error("Foreman mailbox requires a canonical local directory");
    }
    if (image) {
      if (!canMount || client?.env.CONTAINER_HOST || client?.env.CONTAINER_CONNECTION) {
        throw new Error("Foreman mailbox requires a local container runtime with host path access");
      }
      mounts.push(
        "--mount", "type=bind,source=" + join(root, "requests") + ",target=" + foremanMailboxTarget + "/requests",
        "--mount", "type=bind,source=" + join(root, "responses") + ",target=" + foremanMailboxTarget + "/responses,readonly",
      );
      env.MAO_FOREMAN_MAILBOX = foremanMailboxTarget;
    } else {
      env.MAO_FOREMAN_MAILBOX = root;
      env.MAO_FOREMAN_MAILBOX_NATIVE = "1";
    }
  }
  if (options.foremanWorkspace !== undefined) {
    if (!options.trustedForeman || !materialMountPath(options.foremanWorkspace)?.isDirectory()) {
      throw new Error("Trusted Foreman workspace requires a canonical directory");
    }
    mounts.push("--mount", "type=bind,source=" + options.foremanWorkspace + ",target=/workspace" + (options.foremanWorkspaceReadOnly ? ",readonly" : ""));
  }
  if (options.foremanHome !== undefined) {
    if (!options.trustedForeman || !materialMountPath(options.foremanHome)?.isDirectory()) {
      throw new Error("Trusted Foreman home requires a canonical directory");
    }
    mounts.push("--mount", "type=bind,source=" + options.foremanHome + ",target=/root");
  }
  for (const [name, file, target] of [
    ["ZCode", options.zcodeProviderFile, zcodeContainerProviderFile],
    ["Antigravity", options.antigravitySettingsFile, `${scratch.HOME}/.gemini/antigravity-cli/settings.json`],
  ] as const) {
    if (file === undefined) continue;
    if (!canMount || !materialMountPath(file)?.isFile()) {
      throw new Error(name + " settings require a canonical local container file");
    }
    // Binding a single file creates root-owned parent directories. Operators
    // also need to write adjacent session state without changing that file.
    if (!options.trustedForeman) {
      const parent = target.slice(0, target.lastIndexOf("/"));
      for (const dir of [parent.slice(0, parent.lastIndexOf("/")), parent]) {
        mounts.push("--tmpfs", dir + ":rw,nosuid,nodev,mode=1777");
      }
    }
    mounts.push("--mount", `type=bind,source=${file},target=${target},readonly`);
  }
  const indexes = new Set<number>();
  if (options.projectSources?.length && !canMount) {
    throw new Error("Project source mounts require a local container runtime with host path access");
  }
  for (const { index, source } of options.projectSources ?? []) {
    if (!Number.isSafeInteger(index) || index < 1 || indexes.has(index)
        || !isAbsolute(source) || /[,\u0000-\u001f\u007f]/.test(source)) throw new Error("Invalid project source mount");
    try {
      if (realpathSync(source) !== source) throw new Error("Not a canonical source");
    } catch { throw new Error("Project source mount is no longer available"); }
    indexes.add(index);
    mounts.push("--mount", "type=bind,source=" + source + ",target=" + projectSourceRoot + "/" + index + (grant.sourceWrite ? "" : ",readonly"));
  }
  if (grant.mounts.length) {
    if (!canMount) throw new Error("Operator sandbox mounts require a local container runtime with host path access");
    for (const mount of grant.mounts) {
      mounts.push("--mount", `type=bind,source=${mount.source},target=${mount.target}${mount.readonly ? ",readonly" : ""}`);
    }
  }
  // Official images need not ship /workspace. Each Operator gets a writable
  // container-local workdir unless an explicit grant already mounts it.
  if (image && !options.trustedForeman && !grant.mounts.some(({ target }) => target === "/workspace")) {
    mounts.push("--tmpfs", "/workspace:rw,exec,nosuid,nodev,mode=1777");
  }
  const platformNames = [platformContractEnv, operatorMailboxEnv, operatorToolManifestEnv, machineWorkspaceEnv, "MAO_FOREMAN_MAILBOX"].filter((name) => env[name] !== undefined);
  const envFlags = [...new Set([...envNames, ...platformNames])].flatMap((name) => ["--env", name]);
  const scratchFlags = Object.entries(scratch).flatMap(([name, value]) => ["--env", `${name}=${value}`]);
  const engine = client?.argv ?? [];
  const command = image
    ? [
      // Official CLI prompts are passed as argv. ACP keeps stdin attached
      // for JSON-RPC, while CLI sessions leave it closed.
      ...engine, "run", "--rm", ...(options.stdin === "pipe" ? ["-i"] : []), "--init",
      "--network", relay?.network ?? (network === "none" ? "none" : "bridge"),
      ...(options.trustedForeman
        ? ["--user", "0:0"]
        : ["--user", `${grant.uid}:${grant.gid}`, "--cap-drop", "ALL", ...grant.capabilities.flatMap((capability) => ["--cap-add", capability]),
          ...(grant.noNewPrivileges ? ["--security-opt", "no-new-privileges"] : []), ...(grant.readOnly && !options.materialFiles ? ["--read-only"] : [])]),
      ...(containerName ? ["--name", containerName] : []), ...(checkpoint ? ["--label", checkpoint.label] : []),
      ...(relay || options.containerImageLaunch || options.pullPolicy === "never" ? ["--pull=never"] : []),
      ...mounts, ...envFlags, ...scratchFlags, "--workdir", "/workspace", relay?.image ?? launchImage, ...argv,
    ]
    : argv;
  if (client) Object.assign(env, client.env);
  return { command, env, engine, redactions: Object.values(configured).filter(Boolean) };
}

function defaultOfficialSpawn(argv: string[], options: SpawnOptions): Promise<OfficialProcess> {
  return spawnOfficialProcess(argv, { ...options, stdin: undefined });
}

export { windowsClaudeExecutable };

export async function spawnOfficialProcess(
  argv: string[], options: SpawnOptions, prepareEgress = prepareHarnessEgress,
): Promise<OfficialProcess> {
  const bun = (globalThis as { Bun?: { spawn: (argv: string[], options: Record<string, unknown>) => any } }).Bun;
  if (!bun) throw new Error("Bun runtime is required");
  const image = options.containerImage;
  if (options.operatorSandboxGrant && !image) throw new Error("SANDBOX_GRANT_UNSUPPORTED");
  const grant = compileOperatorSandboxGrant(options.operatorSandboxGrant, options.operatorSandboxMounts);
  const requestedNetwork = grant.network ?? options.network;
  const effectiveOptions = options.trustedForeman && requestedNetwork === "egress"
    ? { ...options, network: "bridge" as const }
    : { ...options, network: requestedNetwork };
  const delegatedPort = options.delegatedModelPort;
  if (delegatedPort !== undefined && (!image || options.trustedForeman || !Number.isInteger(delegatedPort) || delegatedPort < 1 || delegatedPort > 65535)) {
    throw new Error("Invalid delegated model port");
  }
  const needsRelay = image !== undefined && effectiveOptions.network === "egress" && delegatedPort === undefined;
  validateImage(image);
  if (options.egressScope && (!needsRelay || options.pullPolicy !== "never" || !options.egressBaseUrl)) {
    throw new Error("Fixed Harness egress requires a pinned local image and an explicit Base URL");
  }
  if (options.pullPolicy === "never" && (!image || (needsRelay && !options.egressScope))) {
    throw new Error("Local-only Harness launches require a fixed image and an explicit relay destination");
  }
  let checkpoint: ReturnType<typeof openDeepSeekOperatorCheckpoint> | undefined;
  const client = image ? selectedContainerClient() : undefined;
  const checkpointScope = options.deepSeekOperatorCheckpoint;
  const localCheckpoint = checkpointScope && client && supportsContainerMounts(client) ? checkpointScope : undefined;
  if ((checkpointScope?.engineId || checkpointScope?.handoff) && !localCheckpoint) throw new Error("operator-session-engine-unavailable");
  if (localCheckpoint && (!image || options.trustedForeman || !["deepseek-harness", "dsh-acp", "dsh"].includes(basename(argv[0] ?? "")))) {
    throw new Error("Invalid DeepSeek Operator session storage scope");
  }
  let temporaryConfig: TemporaryHarnessConfig | undefined;
  let relay: HarnessRelay | undefined;
  let modelPort: MachineServicePorts | undefined;
  try {
    const initial = image ? processCommand(argv, needsRelay || delegatedPort !== undefined
      ? { ...effectiveOptions, network: "none", operatorSandboxGrant: effectiveOptions.operatorSandboxGrant ? { ...effectiveOptions.operatorSandboxGrant, network: "none" } : undefined }
      : effectiveOptions, undefined, undefined, undefined, client) : undefined;
    if (localCheckpoint && initial && client) {
      const engine = await identifyDeepSeekCheckpointEngine(initial.engine, client.kind, initial.env);
      if (localCheckpoint.handoff) {
        if (client.kind !== "podman") throw new Error("operator-session-handoff-local-podman-required");
        checkpoint = openDeepSeekOperatorCheckpoint({ ...localCheckpoint, required: false });
        await localCheckpoint.handoff.prepare(checkpoint.source, initial.engine, initial.env, engine, localCheckpoint.binding);
      } else {
        if (localCheckpoint.engineId && localCheckpoint.engineId !== engine) throw new Error("operator-session-engine-mismatch");
        if (localCheckpoint.required) requireDeepSeekCheckpointFiles(localCheckpoint);
        await localCheckpoint.bindEngine(engine);
        checkpoint = openDeepSeekOperatorCheckpoint(localCheckpoint);
      }
    }
    const launchImage = image && initial
      ? await ensureContainerImage(image, initial.engine, initial.env, options.pullPolicy !== "never") : undefined;
    const egressBaseUrl = effectiveOptions.egressBaseUrl || kimiProviderBaseUrl(argv, effectiveOptions);
    relay = needsRelay && launchImage ? await prepareEgress(launchImage, egressBaseUrl, undefined, options.egressScope, client) : undefined;
    if (delegatedPort !== undefined && client) {
      const provider = selectedContainerProvider(client.kind, client);
      const relayImage = options.pullPolicy !== "never" && provider.ensureImage
        ? await provider.ensureImage(machineBaseImage)
        : await provider.resolveImage(machineBaseImage);
      modelPort = await openContainerLoopbackPort({ name: `mao-model-${randomUuid()}`, image: relayImage, port: delegatedPort,
        command: (...args) => [...client.argv, ...args], run: (argv, runOptions) => runCommand(argv, { ...runOptions, env: client.env }) });
    }
    const launchOptions = {
      ...effectiveOptions, env: relay?.env(effectiveOptions.env) ?? effectiveOptions.env, containerImageLaunch: launchImage,
    };
    temporaryConfig = options.zcodeModel !== undefined && (image || launchOptions.env.MAO_ZCODE_BASE_URL || launchOptions.env.OPENAI_API_KEY)
      ? stageZCodeProfile(options.zcodeModel, launchOptions.env, process.env.FACTORY_ROOT ?? join(harnessControlPlaneRoot, ".factory"), Boolean(image))
      : preparePiConfig(argv, launchOptions) ?? prepareKimiConfig(argv, launchOptions) ?? prepareAntigravityConfig(argv, launchOptions);
    if (temporaryConfig) {
      launchOptions.env = { ...launchOptions.env, ...temporaryConfig.env };
      launchOptions.piModelsFile = temporaryConfig.piModelsFile;
      launchOptions.kimiConfigFile = temporaryConfig.kimiConfigFile;
      launchOptions.antigravitySettingsFile = temporaryConfig.antigravitySettingsFile;
      launchOptions.zcodeProviderFile = temporaryConfig.zcodeProviderFile;
      if (options.zcodeModel !== undefined) delete launchOptions.env.OPENAI_API_KEY;
      delete launchOptions.env.MAO_ANTIGRAVITY_MODEL;
      if (temporaryConfig.kimiConfigFile) {
        delete launchOptions.env.KIMI_API_KEY;
        delete launchOptions.env.KIMI_MODEL_API_KEY;
      }
    }
    const containerName = checkpoint?.name ?? relay?.name ?? (image ? `mao-harness-${randomUuid()}` : undefined);
    const { command, env, engine, redactions } = processCommand(argv, launchOptions, relay ?? modelPort, containerName, checkpoint, client);
    const launch = image ? command : options.localLaunch ? [...options.localLaunch, ...argv.slice(1)]
      : await localHarnessCommand(command, env, options.cwd);
    await checkpoint?.beforeLaunch(engine, env);
    const launchClock = process.platform === "win32" && !image ? new SystemClock() : undefined;
    const launchBeganAt = launchClock?.now().getTime();
    const child = bun.spawn(launch, { cwd: options.cwd, env, stdout: options.stdout, stdin: options.stdin ?? "ignore", stderr: "pipe" });
    const launchEndedAt = launchClock?.now().getTime();
    const isRunning = () => child.exitCode == null && child.signalCode == null;
    let cleanup: Promise<void> | undefined;
    const removeContainer = () => cleanup ??= (async () => {
      try {
        if (checkpoint) await checkpoint.close(engine, env);
        else if (relay) await relay.close();
        else if (containerName) await runCommand([...engine, "rm", "-f", containerName], { timeoutMs: 15_000, env, inheritEnv: false });
      } finally {
        try {
          if (checkpoint) await relay?.close();
          await modelPort?.close();
        } finally { temporaryConfig?.cleanup(); }
      }
    })().catch(() => { /* The engine can disappear during app shutdown. */ });
    if (relay || checkpoint || modelPort) void (child.exited as Promise<number>).finally(removeContainer).catch(() => {});
    else if (temporaryConfig) void (child.exited as Promise<number>).finally(temporaryConfig.cleanup).catch(() => {});
    if (localCheckpoint?.handoff) {
      try { await checkpoint!.recordContainer(engine, env); }
      catch (error) {
        child.kill();
        await removeContainer();
        throw error;
      }
    }
    const stdin = child.stdin && typeof child.stdin.write === "function" ? {
      write: async (data: Uint8Array) => { await child.stdin.write(data); await child.stdin.flush?.(); },
      end: async () => { await child.stdin.end?.(); },
    } : undefined;
    let stopping: Promise<void> | undefined;
    async function stop(): Promise<void> {
      if (image && !relay && !modelPort && child.exitCode === 0) return; // The engine has already processed --rm.
      try {
        if (launchBeganAt !== undefined && launchEndedAt !== undefined) {
          // npm's Windows command wrapper and its native descendants can share the stdout pipe.
          if (await stopWindowsProcessTree(child.pid, { beganAt: launchBeganAt, endedAt: launchEndedAt }, isRunning)) return;
        }
        child.kill();
      } finally { await removeContainer(); }
    }
    return {
      stdin, stdout: child.stdout as ReadableStream<Uint8Array>, stderr: child.stderr as ReadableStream<Uint8Array>,
      stderrRedactions: [...redactions, ...(temporaryConfig?.redactions ?? [])], exited: child.exited, kill: () => stopping ??= stop(),
    };
  } catch (error) {
    await relay?.close().catch(() => {});
    await modelPort?.close().catch(() => {});
    temporaryConfig?.cleanup();
    throw error;
  }
}

type TemporaryHarnessConfig = { env: Record<string, string>; piModelsFile?: string; kimiConfigFile?: string; antigravitySettingsFile?: string; zcodeProviderFile?: string; redactions?: readonly string[]; cleanup: () => void };

function preparePiConfig(argv: readonly string[], options: Pick<SpawnOptions, "env" | "containerImage" | "network">): TemporaryHarnessConfig | undefined {
  const configuredBase = options.env.MAO_PI_BASE_URL;
  if (!configuredBase || !/^(?:pi|openma-pi-acp)(?:\.exe|\.cmd)?$/i.test(basename(argv[0] ?? ""))) return undefined;
  const container = Boolean(options.containerImage);
  if (container && !supportsContainerMounts()) throw new Error(piContainerMountRequirement);
  if (!options.env.OPENAI_API_KEY) throw new Error("Pi Base URL profiles require an OpenAI-compatible API key");
  const modelIndex = argv.indexOf("--model");
  const model = modelIndex >= 0 ? argv[modelIndex + 1] : options.env.PI_ACP_MODEL;
  if (!model) throw new Error("Pi Base URL profiles require a model");
  const baseUrl = new URL(harnessEndpointEnv(withPerceptionCapabilities(DEFINITIONS.pi), configuredBase).MAO_PI_BASE_URL);
  if (baseUrl.pathname === "/") baseUrl.pathname = "/v1";
  const home = mkdtempSync(join(realpathSync(tmpdir()), "mao-pi-config-"));
  const cleanup = () => rmSync(home, { recursive: true, force: true, maxRetries: 3 });
  const modelsFile = join(home, "models.json");
  try {
    writeFileSync(modelsFile, JSON.stringify({
      providers: { openai: { baseUrl: baseUrl.toString().replace(/\/$/, ""), api: "openai-completions", models: [{
        id: model, name: model, reasoning: false, input: ["text"], contextWindow: 128000, maxTokens: 16384,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      }] } },
    }), { encoding: "utf8", mode: container ? 0o644 : 0o600 });
    const env = { PI_CODING_AGENT_DIR: container ? piContainerConfigRoot : home, PI_SKIP_VERSION_CHECK: "1" };
    if (container) return { env: { ...env, ...(options.network === "egress" ? { NODE_USE_ENV_PROXY: "1" } : {}) }, piModelsFile: modelsFile, cleanup };
    const sessions = resolve(process.env.FACTORY_ROOT ?? join(harnessControlPlaneRoot, ".factory"), "harness", "pi", "sessions");
    mkdirSync(sessions, { recursive: true, mode: 0o700 });
    return { env: { ...env, PI_CODING_AGENT_SESSION_DIR: sessions }, cleanup };
  } catch (error) {
    cleanup();
    throw error;
  }
}

function kimiProviderBaseUrl(argv: readonly string[], options: Pick<SpawnOptions, "env" | "containerImage">): string | undefined {
  if (!/^kimi(?:\.exe|\.cmd)?$/i.test(basename(argv[0] ?? ""))) return undefined;
  const env = options.env;
  if (env.KIMI_CODE_HOME || !(env.KIMI_API_KEY ?? env.KIMI_MODEL_API_KEY)) return undefined;
  // Kimi Coding keys use the official Coding API by default. A custom base
  // URL still takes precedence, while native-host and container launches use
  // the same provider default.
  return env.KIMI_CODE_BASE_URL || env.KIMI_BASE_URL || kimiDefaultBaseUrl;
}

function prepareKimiConfig(argv: readonly string[], options: Pick<SpawnOptions, "env" | "containerImage" | "network">): TemporaryHarnessConfig | undefined {
  const configuredBase = kimiProviderBaseUrl(argv, options);
  const apiKey = options.env.KIMI_API_KEY ?? options.env.KIMI_MODEL_API_KEY;
  if (!apiKey || !configuredBase) return undefined;
  const container = Boolean(options.containerImage);
  if (container && !supportsContainerMounts()) return undefined;
  const baseUrl = harnessEndpointEnv(withPerceptionCapabilities(DEFINITIONS["kimi-code"]), configuredBase).KIMI_CODE_BASE_URL;
  const modelIndex = argv.indexOf("--model");
  const model = modelIndex >= 0 && typeof argv[modelIndex + 1] === "string" ? argv[modelIndex + 1] : "kimi-code/k3";
  const providerModel = model === "kimi-code/k3" && new URL(baseUrl).hostname === "api.kimi.com" ? "k3" : model;
  const home = mkdtempSync(join(realpathSync(tmpdir()), "mao-kimi-config-"));
  const escaped = (value: string) => JSON.stringify(value);
  const source = [
    `default_model = ${escaped(model)}`,
    "[providers.\"mao\"]",
    "type = \"kimi\"",
    `api_key = ${escaped(apiKey)}`,
    `base_url = ${escaped(baseUrl)}`,
    `[models.${escaped(model)}]`,
    "provider = \"mao\"",
    `model = ${escaped(providerModel)}`,
    "max_context_size = 1048576",
    "capabilities = [\"thinking\", \"tool_use\"]",
    "",
  ].join("\n");
  const configFile = join(home, "config.toml");
  const cleanup = () => rmSync(home, { recursive: true, force: true, maxRetries: 3 });
  try {
    // The private temp directory protects the host file. The sandbox UID can
    // read the mounted file while the surrounding container home stays writable.
    writeFileSync(configFile, source, { encoding: "utf8", mode: container ? 0o644 : 0o600 });
    const env = { KIMI_CODE_HOME: container ? kimiContainerConfigRoot : home };
    return container
      ? { env: { ...env, ...(options.network === "egress" ? { NODE_USE_ENV_PROXY: "1" } : {}) }, kimiConfigFile: configFile, redactions: [apiKey], cleanup }
      : { env, cleanup };
  } catch (error) {
    cleanup();
    throw error;
  }
}

function prepareAntigravityConfig(argv: readonly string[], options: Pick<SpawnOptions, "env" | "containerImage" | "network">): TemporaryHarnessConfig | undefined {
  // The official ACP entry point is `agy acp`. Provisioned ACP adapters may
  // expose the equivalent `agy-acp` launcher, so both commands must receive
  // the same isolated HOME and provider settings before startup.
  if (!/^agy(?:-acp)?(?:\.exe|\.cmd)?$/i.test(basename(argv[0] ?? ""))) return undefined;
  const baseUrl = options.env.GOOGLE_GEMINI_BASE_URL;
  const apiKey = options.env.GEMINI_API_KEY;
  if (!options.containerImage && !baseUrl && !apiKey) return;
  if (!baseUrl || !apiKey) throw new Error("Antigravity Gemini provider requires GOOGLE_GEMINI_BASE_URL and GEMINI_API_KEY");
  const container = Boolean(options.containerImage);
  if (container && !supportsContainerMounts()) throw new Error("Antigravity settings require a local container runtime with host path access");
  const home = mkdtempSync(join(realpathSync(tmpdir()), "mao-antigravity-config-"));
  const configDirectory = join(home, ".gemini", "antigravity-cli");
  mkdirSync(configDirectory, { recursive: true, mode: 0o700 });
  const settingsFile = join(configDirectory, "settings.json");
  const model = options.env.MAO_ANTIGRAVITY_MODEL;
  const settings = JSON.stringify({ modelProvider: "gemini", ...(model ? { model } : {}) });
  const cleanup = () => rmSync(home, { recursive: true, force: true, maxRetries: 3 });
  try {
    writeFileSync(settingsFile, settings, { encoding: "utf8", mode: container ? 0o644 : 0o600 });
    const env = {
      GOOGLE_GEMINI_BASE_URL: baseUrl,
      GEMINI_API_KEY: apiKey,
      ...(!container ? { HOME: home, USERPROFILE: home } : {}),
    };
    return container
      ? { env: { ...env, ...(options.network === "egress" ? { NODE_USE_ENV_PROXY: "1" } : {}) }, antigravitySettingsFile: settingsFile, redactions: [apiKey], cleanup }
      : { env, redactions: [apiKey], cleanup };
  } catch (error) {
    cleanup();
    throw error;
  }
}

async function ensureContainerImage(image: string, engine: string[], env: Record<string, string>, pull: boolean): Promise<string> {
  try {
    return await resolveContainerImage((args, options) => runCommand([...engine, ...args], { ...options, env, inheritEnv: false }), image,
      { pull, dockerhubMirror: getActivePlatformSettings().runtime.dockerhubMirror });
  } catch (error) {
    if (error instanceof PodmanError) {
      if (error.code === "IMAGE_DIGEST_MISMATCH") throw new Error(`Harness image digest verification failed: ${image}`, { cause: error });
      if (error.code === "IMAGE_NOT_FOUND" || error.code === "IMAGE_PULL_FAILED") throw new Error(`Harness image is unavailable: ${image}`, { cause: error });
    }
    throw error;
  }
}

export function resolveOfficialHarness(runtime: string): HarnessDefinition | undefined {
  const normalized = runtime.toLowerCase();
  return officialHarnesses().find((item) => normalized === item.id || normalized.includes(item.id));
}
