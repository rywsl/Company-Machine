import { tr, byLocale } from "./translations";
import { t } from "./i18n";
import { useLocale } from "./locale";
import { useEffect, useId, useState } from "react";
import { LoadingIndicator } from "./components/LoadingIndicator";
import { api } from "./api";

const statuses = byLocale((locale) => ({
  planned: { label: tr(locale, "已计划"), tone: "warn" },
  running: { label: tr(locale, "转换中"), tone: "warn" },
  completed: { label: t(locale, "foremanPlanCompleted"), tone: "good" },
  failed: { label: tr(locale, "失败"), tone: "bad" },
} as const));

interface Conversion {
  id: string;
  kind: string;
  summary: string;
  status: keyof typeof statuses["zh-CN"];
  inputs: string[];
  outputs: string[];
}

function ConversionReferences({ label, references }: { label: string; references: string[] }) {
  const locale = useLocale();
  return <div className="conversion-references">
    <span className="conversion-label">{label}</span>
    {references.length ? <ul>
      {references.map((reference, index) =>
        <li key={`${reference}-${index}`} className="asset-flow-node">{reference}</li>)}
    </ul> : <span className="conversion-empty">{tr(locale, "未登记")}</span>}
  </div>;
}

function ConversionFlow({ conversion }: { conversion: Conversion }) {
  const locale = useLocale();
  const status = statuses[locale][conversion.status];
  return <li className="conversion-flow">
    <ConversionReferences label={tr(locale, "输入引用")} references={conversion.inputs} />
    <b className="conversion-arrow" aria-hidden="true">↓</b>
    <div className="conversion-step">
      <h3>{conversion.summary.trim() || conversion.kind}</h3>
      <span className={`status-badge ${status.tone}`}>{status.label}</span>
    </div>
    <b className="conversion-arrow" aria-hidden="true">↓</b>
    <ConversionReferences label={tr(locale, "输出引用")} references={conversion.outputs} />
  </li>;
}

export function WorkareaConversions({ businessSystemId, revision }: { businessSystemId: string; revision: number }) {
  const locale = useLocale();
  const panelId = useId();
  const [open, setOpen] = useState(false);
  const [records, setRecords] = useState<Conversion[]>();
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    setLoading(true);
    const url = `/api/v1/business-systems/${encodeURIComponent(businessSystemId)}/conversions`;
    void api<Conversion[]>(url, { signal: controller.signal }).then((result) => {
      if (controller.signal.aborted) return;
      setRecords(result);
      setFailed(false);
    }).catch(() => {
      if (!controller.signal.aborted) setFailed(true);
    }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [businessSystemId, open, revision]);

  const openPanel = () => {
    setRecords(undefined);
    setFailed(false);
    setOpen(true);
  };

  return <>
    <button type="button" className="secondary-button" aria-expanded={open} aria-controls={open ? panelId : undefined}
      onClick={open ? () => setOpen(false) : openPanel}>{tr(locale, "物料转换")}</button>
    {open && <aside id={panelId} className="context-drawer" aria-labelledby={`${panelId}-title`}>
      <button type="button" className="icon-button" onClick={() => setOpen(false)} aria-label={tr(locale, "关闭物料转换")}>×</button>
      <h2 id={`${panelId}-title`}>{tr(locale, "物料转换")}</h2>
      {failed && <p role="status">{tr(locale, "无法读取物料转换。")}</p>}
      {loading && <LoadingIndicator label={tr(locale, "正在读取物料转换…")} />}
      {!failed && records?.length === 0 && <p>{tr(locale, "当前生产单元还没有转换记录。")}</p>}
      {!!records?.length && <ul className="conversion-flows">
        {records.map((conversion) => <ConversionFlow key={conversion.id} conversion={conversion} />)}
      </ul>}
    </aside>}
  </>;
}
