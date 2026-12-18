import { useState, type ReactElement } from "react";
import { t, type Locale, type TranslationKey } from "../i18n";
import { statusLabel } from "../status-labels";
import { MarkdownRenderer } from "./MarkdownRenderer";

export type ForemanTraceDetail = {
  command?: string;
  cwd?: string;
  input?: unknown;
  output?: unknown;
  files?: { path?: string; diff?: string; content?: string; change?: string }[];
  markdown?: string;
  exitCode?: number;
  truncated?: boolean;
};

export type ForemanTraceItem = {
  id: string;
  kind: "tool" | "mailbox";
  title: string;
  status: string;
  at?: string;
  completedAt?: string;
  detail?: ForemanTraceDetail;
  callId?: string;
  failed?: boolean;
  errorCode?: string;
};

export function timelineClock(at?: string): string | undefined {
  if (!at) return undefined;
  const date = new Date(at);
  return Number.isNaN(date.getTime()) ? undefined : date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

function traceDuration(locale: Locale, start?: string, end?: string) {
  if (!start || !end) return;
  const elapsed = Date.parse(end) - Date.parse(start);
  if (!Number.isFinite(elapsed) || elapsed < 0) return;
  if (elapsed < 1_000) return elapsed + (locale === "en-US" ? " ms" : " 毫秒");
  const minutes = Math.floor(elapsed / 60_000);
  const seconds = (elapsed % 60_000) / 1_000;
  if (locale === "en-US") return (minutes ? minutes + " min " : "") + seconds + " s";
  return minutes ? minutes + " 分 " + seconds + " 秒" : seconds + " 秒";
}

function traceValue(value: unknown): string {
  return typeof value === "string" ? value : JSON.stringify(value, null, 2);
}

function TraceDiff({ diff }: { diff: string }) {
  return <pre className="foreman-trace-diff" tabIndex={0} aria-label="文件差异"><code>
    {diff.replace(/\r\n?/g, "\n").split("\n").map((line, index) => {
      const meta = /^(?:diff |index |--- |\+\+\+ |@@|\*\*\* )/.test(line);
      const style = meta ? "meta" : line.startsWith("+") ? "add" : line.startsWith("-") ? "remove" : "";
      return <span key={index} className={style || undefined}>{line}{"\n"}</span>;
    })}
  </code></pre>;
}

const changes: Record<string, string> = {
  add: "新增", create: "新增", delete: "删除", remove: "删除", update: "修改", modify: "修改", move: "移动", rename: "重命名",
};

function TraceDetails({ detail, errorCode, locale }: Pick<ForemanTraceItem, "detail" | "errorCode"> & { locale: Locale }) {
  const fields = [
    { label: "执行命令", value: detail?.command },
    { label: "调用参数", value: detail?.input },
    { label: "返回结果", value: detail?.output },
  ].filter(({ value }) => value !== undefined && value !== "");
  const files = detail?.files ?? [];
  const hasMetadata = Boolean(errorCode || detail?.cwd) || detail?.exitCode !== undefined;
  return (
    <div className="foreman-trace-details">
      {hasMetadata && <dl className="foreman-trace-meta">
        {errorCode && <div><dt>{t(locale, "traceErrorCode")}</dt><dd><code>{errorCode}</code></dd></div>}
        {detail?.cwd && <div><dt>工作目录</dt><dd><code>{detail.cwd}</code></dd></div>}
        {detail?.exitCode !== undefined && <div><dt>退出码</dt><dd><code>{detail.exitCode}</code></dd></div>}
      </dl>}
      {fields.map(({ label, value }) => (
        <div className="foreman-trace-section" key={label}>
          <strong>{label}</strong>
          <pre className="foreman-trace-text" tabIndex={0} aria-label={label}>{traceValue(value)}</pre>
        </div>
      ))}
      {files.length > 0 && (
        <div className="foreman-trace-section">
          <strong>文件变更</strong>
          {files.map(({ path, diff, content, change }, index) => (
            <div className="foreman-trace-file" key={index}>
              {(path || change) && <div className="foreman-trace-file-name">
                {path && <code>{path}</code>}
                {change && <span>{changes[change] ?? change}</span>}
              </div>}
              {diff ? <TraceDiff diff={diff} /> : content !== undefined
                ? <pre className="foreman-trace-text" tabIndex={0} aria-label="文件内容">{content}</pre>
                : <p>本次调用仅记录了文件变更信息。</p>}
            </div>
          ))}
        </div>
      )}
      {detail?.markdown && (
        <div className="foreman-trace-section">
          <strong>Markdown 内容</strong>
          <MarkdownRenderer source={detail.markdown} />
        </div>
      )}
      {detail?.truncated && <p>详情仅显示已保存的部分。</p>}
      {fields.length === 0 && files.length === 0 && !hasMetadata && !detail?.markdown && !detail?.truncated
        && <p>这条记录没有可查看的调用详情。</p>}
    </div>
  );
}

const mailboxEffects = new Map<string, TranslationKey>([
  ["read", "traceRead"], ["written", "traceWritten"], ["blocked", "traceBlocked"], ["pending", "traceAccepted"],
]);

export function ForemanTrace({ trace, locale }: { trace: ForemanTraceItem; locale: Locale }): ReactElement {
  const [open, setOpen] = useState(false);
  const mailbox = trace.kind === "mailbox";
  const status = mailbox && !trace.failed
    ? t(locale, mailboxEffects.get(trace.status) ?? "traceReturned")
    : statusLabel(trace.status, locale);
  const start = timelineClock(trace.at);
  const end = timelineClock(trace.completedAt);
  const duration = traceDuration(locale, trace.at, trace.completedAt);
  return (
    <details className={`foreman-timeline-event foreman-timeline-${trace.kind}`} onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className="foreman-trace-summary">
        <span className={`trace-badge ${trace.kind}`}>{t(locale, mailbox ? "traceMailbox" : "traceTool")}</span>
        <span className="trace-title">{t(locale, mailbox ? "traceOperation" : "traceCall")}: {trace.title}</span>
        <strong className={`trace-status${trace.failed ? " failed" : ""}`} title={trace.errorCode}>{status}</strong>
        {(start || end) && (
          <small className="foreman-timeline-time">
            {start && <span>{t(locale, "traceStart")} <time dateTime={trace.at}>{start}</time></span>}
            {duration && <span className="foreman-trace-duration">{t(locale, "traceDuration")} {duration}</span>}
            {end && <span>{t(locale, "traceEnd")} <time dateTime={trace.completedAt}>{end}</time></span>}
          </small>
        )}
      </summary>
      {open && <TraceDetails detail={trace.detail} errorCode={trace.errorCode} locale={locale} />}
    </details>
  );
}
