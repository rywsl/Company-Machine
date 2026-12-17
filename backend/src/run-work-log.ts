import { redactForemanText } from "./foreman-credentials";
import { buildInClause } from "./sql";
import type { SqlDialect } from "./sql";
import type { AsyncStateDatabase, StateDatabase } from "./state-database";
import { sqliteEventRunId } from "./sqlite-event-log";

const workEvents = [
  "operator.session.tool.started", "operator.session.tool.finished",
  "operator.script.call.started", "operator.script.call.finished",
  "operator.machine.call.started", "operator.machine.call.finished", "operator.browser.captcha",
  "machine.run.claimed", "machine.run.completed", "machine.run.failed",
];
const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
const secretField = /^(?:.*(?:secret|token|password|api[_-]?key).*|authorization|cookie|headers|env)$/i;

export function scriptMachineCall(value: unknown, machines: ReadonlySet<string>) {
  const record = object(value);
  const { callId, machineId, phase, name } = record;
  if (record.type !== "mao.machine_call" || typeof callId !== "string" || !/^[\w.:-]{1,128}$/.test(callId)
    || typeof machineId !== "string" || !machines.has(machineId)
    || (phase !== "started" && phase !== "finished")) return undefined;
  return {
    phase, callId, machineId,
    name: typeof name === "string" ? workLogDetail(name) : undefined,
    status: record.status === "failed" ? "failed" : undefined,
    input: workLogDetail(record.input), output: workLogDetail(record.output),
    exitCode: Number.isSafeInteger(record.exitCode) ? record.exitCode : undefined,
  };
}

