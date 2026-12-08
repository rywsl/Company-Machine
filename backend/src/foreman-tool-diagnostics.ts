import type { HarnessEvent } from "./harness";
import type { SqlDialect } from "./sql";

const statuses = new Set(["pending", "in_progress", "completed", "failed", "denied", "cancelled"]);
const toolLabels = new Map([
  ["Guardian Review", "Guardian Review"], ["exec_command", "exec_command"], ["command_execution", "exec_command"],
  ["read", "read"], ["edit", "edit"], ["execute", "exec_command"], ["search", "search"], ["fetch", "fetch"],
  ["bash", "exec_command"], ["Bash", "exec_command"], ["Read", "read"], ["Edit", "edit"], ["Write", "write"],
  ["write", "write"], ["delete", "delete"], ["move", "move"], ["file_change", "file_change"], ["apply_patch", "file_change"],
  ["web_search", "search"], ["mcp_tool_call", "mcp_tool_call"],
  ["collab_tool_call", "subagent"], ["collab_agent_spawn", "subagent"], ["collab_agent_wait", "subagent"],
  ["collab_agent_send", "subagent"], ["collab_agent_message", "subagent"], ["collab_agent_close", "subagent"],
  ["spawn_agent", "subagent"], ["wait_agent", "subagent"], ["send_message", "subagent"],
  ["subagent", "subagent"], ["agent_spawn", "subagent"], ["agent_wait", "subagent"],
]);

const object = (value: unknown) => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
const token = (value: unknown, pattern: RegExp) => typeof value === "string" && pattern.test(value) ? value : undefined;
const sourceValue = (value: unknown) => typeof value === "string" && value.length <= 2_000 ? value : undefined;
const safeToolName = (value: unknown): string | undefined => {
  if (typeof value !== "string" || value.length === 0 || value.length > 120 || !/^[A-Za-z0-9][A-Za-z0-9_.:/-]*$/.test(value)) return;
  return toolLabels.get(value) ?? value;
};
const protocolToolKinds = new Set(["tool_call", "tool_call_update", "tool_call_content_chunk"]);
const toolName = (value: unknown): string | undefined => {
  const safe = safeToolName(value);
  return safe && !protocolToolKinds.has(value as string) ? safe : undefined;
};

export function foremanMailboxReceipt(data: Record<string, unknown>) {
  const op = token(data.op, /^[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*){1,6}$/);
  const code = token(data.code, /^[A-Z][A-Z0-9_]{0,70}$/);
  const effect = typeof data.effect === "string" && ["read", "written", "pending", "blocked"].includes(data.effect) ? data.effect : undefined;
  return { ...(op && { op }), ok: data.ok === true, ...(code && { code }), ...(effect && { effect }) };
}

function researchFallback(op: string): string[] {
  if (op === "research.search") return ["search-provider"];
  if (op === "research.fetch") return ["direct-url"];
  return ["research-browser"];
}

export function foremanResearchTrace(op: string, value: unknown) {
  if (!op.startsWith("research.")) return;
  const detail = object(value);
  const input = object(detail.input);
  const output = object(detail.output);
  const outputDetail = object(output.detail);
  const bounded = object(outputDetail.research);
  const evidence = object(output.evidence);
  const source = sourceValue(bounded.source) ?? sourceValue(evidence.requestedUrl) ?? sourceValue(evidence.finalUrl)
    ?? sourceValue(input.url) ?? (op === "research.search" ? "search-provider" : op.startsWith("research.browser") ? "research-browser" : undefined);
  const status = typeof bounded.status === "number" ? bounded.status : typeof evidence.status === "number" ? evidence.status : undefined;
  const errorCode = token(bounded.errorCode, /^[A-Z][A-Z0-9_]{0,70}$/) ?? token(output.code, /^[A-Z][A-Z0-9_]{0,70}$/);
  const retryCount = typeof bounded.retryCount === "number" && Number.isSafeInteger(bounded.retryCount) && bounded.retryCount >= 0
    ? bounded.retryCount : 0;
  const fallbackPath = Array.isArray(bounded.fallbackPath)
    ? bounded.fallbackPath.filter((item): item is string => typeof item === "string" && item.length <= 80).slice(0, 8)
    : researchFallback(op);
  return {
    ...(source ? { source } : {}), ...(status !== undefined ? { status } : {}), ...(errorCode ? { errorCode } : {}),
    retryCount, fallbackPath,
    ...(typeof bounded.failureClass === "string" ? { failureClass: bounded.failureClass } : {}),
    ...(typeof bounded.sourceUnavailable === "boolean" ? { sourceUnavailable: bounded.sourceUnavailable } : {}),
    ...(typeof bounded.limited === "boolean" ? { limited: bounded.limited } : {}),
  };
}

export function foremanToolReceipt(data: Record<string, unknown>, phase: "started" | "finished") {
  const toolCallId = token(data.toolCallId ?? data.callId, /^[a-zA-Z0-9][a-zA-Z0-9_:.\-]{0,119}$/);
  const guardian = toolCallId?.startsWith("guardian_assessment:") === true;
  const label = safeToolName(data.toolName);
  const toolStatus = typeof data.toolStatus === "string" && statuses.has(data.toolStatus) ? data.toolStatus
    : phase === "started" ? "in_progress" : undefined;
  return {
    toolName: guardian ? "Guardian Review" : label === "Guardian Review" ? "Harness Tool" : label ?? "Harness Tool",
    ...(toolCallId && { toolCallId }), ...(toolStatus && { toolStatus }),
    diagnosticSource: guardian ? "codex_guardian" : "harness_tool",
  } as const;
}

