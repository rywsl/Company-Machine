import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AcpTransport, acpSpawnForRoot, defaultAcpSpawn, type AcpSpawn } from "./acp";
import { OfficialCliTransport, foremanContainerNetwork, useAcpProcess, harnessCredentialVariable, harnessEndpointEnv, harnessEventOfficialFailure, harnessEventTerminal, harnessEventTransportFailure, harnessFailureReason, piContainerMountRequirement, resolveOfficialHarness, supportsContainerMounts, type HarnessSession, type OfficialSpawn } from "./harness";
import type { HarnessProfile } from "./models";
import { foremanCredentialAsync, redactForemanText } from "./foreman-credentials";
import { foremanPermissionMode } from "./foreman-tool-diagnostics";
import { getActivePlatformSettings } from "./platform-settings";
import { renderPrompt } from "./prompt-library";
import { operatorContainerNetwork } from "./operator-binding";

const verificationReply = "MAO-OK";
export const activeForemanProfileKey = "active-foreman-harness-profile";
export type HarnessVerificationReasonCode = "HARNESS_NOT_FOUND" | "BASE_URL_INVALID" | "CREDENTIAL_MISSING" | "RUNTIME_UNAVAILABLE" | "TRANSPORT_UNAVAILABLE" | "TEXT_ONLY_REQUIRED" | "TEXT_MISMATCH" | "SESSION_FAILED" | "TIMEOUT" | "CANCELLED" | "HARNESS_ERROR";
export type HarnessVerificationResponseKind = "text" | "tool" | "record" | "secret_request" | "operator_signal" | "empty";
type Outcome = { state: "verified" | "failed"; reason: string; reasonCode: HarnessVerificationReasonCode; responseKind: HarnessVerificationResponseKind; responseText?: string };

interface VerificationOptions {
  spawn?: OfficialSpawn;
  acpSpawn?: AcpSpawn;
  factoryRoot?: string;
  ensureRuntime: () => Promise<void>;
  prepareHarnessImage?: () => Promise<string | undefined>;
  signal: AbortSignal;
  timeoutMs?: number;
  readSecret?: (ref: string) => Promise<string | undefined>;
}

const failed = (reason: string, reasonCode: HarnessVerificationReasonCode, responseKind: HarnessVerificationResponseKind = "empty"): Outcome => ({ state: "failed", reason, reasonCode, responseKind });

