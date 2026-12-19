import { itemCount, tr, byLocale } from "../translations";
import { documentLocale, useLocale } from "../locale";
import { foremanConversation, groupForemanTalk, newForemanBoundary, sessionTranscript, talkInboxId } from "../foreman-talk-history";
import { ConflictReview, SessionList, sessionTitle, type Session, type SessionPage } from "./ForemanSessions";
import { api } from "../api";
import { orderCatalogModels } from "../model-catalog-order";
import { faultPresentation, foremanReasonLabel, foremanTurnPresentation, foremanTurnStatus, foremanTurnStatusLabel, isForemanReply } from "../foreman-turn-presentation";
import { thinkingLabel, useThinkingOptions } from "../useThinkingOptions";
import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactElement, type ReactNode, type RefObject } from "react";
import type { ForemanDraft } from "../foreman-draft";
import type {
  Bootstrap,
  ContextReference,
  EventRecord,
  ForemanPlan,
  ForemanTurn,
  HumanActionCard,
  SecretRecord,
  TalkMessage,
} from "../types";
import { humanActionLabel } from "./PassiveActionCard";
import { isProjectUploadCard } from "../project-upload";
import { ReferenceChipBar } from "./ReferenceChipBar";
import { MarkdownRenderer } from "./MarkdownRenderer";
import { MentionPicker } from "./MentionPicker";
import { ApiError, continueForemanSession, getForemanTimeline, pauseForemanTurn, resumeForemanTurn, retryCancelledForemanSession } from "../api";
import type { WebScope } from "../api";
import { ForemanHistoryList } from "./ForemanHistoryList";
import { t, type Locale } from "../i18n";
import { statusLabel } from "../status-labels";
import { ForemanPlanCard, ForemanPlanIcon } from "./ForemanPlanCard";
import { ForemanTrace, timelineClock, type ForemanTraceDetail, type ForemanTraceItem } from "./ForemanTrace";
import { foremanPlanMarkdown } from "../../../backend/src/foreman-plan-markdown";


const businessOutcomeLabels = byLocale((locale): Record<string, string> => ({
  not_started: tr(locale, "业务尚未执行"),
  in_progress: tr(locale, "业务执行中"),
  applied: tr(locale, "业务已落库"),
  diagnosis_pending: tr(locale, "故障待继续诊断"),
  verification_pending: tr(locale, "已执行操作，等待业务验证"),
  verified: tr(locale, "业务已验证恢复"),
  no_change: tr(locale, "对话完成，未产生业务变更"),
  blocked_environment: tr(locale, "环境阻塞，业务未执行"),
  blocked_input: tr(locale, "等待业务输入"),
  failed: tr(locale, "业务执行失败"),
}));

function businessOutcomeLabel(status?: string, locale = documentLocale()): string {
  return status ? businessOutcomeLabels[locale][status] ?? status : "";
}

export function orderTalkMessages(messages: TalkMessage[], turns: Record<string, ForemanTurn>): TalkMessage[] {
  const turnsByInbox = new Map(Object.values(turns).map((turn) => [turn.id, turn]));
  // A saved reply from before a follow-up must not hide the next streaming reply.
  const lastSaved = new Map<string, TalkMessage>();
  for (const message of messages) {
    const id = talkInboxId(message, turns);
    if (!id || message.id?.startsWith("live-")) continue;
    const prior = lastSaved.get(id);
    if (!prior || (message.createdAt ?? message.at ?? "") >= (prior.createdAt ?? prior.at ?? "")) lastSaved.set(id, message);
  }
  const order = messages.filter((message) =>
    !message.id?.startsWith("live-") || lastSaved.get(talkInboxId(message, turns) ?? "")?.role !== "foreman").map((message, index) => {
    const inboxId = talkInboxId(message, turns);
    const turn = inboxId ? turnsByInbox.get(inboxId) : undefined;
    const timestamp = Date.parse(String(message.createdAt ?? message.at ?? turn?.queuedAt ?? turn?.startedAt ?? ""));
    return { message, inboxId, index, timestamp: Number.isFinite(timestamp) ? timestamp : undefined, human: message.role === "user" || message.role === "human" };
  });
  const sourceMessages = new Map(order.flatMap((item) => item.human && item.inboxId ? [[item.inboxId, item]] : []));
  return order
    .map((item) => {
      const source = item.inboxId ? sourceMessages.get(item.inboxId) : undefined;
      const time = item.message.id?.startsWith("live-") ? Number.MAX_SAFE_INTEGER : item.timestamp ?? source?.timestamp ?? item.index;
      return { ...item, time };
    })
    .sort((left, right) => left.time - right.time || Number(right.human) - Number(left.human) || left.index - right.index)
    .map(({ message }) => message);
}


type ForemanTimelineItem = (ForemanTraceItem | {
  id: string;
  kind: "output";
  body?: string;
  title: string;
  status: string;
  at?: string;
}) & { seq?: number };

export function collectForemanTimeline(logs: EventRecord[], locale = documentLocale()): Map<string, ForemanTimelineItem[]> {
  const byInbox = new Map<string, ForemanTimelineItem[]>();
  for (const log of logs) {
    const data = log.data ?? {};
    const inboxId = typeof data.inboxId === "string" ? data.inboxId : typeof data.inbox_id === "string" ? data.inbox_id : undefined;
    if (!inboxId) continue;
    const list = byInbox.get(inboxId) ?? [];
    if (log.kind === "foreman.reply.delta" && typeof data.text === "string" && data.text) {
      const last = list.at(-1);
      if (last?.kind === "output") {
        last.body += data.text;
      } else {
        list.push({ id: log.id, seq: log.seq, kind: "output", body: data.text, title: tr(locale, "Foreman 输出"), status: tr(locale, "输出中"), at: log.at });
      }
      byInbox.set(inboxId, list);
      continue;
    }
    const detail = data.detail && typeof data.detail === "object" && !Array.isArray(data.detail) ? data.detail as ForemanTraceDetail : undefined;
    if (log.kind === "foreman.mailbox.op") {
      const op = typeof data.op === "string" ? data.op : "mailbox.op";
      const target = typeof data.target === "string" && data.target ? ` (${data.target})` : "";
      list.push({
        id: log.id,
        seq: log.seq,
        kind: "mailbox",
        title: op + target,
        status: data.ok === false ? "failed" : String(data.effect ?? "returned"),
        errorCode: data.ok === false && typeof data.code === "string" ? data.code : undefined,
        at: typeof data.startedAt === "string" ? data.startedAt : undefined,
        completedAt: typeof data.completedAt === "string" ? data.completedAt : log.at,
        detail,
        failed: data.ok === false,
      });
      byInbox.set(inboxId, list);
      continue;
    }
    if (log.kind !== "foreman.session.tool.started" && log.kind !== "foreman.session.tool.finished") continue;
    const toolName = typeof data.toolName === "string" && data.toolName ? data.toolName : "Harness Tool";
    const callId = typeof data.toolCallId === "string" ? data.toolCallId : typeof data.callId === "string" ? data.callId : undefined;
    const finished = log.kind === "foreman.session.tool.finished";
    const status = finished ? String(data.toolStatus ?? "completed") : data.toolStatus === "pending" ? "pending" : "in_progress";
    const failed = status === "failed" || status === "denied";
    const pending = list.find((item): item is ForemanTraceItem =>
      item.kind === "tool" && (item.status === "in_progress" || item.status === "pending") &&
      (callId && item.callId ? callId === item.callId : finished && toolName === item.title));
    if (pending) {
      if (detail) pending.detail = {
        ...pending.detail,
        ...detail,
        truncated: pending.detail?.truncated || detail.truncated,
      };
      pending.status = status;
      if (finished) Object.assign(pending, { completedAt: log.at, failed });
    } else list.push({
      id: log.id, seq: log.seq, kind: "tool", title: toolName, status, callId, detail, failed,
      at: finished ? undefined : log.at,
      completedAt: finished ? log.at : undefined,
    });
    byInbox.set(inboxId, list);
  }
  return byInbox;
}

