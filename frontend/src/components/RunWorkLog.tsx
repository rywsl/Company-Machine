import { tr, byLocale } from "../translations";
import { t } from "../i18n";
import { useLocale } from "../locale";
import { useEffect, useRef, useState } from "react";
import { getRunWorkLog } from "../api";
import type { RunWorkEvent, UnitRun } from "../types";
import { LoadingIndicator } from "./LoadingIndicator";

// The API supplies events in descending sequence order, even across page boundaries.
export function groupCalls(events: RunWorkEvent[]) {
  type Call = { key: string; first: RunWorkEvent; last: RunWorkEvent };
  const calls = new Map<string, Call>();
  const result: Call[] = [];
  for (const event of events) {
    const previous = result.at(-1);
    if (event.type === "message" && previous?.last.type === "message" && event.status === "completed"
      && previous.last.status === event.status && previous.last.unitRunId === event.unitRunId
      && previous.last.sessionId === event.sessionId && previous.last.attempt === event.attempt
      && typeof event.output === "string" && typeof previous.last.output === "string") {
      previous.first = event;
      previous.last = { ...previous.last, output: event.output + previous.last.output };
      continue;
    }
    const id = event.callId && event.type !== "message"
      ? JSON.stringify([event.unitRunId, event.attempt, event.sessionId, event.type, event.callId]) : undefined;
    const call = id && calls.get(id);
    if (call && event.phase === "started") {
      call.first = event;
      if (call.last.output == null && event.output != null) call.last = { ...call.last, output: event.output };
    } else {
      const item = { key: event.id, first: event, last: event };
      if (id) calls.set(id, item);
      result.push(item);
    }
  }
  return result;
}

const callLabels = byLocale((locale) => ({ script: tr(locale, "脚本调用 Machine"), machine: "Machine", tool: tr(locale, "Operator 工具"), message: tr(locale, "Operator 发言") }));
const statusLabels = byLocale((locale) => ({ running: tr(locale, "执行中"), completed: t(locale, "foremanPlanCompleted"), failed: tr(locale, "失败") }));
const detailText = (value: unknown) => typeof value === "string" ? value : JSON.stringify(value, null, 2);

