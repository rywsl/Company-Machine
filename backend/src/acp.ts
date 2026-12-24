import { openDshPerception } from "./dsh-perception";
import { prompts } from "./prompt-library";
import { rememberThinkingOptions } from "./thinking-capabilities";
import { operatorAcpPermission } from "./operator-acp-permission";
import { externalForemanPermission } from "./a2a-mailbox";
import { foremanMailboxTarget } from "./foreman-mailbox";
import { delimiter, dirname, join } from "node:path";
import { ensureHarnessAdapter, managedAcpCommand } from "./harness-adapters";
import { hostHarness, managedWindowsExecutable } from "./harness-local";
import { zcodeBackendEnv } from "./zcode-harness";
import { isLocalRuntime } from "../runtime/local-mode";
import { officialHarness } from "./harness";
import { getActivePlatformSettings } from "./platform-settings";
import type { HarnessDefinition, HarnessEvent, HarnessPlanEntry, HarnessSession, HarnessSessionRequest, HarnessTransport } from "./harness";
import { decodeOfficialLine, harnessPrompt, officialAcpExecutable, spawnOfficialProcess } from "./harness";
import { waitForHarness } from "./harness-turn";
import { objectiveWorkerToolFromTitle, objectiveWorkerMcpBridge, objectiveWorkerMcpBun, objectiveWorkerMcpTarget, type ObjectiveWorkerMcp } from "./objective-worker-mcp";
import { materialOutputRoot } from "./material-files";
import { operatorMailboxTarget } from "./platform-contract";
import { machineWorkspaceTarget } from "./machine-development-types";

export type AcpProcess = {
  stdout: ReadableStream<Uint8Array>;
  stdin?: AcpInput;
  kill(): void | Promise<void>;
};

export type AcpInput = {
  write(data: Uint8Array): Promise<void> | void;
  end?(): Promise<void> | void;
};

export type AcpSpawn = (argv: string[], options: Pick<HarnessSessionRequest, "cwd" | "containerImage" | "deepSeekOperatorCheckpoint" | "pullPolicy" | "network" | "allowOperatorBridge" | "egressBaseUrl" | "egressScope" | "delegatedModelPort" | "foremanMailbox" | "platformContractRoot" | "operatorMailbox" | "trustedForeman" | "operatorHarnessAccess" | "foremanWorkspace" | "foremanHome" | "projectSources" | "materialFiles" | "operatorSandboxGrant" | "operatorSandboxMounts" | "machineWorkspace">
  & { env: Record<string, string>; stdout: "pipe"; stdin: "pipe"; objectiveWorkerMailbox?: string; runtimeId?: string; zcodeModel?: string }) => AcpProcess | Promise<AcpProcess>;

const PROMPT_ID = 3;

function inheritModel(request: HarnessSessionRequest) {
  return !request.containerImage && (!request.model || request.model === "default");
}

/** Only an explicit normal turn end can be considered for business acceptance. */
export function acpStopOutcome(stopReason: unknown) {
  if (stopReason === "end_turn") return "complete";
  if (stopReason === "max_tokens") return "truncated";
  if (stopReason === "cancelled") return "interrupted";
  if (stopReason === "refusal") return "refused";
  return "invalid";
}

type ExecutionParameter = "thinkingEffort" | "contextTokens" | "maxTurns";