/** Returns one chronological trace for a conversation that spans inboxes. */
export function foremanTimelineForInboxes(
  inboxIds: string[],
  timelineByInbox: ReadonlyMap<string, ForemanTimelineItem[]>,
): ForemanTimelineItem[] {
  return inboxIds.flatMap((inboxId) => timelineByInbox.get(inboxId) ?? []).sort((left, right) => {
    if (left.seq !== undefined && right.seq !== undefined) return left.seq - right.seq;
    if (left.seq !== undefined) return -1;
    if (right.seq !== undefined) return 1;
    return (Date.parse(left.at ?? "") || 0) - (Date.parse(right.at ?? "") || 0);
  });
}

export function timelinesForReplies(messages: TalkMessage[], events: ForemanTimelineItem[]) {
  const replies = messages.filter(isForemanReply);
  const timelines = new Map<TalkMessage, ForemanTimelineItem[]>();
  if (replies.length <= 1) {
    if (replies.length) timelines.set(replies[0], events);
    return timelines;
  }
  // Consecutive deltas in a reused inbox can span several answers. Each
  // saved or streaming reply already carries its own body. Keep traces once,
  // with the first answer completed after the operation.
  const last = replies.at(-1)!;
  for (const event of events) {
    if (event.kind === "output") continue;
    const at = event.at ?? event.completedAt;
    const reply = (at && replies.find(message => (message.createdAt ?? message.at ?? "") >= at)) || last;
    const items = timelines.get(reply) ?? [];
    items.push(event);
    timelines.set(reply, items);
  }
  return timelines;
}

function linkedRun(source?: TalkMessage) {
  const { business_system_id, run_id, unit_run_id } = source?.metadata ?? {};
  if (typeof business_system_id === "string" && typeof run_id === "string") {
    return { systemId: business_system_id, runId: run_id, unitRunId: typeof unit_run_id === "string" ? unit_run_id : undefined };
  }
}

function groupForemanTimeline(items: ForemanTimelineItem[]): ForemanTimelineItem[][] {
  const groups: ForemanTimelineItem[][] = [];
  for (const item of items) {
    const previous = groups.at(-1);
    if (item.kind !== "output" && previous && previous[0].kind !== "output") previous.push(item);
    else groups.push([item]);
  }
  return groups;
}

function conversationOutsidePlan(text: string, plan?: ForemanPlan): string {
  if (!plan) return text;
  const prose = foremanPlanMarkdown(text).prose.trim();
  return prose === plan.body.trim() ? "" : prose;
}

function messageTimestamp(message: TalkMessage | undefined, turn?: ForemanTurn): string | undefined {
  return message?.createdAt ?? message?.at ?? turn?.lastEventAt ?? turn?.startedAt ?? turn?.queuedAt;
}

export function planInsertAfterIndex(messages: TalkMessage[], planAt: number | undefined, turn?: ForemanTurn): number {
  if (!messages.length) return -1;
  const firstUserIndex = messages.findIndex((message) => !isForemanReply(message));
  const fallback = firstUserIndex >= 0 ? firstUserIndex : -1;
  if (planAt === undefined) return fallback;
  const timedIndex = messages.reduce((last, message, index) => {
    const at = Date.parse(String(messageTimestamp(message, turn) ?? ""));
    return Number.isFinite(at) && at <= planAt ? index : last;
  }, -1);
  return timedIndex >= 0 ? timedIndex : fallback;
}

function answerLabel(card: HumanActionCard, fallback: string, locale: Locale): string {
  const resolved = humanActionLabel(card, locale);
  if (resolved) return resolved;
  const option = Array.isArray(card.payload.options) ? card.payload.options.find((item) => {
    if (typeof item === "string") return item === fallback;
    return Boolean(item && typeof item === "object" && !Array.isArray(item) && (item as Record<string, unknown>).value === fallback);
  }) : undefined;
  if (option && typeof option === "object" && !Array.isArray(option)) {
    const label = (option as Record<string, unknown>).label;
    if (typeof label === "string" && label.trim()) return label;
  }
  return fallback;
}

function TalkHistory({ children, viewport }: { children: ReactNode; viewport: RefObject<HTMLDivElement | null> }) {
  const content = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const list = viewport.current;
    if (!list || !content.current) return;
    let following = true;
    let lastTop = list.scrollTop;
    const alignToLatest = () => {
      if (following) list.scrollTop = list.scrollHeight;
      lastTop = list.scrollTop;
    };
    const onScroll = () => {
      const top = list.scrollTop;
      if (list.scrollHeight - list.clientHeight - top <= 2) following = true;
      else if (top < lastTop) following = false;
      lastTop = top;
    };
    alignToLatest();
    const observer = new ResizeObserver(alignToLatest);
    observer.observe(list);
    observer.observe(content.current);
    list.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      observer.disconnect();
      list.removeEventListener("scroll", onScroll);
    };
  }, [viewport]);

  return (
    <div className="talk-list" ref={viewport}>
      <div className="talk-list-content" ref={content}>{children}</div>
    </div>
  );
}