export function RunWorkLog({ systemId, runId, units, active }: {
  systemId: string;
  runId: string;
  units: readonly UnitRun[];
  active: boolean;
}) {
  const locale = useLocale();
  const timeText = (at: string) => new Date(at).toLocaleString(locale);
  const [open, setOpen] = useState(false);
  const [events, setEvents] = useState<RunWorkEvent[]>([]);
  const [before, setBefore] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const newest = useRef<number | undefined>(undefined);
  const olderRequest = useRef<AbortController | null>(null);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    let timer: number | undefined;
    const refresh = async () => {
      const seq = newest.current;
      if (seq === undefined) setLoading(true);
      let delay = 2000;
      try {
        const page = await getRunWorkLog(systemId, runId, controller.signal, seq === undefined ? undefined : { direction: "after", seq });
        if (controller.signal.aborted) return;
        if (seq === undefined) {
          setBefore(page.olderCursor);
          setEvents(page.items);
        } else if (page.items.length) {
          setEvents((current) => [...page.items].reverse().concat(current));
          if (page.hasMore ?? (page.items.length === 50)) delay = 0;
        }
        newest.current = page.cursor ?? page.items.reduce((max, item) => Math.max(max, item.seq), seq ?? 0);
        setError("");
      } catch {
        if (!controller.signal.aborted) setError(tr(locale, "无法读取工作日志"));
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false);
          if (active || delay === 0) timer = window.setTimeout(() => void refresh(), delay);
        }
      }
    };
    void refresh();
    return () => {
      controller.abort();
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [active, open, retry, runId, systemId]);

  useEffect(() => () => olderRequest.current?.abort(), []);

  async function loadOlder() {
    if (before === null || olderRequest.current) return;
    const request = new AbortController();
    olderRequest.current = request;
    setLoading(true);
    try {
      const page = await getRunWorkLog(systemId, runId, request.signal, { direction: "before", seq: before });
      if (request.signal.aborted) return;
      setEvents((current) => current.concat(page.items));
      setBefore(page.olderCursor);
      setError("");
    } catch {
      if (!request.signal.aborted) setError(tr(locale, "无法读取更早的工作日志"));
    } finally {
      olderRequest.current = null;
      if (!request.signal.aborted) setLoading(false);
    }
  }

  const unitsById = new Map(units.map((unit) => [unit.id, unit]));
  return (
    <details className="run-unit-card run-work-log" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary><strong>{tr(locale, "工作日志")}</strong><span aria-hidden="true">{open ? "▴" : "▾"}</span></summary>
      {open && (
        <div className="run-work-log-list">
          {loading && <LoadingIndicator label={tr(locale, "正在读取工作日志…")} />}
          {error && <div className="context-note" role="status">{error} <button className="text-button" onClick={() => setRetry((value) => value + 1)}>{t(locale, "recycleRetry")}</button></div>}
          {!events.length && !loading && !error && <div className="context-note">{tr(locale, "暂无可见发言或调用记录。")}</div>}
          {groupCalls(events).map(({ key, first, last }) => {
            const unit = unitsById.get(last.unitRunId);
            const source = [unit?.unitId ?? last.unitRunId, last.attempt && tr(locale, "第 {0} 次尝试", last.attempt)].filter(Boolean).join(" · ");
            if (last.type === "message") return (
              <article className="run-work-message" key={key}>
                <strong>{last.status === "failed" ? tr(locale, "Operator 会话异常") : tr(locale, "Operator 发言")}</strong>
                <small>{source} · <time dateTime={first.at}>{timeText(first.at)}</time></small>
                <p>{detailText(last.output)}</p>
              </article>
            );
            const input = first.input ?? last.input;
            const output = last.output ?? first.output;
            const interrupted = last.status === "running" && unit && (["failed", "cancelled", "completed", "blocked", "waiting_resources"].includes(unit.status)
              || (unit.attempt && last.attempt && unit.attempt > last.attempt));
            return (
              <details className="run-work-call" key={key}>
                <summary>
                  <span className="run-unit-heading">
                    <strong className="breakable">{first.name ?? last.name ?? callLabels[locale][last.type]}</strong>
                    <small>{callLabels[locale][last.type]} · <time dateTime={first.at}>{timeText(first.at)}</time></small>
                  </span>
                  <span className={`status-badge ${last.status === "failed" ? "bad" : last.status === "completed" ? "good" : "warn"}`}>
                    {interrupted ? tr(locale, "未记录结束") : statusLabels[locale][last.status]}
                  </span>
                </summary>
                <div className="context-line"><span>{tr(locale, "工位")}</span><strong className="breakable">{source}</strong></div>
                {(last.machineId || first.machineId) && <div className="context-line"><span>Machine</span><strong className="breakable">{last.machineId ?? first.machineId}</strong></div>}
                {last.phase === "finished" && first !== last && <div className="context-line"><span>{tr(locale, "结束时间")}</span><time dateTime={last.at}>{timeText(last.at)}</time></div>}
                {last.exitCode !== undefined && <div className="context-line"><span>{tr(locale, "退出码")}</span><strong>{last.exitCode}</strong></div>}
                {input !== undefined && <div><strong>{tr(locale, "调用参数")}</strong><pre className="markdown-code">{detailText(input)}</pre></div>}
                {output !== undefined && <div><strong>{tr(locale, "返回结果")}</strong><pre className="markdown-code">{detailText(output)}</pre></div>}
                {input === undefined && output === undefined && <p className="context-note">{tr(locale, "该调用没有记录参数或返回结果。")}</p>}
              </details>
            );
          })}
          {before !== null && <button type="button" className="text-button" disabled={loading} onClick={() => void loadOlder()}>{tr(locale, "加载更早的记录")}</button>}
        </div>
      )}
    </details>
  );
}
