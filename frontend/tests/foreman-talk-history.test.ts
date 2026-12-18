import { expect, test } from "bun:test";
import { faultPresentation, foremanTurnPresentation, mergeForemanTurn, runRecoveryLabel, waitActionReason } from "../src/foreman-turn-presentation";
import { faultUpdates, recoveryEvent, foremanAppendScope, foremanConversation, groupForemanTalk, mergeFaultHistory, newForemanBoundary } from "../src/foreman-talk-history";
import { foremanTimelineForInboxes, orderTalkMessages, planInsertAfterIndex, timelinesForReplies } from "../src/components/ForemanCopilotDock";
import type { ForemanTurn, TalkMessage } from "../src/types";

function turn(id: string, messageId: string, status: ForemanTurn["status"]): ForemanTurn {
  return { id, messageId, status, cancellable: status === "queued", createdAt: "2026-01-01T00:00:00.000Z" };
}

test("a cancelled review refreshes the matching fault even outside the recent conversation window", async () => {
  for (const name of ["operator.fault.external_wait_cancelled", "human-action.answered", "operator.signal.recovered"]) {
    expect(recoveryEvent(name)).toBe(true);
  }
  expect(recoveryEvent("foreman.reply.delta")).toBe(false);
  const original: TalkMessage = { id: "old", role: "operator", createdAt: "2026-01-01T00:00:00Z",
    metadata: { business_system_id: "s", project_id: "p", unit_run_id: "u", run_id: "run", fault_attempt: 1,
      signal_id: "fault", fault_inbox_id: "inbox", fault_recovery: {phase: "waiting"} } };
  const cancelled = { ...original, metadata: { ...original.metadata, fault_recovery: {phase:"unresolved",recheckCancelled:true} } };
  const unrelated = { ...original, metadata: { ...original.metadata, project_id: "other" } };
  const calls: (string | undefined)[] = [];
  const fetchPage = async (cursor?: string) => {
    calls.push(cursor);
    const message = cursor === "older" ? cancelled : unrelated;
    return { items: [{ message, messages:[message], foremanTurn:turn("inbox","old","done"),retryAvailable:false }],
      nextCursor: cursor === "older" ? null : "older" };
  };
  const updated = await faultUpdates([original], [unrelated], fetchPage, "saved");
  expect(calls).toEqual(["saved", "older"]);
  expect(faultPresentation(updated.get("old"), turn("inbox","old","done"))?.progress).toBe("复查已取消，业务尚未恢复");
  expect((await faultUpdates([original], [cancelled], fetchPage)).get("old")).toEqual(cancelled);
  expect(calls).toHaveLength(2);
});

test("one fault shows repair, restart and acceptance in a single conversation with all traces", () => {
  const source = (id: string, attempt: number, phase: string): TalkMessage => ({
    id, role: "operator", body: "未能交付", metadata: { business_system_id: "b", project_id: "p",
      signal_id: "s", unit_run_id: "unit", run_id: "run", inbox_id: id, fault_attempt: attempt,
      fault_recovery: { phase } },
  });
  const first = source("a", 1, "processing");
  const second = source("b", 1, "unresolved");
  const other = source("c", 2, "processing");
  const reply = (id: string): TalkMessage => ({ id: "reply-" + id, role: "foreman", metadata: { inbox_id: id } });
  const turns = { a: turn("a", "a", "done"), b: turn("b", "b", "done"), c: turn("c", "c", "queued") };
  const groups = groupForemanTalk([first, reply("a"), second, reply("b"), other], turns);
  expect(groups).toHaveLength(2);
  expect(groups[0]).toMatchObject({ inboxId: "b", inboxIds: ["a", "b"], hiddenMessageIds: ["a"] });
  expect(groups[0].replies.map(m => m.id)).toEqual(["reply-a", "reply-b"]);
  expect(faultPresentation(second, turns.b)).toMatchObject({ label: "尚未恢复", automatic: false });
  expect(foremanTurnPresentation(second, undefined, turns.b).title).not.toContain("已完成");
  expect(faultPresentation(other, turns.c)).toMatchObject({ label: "正在自动恢复", automatic: true });
  expect(faultPresentation(source("b", 1, "verifying"), turns.b)?.progress).toContain("已重新启动");
  expect(faultPresentation(other, { ...turns.c, status: "paused" })?.automatic).toBe(false);
  expect(faultPresentation(second, { ...turns.b, businessStatus: "verified" })).toMatchObject({ label: "已通过验收", automatic: false });
  const linked = [first, second, other].map((message, idx) => ({ ...message, metadata: { ...message.metadata,
    fault_thread_id: "root", ...(idx === 2 && { run_id: "replacement", signal_id: "child" }) } }));
  expect(groupForemanTalk(linked, turns)).toHaveLength(1);
  expect(groupForemanTalk(linked, turns)[0].key).toEqual(groupForemanTalk(linked.slice(0, 1), turns)[0].key);
  expect(groupForemanTalk([...linked, { ...other, id: "foreign", metadata: { ...linked[2].metadata,
    inbox_id: "foreign", project_id: "unrelated" } }], turns)).toHaveLength(2);
  expect(faultPresentation({ ...second, role: "user" }, turns.b)).toBeUndefined();
  const history = mergeFaultHistory([second, first].map(message => ({ message, messages: [message, reply(message.id!)],
    foremanTurn: message === first ? turns.a : turns.b, retryAvailable: false })));
  expect(history).toHaveLength(1);
  expect(history[0].messages.map(m => m.id)).toEqual(["a", "reply-a", "b", "reply-b"]);
});

