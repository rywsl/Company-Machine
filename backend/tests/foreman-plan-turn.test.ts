import { expect, test } from "bun:test";
import { foremanMailboxTraceDetail, foremanTraceCapture, projectedForemanTraceDetail } from "../src/foreman-trace-detail";
import { foremanResearchTrace, publicForemanEventData } from "../src/foreman-tool-diagnostics";
import { existsSync, renameSync } from "node:fs";
import { join } from "node:path";
import { foremanTurnPresentation, isForemanReply } from "../../frontend/src/foreman-turn-presentation";
import { groupForemanTalk } from "../../frontend/src/foreman-talk-history";
import type { ForemanTurn } from "../../frontend/src/types";
import { promptText } from "../src/prompt-catalog";

test("Foreman contracts use the structured question event", () => {
  for (const locale of ["zh-CN", "en-US"] as const) {
    const contract = promptText(locale, "foreman.contract");
    const planContract = promptText(locale, "foreman.planContract");
    expect(`${contract}\n${planContract}`).toContain("operator.signal");
    expect(`${contract}\n${planContract}`).toContain("kind=question");
    expect(`${contract}\n${planContract}`).toContain("options");
    expect(`${contract}\n${planContract}`).toMatch(/value.*label/iu);
    expect(`${contract}\n${planContract}`).toContain("allow_custom");
  }
});

test("projects research source and recovery fields into the public Foreman trace", () => {
  const source = "https://newsnow.busiyi.world/";
  const detail = { input: { url: source }, output: { code: "RESEARCH_HTTP_ERROR", detail: { research: {
    source, status: 403, errorCode: "RESEARCH_HTTP_ERROR", retryCount: 0,
    fallbackPath: ["research-browser", "alternate-source"], sourceUnavailable: true,
  } } } };
  expect(foremanResearchTrace("research.fetch", detail)).toMatchObject({ source, status: 403, errorCode: "RESEARCH_HTTP_ERROR", retryCount: 0, fallbackPath: ["research-browser", "alternate-source"] });
  expect(publicForemanEventData("foreman.mailbox.op", {
    inboxId: "fixture", op: "research.fetch", ok: false, code: "RESEARCH_HTTP_ERROR", detail,
  })).toMatchObject({ research: { source, status: 403, errorCode: "RESEARCH_HTTP_ERROR", fallbackPath: ["research-browser", "alternate-source"] } });
  expect(publicForemanEventData("foreman.mailbox.op", {
    inboxId: "fixture", op: "research.fetch", ok: true, detail: { input: { url: source }, output: { evidence: { requestedUrl: source, status: 200 } } },
  })).toMatchObject({ research: { source, status: 200, retryCount: 0, fallbackPath: ["direct-url"] } });
});

test("orders Foreman turns by when they began while their replies and status change", () => {
  const turns: Record<string, ForemanTurn> = {
    a: { id: "first", messageId: "a", status: "claimed", createdAt: "2026-01-01T09:00Z", cancellable: true },
    b: { id: "second", messageId: "b", status: "done", queuedAt: "2026-01-01T09:01Z", completedAt: "2026-01-01T09:04Z", cancellable: false },
    c: { id: "third", messageId: "c", status: "cancelled", cancellable: false },
  };
  const messages = [
    { id: "a", role: "user" }, { id: "b", role: "operator", metadata: { source_inbox_id: "first" } },
    { id: "reply2", role: "foreman", metadata: { inbox_id: "second" } },
    { id: "c", role: "user", at: "2026-01-01T09:02Z" }, { id: "live-first", role: "foreman", metadata: { inbox_id: "first" } },
  ];
  const chronology = ["first", "second", "third"];
  const groups = groupForemanTalk(messages.slice(1), turns);
  expect(groups.map(group => group.key)).toEqual(chronology);
  expect(groups[1].source?.id).toBe("b");
  expect(groups[1].replies.map(reply => reply.id)).toEqual(["reply2"]);
  turns.a = { ...turns.a, status: "done", completedAt: "2026-01-01T09:06Z" };
  const lateReply = { id: "reply1", role: "foreman", createdAt: "2026-01-01T09:06Z", metadata: { inbox_id: "first" } };
  const refreshed = [...messages.filter(message => message.id !== "live-first"), lateReply];
  expect(groupForemanTalk(refreshed, turns).map(group => group.key)).toEqual(chronology);
  turns.a = { ...turns.a, status: "queued", queuedAt: "2026-01-01T09:09Z" };
  expect(groupForemanTalk(refreshed, turns).map(group => group.key)).toEqual(chronology);
});
test("uses stable ties and preserves legacy chat records", () => {
  const at = "2026-01-01T09:00:00Z";
  const messages = [
    { id: "source-b", role: "user", at, metadata: { inbox_id: "same-b" } },
    { id: "source-a", role: "user", at, metadata: { inbox_id: "same-a" } },
    { id: "legacy-reply", role: "foreman", createdAt: "2026-01-01T08:00Z" },
    { id: "legacy-undated", role: "user", createdAt: "invalid" },
  ];
  const keys = ["unlinked:legacy-undated", "unlinked:legacy-reply", "same-a", "same-b"];
  expect(groupForemanTalk(messages, {}).map(group => group.key)).toEqual(keys);
  expect(groupForemanTalk([...messages].reverse(), {}).map(group => group.key)).toEqual(keys);
});
import { ForemanPlanTurn } from "../src/foreman-plan-turn";
import { nextForemanPlan, type ForemanPlan, type ForemanPlanEntry } from "../src/foreman-plans";
import { openForemanMailbox } from "../src/foreman-mailbox";
import { decodeAcpLine } from "../src/acp";
import { foremanTurnDiagnostics, harnessForemanToolReceipt } from "../src/foreman-tool-diagnostics";
import { HarnessTurn } from "../src/harness-turn";
import { FakeClock, SystemClock } from "../src/legacy/foundation";

