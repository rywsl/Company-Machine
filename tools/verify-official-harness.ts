import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { harnessEndpointEnv, officialAcpExecutable, officialHarnesses, OfficialCliTransport, resolveHarnessExecutable, spawnOfficialProcess, type HarnessDefinition } from "../backend/src/harness";
import { createApp } from "../backend/src/server";

type ProbeState = "verified" | "missing_credentials" | "unavailable" | "failed";
type ProbeResult = {
  runtime: string;
  executable: string;
  version?: string;
  acp?: ProbeState;
  cli?: ProbeState;
  acp_prompt?: "verified" | "failed";
  cli_prompt?: "verified" | "failed";
  acp_record?: "verified" | "missing" | "failed";
  cli_record?: "verified" | "missing" | "failed";
  acp_error?: string;
  cli_error?: string;
  prompt?: "verified" | "failed";
  record?: "verified" | "missing" | "failed";
  foreman?: "verified" | "failed" | "missing_credentials" | "unavailable";
  foreman_error?: string;
  error?: string;
};

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const witnessText = "MAO-OK";
const witnessRecord = { type: "mao.record", record_type: "material", kind: "verification", summary: "官方 Harness 真实验证产物", files: [] };

function requestedFlag(args: string[], name: string): string | undefined {
  const index = args.indexOf(name);
  if (index === -1) return undefined;
  const value = args[index + 1];
  if (!value || value.startsWith("--")) throw new Error(`${name} requires a value`);
  return value;
}

function requestedRuntime(args: string[]): string | undefined { return requestedFlag(args, "--runtime")?.toLowerCase(); }
function hasFlag(args: string[], name: string): boolean { return args.includes(name); }
function requestedTransports(args: string[], definition: HarnessDefinition): Array<"acp" | "cli"> {
  const explicit: Array<"acp" | "cli"> = [];
  if (hasFlag(args, "--acp-witness")) explicit.push("acp");
  if (hasFlag(args, "--cli-witness")) explicit.push("cli");
  if (explicit.length) return explicit;
  return [definition.transportPreference === "acp" ? "acp" : "cli"];
}
function requestedForemanWitness(args: string[]): boolean { return hasFlag(args, "--foreman-witness"); }
function missingCredential(text: string): boolean { return /(api[ _-]?key|credential|unauthori[sz]ed|authentication|auth[_ -]?required|not authenticated|login[_ -]?required|401|403|forbidden|missing.*(key|token|credential))/i.test(text); }

function antigravityProviderEnv(definition: HarnessDefinition): Record<string, string> {
  if (definition.id !== "antigravity-cli") return {};
  const baseUrl = process.env.GOOGLE_GEMINI_BASE_URL ?? process.env.MAO_FOREMAN_ANTIGRAVITY_BASE_URL ?? "";
  const apiKey = process.env.GEMINI_API_KEY ?? process.env.MAO_FOREMAN_ANTIGRAVITY_API_KEY ?? "";
  return baseUrl && apiKey ? { GOOGLE_GEMINI_BASE_URL: baseUrl, GEMINI_API_KEY: apiKey } : {};
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try { return await Promise.race([promise, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(message)), timeoutMs); })]); }
  finally { clearTimeout(timer); }
}

async function probeVersion(executable: string): Promise<string> {
  const process = Bun.spawn([executable, "--version"], { stdout: "pipe", stderr: "pipe" });
  const output = await new Response(process.stdout).text();
  const exitCode = await process.exited;
  if (exitCode !== 0) throw new Error("official version command failed");
  const version = output.trim().split(/\r?\n/, 1)[0];
  if (!version) throw new Error("official version command returned no text");
  return version.slice(0, 200);
}

class LineReader {
  private readonly reader: ReadableStreamDefaultReader<Uint8Array>;
  private buffer = "";
  constructor(stream: ReadableStream<Uint8Array>) { this.reader = stream.getReader(); }
  async next(timeoutMs = 30_000): Promise<string> { return withTimeout(this.read(), timeoutMs, "official ACP timed out waiting for a response"); }
  private async read(): Promise<string> {
    while (true) {
      const newline = this.buffer.indexOf("\n");
      if (newline !== -1) {
        const line = this.buffer.slice(0, newline).replace(/\r$/, "");
        this.buffer = this.buffer.slice(newline + 1);
        return line;
      }
      const next = await this.reader.read();
      if (next.done) throw new Error("official ACP closed before response");
      this.buffer += decoder.decode(next.value, { stream: true });
    }
  }
}

