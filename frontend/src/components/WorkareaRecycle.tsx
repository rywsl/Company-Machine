import { deletionPhrase } from "../../../shared/locales";
import { useEffect, useId, useRef, useState, type FormEvent, type ReactElement } from "react";
import { ApiError, getRecycledWorkareas, restoreRecycledWorkarea } from "../api";
import { t, type Locale, type TranslationKey } from "../i18n";
import type { RecycledWorkarea, WorkareaDeletionScope } from "../types";
import { LoadingIndicator } from "./LoadingIndicator";

const recycleErrorMessages: Record<string, TranslationKey> = {
  RECYCLE_CONFIRMATION_INVALID: "recycleConfirmationInvalid",
  RECYCLE_EXPIRED: "recycleExpired",
  RECYCLE_NOT_FOUND: "recycleNotFound",
  FORBIDDEN_SCOPE: "recycleForbidden",
  FORBIDDEN_ROLE: "recycleForbidden",
};

function recycleError(error: unknown, fallback: TranslationKey): TranslationKey {
  if (error instanceof ApiError) {
    const code = (error.payload as { code?: unknown } | null)?.code;
    if (typeof code === "string" && Object.hasOwn(recycleErrorMessages, code)) return recycleErrorMessages[code]!;
    if (error.status === 403) return "recycleForbidden";
  }
  return fallback;
}

function DeleteWorkareaConfirmation({ name, scopeDescription, locale, onDelete, onCancel }: {
  name: string;
  scopeDescription: string;
  locale: Locale;
  onDelete: (confirmation: string) => Promise<void>;
  onCancel: () => void;
}): ReactElement {
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const confirmationInput = useRef<HTMLInputElement>(null);
  const [confirmation, setConfirmation] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<TranslationKey>();
  const expected = deletionPhrase(locale, name);
  const canSubmit = !pending && confirmation === expected;

  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    element.showModal();
    confirmationInput.current?.focus();
    return () => element.close();
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canSubmit) return;
    setPending(true);
    setError(undefined);
    try {
      await onDelete(confirmation);
    } catch (cause) {
      setError(recycleError(cause, "recycleMoveFailed"));
      setPending(false);
    }
  }

  return (
    <dialog
      ref={dialog}
      className="action-modal recycle-confirmation"
      aria-labelledby={`${id}-title`}
      aria-describedby={`${id}-description ${id}-stop-runs`}
      onCancel={(event) => {
        event.preventDefault();
        if (!pending) onCancel();
      }}
    >
      <form onSubmit={(event) => void submit(event)} aria-busy={pending}>
        <div className="action-modal-head">
          <h2 id={`${id}-title`}>{t(locale, "recycleConfirmTitle")}</h2>
        </div>
        <p className="action-modal-summary" id={`${id}-description`}>{scopeDescription}</p>
        <p className="action-modal-summary" id={`${id}-stop-runs`}>{t(locale, "recycleStopRuns")}</p>
        <label className="config-field">
          <span>{t(locale, "recycleConfirmPrompt")}</span>
          <code id={`${id}-phrase`} className="recycle-confirmation-phrase">{expected}</code>
          <input
            ref={confirmationInput}
            type="text"
            aria-label={t(locale, "recycleConfirmInput")}
            aria-describedby={`${id}-phrase`}
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            value={confirmation}
            onChange={(event) => setConfirmation(event.target.value)}
            disabled={pending}
          />
        </label>
        {error && <p className="recycle-error" role="alert">{t(locale, error)}</p>}
        <div className="recycle-confirmation-actions">
          <button className="secondary-button" type="button" disabled={pending} onClick={onCancel}>{t(locale, "recycleCancel")}</button>
          <button className="secondary-button recycle-danger-button" type="submit" disabled={!canSubmit}>
            {t(locale, pending ? "recycleMoving" : "recycleMove")}
          </button>
        </div>
      </form>
    </dialog>
  );
}

