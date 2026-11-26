import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AcpTransport, defaultAcpSpawn, withAcpFallback, type AcpSpawn } from "./acp";
import { OfficialCliTransport, requireDeclaredTransport, harnessAcpAvailable, harnessCredentialVariable, harnessEndpointEnv, harnessFailureReason, piContainerMountRequirement, resolveOfficialHarness, supportsLocalProjectMounts, type HarnessSession, type OfficialSpawn } from "./harness";
import type { HarnessProfile } from "./models";
import { foremanCredentialAsync, redactForemanText } from "./foreman-credentials";
import { zcodeNativeRequirement } from "./zcode-harness";

const verificationReply = "MAO-OK";
type Outcome = { state: "verified" | "failed"; reason: string };

interface VerificationOptions {
  spawn?: OfficialSpawn;
  acpSpawn?: AcpSpawn;
  ensureRuntime: () => Promise<void>;
  signal: AbortSignal;
  timeoutMs?: number;
  readSecret?: (ref: string) => Promise<string | undefined>;
}

const failed = (reason: string): Outcome => ({ state: "failed", reason });

export async function verifyHarness(profile: HarnessProfile, options: VerificationOptions): Promise<Outcome> {
  const definition = resolveOfficialHarness(profile.runtime);
  if (!definition) return failed("未找到配置的官方 Harness");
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
    return failed("Harness Base URL 无效");
  }
  if (definition.id === "pi" && env.MAO_PI_BASE_URL && profile.image && !supportsLocalProjectMounts()) return failed(piContainerMountRequirement);
  if (definition.id === "zcode" && profile.image) return failed(zcodeNativeRequirement);
  const acpAvailable = harnessAcpAvailable(definition, profile.image, Boolean(options.acpSpawn));
  let useAcp: boolean;
  try {
    useAcp = requireDeclaredTransport(definition, acpAvailable) === "acp";
  } catch (error) {
    return failed(error instanceof Error ? error.message : "官方 Harness 传输不可用");
  }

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
  function interrupt(reason: string) {
    stopped = true;
    finishInterruption(failed(reason));
  }
  const abort = () => interrupt("官方 Harness 验证已取消");
  if (options.signal.aborted) abort();
  options.signal.addEventListener("abort", abort, { once: true });
  const timer = setTimeout(() => interrupt("官方 Harness 验证超时"), options.timeoutMs ?? (definition.id === "deepseek-harness" ? 180_000 : 45_000));
  const acpSpawn = options.acpSpawn ?? (profile.role === "operator" ? options.spawn : undefined) ?? defaultAcpSpawn;
  const cli = new OfficialCliTransport(definition, options.spawn);
  const transport = useAcp
    ? withAcpFallback(new AcpTransport(definition, async (...args) => trackProcess(await acpSpawn(...args))), cli)
    : cli;

  async function probe(): Promise<Outcome> {
    if (stopped) return failed("官方 Harness 验证已取消");
    if (profile.image) {
      try {
        await options.ensureRuntime();
      } catch {
        return failed("容器运行时未就绪");
      }
    }
    if (stopped) return failed("官方 Harness 验证已取消");

    workspace = mkdtempSync(join(tmpdir(), "mao-harness-verify-"));
    const started = await transport.start({
      contract: "This is a text-only connectivity check. Do not use tools, files, or project resources.",
      task: `Reply with exactly ${verificationReply}.`,
      model: profile.model,
      requireModelSelection: useAcp,
      thinkingEffort: profile.thinkingEffort,
      contextTokens: profile.contextTokens,
      maxTurns: profile.maxTurns,
      sessionBudgetUsd: profile.sessionBudgetUsd,
      cwd: workspace,
      env,
      containerImage: profile.image,
      network: profile.role === "foreman" && profile.image
        ? (profile.network === "none" ? "none" : "bridge")
        : profile.network === "egress" ? "egress" : "none",
      egressBaseUrl: credential?.baseUrl ?? profile.baseUrl,
      trustedForeman: profile.role === "foreman" && Boolean(profile.image),
      foremanWorkspace: profile.role === "foreman" && profile.image ? workspace : undefined,
    });
    if (stopped) {
      await started.close();
      return failed("官方 Harness 验证已取消");
    }
    session = started;

    let reply = "";
    let finished = false;
    for await (const event of session.events()) {
      if (event.type === "session.failed") {
        return failed(useAcp ? redactForemanText(harnessFailureReason(event), credential?.value).slice(0, 400) : "官方 Harness 会话失败");
      }
      if (event.type === "tool.started" || event.type === "tool.finished" || event.type === "record" || event.type === "secret.request" || event.type === "operator.signal") {
        return failed("官方 Harness 验证应只返回文本");
      }
      if (event.type === "text.delta" && event.text) reply += event.text;
      if (event.type === "session.finished") {
        finished = true;
        if (!reply && event.text) reply = event.text;
      }
      if (reply.length > 128) return failed("官方 Harness 未返回预期文本");
    }
    return finished && reply.trim() === verificationReply
      ? { state: "verified", reason: "官方 Harness 已返回验证响应" }
      : failed("官方 Harness 未返回预期文本");
  }

  try {
    return await Promise.race([interruption, probe()]);
  } catch (error) {
    return failed(useAcp && error instanceof Error
      ? redactForemanText(error.message, credential?.value).slice(0, 400)
      : "官方 Harness 无法完成验证");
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
