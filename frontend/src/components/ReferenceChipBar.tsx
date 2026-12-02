import type { ReactElement } from "react";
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
  return (
    <button
      type="button"
      className={`ask-foreman-btn ${compact ? "is-compact" : ""}`}
      title={accessibleLabel}
      aria-label={accessibleLabel}
      onClick={(event) => {
        event.stopPropagation();
        onAsk(reference);
      }}
    >
      <span className="ask-foreman-at">@</span>
      {!compact && <span>{visibleLabel}</span>}
    </button>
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
