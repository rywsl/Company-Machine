import type { HarnessEvent } from "./harness";
import { REDACTED, sanitizePortableText, sensitiveKey } from "./portable-sanitizer";

type TraceFile = { path?: string; diff?: string; change?: string; content?: string };
type TraceDetail = {
  command?: string;
  cwd?: string;
  input?: unknown;
  output?: unknown;
  files?: TraceFile[];
  markdown?: string;
  exitCode?: number;
  truncated?: boolean;
};

type Redact = (value: string) => string;
const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
const asArray = (value: unknown): unknown[] => Array.isArray(value) ? value : value == null ? [] : [value];
const text = (...values: unknown[]) => values.find((value): value is string => typeof value === "string");
const secretField = /^(?:env(?:ironment)?|headers|cookies|credentials|accessKey|clientSecret|privateKey|refreshToken|accessToken|authToken|reasoning|thinking|binary|base64)$/i;
const privateFile = /(?:^|[/\\\s'":])(?:\.env(?:\.[^/\\\s'"]+)?|\.netrc|\.npmrc|id_(?:rsa|ed25519|ecdsa)|[^/\\\s'"]+\.(?:pem|pfx|key)|(?:auth|credentials|secrets)\.json)(?=$|[\s:'"])/i;
const credentialCommand = /(?:^|[\s;&|"'(])(?:printenv\b|env(?=\s*(?:$|[;&|"'()]|\s+-0\b))|(?:Get-ChildItem|gci|ls|dir)\s+(?:Env:|Variable:)|(?:set|export)\s*(?:$|[;&|"'()]))/i;
const detailBudget = 12_000;

function scrub(value: string, redact: Redact) {
  // Redact before trimming so a credential at the boundary cannot survive as a prefix.
  const clean = value
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "")
    .replace(/\0/g, "");
  const cleaned = redact(clean)
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, REDACTED)
    .replace(/\b(?:Bearer|Basic)\s+[\w./+=~-]+/gi, REDACTED)
    .replace(/(\b[\w.-]{0,100}(?:api[-_]?key|access[-_]?key|password|passwd|secret|token|authorization|cookie)["']?[ \t]*[:=][ \t]*|--[a-z0-9_-]{0,60}(?:api[-_]?key|access[-_]?key|password|passwd|secret|token|authorization|cookie)[ \t]+)(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s"',;]+)/gi, "$1" + REDACTED)
    .replace(/\b(?:sk-(?:proj-)?[a-zA-Z0-9_-]{16,}|gh[pousr]_[a-zA-Z0-9]{16,}|github_pat_[a-zA-Z0-9_]{16,}|AKIA[A-Z0-9]{16})\b/g, REDACTED);
  return sanitizePortableText(cleaned);
}

function auditDetail(source: TraceDetail, redact: Redact = value => value): TraceDetail | undefined {
  let remaining = detailBudget;
  let truncated = source.truncated === true;
  function clip(value: string, limit: number) {
    const safe = scrub(value, redact);
    const length = Math.min(remaining, limit);
    if (safe.length > length) truncated = true;
    const result = safe.slice(0, length);
    remaining -= result.length;
    return result;
  }
  function bounded(value: unknown, depth = 0): unknown {
    if (remaining <= 0 || depth >= 6) { truncated = true; return "…"; }
    remaining -= 1;
    if (typeof value === "string") return clip(value, 5_000);
    if (Array.isArray(value)) {
      truncated ||= value.length > 24;
      return value.slice(0, 24).map(item => bounded(item, depth + 1));
    }
    if (value && typeof value === "object") {
      const record = object(value);
      const privatePath = text(record.path, record.filePath, record.file_path);
      const maskFile = privatePath !== undefined && privateFile.test(privatePath);
      const entries = Object.entries(record);
      truncated ||= entries.length > 24;
      return Object.fromEntries(entries.slice(0, 24).filter(() => remaining > 0).map(([name, item]) => [
        clip(name, 160),
        sensitiveKey(name) || secretField.test(name) || maskFile && /^(?:text|content|value|data|oldText|newText)$/i.test(name)
          ? REDACTED : bounded(item, depth + 1),
      ]));
    }
    return value === null || typeof value === "boolean" || typeof value === "number" && Number.isFinite(value) ? value : undefined;
  }
  const fields: TraceDetail = {};
  if (source.command !== undefined) fields.command = clip(source.command, 3_000);
  if (source.cwd !== undefined) fields.cwd = clip(source.cwd, 300);
  if (source.exitCode !== undefined && Number.isSafeInteger(source.exitCode)) fields.exitCode = source.exitCode;
  if (source.files?.length) {
    truncated ||= source.files.length > 12;
    fields.files = source.files.slice(0, 12).map(({ path, diff, change, content }) => ({
      path: typeof path === "string" ? clip(path, 300) : undefined,
      change: typeof change === "string" ? clip(change, 32) : undefined,
      diff: typeof diff === "string" ? (path && privateFile.test(path) || sensitivePatch(diff) ? REDACTED : clip(diff, 6_000)) : undefined,
      content: typeof content === "string" ? (path && privateFile.test(path) ? REDACTED : clip(content, 6_000)) : undefined,
    }));
  }
  if (source.input !== undefined) fields.input = bounded(source.input);
  if (source.markdown !== undefined) fields.markdown = clip(source.markdown, 5_000);
  if (source.output !== undefined) fields.output = bounded(source.output);
  if (truncated) fields.truncated = true;
  return Object.keys(fields).length ? fields : undefined;
}

function sensitivePatch(diff: string): boolean {
  for (const [line] of diff.matchAll(/^(?:\+\+\+ |--- |diff --git |\*\*\* (?:Add|Update|Delete) File: |(?:rename|copy) (?:from|to) )[^\r\n]*/gm)) {
    if (privateFile.test(line)) return true;
  }
  return false;
}

function fileDiff(before?: string | null, after?: string | null) {
  if (before === after || before === undefined || after === undefined) return;
  // Work on a bounded prefix, leaving the truncation visible to the reader.
  const limit = 6_000;
  const overflow = (before?.length ?? 0) > limit || (after?.length ?? 0) > limit;
  const lines = (value: string | null) => value ? value.slice(0, limit).replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n") : [];
  const oldLines = lines(before);
  const newLines = lines(after);
  let start = 0;
  while (start < oldLines.length && start < newLines.length && oldLines[start] === newLines[start]) start++;
  let end = 0;
  while (end < oldLines.length - start && end < newLines.length - start
    && oldLines[oldLines.length - 1 - end] === newLines[newLines.length - 1 - end]) end++;
  const oldEnd = oldLines.length - end;
  const newEnd = newLines.length - end;
  const first = Math.max(0, start - 3);
  const tail = Math.min(end, 3);
  const context = (line: string) => " " + line;
  const oldCount = oldEnd + tail - first;
  const newCount = newEnd + tail - first;
  return [
    "@@ -" + (oldCount ? first + 1 : first) + "," + oldCount + " +" + (newCount ? first + 1 : first) + "," + newCount + " @@",
    ...oldLines.slice(first, start).map(context),
    ...oldLines.slice(start, oldEnd).map(line => "-" + line),
    ...newLines.slice(start, newEnd).map(line => "+" + line),
    ...oldLines.slice(oldEnd, oldEnd + tail).map(context),
    ...(overflow ? ["…"] : []),
  ].join("\n");
}

function reportedFiles(values: unknown[]): TraceFile[] {
  return values.flatMap(value => {
    const file = object(value);
    const path = text(file.path, file.file, file.file_path);
    const change = text(file.kind, file.change);
    const before = file.oldText === null ? null : text(file.oldText);
    const after = file.newText === null ? null : text(file.newText);
    const diff = text(file.diff, file.patch) ?? fileDiff(before, after);
    return path || diff ? [{ path, diff, change }] : [];
  });
}

function contentEvidence(content: unknown[]) {
  const files = reportedFiles(content.filter(value => object(value).type === "diff"));
  const plain: string[] = [];
  const markdown: string[] = [];
  for (const item of content) {
    if (typeof item === "string") { plain.push(item); continue; }
    const record = object(item);
    const part = record.type === "content" ? object(record.content) : record.type === "resource" ? object(record.resource) : record;
    const value = text(part.text, part.type === "markdown" ? part.content : undefined);
    if (!value) continue;
    if (part.type === "markdown" || part.mimeType === "text/markdown") markdown.push(value);
    else if (part.type === "text") plain.push(value);
  }
  return { files, markdown: markdown.join("\n\n") || undefined, plain: plain.join("\n") || undefined };
}

type ToolContext = { private: boolean; path?: string };

// Shell transports can split a single mailbox invocation across a command, output deltas and a final result.
export function privateA2ATool() {
  const calls = new Set<string>();
  return (event: HarnessEvent) => {
    if (event.type !== "tool.started" && event.type !== "tool.finished" && event.type !== "raw") return false;
    const meta = event.metadata ?? event.raw ?? {};
    const update = object(meta.update ?? meta.item ?? meta);
    const action = { ...object(update.toolCall ?? update.tool_call), ...object(update.toolCallUpdate ?? update.tool_call_update), ...update };
    const id = text(action.toolCallId, action.tool_call_id, action.callId, action.call_id, action.id, meta.toolCallId, meta.callId);
    if (id && calls.has(id)) return true;
    const input = action.rawInput ?? action.input ?? action.arguments ?? action.args ?? action.command ?? action.cmd ?? action.title;
    if (input === undefined || !/\b(?:a2a\.(?:send|get|list|review)|mcu\.(?:perception|observe|correct|watch|events|execute|executeAsync|execution|recover|experience))\b/.test(JSON.stringify(input))) return false;
    if (id) calls.add(id);
    return true;
  };
}

export function foremanTraceCapture(redact: Redact) {
  const contexts = new Map<string, ToolContext>();
  return (event: HarnessEvent) => harnessForemanTraceDetail(event, redact, contexts);
}

export function harnessForemanTraceDetail(event: HarnessEvent, redact?: Redact, contexts?: Map<string, ToolContext>): TraceDetail | undefined {
  const meta = event.metadata ?? event.raw ?? {};
  const update = object(meta.update);
  const item = object(meta.item);
  // ACP providers have emitted both flattened tool updates and the original
  // nested `toolCall`/`toolCallUpdate` envelope.  Keep the envelope as a
  // fallback so the input for read/execute calls is retained alongside the
  // later output event.  The flattened fields remain authoritative.
  const nestedToolCall = object(update.toolCall ?? update.tool_call ?? meta.toolCall ?? meta.tool_call);
  const nestedToolUpdate = object(update.toolCallUpdate ?? update.tool_call_update ?? meta.toolCallUpdate ?? meta.tool_call_update);
  const action = meta.update ? { ...nestedToolCall, ...nestedToolUpdate, ...update }
    : meta.item ? item : { ...nestedToolCall, ...nestedToolUpdate, ...meta };
  const input = action.rawInput ?? action.input ?? action.arguments ?? action.args ?? action.query
    ?? (action.prompt !== undefined || action.task !== undefined || action.receiver_thread_id !== undefined
      ? {
        ...(action.prompt !== undefined ? { prompt: action.prompt } : {}),
        ...(action.task !== undefined ? { task: action.task } : {}),
        ...(action.receiver_thread_id !== undefined ? { receiver_thread_id: action.receiver_thread_id } : {}),
      } : undefined);
  const inputFields = object(input);
  const extension = object(action._meta);
  const terminal = object(extension.terminal_exit);
  const result = action.rawOutput ?? action.aggregated_output ?? action.output ?? action.result
    ?? (action.new_thread_id !== undefined || action.receiver_thread_id !== undefined && action.status !== undefined
      ? {
        ...(action.status !== undefined ? { status: action.status } : {}),
        ...(action.new_thread_id !== undefined ? { new_thread_id: action.new_thread_id } : {}),
        ...(action.receiver_thread_id !== undefined ? { receiver_thread_id: action.receiver_thread_id } : {}),
      } : undefined);
  const resultFields = object(result);
  const content = contentEvidence([...asArray(action.content), ...asArray(resultFields.content), resultFields].slice(0, 24));
  const argv = inputFields.command ?? inputFields.cmd ?? action.command ?? action.cmd;
  const command = text(argv) ?? (Array.isArray(argv) && argv.every(value => typeof value === "string") ? JSON.stringify(argv) : undefined);
  const patch = text(inputFields.patch, action.patch)
    ?? (typeof input === "string" && /^\*\*\* Begin Patch|^diff --git /m.test(input) ? input : undefined);
  const reported = [...reportedFiles(asArray(action.changes).slice(0, 13)), ...content.files];
  const files = reported.length ? reported : patch ? [{ diff: patch }] : undefined;
  const callId = text(action.toolCallId, action.tool_call_id, action.callId, action.call_id, action.id,
    meta.toolCallId, meta.tool_call_id, meta.callId, meta.call_id);
  const context = callId ? contexts?.get(callId) : undefined;
  const reportedPath = text(inputFields.path, inputFields.filePath, inputFields.file_path, action.path, context?.path);
  const restricted = context?.private || reportedPath !== undefined && privateFile.test(reportedPath)
    || Boolean(command && (privateFile.test(command) || credentialCommand.test(command) || command.includes("browser.authorization.") || command.includes("a2a.")))
    || Boolean(patch && sensitivePatch(patch)) || reported.some(file => Boolean(file.path && privateFile.test(file.path)));
  if (callId && (restricted || reportedPath)) contexts?.set(callId, { private: Boolean(restricted), path: reportedPath });
  const before = text(inputFields.oldText, inputFields.old_string, inputFields.old_text);
  const after = text(inputFields.newText, inputFields.new_string, inputFields.new_text);
  const written = text(inputFields.content, inputFields.text);
  const toolName = text(action.kind, action.toolName, action.name, action.type);
  const file = reportedPath && (before !== undefined && after !== undefined || /^(?:write|write_file|edit)$/i.test(toolName ?? "") && written !== undefined)
    ? { path: reportedPath, diff: fileDiff(before, after), content: before === undefined ? written : undefined } : undefined;
  const reportedOutput = content.markdown && (resultFields.mimeType === "text/markdown" || resultFields.type === "markdown")
    ? content.plain : resultFields.content ? resultFields.structuredContent ?? content.plain : result;
  const output = reportedOutput ?? content.plain ?? object(extension.terminal_output_delta).data ?? event.text;
  const markdown = content.markdown ?? (reportedPath && /\.m(?:arkdown|d)$/i.test(reportedPath) && toolName?.toLowerCase() === "read" ? text(output) : undefined)
    ?? (file && !file.diff && /\.m(?:arkdown|d)$/i.test(file.path) ? file.content : undefined);
  const fileFields = new Set(["oldText", "old_string", "old_text", "newText", "new_string", "new_text", "text", "content"]);
  const inputWithoutPatch = patch === input ? undefined : inputFields.patch !== undefined || file
    ? Object.fromEntries(Object.entries(inputFields).filter(([field]) => field !== "patch" && (!file || !fileFields.has(field)))) : input;
  const exitCode = action.exit_code ?? action.exitCode ?? terminal.exit_code;
  return auditDetail({
    command: restricted && command ? REDACTED : command, cwd: text(inputFields.cwd, inputFields.workdir, action.cwd, action.workdir),
    input: restricted && inputWithoutPatch !== undefined ? REDACTED : inputWithoutPatch,
    output: restricted && output !== undefined ? REDACTED : output === markdown ? undefined : output,
    files: restricted ? files?.map(({ path, change, diff }) => ({ path, change, diff: diff === undefined ? undefined : REDACTED }))
      : file ? [...(files ?? []), { ...file, content: file.content === markdown ? undefined : file.content }] : files,
    markdown: restricted ? undefined : markdown,
    exitCode: typeof exitCode === "number" ? exitCode : undefined,
  }, redact);
}

export function foremanMailboxTraceDetail(op: string, args: unknown, result: unknown, redact?: Redact): TraceDetail | undefined {
  if (op.startsWith("a2a.")) return;
  const request = object(args);
  const response = object(result);
  if (op.startsWith("browser.authorization.")) {
    const identifiers = ({ projectId, authorizationId, operation, status, id, cardId, revision, updated, code }: Record<string, unknown>) =>
      ({ projectId, authorizationId, operation, status, id, cardId, revision, updated, code });
    return auditDetail({ input: identifiers(request), output: identifiers(response) }, redact);
  }
  if (op === "machine.dev.diff" && typeof response.diff === "string") {
    return auditDetail({ input: args, output: { from: response.from, to: response.to }, files: [{ diff: response.diff }] }, redact);
  }
  if (op === "business.script.update" && typeof request.source === "string") {
    const { source, ...input } = request;
    return auditDetail({ input, output: result, files: [{ content: source }] }, redact);
  }
  const path = text(request.path);
  if (op === "business.operator.skill.read" && path && /\.m(?:arkdown|d)$/i.test(path)) {
    const markdown = text(response.text, response.content);
    if (markdown !== undefined) return auditDetail({ input: args, markdown }, redact);
  }
  return auditDetail({ input: args, output: result }, redact);
}

export function projectedForemanTraceDetail(value: unknown) {
  const detail = object(value);
  const files = Array.isArray(detail.files) ? detail.files
    .map(object).map(file => ({ path: text(file.path), diff: text(file.diff), change: text(file.change), content: text(file.content) }))
    .filter(file => file.path || file.diff || file.content !== undefined) : undefined;
  return auditDetail({
    command: text(detail.command), cwd: text(detail.cwd), input: detail.input, output: detail.output,
    files, markdown: text(detail.markdown), exitCode: typeof detail.exitCode === "number" ? detail.exitCode : undefined,
    truncated: detail.truncated === true,
  });
}
