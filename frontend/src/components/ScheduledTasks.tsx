import { useEffect, useRef, useState, type ReactElement, type ReactNode } from "react";
import { ApiError, cancelBusinessRunFaultRecheck, cancelScheduledPatrol, getScheduledTasks } from "../api";
import { t, type Locale, type TranslationKey } from "../i18n";
import type { ScheduledTask } from "../types";
import { LoadingIndicator } from "./LoadingIndicator";

export function ScheduledTasks({ locale, revision, onOpenRun, children }: {
  locale: Locale;
  revision: number;
  children: ReactNode;
  onOpenRun: (target: { systemId: string; runId: string; unitRunId: string }) => void;
}): ReactElement {
  const [items, setItems] = useState<ScheduledTask[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<TranslationKey>();
  const [feedback, setFeedback] = useState<{ message: TranslationKey; error?: boolean }>();
  const [busyTask, setBusyTask] = useState<string>();
  const [reload, setReload] = useState(0);
  const [patrolLimit, setPatrolLimit] = useState(3);
  const pending = useRef(false);

  useEffect(() => {
    if (busyTask) return;
    const controller = new AbortController();
    // Let related SSE notifications share one refresh when emitted in a batch.
    const timer = window.setTimeout(() => {
      setLoading(true);
      setLoadError(undefined);
      void getScheduledTasks(controller.signal, patrolLimit)
        .then(({ items: next }) => {
          if (!controller.signal.aborted) setItems(next);
        })
        .catch((cause) => {
          if (controller.signal.aborted) return;
          const forbidden = cause instanceof ApiError && (cause.status === 401 || cause.status === 403);
          if (forbidden) setItems([]);
          setLoadError(forbidden ? "scheduledTasksLoadForbidden" : "scheduledTasksUnavailable");
        })
        .finally(() => {
          if (!controller.signal.aborted) setLoading(false);
        });
    }, 80);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [busyTask, reload, revision, patrolLimit]);

  const cancel = async (task: ScheduledTask) => {
    if (pending.current || !task.cancellable) return;
    pending.current = true;
    setBusyTask(task.id);
    setFeedback(undefined);
    try {
      if (task.kind === "fault_followup") {
        const { systemId, runId, unitRunId, attempt, id } = task;
        await cancelBusinessRunFaultRecheck(systemId, runId, { unitRunId, attempt, waitId: id });
        setFeedback({ message: "faultRecheckCancelled" });
      } else {
        await cancelScheduledPatrol(task.id);
        setFeedback({ message: "scheduledPatrolCancelled" });
      }
      setItems((current) => current.filter(({ id }) => id !== task.id));
    } catch (cause) {
      const status = cause instanceof ApiError ? cause.status : undefined;
      if (status === 404 || status === 409) {
        setFeedback({ message: "scheduledTasksChanged" });
      } else {
        const message = status === 401 || status === 403 ? "scheduledTasksForbidden"
          : task.kind === "fault_followup" ? "faultRecheckCancelError" : "scheduledPatrolCancelError";
        setFeedback({ message, error: true });
      }
    } finally {
      pending.current = false;
      setBusyTask(undefined);
    }
  };

  return (
    <section className="panel shared-settings-card scheduled-tasks" aria-labelledby="scheduled-tasks-heading" aria-busy={loading}>
      <div className="panel-head">
        <h2 id="scheduled-tasks-heading">{t(locale, "scheduledTasks")}</h2>
        <button className="secondary-button" type="button" disabled={loading || Boolean(busyTask)} onClick={() => setReload((current) => current + 1)}>
          {t(locale, "scheduledTasksRefresh")}
        </button>
      </div>
      {children}
      {feedback && <p className={feedback.error ? "context-note" : "field-hint"} role={feedback.error ? "alert" : "status"}>{t(locale, feedback.message)}</p>}
      {loadError && <p className="context-note" role="alert">{t(locale, loadError)}</p>}
      {loading && !items.length && <LoadingIndicator label={t(locale, "scheduledTasksLoading")} />}
      {!loading && !loadError && !items.length && <p className="context-note">{t(locale, "scheduledTasksEmpty")}</p>}
      {items.length > 0 && (
        <ul className="scheduled-task-list">
          {items.map((task) => {
            const isFault = task.kind === "fault_followup";
            const action = isFault
              ? (busyTask === task.id ? "faultRecheckCancelling" : "faultRecheckCancel")
              : (busyTask === task.id ? "scheduledPatrolCancelling" : "scheduledPatrolCancel");
            return (
              <li className="scheduled-task" key={task.id}>
                <time className="scheduled-task-time" dateTime={task.scheduledAt}>
                  {new Date(task.scheduledAt).toLocaleString(locale, { dateStyle: "medium", timeStyle: "short" })}
                </time>
                <div className="scheduled-task-content">
                  <strong>{t(locale, isFault ? "scheduledFaultFollowup" : "scheduledPatrol")}</strong>
                  {isFault && <span>{[task.systemName, task.unitName].filter(Boolean).join(" · ")}</span>}
                  {isFault && task.dependency && <span>{task.dependency}</span>}
                  {isFault && task.wakeOnEvidenceChange && <small>{t(locale, "faultRecheckEarly")}</small>}
                </div>
                <div className="scheduled-task-actions">
                  {isFault && (
                    <button type="button" className="text-button" onClick={() => onOpenRun({ systemId: task.systemId, runId: task.runId, unitRunId: task.unitRunId })}>
                      {t(locale, "scheduledTasksViewRun")}
                    </button>
                  )}
                  {task.cancellable && !loadError && (
                    <button type="button" className="secondary-button" disabled={Boolean(busyTask)} onClick={() => void cancel(task)}>
                      {t(locale, action)}
                    </button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {patrolLimit < 100 && items.filter(task => task.kind === "foreman_patrol").length >= patrolLimit && (
        <button className="text-button scheduled-task-more" type="button" disabled={loading || Boolean(busyTask)}
          onClick={() => setPatrolLimit(limit => Math.min(100, limit + 7))}>{t(locale, "showMorePatrols")}</button>
      )}
    </section>
  );
}