test("presents human requests, Operator reports and internal Foreman triggers", () => {
  const human = { role: "user", body: "\n---\n**核对昨日订单。** 更新表格。" };
  const operator = { role: "operator", body: "缺少订单访问权限。附加细节。", metadata: { signal_kind: "permission_request", unit_name: "订单操作工" } };
  const system = { role: "system", body: "运行 internal-run-id 已结束。请读取当前运行记录并汇报结果。",
    metadata: { kind: "run_result", status: "completed", project_name: "每日订单", run_id: "internal-run-id" } };
  const reply = { role: "foreman", body: "已核对订单。" };

  expect(foremanTurnPresentation(human, reply)).toEqual({ title: "核对昨日订单" });
  expect(foremanTurnPresentation(operator, reply)).toEqual({ title: "缺少订单访问权限", systemBody: "订单操作工 · 缺少订单访问权限" });
  expect(foremanTurnPresentation(system, reply)).toEqual({ title: "每日订单 · 业务运行已完成", systemBody: "每日订单 · 业务运行已完成" });
  expect(foremanTurnPresentation({ role: "user", body: "内部完整计划文本", metadata: { foreman_plan_source: "plan-id" } }, reply))
    .toEqual({ title: "执行已确认的计划", systemBody: "执行已确认的计划" });
  expect(foremanTurnPresentation(undefined, reply)).toEqual({ title: "已核对订单" });
  expect([human, operator, system, reply].map(isForemanReply)).toEqual([false, false, false, true]);
});

function fixture(seed?: ForemanPlan, acceptReview = () => true, clock = new SystemClock()) {
  const turn = new HarnessTurn();
  let current = seed;
  let progress: ForemanPlanEntry[] = [];
  let ready!: () => void;
  const reviewPublished = new Promise<void>((resolve) => { ready = resolve; });
  const plan = new ForemanPlanTurn(turn, clock, {
    get: () => current,
    ownsClaim: () => true,
    save: (patch) => {
      current = nextForemanPlan("inbox", current, patch);
      if (patch.nativeReview) ready();
      return current;
    },
    saveExecutionEntries: (entries) => { progress = entries; },
    acceptReview,
  }, (text) => text.replaceAll("sensitive", "[redacted]"), true, false);
  return { turn, plan, reviewPublished, current: () => current, progress: () => progress, update: (next: Partial<ForemanPlan>) => {
    if (!current) throw new Error("No plan published");
    current = { ...current, ...next };
  } };
}

async function askMailbox(root: string, index: number, op: string, args: Record<string, unknown> = {}) {
  const id = "r-" + index.toString(16).padStart(32, "0");
  const path = join(root, "requests", id + ".json");
  await Bun.write(path + ".part", JSON.stringify({ id, op, args }));
  renameSync(path + ".part", path);
  const result = join(root, "responses", id + ".json");
  for (let i = 0; i < 100 && !existsSync(result); i++) await new Promise((resolve) => setTimeout(resolve, 10));
  return JSON.parse(await Bun.file(result).text());
}

