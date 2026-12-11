import { useEffect, useRef, useState } from "react";
import { t, type Locale } from "../i18n";
import type { ForemanPlan } from "../types";
import { MarkdownRenderer } from "./MarkdownRenderer";

const progressLabels = {
  pending: "foremanPlanPending",
  in_progress: "foremanPlanInProgress",
  completed: "foremanPlanCompleted",
} as const;

export function ForemanPlanIcon() {
  return <span className="foreman-plan-icon" aria-hidden="true" />;
}

export function ForemanPlanCard({ plan, locale, pending, disabled, error, collapsed = false, onExecute, onRequestRevision }: {
  plan: ForemanPlan;
  locale: Locale;
  pending: boolean;
  disabled: boolean;
  error?: string;
  collapsed?: boolean;
  onExecute: () => void;
  onRequestRevision: () => void;
}) {
  const id = `foreman-plan-title-${plan.inboxId}`;
  const contentId = `foreman-plan-content-${plan.inboxId}`;
  const [expanded, setExpanded] = useState(!collapsed);
  const planKey = `${plan.inboxId}:${plan.version}`;
  const previousPlanKey = useRef(planKey);
  useEffect(() => {
    if (previousPlanKey.current !== planKey || collapsed) setExpanded(!collapsed);
    previousPlanKey.current = planKey;
  }, [collapsed, planKey]);
  const progress = plan.entries.length > 0 && (
    <ul className="foreman-plan-steps" aria-label={t(locale, "foremanPlanProgress")}>
      {plan.entries.map((entry, index) => (
        <li key={`${index}:${entry.content}`} data-status={entry.status}>
          <span className="foreman-plan-step-icon" aria-hidden="true" />
          <span>{entry.content}</span>
          <span className="foreman-plan-step-label">{t(locale, progressLabels[entry.status])}</span>
        </li>
      ))}
    </ul>
  );
  return (
    <section className={`foreman-plan-card${expanded ? " is-expanded" : " is-collapsed"}`} aria-labelledby={id}>
      <header className="foreman-plan-header">
        <button
          type="button"
          className="foreman-plan-toggle"
          aria-expanded={expanded}
          aria-controls={contentId}
          onClick={() => setExpanded((value) => !value)}
        >
          <ForemanPlanIcon />
          <strong id={id}>{t(locale, "foremanProposedPlan")}</strong>
        </button>
        {plan.status === "draft" && <span className="foreman-plan-status" role="status">{t(locale, "foremanPlanDraft")}</span>}
      </header>
      <div id={contentId} className="foreman-plan-content" hidden={!expanded}>
        {plan.body && <MarkdownRenderer source={plan.body} />}
        {progress && (plan.body ? (
          <details className="foreman-plan-progress" open={plan.status === "draft"}>
            <summary>{t(locale, "foremanPlanProgress")}</summary>
            {progress}
          </details>
        ) : progress)}
      </div>
      {plan.status !== "draft" && (
        <footer className="foreman-plan-actions">
          {plan.status === "ready" ? (
            <>
              <button className="foreman-plan-execute" type="button" disabled={disabled} onClick={onExecute}>
                {t(locale, pending ? "foremanStartingPlan" : "foremanExecutePlan")}
              </button>
              <button className="foreman-plan-revise" type="button" disabled={disabled} onClick={onRequestRevision}>
                {t(locale, "foremanSuggestRevision")}
              </button>
            </>
          ) : <span className="foreman-plan-status" role="status">{t(locale, "foremanPlanExecuting")}</span>}
          {error && <span className="foreman-plan-error" role="alert">{error}</span>}
        </footer>
      )}
    </section>
  );
}