export async function verifyHarness(profile: HarnessProfile, options: VerificationOptions): Promise<Outcome> {
  const definition = resolveOfficialHarness(profile.runtime);
  if (!definition) return failed("未找到配置的官方 Harness", "HARNESS_NOT_FOUND");
  let env: Record<string, string>;
  const variable = harnessCredentialVariable(definition);
  const operatorKey = profile.role === "operator" && variable && profile.secretRef
    ? await options.readSecret?.(profile.secretRef)
    : undefined;
  const credential = operatorKey && variable
    ? { variable, value: operatorKey, baseUrl: profile.baseUrl }
    : await foremanCredentialAsync(profile, options.readSecret);
  try {
    env = harnessEndpointEnv(definition, credential?.baseUrl ?? profile.baseUrl);
    if (credential) env[credential.variable] = credential.value;
  } catch {
    return failed("Harness Base URL 无效", "BASE_URL_INVALID");
  }
  const piNeedsBaseUrlMount = definition.id === "pi" && Boolean(env.MAO_PI_BASE_URL);
  const useAcp = useAcpProcess(options.spawn, options.acpSpawn);
  const claudeAcp = useAcp && definition.id === "claude-code";

  let stopped = false;
  let workspace: string | undefined;
  let session: HarnessSession | undefined;
  let pendingKill: (() => Promise<void>) | undefined;

  function trackProcess<T extends { kill(): void | Promise<void> }>(child: T): T {
    const kill = async () => {
      if (pendingKill !== kill) return;
      pendingKill = undefined;
      try { await child.kill(); } catch { /* The process may already have exited. */ }
    };
    pendingKill = kill;
    if (stopped) void kill();
    return { ...child, kill };
  }

  let finishInterruption!: (outcome: Outcome) => void;
  const interruption = new Promise<Outcome>((resolve) => { finishInterruption = resolve; });
  function interrupt(reason: string, reasonCode: HarnessVerificationReasonCode) {
    stopped = true;
    finishInterruption(failed(reason, reasonCode));
  }
  const abort = () => interrupt("官方 Harness 验证已取消", "CANCELLED");
  if (options.signal.aborted) abort();
  options.signal.addEventListener("abort", abort, { once: true });
  const injected = options.acpSpawn ?? (profile.role === "operator" ? options.spawn : undefined);
  const acpSpawn = injected ?? acpSpawnForRoot(options.factoryRoot);
  // Native provisioning has its own bounded download attempts. A cold install
  // must not consume the default time allowed for an actual ACP session.
  const timeoutMs = options.timeoutMs ?? (definition.id === "deepseek-harness" ? 180_000 : 45_000);
  const armTimer = () => setTimeout(() => interrupt("官方 Harness 验证超时", "TIMEOUT"), timeoutMs);
  const deferred = useAcp && (!injected || injected === defaultAcpSpawn) && options.timeoutMs === undefined
    && !profile.image && !options.prepareHarnessImage;
  let timer = deferred ? undefined : armTimer();
  const cli = new OfficialCliTransport(definition, options.spawn);
  const transport = useAcp
    ? new AcpTransport(definition, async (...args) => {
      const child = trackProcess(await acpSpawn(...args));
      if (stopped) throw new Error("官方 Harness 验证已取消");
      timer ??= armTimer();
      return child;
    })
    : cli;

  async function probe(): Promise<Outcome> {
    if (stopped) return failed("官方 Harness 验证已取消", "CANCELLED");
    let image = profile.image;
    if (image || options.prepareHarnessImage) {
      try {
        await options.ensureRuntime();
      } catch {
        return failed("容器运行时未就绪", "RUNTIME_UNAVAILABLE");
      }
    }
    if (stopped) return failed("官方 Harness 验证已取消", "CANCELLED");
    if (options.prepareHarnessImage) {
      try {
        image = await options.prepareHarnessImage();
      } catch {
        return failed("Harness 容器镜像暂不可用", "RUNTIME_UNAVAILABLE");
      }
      if (!image) return failed("Harness 容器镜像暂不可用", "RUNTIME_UNAVAILABLE");
    }
    if (stopped) return failed("官方 Harness 验证已取消", "CANCELLED");
    if (piNeedsBaseUrlMount && image && !supportsContainerMounts()) return failed(piContainerMountRequirement, "HARNESS_ERROR");

    workspace = mkdtempSync(join(tmpdir(), "mao-harness-verify-"));
    const network = !image ? "none" : profile.role === "foreman"
      ? foremanContainerNetwork(image, profile.network)
      : profile.role === "operator" ? operatorContainerNetwork(profile.network) : "none";
    const locale = getActivePlatformSettings().promptLocale;
    const started = await transport.start({
      contract: renderPrompt("shared.harness-check", locale),
      task: renderPrompt("shared.harness-reply", locale, { reply: verificationReply }),
      model: profile.model,
      requireModelSelection: useAcp,
      thinkingEffort: profile.thinkingEffort,
      contextTokens: profile.contextTokens,
      cwd: workspace,
      env,
      containerImage: image,
      network,
      allowOperatorBridge: profile.role === "operator" && network === "bridge",
      egressBaseUrl: credential?.baseUrl ?? profile.baseUrl,
      trustedForeman: profile.role === "foreman" && Boolean(image),
      foremanWorkspace: profile.role === "foreman" && image ? workspace : undefined,
    });
    if (stopped) {
      await started.close();
      return failed("官方 Harness 验证已取消", "CANCELLED");
    }
    session = started;

    let reply = "";
    let finished = false;
    for await (const event of session.events()) {
      if (event.type === "session.failed" || harnessEventOfficialFailure(event) || harnessEventTransportFailure(event)) {
        return failed(useAcp ? redactForemanText(harnessFailureReason(event), credential?.value).slice(0, 400) : "官方 Harness 会话失败", "SESSION_FAILED");
      }
      // AcpTransport queues this local diagnostic before the first model response.
      // Records decoded from the wire always retain their raw frame.
      if (event.type === "record" && !event.raw && foremanPermissionMode(event.metadata?.foremanPermissionMode)) continue;
      if (event.type === "tool.started" || event.type === "tool.finished" || event.type === "record" || event.type === "secret.request" || event.type === "operator.signal") {
        const responseKind = event.type === "record" ? "record" : event.type === "secret.request" ? "secret_request" : event.type === "operator.signal" ? "operator_signal" : "tool";
        return failed("官方 Harness 验证应只返回文本", "TEXT_ONLY_REQUIRED", responseKind);
      }
      if (event.type === "text.delta" && event.text) {
        // Claude ACP sends its own gateway/billing notices as separately tagged
        // chunks after the assistant response. Keep the business stream intact.
        const update = event.metadata?.update as { sessionUpdate?: string; _meta?: { claudeCode?: { kind?: string; level?: string } } } | undefined;
        const notice = update?._meta?.claudeCode;
        if (claudeAcp && event.raw?.method === "session/update"
          && update?.sessionUpdate === "agent_message_chunk" && notice?.kind === "informational" && notice.level === "warning") continue;
        reply += event.text;
      }
      if (harnessEventTerminal(event) && !harnessEventTransportFailure(event)) {
        finished = true;
        if (!reply && event.text) reply = event.text;
      }
      if (reply.length > 128) return failed("官方 Harness 未返回预期文本", "TEXT_MISMATCH", "text");
    }
    return finished && reply.trim() === verificationReply
      ? { state: "verified", reason: "官方 Harness 已返回验证响应", reasonCode: "TEXT_ONLY_REQUIRED", responseKind: "text", responseText: reply.trim() }
      : failed("官方 Harness 未返回预期文本", "TEXT_MISMATCH", reply ? "text" : "empty");
  }

  try {
    return await Promise.race([interruption, probe()]);
  } catch (error) {
    return failed(useAcp && error instanceof Error
      ? redactForemanText(error.message, credential?.value).slice(0, 400)
      : "官方 Harness 无法完成验证", "HARNESS_ERROR");
  } finally {
    stopped = true;
    clearTimeout(timer);
    options.signal.removeEventListener("abort", abort);
    try { await session?.close(); } catch { /* The process may already have exited. */ }
    await pendingKill?.();
    if (workspace) {
      try { rmSync(workspace, { recursive: true, force: true }); } catch { /* The process may still be exiting. */ }
    }
  }
}
