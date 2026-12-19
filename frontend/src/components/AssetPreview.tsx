import { useEffect, useId, useRef, useState, type ReactNode } from "react";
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

const labels = new Map(Object.entries({
  topic: "主题", focus: "关注点", insights: "发现", findings: "发现", records: "记录", items: "条目", data: "数据",
  results: "结果", notes: "笔记", summary: "摘要", description: "说明", text: "正文", content: "内容", title: "标题",
  finding: "发现", value: "内容", name: "名称", key: "标识", type: "类型", date: "日期", author: "作者", time: "时间",
  coverage: "采集范围与缺口", exhaustive: "穷尽采集", complete: "完整", unique: "去重后候选", details: "实读",
  merged: "合并", read: "已读", duplicates: "重复", stopReason: "停止原因", gaps: "缺口", log: "记录",
  sources: "来源", source: "来源", source_urls: "来源链接", evidence: "证据", url: "链接", locator: "位置",
  kind: "类型", excerpt: "摘录", progress: "进展", newCandidates: "新增候选", at: "时间", comments: "评论",
}));
const label = (key: string, locale: Locale) => locale === "zh-CN" ? labels.get(key) ?? key : key;
const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const nested = (value: unknown) => value !== null && typeof value === "object";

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
  const entries = Object.entries(data);
  return <div className="asset-fields">
    {entries.filter(([, value]) => !nested(value)).map(([key, value]) =>
      <div className="asset-field" key={key}>
        <span title={key}>{label(key, locale)}</span><div><Scalar value={value} locale={locale} /></div>
      </div>)}
    {entries.filter(([, value]) => nested(value)).map(([key, value]) =>
      <Branch key={key} name={key} value={value} depth={depth + 1} locale={locale} />)}
  </div>;
}

function Branch({ name, value, depth, locale }: { name: string; value: unknown; depth: number; locale: Locale }) {
  const [open, setOpen] = useState(false);
  return <details onToggle={event => setOpen(event.currentTarget.open)}>
    <summary title={name}>{label(name, locale)}{Array.isArray(value) && <span> {value.length}</span>}</summary>
    {open && <PreviewValue value={value} locale={locale} depth={depth} />}
  </details>;
}

function RecordView({ row, locale, depth }: { row: Record<string, unknown>; locale: Locale; depth: number }) {
  const heading = ["finding", "title", "name", "excerpt"].find(key => typeof row[key] === "string" && row[key]);
  const body = heading && ["value", "description", "text", "content"].find(key => typeof row[key] === "string" && row[key]);
  const link = Array.isArray(row.sources) && row.sources.length === 1 ? webLink(row.sources[0]) : undefined;
  const evidence = Array.isArray(row.evidence) && row.evidence.length > 0;
  const rest = Object.fromEntries(Object.entries(row).filter(([key]) =>
    key !== heading && key !== body && !(link && key === "sources") && !(evidence && key === "evidence") &&
    !(heading && evidence && key === "key" && typeof row.key === "string")));
  return <>
    {heading && <h3>{String(row[heading])}</h3>}
    {body && <p>{String(row[body])}</p>}
    <Fields data={rest} locale={locale} depth={depth} />
    {(link || evidence) && <div className="asset-sources">
      {link && <a href={link.href} target="_blank" rel="noopener noreferrer" title={link.href}>
        {locale === "zh-CN" ? "查看原文" : "View source"} ↗
      </a>}
      {evidence && <Branch name="evidence" value={row.evidence} depth={depth + 1} locale={locale} />}
    </div>}
  </>;
}

const pageSize = 40;
function PreviewValue({ value, locale, depth = 0 }: { value: unknown; locale: Locale; depth?: number }) {
  const [limit, setLimit] = useState(pageSize);
  const zh = locale === "zh-CN";
  if (!nested(value)) return <Scalar value={value} locale={locale} />;
  if (depth > 12) return <p>{zh ? "更多层级请查看 JSON" : "See JSON for deeper levels"}</p>;
  if (object(value) && Object.keys(value).length) return <Fields data={value} locale={locale} depth={depth} />;
  if (!Array.isArray(value) || !value.length) return <p>{zh ? "暂无内容" : "No content"}</p>;
  const rows = value.slice(0, limit);
  const columns = object(rows[0]) ? Object.keys(rows[0]) : [];
  const table = columns.length > 0 && columns.length <= 8 && rows.length > 1 && rows.every(row =>
    object(row) && Object.keys(row).length === columns.length && columns.every(key =>
      Object.hasOwn(row, key) && !nested(row[key]) && String(row[key]).length <= 100));
  return <>
    {table ? <div className="asset-table-scroll"><table>
      <thead><tr>{columns.map(key => <th scope="col" key={key} title={key}>{label(key, locale)}</th>)}</tr></thead>
      <tbody>{rows.map((row, i) => <tr key={i}>{columns.map(key => <td key={key}>
        <Scalar value={row[key]} locale={locale} />
      </td>)}</tr>)}</tbody>
    </table></div> : <ol className="asset-records">
      {rows.map((item, i) => <li key={i}>
        {object(item) && Object.keys(item).length
          ? <RecordView row={item} locale={locale} depth={depth + 1} />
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
  const entries = Array.isArray(content) ? [] : Object.entries(content);
  const groups = entries.filter(([, value]) => nested(value));
  const summary = Object.fromEntries(entries.filter(([, value]) => !nested(value)));
  const group = groups[index] ?? groups[0];
  const coverage = !Array.isArray(content) && object(content.coverage) ? content.coverage : undefined;
  const counts = coverage ? Object.entries(coverage).filter(([, value]) => typeof value === "number" && value > 0).slice(0, 5) : [];
  return <div className="asset-structured">
    <div className="asset-group-bar">
      {groups.length ? groups.map(([key, value], i) =>
        <button type="button" key={key} title={key} aria-pressed={!json && i === index}
          onClick={() => { setIndex(i); setJson(false); }}>
          {label(key, locale)}{Array.isArray(value) && <span> {value.length}</span>}
        </button>) : <button type="button" aria-pressed={!json} onClick={() => setJson(false)}>{zh ? "内容" : "Content"}</button>}
      <button type="button" aria-pressed={json} onClick={() => setJson(true)}>JSON</button>
    </div>
    {truncated && <div className="asset-shortened" role="status">{zh ? "预览仅展示部分内容" : "Only part of the content is shown"}</div>}
    <div className="asset-document" key={json ? "json" : index} tabIndex={0}>
      {json ? <pre>{raw ?? JSON.stringify(content, null, 2)}</pre> :
        group ? <>
          <Fields data={summary} locale={locale} depth={0} />
          {coverage && group[0] !== "coverage" && (counts.length > 0 || coverage.exhaustive === false) &&
            <div className="asset-coverage">
              {counts.map(([key, value]) => <span key={key} title={key}>{label(key, locale)} <strong>{String(value)}</strong></span>)}
              {coverage.exhaustive === false && <span className="asset-partial">{zh ? "非穷尽" : "Non-exhaustive"}</span>}
            </div>}
          <PreviewValue value={group[1]} locale={locale} />
        </> : <PreviewValue value={content} locale={locale} />}
    </div>
  </div>;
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
