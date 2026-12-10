import { useEffect, useState, type ReactElement } from "react";
import { MarkdownRenderer } from "./MarkdownRenderer";

export type ForemanQuestionOption = {
  label: string;
  value: string;
};

export type ForemanQuestionBlock = {
  prompt: string;
  options: ForemanQuestionOption[];
};

export type ForemanQuestion = {
  body: string;
  blocks: ForemanQuestionBlock[];
};

function stripMarkdown(value: string): string {
  return value
    .replace(/\[([^\]]+)\]\([^)]*\)/gu, "$1")
    .replace(/[*_`~]/gu, "")
    .replace(/\s+/gu, " ")
    .trim();
}

function isQuestionPrompt(value: string): boolean {
  return /[?？]|\b(?:whether|which|choose|select)\b|(?:是否|请选择|选择|哪一个|哪个|哪种)/iu.test(value);
}

/** Parses every adjacent Markdown choice list in a Harness response. */
export function parseForemanQuestion(source: string): ForemanQuestion | undefined {
  const lines = source.replace(/\r\n?/gu, "\n").split("\n");
  const blocks: Array<ForemanQuestionBlock & { lineIndexes: number[]; promptIndex: number }> = [];
  let candidates: ForemanQuestionOption[] = [];
  let optionLines: number[] = [];
  let lastPrompt = "";
  let lastPromptIndex = -1;
  let inFence = false;
  const finish = () => {
    if (candidates.length >= 2 && (isQuestionPrompt(lastPrompt) || candidates.some(({ label }) => /(?:推荐|recommended)/iu.test(label)))) {
      blocks.push({ prompt: lastPrompt, options: candidates, lineIndexes: optionLines, promptIndex: lastPromptIndex });
    }
    candidates = [];
    optionLines = [];
  };
  for (const [index, line] of lines.entries()) {
    if (/^\s*(```|~~~)/u.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const list = line.match(/^\s*(?:[-+*]|\d+[.)])\s+(.+?)\s*$/u);
    if (list) {
      const label = stripMarkdown(list[1]);
      if (label) {
        candidates.push({ label, value: label });
        optionLines.push(index);
      }
      continue;
    }
    if (line.trim()) {
      if (candidates.length) finish();
      lastPrompt = line.trim();
      lastPromptIndex = index;
    }
  }
  finish();
  if (!blocks.length) return;
  const removed = new Set(blocks.flatMap(({ lineIndexes, promptIndex }) => [...lineIndexes, promptIndex]));
  const body = lines.filter((_, index) => !removed.has(index)).join("\n").replace(/\n{3,}/gu, "\n\n").trim();
  return { body, blocks: blocks.map(({ prompt, options }) => ({ prompt, options })) };
}

export function extractForemanQuestionOptions(source: string): ForemanQuestionOption[] {
  return parseForemanQuestion(source)?.blocks.flatMap(({ options }) => options) ?? [];
}

export function ForemanQuestionPager({
  question,
  disabled = false,
  collapsedInitially = false,
  onSelect,
}: {
  question: ForemanQuestion;
  disabled?: boolean;
  collapsedInitially?: boolean;
  onSelect: (option: ForemanQuestionOption) => void | Promise<void>;
}): ReactElement | null {
  const pages = question.blocks.map((block, index) => ({ block, index }));
  const [page, setPage] = useState(0);
  const [collapsed, setCollapsed] = useState(collapsedInitially);
  const [pending, setPending] = useState<string>();
  const [selected, setSelected] = useState<string>();
  const [customValue, setCustomValue] = useState("");
  const [contextExpanded, setContextExpanded] = useState(false);
  useEffect(() => {
    if (collapsedInitially) setCollapsed(true);
  }, [collapsedInitially]);
  if (!pages.length) return null;
  const current = pages[page];
  const choose = async (option: ForemanQuestionOption) => {
    if (disabled || pending !== undefined) return;
    setPending(option.value);
    try {
      const prompt = stripMarkdown(current.block.prompt);
      await onSelect({ ...option, value: prompt ? `${prompt}\n${option.value}` : option.value });
      setSelected(option.value);
      setCollapsed(true);
    } catch {
      // The parent keeps the send error visible in the composer.
    } finally {
      setPending(undefined);
    }
  };
  const collapsedView = collapsed || selected !== undefined;
  const currentOptions = current.block.options;
  return (
    <section className={`foreman-question-card${collapsedView ? " is-collapsed" : ""}`} aria-label="问题">
      <header className="foreman-question-header">
        <strong>问题</strong>
        {pages.length > 1 && (
          <div className="foreman-question-pagination">
            <button type="button" aria-label="上一个问题" disabled={page === 0} onClick={() => setPage((currentPage) => Math.max(0, currentPage - 1))}>‹</button>
            <span>{page + 1} / {pages.length}</span>
            <button type="button" aria-label="下一个问题" disabled={page === pages.length - 1} onClick={() => setPage((currentPage) => Math.min(pages.length - 1, currentPage + 1))}>›</button>
          </div>
        )}
        <button type="button" className="foreman-question-collapse" aria-expanded={!collapsed} onClick={() => setCollapsed((value) => !value)}>
          {collapsed ? "展开" : "收起"}
        </button>
      </header>
      {collapsed ? (
        <button type="button" className="foreman-question-collapsed-summary" onClick={() => setCollapsed(false)}>
          {selected ? `已选择：${selected}` : current.block.prompt}
        </button>
      ) : (
        <div className="foreman-question-page">
          {question.body && (
            <button
              type="button"
              className={`foreman-question-context${contextExpanded ? " is-expanded" : ""}`}
              title={question.body}
              aria-expanded={contextExpanded}
              onClick={() => setContextExpanded((value) => !value)}
            >
              {question.body}
            </button>
          )}
          <MarkdownRenderer source={current.block.prompt} />
          <div className="foreman-question-options" role="group" aria-label="问题选项">
            {currentOptions.map((option) => (
              <button
                type="button"
                className="foreman-question-option"
                key={option.value}
                disabled={disabled || pending !== undefined}
                aria-label={`选择 ${option.label}`}
                onClick={() => void choose(option)}
              >
                {pending === option.value ? "发送中…" : option.label}
              </button>
            ))}
            <form className="foreman-question-custom" onSubmit={(event) => { event.preventDefault(); const value = customValue.trim(); if (value) { setCustomValue(""); void choose({ label: value, value }); } }}>
              <input aria-label="用户输入" placeholder="用户输入" value={customValue} disabled={disabled || pending !== undefined} onChange={(event) => setCustomValue(event.target.value)} />
              <button type="submit" disabled={disabled || pending !== undefined || !customValue.trim()}>{pending && !currentOptions.some(({ value }) => value === pending) ? "发送中…" : "发送"}</button>
            </form>
          </div>
        </div>
      )}
    </section>
  );
}
