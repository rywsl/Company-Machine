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

export function ForemanPlanCard({ plan, locale, pending, disabled, error, onExecute, onRequestRevision }: {
  plan: ForemanPlan;
  locale: Locale;
  pending: boolean;
  disabled: boolean;
  error?: string;
  onExecute: () => void;
  onRequestRevision: () => void;
}) {
  const id = `foreman-plan-title-${plan.inboxId}`;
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
    <section className="foreman-plan-card" aria-labelledby={id}>
      <header className="foreman-plan-header">
        <ForemanPlanIcon />
        <strong id={id}>{t(locale, "foremanProposedPlan")}</strong>
        {plan.status === "draft" && <span className="foreman-plan-status" role="status">{t(locale, "foremanPlanDraft")}</span>}
      </header>
      <div className="foreman-plan-content">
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
