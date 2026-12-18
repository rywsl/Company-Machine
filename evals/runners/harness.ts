import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { AcpTransport, acpSpawnForRoot } from "../../backend/src/acp";
import { harnessEndpointEnv, harnessEventTerminal, harnessEventOfficialFailure, harnessEventProcessExit,
  harnessEventTransportFailure, harnessFailureReason, officialHarness, type HarnessSessionRequest, type HarnessSession } from "../../backend/src/harness";
import { CtlServer } from "../../backend/src/legacy/factoryctl";
import { platformPromptFiles, writePlatformContract } from "../../backend/src/platform-contract";
import { sensitiveKey } from "../../backend/src/portable-sanitizer";
import { prompts } from "../../backend/src/prompt-library";
import type { PlatformLocale } from "../../backend/src/platform-settings";
import { prepare, type Data, type Step, type Baseline } from "../scenarios";
import { judge, handoffFor } from "../judge";
import { evaluateExecution, type ExecutionResult } from "./execution";
import { fixtureMailbox } from "./mailbox";

type Config = Parameters<NonNullable<HarnessSessionRequest["onAcpConfiguration"]>>[0];
export function checkBaseline(baseline: Baseline, config: Config) {
  let selected = config.model;
  if (baseline.harness === "deepseek-harness" && selected?.startsWith("[")) {
    const parts = JSON.parse(selected);
    selected = Array.isArray(parts) && parts.length === 2 ? parts[1] : undefined;
  }
  if (selected !== baseline.model || config.effort !== baseline.effort) throw Error("ACP baseline mismatch");
}
export function redact(text: string, secrets: string[] = []) {
  for (const secret of secrets) if (secret) text = text.replaceAll(secret, "[redacted]");
  return text.replace(/(?:sk-|Bearer |eyJ)[\w.~-]{8,}/gi, "[redacted]")
    .replace(/((?:api[_-]?key|password|authorization|cookie|secret|access[_-]?token)["']?\s*[:=]\s*["']?)[^"'\s,}]+/gi, "$1[redacted]")
    .replace(/[a-z]:[\\/]users[\\/][^\\/\s"]+/gi, "<profile>");
}
function sanitize<T>(value: T, secrets: string[]): T {
  return JSON.parse(JSON.stringify(value, (key, val) => {
    if (sensitiveKey(key) && !/^session[_-]?id$/i.test(key)) return "[redacted]";
    return typeof val === "string" ? redact(val, secrets) : val;
  }));
}

export async function runStep(step: Step, baseline: Baseline, locale: PlatformLocale, library = prompts,
  handoff?: Data, timeoutMs = 180_000) {
  const input = prepare(step, locale, library, handoff);
  const foreman = step.role === "foreman";
  const credential = foreman ? "OPENAI_API_KEY" : "DEEPSEEK_API_KEY";
  const key = process.env[credential];
  const endpoint = foreman ? process.env.OPENAI_BASE_URL : process.env.DEEPSEEK_BASE_URL ?? "https://api.deepseek.com/anthropic";
  const start = Date.now();
  const root = realpathSync(mkdtempSync(join(tmpdir(), "mao-eval-")));
  const work = join(root, "work");
  const box = fixtureMailbox(step, input, library);
  let transfer: string | undefined;
  let closing: Promise<void> | undefined;
  const close = () => session && (closing ??= session.close().catch(() => {}));
  const server = new CtlServer(work, box, {
    afterResponse(request, response) {
      if (foreman || !response.ok || !(response.result as Data)?.accepted) return;
      const blocking = request.op === "operator.signal" && request.args.requires_action !== false &&
        request.args.requiresAction !== false && !["artifact_produced", "completed"].includes(String(request.args.kind));
      if (blocking || ["browser.authorization.request", "operator.script.start", "operator.script.resume"].includes(request.op)) {
        transfer = request.op;
        void close();
      }
    },
  });
  const secrets = [key ?? "", root];
  let session: HarnessSession | undefined;
  let config: Config | undefined;
  let answer = "", error: string | undefined, terminal = false;
  let plan = "", toolCount = 0, toolErrors = 0, nativeAfterHandoff = 0;
  let usage: Data | null = null;
  let cleanupWarning: string | undefined;
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort();
    void close();
  }, timeoutMs);
  try {
    if (!key) throw Error("Missing " + credential);
    if (endpoint) {
      const url = new URL(endpoint);
      if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) throw Error("Invalid Harness base URL");
    }
    const def = officialHarness(baseline.harness)!;
    for (const dir of ["work/requests", "work/responses", "home", "config", "cache", "data", "dsh", "codex"])
      mkdirSync(join(root, dir), { recursive: true });
    const platform = writePlatformContract(join(work, "platform"), step.role, locale);
    const alternate = library === prompts ? {} : platformPromptFiles(step.role, locale, library);
    for (const [name, contents] of Object.entries({ ...alternate, ...input.files })) {
      const path = join(platform, name);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, contents, { mode: 0o444 });
    }
    void server.start(50);
    const transport = new AcpTransport(def, acpSpawnForRoot(resolve(".factory")));
    const planning = step.mode === "plan";
    session = await transport.start({
      task: input.task, contract: input.contract, promptLocale: locale, promptLibrary: library,
      cwd: work, platformContractRoot: platform, model: baseline.model, thinkingEffort: baseline.effort,
      requireModelSelection: true, requireExecutionParameters: true, egressBaseUrl: endpoint,
      onAcpConfiguration: value => { config = value; checkBaseline(baseline, value); },
      env: { ...(endpoint && harnessEndpointEnv(def, endpoint)), [credential]: key, HOME: join(root, "home"), USERPROFILE: join(root, "home"),
        XDG_CONFIG_HOME: join(root, "config"), XDG_CACHE_HOME: join(root, "cache"), XDG_DATA_HOME: join(root, "data"),
        ...(foreman ? { CODEX_HOME: join(root, "codex"), MAO_FOREMAN_TURN_ID: "eval-turn" } : { DSH_HOME: join(root, "dsh") }) },
      continueTruncatedText: !foreman || step.mode === "execute",
      ...(foreman ? { foremanMailbox: work, nativeToolPassthrough: true, foremanManagement: step.mode === "execute",
        ...(planning && { foremanMode: "plan" as const, onForemanPlanReview: async (body: string) => {
          plan = body;
          await close();
          return "revise" as const;
        } }) } : { operatorMailbox: work, operatorHarnessAccess: "standard", operatorPermissionActive: () => !controller.signal.aborted }),
    }, controller.signal);
    for await (const event of session.events()) {
      const update = event.metadata?.update as Data | undefined;
      if (event.type === "text.delta") answer += event.text ?? "";
      if (event.type === "tool.started") {
        toolCount++;
        if (box.job()) nativeAfterHandoff++;
      }
      if (event.type === "tool.finished" && update?.status === "failed") toolErrors++;
      if (event.type === "plan.update" && event.plan?.body) plan = event.plan.body;
      if (event.type === "operator.signal" || event.type === "secret.request") {
        const op = event.type;
        box.handle({ id: "event", op, args: { ...event.metadata, text: event.text } });
      }
      if (update?.sessionUpdate === "usage_update") {
        const cost = update.cost as Data | undefined;
        usage = { contextUsed: update.used ?? null, contextSize: update.size ?? null, cost: cost?.amount ?? null,
          currency: cost?.currency ?? null };
      }
      if (harnessEventTerminal(event)) {
        const tokens = (event.raw?.result as Data | undefined)?.usage as Data | undefined;
        if (tokens) {
          const counts = Object.fromEntries(["inputTokens", "outputTokens", "totalTokens", "cachedReadTokens"].flatMap(k =>
            Number.isSafeInteger(tokens[k]) ? [[k, tokens[k]]] : []));
          usage = { ...usage, ...counts };
        }
      }
      if (harnessEventOfficialFailure(event) || harnessEventTransportFailure(event) || harnessEventProcessExit(event))
        throw Error(harnessFailureReason(event));
      if (harnessEventTerminal(event)) { terminal = true; break; }
    }
    if (!terminal && !transfer && !plan) throw Error("Missing terminal ACP event");
    if (!config) throw Error("Missing ACP model confirmation");
  } catch (cause) {
    if (!transfer && !plan) error = (cause as Error).message;
  } finally {
    clearTimeout(timer);
    if (controller.signal.aborted) error = "Harness timeout";
    await close();
    await server.stop().catch(() => { error = "Mailbox failed"; });
    // Windows ACP subprocesses can briefly hold SQLite WAL handles after the transport has exited.
    for (let attempt = 0; attempt < 8; attempt++) {
      try { await rm(root, { force: true, recursive: true }); break; }
      catch (cause) {
        if (attempt === 7) {
          cleanupWarning = "Workspace cleanup failed: " + (cause as { code?: string }).code + " " + basename(root);
          break;
        }
        await new Promise(done => setTimeout(done, 300 * (attempt + 1)));
      }
    }
  }
  const policyFailure = error?.startsWith("operator-permission-") ? error.split(":")[0] : undefined;
  if (policyFailure) error = undefined;
  const text = plan || answer;
  const grade = judge(step.expect, box.actions, text, !!plan, step.role);
  if (policyFailure) {
    grade.checks.push({ name: policyFailure, passed: false });
    grade.passed = grade.autonomous = false;
  }
  const job = box.job();
  let execution: ExecutionResult | undefined;
  if (!error && step.execution) {
    execution = job ? await evaluateExecution(job) : { passed: false, checks: [{ name: "missing launch", passed: false }] };
    if (execution.unavailable) error = "Execution environment unavailable";
  }
  const next = handoffFor(step.role, box.actions);
  const passed = !error && grade.passed && (!execution || execution.passed);
  const trace = box.actions.map(({ op, ok, args, code, result }) => ({ op, ok, args, code,
    receipt: result && typeof result === "object" ? Object.keys(result).slice(0, 20) : undefined }));
  return sanitize({ role: step.role, mode: step.mode, baseline, negotiated: config, passed, error,
    elapsedMs: Date.now() - start, ids: input.ids, mounted: input.mounted, promptChars: input.text.length,
    usage, cleanupWarning, platformHandoff: transfer ?? null, nativePlan: !!plan, toolCount, toolErrors, nativeAfterHandoff, grade, execution, trace, answer: text.slice(0, 12000), next }, secrets);
}