export function workLogDetail(value: unknown, depth = 0): unknown {
  if (typeof value === "string") return redactForemanText(value)
    .replace(/(https?:\/\/)[^\s/@]+:[^\s/@]+@/gi, "$1[REDACTED]@")
    .replace(/(--(?:api[-_]key|token|password|secret)(?:=|\s+))(?:"[^"]*"|'[^']*'|\S+)/gi, "$1[REDACTED]")
    .slice(0, 4000);
  if (depth >= 5 && value && typeof value === "object") return "[…]";
  if (Array.isArray(value)) return value.slice(0, 24).map((item) => workLogDetail(item, depth + 1));
  if (value && typeof value === "object") return Object.fromEntries(
    Object.entries(value).slice(0, 24).map(([key, item]) => [key, secretField.test(key) ? "[REDACTED]" : workLogDetail(item, depth + 1)]),
  );
  return value;
}

type WorkRow = { seq: number; id: string; type: string; data: string; created_at: string };
const text = (...values: unknown[]) => values.find((value): value is string => typeof value === "string" && Boolean(value.trim()));

function entry(row: WorkRow) {
  const data = object(JSON.parse(row.data));
  const meta = object(data.metadata);
  const tool = object(meta.update ?? meta.item ?? meta);
  const extension = object(tool._meta);
  const terminalExit = object(extension.terminal_exit);
  const terminalOutput = object(extension.terminal_output_delta);
  const script = row.type.startsWith("operator.script.");
  const machine = row.type.startsWith("machine.run.");
  const phase = row.type.endsWith(".claimed") || row.type.endsWith(".started") ? "started" : "finished";
  const callId = text(data.callId, tool.toolCallId, tool.id, meta.callId, meta.toolCallId)
    ?? (machine && (typeof data.attempt === "number" || typeof data.legacyRunId === "string") ? String(data.attempt ?? data.legacyRunId) : undefined);
  const status = text(data.status, tool.status, meta.status);
  const exit = data.exitCode ?? tool.exit_code ?? terminalExit.exit_code;
  const failure = row.type.endsWith(".failed") || status === "failed" || status === "error" || typeof exit === "number" && exit !== 0;
  return {
    id: row.id, seq: Number(row.seq), unitRunId: data.unitRunId, at: row.created_at, phase,
    type: script ? "script" : machine ? "machine" : "tool",
    sessionId: machine ? undefined : text(data.sessionId), callId,
    name: workLogDetail(text(data.name, tool.title, tool.name, meta.toolName, meta.tool, tool.kind, tool.type)),
    status: failure ? "failed" : phase === "finished" ? "completed" : "running",
    input: workLogDetail(data.input ?? tool.rawInput ?? tool.input ?? tool.arguments ?? tool.command ?? tool.cmd),
    output: workLogDetail(data.output ?? tool.rawOutput ?? tool.aggregated_output ?? tool.output ?? terminalOutput.data
      ?? (Array.isArray(tool.content) && tool.content.length ? tool.content : undefined) ?? meta.result ?? data.text ?? data.error ?? data.outputs),
    machineId: workLogDetail(text(data.machineId)),
    exitCode: typeof exit === "number" ? exit : undefined,
  };
}

const workLogHigh = "SELECT COALESCE(MAX(seq),0) AS high FROM business_events";

function workLogQuery(dialect: SqlDialect | undefined, runId: string, units: readonly string[], high: number, after?: number) {
  const runPath = dialect === "postgres" ? "data::jsonb ->> 'runId'" : dialect === "mysql" ? "JSON_UNQUOTE(JSON_EXTRACT(data,'$.runId'))" : sqliteEventRunId;
  const unitPath = dialect === "postgres" ? "data::jsonb ->> 'unitRunId'" : dialect === "mysql" ? "JSON_UNQUOTE(JSON_EXTRACT(data,'$.unitRunId'))" : "json_extract(data,'$.unitRunId')";
  const kinds = buildInClause(workEvents);
  const unitIds = buildInClause(units);
  return {
    sql: `SELECT seq,id,type,data,created_at FROM business_events
      WHERE type IN (${kinds.sql}) AND ${runPath}=? AND ${unitPath} IN (${unitIds.sql})
        AND seq <= ? ${after === undefined ? "ORDER BY seq DESC" : "AND seq > ? ORDER BY seq ASC"} LIMIT ?`,
    params: [...kinds.params, runId, ...unitIds.params, high, ...(after === undefined ? [] : [after]), 51],
  };
}

export function workLogBefore(value: string | null): number | undefined {
  if (!value) return undefined;
  const before = /^\d+$/.test(value) ? Number(value) : NaN;
  return Number.isSafeInteger(before) && before >= 0 ? before : NaN;
}

function workLogPage(rows: WorkRow[], high: number, before?: number, after?: number) {
  const page = rows.slice(0, 50);
  const hasMore = rows.length > page.length;
  const last = Number(page.at(-1)?.seq);
  return {
    items: page.map(entry),
    olderCursor: after === undefined && hasMore ? last : null,
    ...(before === undefined && {
      cursor: after !== undefined && hasMore ? last : Math.max(after ?? 0, high),
      hasMore: after !== undefined && hasMore,
    }),
  };
}

export function readRunWorkLog(db: StateDatabase, runId: string, units: readonly string[], before?: number, after?: number) {
  const high = before !== undefined ? before - 1 : Number(db.query<{ high: number }>(workLogHigh).get()?.high ?? 0);
  if (!units.length || high <= (after ?? 0)) return workLogPage([], high, before, after);
  const { sql, params } = workLogQuery(db.dialect, runId, units, high, after);
  return workLogPage(db.query<WorkRow>(sql).all(...params), high, before, after);
}

export async function readRunWorkLogAsync(db: AsyncStateDatabase, runId: string, units: readonly string[], before?: number, after?: number) {
  const high = before !== undefined ? before - 1 : Number((await db.query<{ high: number }>(workLogHigh).get())?.high ?? 0);
  if (!units.length || high <= (after ?? 0)) return workLogPage([], high, before, after);
  const { sql, params } = workLogQuery(db.dialect, runId, units, high, after);
  return workLogPage(await db.query<WorkRow>(sql).all(...params), high, before, after);
}
