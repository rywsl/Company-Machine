import { useEffect, useMemo, useState, type ReactElement } from "react";
import type { WebScope } from "../api";
import type {
  Bootstrap,
  ContextReference,
  EventRecord,
  ForemanTurn,
  HumanActionCard,
  SecretRecord,
  TalkMessage,
} from "../types";
import { PassiveActionCard, PassiveSecretRequestCard } from "./PassiveActionCard";
import { ReferenceChipBar } from "./ReferenceChipBar";
import { MarkdownRenderer } from "./MarkdownRenderer";
import { MentionPicker } from "./MentionPicker";

const foremanTurnStatus: Record<ForemanTurn["status"], { rank: number; label: string }> = {
  queued: { rank: 0, label: "排队中" },
  claimed: { rank: 1, label: "处理中" },
  processing: { rank: 1, label: "处理中" },
  done: { rank: 2, label: "已完成" },
  completed: { rank: 2, label: "已完成" },
  failed: { rank: 2, label: "会话失败" },
  cancelled: { rank: 2, label: "已取消" },
  blocked: { rank: 2, label: "环境阻塞" },
  waiting_foreman: { rank: 0, label: "等待厂长处理" },
  waiting_foreman_runtime: { rank: 0, label: "等待 Foreman 运行环境" },
};

const businessOutcomeLabels: Record<string, string> = {
  not_started: "业务尚未执行",
  in_progress: "业务执行中",
  applied: "业务已落库",
  no_change: "对话完成，未产生业务变更",
  blocked_environment: "环境阻塞，业务未执行",
  blocked_input: "等待业务输入",
  failed: "业务执行失败",
};

function businessOutcomeLabel(status?: string): string {
  return status ? businessOutcomeLabels[status] ?? status : "";
}

function talkInboxId(message: TalkMessage, turns: Record<string, ForemanTurn>): string | undefined {
  const metadata = message.metadata;
  if (metadata && typeof metadata.inbox_id === "string") return metadata.inbox_id;
  if ((message.role === "user" || message.role === "human") && message.id) return turns[message.id]?.id;
  return undefined;
}

function orderTalkMessages(messages: TalkMessage[], turns: Record<string, ForemanTurn>): TalkMessage[] {
  const groups = new Map<string, { first: number; messages: TalkMessage[] }>();
  const unbound: Array<{ index: number; message: TalkMessage }> = [];
  messages.forEach((message, index) => {
    const inboxId = talkInboxId(message, turns);
    if (!inboxId) {
      unbound.push({ index, message });
      return;
    }
    const group = groups.get(inboxId);
    if (group) group.messages.push(message);
    else groups.set(inboxId, { first: index, messages: [message] });
  });
  const ordered = [...groups.values()].sort((left, right) => {
    const leftHuman = left.messages.find((message) => message.role === "user" || message.role === "human");
    const rightHuman = right.messages.find((message) => message.role === "user" || message.role === "human");
    const leftTime = Date.parse(leftHuman?.createdAt ?? "");
    const rightTime = Date.parse(rightHuman?.createdAt ?? "");
    if (Number.isFinite(leftTime) && Number.isFinite(rightTime) && leftTime !== rightTime) return leftTime - rightTime;
    return left.first - right.first;
  });
  return ordered
    .flatMap(({ messages: group }) => [
      ...group.filter((message) => message.role === "user" || message.role === "human"),
      ...group.filter((message) => message.role !== "user" && message.role !== "human"),
    ])
    .concat(unbound.sort((left, right) => left.index - right.index).map(({ message }) => message));
}

export interface TurnTraceStep {
  id: string;
  kind: "tool" | "mailbox" | "session";
  title: string;
  status: string;
  at?: string;
}

function collectTurnTraces(logs: EventRecord[]): Map<string, TurnTraceStep[]> {
  const byInbox = new Map<string, TurnTraceStep[]>();
  for (const log of logs) {
    const data = log.data ?? {};
    const inboxId = typeof data.inboxId === "string" ? data.inboxId : typeof data.inbox_id === "string" ? data.inbox_id : undefined;
    if (!inboxId) continue;
    let step: TurnTraceStep | undefined;
    if (log.kind === "foreman.mailbox.op") {
      const op = typeof data.op === "string" ? data.op : "mailbox.op";
      const target = typeof data.target === "string" && data.target ? ` (${data.target})` : "";
      const ok = data.ok !== false;
      step = {
        id: log.id,
        kind: "mailbox",
        title: `邮箱操作: ${op}${target}`,
        status: ok ? "已生效" : String(data.code ?? "失败"),
        at: log.at,
      };
    } else if (log.kind === "foreman.session.tool.started" || log.kind === "foreman.session.tool.finished") {
      const toolName = typeof data.toolName === "string" && data.toolName ? data.toolName : "Harness Tool";
      step = {
        id: log.id,
        kind: "tool",
        title: `工具调用: ${toolName}`,
        status: log.kind.endsWith("started") ? "执行中" : String(data.toolStatus ?? "已完成"),
        at: log.at,
      };
    }
    if (step) {
      const list = byInbox.get(inboxId) ?? [];
      list.push(step);
      byInbox.set(inboxId, list);
    }
  }
  return byInbox;
}