test("current recovery evidence supersedes a stale recheck receipt without implying acceptance", () => {
  const source = (phase: string, cancelled = false): TalkMessage => ({
    id: "source", role: "operator", metadata: { business_system_id: "system", run_id: "run", unit_run_id: "unit", signal_id: "signal",
      inbox_id: "original", fault_attempt: 1, fault_inbox_id: "current", fault_recovery: { phase, recheckCancelled: cancelled } },
  });
  const reason = "operator-fault-waiting-external";
  const previous = { ...turn("original", "source", "done"), businessReason: reason };
  const cancelled = faultPresentation(source("unresolved", true), previous);
  expect(cancelled).toMatchObject({ phase: "unresolved", progress: "复查已取消，业务尚未恢复", automatic: false });
  expect(runRecoveryLabel({ phase: "unresolved", recheckCancelled: true })).toBe("已取消复查 · 尚未恢复");
  expect(faultPresentation(source("processing"), previous)?.phase).toBe("processing");
  expect(faultPresentation(source("verifying"), { ...previous, businessStatus: "blocked_input" })?.phase).toBe("verifying");
  expect(faultPresentation(source("verified"), { ...previous, status: "failed" })?.phase).toBe("verified");
  expect(faultPresentation(source("waiting"), previous)?.phase).toBe("waiting");
  const wait = { registeredAt: "now", wakeAt: "after", dependency: "login", responsible: "owner", wakeOnEvidenceChange: true };
  expect(waitActionReason({ foremanReason: reason })).toBeUndefined();
  expect(waitActionReason({ foremanReason: reason, externalWait: wait })).toBe("已登记复查");
  expect(waitActionReason({ receipt: { outcome: "no_change", reason }, externalWait: { ...wait, cancelledAt: "now" } })).toBe("已取消复查");
  expect(waitActionReason({ foremanReason: reason, externalWait: { ...wait, status: "woken" } })).toBe("已唤醒复查");
});

test("an append follows the original inbox across workareas, including a selected plan execution", () => {
  const source = { id: "source", role: "user", metadata: { business_system_id: "a", project_id: "project" } };
  const root = turn("first", source.id, "processing");
  const reply = { id: "reply", role: "foreman", metadata: { inbox_id: root.id } };
  expect(foremanAppendScope(root.id, [reply, source], { source: root })).toEqual(source.metadata);
  const execution = { id: "execution", role: "user", metadata: { inbox_id: "exec", business_system_id: "b" } };
  const selected = { message: source, messages: [source, execution], foremanTurn: root, retryAvailable: false };
  expect(foremanAppendScope("exec", [], {}, selected)).toEqual({ business_system_id: "b", project_id: undefined });
  expect(foremanAppendScope(root.id, [], {}, selected)).toEqual(source.metadata);
  const global = { id: "global", role: "user", metadata: { inbox_id: "factory" } };
  expect(JSON.stringify(foremanAppendScope("factory", [global], {}))).toBe("{}");
});

