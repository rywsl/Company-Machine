import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CtlServer } from "./legacy/factoryctl";

export const objectiveWorkerMcpFormat = "kimi-acp-run-start";
export const objectiveWorkerMcpTarget = "/factory/objective-worker";
export const objectiveWorkerMcpBridge = join(import.meta.dir, "objective-worker-mcp-bridge.mjs");
export const objectiveWorkerMcpNode = "/usr/local/bin/node";
const toolName = "run_start";
export const objectiveWorkerAcpTool = "mcp__factory__" + toolName;

export interface ObjectiveWorkerMcp {
  root: string;
  bind(sessionId: string): void;
  allowOnce(sessionId: string, toolCallId: string): boolean;
  close(): Promise<void>;
  started(): boolean;
}

function object(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

export function openObjectiveWorkerMcp(startRun: () => Promise<string>): ObjectiveWorkerMcp {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "mao-objective-mcp-"));
  let closed = false;
  let initialized = false;
  let session: string | undefined;
  let pending = 0;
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
      if (message.method === "tools/list") return result({ tools: [{ name: toolName, description: "Start the Run assigned to this objective task", inputSchema: {
        type: "object", properties: {}, additionalProperties: false,
      } }] });
      if (message.method !== "tools/call") return error(-32601, "method not found");
      const params = object(message.params);
      const inputs = params?.arguments === undefined ? {} : object(params.arguments);
      if (params?.name !== toolName || !inputs || Object.keys(inputs).length) return error(-32602, "invalid tool or arguments");
      const denied = () => result({ isError: true, content: [{ type: "text", text: "Assigned Run is unavailable" }] });
      if (!session || pending === 0) return denied();
      pending--;
      try {
        admittedRunId ??= await startRun();
        return result({ content: [{ type: "text", text: JSON.stringify({ run_id: admittedRunId }) }] });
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
    bind: (sessionId) => { session = sessionId; },
    allowOnce(sessionId, toolCallId) {
      if (closed || !initialized || session !== sessionId || approvals.has(toolCallId) || approvals.size >= 32) return false;
      approvals.add(toolCallId);
      pending++;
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