const deletionScopes = [
  { value: "unit_only", label: "recycleUnitOnly", description: "recycleKeepProjects" },
  { value: "unit_and_projects", label: "recycleUnitAndProjects", description: "recycleDeleteScope" },
] as const;

export function WorkareaDelete({ name, projectCount, locale, onDelete }: {
  name: string;
  projectCount: number;
  locale: Locale;
  onDelete: (confirmation: string, deleteScope: WorkareaDeletionScope) => Promise<void>;
}): ReactElement {
  const id = useId();
  const [deletionScope, setDeletionScope] = useState<WorkareaDeletionScope>();
  const [confirmingScope, setConfirmingScope] = useState<WorkareaDeletionScope>();
  const count = projectCount.toLocaleString(locale);
  const availableScope = projectCount > 0 ? deletionScope : "unit_only";
  const choice = deletionScopes.find(({ value }) => value === confirmingScope);

  return (
    <details className="detail-collapse recycle-delete">
      <summary>{t(locale, "recycleDeleteUnit")}</summary>
      {projectCount > 0 ? (
        <fieldset className="recycle-delete-scopes">
          <legend>{t(locale, "recycleScopeLabel")}</legend>
          {deletionScopes.map(({ value, label, description }) => (
            <label key={value}>
              <input
                type="radio"
                name={`${id}-scope`}
                checked={deletionScope === value}
                onChange={() => setDeletionScope(value)}
                aria-label={t(locale, label)}
                aria-describedby={`${id}-${value}-description`}
              />
              <span>
                <strong>{t(locale, label)}</strong>
                <small id={`${id}-${value}-description`}>{t(locale, description).replace("{count}", () => count)}</small>
              </span>
            </label>
          ))}
        </fieldset>
      ) : <p>{t(locale, "recycleDeleteEmptyUnit")}</p>}
      <p>{t(locale, "recycleStopRuns")}</p>
      <p>{t(locale, "recycleRetention")}</p>
      <button className="secondary-button recycle-danger-button" type="button" disabled={!availableScope}
        onClick={() => setConfirmingScope(availableScope)}>
        {t(locale, "recycleMove")}
      </button>
      {choice && (
        <DeleteWorkareaConfirmation
          name={name}
          locale={locale}
          scopeDescription={t(locale, projectCount > 0 ? choice.description : "recycleDeleteEmptyUnit").replace("{count}", () => count)}
          onDelete={async (confirmation) => {
            await onDelete(confirmation, choice.value);
            setConfirmingScope(undefined);
          }}
          onCancel={() => setConfirmingScope(undefined)}
        />
      )}
    </details>
  );
}

interface RecycleSnapshot {
  items: RecycledWorkarea[];
  serverClockOffset: number;
}

function recycledScopeSummary(item: RecycledWorkarea, locale: Locale): string {
  if (item.projectCount === 0) return t(locale, "recycleEntryUnitOnly");
  const key = item.scope === "unit_only" ? "recycleEntryUnitOnlyWithProjects" : "recycleEntryUnitAndProjects";
  return t(locale, key).replace("{count}", () => item.projectCount.toLocaleString(locale));
}

