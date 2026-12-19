import { tr } from "../translations";
import { actionMessages } from "../action-messages";
import type { ReactElement } from "react";
import type { Locale } from "../i18n";
import type { ContextReference, HumanActionCard, SecretRecord } from "../types";
import { isProjectUploadCard } from "../project-upload";
import { PassiveActionCard, PassiveSecretRequestCard } from "./PassiveActionCard";

export function ActionCardModal({
  card,
  locale = "zh-CN",
  secret,
  onClose,
  onChanged,
  onProjectUploaded,
  onConfigureForeman,
  onOpenSettings,
  onAskForeman,
}: {
  card?: HumanActionCard;
  locale?: Locale;
  secret?: SecretRecord;
  onClose: () => void;
  onChanged: () => Promise<void>;
  onProjectUploaded?: () => void;
  onConfigureForeman: () => void;
  onOpenSettings?: (section?: string) => void;
  onAskForeman?: (ref: ContextReference) => void;
}): ReactElement | null {
  if (!card && !secret) return null;
  const upload = isProjectUploadCard(card);
  const display = card && actionMessages(card, locale);
  const title = upload ? tr(locale, "上传本地项目") : display?.title ?? secret?.key ?? tr(locale, "待处理事项");
  return (
    <div className="action-modal-backdrop" data-project-upload={upload || undefined} role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <section className="action-modal" role="dialog" aria-modal="true" aria-label={title}>
        <div className="action-modal-head">
          <div>
            <span className="eyebrow">{upload ? tr(locale, "厂长请求") : tr(locale, "需要你的决定")}</span>
            <h2>{title}</h2>
          </div>
          <button type="button" className="icon-button" onClick={onClose} aria-label={tr(locale, "暂时关闭事项")} title={tr(locale, "暂时关闭，稍后可从待办事项继续")}>×</button>
        </div>
        <p className="action-modal-summary">{display?.summary ?? secret?.request?.purpose ?? tr(locale, "该事项会暂停关联流程，处理后系统会自动继续。")}</p>
        {card ? (
          <PassiveActionCard
            locale={locale}
            card={card}
            inline
            onProjectUploaded={onProjectUploaded}
            onDismiss={onClose}
            onChanged={() => {
              onClose();
              void onChanged().catch(() => undefined);
              return Promise.resolve();
            }}
            onConfigureForeman={onConfigureForeman}
            onOpenSettings={onOpenSettings}
            onAskForeman={onAskForeman}
          />
        ) : secret ? (
          <PassiveSecretRequestCard secret={secret} onSaved={async () => { await onChanged(); onClose(); }} onAskForeman={onAskForeman} />
        ) : null}
      </section>
    </div>
  );
}
