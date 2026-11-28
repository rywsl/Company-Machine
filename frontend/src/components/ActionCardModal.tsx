import type { ReactElement } from "react";
import type { ContextReference, HumanActionCard, SecretRecord } from "../types";
import { PassiveActionCard, PassiveSecretRequestCard } from "./PassiveActionCard";

export function ActionCardModal({
  card,
  secret,
  onClose,
  onChanged,
  onConfigureForeman,
  onOpenSettings,
  onAskForeman,
}: {
  card?: HumanActionCard;
  secret?: SecretRecord;
  onClose: () => void;
  onChanged: () => Promise<void>;
  onConfigureForeman: () => void;
  onOpenSettings?: (section?: string) => void;
  onAskForeman?: (ref: ContextReference) => void;
}): ReactElement | null {
  if (!card && !secret) return null;
  return (
    <div className="action-modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <section className="action-modal" role="dialog" aria-modal="true" aria-label={card?.title ?? secret?.key ?? "待处理事项"}>
        <div className="action-modal-head">
          <div>
            <span className="eyebrow">需要你的决定</span>
            <h2>{card?.title ?? secret?.key ?? "待处理事项"}</h2>
          </div>
          <button type="button" className="icon-button" onClick={onClose} aria-label="暂时关闭事项" title="暂时关闭，稍后可从待办事项继续">×</button>
        </div>
        <p className="action-modal-summary">{card?.summary ?? secret?.request?.purpose ?? "该事项会暂停关联流程，处理后系统会自动继续。"}</p>
        {card ? (
          <PassiveActionCard
            card={card}
            inline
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
