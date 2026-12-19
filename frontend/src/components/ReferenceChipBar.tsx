import { tr, byLocale } from "../translations";
import { t } from "../i18n";
import { useLocale } from "../locale";
import { useId, useLayoutEffect, useRef, useState, type ReactElement } from "react";
import { createPortal } from "react-dom";
import type { Locale } from "../i18n";
import type { ContextReference } from "../types";

export function AskForemanButton({
  reference,
  onAsk,
  label: suppliedLabel,
  title,
  compact = false,
}: {
  reference: ContextReference;
  onAsk: (ref: ContextReference) => void;
  label?: string;
  title?: string;
  compact?: boolean;
}): ReactElement {
  const locale = useLocale();
  const label = suppliedLabel ?? tr(locale, "@引用");
  const visibleLabel = label.replace(/^@\s*/, "");
  const accessibleLabel = title ?? tr(locale, "引用「{0}」向厂长提要求", reference.label);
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

const KIND_LABELS = byLocale((locale) => ({
  workarea: tr(locale, "生产单元"),
  operator: "Operator",
  operator_script: tr(locale, "脚本"),
  machine: "Machine",
  run: tr(locale, "运行"),
  unit_run: tr(locale, "工位运行"),
  artifact: tr(locale, "产物"),
  material: tr(locale, "物料"),
  release: tr(locale, "编排版本"),
  harness: "Harness",
  constitution: tr(locale, "宪法"),
  setting: tr(locale, "底层设置"),
  human_action: tr(locale, "人工事项"),
  event: tr(locale, "事件"),
  group: tr(locale, "分组"),
  node: tr(locale, "节点"),
  assets: t(locale, "navAssets"),
  logs: t(locale, "navLogs"),
  log: tr(locale, "日志记录"),
} as const));

export function referenceKindLabel(kind: string, locale: Locale): string {
  return Object.hasOwn(KIND_LABELS[locale], kind) ? KIND_LABELS[locale][kind as keyof typeof KIND_LABELS["zh-CN"]] : kind;
}

export function ReferenceChipBar({
  locale = "zh-CN",
  references,
  onRemove,
  onClear,
}: {
  locale?: Locale;
  references: ContextReference[];
  onRemove: (id: string, kind: string) => void;
  onClear?: () => void;
}): ReactElement | null {
  if (!references.length) return null;
  return (
    <div className="reference-chip-bar" aria-label={tr(locale, "已引用的上下文对象")}>
      <div className="reference-chip-list">
        {references.map((ref) => (
          <span className="reference-chip" key={`${ref.kind}:${ref.id}`} title={ref.summary ?? ref.id}>
            <small className="reference-chip-kind">{referenceKindLabel(ref.kind, locale)}</small>
            <strong className="reference-chip-label">{ref.label}</strong>
            <button
              type="button"
              className="reference-chip-remove"
              aria-label={tr(locale, "移除引用 {0}", ref.label)}
              onClick={() => onRemove(ref.id, ref.kind)}
            >
              ×
            </button>
          </span>
        ))}
      </div>
      {references.length > 1 && onClear && (
        <button type="button" className="text-button" onClick={onClear}>
          {tr(locale, "清空")}
        </button>
      )}
    </div>
  );
}