export function ForemanCopilotDock({
  open,
  scopeTitle,
  bootstrap,
  talk,
  turns,
  activity,
  references,
  onRemoveReference,
  onClearReferences,
  onConfigureForeman,
  onOpenSecret,
  onOpenSettings,
  onRefresh,
  onClose,
  onSend,
  onAddReference,
  onCancel,
  scope,
}: {
  open: boolean;
  scopeTitle?: string;
  scope?: WebScope;
  bootstrap: Bootstrap;
  talk: TalkMessage[];
  turns: Record<string, ForemanTurn>;
  activity: string;
  references: ContextReference[];
  onRemoveReference: (id: string, kind: string) => void;
  onClearReferences: () => void;
  onConfigureForeman: () => void;
  onOpenSecret: (request: SecretRecord) => void;
  onOpenSettings: (section?: string) => void;
  onRefresh: () => Promise<void>;
  onClose: () => void;
  onSend: (text: string, refs?: ContextReference[]) => Promise<void>;
  onAddReference: (ref: ContextReference) => void;
  onCancel: (id: string) => Promise<void>;
}): ReactElement | null {
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [cancelling, setCancelling] = useState<string>();
  const [clock, setClock] = useState(() => Date.now());
  const [mentionQuery, setMentionQuery] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    const timer = window.setInterval(() => setClock(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, [open]);

  const orderedTalk = useMemo(() => orderTalkMessages(talk, turns), [talk, turns]);
  const tracesByInbox = useMemo(() => collectTurnTraces(bootstrap.logs), [bootstrap.logs]);

  if (!open) return null;

  const foreman = bootstrap.foreman;
  const profile = foreman.profile;
  const runtimeState = foreman.runtime_state ?? profile?.runtime_state;
  const runtimeReason = foreman.runtime_reason ?? profile?.runtime_reason;
  const chatReady = Boolean(
    foreman.configured &&
      profile?.api_key_configured &&
      runtimeState !== "waiting_configuration" &&
      runtimeState !== "blocked_environment" &&
      runtimeState !== "native_unverified",
  );
  const chatStatus =
    runtimeState === "waiting_configuration"
      ? "等待可信运行环境"
      : runtimeState === "blocked_environment"
        ? "环境阻塞"
        : runtimeState === "native_unverified"
          ? "等待能力验证"
          : profile && !profile.api_key_configured
            ? "等待项目资源"
            : chatReady
              ? "可对话"
              : "待配置";

  const pendingSecrets = bootstrap.secrets.filter((item) => item.request?.id && !item.configured);
  const firstRequest = pendingSecrets[0];
  const openCards = (bootstrap.human_action_cards ?? []).filter((c) => c.status === "open" || c.status === "claimed");

  const cancel = async (id: string) => {
    setCancelling(id);
    try {
      await onCancel(id);
    } finally {
      setCancelling(undefined);
    }
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!text.trim() || sending) return;
    setSending(true);
    try {
      await onSend(text.trim(), references);
      setText("");
      onClearReferences();
    } finally {
      setSending(false);
    }
  };

  const handleTextChange = (value: string) => {
    setText(value);
    const match = value.match(/(?:^|\s)@([^\s@]*)$/);
    setMentionQuery(match ? match[1] : null);
  };
  const selectMention = (ref: ContextReference) => {
    const match = text.match(/(?:^|\s)@([^\s@]*)$/);
    const next = match ? `${text.slice(0, match.index!)} @${ref.label} ` : `${text} @${ref.label} `;
    setText(next);
    setMentionQuery(null);
    onAddReference(ref);
  };

  const elapsed = (at?: string) => {
    if (!at) return "";
    const started = Date.parse(at);
    if (!Number.isFinite(started)) return "";
    const seconds = Math.max(0, Math.floor((clock - started) / 1_000));
    const minutes = Math.floor(seconds / 60);
    return `${String(minutes).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
  };

  const turnElapsed = (turn: ForemanTurn | undefined, message: TalkMessage) => {
    if (!turn) return "";
    if (typeof turn.elapsedMs === "number") return elapsed(new Date(Date.now() - turn.elapsedMs).toISOString());
    const start = turn.startedAt ?? turn.queuedAt ?? message.at ?? message.createdAt;
    if (turn.status === "queued" || turn.status === "claimed" || turn.status === "processing") return elapsed(start);
    if (turn.completedAt && start) {
      const duration = Date.parse(turn.completedAt) - Date.parse(start);
      if (Number.isFinite(duration) && duration >= 0) return elapsed(new Date(Date.now() - duration).toISOString());
    }
    return elapsed(start);
  };

  const cardsByInbox = new Map<string, HumanActionCard[]>();
  for (const card of openCards) {
    const ref = card.sourceRef ?? (typeof card.payload.inbox_id === "string" ? card.payload.inbox_id : undefined);
    if (ref) {
      const list = cardsByInbox.get(ref) ?? [];
      list.push(card);
      cardsByInbox.set(ref, list);
    }
  }

  return (
    <aside className="foreman-panel" aria-label="厂长对话面板">
      <div className="panel-head">
        <div>
          <span className="eyebrow">FOREMAN COPILOT · {scopeTitle || "全局工厂"}</span>
          <h2>厂长</h2>
        </div>
        <button className="icon-button" onClick={onClose} aria-label="关闭厂长对话">
          ×
        </button>
      </div>

      <div className="foreman-harness">
        <div>
          <span>Harness CLI</span>
          <strong>{foreman.configured ? `${foreman.runtime ?? "未选择"} · ${foreman.model ?? "默认"}` : "未配置"}</strong>
          {profile && (
            <small>
              {runtimeState === "waiting_configuration"
                ? "需要 digest 固定的可信 Harness 镜像"
                : profile.image
                  ? profile.api_key_configured
                    ? "可信容器凭证已配置"
                    : "可信容器凭证未配置"
                  : profile.api_key_configured
                    ? "本机官方 Harness 待能力验证"
                    : "本机官方 Harness 未发现"}
            </small>
          )}
        </div>
        <div className="foreman-harness-actions">
          <span className={`connection-pill ${chatReady ? "good" : "warn"}`}>
            <span className="status-dot" />
            {chatStatus}
          </span>
          <button className="text-button" onClick={onConfigureForeman}>
            {foreman.configured ? "编辑配置" : "配置厂长"}
          </button>
        </div>
      </div>

      {runtimeState && runtimeState !== "ready" && runtimeState !== "trusted_container" && (
        <div className="context-note foreman-runtime-state" role="status">
          <strong>
            {runtimeState === "blocked_environment"
              ? "Foreman 环境阻塞"
              : runtimeState === "waiting_configuration"
                ? "等待配置可信 Foreman"
                : `Foreman 环境 ${runtimeState}`}
          </strong>
          {runtimeReason && <small>{runtimeReason}</small>}
        </div>
      )}

      {foreman.setup_required && (
        <div className="context-note">项目已启动，但厂长 Harness 尚未配置。先完成配置，Foreman 才能接管缺失依赖和运行验证。</div>
      )}

      {firstRequest && (
        <div className="foreman-resource">
          <div aria-live="polite">
            <strong>项目资源待配置</strong>
            <small>
              {firstRequest.request?.project_name ?? firstRequest.request?.project_id} · {firstRequest.key}
            </small>
          </div>
          <button className="text-button" onClick={() => onOpenSecret(firstRequest)}>
            查看 {pendingSecrets.length} 项
          </button>
        </div>
      )}

      {activity && (
        <div className="context-note" role="status">
          {activity}
        </div>
      )}

      <div className="talk-list">
        {orderedTalk.length ? (
          orderedTalk.map((item, index) => {
            const human = item.role === "human" || item.role === "user";
            const historicalOrphan = item.metadata?.historical_orphan === true || item.metadata?.historicalOrphan === true;
            const inboxId = talkInboxId(item, turns);
            const turn =
              human && item.id
                ? turns[item.id]
                : inboxId
                  ? Object.values(turns).find((candidate) => candidate.id === inboxId)
                  : undefined;
            const traceSteps = !human && inboxId ? tracesByInbox.get(inboxId) ?? [] : [];
            const attachedCards = !human && inboxId ? cardsByInbox.get(inboxId) ?? [] : [];
            const msgRefs = Array.isArray(item.metadata?.references)
              ? (item.metadata.references as Array<{ kind?: string; label?: string; id?: string }>)
              : [];

            return (
              <div
                className={`talk-message ${human ? "human" : "agent"}${historicalOrphan ? " historical" : ""}`}
                key={item.id ?? `${item.at}-${index}`}
              >
                <span className="talk-role">{human ? "你" : "Foreman"}</span>
                {msgRefs.length > 0 && (
                  <div className="talk-attached-refs">
                    {msgRefs.map((ref, idx) => (
                      <span className="reference-chip is-readonly" key={`${ref.id ?? idx}`}>
                        @{ref.label ?? ref.id}
                      </span>
                    ))}
                  </div>
                )}
                <MarkdownRenderer source={String(item.body ?? "—")} />
                <small>
                  {historicalOrphan
                    ? "历史孤立记录 · 不参与当前业务"
                    : turn
                      ? `${foremanTurnStatus[turn.status]?.label ?? turn.status} · 已用时 ${turnElapsed(turn, item)}${turn.businessStatus ? ` · ${businessOutcomeLabel(turn.businessStatus)}` : ""}${turn.businessReason ? ` · ${turn.businessReason}` : ""}${turn.status === "failed" && turn.error ? ` · ${turn.error}` : ""}`
                      : String(item.state || "已接收")}
                </small>

                {traceSteps.length > 0 && (
                  <details className="foreman-trace-details">
                    <summary>
                      查看厂长本轮操作轨迹（{traceSteps.length} 步工具/邮箱调用）
                    </summary>
                    <ul className="foreman-trace-list">
                      {traceSteps.map((step) => (
                        <li key={step.id}>
                          <span className={`trace-badge ${step.kind}`}>{step.kind === "mailbox" ? "MAILBOX" : "TOOL"}</span>
                          <span className="trace-title">{step.title}</span>
                          <strong className="trace-status">{step.status}</strong>
                        </li>
                      ))}
                    </ul>
                  </details>
                )}

                {attachedCards.map((card) => (
                  <PassiveActionCard
                    key={card.id}
                    card={card}
                    inline
                    onChanged={onRefresh}
                    onConfigureForeman={onConfigureForeman}
                    onOpenSettings={onOpenSettings}
                  />
                ))}

                {turn?.cancellable && (foremanTurnStatus[turn.status]?.rank ?? 2) < 2 && (
                  <button
                    type="button"
                    className="text-button"
                    disabled={Boolean(cancelling)}
                    onClick={() => void cancel(turn.id)}
                  >
                    {cancelling === turn.id ? "取消中…" : "取消本轮"}
                  </button>
                )}
              </div>
            );
          })
        ) : (
          <div className="talk-empty">
            <span className="signal good" />
            <div>
              <p>描述目标，或点击任意节点/产物/设置上的「@引用」，厂长会自动装配并推进。</p>
              <div className="quick-intent-chips">
                <button type="button" className="chip-button" onClick={() => setText("帮我检查当前工厂的环境依赖与缺失凭据，弹出卡片让我补充")}>
                  检查缺失凭据并弹卡
                </button>
                <button type="button" className="chip-button" onClick={() => setText("帮我审查当前厂区的 Operator 绑定与 DAG 连接")}>
                  审查当前厂区拓扑
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Render any open cards that aren't bound to a specific message turn so the user never misses a passive prompt */}
        {openCards
          .filter((card) => {
            const ref = card.sourceRef ?? (typeof card.payload.inbox_id === "string" ? card.payload.inbox_id : undefined);
            return !ref || !orderedTalk.some((msg) => msg.role !== "user" && msg.role !== "human" && talkInboxId(msg, turns) === ref);
          })
          .slice(0, 3)
          .map((card) => (
            <PassiveActionCard
              key={card.id}
              card={card}
              inline
              onChanged={onRefresh}
              onConfigureForeman={onConfigureForeman}
              onOpenSettings={onOpenSettings}
            />
          ))}

        {firstRequest && openCards.every((c) => c.kind !== "secret_request") && (
          <PassiveSecretRequestCard secret={firstRequest} onSaved={onRefresh} />
        )}
      </div>

      <form className="talk-form" onSubmit={submit}>
        <ReferenceChipBar references={references} onRemove={onRemoveReference} onClear={onClearReferences} />
        <div className="talk-input-wrap">
        <textarea
          value={text}
          onChange={(event) => handleTextChange(event.target.value)}
          placeholder="告诉 Foreman 你想让工厂完成什么（也可让我帮你修改底层配置或申请密钥）…"
          rows={3}
        />
        {mentionQuery !== null && <MentionPicker query={mentionQuery} scope={scope} graph={bootstrap.graph.workarea ?? bootstrap.graph.factory} assets={bootstrap.assets} logs={bootstrap.logs} onSelect={selectMention} onClose={() => setMentionQuery(null)} />}
        </div>
        <button className="primary-button" type="submit" disabled={!text.trim() || sending}>
          {sending ? "发送中…" : "发送给 Foreman"}
        </button>
      </form>
    </aside>
  );
}