test("an observing tab resumes a paused Foreman turn without regressing terminal turns", () => {
  const event = (status: ForemanTurn["status"]) => turn("same-inbox", "source", status);
  const paused = mergeForemanTurn({}, event("paused"), "foreman.message.paused");
  expect(mergeForemanTurn(paused, event("queued"))).toBe(paused);
  const resumed = mergeForemanTurn(paused, event("queued"), "foreman.message.resumed");
  expect(resumed.source.status).toBe("queued");
  const claimed = mergeForemanTurn(resumed, event("claimed"), "foreman.message.claimed");
  expect(claimed.source.status).toBe("claimed");
  expect(mergeForemanTurn(claimed, event("queued"), "foreman.message.resumed")).toBe(claimed);
  for (const terminal of ["cancelled", "done", "failed"] as const) {
    const completed = mergeForemanTurn(claimed, event(terminal));
    expect(mergeForemanTurn(completed, event("queued"), "foreman.message.resumed")).toBe(completed);
    expect(mergeForemanTurn(completed, event("queued"), "foreman.message.requeued").source.status).toBe("queued");
  }
});

test("a new session excludes late replies, older pages and linked plan execution without hiding new work", () => {
  const old = { id: "old", role: "user", body: "旧问题", metadata: { inbox_id: "before" } };
  const before = turn("before", old.id, "processing");
  const boundary = newForemanBoundary("2026-01-02T00:00:00.000Z", [old], { old: before }, []);
  const createdAt = "2026-01-02T00:01:00.000Z";
  const messages = [
    old,
    { id: "older", role: "user", createdAt: before.createdAt, metadata: { inbox_id: "older" } },
    { id: "late", role: "foreman", createdAt, metadata: { turn_id: "before" } },
    { id: "live-before", role: "foreman", metadata: { inbox_id: "before" } },
    { id: "execution", role: "user", createdAt, metadata: { inbox_id: "execution", foreman_plan_source: "before" } },
    { id: "new", role: "user", createdAt, metadata: { inbox_id: "new" } },
  ];
  const current = foremanConversation(messages, {}, [], boundary);
  expect(current.talk.map(message => message.id)).toEqual(["new"]);
  const active = { ...turn("before", old.id, "done"), cancellable: false };
  const restored = foremanConversation(messages, { old: active }, [], boundary,
    { message: old, messages: [old], foremanTurn: before, retryAvailable: false });
  expect(restored.talk.map(message => message.id)).toEqual(["old", "late", "live-before"]);
  expect(restored.turns.old.status).toBe("done");
  expect(orderTalkMessages(restored.talk, restored.turns).map(message => message.id)).toEqual(["old", "late"]);
});

test("a reopened conversation merges old replies and streams only the current follow-up", () => {
  const metadata = { inbox_id: "a" };
  const user = { id: "question", role: "user", createdAt: "2026-01-01T00:00:00.000Z", metadata };
  const reply = { id: "reply", role: "foreman", createdAt: "2026-01-01T00:00:01.000Z", metadata };
  const follow = { id: "follow", role: "user", createdAt: "2026-01-02T00:00:00.000Z", metadata };
  const live = { id: "live-a", role: "foreman", metadata };
  const item = { message: user, messages: [user, reply], foremanTurn: turn("a", user.id, "done"), retryAvailable: false };
  const boundary = newForemanBoundary("2026-01-01T01:00:00.000Z", [], {}, []);
  const other = { ...user, id: "other", metadata: { inbox_id: "b" } };
  const result = foremanConversation([reply, other, follow, live], { question: turn("a", user.id, "processing") }, [], boundary, item);
  expect(orderTalkMessages(result.talk, result.turns).map(({ id }) => id)).toEqual(["question", "reply", "follow", "live-a"]);
  const final = { ...reply, id: "final", createdAt: "2026-01-02T00:00:01.000Z" };
  expect(orderTalkMessages([...result.talk, final], result.turns).map(({ id }) => id)).toEqual(["question", "reply", "follow", "final"]);
});

