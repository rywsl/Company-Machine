import { foremanTraceCapture, projectedForemanTraceDetail } from "./foreman-trace-detail";
import { REDACTED } from "./portable-sanitizer";
import { frozenProduction, frozenUnitDesign, type FrozenRow } from "./production-delivery";
import type { HarnessEvent } from "./harness";
import { buildInClause } from "./sql";
import type { SqlDialect } from "./sql";
import type { AsyncStateDatabase, StateDatabase } from "./state-database";
import { sqliteEventRunId } from "./sqlite-event-log";

const messageEvents = ["operator.session.text.delta", "operator.message.delta"];
const actionEvents = [
  "operator.session.failed", "operator.session.session.failed",
  "operator.session.raw", "operator.session.tool.delta",
  "operator.session.tool.started", "operator.session.tool.finished",
  "operator.script.call.started", "operator.script.call.finished",
  "operator.machine.exec.started", "operator.machine.exec.finished", "operator.machine.review.finished",
  "operator.machine.call.started", "operator.machine.call.finished", "operator.browser.captcha",
  "operator.browser.action.started", "operator.browser.action.finished", "operator.browser.observation.finished",
  "operator.mcu.action.started", "operator.mcu.action.finished",
  "machine.run.claimed", "machine.run.completed", "machine.run.failed",
];
const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
const secretField = /secret|token|password|api[_-]?key|authorization|cookie|headers|^env(?:ironment)?$|credential|private[_-]?key|base64|binary|screenshot/i;
const privateContent = /thinking|reasoning|thought|chain[_-]?of[_-]?thought/i;

// Never promote arbitrary ACP raw data, reasoning chunks, client prompts or attachments to replies.
export function operatorVisibleText(event: Pick<HarnessEvent, "metadata" | "text" | "raw">) {
  const meta = object(event.metadata ?? event.raw);
  const message = object(meta.message);
  const update = object(meta.update);
  if ([meta.type, object(meta.item).type, object(meta.assistantMessageEvent).type, update.sessionUpdate,
    object(update.content).type].some(kind => typeof kind === "string" && privateContent.test(kind))
    || update.sessionUpdate && update.sessionUpdate !== "agent_message_chunk"
    || [meta.role, message.role].some(role => role && role !== "assistant")) return;
  if (Array.isArray(message.content)) return message.content.map(object)
    .filter(part => part.type === "text" && typeof part.text === "string").map(part => part.text).join("");
  return event.text;
}

function toolUpdate(meta: Record<string, unknown>) {
  const update = object(meta.update ?? meta.item ?? meta);
  return { ...object(update.toolCall ?? update.tool_call ?? meta.toolCall),
    ...object(update.toolCallUpdate ?? update.tool_call_update ?? meta.toolCallUpdate), ...update };
}

export function operatorTerminalDelta(event: HarnessEvent) {
  const meta = object(event.metadata);
  if (event.type !== "raw" || object(meta.update).sessionUpdate !== "tool_call_update") return false;
  const extension = object(toolUpdate(meta)._meta);
  return typeof object(extension.terminal_output_delta).data === "string" || typeof object(extension.terminal_exit).exit_code === "number";
}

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

