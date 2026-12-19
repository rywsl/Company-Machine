import type { ForemanHistoryItem, ForemanPlan, ForemanTurn, TalkMessage } from "./types";
import { createContext } from "react";
import { faultThreadKey, isForemanReply } from "./foreman-turn-presentation";

export const FaultRefresh = createContext<() => void>(() => {});

export function recoveryEvent(type: string) {
  return /^(?:operator\.fault\.external_|foreman\.message\.(?:done|completed|failed|cancelled|paused|resumed|requeued)|(?:operator\.|business[.-])?run\.(?:completed|failed|cancelled|retried|rebuilt|resumed)|human-action\.|business\.resource\.(?:bound|revoked)|operator\.permission\.responded|operator\.signal\.recovered)/.test(type);
}

// The live endpoint returns a limited message window. A selected history page can
// precede it. Resolve only matching operator sources, never substitute another run.
export async function faultUpdates(sources: TalkMessage[], recent: TalkMessage[],
  loadPage: (cursor?: string) => Promise<{ items: ForemanHistoryItem[]; nextCursor: string | null }>,
  initialCursor?: string) {
  const remaining = new Map(sources.filter(item => item.id && faultThreadKey(item)).map(item => [item.id!, item]));
  const updates = new Map<string, TalkMessage>();
  const collect = (message: TalkMessage) => {
    const source = message.id && remaining.get(message.id);
    if (!source || faultThreadKey(source) !== faultThreadKey(message)) return;
    remaining.delete(message.id!);
    updates.set(message.id!, message);
  };
  for (const message of recent) collect(message);
  let cursor = initialCursor;
  while (remaining.size) {
    const page = await loadPage(cursor);
    for (const item of page.items) collect(item.message);
    if (!page.nextCursor || cursor === page.nextCursor || !page.items.length) break;
    const oldest = page.items.at(-1)?.message.createdAt;
    if (oldest && [...remaining.values()].every(source => !source.createdAt || source.createdAt > oldest)) break;
    cursor = page.nextCursor;
  }
  return updates;
}

export function talkInboxId(message: TalkMessage, turns: Record<string, ForemanTurn>): string | undefined {
  const explicit = message.metadata?.inbox_id ?? message.metadata?.turn_id;
  return typeof explicit === "string" ? explicit : message.id ? turns[message.id]?.id : undefined;
}

// An append belongs to the original turn even when it started outside any unit.
// The execution prompt can have a different inbox from the selected plan.
export function foremanAppendScope(inboxId: string, talk: TalkMessage[], turns: Record<string, ForemanTurn>, selected?: ForemanHistoryItem) {
  const matches = (message: TalkMessage) => !isForemanReply(message) && talkInboxId(message, turns) === inboxId;
  const source = selected?.messages.find(matches) ?? talk.find(matches) ?? selected?.message;
  const metadata = source?.metadata;
  return {
    business_system_id: typeof metadata?.business_system_id === "string" ? metadata.business_system_id : undefined,
    project_id: typeof metadata?.project_id === "string" ? metadata.project_id : undefined,
  };
}

export interface ForemanBoundary {
  resetAt: string;
  inboxes: Set<string>;
  messages: Set<string>;
}

// A delta only carries the inbox ID. Route it through its known source,
// including when the source has fallen out of the global live window.
export function sessionTranscript(sessionId: string | undefined, saved: ForemanHistoryItem[],
  live: TalkMessage[], changes: Record<string, ForemanTurn>, updates: ForemanPlan[]) {
  const turns: Record<string, ForemanTurn> = {};
  const messages = new Map<string | TalkMessage, TalkMessage>();
  const plans = new Map<string, ForemanPlan>();
  const ids = new Set<string>();
  for (const item of [...saved].reverse()) {
    if (item.message.metadata?.foreman_session_id !== sessionId) continue;
    for (const turn of [item.foremanTurn, item.executionTurn]) if (turn) turns[turn.messageId] = turn;
    if (item.plan) plans.set(item.plan.inboxId, item.plan);
    for (const message of item.messages) messages.set(message.id ?? message, message);
  }
  for (const message of live) {
    if (message.metadata?.foreman_session_id === sessionId && !message.id?.startsWith("live-")) messages.set(message.id ?? message, message);
  }
  for (const message of messages.values()) {
    const id = talkInboxId(message, changes) ?? talkInboxId(message, turns);
    if (id) ids.add(id);
  }
  for (const message of live) if (message.id?.startsWith("live-") && ids.has(talkInboxId(message, changes) ?? "")) messages.set(message.id, message);
  for (const turn of Object.values(changes)) if (ids.has(turn.id)) turns[turn.messageId] = turn;
  for (const plan of updates) if (ids.has(plan.inboxId)) plans.set(plan.inboxId, plan);
  return { talk: [...messages.values()], turns, plans: [...plans.values()] };
}

