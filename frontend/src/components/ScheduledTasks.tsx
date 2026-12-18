import { useContext, useEffect, useRef, useState, type ReactElement, type ReactNode } from "react";
import { FaultRefresh } from "../foreman-talk-history";
import { ApiError, cancelBusinessRunFaultRecheck, cancelScheduledPatrol, getScheduledTasks } from "../api";
import { t, type Locale, type TranslationKey } from "../i18n";
import type { ScheduledTask } from "../types";
import { LoadingIndicator } from "./LoadingIndicator";

export function ScheduledTasks({ locale, revision, patrolEnabled, onOpenRun, children }: {
  locale: Locale;
  revision: number;
  patrolEnabled: boolean;
  children: ReactNode;
  onOpenRun: (target: { systemId: string; runId: string; unitRunId: string }) => void;
}): ReactElement {
  const [items, setItems] = useState<ScheduledTask[]>();
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<TranslationKey>();
  const [feedback, setFeedback] = useState<{ message: TranslationKey; error?: boolean }>();
  const [busyTask, setBusyTask] = useState<string>();
  const [reload, setReload] = useState(0);
  const [patrolLimit, setPatrolLimit] = useState(3);
  const [resultsHeight, setResultsHeight] = useState<number>();
  const pending = useRef(false);
  const refreshRecovery = useContext(FaultRefresh);
  const results = useRef<HTMLDivElement>(null);
  const confirmedCancellation = useRef<string>(undefined);

  useEffect(() => {
    setResultsHeight(undefined);
    if (!patrolEnabled) setItems((current) => current?.filter(task => task.kind !== "foreman_patrol"));
  }, [patrolEnabled]);

  useEffect(() => {
    if (busyTask) return;
    const controller = new AbortController();
    // Let related SSE notifications share one refresh when emitted in a batch.
    const timer = window.setTimeout(() => {
      setLoading(true);
      void getScheduledTasks(controller.signal, patrolLimit)
        .then(({ items: next }) => {
          if (controller.signal.aborted) return;
          confirmedCancellation.current = undefined;
          setItems(next);
          setLoadError(undefined);
        })
        .catch((cause) => {
          if (controller.signal.aborted) return;
          const forbidden = cause instanceof ApiError && (cause.status === 401 || cause.status === 403);
          if (forbidden) setItems([]);
          const cancelledId = confirmedCancellation.current;
          if (!forbidden && cancelledId) setItems((current) => current?.filter(({ id }) => id !== cancelledId));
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
  }, [busyTask, reload, revision, patrolLimit, patrolEnabled]);

  const cancel = async (task: ScheduledTask) => {
    if (pending.current || loading || !task.cancellable) return;
    pending.current = true;
    // Keep the surrounding settings in place while these rows change.
    setResultsHeight(results.current?.getBoundingClientRect().height);
    setBusyTask(task.id);
    setFeedback(undefined);
    try {
      if (task.kind === "fault_followup") {
        const { systemId, runId, unitRunId, attempt, id } = task;
        await cancelBusinessRunFaultRecheck(systemId, runId, { unitRunId, attempt, waitId: id });
        refreshRecovery();
        setFeedback({ message: "faultRecheckCancelled" });
      } else {
        await cancelScheduledPatrol(task.id);
        setFeedback({ message: "scheduledPatrolCancelled" });
      }
      confirmedCancellation.current = task.id;
    } catch (cause) {
      const status = cause instanceof ApiError ? cause.status : undefined;
      if (status === 404 || status === 409) {
        if (task.kind === "fault_followup") refreshRecovery();
        setFeedback({ message: "scheduledTasksChanged" });
      } else {
        const message = status === 401 || status === 403 ? "scheduledTasksForbidden"
          : task.kind === "fault_followup" ? "faultRecheckCancelError" : "scheduledPatrolCancelError";
        setFeedback({ message, error: true });
      }
    } finally {
      pending.current = false;
      setLoading(true);
      setBusyTask(undefined);
    }
  };

  const tasks = patrolEnabled ? items ?? [] : items?.filter(task => task.kind !== "foreman_patrol") ?? [];
  const canExpand = patrolEnabled && patrolLimit < 100 && tasks.filter(task => task.kind === "foreman_patrol").length >= patrolLimit;

  return (
    <section className="panel shared-settings-card scheduled-tasks" aria-labelledby="scheduled-tasks-heading">
      <div className="panel-head">
        <h2 id="scheduled-tasks-heading">{t(locale, "scheduledTasks")}</h2>
        <button className="secondary-button" type="button" disabled={loading || Boolean(busyTask)} onClick={() => {
          setResultsHeight(undefined);
          setReload((current) => current + 1);
        }}>
          {t(locale, "scheduledTasksRefresh")}
        </button>
      </div>
      {children}
      <div className="scheduled-task-results" ref={results} style={{ blockSize: resultsHeight }}>
        <div className="scheduled-task-viewport" role="region" aria-labelledby="scheduled-tasks-heading" aria-busy={loading} tabIndex={0}>
          {loadError && <p className="context-note" role="alert">{t(locale, loadError)}</p>}
          {!items && loading && <LoadingIndicator label={t(locale, "scheduledTasksLoading")} />}
          {items && tasks.length === 0 && !loadError && <p className="context-note">{t(locale, "scheduledTasksEmpty")}</p>}
          {tasks.length > 0 && (
            <ul className="scheduled-task-list">
              {tasks.map((task) => {
                const isFault = task.kind === "fault_followup";
                const cancelling = busyTask === task.id;
                const action = isFault
                  ? (cancelling ? "faultRecheckCancelling" : "faultRecheckCancel")
                  : (cancelling ? "scheduledPatrolCancelling" : "scheduledPatrolCancel");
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
                        <button type="button" className="secondary-button" disabled={loading || Boolean(busyTask)} onClick={() => void cancel(task)}>
                          {t(locale, action)}
                        </button>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
        {(canExpand || feedback) && (
          <div className="scheduled-task-footer">
            {canExpand && (
              <button className="text-button" type="button" disabled={loading || Boolean(busyTask)} onClick={() => {
                setResultsHeight(undefined);
                setPatrolLimit(limit => Math.min(100, limit + 7));
              }}>{t(locale, "showMorePatrols")}</button>
            )}
            {feedback && <p className="scheduled-task-feedback" role={feedback.error ? "alert" : "status"}>{t(locale, feedback.message)}</p>}
          </div>
        )}
      </div>
    </section>
  );
}
