import { useEffect, useState } from "react";
import { ApiError, getFactoryContinuations, updateBusinessSystemControl } from "../api";
import { t, type Locale, type TranslationKey } from "../i18n";
import type { FactoryContinuation, FactoryJoin, GraphNode } from "../types";

const policies = {
  per_source: "factoryJoinEach", all_success: "factoryJoinAll", any_success: "factoryJoinAny",
} as const;
const reasons: Record<string, TranslationKey> = {
  FACTORY_SOURCE_FAILED: "factorySourceFailed", FACTORY_SOURCE_CANCELLED: "factorySourceCancelled",
  BUSINESS_SYSTEM_DISABLED: "factoryTargetDisabled", BUSINESS_SYSTEM_ARCHIVED: "factoryTargetDisabled",
  BUSINESS_ACCEPTANCE_REQUIRED: "factoryTargetAcceptance", BUSINESS_BUNDLE_ACCEPTANCE_REQUIRED: "factoryTargetAcceptance",
  NO_EXECUTABLE_WORKSTATIONS: "factoryNoWorkstations",
};

export function FactoryJoinSettings({ locale, source, target, targetId }: {
  locale: Locale; source: string; target: string; targetId: string;
}) {
  const [saved, setSaved] = useState<FactoryJoin>();
  const [draft, setDraft] = useState<FactoryJoin>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<TranslationKey>();
  useEffect(() => {
    const controller = new AbortController();
    void getFactoryContinuations(targetId, controller.signal).then(({ factory_join }) => {
      if (controller.signal.aborted) return;
      setSaved(factory_join);
      setDraft(factory_join);
    }).catch(error => {
      if (!controller.signal.aborted) setMessage(error instanceof ApiError && error.status === 403 ? "factoryJoinForbidden" : "factoryJoinError");
    });
    return () => controller.abort();
  }, [targetId]);

  const save = async () => {
    if (!draft || busy || draft === saved) return;
    setBusy(true);
    setMessage(undefined);
    try {
      await updateBusinessSystemControl(targetId, { factory_join: draft });
      setSaved(draft);
      setMessage("factoryJoinSaved");
    } catch (error) {
      setMessage(error instanceof ApiError && error.status === 403 ? "factoryJoinForbidden" : "factoryJoinSaveError");
    } finally {
      setBusy(false);
    }
  };

  return <div className="detail-section">
    <p className="breakable"><strong>{source}</strong> → <strong>{target}</strong></p>
    {draft ? <>
      <label className="config-field">
        <span>{t(locale, "factoryJoinLabel")}</span>
        <select autoFocus disabled={busy} value={draft} onChange={event => {
          setDraft(event.currentTarget.value as FactoryJoin);
          setMessage(undefined);
        }}>
          {(Object.keys(policies) as FactoryJoin[]).map(policy =>
            <option key={policy} value={policy}>{t(locale, policies[policy])}</option>)}
        </select>
      </label>
      <p className="context-note">{t(locale, "factoryJoinScope")}</p>
      <button type="button" className="primary-button" disabled={busy || draft === saved} onClick={() => void save()}>
        {t(locale, busy ? "runtimeSaving" : "factoryJoinSave")}
      </button>
    </> : !message && <p role="status">{t(locale, "factoryJoinLoading")}</p>}
    {message && <p className="context-note" role="status">{t(locale, message)}</p>}
  </div>;
}

export function FactoryRunRecords({ items, nodes, locale, disabled, onSelect }: {
  items: FactoryContinuation[]; nodes: GraphNode[]; locale: Locale;
  disabled: boolean; onSelect: (item: FactoryContinuation) => void;
}) {
  const pending = items.filter(item => item.status === "waiting_inputs");
  const other = items.filter(item => item.status === "waiting_join" || item.status === "failed");
  if (!pending.length && !other.length) return null;
  const cards = (rows: FactoryContinuation[]) => <div className="business-run-list">
    {rows.map(item => {
      const source = nodes.find(node => node.id === item.sourceSystemId)?.label ?? item.sourceSystemId;
      const waiting = item.status === "waiting_inputs";
      const label = waiting ? "factoryJoinInput" : item.status === "waiting_join" ? "factoryJoinBlocked" : "factoryJoinFailed";
      return <article className="business-run-card" key={item.sourceRunId}>
        <div className="business-run-card-head">
          <strong className="breakable">{source}</strong>
          <span className={`status-badge ${item.status === "failed" ? "bad" : "warn"}`}>{t(locale, label)}</span>
        </div>
        <small>{t(locale, item.status === "failed" ? reasons[item.reason ?? ""] ?? "factoryTargetInvalid" : policies[item.policy])}</small>
        <small className="business-run-id" title={item.rootRunId}>{t(locale, "factoryJoinRoot")} · {item.rootRunId}</small>
        <small className="business-run-id" title={item.sourceRunIds.join(", ")}>{t(locale, "factoryJoinSource")} · {item.sourceRunIds.join(", ")}</small>
        {waiting && <div className="business-run-actions">
          <button type="button" disabled={disabled} className="text-button" onClick={() => onSelect(item)}>{t(locale, "factoryJoinRetry")}</button>
        </div>}
      </article>;
    })}
  </div>;
  return <>
    {pending.length > 0 && cards(pending)}
    {other.length > 0 && <details className="detail-collapse">
      <summary>{t(locale, "factoryJoinHistory")} ({other.length})</summary>
      {cards(other)}
    </details>}
  </>;
}
