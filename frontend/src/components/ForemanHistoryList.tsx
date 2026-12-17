import { useCallback, useEffect, useRef, useState } from "react";
import { getForemanHistory, type WebScope } from "../api";
import { foremanTurnPresentation, isForemanReply } from "../foreman-turn-presentation";
import type { ForemanHistoryItem, ForemanTurn } from "../types";

interface Props {
  scope?: WebScope;
  selectedId?: string;
  statusLabel: (turn: ForemanTurn) => string;
  onSelect: (item: ForemanHistoryItem) => void;
}

export function ForemanHistoryList({ scope, selectedId, statusLabel, onSelect }: Props) {
  const request = useRef<AbortController | null>(null);
  const [items, setItems] = useState<ForemanHistoryItem[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const systemId = scope?.business_system_id;
  const projectId = scope?.project_id;

  const load = useCallback(async (after?: string) => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setLoading(true);
    setError("");
    try {
      const page = await getForemanHistory({ business_system_id: systemId, project_id: projectId }, after, controller.signal);
      if (controller.signal.aborted) return;
      setItems(current => {
        if (!after) return page.items;
        const known = new Set(current.map(item => item.foremanTurn.id));
        return [...current, ...page.items.filter(item => !known.has(item.foremanTurn.id))];
      });
      setCursor(page.nextCursor);
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "读取历史对话失败");
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [systemId, projectId]);

  useEffect(() => {
    void load();
    return () => request.current?.abort();
  }, [load]);

  return (
    <section className="foreman-history-list" id="foreman-history" aria-label="历史对话" aria-busy={loading}>
      <ul>
        {items.map(item => {
          const turn = item.executionTurn ?? item.foremanTurn;
          const { title } = foremanTurnPresentation(item.message, item.messages.filter(isForemanReply).at(-1), turn);
          const at = item.foremanTurn.createdAt ?? item.message.createdAt ?? item.foremanTurn.queuedAt;
          const id = item.foremanTurn.id;
          return (
            <li key={id}>
              <button type="button" className="foreman-history-row" data-inbox-id={id} data-status={turn.status}
                aria-current={selectedId === id ? "true" : undefined} onClick={() => onSelect(item)}>
                <strong title={title}>{title}</strong>
                <span>{statusLabel(turn)}</span>
                <time dateTime={at}>{at && new Date(at).toLocaleString(undefined, { dateStyle: "short", timeStyle: "short" })}</time>
              </button>
            </li>
          );
        })}
      </ul>
      {loading && <p role="status">正在读取…</p>}
      {!loading && !error && !items.length && <p>暂无历史对话</p>}
      {error && <p role="alert">{error}</p>}
      {!loading && (error || cursor) && <button type="button" className="text-button" onClick={() => void load(cursor ?? undefined)}>
        {error ? "重试" : "加载更多"}
      </button>}
    </section>
  );
}