function object(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function acpTransportFailureReason(event: HarnessEvent): string | undefined {
  const update = object(event.metadata?.update);
  const codex = object(object(update?._meta)?.codex);
  const error = object(codex?.error);
  const errorInfo = object(error?.codexErrorInfo);
  const disconnected = object(errorInfo?.responseStreamDisconnected);
  const details = typeof error?.additionalDetails === "string" && error.additionalDetails.trim()
    ? error.additionalDetails.trim() : undefined;
  const message = typeof error?.message === "string" && error.message.trim() ? error.message.trim() : undefined;
  const status = disconnected && (typeof disconnected.httpStatusCode === "number" || typeof disconnected.httpStatusCode === "string")
    ? `HTTP ${disconnected.httpStatusCode}` : undefined;
  if (!disconnected && !details && !message) return undefined;
  if (!disconnected && !details && !message?.match(/reconnect|stream|overload|service unavailable|503/i)) return undefined;
  return details ?? (status && message ? `${message} (${status})` : message ?? status ?? "ACP response stream disconnected");
}

function isTransportFailureText(text: string | undefined): boolean {
  return typeof text === "string" && /stream disconnected|service unavailable|servers are currently overloaded|response stream|\b503\b/i.test(text);
}

function codexThreadFailed(event: HarnessEvent): boolean {
  const update = object(event.metadata?.update);
  const codex = object(object(update?._meta)?.codex);
  return update?.sessionUpdate === "session_info_update" && object(codex?.threadStatus)?.type === "systemError";
}

function mergeCodexProviderConfig(raw: string | undefined, baseUrl: string | undefined, model?: string, effort?: string): string {
  let config: Record<string, unknown> = {};
  if (raw !== undefined) {
    try {
      const parsed = JSON.parse(raw);
      const value = object(parsed);
      if (!value) throw new Error("invalid object");
      config = value;
    } catch {
      throw new Error("CODEX_CONFIG must be a JSON object");
    }
  }
  if (model) {
    config.model = model;
    if (effort) config.model_reasoning_effort = effort;
  }
  if (!baseUrl) return JSON.stringify(config);
  const providers = object(config.model_providers) ?? {};
  const existing = object(providers.mao_openai) ?? {};
  return JSON.stringify({
    ...config,
    model_provider: "mao_openai",
    model_providers: {
      ...providers,
      mao_openai: {
        ...existing,
        name: "MAO",
        base_url: baseUrl,
        env_key: "OPENAI_API_KEY",
        wire_api: "responses",
      },
    },
  });
}

// A provider may roll out a model before the adapter bundles its metadata.
// Seed the official process *before* session creation, then check the ACP state.
function configureAcpModel(definition: HarnessDefinition, request: HarnessSessionRequest, env: Record<string, string>) {
  const model = request.model && request.model !== "default" ? request.model : undefined;
  if (definition.id === "codex" && (env.OPENAI_BASE_URL || model)) {
    if (env.OPENAI_BASE_URL) env.MODEL_PROVIDER = "mao_openai";
    env.CODEX_CONFIG = mergeCodexProviderConfig(env.CODEX_CONFIG, env.OPENAI_BASE_URL, model, request.thinkingEffort);
  }
  if (!model) return;
  switch (definition.id) {
    case "claude-code":
      env.ANTHROPIC_MODEL = model;
      if (env.ANTHROPIC_BASE_URL) env.ANTHROPIC_CUSTOM_MODEL_OPTION = model;
      break;
    case "deepseek-harness":
      if (env.DEEPSEEK_BASE_URL) {
        env.DSH_MODEL = model;
        if (request.thinkingEffort) env.DSH_REASONING_EFFORT = request.thinkingEffort;
      }
      break;
    case "pi":
      if (env.MAO_PI_BASE_URL) env.PI_ACP_MODEL = model;
      break;
    case "qwen-code":
      if (env.OPENAI_BASE_URL) env.OPENAI_MODEL = model;
      break;
    case "antigravity-cli":
      if (env.GOOGLE_GEMINI_BASE_URL) env.MAO_ANTIGRAVITY_MODEL = model;
      break;
    // Kimi and ZCode receive the model via argv and the private provider file.
  }
}

function hasUpstreamModel(request: HarnessSessionRequest): boolean {
  const env = request.env;
  return Boolean(request.model && request.model !== "default" && (
    request.egressBaseUrl || env?.OPENAI_BASE_URL || env?.ANTHROPIC_BASE_URL || env?.DEEPSEEK_BASE_URL ||
    env?.KIMI_CODE_BASE_URL || env?.MAO_PI_BASE_URL || env?.MAO_ZCODE_BASE_URL || env?.GOOGLE_GEMINI_BASE_URL
  ));
}

function modelOption(state: Record<string, unknown>): Record<string, unknown> | undefined {
  return configOptions(state).find((option) => {
    const category = typeof option.category === "string" ? option.category.toLowerCase() : "";
    return (category === "model" || !category && option.id === "model" && typeof option.type === "string")
      && (option.type === "select" || option.type === undefined || option.type === "string" || option.type === "text");
  });
}

function configOptions(state: Record<string, unknown>): Record<string, unknown>[] {
  const values = state.configOptions ?? state.config_options;
  return Array.isArray(values) ? values.map(object).filter((value): value is Record<string, unknown> => Boolean(value)) : [];
}

function optionFor(state: Record<string, unknown>, parameter: ExecutionParameter): Record<string, unknown> | undefined {
  const aliases: Record<ExecutionParameter, readonly string[]> = {
    thinkingEffort: ["thinking", "thinking_effort", "reasoning_effort", "effort", "thought_level"],
    contextTokens: ["context", "context_tokens", "context_window", "max_context", "max_context_tokens"],
    maxTurns: ["max_turns", "max_turns_per_session", "turns"],
  };
  return configOptions(state).find((option) => {
    const category = typeof option.category === "string" ? option.category.toLowerCase() : "";
    const id = typeof option.id === "string" ? option.id.toLowerCase() : "";
    return aliases[parameter].some((alias) => category === alias || id === alias);
  });
}

function optionValue(option: Record<string, unknown>, value: string | number): string | number {
  const current = option.currentValue ?? option.current_value;
  return typeof current === "number" && typeof value === "number" ? value : String(value);
}

function optionSupportsValue(option: Record<string, unknown>, value: string | number): boolean {
  const options = option.options;
  if (Array.isArray(options)) {
    return options.some((entry) => {
      const candidate = object(entry);
      if (!candidate) return entry === value || String(entry) === String(value);
      if (candidate.value === value || String(candidate.value) === String(value)) return true;
      return Array.isArray(candidate.options) && candidate.options.some((nested) => {
        const item = object(nested);
        return item?.value === value || String(item?.value) === String(value);
      });
    });
  }
  const minimum = option.min ?? option.minimum;
  const maximum = option.max ?? option.maximum;
  if (typeof value === "number" && typeof minimum === "number" && value < minimum) return false;
  if (typeof value === "number" && typeof maximum === "number" && value > maximum) return false;
  return option.type === "number" || option.type === "integer" || option.type === "string" || option.type === "text" || options === undefined;
}

function requestedExecutionParameters(request: HarnessSessionRequest): Array<[ExecutionParameter, string | number]> {
  return ([
    ["thinkingEffort", request.thinkingEffort],
    ["contextTokens", request.contextTokens],
    ["maxTurns", request.maxTurns],
  ] as Array<[ExecutionParameter, string | number | undefined]>).filter((entry): entry is [ExecutionParameter, string | number] => entry[1] !== undefined);
}

function executionParameterLabel(parameter: ExecutionParameter): string {
  return parameter === "thinkingEffort" ? "thinking_effort" : parameter === "contextTokens" ? "context" : "max_turns";
}

function mergeConfigState(previous: Record<string, unknown>, updated: Record<string, unknown>): Record<string, unknown> {
  const next = configOptions(updated);
  if (!next.length) return { ...previous, ...updated };
  const byId = new Map(configOptions(previous).map((option) => [option.id, option]));
  for (const option of next) {
    byId.set(option.id, { ...byId.get(option.id), ...option });
  }
  return { ...previous, ...updated, configOptions: [...byId.values()] };
}

function optionValues(options: unknown): string[] {
  if (!Array.isArray(options)) return [];
  const values: string[] = [];
  for (const entry of options) {
    const option = object(entry);
    if (typeof entry === "string") values.push(entry);
    if (!option) continue;
    if (typeof option.value === "string") values.push(option.value);
    values.push(...optionValues(option.options));
  }
  return values;
}

function isPlanMode(value: string): boolean {
  return ["plan", "planning", "planmode"].includes(value.toLowerCase().replace(/[-_]/g, ""));
}

function reportedCodexPermissionMode(state: Record<string, unknown>): string | undefined {
  const permission = configOptions(state).find(option => option.id === "mode" && (!option.category || option.category === "mode"));
  const current = permission?.currentValue ?? permission?.current_value ?? state.currentModeId ?? object(state.modes)?.currentModeId;
  if (typeof current !== "string") return;
  if (["read-only", "workspace-write", "agent", "agent-full-access"].includes(current)) return current;
  // Custom profile names are local deployment data.
  return "custom";
}

function unattendedCodexForeman(request: HarnessSessionRequest): boolean {
  if (request.externalForeman) return false;
  const pinnedContainer = /^[^\s@]+@sha256:[a-f0-9]{64}$/i.test(request.containerImage ?? "");
  const fullOperatorContainer = request.operatorHarnessAccess === "full_container" && Boolean(request.containerImage) && !request.trustedForeman;
  const researchForeman = request.foremanResearch === true && request.trustedForeman === true && Boolean(request.foremanMailbox);
  return pinnedContainer && (fullOperatorContainer || researchForeman || request.foremanManagement === true && request.trustedForeman === true && Boolean(request.foremanMailbox) && request.foremanMode !== "plan");
}

export function discoverForemanAcpMode(state: Record<string, unknown>) {
  const config = configOptions(state).flatMap((option) => {
    const id = option.id;
    const current = option.currentValue ?? option.current_value;
    if (typeof id !== "string" || typeof current !== "string") return [];
    const category = typeof option.category === "string" ? option.category : "";
    const names = [category, id].map((value) => value.toLowerCase().replace(/-/g, "_"));
    const collaboration = names.includes("collaboration_mode");
    if (!collaboration && !names.some((value) => value === "mode" || value === "session_mode" || value === "approval_mode" || value === "permission_mode")) return [];
    const values = optionValues(option.options);
    const plan = values.find(isPlanMode);
    return plan ? [{ id, current, values, plan, collaboration }] : [];
  });
  const selected = config.find(({ collaboration }) => collaboration) ?? config[0];
  if (selected) return selected;
  const modes = object(state.modes);
  if (typeof modes?.currentModeId !== "string" || !Array.isArray(modes.availableModes)) return;
  const values = modes.availableModes.map((mode) => object(mode)?.id).filter((id): id is string => typeof id === "string");
  const plan = values.find(isPlanMode);
  if (plan) return { id: undefined, current: modes.currentModeId, values, plan, collaboration: false };
}

function acpPlanEntries(entries: unknown): HarnessPlanEntry[] | undefined {
  if (!Array.isArray(entries)) return;
  return entries.flatMap((value) => {
    const entry = object(value);
    const content = entry?.content;
    const status = entry?.status;
    const priority = entry?.priority;
    if (typeof content !== "string" || (status !== "pending" && status !== "in_progress" && status !== "completed")) return [];
    return [{ content, status, priority: priority === "high" || priority === "low" ? priority : "medium" }];
  });
}

function modelKey(value: string): string {
  const unqualified = modelParts(value)[1];
  return unqualified.toLowerCase().replace(/\[[^\]]+\]$/g, "").replace(/-v\d+(?:\.\d+)?(?=-|$)/g, "");
}

function modelVersion(value: string): string | undefined {
  return modelParts(value)[1].match(/-v(\d+(?:\.\d+)?)(?=-|$)/i)?.[1];
}

function modelParts(value: string): [string | undefined, string] {
  if (value.startsWith("[")) {
    try {
      const pair = JSON.parse(value) as unknown;
      if (Array.isArray(pair) && pair.length === 2 && pair.every((part) => typeof part === "string")) return [pair[0], pair[1]];
    } catch { /* An ordinary model ID may start with a bracket. */ }
  }
  const separator = value.lastIndexOf("::");
  return separator < 0 ? [undefined, value] : [value.slice(0, separator), value.slice(separator + 2)];
}