export function WorkareaRecycleBin({ locale, revision, onRestored }: {
  locale: Locale;
  revision: number;
  onRestored: () => void;
}): ReactElement {
  const id = useId();
  const [snapshot, setSnapshot] = useState<RecycleSnapshot>();
  const [loadError, setLoadError] = useState<TranslationKey>();
  const [busyId, setBusyId] = useState<string>();
  const [feedback, setFeedback] = useState<{ error: TranslationKey } | { name: string }>();
  const [reload, setReload] = useState(0);

  useEffect(() => {
    function reloadOnReturn() {
      if (document.visibilityState === "visible") setReload((current) => current + 1);
    }
    document.addEventListener("visibilitychange", reloadOnReturn);
    return () => document.removeEventListener("visibilitychange", reloadOnReturn);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void getRecycledWorkareas(controller.signal).then(({ items, serverTime }) => {
      if (controller.signal.aborted) return;
      const now = Date.parse(serverTime);
      setSnapshot({
        items: items.filter((item) => Date.parse(item.expiresAt) > now),
        serverClockOffset: now - performance.now(),
      });
      setLoadError(undefined);
    }).catch((error: unknown) => {
      if (!controller.signal.aborted) setLoadError(recycleError(error, "recycleLoadFailed"));
    });
    return () => controller.abort();
  }, [revision, reload]);

  useEffect(() => {
    if (!snapshot?.items.length) return;
    const nextExpiry = snapshot.items.reduce((earliest, item) => Math.min(earliest, Date.parse(item.expiresAt)), Infinity);
    const timer = window.setTimeout(() => {
      const now = performance.now() + snapshot.serverClockOffset;
      setSnapshot((current) => current === snapshot ? {
        ...snapshot, items: snapshot.items.filter((item) => Date.parse(item.expiresAt) > now),
      } : current);
      setReload((current) => current + 1);
    }, Math.max(1, nextExpiry - (performance.now() + snapshot.serverClockOffset)));
    return () => window.clearTimeout(timer);
  }, [snapshot]);

  async function restore(item: RecycledWorkarea) {
    setBusyId(item.id);
    setFeedback(undefined);
    try {
      await restoreRecycledWorkarea(item.id);
    } catch (cause) {
      setFeedback({ error: recycleError(cause, "recycleRestoreFailed") });
      return;
    } finally {
      setReload((current) => current + 1);
      setBusyId(undefined);
    }
    setSnapshot((current) => current && { ...current, items: current.items.filter(({ id }) => id !== item.id) });
    setFeedback({ name: item.name });
    onRestored();
  }

  return (
    <section className="panel shared-settings-card recycle-bin" aria-labelledby={`${id}-heading`}>
      <div className="panel-head">
        <h2 id={`${id}-heading`}>{t(locale, "recycleBin")}</h2>
      </div>
      <p className="settings-help">{t(locale, "recycleRetention")}</p>
      {loadError && (
        <div className="recycle-bin-load-error">
          <p className="recycle-error" role="alert">{t(locale, loadError)}</p>
          <button className="secondary-button" type="button" onClick={() => {
            setLoadError(undefined);
            setReload((current) => current + 1);
          }}>{t(locale, "recycleRetry")}</button>
        </div>
      )}
      {!snapshot && !loadError && <LoadingIndicator label={t(locale, "recycleBinLoading")} />}
      {snapshot && snapshot.items.length === 0 && !loadError && <p className="context-note">{t(locale, "recycleBinEmpty")}</p>}
      {snapshot && snapshot.items.length > 0 && (
        <ul className="recycle-bin-list">
          {snapshot.items.map((item, index) => (
            <li className="recycle-bin-row" key={item.id}>
              <div>
                <strong id={`${id}-item-${index}`}>{item.name}</strong>
                <small>{t(locale, "recycleExpiresAt")} <time dateTime={item.expiresAt}>
                  {new Date(item.expiresAt).toLocaleString(locale, { dateStyle: "medium", timeStyle: "medium" })}
                </time></small>
                <small>{recycledScopeSummary(item, locale)}</small>
              </div>
              <button className="secondary-button" type="button" aria-describedby={`${id}-item-${index}`}
                disabled={Boolean(busyId)} onClick={() => void restore(item)}>
                {t(locale, busyId === item.id ? "recycleRestoring" : "recycleRestore")}
              </button>
            </li>
          ))}
        </ul>
      )}
      {feedback && ("error" in feedback ? (
        <p className="recycle-error" role="alert">{t(locale, feedback.error)}</p>
      ) : (
        <p className="settings-help" role="status">{t(locale, "recycleRestored").replace("{name}", () => feedback.name)}</p>
      ))}
    </section>
  );
}