async function probeAcp(definition: HarnessDefinition, witness: boolean, recordWitness: boolean): Promise<{ state: ProbeState; prompt?: "verified" | "failed"; record?: "verified" | "missing" | "failed"; error?: string }> {
  const deepseekEnv = definition.id === "deepseek-harness" ? {
    ...(process.env.MAO_FOREMAN_DEEPSEEK_BASE_URL ? { DEEPSEEK_BASE_URL: process.env.MAO_FOREMAN_DEEPSEEK_BASE_URL } : {}),
    ...(process.env.MAO_FOREMAN_DEEPSEEK_API_KEY ? { DEEPSEEK_API_KEY: process.env.MAO_FOREMAN_DEEPSEEK_API_KEY } : {}),
  } : {};
  const providerEnv = { ...deepseekEnv, ...antigravityProviderEnv(definition) };
  if (definition.id === "antigravity-cli" && (!providerEnv.GOOGLE_GEMINI_BASE_URL || !providerEnv.GEMINI_API_KEY)) {
    return { state: "missing_credentials", error: "official Harness credentials are unavailable" };
  }
  const command = officialAcpExecutable(definition);
  const childProcess = (definition.id === "deepseek-harness" || definition.id === "antigravity-cli") && Object.keys(providerEnv).length
    ? await spawnOfficialProcess(command, { cwd: process.cwd(), env: providerEnv, stdin: "pipe", stdout: "pipe" })
    : Bun.spawn(command, { stdin: "pipe", stdout: "pipe", stderr: "pipe" });
  const workspace = mkdtempSync(join(tmpdir(), "mao-official-harness-"));
  const reader = new LineReader(childProcess.stdout);
  const readNext = () => reader.next(definition.id === "deepseek-harness" ? 120_000 : 30_000);
  const stdin = childProcess.stdin;
  const write = async (message: Record<string, unknown>) => {
    if (!stdin) throw new Error("official ACP stdin is unavailable");
    return stdin.write(encoder.encode(JSON.stringify(message) + "\n"));
  };
  const response = async (id: number, method: string, params: Record<string, unknown>) => {
    await write({ jsonrpc: "2.0", id, method, params });
    while (true) {
      const message = JSON.parse(await readNext()) as Record<string, unknown>;
      if (message.id === id && !message.method) {
        if (message.error) {
          const error = message.error && typeof message.error === "object" ? message.error as Record<string, unknown> : {};
          throw new Error(`ACP ${method} failed: ${typeof error.message === "string" ? error.message : "unknown error"}`);
        }
        return message.result as Record<string, unknown> | undefined;
      }
    }
  };
  try {
    const initialized = await response(1, "initialize", { protocolVersion: 1, clientInfo: { name: "machine-agent-org-live-probe", version: "1" }, clientCapabilities: {} });
    if (initialized?.protocolVersion !== 1) throw new Error("official ACP protocol negotiation failed");
    const created = await response(2, "session/new", { cwd: workspace, mcpServers: [] });
    const sessionId = created?.sessionId;
    if (typeof sessionId !== "string" || !sessionId) throw new Error("official ACP did not return a session id");
    if (!witness) return { state: "verified" };
    const prompt = `Reply with exactly ${witnessText}.${recordWitness ? ` Then emit this JSONL record exactly: ${JSON.stringify(witnessRecord)}` : ""}`;
    await write({ jsonrpc: "2.0", id: 3, method: "session/prompt", params: { sessionId, prompt: [{ type: "text", text: prompt }] } });
    let reply = "";
    let foundRecord = false;
    while (true) {
      const message = JSON.parse(await readNext()) as Record<string, unknown>;
      if (message.id === 3 && !message.method) {
        const result = message.result as Record<string, unknown> | undefined;
        if (result?.stopReason !== "end_turn") throw new Error(`official ACP prompt stop reason: ${String(result?.stopReason ?? "missing")} ${JSON.stringify(message).slice(0, 1_200)}`);
        if (!reply.includes(witnessText)) throw new Error("official ACP did not return the witness text");
        return { state: "verified" as const, prompt: "verified" as const, record: recordWitness ? (foundRecord ? "verified" as const : "missing" as const) : undefined };
      }
      const method = typeof message.method === "string" ? message.method : "";
      const params = message.params && typeof message.params === "object" ? message.params as Record<string, unknown> : {};
      if (method === "mao.record" || params.type === "mao.record" || params.record_type === "material" || JSON.stringify(message).includes('"type":"mao.record"')) foundRecord = true;
      const update = params.update && typeof params.update === "object" ? params.update as Record<string, unknown> : params;
      const content = update.content && typeof update.content === "object" ? update.content as Record<string, unknown> : {};
      const text = [params.text, params.delta, update.text, content.text].find((value): value is string => typeof value === "string");
      if (text) {
        reply += text;
        if (text.includes('"type":"mao.record"')) foundRecord = true;
      }
    }
  } catch (error) {
    const message = `${error instanceof Error ? error.message : String(error)}`;
    return missingCredential(message) ? { state: "missing_credentials", error: "official Harness credentials are unavailable" } : { state: "failed", error: message.slice(0, 200) };
  } finally {
    rmSync(workspace, { recursive: true, force: true });
    try { await childProcess.kill(); } catch { /* already exited */ }
    await childProcess.exited?.catch(() => -1);
  }
}

