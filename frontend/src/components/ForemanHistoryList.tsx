import { tr } from "../translations";
import { t } from "../i18n";
import { useLocale } from "../locale";
import { useCallback, useEffect, useRef, useState } from "react";
import { getForemanHistory } from "../api";
import { faultPresentation, foremanTurnPresentation, isForemanReply } from "../foreman-turn-presentation";
import { mergeFaultHistory } from "../foreman-talk-history";
import type { ForemanHistoryItem, ForemanTurn } from "../types";

interface Props {
  sessionId?: string;
  selectedId?: string;
  recoveryRevision?: number;
  statusLabel: (turn: ForemanTurn) => string;
  onSelect: (item: ForemanHistoryItem) => void;
}

export function ForemanHistoryList({ sessionId, selectedId, statusLabel, onSelect, recoveryRevision }: Props) {
  const locale = useLocale();
  const request = useRef<AbortController | null>(null);
  const [items, setItems] = useState<ForemanHistoryItem[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const loaded = useRef(0);

  const load = useCallback(async (after?: string) => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setLoading(true);
    setError("");
    try {
      // Retain already-open pages during a background refresh, including their
      // cursor positions for an older selected conversation.
      const refreshed: ForemanHistoryItem[] = [];
      let next: string | null | undefined = after;
      do {
        const pageCursor: string | undefined = next ?? undefined;
        const page = await getForemanHistory(pageCursor, controller.signal, sessionId);
        if (controller.signal.aborted) return;
        refreshed.push(...page.items.map(item => ({ ...item, pageCursor })));
        next = page.nextCursor;
        if (next === pageCursor || !page.items.length) break;
      } while (!after && next && refreshed.length < loaded.current);
      if (controller.signal.aborted) return;
      loaded.current = after ? loaded.current + refreshed.length : refreshed.length;
      setItems(current => {
        if (!after) return refreshed;
        const known = new Set(current.map(item => item.foremanTurn.id));
        return [...current, ...refreshed.filter(item => !known.has(item.foremanTurn.id))];
      });
      setCursor(next ?? null);
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : tr(locale, "读取历史对话失败"));
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [sessionId]);

  useEffect(() => {
    const timer = window.setTimeout(() => void load(), loaded.current ? 100 : 0);
    return () => { window.clearTimeout(timer); request.current?.abort(); };
  }, [load, recoveryRevision]);

  return (
    <section className="foreman-history-list" id="foreman-history" aria-label={tr(locale, "历史对话")} aria-busy={loading}>
      <ul>
        {mergeFaultHistory(items).map(item => {
          const turn = item.executionTurn ?? item.foremanTurn;
          const { title } = foremanTurnPresentation(item.message, item.messages.filter(isForemanReply).at(-1), turn, locale);
          const at = item.foremanTurn.createdAt ?? item.message.createdAt ?? item.foremanTurn.queuedAt;
          const id = item.foremanTurn.id;
          return (
            <li key={id}>
              <button type="button" className="foreman-history-row" data-inbox-id={id} data-status={turn.status}
                aria-current={selectedId === id ? "true" : undefined} onClick={() => onSelect(item)}>
                <strong title={title}>{title}</strong>
                <span>{faultPresentation(item.message, turn, locale)?.label ?? statusLabel(turn)}</span>
                <time dateTime={at}>{at && new Date(at).toLocaleString(locale, { dateStyle: "short", timeStyle: "short" })}</time>
              </button>
            </li>
          );
        })}
      </ul>
      {loading && <p role="status">{tr(locale, "正在读取…")}</p>}
      {!loading && !error && !items.length && <p>{tr(locale, "暂无历史对话")}</p>}
      {error && <p role="alert">{error}</p>}
      {!loading && (error || cursor) && <button type="button" className="text-button" onClick={() => void load(cursor ?? undefined)}>
        {error ? t(locale, "recycleRetry") : tr(locale, "加载更多")}
      </button>}
    </section>
  );
}
