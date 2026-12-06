import type { ForemanTurn, TalkMessage } from "./types";
import { isForemanReply } from "./foreman-turn-presentation";

export function talkInboxId(message: TalkMessage, turns: Record<string, ForemanTurn>): string | undefined {
  const explicit = message.metadata?.inbox_id;
  return typeof explicit === "string" ? explicit : message.id ? turns[message.id]?.id : undefined;
}

export type TalkTurnGroup = {
  key: string;
  inboxId?: string;
  turn?: ForemanTurn;
  source?: TalkMessage;
  replies: TalkMessage[];
};

function time(value?: string) {
  return value ? Date.parse(value) || 0 : 0;
}

export function groupForemanTalk(messages: TalkMessage[], turns: Record<string, ForemanTurn>): TalkTurnGroup[] {
  const turnsByInbox = new Map(Object.values(turns).map(turn => [turn.id, turn]));
  const groups = new Map<string, TalkTurnGroup>();
  for (const [index, message] of messages.entries()) {
    const inboxId = talkInboxId(message, turns);
    const key = inboxId ?? `unlinked:${message.id ?? index}`;
    let group = groups.get(key);
    if (!group) {
      group = { key, inboxId, turn: inboxId ? turnsByInbox.get(inboxId) : undefined, replies: [] };
      groups.set(key, group);
    }
    if (isForemanReply(message)) group.replies.push(message);
    else group.source = message;
  }
  const ranked = [...groups.values()].map(group => {
    const { turn, source } = group;
    const status = turn?.status;
    const done = status === "done" || status === "completed";
    const active = status ? ["queued", "claimed", "processing", "waiting_foreman", "waiting_foreman_runtime"].includes(status)
      : group.replies.some(reply => reply.id?.startsWith("live-"));
    const last = group.replies.at(-1);
    const queued = time(turn?.queuedAt ?? source?.createdAt ?? source?.at);
    const ended = time(turn?.completedAt ?? last?.createdAt ?? last?.at);
    return { group, rank: active ? 0 : done ? 2 : 1, when: active ? queued : ended || queued };
  });
  return ranked.sort((a, b) => a.rank - b.rank || a.when - b.when).map(item => item.group);
}
