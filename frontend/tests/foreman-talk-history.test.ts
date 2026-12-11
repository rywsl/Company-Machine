import { expect, test } from "bun:test";
import { groupForemanTalk } from "../src/foreman-talk-history";
import { orderTalkMessages } from "../src/components/ForemanCopilotDock";
import type { ForemanTurn, TalkMessage } from "../src/types";

function turn(id: string, messageId: string, status: ForemanTurn["status"]): ForemanTurn {
  return { id, messageId, status, cancellable: status === "queued", createdAt: "2026-01-01T00:00:00.000Z" };
}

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