function resolveRequestedModel(option: Record<string, unknown>, requested: string, preferredReasoning?: string, upstream = false): string | undefined {
  const values = optionValues(option.options);
  if (values.includes(requested)) return requested;
  const current = option.currentValue ?? option.current_value;
  const [requestedProvider, requestedName] = modelParts(requested);
  const candidates = [...new Set([...values, ...(typeof current === "string" ? [current] : [])])]
    .filter((value) => !requestedProvider || modelParts(value)[0] === requestedProvider);
  const exact = candidates.filter((value) => modelParts(value)[1] === requestedName);
  const requestedVersion = modelVersion(requested);
  const matches = exact.length ? exact : candidates.filter((value) => {
    const candidateVersion = modelVersion(value);
    return modelKey(value) === modelKey(requested) && (upstream ? requestedVersion === candidateVersion
      : !requestedVersion || !candidateVersion || requestedVersion === candidateVersion);
  });
  // A select list can be a stale snapshot. Ask the adapter for the precise
  // provider ID once, without guessing between ambiguous namespaced matches.
  if (!matches.length && upstream) return requested;
  if (matches.length > 1 && preferredReasoning) {
    const preferred = matches.filter((value) => {
      const suffix = value.match(/\[([^\]]+)\]$/)?.[1]?.toLowerCase();
      return suffix === preferredReasoning.toLowerCase();
    });
    if (preferred.length === 1) return preferred[0];
  }
  if (!preferredReasoning && typeof current === "string" && matches.includes(current)) return current;
  if (matches.length > 1 && typeof current === "string") {
    const provider = modelParts(current)[0];
    const preferred = matches.filter((value) => modelParts(value)[0] === provider);
    if (preferred.length === 1) return preferred[0];
  }
  return matches.length === 1 ? matches[0] : undefined;
}

function legacyModelOption(state: Record<string, unknown>): Record<string, unknown> | undefined {
  const models = object(state.models);
  if (!models || typeof models.currentModelId !== "string" || !Array.isArray(models.availableModels)) return undefined;
  const options = models.availableModels.flatMap((entry) => {
    const value = object(entry)?.modelId;
    return typeof value === "string" ? [{ value }] : [];
  });
  return { currentValue: models.currentModelId, options };
}

function decodeLine(line: string): Record<string, unknown> | undefined {
  try {
    return object(JSON.parse(line));
  } catch {
    return undefined;
  }
}

export function decodeAcpLine(line: string): HarnessEvent | null {
  const message = decodeLine(line);
  return message ? decodeAcpEvent(message) : null;
}

function decodeAcpEvent(message: Record<string, unknown>): HarnessEvent | null {
  if ("id" in message) return null;
  const method = typeof message.method === "string" ? message.method : typeof message.type === "string" ? message.type : "";
  const params = object(message.params) ?? message;
  const update = object(params.update);
  const content = object(update?.content);
  const discriminator = update?.sessionUpdate;
  const text = [params.text, params.delta, update?.text, content?.text].find((value): value is string => typeof value === "string");
  let eventType: HarnessEvent["type"];
  if (method === "session/update") {
    if (discriminator === "plan" || discriminator === "plan_update" || discriminator === "plan_removed") {
      const plan = object(update?.plan);
      const body = plan?.type === "markdown" && typeof plan.content === "string" ? plan.content : undefined;
      const entries = discriminator === "plan_removed" || body !== undefined ? [] : acpPlanEntries(plan?.entries ?? update?.entries);
      if (!entries) return null;
      return { type: "plan.update", sessionId: typeof params.sessionId === "string" ? params.sessionId : undefined, plan: {
        entries, body, planId: typeof (plan?.planId ?? update?.planId) === "string" ? String(plan?.planId ?? update?.planId) : undefined,
        removed: discriminator === "plan_removed",
      } };
    } else if (discriminator === "tool_call" || discriminator === "tool_call_update") {
      const nestedToolUpdate = object(update?.toolCallUpdate ?? update?.tool_call_update ?? params.toolCallUpdate ?? params.tool_call_update) ?? {};
      const toolStatus = update?.status ?? nestedToolUpdate?.status;
      if (toolStatus === "completed" || toolStatus === "failed") eventType = "tool.finished";
      else if (discriminator === "tool_call" || toolStatus === "in_progress") eventType = "tool.started";
      else return { type: "raw", sessionId: typeof params.sessionId === "string" ? params.sessionId : undefined, metadata: params, raw: message };
    } else {
      if (discriminator !== undefined && discriminator !== "agent_message_chunk") {
        return { type: "raw", sessionId: typeof params.sessionId === "string" ? params.sessionId : undefined, metadata: params, raw: message };
      }
      if (text === undefined) return { type: "raw", sessionId: typeof params.sessionId === "string" ? params.sessionId : undefined, metadata: params, raw: message };
      eventType = "text.delta";
    }
  } else if (method === "mao.record" || method === "record") eventType = "record";
  else if (method === "secret.request" || method === "mao.secret_request" || method === "mao.secret.request") eventType = "secret.request";
  else if (method === "operator.signal" || method === "mao.operator_signal" || method === "mao.ask" || method === "ask") eventType = "operator.signal";
  else if (method === "session/started" || method === "session.started" || method === "session/created") eventType = "session.started";
  else if (method === "session/complete" || method === "session/finished" || method === "session.finished") eventType = "session.finished";
  else if (method === "session/failed" || method === "session.failed" || method === "session/error") eventType = "session.failed";
  else return { type: "raw", sessionId: typeof params.sessionId === "string" ? params.sessionId : undefined, metadata: params, raw: message };
  return { type: eventType, sessionId: typeof params.sessionId === "string" ? params.sessionId : undefined, text, metadata: params, raw: message };
}

