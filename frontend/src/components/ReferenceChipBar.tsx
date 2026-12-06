import { useId, useLayoutEffect, useRef, useState, type ReactElement } from "react";
import { createPortal } from "react-dom";
import type { ContextReference } from "../types";

export function AskForemanButton({
  reference,
  onAsk,
  label = "@引用",
  title,
  compact = false,
}: {
  reference: ContextReference;
  onAsk: (ref: ContextReference) => void;
  label?: string;
  title?: string;
  compact?: boolean;
}): ReactElement {
  const visibleLabel = label.replace(/^@\s*/, "");
  const accessibleLabel = title ?? `引用「${reference.label}」向厂长提要求`;
  const hintId = useId();
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const hint = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const bubble = hint.current;
    if (!anchor || !bubble) return;
    const position = () => {
      const bounds = anchor.getBoundingClientRect();
      const center = bounds.left + bounds.width / 2;
      const left = Math.max(8, Math.min(center - bubble.offsetWidth / 2, document.documentElement.clientWidth - bubble.offsetWidth - 8));
      const above = bounds.top >= bubble.offsetHeight + 16;
      bubble.style.left = left + "px";
      bubble.style.top = (above ? bounds.top - bubble.offsetHeight - 7 : bounds.bottom + 7) + "px";
      bubble.dataset.side = above ? "above" : "below";
      bubble.style.setProperty("--hint-arrow", Math.max(9, Math.min(center - left, bubble.offsetWidth - 9)) + "px");
    };
    const dismiss = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        setAnchor(null);
      }
    };
    position();
    window.addEventListener("scroll", position, true);
    window.addEventListener("resize", position);
    document.addEventListener("keydown", dismiss, true);
    return () => {
      window.removeEventListener("scroll", position, true);
      window.removeEventListener("resize", position);
      document.removeEventListener("keydown", dismiss, true);
    };
  }, [anchor, accessibleLabel]);
  return (
    <>
      <button
        type="button"
        className={`ask-foreman-btn ${compact ? "is-compact" : ""}`}
        aria-label={accessibleLabel}
        aria-labelledby={anchor ? hintId : undefined}
        onPointerEnter={event => { if (event.pointerType !== "touch") setAnchor(event.currentTarget); }}
        onPointerLeave={event => { if (!event.currentTarget.matches(":focus-visible")) setAnchor(null); }}
        onFocus={event => { if (event.currentTarget.matches(":focus-visible")) setAnchor(event.currentTarget); }}
        onBlur={() => setAnchor(null)}
        onClick={event => {
          event.stopPropagation();
          setAnchor(null);
          onAsk(reference);
        }}
      >
        <span className="ask-foreman-at">@</span>
        {!compact && <span>{visibleLabel}</span>}
      </button>
      {anchor && createPortal(<span ref={hint} id={hintId} role="tooltip" className="reference-hint">{accessibleLabel}</span>, document.body)}
    </>
  );
}

const KIND_LABELS: Record<string, string> = {
  workarea: "生产单元",
  operator: "Operator",
  operator_script: "脚本",
  machine: "Machine",
  run: "运行",
  unit_run: "工位运行",
  artifact: "产物",
  material: "物料",
  release: "编排版本",
  harness: "Harness",
  constitution: "宪法",
  setting: "底层设置",
};

export function ReferenceChipBar({
  references,
  onRemove,
  onClear,
}: {
  references: ContextReference[];
  onRemove: (id: string, kind: string) => void;
  onClear?: () => void;
}): ReactElement | null {
  if (!references.length) return null;
  return (
    <div className="reference-chip-bar" aria-label="已引用的上下文对象">
      <div className="reference-chip-list">
        {references.map((ref) => (
          <span className="reference-chip" key={`${ref.kind}:${ref.id}`} title={ref.summary ?? ref.id}>
            <small className="reference-chip-kind">{KIND_LABELS[ref.kind] ?? ref.kind}</small>
            <strong className="reference-chip-label">{ref.label}</strong>
            <button
              type="button"
              className="reference-chip-remove"
              aria-label={`移除引用 ${ref.label}`}
              onClick={() => onRemove(ref.id, ref.kind)}
            >
              ×
            </button>
          </span>
        ))}
      </div>
      {references.length > 1 && onClear && (
        <button type="button" className="text-button" onClick={onClear}>
          清空
        </button>
      )}
    </div>
  );
}