export function newForemanBoundary(resetAt: string, talk: TalkMessage[], turns: Record<string, ForemanTurn>, plans: ForemanPlan[]): ForemanBoundary {
  const inboxes = new Set(Object.values(turns).map(turn => turn.id));
  const messages = new Set<string>();
  for (const message of talk) {
    const id = talkInboxId(message, turns);
    if (id) inboxes.add(id);
    else if (message.id) messages.add(message.id);
  }
  for (const plan of plans) {
    inboxes.add(plan.inboxId);
    if (plan.executionInboxId) inboxes.add(plan.executionInboxId);
  }
  return { resetAt, inboxes, messages };
}

export function foremanConversation(talk: TalkMessage[], turns: Record<string, ForemanTurn>, plans: ForemanPlan[],
  boundary: ForemanBoundary, selected?: ForemanHistoryItem) {
  if (selected) {
    const root = selected.foremanTurn.id;
    const plan = plans.find(item => item.inboxId === root) ?? selected.plan;
    const ids = new Set([root, plan?.executionInboxId, selected.executionTurn?.id].filter((id): id is string => Boolean(id)));
    const fault = faultThreadKey(selected.message);
    if (fault) {
      for (const message of [...selected.messages, ...talk]) {
        if (faultThreadKey(message) !== fault) continue;
        const id = talkInboxId(message, turns);
        if (id) ids.add(id);
      }
    }
    const related = Object.values(turns).filter(turn => ids.has(turn.id));
    const combined: Record<string, ForemanTurn> = {};
    for (const turn of [selected.foremanTurn, selected.executionTurn, ...related]) {
      if (turn) combined[turn.messageId] = turn;
    }
    // The live window can omit older messages, even the start of the selected conversation.
    const messages = new Map(selected.messages.map(message => [message.id, message]));
    for (const message of talk) {
      if (ids.has(talkInboxId(message, combined) ?? "")) messages.set(message.id, message);
    }
    return { talk: [...messages.values()], turns: combined, plans: plan ? [plan] : [] };
  }

  const excluded = new Set(boundary.inboxes);
  const beforeReset = (at?: string) => Boolean(boundary.resetAt && at && at < boundary.resetAt);
  for (const turn of Object.values(turns)) {
    if (turn.status === "cancelled" || beforeReset(turn.createdAt ?? turn.queuedAt)) excluded.add(turn.id);
  }
  for (const message of talk) {
    const id = talkInboxId(message, turns);
    const planId = message.metadata?.foreman_plan_source;
    if (id && (beforeReset(message.createdAt ?? message.at) || (typeof planId === "string" && excluded.has(planId)))) excluded.add(id);
  }
  for (const plan of plans) {
    if (plan.executionInboxId && excluded.has(plan.inboxId)) excluded.add(plan.executionInboxId);
  }
  const visible = talk.filter(message => !excluded.has(talkInboxId(message, turns) ?? "")
    && !boundary.messages.has(message.id ?? "") && !beforeReset(message.createdAt ?? message.at));
  return { talk: visible, turns, plans };
}

export type TalkTurnGroup = {
  key: string;
  inboxId?: string;
  turn?: ForemanTurn;
  source?: TalkMessage;
  /** All user messages in this continuous Foreman conversation. */
  sources: TalkMessage[];
  replies: TalkMessage[];
  /** Messages in chronological order, including generated execution prompts. */
  messages: TalkMessage[];
  /** Inbox ids projected into this continuous conversation. */
  inboxIds: string[];
  executionInboxId?: string;
  executionTurn?: ForemanTurn;
  /** Generated plan execution prompts remain in history but are hidden in the chat. */
  hiddenMessageIds: string[];
};

function time(value?: string) {
  const parsed = value ? Date.parse(value) : Number.NaN;
  return Number.isFinite(parsed) ? parsed : undefined;
}

function messageTime(message: TalkMessage): number | undefined {
  if (message.id?.startsWith("live-")) return Number.MAX_SAFE_INTEGER;
  return time(message.createdAt) ?? time(message.at);
}

function isPlanExecutionSource(message: TalkMessage): boolean {
  return message.role !== "foreman"
    && typeof message.metadata?.foreman_plan_source === "string"
    && /^执行以下已确认的计划(?:。|\n|$)/u.test(String(message.body ?? "").trim());
}