test("diagnoses Guardian and mailbox denials separately from ordinary tool failure", async () => {
  const acp = (update: Record<string, unknown>) => decodeAcpLine(JSON.stringify({ jsonrpc: "2.0", method: "session/update",
    params: { sessionId: "fixture", update } }))!;
  const started = harnessForemanToolReceipt(acp({ sessionUpdate: "tool_call", toolCallId: "exec-fixture", kind: "execute", title: "private command and arguments", rawInput: { privateValue: "context fixture" } }));
  expect(started).toEqual({ toolName: "exec_command", toolCallId: "exec-fixture", toolStatus: "in_progress", diagnosticSource: "harness_tool" });
  const failed = (toolCallId: string) => harnessForemanToolReceipt(acp({ sessionUpdate: "tool_call_update", toolCallId, status: "failed", rawOutput: { reasoning: "private provider reason" } }));
  const row = (seq: number, type: string, data: Record<string, unknown>, inboxId = "current") =>
    ({ seq, type, data: JSON.stringify({ ...data, inboxId }), created_at: "2026-01-01T00:00:00Z" });
  const diagnostic = foremanTurnDiagnostics([
    row(5, "foreman.session.tool.finished", failed("guardian_assessment:other"), "another"),
    row(4, "foreman.session.tool.finished", failed("guardian_assessment:fixture")),
    row(3, "foreman.session.tool.finished", failed("exec-fixture")),
    row(2, "foreman.mailbox.op", { op: "business.bind", ok: false, code: "FOREMAN_PLAN_READ_ONLY", target: "private scope" }),
    row(1, "foreman.session.permission.mode", { permissionMode: "read-only" }),
  ], "current");
  expect(diagnostic).toEqual({ permissionMode: "read-only", failures: [
    { seq: 4, at: "2026-01-01T00:00:00Z", source: "codex_guardian", status: "failed" },
    { seq: 3, at: "2026-01-01T00:00:00Z", source: "harness_tool", status: "failed" },
    { seq: 2, at: "2026-01-01T00:00:00Z", source: "mao_mailbox", status: "failed", op: "business.bind", code: "FOREMAN_PLAN_READ_ONLY" },
  ] });
  const mailbox = openForemanMailbox({ inboxId: "current", systems: new Set(), projectSystem: () => undefined,
    readOnly: true, diagnostics: () => diagnostic }, async () => { throw new Error("diagnostics must stay local"); });
  try {
    expect(await askMailbox(mailbox.root, 1, "foreman.diagnostics.get")).toMatchObject({ ok: true, result: diagnostic });
    expect(await askMailbox(mailbox.root, 2, "foreman.diagnostics.get", { inboxId: "another" })).toMatchObject({ ok: false });
    expect(mailbox.operationCount).toBe(0);
  } finally { await mailbox.stop(); mailbox.remove(); }
});

test("preserves native Harness tool names in Foreman diagnostics", () => {
  const acp = (update: Record<string, unknown>) => decodeAcpLine(JSON.stringify({ jsonrpc: "2.0", method: "session/update",
    params: { sessionId: "fixture", update } }))!;
  const names = new Map<string, string>();
  expect(harnessForemanToolReceipt(acp({ sessionUpdate: "tool_call", toolCallId: "browser-1", kind: "browser", rawInput: { action: "open" } })))
    .toMatchObject({ toolName: "browser", toolCallId: "browser-1", toolStatus: "in_progress" });
  expect(harnessForemanToolReceipt(acp({ sessionUpdate: "tool_call", toolCallId: "computer-1", kind: "computer", rawInput: { action: "screenshot" } }), names))
    .toMatchObject({ toolName: "computer", toolCallId: "computer-1", toolStatus: "in_progress" });
  expect(harnessForemanToolReceipt(acp({ sessionUpdate: "tool_call_update", toolCallId: "computer-1", status: "completed", rawOutput: { content: [{ type: "image", data: "fixture" }] } }), names))
    .toMatchObject({ toolName: "computer", toolCallId: "computer-1", toolStatus: "completed" });
});

