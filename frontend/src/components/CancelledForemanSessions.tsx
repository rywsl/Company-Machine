import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, getCancelledForemanSessions, retryCancelledForemanSession, type CancelledForemanSession, type WebScope } from "../api";
import { foremanTurnPresentation } from "../foreman-turn-presentation";
import type { ForemanTurn, TalkMessage } from "../types";

type Props = {
  scope?: WebScope;
  now: number;
  onClose: () => void;
  onRetried: (turn: ForemanTurn, message: TalkMessage) => void;
};

export function CancelledForemanSessions({ scope, now, onClose, onRetried }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const loadingRequest = useRef<AbortController | null>(null);
  const [items, setItems] = useState<CancelledForemanSession[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [retrying, setRetrying] = useState<string>();
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const systemId = scope?.business_system_id;
  const projectId = scope?.project_id;
  const load = useCallback(async (cursor?: string) => {
    loadingRequest.current?.abort();
    const request = new AbortController();
    loadingRequest.current = request;
    setLoading(true);
    try {
      const page = await getCancelledForemanSessions({ business_system_id: systemId, project_id: projectId }, cursor, request.signal);
      if (request.signal.aborted) return;
      setItems(current => {
        if (!cursor) return page.items;
        const known = new Set(current.map(item => item.foremanTurn.id));
        return [...current, ...page.items.filter(item => !known.has(item.foremanTurn.id))];
      });
      setNextCursor(page.nextCursor);
    } catch (cause) {
      if (!request.signal.aborted) setError(cause instanceof Error ? cause.message : "读取已取消会话失败");
    } finally {
      if (!request.signal.aborted) setLoading(false);
    }
  }, [systemId, projectId]);
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    void load();
    return () => {
      loadingRequest.current?.abort();
      element?.close();
    };
  }, [load]);

  const retry = async ({ foremanTurn, message }: CancelledForemanSession) => {
    setRetrying(foremanTurn.id);
    setError("");
    setNotice("");
    try {
      const result = await retryCancelledForemanSession(foremanTurn.id, scope);
      if (!dialog.current?.open) return;
      onRetried(result.foremanTurn, result.message);
      setItems(current => current.map(item => item.foremanTurn.id === foremanTurn.id
        ? { ...item, retryAvailable: false, retryReason: "已重新提交" } : item));
      setNotice(`已重试「${foremanTurnPresentation(message, undefined).title}」`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "重试失败");
      if (cause instanceof ApiError && cause.status === 409 && dialog.current?.open) await load();
    } finally { setRetrying(undefined); }
  };

  const recent = items.filter(({ foremanTurn }) => Date.parse(foremanTurn.completedAt ?? "") >= now - 24 * 60 * 60 * 1000);
  return (
    <dialog ref={dialog} className="foreman-cancelled-dialog" aria-labelledby="foreman-cancelled-title"
      onCancel={event => { event.preventDefault(); onClose(); }}>
      <header>
        <h3 id="foreman-cancelled-title">最近 24 小时已取消的会话</h3>
        <button className="icon-button" type="button" aria-label="关闭已取消会话" autoFocus onClick={onClose}>×</button>
      </header>
      {error && <p role="alert">{error} <button className="text-button" type="button" disabled={loading} onClick={() => { setError(""); void load(); }}>刷新列表</button></p>}
      {notice && <p role="status">{notice}</p>}
      <ul>
        {recent.map(item => {
          const { title, systemBody } = foremanTurnPresentation(item.message, undefined);
          const runId = item.message.metadata?.run_id;
          return <li key={item.foremanTurn.id}>
            <div className="queued-session-info">
              <strong>{title}</strong>
              <small>{[systemBody ? "系统" : "你", typeof runId === "string" && `运行 ${runId.slice(0, 8)}`,
                new Date(item.foremanTurn.completedAt!).toLocaleString()].filter(Boolean).join(" · ")}</small>
              {!item.retryAvailable && item.retryReason && <small>{item.retryReason}</small>}
            </div>
            <button className="secondary-button" type="button" disabled={!item.retryAvailable || Boolean(retrying) || loading}
              onClick={() => void retry(item)}>{retrying === item.foremanTurn.id ? "重试中…" : "重试"}</button>
          </li>;
        })}
      </ul>
      {loading && <p role="status">正在读取…</p>}
      {!loading && !error && !recent.length && <p>最近 24 小时没有已取消的会话。</p>}
      {nextCursor && <button type="button" className="text-button" disabled={loading || Boolean(retrying)}
        onClick={() => { setError(""); void load(nextCursor); }}>加载更多</button>}
    </dialog>
  );
}
