import { createContext, useContext, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { getAssetContent, type WebScope } from "../api";
import type { Locale } from "../i18n";
import type { AssetContent, AssetRecord } from "../types";
import { LoadingIndicator } from "./LoadingIndicator";

type PreviewProps = {
  title: string;
  kind: string;
  locale: Locale;
  children: ReactNode;
  onClose: () => void;
  file?: boolean;
};

export function AssetPreviewDialog({ title, kind, locale, children, onClose, file }: PreviewProps) {
  const titleId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);
  return createPortal(
    <dialog className="asset-preview-modal-backdrop" ref={dialog} aria-labelledby={titleId}
      onCancel={event => { event.preventDefault(); onClose(); }}
      onClick={event => { if (event.target === event.currentTarget) onClose(); }}>
      <section className="asset-preview-modal">
        <header className="asset-preview-modal-head">
          <div>
            <span className="eyebrow">{file ? "FILE PREVIEW" : "ASSET PREVIEW"}</span>
            <h2 id={titleId}>{title}</h2>
            <small>{kind}</small>
          </div>
          <button type="button" className="icon-button" onClick={onClose}
            aria-label={locale === "zh-CN" ? "关闭预览" : "Close preview"}>×</button>
        </header>
        <div className="asset-preview-modal-body">{children}</div>
      </section>
    </dialog>,
    document.body,
  );
}

const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const nested = (value: unknown) => value !== null && typeof value === "object";

// Only explicit, data-only display hints can assign meaning to fields.
const FieldLabels = createContext(new Map<string, string>());
function caption(value: unknown) {
  return typeof value === "string" && value.trim() && value.length <= 128 ? value : undefined;
}
function previewHints(content: Record<string, unknown> | unknown[]) {
  const spec = !Array.isArray(content) && object(content.$preview) && content.$preview.version === 1
    ? content.$preview : undefined;
  const labels = new Map<string, string>();
  if (object(spec?.labels)) {
    for (const [key, value] of Object.entries(spec.labels)) {
      const text = caption(value);
      if (text) labels.set(key, text);
    }
  }
  return { spec, labels };
}

function webLink(value: unknown) {
  if (typeof value !== "string" || !/^https?:\/\/[^\s]+$/i.test(value)) return;
  try {
    const url = new URL(value);
    if (!url.username && !url.password) return url;
  } catch { /* Show invalid addresses as text. */ }
}

function Scalar({ value, locale }: { value: unknown; locale: Locale }) {
  if (value === null || value === undefined) return <>—</>;
  if (typeof value === "boolean") return <>{locale === "zh-CN" ? value ? "是" : "否" : String(value)}</>;
  const text = String(value);
  const url = webLink(text);
  if (url) return <a href={url.href} target="_blank" rel="noopener noreferrer" title={text}>
    {url.host}{url.pathname === "/" ? "" : url.pathname}{url.search}{url.hash} ↗
  </a>;
  return <>{text === "" ? '""' : text}</>;
}

function Fields({ data, locale, depth }: { data: Record<string, unknown>; locale: Locale; depth: number }) {
  const labels = useContext(FieldLabels);
  const entries = Object.entries(data);
  return <div className="asset-fields">
    {entries.filter(([, value]) => !nested(value)).map(([key, value]) =>
      <div className="asset-field" key={key}>
        <span title={key}>{labels.get(key) ?? key}</span><div><Scalar value={value} locale={locale} /></div>
      </div>)}
    {entries.filter(([, value]) => nested(value)).map(([key, value]) =>
      <Branch key={key} name={key} value={value} depth={depth + 1} locale={locale} />)}
  </div>;
}

function Branch({ name, value, depth, locale }: { name: string; value: unknown; depth: number; locale: Locale }) {
  const [open, setOpen] = useState(false);
  const labels = useContext(FieldLabels);
  return <details onToggle={event => setOpen(event.currentTarget.open)}>
    <summary title={name}>{labels.get(name) ?? name}{Array.isArray(value) && <span> {value.length}</span>}</summary>
    {open && <PreviewValue value={value} locale={locale} depth={depth} />}
  </details>;
}