test("keeps ordinary planning prose as a reviewable draft while fenced examples stay in the reply", async () => {
  const { plan, current } = fixture();
  const clarification = "Which project?\n\n```md\n<proposed_plan>\nExample\n</proposed_plan>\n```";
  await plan.observeText(clarification);
  await plan.complete(clarification);
  expect(current()).toMatchObject({ body: clarification, status: "draft", nativeReview: false });
  expect(plan.reply(clarification)).toBe(clarification);
  await plan.observeText("Here is the proposal.\n\n<proposed_plan>\n# Work");
  expect(current()).toMatchObject({ body: "# Work", status: "draft" });
  const reply = "Here is the proposal.\n\n<proposed_plan>\n# Work\n\n1. Verify tools\n</proposed_plan>";
  await plan.observeText(reply);
  expect(current()?.status).toBe("draft");
  await plan.complete(reply);
  expect(current()).toMatchObject({ body: "# Work\n\n1. Verify tools", status: "ready", nativeReview: false });
  expect(plan.reply(reply)).toBe(reply);
});

test("publishes ACP steps as a plan when the successful reply is otherwise empty", async () => {
  const { plan, current } = fixture();
  const steps: ForemanPlanEntry[] = [{ content: "Check source", priority: "medium", status: "pending" }];
  await plan.observeEntries(steps);
  expect(current()?.status).toBe("draft");
  await plan.complete("");
  expect(current()).toMatchObject({ body: "1. Check source", entries: steps, status: "ready", nativeReview: false });
  expect(plan.reply("")).toBe("<proposed_plan>\n1. Check source\n</proposed_plan>");

  const clarification = fixture();
  await clarification.plan.observeEntries(steps);
  await clarification.plan.complete("Which source should I check?");
  expect(clarification.current()?.status).toBe("draft");
  expect(clarification.plan.reply("Which source should I check?")).toBe("Which source should I check?");
});

test("coalesces draft snapshots and flushes the final body immediately", async () => {
  const clock = new FakeClock();
  const { plan, current } = fixture(undefined, undefined, clock);
  await plan.observeBody("First");
  await plan.observeBody("First draft");
  expect(current()?.body).toBe("First");
  clock.advance(0.3);
  await plan.observeBody("Second draft");
  expect(current()?.body).toBe("Second draft");
  await plan.observeBody("Final body");
  await plan.complete("");
  expect(current()).toMatchObject({ body: "Final body", status: "ready" });
});

test("withdrawing a proposal clears an outstanding review and only a subsequent proposal can become ready", async () => {
  const { plan, reviewPublished, current } = fixture();
  const old = "<proposed_plan>\nOld approach\n</proposed_plan>\n";
  await plan.observeText(old);
  await plan.observeUpdate({ planId: "first", entries: [], body: "Old approach" });
  const decision = plan.review("Old approach");
  await reviewPublished;
  const version = current()!.version;
  await plan.observeUpdate({ planId: "other", entries: [], removed: true });
  expect(current()?.nativeReview).toBe(true);
  await plan.observeUpdate({ planId: "first", entries: [], removed: true });
  expect(await decision).toBe("revise");
  await plan.complete(old + "Which source?");
  expect(plan.reply(old + "Which source?")).toContain("Which source?");
  expect(current()).toMatchObject({ body: old + "Which source?", entries: [], status: "draft", nativeReview: false });
  expect(current()!.version).toBeGreaterThan(version);
  await plan.observeUpdate({ planId: "second", entries: [], body: "New approach" });
  await plan.observeUpdate({ planId: "first", entries: [], removed: true });
  await plan.complete("");
  expect(current()).toMatchObject({ body: "New approach", status: "ready" });
});

test("a withdrawing reviewer cannot clear the replacement approval", async () => {
  const { plan, reviewPublished, current, update } = fixture();
  const obsolete = plan.review("Original");
  await reviewPublished;
  const original = current()!;
  const withdrawal = plan.observeUpdate({ removed: true, entries: [] });
  const replacement = plan.review("Replacement");
  await withdrawal;
  expect(await obsolete).toBe("revise");
  expect(current()).toMatchObject({ version: original.version + 2, status: "ready", nativeReview: true, body: "Replacement" });
  update({ status: "executing", nativeReview: false });
  expect(await replacement).toBe("execute");
});

test("a persisted approval winning the race against withdrawal keeps its candidate", async () => {
  const { plan, reviewPublished, current, update } = fixture();
  const review = plan.review("Original");
  await reviewPublished;
  update({ status: "executing", nativeReview: false });
  await plan.observeUpdate({ removed: true, entries: [] });
  expect(await review).toBe("execute");
  expect(current()).toMatchObject({ body: "Original", status: "executing" });
  expect(plan.reply("Finished.")).toContain("<proposed_plan>\nOriginal\n</proposed_plan>");
});