async function probeCli(definition: HarnessDefinition, witness: boolean, recordWitness: boolean, model?: string): Promise<{ state: ProbeState; prompt?: "verified" | "failed"; record?: "verified" | "missing" | "failed"; error?: string }> {
  if (!witness) return { state: "verified" };
  const prompt = `Reply with exactly ${witnessText}.${recordWitness ? ` Then emit this JSONL record exactly: ${JSON.stringify(witnessRecord)}` : ""}`;
  const configuredEnv = definition.id === "kimi-code" ? {
    ...harnessEndpointEnv(definition, process.env.MAO_FOREMAN_KIMI_BASE_URL ?? process.env.KIMI_CODE_BASE_URL ?? process.env.KIMI_BASE_URL ?? ""),
    ...(process.env.MAO_FOREMAN_KIMI_API_KEY || process.env.KIMI_API_KEY ? { KIMI_API_KEY: process.env.MAO_FOREMAN_KIMI_API_KEY ?? process.env.KIMI_API_KEY } : {}),
    ...(process.env.KIMI_CODE_HOME ? { KIMI_CODE_HOME: process.env.KIMI_CODE_HOME } : {}),
  } : antigravityProviderEnv(definition);
  if (definition.id === "antigravity-cli" && (!configuredEnv.GOOGLE_GEMINI_BASE_URL || !configuredEnv.GEMINI_API_KEY)) {
    return { state: "missing_credentials", error: "official Harness credentials are unavailable" };
  }
  let child: Awaited<ReturnType<typeof spawnOfficialProcess>> | undefined;
  let session: Awaited<ReturnType<OfficialCliTransport["start"]>> | undefined;
  try {
    const run = async () => {
      const transport = new OfficialCliTransport(definition, async (argv, options) => {
        child = await spawnOfficialProcess(argv, { ...options, env: configuredEnv });
        return child;
      });
      const requestModel = model ?? (definition.id === "kimi-code" ? "kimi-code/k3" : "default");
      session = await transport.start({ task: prompt, contract: "This is a live official Harness probe.", model: requestModel, cwd: process.cwd(), env: configuredEnv });
      let reply = "";
      let hasRecord = false;
      let terminal = false;
      for await (const event of session.events()) {
        if (event.type === "text.delta" || event.type === "session.finished") reply += event.text ?? "";
        if (event.type === "record") hasRecord = true;
        if (event.type === "session.failed") {
          const diagnostic = typeof event.metadata?.stderr === "string" ? event.metadata.stderr : "";
          if (missingCredential(diagnostic)) return { state: "missing_credentials" as const, error: "official Harness credentials are unavailable" };
          return { state: "failed" as const, error: diagnostic ? `official CLI failed: ${diagnostic.slice(-1_000)}` : "official CLI failed" };
        }
        if (event.type === "session.finished") { terminal = true; break; }
      }
      // Some official CLI modes emit a complete assistant record and close
      // stdout without a separate terminal JSONL record. A successful reply
      // is the terminal witness for that documented mode.
      if (!terminal && !reply.includes(witnessText)) return { state: "unavailable" as const, error: "official CLI ended without a terminal event" };
      if (!reply.includes(witnessText)) return { state: "failed" as const, prompt: "failed" as const, record: recordWitness ? "missing" as const : undefined, error: "official CLI did not return the witness text" };
      return { state: "verified" as const, prompt: "verified" as const, record: recordWitness ? (hasRecord ? "verified" as const : "missing" as const) : undefined };
    };
    return await withTimeout(run(), 45_000, "official Harness witness timed out");
  } catch (error) {
    const message = (error instanceof Error ? error.message : "official CLI probe failed").slice(0, 200);
    return { state: message.includes("timed out") ? "unavailable" : "failed", error: message };
  } finally {
    try { await session?.close(); } catch { /* already exited */ }
    try { await child?.kill(); } catch { /* already exited */ }
  }
}