export function harnessForemanToolReceipt(event: HarnessEvent, names = new Map<string, string>()) {
  const meta = object(event.metadata ?? event.raw);
  const update = object(meta.update);
  const item = object(meta.item);
  const collab = object(update.collab ?? update.collaboration ?? meta.collab ?? meta.collaboration ?? item.collab);
  const nestedToolCall = object(update.toolCall ?? update.tool_call ?? meta.toolCall ?? meta.tool_call);
  const nestedToolUpdate = object(update.toolCallUpdate ?? update.tool_call_update ?? meta.toolCallUpdate ?? meta.tool_call_update);
  const values = { ...nestedToolCall, ...nestedToolUpdate, ...update };
  const candidate = [values.toolName, values.tool_name, values.name, values.title, values.kind, meta.toolName, meta.tool_name, meta.tool, meta.name,
    item.name, item.toolName, item.tool_name, item.tool, item.type,
    collab.toolName, collab.tool_name, collab.name, collab.kind, collab.type]
    .map(value => toolName(value))
    .find((value): value is string => value !== undefined);
  const callId = values.toolCallId ?? values.tool_call_id ?? values.callId ?? values.call_id ?? values.id
    ?? meta.toolCallId ?? meta.tool_call_id ?? meta.callId ?? meta.call_id ?? item.id;
  const normalizedCallId = typeof callId === "string" ? callId : undefined;
  if (normalizedCallId && candidate) names.set(normalizedCallId, candidate);
  return foremanToolReceipt({
    toolName: candidate ?? (normalizedCallId ? names.get(normalizedCallId) : undefined),
    toolCallId: callId,
    toolStatus: values.status ?? meta.status ?? item.status
      ?? (meta.isError === true || typeof item.exit_code === "number" && item.exit_code !== 0 ? "failed" : undefined),
  }, event.type === "tool.started" ? "started" : "finished");
}

const permissionModes = new Set(["read-only", "workspace-write", "agent", "agent-full-access", "custom"]);
export const foremanPermissionMode = (value: unknown) => typeof value === "string" && permissionModes.has(value) ? value : undefined;

export function publicForemanEventData(type: string, value: unknown) {
  const data = object(value);
  const inboxId = data.inboxId ?? data.inbox_id;
  if (type === "foreman.session.tool.started" || type === "foreman.session.tool.finished") {
    return { inboxId, ...foremanToolReceipt(data, type.endsWith(".started") ? "started" : "finished") };
  }
  if (type === "foreman.mailbox.op") {
    const receipt = foremanMailboxReceipt(data);
    const op = typeof receipt.op === "string" ? receipt.op : undefined;
    const research = op ? foremanResearchTrace(op, data.detail) : undefined;
    return { inboxId, ...receipt, ...(research && { research }), diagnosticSource: "mao_mailbox" };
  }
  if (type === "foreman.session.permission.mode") return { inboxId, permissionMode: foremanPermissionMode(data.permissionMode) };
  return value;
}

export function foremanDiagnosticQueries(dialect: SqlDialect = "sqlite") {
  const field = (key: string) => dialect === "postgres" ? `(CAST(data AS jsonb)->>'${key}')`
    : dialect === "mysql" ? `JSON_UNQUOTE(JSON_EXTRACT(data,'$.${key}'))` : `CAST(json_extract(data,'$.${key}') AS TEXT)`;
  const scope = `SELECT seq,type,data,created_at FROM business_events
    WHERE created_at >= ? AND (${field("inboxId")} = ? OR ${field("inbox_id")} = ?)`;
  return {
    mode: `${scope} AND type='foreman.session.permission.mode'
      AND ${field("permissionMode")} IN (${[...permissionModes].map(mode => `'${mode}'`).join(",")}) ORDER BY seq DESC LIMIT 1`,
    failures: `${scope} AND ((type='foreman.session.tool.finished' AND ${field("toolStatus")} IN ('failed','denied'))
      OR (type='foreman.mailbox.op' AND ${field("ok")} IN ('0','false'))) ORDER BY seq DESC LIMIT 20`,
  };
}

type DiagnosticRow = { seq: number; type: string; data: string; created_at: string };

export function foremanTurnDiagnostics(rows: readonly DiagnosticRow[], inboxId: string) {
  let permissionMode: string | undefined;
  const failures = [];
  for (const row of rows) {
    const data = object(JSON.parse(row.data));
    if ((data.inboxId ?? data.inbox_id) !== inboxId) continue;
    const location = { seq: Number(row.seq), at: row.created_at };
    if (row.type === "foreman.session.permission.mode") {
      permissionMode ??= foremanPermissionMode(data.permissionMode);
    } else if (row.type === "foreman.mailbox.op" && data.ok === false) {
      const { op, code } = foremanMailboxReceipt(data);
      failures.push({ ...location, source: "mao_mailbox", status: "failed", ...(op && { op }), ...(code && { code }) });
    } else if (row.type === "foreman.session.tool.finished") {
      const { diagnosticSource, toolStatus } = foremanToolReceipt(data, "finished");
      if (toolStatus === "failed" || toolStatus === "denied") failures.push({ ...location, source: diagnosticSource, status: toolStatus });
    }
  }
  return { permissionMode: permissionMode ?? "unknown", failures: failures.slice(0, 20) };
}
