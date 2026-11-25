import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CtlServer } from "./legacy/factoryctl";

export const objectiveWorkerMcpFormat = "kimi-acp-run-start";
export const objectiveWorkerMcpTarget = "/factory/objective-worker";
export const objectiveWorkerMcpBridge = join(import.meta.dir, "objective-worker-mcp-bridge.mjs");
export const objectiveWorkerMcpNode = "/usr/local/bin/node";
const tools = {
  run_start: { name: "run_start", description: "Start the Run assigned to this objective task", inputSchema: {
    type: "object", properties: {}, additionalProperties: false,
  } },
  run_get: { name: "run_get", description: "Read the status of the Run started for this objective task", inputSchema: {
    type: "object", properties: { run_id: { type: "string" } }, required: ["run_id"], additionalProperties: false,
  } },
} as const;
type ToolName = keyof typeof tools;

export function objectiveWorkerToolFromTitle(title: unknown): ToolName | undefined {
  if (title === "mcp__factory__run_start") return "run_start";
  if (title === "mcp__factory__run_get") return "run_get";
}

export interface ObjectiveWorkerMcp {
  root: string;
  bind(sessionId: string): void;
  allowOnce(sessionId: string, toolCallId: string, tool: ToolName): boolean;
  close(): Promise<void>;
  started(): boolean;
}

function object(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

export function openObjectiveWorkerMcp(startRun: () => Promise<string>, readRun: (id: string) => Promise<object | null>): ObjectiveWorkerMcp {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "mao-objective-mcp-"));
  let closed = false;
  let initialized = false;
  let session: string | undefined;
  const pending = { run_start: 0, run_get: 0 };
  let admittedRunId: string | undefined;
  const approvals = new Set<string>();
  const mailbox = new CtlServer(root, {
    async handle({ id, op, args }) {
      const message = object(args.message);
      const rpc = (value: object) => ({ id, ok: true, result: { message: { jsonrpc: "2.0", id: message?.id ?? null, ...value } }, error: null });
      const result = (value: object) => rpc({ result: value });
      const error = (code: number, message: string) => rpc({ error: { code, message } });
      if (closed || op !== "mcp" || !message || message.jsonrpc !== "2.0" || typeof message.method !== "string") {
        return error(-32600, "invalid request");
      }
      if (!Object.hasOwn(message, "id")) return { id, ok: true, result: { message: null }, error: null };
      if (message.method === "initialize") {
        initialized = true;
        return result({ protocolVersion: "2025-11-25", capabilities: { tools: {} }, serverInfo: { name: "factory", version: "1" } });
      }
      if (message.method === "ping") return result({});
      if (!initialized) return error(-32600, "not initialized");
      if (message.method === "tools/list") return result({ tools: Object.values(tools) });
      if (message.method !== "tools/call") return error(-32601, "method not found");
      const params = object(message.params);
      const inputs = params?.arguments === undefined ? {} : object(params.arguments);
      const tool = params?.name;
      if ((tool !== "run_start" && tool !== "run_get") || !inputs) return error(-32602, "invalid tool or arguments");
      if (tool === "run_start" ? Object.keys(inputs).length !== 0 : Object.keys(inputs).length !== 1 || typeof inputs.run_id !== "string") {
        return error(-32602, "invalid tool arguments");
      }
      const denied = () => result({ isError: true, content: [{ type: "text", text: "Assigned Run is unavailable" }] });
      if (!session || pending[tool] === 0) return denied();
      pending[tool]--;
      try {
        if (tool === "run_start") {
          admittedRunId ??= await startRun();
          return result({ content: [{ type: "text", text: JSON.stringify({ run_id: admittedRunId }) }] });
        }
        if (!admittedRunId || inputs.run_id !== admittedRunId) return denied();
        const summary = await readRun(admittedRunId);
        return summary ? result({ content: [{ type: "text", text: JSON.stringify(summary) }] }) : denied();
      } catch {
        return denied();
      }
    },
  }, { responseMode: 0o644 });
  try {
    const requests = join(root, "requests");
    mkdirSync(requests);
    if (process.platform === "linux") chmodSync(requests, 0o1777);
    mkdirSync(join(root, "responses"), { mode: 0o755 });
    mailbox.start();
  } catch (error) {
    rmSync(root, { recursive: true, force: true });
    throw error;
  }
  return {
    root,
    bind: (sessionId) => {
      session = sessionId;
      pending.run_start = 0;
      pending.run_get = 0;
      approvals.clear();
      admittedRunId = undefined;
    },
    allowOnce(sessionId, toolCallId, tool) {
      if (closed || !initialized || session !== sessionId || approvals.has(toolCallId) || approvals.size >= 32) return false;
      approvals.add(toolCallId);
      pending[tool]++;
      return true;
    },
    async close() {
      closed = true;
      try { await mailbox.stop(); }
      finally { rmSync(root, { recursive: true, force: true, maxRetries: 3 }); }
    },
    started: () => admittedRunId !== undefined,
  };
}