export function ForemanCopilotDock({
  session, selectSession,
  open,
  recoveryRevision,
  scopeTitle,
  scope,
  bootstrap,
  talk: liveTalk,
  turns: liveTurns,
  draft,
  onConfigureForeman,
  onOpenRun,
  onOpenSecret,
  onOpenCard,
  onOpenSettings,
  onTurnChanged,
  onNewSession,
  onSetPlanMode,
  onExecutePlan,
  onClose,
  onSend,
  onAddReference,
  onCancel,
  onRetried,
  onUpdateForeman,
}: {
  session?: Session;
  selectSession: (session?: Session) => void;
  open: boolean;
  recoveryRevision?: number;
  scopeTitle?: string;
  scope?: WebScope;
  bootstrap: Bootstrap;
  talk: TalkMessage[];
  turns: Record<string, ForemanTurn>;
  draft: ForemanDraft;
  onConfigureForeman: () => void;
  onOpenRun: (target: { systemId: string; runId: string; unitRunId?: string }) => void;
  onOpenSecret: (request: SecretRecord) => void;
  onOpenCard: (id: string) => void;
  onOpenSettings: (section?: string) => void;
  onTurnChanged: (turn: ForemanTurn, event: string) => void;
  onNewSession: () => Promise<string>;
  onSetPlanMode: (enabled: boolean) => Promise<void>;
  onExecutePlan: (plan: ForemanPlan) => Promise<void>;
  onClose: () => void;
  onSend: (text: string, refs: ContextReference[], appendToInboxId: string | undefined, attachments: File[]) => Promise<void>;
  onAddReference: (ref: ContextReference) => void;
  onCancel: (id: string) => Promise<void>;
  onRetried: (turn: ForemanTurn, message: TalkMessage) => void;
  onUpdateForeman: (patch: { runtime?: string; model?: string; thinking_effort?: string; execution_mode?: "trusted_container" | "native_host" }) => Promise<void>;
}): ReactElement | null {
  const snapshot = useSyncExternalStore(draft.subscribe, draft.getSnapshot, draft.getSnapshot);
  const { input: { text, mentionQuery }, attachments, references, sending, startingNewSession } = snapshot;
  const setAppendToInboxId = (id?: string) => draft.update({ target: id ? { id } : undefined });
  const [cancelling, setCancelling] = useState<string>();
  const [pausing, setPausing] = useState<string>();
  const [continuing, setContinuing] = useState<string>();
  const [continueError, setContinueError] = useState<{ id: string; message: string }>();
  const [clock, setClock] = useState(() => Date.now());
  const [copiedMessageId, setCopiedMessageId] = useState<string>();
  const [dragActive, setDragActive] = useState(false);
  const [composerMenu, setComposerMenu] = useState<"permission" | "harness" | "model" | "thinking" | null>(null);
  const [inlineSaving, setInlineSaving] = useState(false);
  const [inlineMessage, setInlineMessage] = useState("");
  const [planAction, setPlanAction] = useState<{ inboxId?: string }>();
  const [planError, setPlanError] = useState<{ inboxId?: string; version?: number; message: string }>();
  const [showHistory, setShowHistory] = useState(false);
  const [picker, setPicker] = useState<"sessions" | "create">();
  const [page, setPage] = useState<SessionPage>();
  const [readFailure, setReadFailure] = useState("");
  const sessionId = session?.id;
  useEffect(() => {
    if (!sessionId) return;
    const controller = new AbortController();
    api<SessionPage>("/api/v1/foreman/sessions/" + encodeURIComponent(sessionId), {signal: controller.signal}).then(result => {
      if (controller.signal.aborted) return;
      setReadFailure("");
      setPage(result);
    }).catch(cause => { if (!controller.signal.aborted) setReadFailure(cause.message); });
    return () => controller.abort();
  }, [sessionId, recoveryRevision, session?.status]);
  const composerInputRef = useRef<HTMLTextAreaElement | null>(null);
  const attachmentInputRef = useRef<HTMLInputElement | null>(null);
  const historyViewport = useRef<HTMLDivElement>(null);
  const [expandedFaults, setExpandedFaults] = useState<Record<string, boolean>>({});

  useEffect(() => {
    if (!open) return;
    const timer = window.setInterval(() => setClock(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, [open]);

  const { talk, turns, plans } = useMemo(() => {
    const feed = sessionTranscript(sessionId, page?.items ?? [], liveTalk, liveTurns, bootstrap.foremanPlans ?? []);
    return foremanConversation(feed.talk, feed.turns, feed.plans, snapshot.boundary, snapshot.history);
  }, [sessionId, page, liveTalk, liveTurns, bootstrap.foremanPlans, snapshot.boundary, snapshot.history]);
  const visibleTalk = useMemo(() => orderTalkMessages(talk, turns), [talk, turns]);
  const turnList = Object.values(turns);
  const runningIds = new Set(turnList.filter(({ status }) => status === "claimed" || status === "processing").map(({ id }) => id));
  const selected = snapshot.history;
  const selectedId = selected?.foremanTurn.id;
  const selectedPlan = plans.find(plan => plan.inboxId === selectedId);
  const selectedTarget = selectedPlan?.executionInboxId ?? selected?.executionTurn?.id ?? selectedId;
  const selectedTurn = turnList.find(turn => turn.id === selectedTarget);
  const historyCancelled = selectedTurn?.status === "cancelled";
  const appendToInboxId = snapshot.target?.id ?? (historyCancelled ? undefined : selectedTarget);
  const historyInboxes = new Set(visibleTalk.flatMap((message) => {
    const id = talkInboxId(message, turns);
    return id ? [id] : [];
  }));
  // The visible inboxes own their timeline, independent of the open workarea.
  const timelineKey = historyInboxes.size ? JSON.stringify([...historyInboxes].slice(-80).sort()) : "";
  const activeTimeline = [...runningIds].some(id => historyInboxes.has(id));
  const [timeline, setTimeline] = useState<{ key: string; events: EventRecord[] }>({ key: "", events: [] });
  const lastPage = useRef<{ key: string; events: EventRecord[]; cursor: number } | null>(null);
  useEffect(() => {
    if (!open || !timelineKey) {
      lastPage.current = null;
      return;
    }
    const controller = new AbortController();
    const ids: string[] = JSON.parse(timelineKey);
    const prior = lastPage.current?.key === timelineKey ? lastPage.current : null;
    let cursor = prior?.cursor ?? 0;
    let events: EventRecord[] = prior?.events ?? [];
    let timer: number | undefined;
    const load = async () => {
      let retry = activeTimeline;
      try {
        let more: boolean;
        do {
          const page = await getForemanTimeline(ids, cursor, controller.signal);
          if (controller.signal.aborted) return;
          if (page.items.length) events = events.concat(page.items);
          cursor = page.cursor;
          lastPage.current = { key: timelineKey, events, cursor };
          more = page.hasMore;
        } while (more);
        setTimeline((current) => current.key === timelineKey && current.events === events ? current : { key: timelineKey, events });
      } catch (error) {
        retry = !(error instanceof ApiError && error.status === 404);
      } finally {
        if (retry && !controller.signal.aborted) timer = window.setTimeout(() => void load(), 1_000);
      }
    };
    void load();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [activeTimeline, open, timelineKey]);
  const locale = useLocale();
  const usingLogWindow = timeline.key !== timelineKey;
  const timelineEvents = usingLogWindow ? bootstrap.logs : timeline.events;
  const timelineByInbox = useMemo(() => collectForemanTimeline(timelineEvents, locale), [timelineEvents, locale]);

  if (!open) return null;

  const foreman = bootstrap.foreman;
  const planMode = session ? session.planMode : foreman.planMode === true;
  const readOnly = session && (session.kind === "arbitration" || session.status !== "active");
  const profile = foreman.profile;
  const runtimeState = foreman.runtime_state ?? profile?.runtime_state;
  const runtimeReason = foreman.runtime_reason ?? profile?.runtime_reason;
  const chatReady = Boolean(
    foreman.configured &&
      (profile?.api_key_configured || profile?.local_configured) &&
      runtimeState !== "waiting_configuration" &&
      runtimeState !== "blocked_environment",
  );
  const chatStatus =
    runtimeState === "waiting_configuration"
      ? tr(locale, "等待可信运行环境")
      : runtimeState === "blocked_environment"
        ? tr(locale, "环境阻塞")
        : runtimeState === "native_unverified"
          ? chatReady ? tr(locale, "可对话") : tr(locale, "等待能力验证")
          : profile && !profile.api_key_configured && !profile.local_configured
            ? tr(locale, "等待接口密钥")
            : chatReady
              ? tr(locale, "可对话")
              : tr(locale, "待配置");

  const pendingSecrets = bootstrap.secrets.filter((item) => item.request?.id && !item.configured);
  const firstRequest = pendingSecrets[0];
  const executionMode = profile?.execution_mode === "trusted_container" ? "trusted_container" : "native_host";
  const permissionLabel = executionMode === "trusted_container" ? tr(locale, "可信容器") : tr(locale, "本机 Harness");
  const thinkingOptions = useThinkingOptions(profile);
  const thinkingEffort = profile?.thinking_effort ?? "";
  const harnessOptions = useMemo(() => bootstrap.harnesses.filter((item) => item.enabled && item.roles?.includes("foreman")), [bootstrap.harnesses]);
  const modelOptions = useMemo(() => {
    if (composerMenu !== "model") return [];
    let storedModels: { id: string; displayName?: string; releasedAt?: string; interfaceType?: string }[] = [];
    try {
      const value = window.localStorage.getItem("mao.harness.model-catalog");
      const parsed = value && JSON.parse(value);
      if (Array.isArray(parsed)) storedModels = parsed.filter(item => typeof item?.id === "string");
    } catch { /* Configured models remain selectable without a cached catalog. */ }
    const runtime = profile?.runtime;
    const configured: typeof storedModels = (bootstrap.harness_profiles ?? [])
      .filter(item => item.role === "foreman" && (!runtime || item.runtime === runtime))
      .map(item => ({ id: item.model }));
    if (foreman.model) configured.push({ id: foreman.model });
    const protocol = profile?.interface_type ?? (runtime === "claude-code" ? "anthropic" : runtime === "antigravity-cli" ? "gemini" : "openai");
    return orderCatalogModels(storedModels.filter(item => !runtime || !item.interfaceType || item.interfaceType === protocol), configured);
  }, [composerMenu, bootstrap.harness_profiles, foreman.model, profile?.runtime, profile?.interface_type]);
  const cancel = async (id: string) => {
    setCancelling(id);
    try {
      await onCancel(id);
    } finally {
      setCancelling(undefined);
    }
  };

  const pause = async (id: string) => {
    setPausing(id);
    try { onTurnChanged((await pauseForemanTurn(id)).foremanTurn, "foreman.message.paused"); }
    finally { setPausing(undefined); }
  };

  const resume = async (id: string) => {
    setPausing(id);
    try { onTurnChanged((await resumeForemanTurn(id)).foremanTurn, "foreman.message.resumed"); }
    finally { setPausing(undefined); }
  };

  const continueSession = async (turn: ForemanTurn, message: TalkMessage) => {
    setContinuing(turn.id);
    setContinueError(undefined);
    try {
      const result = await continueForemanSession(turn.id);
      onRetried(result.foremanTurn, result.message ?? message);
    } catch (cause) {
      setContinueError({ id: turn.id, message: cause instanceof Error ? cause.message : tr(locale, "继续会话失败") });
    } finally {
      setContinuing(undefined);
    }
  };

  const canSubmit = chatReady && !readOnly && !historyCancelled && !showHistory && Boolean(text.trim() || attachments.length) && !sending && !startingNewSession && !planAction;
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!canSubmit) return;
    draft.update({ sending: true });
    try {
      await onSend(text.trim(), references, appendToInboxId, attachments);
      draft.sent(snapshot);
    } catch {
      // The App displays the send error. Leave the current draft intact for retry.
      draft.update({ sending: false });
    }
  };

  const startNewSession = async () => {
    setInlineMessage("");
    draft.update({ startingNewSession: true });
    try {
      const resetAt = await onNewSession();
      draft.newSession(newForemanBoundary(resetAt, liveTalk, liveTurns, bootstrap.foremanPlans ?? []), snapshot);
      setShowHistory(false);
      setPlanError(undefined);
      setContinueError(undefined);
      setComposerMenu(null);
      composerInputRef.current?.focus();
    } catch (cause) {
      setInlineMessage(cause instanceof Error ? cause.message : tr(locale, "新建会话失败"));
    } finally {
      draft.update({ startingNewSession: false });
    }
  };

  const appendButton = (turn: ForemanTurn) => (turn.status === "queued" || runningIds.has(turn.id) || turn.status === "paused") && (
    <button type="button" className="text-button" disabled={Boolean(pausing || cancelling)} onClick={() => {
      setAppendToInboxId(turn.id);
      composerInputRef.current?.focus();
    }}>
      {tr(locale, "附加对话")}
    </button>
  );

  const togglePlanMode = async () => {
    if (planAction || sending) return;
    setPlanAction({});
    setPlanError(undefined);
    try {
      await onSetPlanMode(!planMode);
    } catch (cause) {
      setPlanError({ message: cause instanceof Error ? cause.message : t(locale, "foremanPlanModeError") });
    } finally {
      setPlanAction(undefined);
    }
  };

  const submitPlanExecution = async (plan: ForemanPlan) => {
    if (planAction || sending) return;
    const { inboxId } = plan;
    setPlanAction({ inboxId });
    setPlanError(undefined);
    try {
      await onExecutePlan(plan);
    } catch (cause) {
      setPlanError({ inboxId, version: plan.version, message: cause instanceof Error ? cause.message : t(locale, "foremanPlanExecuteError") });
    } finally {
      setPlanAction(undefined);
    }
  };

  const requestPlanRevision = (plan: ForemanPlan) => {
    if (planAction || sending) return;
    setPlanError(undefined);
    setAppendToInboxId(plan.inboxId);
    composerInputRef.current?.focus();
  };

  const addAttachments = (files: File[]) => {
    const next = [...attachments];
    for (const file of files) {
      if (file.size > 0 && !next.some(item => item.name === file.name && item.size === file.size && item.lastModified === file.lastModified)) next.push(file);
    }
    if (next.length !== attachments.length) draft.update({ attachments: next });
  };

  const updateInline = async (patch: { runtime?: string; model?: string; thinking_effort?: string; execution_mode?: "trusted_container" | "native_host" }) => {
    setInlineSaving(true);
    setInlineMessage("");
    try {
      await onUpdateForeman(patch);
      setComposerMenu(null);
    } catch (cause) {
      setInlineMessage(cause instanceof Error ? cause.message : tr(locale, "厂长配置更新失败"));
    } finally {
      setInlineSaving(false);
    }
  };

  const handleInputKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    void submit(event);
  };

  const handleTextChange = (value: string) => {
    const match = value.match(/(?:^|\s)@([^\s@]*)$/);
    draft.update({ input: { text: value, mentionQuery: match ? match[1] : null } });
  };
  const selectMention = (ref: ContextReference) => {
    const match = text.match(/(?:^|\s)@([^\s@]*)$/);
    const next = match ? `${text.slice(0, match.index!)} @${ref.label} ` : `${text} @${ref.label} `;
    draft.update({ input: { text: next, mentionQuery: null } });
    onAddReference(ref);
  };

  const formatElapsed = (milliseconds: number) => {
    const seconds = Math.max(0, Math.floor(milliseconds / 1_000));
    const minutes = Math.floor(seconds / 60);
    return `${String(minutes).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
  };

  const elapsed = (at?: string) => {
    if (!at) return "";
    const started = Date.parse(at);
    return Number.isFinite(started) ? formatElapsed(clock - started) : "";
  };

  const turnElapsed = (turn: ForemanTurn | undefined, message: TalkMessage) => {
    if (!turn) return "";
    const start = turn.startedAt ?? turn.queuedAt ?? message.at ?? message.createdAt;
    if (turn.status === "queued" || turn.status === "claimed" || turn.status === "processing") return elapsed(start);
    if (typeof turn.elapsedMs === "number" && Number.isFinite(turn.elapsedMs)) return formatElapsed(turn.elapsedMs);
    if (turn.completedAt && start) {
      const duration = Date.parse(turn.completedAt) - Date.parse(start);
      if (Number.isFinite(duration) && duration >= 0) return formatElapsed(duration);
    }
    return "";
  };

  const conversationElapsed = (group: ReturnType<typeof groupForemanTalk>[number], message: TalkMessage) => {
    const related = group.inboxIds
      .map((id) => Object.values(turns).find((item) => item.id === id))
      .filter((item): item is ForemanTurn => Boolean(item));
    if (related.length <= 1) return turnElapsed(group.turn, message);
    const total = related.reduce((sum, relatedTurn) => {
      const start = relatedTurn.startedAt ?? relatedTurn.queuedAt ?? message.at ?? message.createdAt;
      const active = relatedTurn.status === "queued" || relatedTurn.status === "claimed" || relatedTurn.status === "processing";
      if (active) {
        const parsed = start ? Date.parse(start) : Number.NaN;
        return sum + (Number.isFinite(parsed) ? Math.max(0, clock - parsed) : 0);
      }
      if (typeof relatedTurn.elapsedMs === "number" && Number.isFinite(relatedTurn.elapsedMs)) return sum + relatedTurn.elapsedMs;
      const end = relatedTurn.completedAt ? Date.parse(relatedTurn.completedAt) : Number.NaN;
      const parsed = start ? Date.parse(start) : Number.NaN;
      return sum + (Number.isFinite(end) && Number.isFinite(parsed) ? Math.max(0, end - parsed) : 0);
    }, 0);
    return total > 0 || related.some((item) => item.elapsedMs === 0) ? formatElapsed(total) : "";
  };

  const turnStatusLine = (turn: ForemanTurn, message: TalkMessage, group?: ReturnType<typeof groupForemanTalk>[number]) => {
    const plan = plansByInbox.get(group?.inboxId ?? turn.id);
    const planning = plan?.status !== "executing" && (plan || message.metadata?.foreman_mode === "plan");
    const active = turn.status === "claimed" || turn.status === "processing";
    const recovery = faultPresentation(group?.source, turn, locale);
    const parts = [recovery ? recovery.label : plan?.status === "ready" && active ? t(locale, "foremanPlanReview")
      : planning && active ? t(locale, "foremanPlanDraft")
        : foremanTurnStatusLabel(turn.status, locale)];
    const elapsedText = conversationElapsed(group ?? {
      inboxIds: [turn.id], turn, key: turn.id, sources: [], replies: [], messages: [], hiddenMessageIds: [],
    }, message);
    if (elapsedText) parts.push(tr(locale, "已用时 {0}", elapsedText));
    if (!recovery && turn.businessStatus && !(planning && ["not_started", "in_progress", "no_change"].includes(turn.businessStatus))) {
      parts.push(businessOutcomeLabel(turn.businessStatus, locale));
    }
    for (const value of [!recovery && turn.businessReason, turn.status === "failed" && turn.error]) {
      if (!value) continue;
      const label = foremanReasonLabel(value, locale);
      if (!parts.includes(label)) parts.push(label);
    }
    return parts.join(" · ");
  };

  const cardsById = new Map((bootstrap.human_action_cards ?? []).map((card) => [card.id, card]));
  const uploadsByInbox = new Map((bootstrap.human_action_cards ?? []).flatMap(card =>
    isProjectUploadCard(card) && card.sourceRef && (card.status === "open" || card.status === "claimed")
      ? [[card.sourceRef, card] as const] : []));

  const respondingInboxId = Object.values(turns)
    .filter((turn) => historyInboxes.has(turn.id) && runningIds.has(turn.id))
    .sort((left, right) => (left.startedAt ?? left.queuedAt ?? "").localeCompare(right.startedAt ?? right.queuedAt ?? ""))
    .at(-1)?.id;
  const plansByInbox = new Map(plans.map(plan => [plan.inboxId, plan]));
  const executionPlanSources = Object.fromEntries(
    plans.flatMap((plan) => plan.executionInboxId ? [[plan.executionInboxId, plan.inboxId] as const] : []),
  );
  const workareaNames = new Map(bootstrap.graph.factory.nodes.filter(node => node.type === "workarea").map(node => [node.id, node.label]));
  const groups = groupForemanTalk(visibleTalk, turns, executionPlanSources).map(group => {
    const { source } = group;
    const systemId = source?.metadata?.business_system_id;
    const businessName = typeof systemId === "string" && workareaNames.get(systemId);
    const trigger = source && businessName && !source.metadata?.business_system_name
      ? { ...source, metadata: { ...source.metadata, business_system_name: businessName } } : source;
    return { ...group, recovery: faultPresentation(trigger, group.turn, locale),
      view: foremanTurnPresentation(trigger, group.replies.at(-1), group.turn, locale), runTarget: linkedRun(source) };
  });
  const runningGroups = groups.filter(({ inboxId, recovery }) => !recovery && inboxId && runningIds.has(inboxId));
  const queuedGroups = groups.filter(({ turn, recovery }) => !recovery && turn?.status === "queued");
  const appendTargetLabel = snapshot.target
    ? groups.find(({ inboxIds }) => inboxIds.includes(appendToInboxId ?? ""))?.view.title ?? tr(locale, "当前会话")
    : "";
  const cancelButton = (turn: ForemanTurn) => (turn.cancellable || turn.status === "paused") && (
    <button type="button" className="text-button" disabled={Boolean(cancelling)} onClick={() => void cancel(turn.id)}>
      {cancelling === turn.id ? t(locale, "scheduledPatrolCancelling") : tr(locale, "取消本轮")}
    </button>
  );
  const pauseButton = (turn: ForemanTurn) => (turn.status === "queued" || turn.status === "claimed" || turn.status === "processing") && (
    <button type="button" className="text-button" disabled={Boolean(pausing || cancelling)} onClick={() => void pause(turn.id)}>
      {pausing === turn.id ? tr(locale, "暂停中…") : tr(locale, "暂停会话")}
    </button>
  );
  const resumeButton = (turn: ForemanTurn) => turn.status === "paused" && (
    <button type="button" className="text-button" disabled={turn.businessReason==="restore-review" || Boolean(pausing || cancelling)} onClick={() => void resume(turn.id)}>
      {pausing === turn.id ? tr(locale, "继续中…") : tr(locale, "继续会话")}
    </button>
  );
  const continueButton = (turn: ForemanTurn, message: TalkMessage) => turn.status === "failed" && (
    <>
      <button type="button" className="text-button" disabled={Boolean(continuing || pausing || cancelling)} onClick={() => void continueSession(turn, message)}>
        {continuing === turn.id ? tr(locale, "继续中…") : tr(locale, "继续会话")}
      </button>
      {continueError?.id === turn.id && <span className="talk-turn-action-error" role="alert">{continueError.message}</span>}
    </>
  );
  const focusRunningGroup = (inboxId: string) => {
    const history = historyViewport.current;
    const group = history?.querySelector<HTMLElement>(`[data-inbox-id="${CSS.escape(inboxId)}"]`);
    if (!history || !group) return;
    history.scrollTop += group.getBoundingClientRect().top - history.getBoundingClientRect().top - 22;
    group.focus({ preventScroll: true });
  };
  const copyMessage = async (id: string, body: string) => {
    try {
      await navigator.clipboard.writeText(body);
      setCopiedMessageId(id);
      window.setTimeout(() => setCopiedMessageId((current) => current === id ? undefined : current), 1_500);
    } catch {
      setInlineMessage(tr(locale, "复制失败，请重试"));
    }
  };
  const retryCancelled = async (id: string) => {
    setContinuing(id);
    setContinueError(undefined);
    try {
      const result = await retryCancelledForemanSession(id);
      onRetried(result.foremanTurn, result.message);
      if (draft.getSnapshot().history === selected) {
        draft.update({ history: { foremanTurn: result.foremanTurn, message: result.message, messages: [result.message], retryAvailable: false } });
      }
    } catch (cause) {
      setContinueError({ id, message: cause instanceof Error ? cause.message : tr(locale, "重试失败") });
    } finally {
      setContinuing(undefined);
    }
  };

  return (
    <aside id="global-foreman-panel" className="foreman-panel" aria-label={tr(locale, "厂长对话面板")}>
      <div className="foreman-context-bar">
        <span className="foreman-context-machine">{tr(locale, "▱ 此计算机")}</span>
        <span className="foreman-context-divider">/</span>
        <span className="foreman-context-scope">{(session ? workareaNames.get(session.businessSystemId ?? "") : scope?.business_system_id && workareaNames.get(scope.business_system_id)) || scopeTitle || tr(locale, "全局工厂")}</span>
      </div>
      <div className="panel-head">
        <div>
          <span className="eyebrow">{tr(locale, "厂长副驾")}</span>
          <h2>{tr(locale, "厂长")}</h2>
        </div>
        <div className="foreman-panel-head-actions">
          <button type="button" className="text-button session-picker" aria-expanded={picker === "sessions"}
            disabled={Boolean(sending || startingNewSession || planAction)} onClick={() => setPicker(picker === "sessions" ? undefined : "sessions")}>
            {session ? sessionTitle(locale, session) : tr(locale, "当前会话")} ▾
          </button>
          <button type="button" className="text-button session-create" aria-expanded={picker === "create"}
            disabled={Boolean(sending || startingNewSession || planAction)} onClick={() => setPicker(picker === "create" ? undefined : "create")}>
            ＋ {tr(locale, "新建")}
          </button>
          <button type="button" className="text-button foreman-history-toggle" aria-expanded={showHistory}
            aria-controls={showHistory ? "foreman-history" : undefined} disabled={startingNewSession || sending}
            onClick={() => setShowHistory(value => !value)}>
            {tr(locale, "历史对话")}
          </button>
          {!session && selected && <button
            type="button"
            className="text-button"
            disabled={startingNewSession || sending || Boolean(continuing)}
            onClick={() => void startNewSession()}
          >
            {startingNewSession ? tr(locale, "新建中…") : tr(locale, "新建会话")}
          </button>}
          <button className="icon-button" onClick={onClose} aria-label={tr(locale, "关闭厂长对话")}>
            ×
          </button>
        </div>
      </div>

      {picker && <SessionList key={picker} selected={session} scope={scope} creating={picker === "create"} onClose={() => setPicker(undefined)}
        onSelect={next => { setPicker(undefined); selectSession(next); }} />}
      {readFailure && <div role="alert" className="context-note">{readFailure}</div>}
      {session?.kind === "arbitration" && <ConflictReview session={session} onChange={selectSession} />}
      {readOnly && session?.kind === "chat" && <div className="context-note">{tr(locale, session.status === "paused" ? "已暂停" : "已关闭")}</div>}
      <div className="foreman-harness">
        <div className="foreman-harness-info">
          <span>Harness CLI</span>
          <strong>{foreman.configured ? `${foreman.runtime ?? tr(locale, "未选择")} · ${foreman.model ?? tr(locale, "默认")}` : tr(locale, "未配置")}</strong>
        </div>
        <div className="foreman-harness-actions">
          <span className={`connection-pill ${chatReady ? "good" : "warn"}`}>
            <span className="status-dot" />
            {chatStatus}
          </span>
          <button className="text-button" onClick={onConfigureForeman}>
            {foreman.configured ? tr(locale, "编辑配置") : tr(locale, "配置厂长")}
          </button>
        </div>
      </div>

      {runtimeState === "blocked_environment" && (
        <div className="context-note foreman-runtime-state" role="status">
          <strong>
            {tr(locale, "Foreman 环境阻塞")}
          </strong>
          {runtimeReason && <small>{foremanReasonLabel(runtimeReason, locale)}</small>}
        </div>
      )}

      {foreman.setup_required && !runtimeState && (
        <div className="context-note foreman-setup-state" role="status">{tr(locale, "请先选择厂长使用的 Harness 和模型。")}</div>
      )}

      {firstRequest && (
        <div className="foreman-resource">
          <div aria-live="polite">
            <strong>{tr(locale, "项目资源待配置")}</strong>
            <small>
              {firstRequest.request?.project_name ?? firstRequest.request?.project_id} · {firstRequest.key}
            </small>
          </div>
          <button className="text-button" onClick={() => onOpenSecret(firstRequest)}>
            {tr(locale, "查看")} {itemCount(locale, pendingSecrets.length)}
          </button>
        </div>
      )}

      {showHistory && (
        <ForemanHistoryList selectedId={selectedId} recoveryRevision={recoveryRevision} sessionId={sessionId}
          statusLabel={turn => foremanTurnStatusLabel(turn.status, locale)}
          onSelect={item => {
            draft.update({ history: item, target: undefined });
            setContinueError(undefined);
            setInlineMessage("");
            setShowHistory(false);
            composerInputRef.current?.focus();
          }} />
      )}
      {!showHistory && selected && (
        <div className="foreman-history-navigation">
          <button type="button" className="text-button" onClick={() => draft.update({ history: undefined, target: undefined })}>
            {tr(locale, "← 返回当前对话")}
          </button>
        </div>
      )}
      {!showHistory && !selected && runningGroups.length > 0 && (
        <details className="foreman-running-sessions">
          <summary>{tr(locale, "正在运行的会话")} <span>{runningGroups.length}</span></summary>
          <ul>
            {runningGroups.map(({ key, inboxId, view }) => (
              <li key={key}><button type="button" onClick={() => inboxId && focusRunningGroup(inboxId)}>{view.title}</button></li>
            ))}
          </ul>
        </details>
      )}

      {!showHistory && !selected && queuedGroups.length > 0 && (
        <details className="foreman-running-sessions foreman-queued-sessions">
          <summary>{tr(locale, "排队中的会话")} <span>{queuedGroups.length}</span></summary>
          <ul>
            {queuedGroups.map(({ key, source, turn, view, runTarget }) => {
              const metadata = source?.metadata;
              const code = typeof metadata?.fault_code === "string" ? metadata.fault_code : undefined;
              const at = timelineClock(turn?.queuedAt ?? source?.createdAt, locale);
              const context = [view.systemBody ? tr(locale, "系统") : tr(locale, "你"), code && foremanReasonLabel(code, locale),
                typeof metadata?.fault_attempt === "number" && tr(locale, "第 {0} 次尝试", metadata.fault_attempt), at && tr(locale, "{0} 入队", at)].filter(Boolean).join(" · ");
              return <li key={key} data-inbox-id={turn?.id}>
                <div className="queued-session-info">
                  <strong>{view.title}</strong>
                  <small title={code}>{context}</small>
                  {runTarget && <button type="button" className="text-button" title={runTarget.runId} onClick={() => onOpenRun(runTarget)}>
                    {tr(locale, "运行")} {runTarget.runId.slice(0, 8)}
                  </button>}
                </div>
                {!readOnly && turn && <>{pauseButton(turn)}{resumeButton(turn)}{cancelButton(turn)}</>}
              </li>;
            })}
          </ul>
        </details>
      )}

      {!showHistory && <TalkHistory key={selectedId} viewport={historyViewport}>
        {groups.map(group => {
          const { key, inboxId, source, turn, view, runTarget, recovery } = group;
          const forceOpen = recovery?.phase === "needs_input" || group.sources.some(item => item.role === "user" || item.role === "human")
            || group.messages.some(item => item.metadata?.foreman_question_id);
          const showRecord = !recovery || forceOpen || (expandedFaults[key] ?? Boolean(selected));
          const pendingUpload = turn?.status === "paused" ? uploadsByInbox.get(turn.id) : undefined;
          const turnPlan = inboxId ? plansByInbox.get(inboxId) : undefined;
          const events = foremanTimelineForInboxes(group.inboxIds, timelineByInbox);
          const visibleMessages = group.messages.filter((item) => !(view.systemBody && item === source) && (!item.id || !group.hiddenMessageIds.includes(item.id)));
          const messageItems = visibleMessages.length || (!events.length && !turnPlan?.body && !turnPlan?.entries.length)
            ? visibleMessages
            : [{ id: `timeline-${key}`, role: "foreman", body: "" } as TalkMessage];
          const replyTimelines = timelinesForReplies(messageItems, events);
          const active = turn && foremanTurnStatus[turn.status].rank < 2;
          const status = recovery?.label ?? (turn && foremanTurnStatusLabel(turn.status, locale));
          const lastMessage = [...messageItems].reverse().find((item) => isForemanReply(item)) ?? [...messageItems].at(-1) ?? source;
          const historicalOrphan = lastMessage?.metadata?.historical_orphan === true || lastMessage?.metadata?.historicalOrphan === true;
          const plan = turnPlan?.body || turnPlan?.entries.length ? turnPlan : undefined;
          const planEventTimes = bootstrap.logs
            .filter((log) => log.kind === "foreman.plan.updated" && log.data?.inboxId === inboxId && typeof log.at === "string")
            .map((log) => Date.parse(log.at as string))
            .filter(Number.isFinite);
          const planAt = planEventTimes.length ? Math.min(...planEventTimes) : undefined;
          const planInsertAfter = plan ? planInsertAfterIndex(messageItems, planAt, turn) : -1;
          const latestSourceAt = group.sources.map((item) => item.createdAt ?? item.at).filter(Boolean).at(-1);
          const latestReplyAt = group.replies.map((item) => item.createdAt ?? item.at).filter(Boolean).at(-1);
          const pendingPlanFollowUp = Boolean(latestSourceAt && latestReplyAt && Date.parse(latestSourceAt) > Date.parse(latestReplyAt));
          const planCollapsed = Boolean(plan && (plan.status === "executing" || group.executionInboxId || pendingPlanFollowUp));
          const renderPlanCard = () => plan && (
            <ForemanPlanCard
              key={`plan:${plan.inboxId}:${plan.version}`}
              plan={plan}
              locale={locale}
              collapsed={planCollapsed}
              pending={planAction?.inboxId === plan.inboxId}
              disabled={Boolean(readOnly || planAction || sending)}
              error={planError?.inboxId === plan.inboxId && planError.version === plan.version ? planError.message : undefined}
              onExecute={() => void submitPlanExecution(plan)}
              onRequestRevision={() => requestPlanRevision(plan)}
            />
          );
          const renderMessage = (item: TalkMessage, index: number) => {
            const human = !isForemanReply(item);
            const timeline = replyTimelines.get(item) ?? [];
            const msgRefs = Array.isArray(item.metadata?.references)
              ? (item.metadata.references as Array<{ kind?: string; label?: string; id?: string }>)
              : [];
            const questionId = typeof item.metadata?.foreman_question_id === "string" ? item.metadata.foreman_question_id : undefined;
            const questionCard = questionId ? cardsById.get(questionId) : undefined;
            const rawBody = String(item.body ?? "—");
            const displayedBody = human && questionCard?.kind === "foreman_question" ? answerLabel(questionCard, rawBody, locale) : rawBody;
            const messageId = item.id ?? `${item.at}-${index}`;
            const messageTime = messageTimestamp(item, turn);
            const messageTimeLabel = timelineClock(messageTime, locale);
            return (
              <Fragment key={messageId}>
                {human && questionCard?.kind === "foreman_question" && (
                  <div className="talk-question-prompt">
                    <span className="talk-role">{isProjectUploadCard(questionCard) ? tr(locale, "厂长请求") : tr(locale, "Foreman 问题")}</span>
                    <MarkdownRenderer source={questionCard.title || questionCard.summary} />
                    {questionCard.detail && <small>{questionCard.detail}</small>}
                  </div>
                )}
                <div
                  className={`talk-message ${human ? "human" : "agent"}${historicalOrphan ? " historical" : ""}`}
                  data-question-id={questionId}
                >
                <span className="talk-role">{human ? tr(locale, "你") : "Foreman"}</span>
                {msgRefs.length > 0 && (
                  <div className="talk-attached-refs">
                    {msgRefs.map((ref, idx) => (
                      <span className="reference-chip is-readonly" key={`${ref.id ?? idx}`}>
                        @{ref.label ?? ref.id}
                      </span>
                    ))}
                  </div>
                )}
                {(() => {
                  const body = conversationOutsidePlan(displayedBody, turnPlan);
                  if (human) {
                    const collapsible = body.length > 900 || body.split(/\r?\n/).length > 14;
                    const rendered = <MarkdownRenderer source={body} />;
                    return collapsible ? (
                      <details className="talk-message-collapse" open>
                        <summary>{tr(locale, "收起长消息")}</summary>
                        {rendered}
                      </details>
                    ) : rendered;
                  }
                  const fallbackOutput = {
                    id: `${item.id ?? index}:fallback`,
                    kind: "output" as const,
                    body,
                    title: tr(locale, "Foreman 输出"),
                    status: tr(locale, "已输出"),
                    at: item.createdAt ?? item.at ?? turn?.lastEventAt ?? turn?.startedAt ?? turn?.queuedAt,
                  };
                  const onlyEvent = timeline.length === 1 ? timeline[0] : undefined;
                  let outputTimeline = timeline;
                  if (usingLogWindow && onlyEvent?.kind === "output" && onlyEvent.body && body.length > onlyEvent.body.length && body.includes(onlyEvent.body)) {
                    outputTimeline = [{ ...onlyEvent, body }];
                  } else if (body && !timeline.some((event) => event.kind === "output")) {
                    outputTimeline = [...timeline, fallbackOutput];
                  }
                  return (
                    <div className="foreman-timeline">
                      {groupForemanTimeline(outputTimeline).map((timelineGroup) => {
                        const [event] = timelineGroup;
                        if (event.kind === "output") {
                          const eventBody = conversationOutsidePlan(String(event.body ?? "—"), turnPlan);
                          if (!eventBody) return null;
                          const collapsible = eventBody.length > 900 || eventBody.split(/\r?\n/).length > 14;
                          const rendered = <MarkdownRenderer source={eventBody} />;
                          return (
                            <div className="foreman-timeline-event foreman-timeline-output" key={event.id}>
                              {collapsible ? (
                                <details className="talk-message-collapse" open={human}>
                                  <summary>{human ? tr(locale, "收起长消息") : tr(locale, "展开完整回复 · {0} 字", eventBody.length)}</summary>
                                  {rendered}
                                </details>
                              ) : rendered}
                              <div className="talk-message-actions foreman-output-actions">
                                {timelineClock(event.at, locale) && <time dateTime={event.at}>{timelineClock(event.at, locale)}</time>}
                                <button type="button" className="talk-message-copy" onClick={() => void copyMessage(`output:${event.id}`, eventBody)}>
                                  <span aria-hidden="true">▣</span>{copiedMessageId === `output:${event.id}` ? tr(locale, "已复制") : tr(locale, "复制")}
                                </button>
                              </div>
                            </div>
                          );
                        }
                        const label = timelineGroup.some(({ kind }) => kind === "mailbox") ? tr(locale, "操作记录") : t(locale, "traceCall");
                        return (
                          <details className="foreman-timeline-traces" key={event.id} open={Boolean(group.inboxIds.some((id) => id === respondingInboxId))}>
                            <summary>{label} · {itemCount(locale, timelineGroup.length)}</summary>
                            <div className="foreman-timeline-trace-items">
                              {timelineGroup.map((trace) => trace.kind !== "output" && <ForemanTrace trace={trace} locale={locale} key={trace.id} />)}
                            </div>
                          </details>
                        );
                      })}
                    </div>
                  );
                })()}
                {human && <div className="talk-message-actions">
                  {messageTimeLabel && <time dateTime={messageTime}>{messageTimeLabel}</time>}
                  <button type="button" className="talk-message-copy" onClick={() => void copyMessage(messageId, displayedBody)}>
                    <span aria-hidden="true">▣</span>{copiedMessageId === messageId ? tr(locale, "已复制") : tr(locale, "复制")}
                  </button>
                </div>}
                </div>
              </Fragment>
            );
          };
          return (
            <section className="talk-turn" key={key} data-inbox-id={inboxId} data-turn-status={turn?.status} aria-label={view.title} tabIndex={-1}>
              <header className="talk-turn-heading">
                <h3>{view.title}</h3>
                {status && <span className="talk-turn-status" aria-live={recovery ? "polite" : undefined}
                  data-active={recovery?.automatic ?? Boolean(active)}>{status}</span>}
              </header>
              {recovery && <div className="talk-turn-footer" data-recovery={recovery.phase}>
                <span role="status">{recovery.progress}</span>
                {runTarget && <button type="button" className="text-button" onClick={() => onOpenRun(runTarget)}>{tr(locale, "查看关联运行")}</button>}
                {!forceOpen && <button type="button" className="text-button" aria-expanded={showRecord}
                  onClick={() => setExpandedFaults(previous => ({ ...previous, [key]: !showRecord }))}>
                  {showRecord ? tr(locale, "收起处理记录") : tr(locale, "查看处理记录")}
                </button>}
              </div>}
              {showRecord && <>
              {view.systemBody && (
                <div className="talk-message system">
                  <span className="talk-role">{tr(locale, "系统")}</span>
                  <p>{view.systemBody}</p>
                </div>
              )}
              {messageItems.map((item, index) => (
                <Fragment key={item.id ?? `${item.at}-${index}`}>
                  {plan && index === 0 && planInsertAfter < 0 && renderPlanCard()}
                  {renderMessage(item, index)}
                  {plan && index === planInsertAfter && renderPlanCard()}
                </Fragment>
              ))}
              {plan && messageItems.length === 0 && renderPlanCard()}
              {pendingUpload && (
                <div className="talk-question-prompt">
                  <span className="talk-role">{tr(locale, "厂长请求")}</span>
                  <MarkdownRenderer source={pendingUpload.summary} />
                  <button type="button" className="secondary-button" onClick={() => onOpenCard(pendingUpload.id)}>{tr(locale, "上传本地项目")}</button>
                </div>
              )}
              {lastMessage && (
                <footer className="talk-turn-footer">
                  {historicalOrphan ? tr(locale, "历史孤立记录 · 不参与当前业务") : pendingUpload ? tr(locale, "等待上传") : turn ? turnStatusLine(turn, lastMessage, group) : statusLabel(lastMessage.state, locale, "")}
                  {runTarget && !recovery && <button type="button" className="text-button" onClick={() => onOpenRun(runTarget)}>{tr(locale, "查看关联运行")}</button>}
                  {!readOnly && <>
                  {turn && !selected && appendButton(turn)}
                  {turn?.status === "cancelled" && selected && <>
                    {selected.retryAvailable
                      ? <button type="button" className="text-button" disabled={Boolean(continuing)}
                          onClick={() => void retryCancelled(turn.id)}>{continuing ? tr(locale, "重试中…") : t(locale, "recycleRetry")}</button>
                      : selected.retryReason}
                    {continueError?.id === turn.id && <span className="talk-turn-action-error" role="alert">{continueError.message}</span>}
                  </>}
                  {turn && continueButton(turn, lastMessage)}
                  {active && pauseButton(turn)}
                  {turn && !pendingUpload && resumeButton(turn)}
                  {turn && cancelButton(turn)}
                  </>}
                </footer>
              )}
              </>}
            </section>
          );
        })}

      </TalkHistory>}

      {!readOnly && <form
        className={`talk-form ${dragActive ? "is-drag-active" : ""}`}
        onSubmit={submit}
        onDragEnter={(event) => { event.preventDefault(); setDragActive(true); }}
        onDragOver={(event) => { event.preventDefault(); event.dataTransfer.dropEffect = "copy"; setDragActive(true); }}
        onDragLeave={(event) => { if (event.currentTarget === event.target) setDragActive(false); }}
        onDrop={(event) => { event.preventDefault(); setDragActive(false); addAttachments(Array.from(event.dataTransfer.files)); }}
      >
        <ReferenceChipBar
          locale={locale}
          references={references}
          onRemove={(id, kind) => draft.update({ references: references.filter(item => item.id !== id || item.kind !== kind) })}
          onClear={() => draft.update({ references: [] })}
        />
        <div className="talk-composer-shell">
          {snapshot.target && (
            <div className="composer-append-state" role="status" aria-live="polite">
              <span>{tr(locale, "附加会话：")}<strong>{appendTargetLabel}</strong></span>
              <button type="button" onClick={() => setAppendToInboxId(undefined)} aria-label={tr(locale, "取消附加会话")}>
                {tr(locale, "取消附加")}
              </button>
            </div>
          )}
          {attachments.length > 0 && (
            <div className="composer-file-list" aria-label={tr(locale, "待上传附件")}>
              {attachments.map((file) => (
                <span className="composer-file-chip" key={`${file.name}:${file.size}:${file.lastModified}`}>
                  <span title={file.name}>{file.name}</span>
                  <button
                    type="button"
                    aria-label={tr(locale, "移除附件 {0}", file.name)}
                    onClick={() => draft.update({ attachments: attachments.filter(item => item !== file) })}
                  >
                    ×
                  </button>
                </span>
              ))}
            </div>
          )}
          <div className="talk-input-wrap">
            <textarea
              ref={composerInputRef}
              value={text}
              disabled={!chatReady || historyCancelled}
              onChange={(event) => handleTextChange(event.target.value)}
              onKeyDown={handleInputKeyDown}
              placeholder={historyCancelled ? tr(locale, "会话已取消") : chatReady ? (appendToInboxId ? tr(locale, "补充当前会话的信息") : tr(locale, "和 Foreman 一起工作")) : tr(locale, "先配置厂长 Harness")}
              rows={3}
            />
            {mentionQuery !== null && <MentionPicker locale={locale} query={mentionQuery} scope={scope} graph={bootstrap.graph.factory} assets={bootstrap.assets} logs={bootstrap.logs} onSelect={selectMention} onClose={() => draft.update({ input: { text, mentionQuery: null } })} />}
          </div>
          <div className="talk-composer-bar">
            <button
              type="button"
              className="composer-add-button"
              aria-label={tr(locale, "上传文件或图片")}
              title={tr(locale, "上传文件或图片")}
              disabled={!chatReady}
              onClick={() => attachmentInputRef.current?.click()}
            >
              +
            </button>
            <input
              ref={attachmentInputRef}
              className="composer-file-input"
              type="file"
              multiple
              accept="image/*,.pdf,.txt,.md,.json,.csv,.zip"
              onChange={(event) => {
                const files = Array.from(event.currentTarget.files ?? []);
                if (files.length) addAttachments(files);
                event.currentTarget.value = "";
              }}
            />
            <div className="composer-settings">
              <div className="composer-setting">
                <button type="button" className="composer-setting-button" onClick={() => setComposerMenu(composerMenu === "permission" ? null : "permission")} disabled={inlineSaving || foreman.runtime_provider === "local"}>
                  {permissionLabel}
                </button>
                {composerMenu === "permission" && (
                  <div className="composer-settings-menu permission-menu">
                    {foreman.runtime_provider !== "local" && <button type="button" className={executionMode === "trusted_container" ? "is-selected" : ""} onClick={() => void updateInline({ execution_mode: "trusted_container" })}>{tr(locale, "可信容器")}</button>}
                    <button type="button" className={executionMode === "native_host" ? "is-selected" : ""} onClick={() => void updateInline({ execution_mode: "native_host" })}>{tr(locale, "本机 Harness")}</button>
                  </div>
                )}
              </div>
              <button
                type="button"
                className="composer-setting-button composer-mode-button"
                title={t(locale, planMode ? "foremanSwitchToExecution" : "foremanSwitchToPlan")}
                disabled={Boolean(planAction || sending)}
                onClick={() => void togglePlanMode()}
              >
                {planMode ? <ForemanPlanIcon /> : <span aria-hidden="true">▷</span>}
                {t(locale, planMode ? "foremanPlanMode" : "foremanExecutionMode")}
              </button>
              <div className="composer-setting composer-harness">
                <button type="button" className="composer-setting-button" onClick={() => setComposerMenu(composerMenu === "harness" ? null : "harness")} disabled={inlineSaving}>
                  {harnessOptions.find((item) => item.id === profile?.runtime)?.name ?? profile?.runtime ?? "Harness"}
                </button>
                {composerMenu === "harness" && (
                  <div className="composer-settings-menu harness-menu">
                    <div className="composer-settings-heading">{tr(locale, "已启用 Harness")}</div>
                    {harnessOptions.length ? harnessOptions.map((item) => (
                      <button type="button" className={profile?.runtime === item.id ? "is-selected" : ""} key={item.id}
                        onClick={() => {
                          const selected = bootstrap.harness_profiles?.find((candidate) => candidate.role === "foreman" && candidate.runtime === item.id);
                          void updateInline({ runtime: item.id, model: selected?.model ?? profile?.model ?? "" });
                        }}>
                        <strong>{item.name}</strong>
                        <small>{item.id}</small>
                      </button>
                    )) : <span className="composer-settings-empty">{tr(locale, "没有启用的 Foreman Harness")}</span>}
                  </div>
                )}
              </div>
              <div className="composer-setting composer-model">
                <button type="button" className="composer-setting-button" onClick={() => setComposerMenu(composerMenu === "model" ? null : "model")} disabled={inlineSaving}>
                  <strong>{foreman.model ?? profile?.model ?? t(locale, "harnessDefaultModel")}</strong>
                </button>
                {composerMenu === "model" && (
                  <div className="composer-settings-menu model-menu">
                    <div className="composer-settings-heading">{tr(locale, "已同步模型")}</div>
                    {modelOptions.length ? modelOptions.map((item) => (
                      <button type="button" className={(foreman.model ?? profile?.model) === item.id ? "is-selected" : ""} key={item.id} onClick={() => void updateInline({ model: item.id })}>
                        <strong>{item.displayName ?? item.id}</strong>
                        <small>{item.id}</small>
                      </button>
                    )) : <span className="composer-settings-empty">{tr(locale, "请先在 Harness 配置中同步模型")}</span>}
                  </div>
                )}
              </div>
              {Boolean(thinkingOptions?.length) && <div className="composer-setting composer-thinking">
                <button type="button" className="composer-setting-button composer-thinking-button" onClick={() => setComposerMenu(composerMenu === "thinking" ? null : "thinking")} disabled={inlineSaving}>{thinkingLabel(thinkingEffort, locale)}</button>
                {composerMenu === "thinking" && (
                  <div className="composer-settings-menu thinking-menu">
                    {["", ...(thinkingOptions ?? [])].map((item) => (
                      <button type="button" className={thinkingEffort === item ? "is-selected" : ""} key={item} onClick={() => void updateInline({ thinking_effort: item })}>{thinkingLabel(item, locale)}</button>
                    ))}
                  </div>
                )}
              </div>}
            </div>
            <button className="composer-submit" type="submit" disabled={!canSubmit} aria-label={tr(locale, "发送给 Foreman")}>
              {sending ? "…" : "↑"}
            </button>
          </div>
          {inlineMessage && <div className="composer-inline-message" role="status">{inlineMessage}</div>}
          {planError && !planError.inboxId && <div className="composer-inline-message" role="alert">{planError.message}</div>}
        </div>
      </form>}
    </aside>
  );
}