function safeDetail(value: unknown, depth = 0): unknown {
  if (typeof value === "string") {
    if (depth < 5 && /^\s*[\[{]/.test(value)) {
      try { return JSON.stringify(safeDetail(JSON.parse(value), depth + 1)).slice(0, 4000); } catch { /* plain text */ }
    }
    // A truncated terminal record may no longer parse as JSON. Never fall back to its private payload.
    if (/["'](?:thinking|reasoning|thought|analysis|chain[_-]?of[_-]?thought|screenshot|base64|credentials?|headers|cookies|env(?:ironment)?)["']\s*:/i.test(value)) return REDACTED;
    return value.replace(/(?:cookie|authorization)\s*:\s*[^\r\n]+/gi, REDACTED)
      .replace(/<(think|thinking|reasoning)>[\s\S]*?(?:<\/\1>|$)/gi, REDACTED).slice(0, 4000);
  }
  if (depth >= 5 && value && typeof value === "object") return "[…]";
  if (Array.isArray(value)) return value.slice(0, 24).map((item) => safeDetail(item, depth + 1));
  if (value && typeof value === "object") {
    const type = object(value).type;
    if (typeof type === "string" && privateContent.test(type)) return REDACTED;
    return Object.fromEntries(Object.entries(value).slice(0, 24).filter(([key]) => !privateContent.test(key))
      .map(([key, item]) => [key, secretField.test(key) ? REDACTED : safeDetail(item, depth + 1)]));
  }
  return value;
}

export function workLogDetail(value: unknown): unknown {
  return safeDetail(projectedForemanTraceDetail({ output: value })?.output);
}

type WorkRow = { seq: number; id: string; type: string; data: string; created_at: string };
const text = (...values: unknown[]) => values.find((value): value is string => typeof value === "string" && Boolean(value.trim()));

type Capture = ReturnType<typeof foremanTraceCapture>;
type Captures = Map<string, Capture>;

function entry(row: WorkRow, captures: Captures) {
  const data = object(JSON.parse(row.data));
  const meta = object(data.metadata);
  const tool = toolUpdate(meta);
  const extension = object(tool._meta);
  const terminalExit = object(extension.terminal_exit);
  const terminalOutput = object(extension.terminal_output_delta);
  const script = row.type.startsWith("operator.script.");
  const machine = row.type.startsWith("machine.run.") || row.type.startsWith("operator.machine.");
  const message = row.type === "operator.session.text.delta" || row.type === "operator.message.delta" || row.type.endsWith("session.failed");
  const delta = row.type === "operator.session.raw" || row.type === "operator.session.tool.delta";
  // ACP can emit a terminal exit update followed by a separate final tool status.
  // Keep both updates on the same call so its output and original input remain associated.
  const phase = row.type.endsWith(".claimed") || row.type.endsWith(".started") || delta ? "started" : "finished";
  const callId = text(data.callId, tool.toolCallId, tool.tool_call_id, tool.id, meta.callId, meta.toolCallId)
    ?? (row.type.startsWith("machine.run.") && (typeof data.attempt === "number" || typeof data.legacyRunId === "string") ? String(data.attempt ?? data.legacyRunId) : undefined);
  const status = text(data.status, tool.status, meta.status);
  const exit = data.exitCode ?? tool.exit_code ?? tool.exitCode ?? terminalExit.exit_code;
  const failure = row.type.endsWith(".failed") || status === "failed" || status === "error" || status === "timeout"
    || (row.type === "operator.mcu.action.finished" && status === "unconfirmed") || typeof exit === "number" && exit !== 0;
  const attempt = typeof data.attempt === "number" && Number.isSafeInteger(data.attempt) && data.attempt > 0 ? data.attempt : undefined;
  const sessionId = machine ? undefined : text(data.sessionId);
  const scope = JSON.stringify([data.unitRunId, attempt, sessionId]);
  let input = data.input;
  let output = data.output ?? data.error ?? data.reason ?? data.outputs;
  if (message) {
    output = operatorVisibleText({ metadata: meta, text: typeof data.text === "string" ? data.text : undefined }) ?? (failure ? data.error : undefined);
    if (!output) return;
  } else if (row.type.startsWith("operator.session.")) {
    if (delta && typeof terminalOutput.data !== "string" && typeof terminalExit.exit_code !== "number") return;
    const capture = captures.get(scope) ?? foremanTraceCapture(value => value);
    captures.set(scope, capture);
    const detail = capture({ type: phase === "started" ? "tool.started" : "tool.finished",
      metadata: delta ? { toolCallId: callId, _meta: { terminal_output_delta: { data: terminalOutput.data }, terminal_exit: terminalExit } } : meta,
      text: delta ? undefined : text(data.text) });
    input = detail?.input ?? detail?.command;
    output = detail?.output ?? detail?.markdown ?? output;
  } else if (row.type === "operator.browser.captcha") {
    output = { found: data.found, kind: data.kind, action: data.action };
  }
  const browserCheck = (row.type === "operator.browser.observation.finished" || row.type === "operator.browser.action.finished") &&
    (data.browserCheck === "directory" || data.browserCheck === "page") ? data.browserCheck : undefined;
  return {
    id: row.id, seq: Number(row.seq), unitRunId: String(data.unitRunId), at: row.created_at, phase, attempt,
    ...(browserCheck && { browserCheck }),
    type: message ? "message" : script ? "script" : machine ? "machine" : "tool",
    sessionId: sessionId && String(workLogDetail(sessionId)).slice(0, 256),
    callId: callId && String(workLogDetail(callId)).slice(0, 256),
    name: message ? "Operator" : workLogDetail(text(data.tool, data.name, tool.title, tool.name, meta.toolName, meta.tool, tool.kind, tool.type)),
    status: failure ? "failed" : phase === "finished" ? "completed" : "running",
    input: workLogDetail(input), output: workLogDetail(output),
    machineId: workLogDetail(text(data.machineId)),
    exitCode: typeof exit === "number" ? exit : undefined,
    ...(data.uncertainStep === true && { uncertainStep: true }),
    ...(data.found === true || object(data.captcha).found === true ? { captcha: true } : {}),
  };
}

type WorkItem = NonNullable<ReturnType<typeof entry>>;
function entries(rows: WorkRow[]) {
  const captures: Captures = new Map();
  return rows.map(row => entry(row, captures)).filter((item): item is WorkItem => Boolean(item));
}

const workLogHigh = "SELECT COALESCE(MAX(seq),0) AS high FROM business_events";

function workLogQuery(dialect: SqlDialect | undefined, runId: string, units: readonly string[], high: number, after?: number, limit = 51,
  events = [...messageEvents, ...actionEvents]) {
  const runPath = dialect === "postgres" ? "data::jsonb ->> 'runId'" : dialect === "mysql" ? "JSON_UNQUOTE(JSON_EXTRACT(data,'$.runId'))" : sqliteEventRunId;
  const unitPath = dialect === "postgres" ? "data::jsonb ->> 'unitRunId'" : dialect === "mysql" ? "JSON_UNQUOTE(JSON_EXTRACT(data,'$.unitRunId'))" : "json_extract(data,'$.unitRunId')";
  const kinds = buildInClause(events);
  const unitIds = buildInClause(units);
  const updatePath = dialect === "postgres" ? "data::jsonb #>> '{metadata,update,sessionUpdate}'"
    : dialect === "mysql" ? "JSON_UNQUOTE(JSON_EXTRACT(data,'$.metadata.update.sessionUpdate'))"
    : "json_extract(data,'$.metadata.update.sessionUpdate')";
  return {
    sql: `SELECT seq,id,type,data,created_at FROM business_events
      WHERE type IN (${kinds.sql}) AND ${runPath}=? AND ${unitPath} IN (${unitIds.sql})
        AND (type <> 'operator.session.raw' OR (COALESCE(${updatePath},'tool_call_update')='tool_call_update'
          AND (data LIKE '%terminal_output_delta%' OR data LIKE '%terminal_exit%')))
        AND seq <= ? ${after === undefined ? "ORDER BY seq DESC" : "AND seq > ? ORDER BY seq ASC"} LIMIT ?`,
    params: [...kinds.params, runId, ...unitIds.params, high, ...(after === undefined ? [] : [after]), limit],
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
    items: after === undefined ? entries(page.reverse()).reverse() : entries(page),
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

type EvidenceUnit = { id: string; attempt: number; status: string; error?: string };
type LastFailure = { seq: number; name?: string; output?: unknown; exitCode?: number };
type BrowserCheck = { seq: number; at: string; tool: string; status: string; error?: string };
type BrowserEvidence = Partial<Record<"directory" | "page", BrowserCheck>>;
type OperatorEvidence = { attempt: number; items: WorkItem[]; truncated: boolean; risks: string[]; error?: string; lastFailure?: LastFailure;
  browser?: BrowserEvidence };

// A failed tool is useful evidence, but is not necessarily the cause of the failed run.
function lastToolFailure(items: WorkItem[]): LastFailure | undefined {
  let index = items.length - 1;
  while (index >= 0 && (items[index].status !== "failed" || items[index].type === "message")) index--;
  if (index < 0) return;
  const failed = items[index];
  let { name, output, exitCode } = failed;
  for (let i = index - 1; failed.callId && i >= 0; i--) {
    const prior = items[i];
    if (prior.type !== failed.type || prior.callId !== failed.callId || prior.sessionId !== failed.sessionId
      || prior.machineId !== failed.machineId || prior.attempt !== failed.attempt) continue;
    if (prior.phase === "finished") break;
    name ??= prior.name;
    if (output == null || output === "" || output === "failed") output = prior.output;
    exitCode ??= prior.exitCode;
  }
  const display = typeof output === "string" ? output : JSON.stringify(output);
  return { seq: failed.seq, name: typeof name === "string" ? name.slice(0, 160) : undefined,
    output: display?.length > 2000 ? display.slice(0, 2000) + "…" : output, exitCode };
}

// The caller passes only authorized unit runs. Bound the whole reply as well as each unit.
// Unknown historical attempts are usable only when the unit has never been retried.
export async function readOperatorEvidence(db: StateDatabase | AsyncStateDatabase, runId: string, units: EvidenceUnit[]) {
  const results = new Map<string, OperatorEvidence>();
  if (!units.length) return results;
  // A single sentence can be hundreds of ACP deltas. It must not crowd out the tool failure before it.
  const read = async (events: string[], limit: number) => {
    const { sql, params } = workLogQuery(db.dialect, runId, units.map(unit => unit.id), Number.MAX_SAFE_INTEGER, undefined, limit, events);
    return db.query<WorkRow>(sql).all(...params);
  };
  const [actions, messages] = await Promise.all([read(actionEvents, 129), read(messageEvents, 513)]);
  const recent = entries([...actions.slice(0, 128), ...messages.slice(0, 512)].sort((a, b) => a.seq - b.seq));
  let remaining = 32_000;
  for (const unit of units) {
    const attempt = Number(unit.attempt);
    const items: WorkItem[] = [];
    const browser: BrowserEvidence = {};
    const risks = new Set<string>();
    let truncated = actions.length > 128 || messages.length > 512;
    for (const item of recent) {
      if (item.unitRunId !== unit.id) continue;
      if ((item.attempt ?? 1) !== attempt) {
        if (!item.attempt) truncated = true;
        continue;
      }
      if ((item.browserCheck === "directory" || item.browserCheck === "page") &&
          typeof item.name === "string" && /^browser\.(session|research)\.[a-z]+$/.test(item.name)) {
        // Only runtime receipts count. A quoted command or a Machine's risk
        // disposition cannot prove that the browser observed a page.
        browser[item.browserCheck] = { seq: item.seq, at: item.at, tool: item.name, status: item.status,
          ...(item.status === "failed" && typeof item.output === "string" && /^[A-Z0-9_]{1,96}$/.test(item.output)
            && { error: item.output }) };
      }
      if (item.uncertainStep) risks.add("外部操作的执行结果尚未确认");
      if (item.captcha) risks.add("页面出现验证请求");
      if (item.type === "machine" && item.phase === "started") risks.add("已发起 Machine 调用，重放前须核对副作用");
      const result = typeof item.output === "string" ? item.output : JSON.stringify(item.output ?? {});
      if (/"(?:reason|stopReason)"\s*:\s*"risk"|"(?:risk|uncertainStep)"\s*:\s*true/.test(result)) risks.add("工具返回风险停止或不确定结果");
      const last = items.at(-1);
      if (last && last.sessionId === item.sessionId && last.type === item.type && last.status === item.status
        && typeof item.output === "string" && typeof last.output === "string"
        && (item.type === "message" || item.type === "tool" && item.callId && last.callId === item.callId && item.phase === "started")) {
        if (last.output.length + item.output.length > 4000) truncated = true;
        last.output = workLogDetail(last.output + item.output);
      } else items.push(item);
    }
    const lastFailure = ["failed", "blocked", "waiting_resources"].includes(unit.status) ? lastToolFailure(items) : undefined;
    const selected: WorkItem[] = [];
    let budget = Math.min(remaining, 16_000);
    for (const item of items.reverse()) {
      const size = JSON.stringify(item).length;
      if (size > budget || selected.length >= 20) { truncated = true; continue; }
      selected.push(item);
      budget -= size;
      remaining -= size;
    }
    if (items.length || unit.error || truncated) results.set(unit.id, {
      attempt, items: selected.reverse(), truncated, risks: [...risks], lastFailure,
      ...((browser.directory || browser.page) && { browser }),
      error: unit.error ? String(workLogDetail(unit.error)) : undefined,
    });
  }
  return results;
}

// Resolve the scope from the live fault and its owning inbox, never from a claimed unit id alone.
export async function foremanFaultEvidence(db: StateDatabase | AsyncStateDatabase, inboxId: string,
  systemId: string | undefined, projectId: string | undefined, metadata: Record<string, unknown>) {
  if (!systemId || typeof metadata.signal_id !== "string") return;
  const fault = await db.query<FrozenRow & { id: string; attempt: number; status: string; error: string | null; unit_id: string; run_id: string; project_id: string | null }>(`
    SELECT u.id,u.attempt,u.status,u.error,u.unit_id,u.run_id,u.production_contract,b.project_id FROM operator_faults f
    JOIN operator_foreman_signals s ON s.id=f.signal_id AND s.unit_run_id=f.unit_run_id
    JOIN unit_runs u ON u.id=f.unit_run_id AND u.attempt=f.attempt AND s.run_id=u.run_id AND s.unit_id=u.unit_id
    JOIN business_units b ON b.id=u.unit_id AND b.business_system_id=s.business_system_id
    JOIN business_runs r ON r.id=u.run_id AND r.business_system_id=s.business_system_id
    WHERE s.foreman_inbox_id=? AND s.id=? AND s.business_system_id=? AND f.status='open'
  `).get(inboxId, metadata.signal_id, systemId);
  if (!fault || (fault.project_id ?? undefined) !== projectId || fault.run_id !== metadata.run_id || fault.id !== metadata.unit_run_id) return;
  const evidence = await readOperatorEvidence(db, fault.run_id, [{ ...fault, error: fault.error ?? undefined }]);
  return { unitId: fault.unit_id, unitRunId: fault.id, runId: fault.run_id,
    frozenDesign: frozenUnitDesign(frozenProduction(fault)), evidence: evidence.get(fault.id) };
}