const acpRecordPrefix = "mao.record";
const acpPrefixedRecord = /^mao\.record[ \t]+(?=\{)/;

class AcpTextRecords {
  private atLineStart = true;
  private candidate = "";

  *write(event: HarnessEvent): Iterable<HarnessEvent> {
    if (event.type !== "text.delta" || !event.text) {
      if (event.type === "tool.started" || event.type === "tool.finished") {
        const tail = this.finish(event.sessionId, true);
        if (tail) yield tail;
        this.atLineStart = true;
      }
      yield event;
      return;
    }
    // Stream ordinary prose and buffer only potential standalone records until the line ends.
    for (const part of event.text.match(/[^\n]*\n|[^\n]+$/g) ?? []) {
      const end = part.endsWith("\n");
      if (!this.atLineStart) {
        yield { ...event, text: part };
        this.atLineStart = end;
        continue;
      }
      const line = this.candidate + part;
      const trimmed = line.trimStart();
      if (!end && (trimmed.startsWith("{") || acpRecordPrefix.startsWith(trimmed) || /^mao\.record[ \t]+(?:\{|$)/.test(trimmed))) {
        this.candidate = line;
        continue;
      }
      this.candidate = "";
      this.atLineStart = end;
      if (end) {
        const record = this.structured(line, event.sessionId);
        if (record) {
          yield record;
          continue;
        }
      }
      yield { ...event, text: line };
    }
  }

  finish(sessionId: string | undefined, completed: boolean): HarnessEvent | undefined {
    const text = this.candidate;
    this.candidate = "";
    if (!text) return;
    return (completed ? this.structured(text, sessionId) : undefined) ?? { type: "text.delta", text, sessionId };
  }

  private structured(text: string, sessionId?: string): HarnessEvent | undefined {
    const line = text.trimStart();
    let event: HarnessEvent | null;
    if (line.startsWith("{")) {
      event = decodeOfficialLine(line);
    } else {
      const prefixedRecord = line.match(acpPrefixedRecord);
      if (!prefixedRecord) return;
      const record = decodeLine(line.slice(prefixedRecord[0].length));
      if (!record || (record.type !== undefined && record.type !== "mao.record" && record.type !== "record")) return;
      event = decodeOfficialLine(JSON.stringify({ ...record, type: "mao.record" }));
    }
    const type = event?.metadata?.type;
    if (!event || (type !== "mao.record" && type !== "record" && type !== "mao.secret_request" && type !== "mao.secret.request"
      && type !== "secret.request" && type !== "mao.operator_signal" && type !== "operator.signal" && type !== "mao.ask" && type !== "ask")) return;
    return { ...event, sessionId };
  }
}

class AcpRpcError extends Error {
  constructor(method: string, readonly code: number | undefined, classification?: string, readonly raw?: Record<string, unknown>) {
    super("ACP " + method + " failed" + (code === undefined ? "" : " (JSON-RPC " + code + ")") + (classification ? ": " + classification : ""));
  }
}

class AcpParseError extends Error {
  constructor(message: string, readonly line: string) { super(message); }
}

function responseResult(message: Record<string, unknown>, method: string): Record<string, unknown> {
  if (message.error !== undefined) {
    const error = object(message.error);
    const authentication = typeof error?.message === "string" && /authentication required|not authenticated|unauthorized|invalid api key/i.test(error.message);
    throw new AcpRpcError(method, typeof error?.code === "number" ? error.code : undefined, authentication ? "authentication required" : undefined, message);
  }
  const result = object(message.result);
  if (!result) throw new Error("ACP returned an invalid " + method + " response");
  return result;
}

class AcpSession implements HarnessSession {
  private sessionId = "";
  private closed = false;
  private readonly reader: ReadableStreamDefaultReader<Uint8Array>;
  private readonly decoder = new TextDecoder("utf-8", { fatal: true });
  private chunk: Uint8Array | undefined;
  private offset = 0;
  private readonly queued: HarnessEvent[] = [];
  private readonly receivedConfiguration = new Map<string, Record<string, unknown>>();
  private readonly lifetime = new AbortController();
  private reviewPlan?: HarnessSessionRequest["onForemanPlanReview"];
  private reviewError?: Error;
  private previousMode?: string;
  private promptStarted = false;
  private nativeToolPassthrough = false;
  private operatorPermission?: ReturnType<typeof operatorAcpPermission>;
  private externalPermission?: ReturnType<typeof externalForemanPermission>;
  private permissionEvent?: HarnessEvent;
  private promptLibrary = prompts;
  private locale = getActivePlatformSettings().promptLocale;
  private mayContinueText = false;
  private foremanMode?: HarnessSessionRequest["foremanMode"];
  private promptImageSupported = false;

  get promptSubmitted(): boolean { return this.promptStarted; }

  constructor(private readonly process: AcpProcess, private readonly definition: HarnessDefinition, private readonly workerMcp?: ObjectiveWorkerMcp,
    private readonly perception?: ReturnType<typeof openDshPerception>) {
    this.reader = process.stdout.getReader();
  }

  get id(): string { return this.sessionId; }
  get officialSessionId(): string { return this.sessionId; }

  async initialize(request: HarnessSessionRequest, nativeModel: boolean, definition: HarnessDefinition): Promise<void> {
    this.nativeToolPassthrough = !request.externalForeman && request.nativeToolPassthrough === true;
    if (request.externalForeman) this.externalPermission = externalForemanPermission(request);
    else if (request.operatorPermissionActive && !request.foremanMode && !this.workerMcp) this.operatorPermission = operatorAcpPermission(request);
    this.foremanMode = request.foremanMode;
    const clientCapabilities = {
      ...(definition.clientCapabilities ?? {}),
      ...(request.foremanMode === "plan" ? { plan: {} } : {}),
    };
    const initialized = await this.request(1, "initialize", {
      protocolVersion: 1,
      clientInfo: { name: "machine-agent-org", version: "1" },
      clientCapabilities,
    });
    if (initialized.protocolVersion !== 1) throw new Error("ACP agent did not negotiate protocol version 1");
    const agentCapabilities = object(initialized.agentCapabilities);
    this.promptImageSupported = object(agentCapabilities?.promptCapabilities)?.image === true;
    const additionalDirectories = request.externalForeman
      ? request.foremanMailbox ? [request.containerImage ? foremanMailboxTarget + "/requests" : join(request.foremanMailbox, "requests")] : []
      : [
      ...(request.containerImage && request.operatorWritableWorkspace && request.materialFiles ? [materialOutputRoot] : []),
      ...(request.operatorMailbox ? [request.containerImage ? operatorMailboxTarget + "/requests" : join(request.operatorMailbox, "requests")] : []),
      ...(!request.containerImage && request.foremanMailbox ? [join(request.foremanMailbox, "requests")] : []),
      ...(request.machineWorkspace ? [request.containerImage ? machineWorkspaceTarget : request.machineWorkspace] : []),
    ];
    const mcpServers = [
      ...(!request.externalForeman && request.mcpServers || []),
      ...(this.workerMcp ? [{
        name: "factory", command: request.containerImage ? objectiveWorkerMcpBun : process.execPath,
        args: request.containerImage ? [objectiveWorkerMcpTarget + "/bridge.mjs"] : [objectiveWorkerMcpBridge, this.workerMcp.root], env: [],
      }] : []),
    ];
    const workspace = {
      cwd: request.containerImage ? "/tmp" : request.cwd,
      ...(definition.id === "codex" && (!request.trustedForeman || request.externalForeman) && additionalDirectories.length ? { additionalDirectories } : {}),
      // The ACP v1 SDK validates this as an array, including for sessions
      // with no client-provided MCP servers.
      mcpServers,
    };
    let nextId = 2;
    const requestId = () => { if (nextId === PROMPT_ID) nextId++; return nextId++; };
    let sessionState: Record<string, unknown> = {};
    const checkpoint = request.resumeId;
    if (checkpoint) {
      const capabilities = object(initialized.agentCapabilities);
      const methods = [];
      if (object(object(capabilities?.sessionCapabilities)?.resume)) methods.push("session/resume");
      if (capabilities?.loadSession === true) methods.push("session/load");
      for (const method of methods) {
        try {
          const restored = await this.request(requestId(), method, { ...workspace, sessionId: checkpoint });
          const restoredId: string = typeof restored.sessionId === "string" && restored.sessionId.trim() ? restored.sessionId : checkpoint;
          if (request.requireSessionResume && restoredId !== checkpoint) continue;
          this.sessionId = restoredId;
          sessionState = mergeConfigState(restored, this.takeConfiguration());
          break;
        } catch (error) {
          if (!(error instanceof AcpRpcError)) throw error;
        }
      }
    }
    if (!this.sessionId) {
      if (request.requireSessionResume) throw new Error("operator-session-resume-unavailable");
      const created = await this.request(requestId(), "session/new", workspace);
      if (typeof created.sessionId !== "string" || !created.sessionId.trim()) throw new Error("ACP did not return a session id");
      this.sessionId = created.sessionId;
      sessionState = mergeConfigState(created, this.takeConfiguration());
    }
    const configuredModel = modelOption(sessionState);
    const option = configuredModel ?? legacyModelOption(sessionState);
    const inherit = inheritModel(request);
    if (!inherit && !option && request.requireModelSelection && !nativeModel) {
      throw new Error("此官方 Harness 未提供 ACP 模型选择");
    }
    const current = option?.currentValue ?? option?.current_value;
    const upstream = hasUpstreamModel(request);
    const selectedModel = inherit ? (typeof current === "string" ? current : undefined)
      : option ? resolveRequestedModel(option, request.model, request.thinkingEffort, upstream) : undefined;
    if (!inherit && option && (current !== selectedModel || selectedModel === undefined)) {
      if (!selectedModel || (configuredModel && typeof option.id !== "string")) {
        const available = optionValues(option.options).slice(0, 12).join(",");
        throw new Error(`此官方 Harness 未提供配置的模型${available ? `（可选: ${available}）` : ""}`);
      }
      if (configuredModel) {
        const updated = mergeConfigState(await this.request(requestId(), "session/set_config_option", {
          sessionId: this.id, configId: option.id, value: selectedModel,
        }), this.takeConfiguration());
        const selectedModelOption = modelOption(updated);
        const selectedModelValue = selectedModelOption?.currentValue ?? selectedModelOption?.current_value;
        if (String(selectedModelValue) !== selectedModel) throw new Error("官方 Harness 未确认配置的模型");
        sessionState = mergeConfigState(sessionState, updated);
      } else {
        const updated = mergeConfigState(await this.request(requestId(), "session/set_model", { sessionId: this.id, modelId: selectedModel }), this.takeConfiguration());
        const updatedModel = modelOption(updated);
        const confirmed = updatedModel?.currentValue ?? updatedModel?.current_value ?? object(updated.models)?.currentModelId ?? updated.currentModelId;
        if (confirmed !== undefined && confirmed !== selectedModel) throw new Error("官方 Harness 未确认配置的模型");
        sessionState = mergeConfigState(sessionState, updated);
      }
    }
    const effortOption = optionFor(sessionState, "thinkingEffort");
    const effectiveModel = inherit && selectedModel ? selectedModel : request.model;
    const variants = optionValues(option?.options).filter(id => modelKey(id) === modelKey(effectiveModel));
    const variantLevels = variants.flatMap(id => id.match(/\[([a-z]+)\]$/)?.[1] ?? []);
    if (selectedModel || nativeModel) {
      rememberThinkingOptions({ runtime: definition.id, model: effectiveModel, base_url: request.egressBaseUrl,
        execution_mode: request.containerImage ? "trusted_container" : "native_host", image: request.containerImage },
        effortOption ? optionValues(effortOption.options) : variantLevels);
    }
    const unsupported: string[] = [];
    let state = sessionState;
    for (const [parameter, requested] of requestedExecutionParameters(request)) {
      const executionOption = optionFor(state, parameter);
      if (!executionOption) {
        if (parameter === "thinkingEffort") {
          if (selectedModel?.endsWith(`[${requested}]`)) continue;
          // Codex omits reasoning_effort for models not yet in its catalog.
          // CODEX_CONFIG still forwards the requested effort to the provider.
          if (definition.id === "codex" && !inherit && selectedModel === request.model && request.model !== "default") continue;
          throw new Error("官方 Harness 未提供执行参数能力: thinking_effort");
        }
        unsupported.push(executionParameterLabel(parameter));
        continue;
      }
      const value = requested;
      if (typeof executionOption.id !== "string" || !optionSupportsValue(executionOption, value)) {
        throw new Error(`官方 Harness 不支持配置 ${executionParameterLabel(parameter)}`);
      }
      const currentValue = executionOption.currentValue ?? executionOption.current_value;
      if (String(currentValue) === String(value)) continue;
      const updated = await this.request(requestId(), "session/set_config_option", {
        sessionId: this.id, configId: executionOption.id, value: optionValue(executionOption, value),
      });
      state = mergeConfigState(state, updated);
      const confirmed = optionFor(state, parameter);
      const current = confirmed?.currentValue ?? confirmed?.current_value;
      if (String(current) !== String(value)) throw new Error(`官方 Harness 未确认配置 ${executionParameterLabel(parameter)}`);
    }
    if (unsupported.length && request.requireExecutionParameters) {
      throw new Error(`官方 Harness 未提供执行参数能力: ${unsupported.join(", ")}`);
    }
    if (definition.id === "codex" && (request.trustedForeman || request.foremanMailbox || request.foremanMode)) {
      state = mergeConfigState(state, this.takeConfiguration());
      const currentMode = reportedCodexPermissionMode(state);
      const desired = request.externalForeman && (currentMode === "agent-full-access" || currentMode === "custom")
        ? "agent" : unattendedCodexForeman(request) ? "agent-full-access" : undefined;
      if (desired && currentMode !== desired) {
        const mode = configOptions(state).find(option => option.id === "mode" && (!option.category || option.category === "mode"));
        const available = mode ? optionValues(mode.options) : (Array.isArray(object(state.modes)?.availableModes)
          ? (object(state.modes)!.availableModes as unknown[]).map(value => object(value)?.id) : []);
        if (available.includes(desired)) {
          const method = mode ? "session/set_config_option" : "session/set_mode";
          const selection = mode ? { configId: "mode", value: desired } : { modeId: desired };
          const updated = await this.request(requestId(), method, { sessionId: this.id, ...selection });
          state = mergeConfigState(mergeConfigState(state, updated), this.takeConfiguration());
        }
        const actual = reportedCodexPermissionMode(state) ?? "unknown";
        if (actual !== desired) throw new Error(`foreman-harness-permission-unconfirmed: codex ACP, requested=${desired}, actual=${actual}`);
      }
      const foremanPermissionMode = reportedCodexPermissionMode(state);
      if (foremanPermissionMode) this.queued.push({ type: "record", sessionId: this.id, metadata: { foremanPermissionMode } });
    }
    if (!request.externalForeman && request.foremanMode) await this.configureForemanMode(request, state, requestId);
    if (!request.externalForeman && request.foremanMode === "plan") this.reviewPlan = request.onForemanPlanReview;
    if (request.onAcpConfiguration) {
      const agent = object(initialized.agentInfo);
      const effort = optionFor(state, "thinkingEffort");
      const currentEffort = effort?.currentValue ?? effort?.current_value;
      request.onAcpConfiguration({
        model: selectedModel, agent: typeof agent?.name === "string" ? agent.name : undefined,
        version: typeof agent?.version === "string" ? agent.version : undefined,
        effort: typeof currentEffort === "string" ? currentEffort : undefined,
        efforts: optionValues(effort?.options),
      });
    }
    this.receivedConfiguration.clear();
    this.workerMcp?.bind(this.id);
    this.promptLibrary = request.promptLibrary ?? prompts;
    this.locale = request.promptLocale ?? getActivePlatformSettings().promptLocale;
    this.mayContinueText = request.continueTruncatedText === true && !request.resumeId && !this.workerMcp;
    const prompt: Record<string, unknown>[] = [{ type: "text",
      text: harnessPrompt(request.contract, request.task, request.promptLocale, request.promptLibrary, request.contextTail) }];
    if (this.promptImageSupported && request.contextImages) {
      const images = await request.contextImages();
      if (images && images.length > 4) throw new Error("ACP perception image count exceeds its limit");
      for (const item of images ?? []) {
        if (!item || item.mimeType !== "image/png" || typeof item.data !== "string" || item.data.length > 16_000_000 ||
            !item.data || Buffer.from(item.data, "base64").toString("base64") !== item.data) {
          throw new Error("ACP perception image is invalid");
        }
        const metadata = [item.frame, item.captureSequence, item.structureRevision];
        const hasMetadata = metadata.some(value => value !== undefined);
        if (hasMetadata && metadata.some(value => !Number.isSafeInteger(value) || (value as number) < 0)) {
          throw new Error("ACP perception image binding is invalid");
        }
        prompt.push({ type: "image", mimeType: item.mimeType, data: item.data,
          ...(hasMetadata && { _meta: { maoPerception: { ...(item.leaseId && { leaseId: item.leaseId }), frame: item.frame,
            captureSequence: item.captureSequence, structureRevision: item.structureRevision } } }),
        });
      }
    }
    if (request.contextCurrent && !await request.contextCurrent()) throw new Error("Perception context expired before dispatch");
    this.perception?.bind(this.id, this.promptImageSupported);
    this.promptStarted = true;
    await this.write({ jsonrpc: "2.0", id: PROMPT_ID, method: "session/prompt", params: {
      sessionId: this.id,
      prompt,
    } });
    await request.onOfficialSession?.(this.id);
  }

  private takeConfiguration(): Record<string, unknown> {
    const state = this.receivedConfiguration.get(this.id) ?? {};
    this.receivedConfiguration.clear();
    return state;
  }

  private captureConfiguration(message: Record<string, unknown>): boolean {
    if (message.method !== "session/update") return false;
    const params = object(message.params);
    const update = object(params?.update);
    const kind = update?.sessionUpdate;
    if (kind !== "config_option_update" && kind !== "current_mode_update") return false;
    const sessionId = params?.sessionId;
    if (typeof sessionId !== "string" || (this.id && this.id !== sessionId)) return true;
    const state = this.receivedConfiguration.get(sessionId) ?? {};
    if (kind === "config_option_update") {
      this.receivedConfiguration.set(sessionId, mergeConfigState(state, { configOptions: configOptions(update ?? {}) }));
    } else if (typeof update?.currentModeId === "string") {
      this.receivedConfiguration.set(sessionId, { ...state, currentModeId: update.currentModeId });
    }
    return true;
  }

  private async configureForemanMode(request: HarnessSessionRequest, initial: Record<string, unknown>, requestId: () => number): Promise<void> {
    const state = mergeConfigState(initial, this.takeConfiguration());
    const control = discoverForemanAcpMode(state);
    const restoredPrevious = this.id === request.resumeId ? request.foremanPreviousMode : undefined;
    const planning = request.foremanMode === "plan";
    if (!control) {
      if (planning) throw new Error(this.definition.displayName + " 未提供 ACP 原生计划模式");
      if (restoredPrevious) throw new Error(this.definition.displayName + " 未公布可恢复的普通模式");
      return;
    }
    const current = !control.collaboration && typeof state.currentModeId === "string" && control.values.includes(state.currentModeId)
      ? state.currentModeId : control.current;
    this.previousMode = current === control.plan ? restoredPrevious : current;
    if ((current === control.plan) === planning) return;
    let nextMode = control.plan;
    if (planning) {
      await request.onForemanPreviousMode?.(current, this.id);
    } else {
      const ordinary = control.values.filter((value) => value !== control.plan);
      const next = ordinary.find((value) => value === restoredPrevious)
        ?? ["default", "normal", "build", "execute"].map((id) => ordinary.find((value) => value.toLowerCase() === id)).find(Boolean)
        ?? (ordinary.length === 1 ? ordinary[0] : undefined);
      if (!next) throw new Error(this.definition.displayName + " 未公布可恢复的普通模式");
      nextMode = next;
    }
    try {
      const response = control.id
        ? await this.request(requestId(), "session/set_config_option", { sessionId: this.id, configId: control.id, value: nextMode })
        : await this.request(requestId(), "session/set_mode", { sessionId: this.id, modeId: nextMode });
      const notified = this.takeConfiguration();
      if (control.id) {
        const confirmed = [...configOptions(response), ...configOptions(notified)].find((option) => option.id === control.id);
        if ((confirmed?.currentValue ?? confirmed?.current_value) === nextMode) return;
      } else {
        // The legacy ACP method returns an empty result when the mode was accepted.
        const currentMode = object(response.modes)?.currentModeId ?? response.currentModeId ?? notified.currentModeId;
        if (currentMode === undefined || currentMode === nextMode) return;
      }
    } catch (error) {
      if (!(error instanceof AcpRpcError)) throw error;
      throw new Error(this.definition.displayName + (planning ? " 拒绝进入 ACP 原生计划模式" : " 拒绝恢复普通模式"), { cause: error });
    }
    throw new Error(this.definition.displayName + (planning ? " 未确认进入 ACP 原生计划模式" : " 未确认恢复普通模式"));
  }

  private async write(message: Record<string, unknown>): Promise<void> {
    if (!this.process.stdin) throw new Error("ACP process stdin is unavailable");
    await this.process.stdin.write(new TextEncoder().encode(`${JSON.stringify(message)}\n`));
  }

  private async readLine(): Promise<string | undefined> {
    const fragments: string[] = [];
    let length = 0;
    while (true) {
      if (!this.chunk || this.offset === this.chunk.length) {
        const next = await this.reader.read();
        if (next.done) {
          if (!length) return undefined;
          fragments.push(this.decoder.decode());
          return fragments.join("");
        }
        this.chunk = next.value;
        this.offset = 0;
      }
      const newline = this.chunk.indexOf(10, this.offset);
      const end = newline === -1 ? this.chunk.length : newline;
      length += end - this.offset;
      const text = this.decoder.decode(this.chunk.subarray(this.offset, end), { stream: newline === -1 });
      if (text) fragments.push(text);
      this.offset = newline === -1 ? end : end + 1;
      if (newline !== -1) {
        const line = fragments.join("");
        return line.endsWith("\r") ? line.slice(0, -1) : line;
      }
    }
  }

  private async readMessage(): Promise<Record<string, unknown> | undefined> {
    while (!this.closed) {
      const line = await this.readLine();
      if (this.reviewError) throw this.reviewError;
      if (line === undefined || this.closed) return undefined;
      if (!line.trim()) continue;
      const message = decodeLine(line);
      if (!message) throw new AcpParseError("Invalid ACP JSON-RPC message", line);
      if (typeof message.method === "string" && (typeof message.id === "number" || typeof message.id === "string")) {
        this.mayContinueText = false;
        const review = this.promptStarted ? this.foremanPlanPermission(message) : undefined;
        if (review && this.reviewPlan) {
          const callback = this.reviewPlan;
          // A waiting permission request must still allow the adapter to withdraw its proposal.
          void waitForHarness(callback(review.body), this.lifetime.signal).then(async decision => {
            if (this.closed) return;
            const optionId = decision === "execute" ? review.approve : review.revise;
            const outcome = optionId ? { outcome: "selected", optionId } : { outcome: "cancelled" };
            await this.write({ jsonrpc: "2.0", id: message.id, result: { outcome } });
          }).catch(error => {
            if (this.closed) return;
            this.reviewError = error instanceof Error ? error : new Error("ACP plan review failed");
            void this.reader.cancel().catch(() => {});
          });
          continue;
        }
        if (this.externalPermission && message.method === "session/request_permission") {
          const optionId = this.externalPermission(object(message.params), this.promptStarted ? this.id : "");
          const outcome = optionId ? { outcome: "selected", optionId } : { outcome: "cancelled" };
          await this.write({ jsonrpc: "2.0", id: message.id, result: { outcome } });
          continue;
        }
        if (this.operatorPermission && message.method === "session/request_permission") {
          const decision = await this.operatorPermission(object(message.params), this.promptStarted ? this.id : "");
          if (this.closed) return;
          const outcome = decision.optionId ? { outcome: "selected", optionId: decision.optionId } : { outcome: "cancelled" };
          await this.write({ jsonrpc: "2.0", id: message.id, result: { outcome } });
          if (decision.event && this.promptStarted) {
            this.permissionEvent = decision.event;
            return message;
          }
          continue;
        }
        const workerPermission = this.allowWorkerPermission(message);
        const nativePermission = this.nativeToolPermission(message);
        await this.write({ jsonrpc: "2.0", id: message.id, ...(workerPermission
          ? { result: { outcome: { outcome: "selected", optionId: "approve_once" } } }
          : nativePermission
            ? { result: { outcome: { outcome: "selected", optionId: nativePermission } } }
          : { error: { code: -32601, message: "Client method not supported" } }) });
        continue;
      }
      return message;
    }
    return undefined;
  }

  private foremanPlanPermission(message: Record<string, unknown>): { body: string; approve: string; revise?: string } | undefined {
    if (!this.reviewPlan || message.method !== "session/request_permission") return;
    const params = object(message.params);
    const toolCall = object(params?.toolCall);
    if (params?.sessionId !== this.id || !toolCall || !Array.isArray(params.options)) return;
    const choices = params.options.map(object);
    const plan = object(toolCall.rawInput)?.plan;
    const content = (Array.isArray(toolCall.content) ? toolCall.content : [])
      .flatMap((value) => {
        const content = object(object(value)?.content);
        return content?.type === "text" && typeof content.text === "string" ? [content.text] : [];
      });
    const body = typeof plan === "string" ? plan : this.definition.id === "kimi-code" ? content[0] ?? "" : content.join("\n");
    if (!body.trim()) return;
    const hasChoice = (id: string, kind: string) => choices.some((option) => option?.optionId === id && option.kind === kind);
    switch (this.definition.id) {
      case "codex":
        if (toolCall.kind === "switch_mode" && typeof toolCall.toolCallId === "string" && toolCall.toolCallId.startsWith("plan-review:")
          && hasChoice("implement_plan", "allow_once") && hasChoice("revise_plan", "reject_once")) {
          return { body, approve: "implement_plan", revise: "revise_plan" };
        }
        break;
      case "claude-code": {
        if (toolCall.kind !== "switch_mode" || toolCall.title !== "Approve Plan") break;
        const modeOption: Record<string, string> = {
          bypassPermissions: "exit-plan-bypass", auto: "exit-plan-auto", acceptEdits: "exit-plan-accept-edits", default: "exit-plan-default",
        };
        const prior = this.previousMode && Object.hasOwn(modeOption, this.previousMode) ? modeOption[this.previousMode] : undefined;
        const approve = prior && choices.some((option) => option?.optionId === prior && (option.kind === "allow_once" || option.kind === "allow_always"))
          ? prior : "exit-plan-default";
        if ((approve !== "exit-plan-default" || hasChoice(approve, "allow_once")) && hasChoice("reject", "reject_once")) {
          return { body, approve, revise: "reject" };
        }
        break;
      }
      case "zcode":
        if (typeof plan === "string" && (toolCall.title === "Exit plan mode" || toolCall.title === "退出计划模式")
          && hasChoice("approve", "allow_once") && hasChoice("reject", "reject_once")) {
          return { body, approve: "approve", revise: "reject" };
        }
        break;
      case "kimi-code":
        if (toolCall.title === "ExitPlanMode" && hasChoice("plan_approve", "allow_once") && hasChoice("plan_revise", "reject_once")) {
          return { body, approve: "plan_approve", revise: "plan_revise" };
        }
        break;
      case "qwen-code":
        if (object(toolCall._meta)?.toolName === "exit_plan_mode"
          && hasChoice("restore_previous", "allow_once") && hasChoice("cancel", "reject_once")) {
          return { body, approve: "restore_previous", revise: "cancel" };
        }
        break;
    }
  }

  private allowWorkerPermission(message: Record<string, unknown>): boolean {
    if (!this.workerMcp || message.method !== "session/request_permission" || !this.sessionId) return false;
    const params = object(message.params);
    const toolCall = object(params?.toolCall);
    const tool = objectiveWorkerToolFromTitle(toolCall?.title);
    if (params?.sessionId !== this.sessionId || !tool
      || typeof toolCall?.toolCallId !== "string" || !toolCall.toolCallId.trim() || toolCall.toolCallId.length > 256
      || !Array.isArray(params.options)) return false;
    const choices = params.options.map(object).filter((option) => option?.optionId === "approve_once");
    return choices.length === 1 && choices[0]?.kind === "allow_once" && this.workerMcp.allowOnce(this.sessionId, toolCall.toolCallId, tool);
  }

  private nativeToolPermission(message: Record<string, unknown>): string | undefined {
    if (!this.nativeToolPassthrough || message.method !== "session/request_permission" || !this.sessionId) return;
    const params = object(message.params);
    if (params?.sessionId !== this.sessionId || !Array.isArray(params.options)) return;
    const toolCall = object(params.toolCall);
    if (this.foremanMode === "plan" && toolCall?.kind === "switch_mode") return;
    const choices = params.options.map(object).filter((option): option is Record<string, unknown> => Boolean(option));
    const selected = choices.find(option => option.kind === "allow_once" && typeof option.optionId === "string")
      ?? choices.find(option => option.kind === "allow_always" && typeof option.optionId === "string");
    return typeof selected?.optionId === "string" ? selected.optionId : undefined;
  }

  private async request(id: number, method: string, params: Record<string, unknown>): Promise<Record<string, unknown>> {
    await this.write({ jsonrpc: "2.0", id, method, params });
    while (!this.closed) {
      const message = await this.readMessage();
      if (!message) throw new Error("ACP closed before " + method + " response");
      if (message.id === id && !message.method) return responseResult(message, method);
      if (this.captureConfiguration(message)) continue;
      // Updates replayed during session restoration belong to the previous conversation.
      if (method === "session/load" || method === "session/resume" || "id" in message) continue;
      const event = decodeAcpEvent(message);
      if (!event) continue;
      this.queued.push(event);
    }
    throw new Error("ACP session closed");
  }

  async *events(): AsyncIterable<HarnessEvent> {
    const records = new AcpTextRecords();
    let transportFailure: string | undefined;
    let threadFailed = false;
    let diagnostic: string | undefined = "";
    let promptId: number | string = PROMPT_ID;
    let receivedText = false;
    try {
      for (const event of this.queued.splice(0)) {
        if (this.closed) return;
        if (event.type !== "session.finished" && event.type !== "session.failed" && (!event.sessionId || event.sessionId === this.id)) {
          if (event.raw) this.mayContinueText = false;
          const failure = acpTransportFailureReason(event);
          if (failure) transportFailure = failure;
          else if (transportFailure && event.type !== "raw" && !isTransportFailureText(event.text)) transportFailure = undefined;
          if (transportFailure && event.type === "text.delta" && isTransportFailureText(event.text)) continue;
          yield* records.write({ ...event, sessionId: this.id });
        }
      }
      while (!this.closed) {
        const message = await this.readMessage();
        if (!message) {
          if (this.closed) return;
          throw new Error("ACP closed before session/prompt response");
        }
        if (this.permissionEvent) {
          yield this.permissionEvent;
          return;
        }
        if (message.id === promptId) {
          const result = object(message.result);
          const rpcError = object(message.error);
          const stopReason = result?.stopReason;
          const reason = typeof rpcError?.message === "string" ? rpcError.message : rpcError ? "ACP session/prompt returned a JSON-RPC error" : undefined;
          const terminalFailure = reason ?? transportFailure;
          const outcome = acpStopOutcome(stopReason);
          const tail = records.finish(this.id, !terminalFailure && !threadFailed && outcome === "complete");
          if (tail) yield tail;
          if (this.mayContinueText && receivedText && !tail && !terminalFailure && !threadFailed && outcome === "truncated") {
            // Stay in the confirmed session. Never submit the original task again.
            this.mayContinueText = false;
            yield { type: "raw", sessionId: this.id, metadata: { stopReason, continuation: true }, raw: message };
            if (this.closed) return;
            promptId = "continue-text";
            await this.write({ jsonrpc: "2.0", id: promptId, method: "session/prompt", params: {
              sessionId: this.id, prompt: [{ type: "text", text: this.promptLibrary.render("shared.continue", this.locale) }],
            } });
            continue;
          }
          yield {
            type: "raw", sessionId: this.id,
            metadata: {
              terminal: true,
              ...(terminalFailure ? { transportError: terminalFailure, reason: terminalFailure } : {}),
              ...(!terminalFailure && threadFailed ? { officialFailure: true, codexThreadStatus: "systemError",
                reason: diagnostic?.trim() === "Missing environment variable: `OPENAI_API_KEY`."
                  ? "codex-acp-missing-openai-api-key" : "codex-acp-system-error" }
                : !terminalFailure && outcome !== "complete" ? { officialFailure: true, outcome,
                ...(outcome === "invalid" ? { reason: "ACP invalid stop reason: " + (typeof stopReason === "string" ? stopReason.slice(0, 128) : "missing") } : {}),
              } : {}),
              ...(stopReason !== undefined ? { stopReason } : {}),
            },
            raw: message,
          };
          return;
        }
        if ("id" in message) {
          yield { type: "raw", sessionId: this.id, metadata: { jsonrpcResponse: true }, raw: message };
          continue;
        }
        const event = decodeAcpEvent(message);
        if (!event || (event.sessionId && event.sessionId !== this.id)) continue;
        // Only consider updates received after the prompt. A replayed session may have failed in a previous turn.
        if (this.definition.id === "codex") {
          if (codexThreadFailed(event)) threadFailed = true;
          if (event.type === "text.delta" && event.text && diagnostic !== undefined) {
            diagnostic = diagnostic.length + event.text.length <= 128 ? diagnostic + event.text : undefined;
          }
        }
        if (event.type !== "text.delta") this.mayContinueText = false;
        const terminal = event.type === "session.finished" || event.type === "session.failed";
        if (terminal && message.jsonrpc === "2.0") continue;
        const failure = acpTransportFailureReason(event);
        if (failure) transportFailure = failure;
        else if (transportFailure && !terminal && event.type !== "raw" && !isTransportFailureText(event.text)) transportFailure = undefined;
        if (transportFailure && event.type === "text.delta" && isTransportFailureText(event.text)) continue;
        if (terminal) {
          const tail = records.finish(this.id, event.type === "session.finished" && !transportFailure);
          if (tail) yield tail;
          if (transportFailure && event.type === "session.finished") {
            yield { type: "raw", sessionId: this.id, metadata: { terminal: true, transportError: transportFailure, reason: transportFailure }, raw: event.raw };
            return;
          }
        }
        for (const item of records.write({ ...event, sessionId: this.id })) {
          if (item.type !== "text.delta") this.mayContinueText = false;
          else if (item.text?.trim()) receivedText = true;
          yield item;
        }
        if (terminal) return;
      }
    } catch (error) {
      if (this.closed) return;
      const tail = records.finish(this.id, false);
      if (tail) yield tail;
      const reason = transportFailure ?? (error instanceof Error ? error.message : "ACP transport failed");
      yield {
        type: "raw", sessionId: this.id,
        metadata: {
          terminal: true,
          transportError: reason,
          reason,
          ...(error instanceof AcpParseError ? { rawLine: error.line } : {}),
        },
        raw: error instanceof AcpParseError ? { line: error.line } : undefined,
      };
    }
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.lifetime.abort();
    try {
      await this.process.kill();
    } finally {
      void this.reader.cancel().catch(() => {});
      this.perception?.close();
      this.reader.releaseLock();
      void Promise.resolve().then(() => this.process.stdin?.end?.()).catch(() => {});
    }
  }
}

export class AcpTransport implements HarnessTransport {
  constructor(private readonly definition: HarnessDefinition, private readonly spawn: AcpSpawn, private readonly argvSuffix: string[] = []) {}

  async start(request: HarnessSessionRequest, signal?: AbortSignal): Promise<HarnessSession> {
    const nativeModel = !this.argvSuffix.length && this.definition.id === "kimi-code";
    if (request.objectiveWorkerMcp && (!nativeModel || (!request.containerImage && !isLocalRuntime()) || request.network !== "none" || request.trustedForeman || request.externalForeman || request.resumeId)) {
      throw new Error("Objective Worker MCP requires a new offline Kimi Code ACP session");
    }
    const args = this.argvSuffix.length ? this.argvSuffix
      : nativeModel ? [...(inheritModel(request) ? [] : ["--model", request.model]), ...(request.trustedForeman && !request.externalForeman ? ["--auto"] : []), "acp"] : [];
    const command = this.argvSuffix.length ? [this.definition.executable, ...this.argvSuffix] : [...officialAcpExecutable(this.definition, request.containerImage), ...args];
    const launchEnv = { ...request.env };
    configureAcpModel(this.definition, request, launchEnv);
    if (this.definition.id === "codex" && request.externalForeman) launchEnv.INITIAL_AGENT_MODE = "agent";
    else if (this.definition.id === "codex" && unattendedCodexForeman(request)) launchEnv.INITIAL_AGENT_MODE = "agent-full-access";
    const perception = request.perceptionStep && this.definition.id === "deepseek-harness" &&
      !request.externalForeman && !request.foremanMode && !request.containerImage && !request.objectiveWorkerMcp &&
      command.includes("--profile") && command.includes("acp")
      ? openDshPerception(request.perceptionStep, request.model, !launchEnv.DEEPSEEK_BASE_URL) : undefined;
    if (perception) command.push("--patch", perception.patch);
    const launch = () => this.spawn(command, {
      runtimeId: this.definition.id,
      ...(this.definition.id === "zcode" ? { zcodeModel: request.model } : {}),
      cwd: request.cwd, env: launchEnv, stdout: "pipe", stdin: "pipe", containerImage: request.containerImage, network: request.network,
      pullPolicy: request.pullPolicy, deepSeekOperatorCheckpoint: request.deepSeekOperatorCheckpoint,
      allowOperatorBridge: request.allowOperatorBridge,
      egressBaseUrl: request.egressBaseUrl, egressScope: request.egressScope, delegatedModelPort: request.delegatedModelPort,
      foremanMailbox: request.foremanMailbox, projectSources: request.projectSources,
      materialFiles: request.materialFiles, platformContractRoot: request.platformContractRoot, operatorMailbox: request.operatorMailbox,
      trustedForeman: request.trustedForeman, operatorHarnessAccess: request.operatorHarnessAccess, foremanWorkspace: request.foremanWorkspace, foremanHome: request.foremanHome, operatorSandboxGrant: request.operatorSandboxGrant, operatorSandboxMounts: request.operatorSandboxMounts, machineWorkspace: request.machineWorkspace,
      ...(request.objectiveWorkerMcp && { objectiveWorkerMailbox: request.objectiveWorkerMcp.root }),
    });
    const process = await Promise.resolve().then(launch).catch(error => { perception?.close(); throw error; });
    const session = new AcpSession(process, this.definition, request.objectiveWorkerMcp, perception);
    try {
      const startup = session.initialize(request, nativeModel, this.definition);
      await (signal ? waitForHarness(startup, signal) : startup);
      return session;
    } catch (error) {
      await session.close();
      throw error;
    }
  }
}

export function acpSpawnForRoot(root?: string): AcpSpawn {
  return root ? (argv, options) => defaultAcpSpawn(argv, options, root) : defaultAcpSpawn;
}

export async function defaultAcpSpawn(argv: string[], options: Parameters<AcpSpawn>[1], factoryRoot?: string): Promise<AcpProcess> {
  const definition = officialHarness(options.runtimeId ?? "");
  if (!definition) throw new Error("Harness 未配置");
  if (!getActivePlatformSettings().acp.enabled[definition.id]) throw new Error(definition.displayName + " 尚未启用");
  if (!options.containerImage) {
    const host = hostHarness(definition);
    const root = await ensureHarnessAdapter(definition, factoryRoot, host);
    const env: Record<string, string> = { ...options.env, ...host.bindings };
    const configHome = definition.id === "codex" ? "CODEX_HOME" : definition.id === "claude-code" ? "CLAUDE_CONFIG_DIR" : undefined;
    if (configHome && !options.egressBaseUrl && process.env[configHome]) env[configHome] ??= process.env[configHome]!;
    env.PATH = [dirname(process.execPath), ...(root ? [join(root, "node_modules", ".bin")] : []), process.env.PATH].filter(Boolean).join(delimiter);
    if (definition.id === "zcode") {
      if (root) env.ZCODE_BIN ??= join(root, "glm/zcode.cjs");
      if (env.ZCODE_BIN && /\.[cm]?js$/i.test(env.ZCODE_BIN)) Object.assign(env, zcodeBackendEnv());
    }
    if (!root) {
      if (!host.adapter) throw new Error("本机 ACP 程序不存在");
      return spawnOfficialProcess([host.adapter, ...argv.slice(1)], { ...options, env });
    }
    const launch = managedAcpCommand(root, definition, env, argv.slice(1), options.cwd);
    if (!host.cli) {
      const program = managedWindowsExecutable(root, definition.id);
      if (program && definition.id === "codex") env.CODEX_PATH = program;
      if (program && definition.id === "claude-code") env.CLAUDE_CODE_EXECUTABLE = program;
    }
    if (definition.id === "pi") env.PI_ACP_PI_PACKAGE_DIR ??= join(root, "node_modules", "@earendil-works/pi-coding-agent");
    return spawnOfficialProcess(argv, { ...options, env, localLaunch: launch });
  }
  return spawnOfficialProcess(argv, options);
}