test("native approval unlocks mailbox writes while preserving reads during planning", async () => {
  const { plan, current, progress, update, reviewPublished, turn } = fixture();
  const calls: string[] = [];
  const mailbox = openForemanMailbox({
    inboxId: "inbox", systems: new Set(["system"]), projectSystem: () => undefined, canWrite: () => plan.canWrite,
  }, async (request) => {
    calls.push(request.method);
    return Response.json({ id: "unit", status: "ok" });
  });
  try {
    await plan.observeBody("# Native draft");
    const entry: ForemanPlanEntry = { content: "Check sensitive data", priority: "medium", status: "pending" };
    await plan.observeEntries([entry]);
    const decision = plan.review("# Native plan\n\n1. Check sensitive data");
    await reviewPublished;
    expect(current()).toMatchObject({ body: "# Native plan\n\n1. Check [redacted] data", status: "ready", nativeReview: true });
    expect(await askMailbox(mailbox.root, 1, "factory.links")).toMatchObject({ ok: true });
    expect(await askMailbox(mailbox.root, 2, "business.run", { systemId: "system" })).toMatchObject({
      ok: false, error: { code: "FOREMAN_PLAN_READ_ONLY" },
    });
    expect(await askMailbox(mailbox.root, 3, "project.register", { name: "Project" })).toMatchObject({
      ok: false, error: { code: "FOREMAN_PLAN_READ_ONLY" },
    });
    expect(calls).toEqual(["GET"]);
    update({ status: "executing", nativeReview: false });
    expect(await decision).toBe("execute");
    expect(await askMailbox(mailbox.root, 4, "business.run", { systemId: "system" })).toMatchObject({ ok: true });
    expect(calls).toEqual(["GET", "POST"]);
    await plan.observeEntries([{ ...entry, status: "completed" }]);
    expect(progress()).toEqual([{ ...entry, content: "Check [redacted] data", status: "completed" }]);
    expect(plan.reply("Finished.")).toContain("<proposed_plan>\n# Native plan");
  } finally {
    await turn.close();
    await mailbox.stop();
    mailbox.remove();
  }
});

test("interrupted native review can be presented again and settles without writability when revised", async () => {
  const first = fixture();
  const pending = first.plan.review("Original plan").catch((error: Error) => error.message);
  await first.reviewPublished;
  await first.turn.close();
  expect(await pending).toBe("SESSION_CANCELLED");
  expect(first.current()).toMatchObject({ body: "Original plan", status: "ready", nativeReview: false });
  const recovered = fixture({ ...first.current()!, nativeReview: true });
  await recovered.plan.recover();
  expect(recovered.current()?.nativeReview).toBe(false);
  const retry = recovered.plan.review("Revised plan");
  await recovered.reviewPublished;
  expect(recovered.current()).toMatchObject({ body: "Revised plan", version: 2, nativeReview: true });
  recovered.update({ nativeReview: false });
  expect(await retry).toBe("revise");
  expect(recovered.plan.canWrite).toBe(false);
});

test("resumes an approved planning turn as writable execution after interruption", async () => {
  const recovered = fixture({
    inboxId: "inbox", version: 1, body: "Approved plan", entries: [
      { content: "Apply the change", priority: "medium", status: "pending" },
    ], status: "executing", nativeReview: false,
  });
  await recovered.plan.recover();
  expect(recovered.plan.isExecuting).toBe(true);
  expect(recovered.plan.canWrite).toBe(true);
  expect(recovered.plan.reply("The change is applied.")).toContain("Approved plan");
});

test("recovering the original planning turn cannot execute a transferred approval", async () => {
  const { plan } = fixture({ inboxId: "inbox", executionInboxId: "replacement", version: 1,
    body: "Transferred plan", entries: [], status: "executing", nativeReview: false });
  await plan.recover();
  expect(plan.isExecuting).toBe(false);
  expect(plan.canWrite).toBe(false);
});

