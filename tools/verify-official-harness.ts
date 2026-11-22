import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decodeOfficialLine, officialCliInvocation, officialHarnesses, type HarnessDefinition, type HarnessEvent } from "../backend/src/harness";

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
function missingCredential(text: string): boolean { return /(api[ _-]?key|credential|unauthori[sz]ed|authentication|not authenticated|login required|401|403|forbidden|missing.*(key|token|credential))/i.test(text); }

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

async function readProcessText(process: { stdout: ReadableStream<Uint8Array>; stderr?: ReadableStream<Uint8Array>; exited: Promise<number> }, timeoutMs: number) {
  return withTimeout(Promise.all([
    new Response(process.stdout).text(), process.stderr ? new Response(process.stderr).text() : Promise.resolve(""), process.exited,
  ]).then(([stdout, stderr, exitCode]) => ({ stdout, stderr, exitCode, diagnostics: `${stdout}\n${stderr}`.slice(-16_384) })), timeoutMs, "official Harness witness timed out");
}

function acpArgs(definition: HarnessDefinition): string[] { return definition.id === "kimi-code" ? ["acp"] : []; }

async function probeAcp(definition: HarnessDefinition, executable: string, witness: boolean, recordWitness: boolean): Promise<{ state: ProbeState; prompt?: "verified" | "failed"; record?: "verified" | "missing" | "failed"; error?: string }> {
  const process = Bun.spawn([executable, ...acpArgs(definition)], { stdin: "pipe", stdout: "pipe", stderr: "pipe" });
  const workspace = mkdtempSync(join(tmpdir(), "mao-official-harness-"));
  const reader = new LineReader(process.stdout);
  const write = async (message: Record<string, unknown>) => process.stdin.write(encoder.encode(JSON.stringify(message) + "\n"));
  const response = async (id: number, method: string, params: Record<string, unknown>) => {
    await write({ jsonrpc: "2.0", id, method, params });
    while (true) {
      const message = JSON.parse(await reader.next()) as Record<string, unknown>;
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
      const message = JSON.parse(await reader.next()) as Record<string, unknown>;
      if (message.id === 3 && !message.method) {
        const result = message.result as Record<string, unknown> | undefined;
        if (result?.stopReason !== "end_turn") throw new Error(`official ACP prompt stop reason: ${String(result?.stopReason ?? "missing")}`);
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
    try { process.kill(); } catch { /* already exited */ }
    await process.exited.catch(() => -1);
  }
}

function cliWitnessArgs(definition: HarnessDefinition, prompt: string, model?: string): string[] {
  const args = officialCliInvocation(definition, { task: prompt, contract: "This is a live official Harness probe.", model: model ?? "default", cwd: process.cwd() });
  if (model) return args;
  const modelIndex = args.indexOf("--model");
  return modelIndex === -1 ? args : [...args.slice(0, modelIndex), ...args.slice(modelIndex + 2)];
}

async function probeCli(definition: HarnessDefinition, executable: string, witness: boolean, recordWitness: boolean, model?: string): Promise<{ state: ProbeState; prompt?: "verified" | "failed"; record?: "verified" | "missing" | "failed"; error?: string }> {
  if (!witness) return { state: "verified" };
  const prompt = `Reply with exactly ${witnessText}.${recordWitness ? ` Then emit this JSONL record exactly: ${JSON.stringify(witnessRecord)}` : ""}`;
  const process = Bun.spawn(cliWitnessArgs(definition, prompt, model), { stdout: "pipe", stderr: "pipe" });
  try {
    const result = await readProcessText(process, 30_000);
    const events = result.stdout.split(/\r?\n/).map((line) => decodeOfficialLine(line)).filter((event): event is HarnessEvent => Boolean(event));
    const reply = events.filter((event) => event.type === "text.delta" || event.type === "session.finished").map((event) => event.text ?? "").join("");
    const hasRecord = events.some((event) => event.type === "record");
    if (result.exitCode !== 0) return missingCredential(result.diagnostics) ? { state: "missing_credentials", error: "official Harness credentials are unavailable" } : { state: "failed", error: `official CLI exited ${result.exitCode}` };
    if (!reply.includes(witnessText)) return { state: "failed", prompt: "failed", record: recordWitness ? "missing" : undefined, error: "official CLI did not return the witness text" };
    return { state: "verified", prompt: "verified", record: recordWitness ? (hasRecord ? "verified" : "missing") : undefined };
  } catch (error) {
    const message = (error instanceof Error ? error.message : "official CLI probe failed").slice(0, 200);
    return { state: message.includes("timed out") ? "unavailable" : "failed", error: message };
  } finally { try { process.kill(); } catch { /* already exited */ } }
}

async function probe(definition: HarnessDefinition, witness: boolean, recordWitness: boolean, model: string | undefined, transports: Array<"acp" | "cli">): Promise<ProbeResult | undefined> {
  const executable = Bun.which(definition.executable);
  if (!executable) return undefined;
  const result: ProbeResult = { runtime: definition.id, executable };
  try {
    result.version = await probeVersion(definition.executable);
    for (const transport of transports) {
      const witnessResult = transport === "acp"
        ? await probeAcp(definition, definition.executable, witness, recordWitness)
        : await probeCli(definition, definition.executable, witness, recordWitness, model);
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
  } catch (error) {
    result.error = error instanceof Error ? error.message : "official Harness probe failed";
    for (const transport of transports) result[transport] = "failed";
  }
  return result;
}

const args = Bun.argv.slice(2);
const runtime = requestedRuntime(args);
const witness = hasFlag(args, "--prompt-witness") || hasFlag(args, "--record-witness");
const recordWitness = hasFlag(args, "--record-witness");
const model = requestedFlag(args, "--model");
const definitions = officialHarnesses().filter((definition) => !runtime || definition.id === runtime);
if (!definitions.length) throw new Error(`unknown official Harness: ${runtime}`);
const results = (await Promise.all(definitions.map((definition) => probe(definition, witness, recordWitness, model, requestedTransports(args, definition))))).filter((result): result is ProbeResult => Boolean(result));
for (const result of results) console.log(JSON.stringify(result));
if (!results.length) throw new Error("no requested official Harness executable was found");
if (results.some((result) => [result.acp, result.cli].some((state) => state === "failed"))) process.exitCode = 1;
if (recordWitness && results.some((result) => [result.acp_record, result.cli_record].some((state) => state === "missing" || state === "failed"))) process.exitCode = 1;