async function foremanWitness(definition: HarnessDefinition, model?: string): Promise<{ state: "verified" | "failed" | "missing_credentials" | "unavailable"; error?: string }> {
  const baseUrl = definition.id === "kimi-code"
    ? process.env.MAO_FOREMAN_KIMI_BASE_URL ?? ""
    : definition.id === "deepseek-harness" ? process.env.MAO_FOREMAN_DEEPSEEK_BASE_URL ?? "" : "";
  const selectedModel = model ?? (definition.id === "kimi-code" ? "kimi-code/k3" : "deepseek-official::deepseek-flash");
  const app = createApp({ dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false });
  try {
    app.store.saveHarnessProfile({ runtime: definition.id, role: "foreman", baseUrl, model: selectedModel, mode: "session", executionMode: "native_host", sessionTimeoutSeconds: 180 });
    const queued = app.store.queueForemanMessage("official-foreman-witness", "Reply with exactly MAO-OK. Do not use tools.");
    await app.foreman.dispatch(queued.id);
    const envelope = app.store.getForemanMessage(queued.id);
    const reply = app.store.listTalkMessages().find((message) => message.role === "foreman" && message.metadata.inbox_id === queued.id)?.body ?? "";
    if (envelope?.status === "done" && reply.includes(witnessText)) return { state: "verified" };
    const reason = envelope?.businessReason ?? envelope?.status ?? "foreman witness did not complete";
    return missingCredential(reason) ? { state: "missing_credentials", error: "official Harness credentials are unavailable" } : { state: "failed", error: reason.slice(0, 240) };
  } catch (error) {
    const message = (error instanceof Error ? error.message : String(error)).slice(0, 240);
    return missingCredential(message) ? { state: "missing_credentials", error: "official Harness credentials are unavailable" } : { state: "unavailable", error: message };
  } finally {
    await app.foreman.close();
    app.stop();
  }
}

async function probe(definition: HarnessDefinition, witness: boolean, recordWitness: boolean, model: string | undefined, transports: Array<"acp" | "cli">, runForemanWitness: boolean): Promise<ProbeResult | undefined> {
  const executable = Bun.which(resolveHarnessExecutable(definition));
  if (!executable) return undefined;
  const result: ProbeResult = { runtime: definition.id, executable };
  try {
    result.version = await probeVersion(executable);
    for (const transport of transports) {
      const witnessResult = transport === "acp"
        ? await probeAcp(definition, witness, recordWitness)
        : await probeCli(definition, witness, recordWitness, model);
      result[transport] = witnessResult.state;
      result[`${transport}_prompt`] = witnessResult.prompt;
      result[`${transport}_record`] = witnessResult.record;
      result[`${transport}_error`] = witnessResult.error;
      if (!result.error && witnessResult.error) result.error = witnessResult.error;
    }
    // Retain the original compact fields for callers that only inspect the
    // declared transport. New fields above make ACP and CLI witnesses
    // independently auditable when both are requested.
    const declared = definition.transportPreference;
    result.prompt = result[`${declared}_prompt`];
    result.record = result[`${declared}_record`];
    if (runForemanWitness) {
      const foreman = await foremanWitness(definition, model);
      result.foreman = foreman.state;
      result.foreman_error = foreman.error;
    }
  } catch (error) {
    result.error = error instanceof Error ? error.message : "official Harness probe failed";
    for (const transport of transports) result[transport] = "failed";
  }
  return result;
}

const args = Bun.argv.slice(2);
const runtime = requestedRuntime(args);
const foremanWitnessRequested = requestedForemanWitness(args);
const witness = hasFlag(args, "--prompt-witness") || hasFlag(args, "--record-witness") || hasFlag(args, "--acp-witness") || hasFlag(args, "--cli-witness") || foremanWitnessRequested;
const recordWitness = hasFlag(args, "--record-witness");
const model = requestedFlag(args, "--model");
const definitions = officialHarnesses().filter((definition) => !runtime || definition.id === runtime);
if (!definitions.length) throw new Error(`unknown official Harness: ${runtime}`);
const results = (await Promise.all(definitions.map((definition) => probe(definition, witness, recordWitness, model, requestedTransports(args, definition), foremanWitnessRequested)))).filter((result): result is ProbeResult => Boolean(result));
for (const result of results) console.log(JSON.stringify(result));
if (!results.length) throw new Error("no requested official Harness executable was found");
if (results.some((result) => [result.acp, result.cli].some((state) => state === "failed"))) process.exitCode = 1;
if (recordWitness && results.some((result) => [result.acp_record, result.cli_record].some((state) => state === "missing" || state === "failed"))) process.exitCode = 1;
if (foremanWitnessRequested && results.some((result) => result.foreman !== "verified")) process.exitCode = 1;