function RecordView({ row, layout, locale, depth }: {
  row: Record<string, unknown>; layout?: Record<string, unknown>; locale: Locale; depth: number;
}) {
  const labels = useContext(FieldLabels);
  const field = (name: unknown) => typeof name === "string" && Object.hasOwn(row, name) ? name : undefined;
  const textField = (name: unknown) => {
    const key = field(name);
    return key && typeof row[key] === "string" && row[key] ? key : undefined;
  };
  const heading = textField(layout?.title);
  const body = textField(layout?.body);
  const key = field(layout?.link);
  const target = key && row[key];
  const link = webLink(Array.isArray(target) && target.length === 1 ? target[0] : target);
  const rest = Object.fromEntries(Object.entries(row).filter(([name]) =>
    name !== heading && name !== body && !(link && name === key)));
  return <>
    {heading && <h3 title={heading}>{String(row[heading])}</h3>}
    {body && body !== heading && <p title={body}>{String(row[body])}</p>}
    <Fields data={rest} locale={locale} depth={depth} />
    {link && key && key !== heading && key !== body && <div className="asset-link">
      <a href={link.href} target="_blank" rel="noopener noreferrer" title={link.href}>
        {caption(layout?.linkLabel) ?? labels.get(key) ?? key} ↗
      </a>
    </div>}
  </>;
}

const pageSize = 40;
function PreviewValue({ value, locale, depth = 0, layout }: {
  value: unknown; locale: Locale; depth?: number; layout?: Record<string, unknown>;
}) {
  const labels = useContext(FieldLabels);
  const [limit, setLimit] = useState(pageSize);
  const zh = locale === "zh-CN";
  if (!nested(value)) return <Scalar value={value} locale={locale} />;
  if (depth > 12) return <p>{zh ? "更多层级请查看 JSON" : "See JSON for deeper levels"}</p>;
  if (object(value) && Object.keys(value).length) return <Fields data={value} locale={locale} depth={depth} />;
  if (!Array.isArray(value) || !value.length) return <p>{zh ? "暂无内容" : "No content"}</p>;
  const rows = value.slice(0, limit);
  const columns = object(rows[0]) ? Object.keys(rows[0]) : [];
  const table = !layout && columns.length > 0 && columns.length <= 8 && rows.length > 1 && rows.every(row =>
    object(row) && Object.keys(row).length === columns.length && columns.every(key =>
      Object.hasOwn(row, key) && !nested(row[key]) && String(row[key]).length <= 100));
  return <>
    {table ? <div className="asset-table-scroll"><table>
      <thead><tr>{columns.map(key => <th scope="col" key={key} title={key}>{labels.get(key) ?? key}</th>)}</tr></thead>
      <tbody>{rows.map((row, i) => <tr key={i}>{columns.map(key => <td key={key}>
        <Scalar value={row[key]} locale={locale} />
      </td>)}</tr>)}</tbody>
    </table></div> : <ol className="asset-records">
      {rows.map((item, i) => <li key={i}>
        {object(item) && Object.keys(item).length
          ? <RecordView row={item} layout={layout} locale={locale} depth={depth + 1} />
          : <PreviewValue value={item} locale={locale} depth={depth + 1} />}
      </li>)}
    </ol>}
    {value.length > limit && <button className="text-button" type="button" onClick={() => setLimit(limit + pageSize)}>
      {zh ? "显示更多" : "Show more"} · {limit} / {value.length}
    </button>}
  </>;
}