test("merges a confirmed plan execution into the original conversation", () => {
  const planSource: TalkMessage = {
    id: "plan-source",
    role: "user",
    body: "规划视频流水线",
    createdAt: "2026-01-01T00:00:00.000Z",
    metadata: { inbox_id: "plan-inbox" },
  };
  const planReply: TalkMessage = {
    id: "plan-reply",
    role: "foreman",
    body: "已形成计划",
    createdAt: "2026-01-01T00:00:01.000Z",
    metadata: { inbox_id: "plan-inbox" },
  };
  const executionSource: TalkMessage = {
    id: "execution-source",
    role: "user",
    body: "执行以下已确认的计划。",
    createdAt: "2026-01-01T00:00:02.000Z",
    metadata: { inbox_id: "execution-inbox", foreman_plan_source: "plan-inbox" },
  };
  const executionReply: TalkMessage = {
    id: "execution-reply",
    role: "foreman",
    body: "开始执行",
    createdAt: "2026-01-01T00:00:03.000Z",
    metadata: { inbox_id: "execution-inbox" },
  };
  const turns = {
    planSource: turn("plan-inbox", "plan-source", "done"),
    executionSource: turn("execution-inbox", "execution-source", "processing"),
  };

  const [group] = groupForemanTalk([planSource, planReply, executionSource, executionReply], turns);

  expect(group.key).toBe("plan-inbox");
  expect(group.inboxIds).toEqual(["plan-inbox", "execution-inbox"]);
  expect(group.executionInboxId).toBe("execution-inbox");
  expect(group.turn?.id).toBe("execution-inbox");
  expect(group.source?.id).toBe("plan-source");
  expect(group.sources.map((message) => message.id)).toEqual(["plan-source", "execution-source"]);
  expect(group.replies.map((message) => message.id)).toEqual(["plan-reply", "execution-reply"]);
  expect(group.messages.map((message) => message.id)).toEqual([
    "plan-source", "plan-reply", "execution-source", "execution-reply",
  ]);
  expect(group.hiddenMessageIds).toEqual(["execution-source"]);
});
test("keeps a user follow-up in an execution inbox visible", () => {
  const messages: TalkMessage[] = [
    { id: "plan-source", role: "user", body: "规划", createdAt: "2026-01-01T00:00:00.000Z", metadata: { inbox_id: "plan-inbox" } },
    { id: "plan-reply", role: "foreman", body: "计划", createdAt: "2026-01-01T00:00:01.000Z", metadata: { inbox_id: "plan-inbox" } },
    { id: "execution-source", role: "user", body: "执行以下已确认的计划。\n\n步骤", createdAt: "2026-01-01T00:00:02.000Z", metadata: { inbox_id: "execution-inbox", foreman_plan_source: "plan-inbox" } },
    { id: "follow-up", role: "user", body: "补充一个修改意见", createdAt: "2026-01-01T00:00:03.000Z", metadata: { inbox_id: "execution-inbox", foreman_plan_source: "plan-inbox" } },
  ];
  const turns = {
    planSource: turn("plan-inbox", "plan-source", "done"),
    executionSource: turn("execution-inbox", "execution-source", "processing"),
  };

  const [group] = groupForemanTalk(messages, turns);

  expect(group.hiddenMessageIds).toEqual(["execution-source"]);
  expect(group.messages.map((message) => message.id)).toEqual(["plan-source", "plan-reply", "execution-source", "follow-up"]);
});

test("uses the persisted execution inbox link when the generated prompt is missing", () => {
  const messages: TalkMessage[] = [
    { id: "plan-source", role: "user", body: "规划", createdAt: "2026-01-01T00:00:00.000Z", metadata: { inbox_id: "plan-inbox" } },
    { id: "plan-reply", role: "foreman", body: "计划", createdAt: "2026-01-01T00:00:01.000Z", metadata: { inbox_id: "plan-inbox" } },
    { id: "execution-reply", role: "foreman", body: "执行输出", createdAt: "2026-01-01T00:00:03.000Z", metadata: { inbox_id: "execution-inbox" } },
  ];
  const turns = {
    planSource: turn("plan-inbox", "plan-source", "done"),
    executionSource: turn("execution-inbox", "execution-reply", "processing"),
  };

  const [group] = groupForemanTalk(messages, turns, { "execution-inbox": "plan-inbox" });

  expect(group.inboxIds).toEqual(["plan-inbox", "execution-inbox"]);
  expect(group.executionInboxId).toBe("execution-inbox");
  expect(group.replies.map((message) => message.id)).toEqual(["plan-reply", "execution-reply"]);
});

test("keeps tool and mailbox traces from every inbox in a merged plan conversation", () => {
  const events = new Map([
    ["plan-inbox", [{ id: "plan-tool", seq: 10, kind: "tool" as const, title: "计划读取", status: "已完成" }]],
    ["execution-inbox", [{ id: "execution-tool", seq: 12, kind: "tool" as const, title: "执行写入", status: "已完成" }]],
  ]);
  expect(foremanTimelineForInboxes(["plan-inbox", "execution-inbox"], events).map(({ id }) => id))
    .toEqual(["plan-tool", "execution-tool"]);
});

