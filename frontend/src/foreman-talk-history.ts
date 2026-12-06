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
  const parsed = value ? Date.parse(value) : Number.NaN;
  return Number.isFinite(parsed) ? parsed : undefined;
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
  const chronological = [...groups.values()].map(group => {
    const { turn, source } = group;
    const standalone = !group.inboxId ? group.replies[0] : undefined;
    const started = time(turn?.createdAt) ?? time(source?.createdAt) ?? time(source?.at) ?? time(turn?.queuedAt)
      ?? time(standalone?.createdAt) ?? time(standalone?.at);
    return { group, when: started ?? Number.MIN_SAFE_INTEGER };
  });
  return chronological.sort((a, b) => a.when - b.when || a.group.key.localeCompare(b.group.key)).map(item => item.group);
}