export function StructuredPreview({ content, truncated, locale, raw }: {
  content: Record<string, unknown> | unknown[]; truncated?: boolean; locale: Locale; raw?: string;
}) {
  const zh = locale === "zh-CN";
  const [json, setJson] = useState(false);
  const [index, setIndex] = useState(0);
  const { spec, labels } = previewHints(content);
  const entries = Array.isArray(content) ? [] : Object.entries(content).filter(([key]) => !spec || key !== "$preview");
  const groups = entries.filter(([, value]) => nested(value));
  const summary = Object.fromEntries(entries.filter(([, value]) => !nested(value)));
  const group = groups[index] ?? groups[0];
  const layout = group && object(spec?.groups) && Object.hasOwn(spec.groups, group[0]) ? spec.groups[group[0]] : undefined;
  const metrics = groups.find(([key]) => key === spec?.summary && key !== group?.[0])?.[1];
  const values = object(metrics) ? Object.entries(metrics).filter(([, value]) =>
    typeof value === "boolean" || typeof value === "number").slice(0, 8) : [];
  return <FieldLabels.Provider value={labels}><div className="asset-structured">
    <div className="asset-group-bar">
      {groups.length ? groups.map(([key, value], i) =>
        <button type="button" key={key} title={key} aria-pressed={!json && i === index}
          onClick={() => { setIndex(i); setJson(false); }}>
          {labels.get(key) ?? key}{Array.isArray(value) && <span> {value.length}</span>}
        </button>) : <button type="button" aria-pressed={!json} onClick={() => setJson(false)}>{zh ? "内容" : "Content"}</button>}
      <button type="button" aria-pressed={json} onClick={() => setJson(true)}>JSON</button>
    </div>
    {truncated && <div className="asset-shortened" role="status">{zh ? "预览仅展示部分内容" : "Only part of the content is shown"}</div>}
    <div className="asset-document" key={json ? "json" : index} tabIndex={0}>
      {json ? <pre>{raw ?? JSON.stringify(content, null, 2)}</pre> :
        group ? <>
          <Fields data={summary} locale={locale} depth={0} />
          {values.length > 0 && <div className="asset-metrics">
            {values.map(([key, value]) => <span key={key} title={key}>{labels.get(key) ?? key} <strong>
              <Scalar value={value} locale={locale} />
            </strong></span>)}
          </div>}
          <PreviewValue value={group[1]} locale={locale} layout={object(layout) ? layout : undefined} />
        </> : <PreviewValue value={Array.isArray(content) ? content : summary} locale={locale} />}
    </div>
  </div></FieldLabels.Provider>;
}

export function AssetContentPreview({ asset, title, locale, scope }: {
  asset: AssetRecord; title: string; locale: Locale; scope?: WebScope;
}) {
  const zh = locale === "zh-CN";
  const [open, setOpen] = useState(false);
  const [retry, setRetry] = useState(0);
  const [result, setResult] = useState<AssetContent | "failed">();
  const business_system_id = asset.business_system_id ?? scope?.business_system_id;
  const project_id = asset.project_id ?? scope?.project_id;
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    setResult(undefined);
    void getAssetContent(asset.id, { business_system_id, project_id }, controller.signal)
      .then(data => { if (!controller.signal.aborted) setResult(data); })
      .catch(() => { if (!controller.signal.aborted) setResult("failed"); });
    return () => controller.abort();
  }, [open, asset.id, business_system_id, project_id, retry]);
  return <>
    <button type="button" className="asset-content-button" onClick={() => setOpen(true)}>
      {zh ? "预览内容" : "Preview"}
    </button>
    {open && <AssetPreviewDialog title={title} kind={asset.type} locale={locale} onClose={() => { setOpen(false); setResult(undefined); }}>
      {result === "failed" ? <div role="alert" className="context-note">
        {zh ? "内容读取失败" : "Could not load content"}
        <button type="button" className="text-button" onClick={() => setRetry(n => n + 1)}>{zh ? "重试" : "Retry"}</button>
      </div> : result?.id === asset.id ? <StructuredPreview {...result} locale={locale} />
        : <LoadingIndicator label={zh ? "正在读取内容…" : "Loading content…"} />}
    </AssetPreviewDialog>}
  </>;
}