function mergePlanExecutionGroups(groups: TalkTurnGroup[], turns: Record<string, ForemanTurn>, executionPlanSources: Record<string, string>): TalkTurnGroup[] {
  const byInbox = new Map(groups.flatMap((group) => group.inboxId ? [[group.inboxId, group] as const] : []));
  const merged = new Set<string>();
  for (const execution of groups) {
    if (!execution.inboxId) continue;
    const source = execution.sources.find((message) => isPlanExecutionSource(message));
    const planInboxId = typeof source?.metadata?.foreman_plan_source === "string"
      ? source.metadata.foreman_plan_source
      : executionPlanSources[execution.inboxId];
    const target = planInboxId ? byInbox.get(planInboxId) : undefined;
    if (!target || target === execution) continue;
    target.messages.push(...execution.messages);
    target.sources.push(...execution.sources);
    target.replies.push(...execution.replies);
    target.inboxIds.push(...execution.inboxIds);
    target.executionInboxId = execution.inboxId;
    target.executionTurn = execution.turn;
    target.turn = execution.turn ?? target.turn;
    target.hiddenMessageIds.push(...execution.sources.filter(isPlanExecutionSource).flatMap((message) => message.id ? [message.id] : []));
    target.messages.sort((left, right) => {
      const leftTime = messageTime(left) ?? Number.MIN_SAFE_INTEGER;
      const rightTime = messageTime(right) ?? Number.MIN_SAFE_INTEGER;
      return leftTime - rightTime || (left.role === "foreman" ? 1 : 0) - (right.role === "foreman" ? 1 : 0);
    });
    target.sources.sort((left, right) => (messageTime(left) ?? Number.MIN_SAFE_INTEGER) - (messageTime(right) ?? Number.MIN_SAFE_INTEGER));
    target.replies.sort((left, right) => (messageTime(left) ?? Number.MIN_SAFE_INTEGER) - (messageTime(right) ?? Number.MIN_SAFE_INTEGER));
    merged.add(execution.key);
  }
  return groups.filter((group) => !merged.has(group.key));
}

/** A follow-up changes the active inbox. Keep the transcript and trace IDs of every round. */
function mergeFaultThreads(ordered: TalkTurnGroup[]) {
  const current = new Map<string, TalkTurnGroup>();
  const result: TalkTurnGroup[] = [];
  for (const group of ordered) {
    const key = faultThreadKey(group.source);
    const previous = key && current.get(key);
    if (!key || !previous) {
      if (key) {
        group.key = "fault:" + key;
        current.set(key, group);
      }
      result.push(group);
      continue;
    }
    const source = previous.source;
    if (source?.id) previous.hiddenMessageIds.push(source.id);
    previous.inboxIds.push(...group.inboxIds);
    previous.sources.push(...group.sources);
    previous.replies.push(...group.replies);
    previous.messages.push(...group.messages);
    previous.messages.sort((a, b) => (messageTime(a) ?? 0) - (messageTime(b) ?? 0));
    previous.source = group.source;
    previous.inboxId = group.inboxId;
    previous.turn = group.turn;
  }
  return result;
}

export function mergeFaultHistory(items: ForemanHistoryItem[]) {
  const current = new Map<string, ForemanHistoryItem>();
  const result: ForemanHistoryItem[] = [];
  // Cursor pages are newest first. Never merge user conversations or unrelated attempts.
  for (const item of items) {
    const key = faultThreadKey(item.message);
    const latest = key && current.get(key);
    if (latest) {
      latest.messages = [...item.messages, ...latest.messages];
    } else {
      const copy = { ...item };
      if (key) current.set(key, copy);
      result.push(copy);
    }
  }
  return result;
}

export function groupForemanTalk(messages: TalkMessage[], turns: Record<string, ForemanTurn>, executionPlanSources: Record<string, string> = {}): TalkTurnGroup[] {
  const turnsByInbox = new Map(Object.values(turns).map(turn => [turn.id, turn]));
  const groups = new Map<string, TalkTurnGroup>();
  for (const [index, message] of messages.entries()) {
    const inboxId = talkInboxId(message, turns);
    const key = inboxId ?? `unlinked:${message.id ?? index}`;
    let group = groups.get(key);
    if (!group) {
      group = {
        key,
        inboxId,
        turn: inboxId ? turnsByInbox.get(inboxId) : undefined,
        replies: [],
        sources: [],
        messages: [],
        inboxIds: inboxId ? [inboxId] : [],
        hiddenMessageIds: [],
      };
      groups.set(key, group);
    }
    group.messages.push(message);
    if (isForemanReply(message)) group.replies.push(message);
    else {
      group.sources.push(message);
      if (!group.source) group.source = message;
    }
  }
  const projected = mergePlanExecutionGroups([...groups.values()], turns, executionPlanSources);
  const chronological = projected.map(group => {
    const { turn, source } = group;
    const standalone = !group.inboxId ? group.replies[0] : undefined;
    const started = time(turn?.createdAt) ?? time(source?.createdAt) ?? time(source?.at) ?? time(turn?.queuedAt)
      ?? time(standalone?.createdAt) ?? time(standalone?.at);
    return { group, when: started ?? Number.MIN_SAFE_INTEGER };
  });
  return mergeFaultThreads(chronological.sort((a, b) => a.when - b.when || a.group.key.localeCompare(b.group.key)).map(item => item.group));
}