test("stale native reviewers cannot execute an approval already assigned elsewhere", async () => {
  const { plan, reviewPublished, update } = fixture(undefined, () => false);
  const review = plan.review("Candidate plan");
  await reviewPublished;
  update({ status: "executing", nativeReview: false });
  expect(await review).toBe("revise");
  expect(plan.canWrite).toBe(false);
});
test("audit details keep reported diffs and Markdown while excluding private tool and authorization data", () => {
  const capture = foremanTraceCapture(value => value.replaceAll("configured-key-value", "[REDACTED]"));
  const acp = (update: Record<string, unknown>) => decodeAcpLine(JSON.stringify({ jsonrpc: "2.0", method: "session/update",
    params: { sessionId: "fixture", update } }))!;
  const start = (toolCallId: string, input: unknown, kind = "execute") => acp({ sessionUpdate: "tool_call", toolCallId, kind, rawInput: input });
  const complete = (toolCallId: string, rawOutput: unknown, content: unknown[] = []) =>
    acp({ sessionUpdate: "tool_call_update", toolCallId, status: "completed", rawOutput, content });
  expect(capture(start("command", { command: "bun run check", args: ["--all"] }))).toMatchObject({
    command: "bun run check", input: { args: ["--all"] },
  });
  expect(capture(complete("command", "Authorization: Bearer hidden-auth configured-key-value"))).toMatchObject({
    output: "Authorization: [REDACTED] [REDACTED]",
  });
  const oldText = "before\nkeep\n";
  const newText = "after\nkeep\n";
  const edit = capture(start("edit", { file_path: "app.ts", old_string: oldText, new_string: newText }, "edit"));
  expect(edit?.files).toEqual([{ path: "app.ts", diff: "@@ -1,2 +1,2 @@\n-before\n+after\n keep" }]);
  expect(capture(start("write", { file_path: "notes.md", content: "# Notes" }, "write"))?.markdown).toBe("# Notes");
  capture(start("read", { path: "notes.md" }, "read"));
  expect(capture(complete("read", undefined, [{ type: "content", content: { type: "text", text: "# Recorded Markdown", mimeType: "text/markdown" } }]))?.markdown)
    .toBe("# Recorded Markdown");
  const subagentStart = acp({ sessionUpdate: "tool_call", toolCallId: "subagent", kind: "collab_tool_call", tool: "spawn_agent", prompt: "inspect the repository" });
  expect(harnessForemanToolReceipt(subagentStart)).toMatchObject({ toolName: "subagent", toolCallId: "subagent", toolStatus: "in_progress" });
  expect(capture(subagentStart)).toMatchObject({ input: { prompt: "inspect the repository" } });
  expect(capture(complete("subagent", { new_thread_id: "thread-2", status: "completed" }))).toMatchObject({ output: { new_thread_id: "thread-2", status: "completed" } });
  capture(start("private-file", { path: "./.env" }, "read"));
  expect(capture(complete("private-file", "not-a-pattern-secret"))?.output).toBe("[REDACTED]");
  const patch = "*** Begin Patch\n*** Add File: public.txt\n+" + "public\n".repeat(70)
    + "*** Add File: .env\n+secret-line-without-label\n*** End Patch";
  const update = capture(start("sensitive-patch", { patch, notes: "copied-secret" }, "edit"));
  expect(update?.files?.[0]?.diff).toBe("[REDACTED]");
  expect(JSON.stringify([update, capture(complete("sensitive-patch", { patch, text: "secret-line-without-label" }))]))
    .not.toContain("secret-line-without-label");
  const browser = foremanMailboxTraceDetail("browser.authorization.step", {
    projectId: "sample", authorizationId: "authorization-1", operation: "fill", text: "private-login-code",
  }, { status: "awaiting", elements: [{ name: "private-login-code" }] });
  expect(JSON.stringify(browser)).not.toContain("private-login-code");
  expect(browser).toMatchObject({ input: { projectId: "sample", operation: "fill" }, output: { status: "awaiting" } });
  const bounded = capture(complete("command-large", "x".repeat(16_000)));
  expect(bounded).toMatchObject({ truncated: true, output: "x".repeat(5_000) });
  expect(projectedForemanTraceDetail({ ...bounded, arbitrary: "provider-private" })).toEqual(bounded);
});

test("audit details retain nested ACP tool input and output", () => {
  const capture = foremanTraceCapture(value => value);
  const acp = (update: Record<string, unknown>) => decodeAcpLine(JSON.stringify({ jsonrpc: "2.0", method: "session/update",
    params: { sessionId: "nested-fixture", update } }))!;
  const started = capture(acp({ sessionUpdate: "tool_call", toolCall: {
    toolCallId: "read-nested", kind: "read", title: "Read", rawInput: { path: "docs/README.md", lineStart: 1, lineEnd: 4 },
  } }));
  expect(started).toMatchObject({ input: { path: "docs/README.md", lineStart: 1, lineEnd: 4 } });
  const finished = capture(acp({ sessionUpdate: "tool_call_update", toolCallUpdate: {
    toolCallId: "read-nested", status: "completed", rawOutput: "# Read content",
  } }));
  expect(finished).toMatchObject({ output: "# Read content" });
});