test("reopening streamed replies shows each answer once with its own tool and mailbox traces", () => {
  const first = { id: "reply", role: "foreman", body: "整理完成", createdAt: "2026-01-01T00:00:02.000Z" };
  const second = { id: "reply2", role: "foreman", body: "已导出", createdAt: "2026-01-01T00:00:05.000Z" };
  const events = [
    { kind: "tool" as const, id: "read", title: "读取", status: "已完成", at: "2026-01-01T00:00:01.000Z" },
    { kind: "output" as const, id: "delta", body: "整理完成已导出", title: "输出", status: "输出中" },
    { kind: "mailbox" as const, id: "export", title: "导出", status: "已完成", at: "2026-01-01T00:00:04.000Z" },
  ];
  for (const latest of [second, { ...second, id: "live-a", createdAt: undefined }]) {
    const timelines = timelinesForReplies([first, { role: "user", body: "导出" }, latest], events);
    expect(timelines.get(first)).toEqual([events[0]]);
    expect(timelines.get(latest)).toEqual([events[2]]);
  }
  expect(timelinesForReplies([first], events).get(first)).toEqual(events);
});

test("keeps a follow-up after the existing Foreman reply in one inbox", () => {
  const messages: TalkMessage[] = [
    { id: "source", role: "user", body: "规划", createdAt: "2026-01-01T00:00:00.000Z", metadata: { inbox_id: "inbox" } },
    { id: "plan-reply", role: "foreman", body: "计划", createdAt: "2026-01-01T00:00:01.000Z", metadata: { inbox_id: "inbox" } },
    { id: "follow-up", role: "user", body: "修改意见", createdAt: "2026-01-01T00:00:02.000Z", metadata: { inbox_id: "inbox" } },
    { id: "follow-up-reply", role: "foreman", body: "继续输出", createdAt: "2026-01-01T00:00:03.000Z", metadata: { inbox_id: "inbox" } },
  ];
  const ordered = orderTalkMessages(messages, { inbox: turn("inbox", "source", "done") });
  expect(ordered.map((message) => message.id)).toEqual(["source", "plan-reply", "follow-up", "follow-up-reply"]);
});

test("orders late execution replies after the original plan conversation", () => {
  const messages: TalkMessage[] = [
    { id: "first", role: "user", body: "第一句话", createdAt: "2026-01-01T00:00:00.000Z", metadata: { inbox_id: "plan" } },
    { id: "plan-reply", role: "foreman", body: "已形成计划", createdAt: "2026-01-01T00:00:05.000Z", metadata: { inbox_id: "plan" } },
    { id: "execution", role: "foreman", body: "执行输出", createdAt: "2026-01-01T00:00:20.000Z", metadata: { inbox_id: "execution" } },
    { id: "second", role: "user", body: "补充信息", createdAt: "2026-01-01T00:00:10.000Z", metadata: { inbox_id: "plan" } },
  ];
  const turns = {
    first: { ...turn("plan", "first", "done"), createdAt: "2026-01-01T00:00:00.000Z" },
    execution: { ...turn("execution", "execution", "processing"), createdAt: "2026-01-01T00:00:15.000Z" },
  };
  const ordered = orderTalkMessages(messages, turns);
  expect(ordered.map((message) => message.id)).toEqual(["first", "plan-reply", "second", "execution"]);
});

test("keeps a plan card after the first user message when plan timing is unavailable", () => {
  const messages: TalkMessage[] = [
    { id: "first-reply", role: "foreman", body: "计划说明" },
    { id: "first-user", role: "user", body: "最开始的问题" },
  ];
  expect(planInsertAfterIndex(messages, undefined)).toBe(1);
});

test("uses the plan event time to place the plan before later execution output", () => {
  const messages: TalkMessage[] = [
    { id: "source", role: "user", body: "开始", createdAt: "2026-01-01T00:00:00.000Z" },
    { id: "reply", role: "foreman", body: "说明", createdAt: "2026-01-01T00:00:05.000Z" },
    { id: "execution", role: "foreman", body: "执行", createdAt: "2026-01-01T00:00:20.000Z" },
  ];
  expect(planInsertAfterIndex(messages, Date.parse("2026-01-01T00:00:06.000Z"))).toBe(1);
});
