import type { ReactElement } from "react";

const headingPattern = /^(#{1,6})\s+(.*)$/;
const listPattern = /^(?:([-*+])|(\d{1,9})[.)])\s+(.+)$/;
const fencePattern = /^[ \t]*(`{3,}|~{3,})(.*)$/;
const tableSeparatorCellPattern = /^:?-{1,}:?$/;

type TableAlignment = "left" | "center" | "right" | undefined;

function splitTableRow(line: string): string[] {
  let text = line.trim();
  if (text.startsWith("|")) text = text.slice(1);
  if (text.endsWith("|") && !text.endsWith("\\|")) text = text.slice(0, -1);
  const cells: string[] = [];
  let cell = "";
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (character === "\\" && index + 1 < text.length && (text[index + 1] === "|" || text[index + 1] === "\\")) {
      cell += text[index + 1];
      index += 1;
    } else if (character === "|") {
      cells.push(cell.trim());
      cell = "";
    } else {
      cell += character;
    }
  }
  cells.push(cell.trim());
  return cells;
}

function tableAlignments(line: string): TableAlignment[] | undefined {
  if (!line.includes("|")) return undefined;
  const cells = splitTableRow(line);
  if (!cells.length || cells.some((cell) => !tableSeparatorCellPattern.test(cell))) return undefined;
  return cells.map((cell) => {
    const left = cell.startsWith(":");
    const right = cell.endsWith(":");
    return left && right ? "center" : left ? "left" : right ? "right" : undefined;
  });
}

function tableRowCells(line: string, columnCount: number): string[] {
  const cells = splitTableRow(line);
  return Array.from({ length: columnCount }, (_, index) => cells[index] ?? "");
}

function inline(text: string): ReactElement[] {
  const parts = text.split(/(`[^`]+`|\*\*[^*]+\*\*|\[[^\]]+\]\(https?:\/\/[^)]+\))/g);
  return parts.filter(Boolean).map((part, index) => {
    if (part.startsWith("`") && part.endsWith("`")) return <code key={index}>{part.slice(1, -1)}</code>;
    if (part.startsWith("**") && part.endsWith("**")) return <strong key={index}>{part.slice(2, -2)}</strong>;
    const link = part.match(/^\[([^\]]+)\]\((https?:\/\/[^)]+)\)$/);
    if (link) return <a key={index} href={link[2]} target="_blank" rel="noreferrer">{link[1]}</a>;
    return <span key={index}>{part}</span>;
  });
}

export function MarkdownRenderer({ source, className = "" }: { source: string; className?: string }): ReactElement {
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  const blocks: ReactElement[] = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index];
    if (!line.trim()) { index += 1; continue; }
    const fence = line.match(fencePattern);
    if (fence) {
      const language = fence[2].trim();
      const code: string[] = [];
      index += 1;
      while (index < lines.length) {
        const line = lines[index++];
        const closing = line.match(fencePattern);
        if (closing && closing[1].startsWith(fence[1]) && !closing[2].trim()) break;
        code.push(line);
      }
      blocks.push(<pre className="markdown-code" key={blocks.length}><code data-language={language || undefined}>{code.join("\n")}</code></pre>);
      continue;
    }
    const heading = line.match(headingPattern);
    if (heading) {
      const Tag = `h${heading[1].length}` as "h1" | "h2" | "h3" | "h4" | "h5" | "h6";
      blocks.push(<Tag key={blocks.length}>{inline(heading[2])}</Tag>);
      index += 1;
      continue;
    }
    const listMarker = line.match(listPattern);
    if (listMarker) {
      const ordered = listMarker[2] !== undefined;
      const items: ReactElement[] = [];
      while (index < lines.length) {
        const marker = lines[index].match(listPattern);
        if (!marker || (marker[2] !== undefined) !== ordered) break;
        items.push(<li key={items.length}>{inline(marker[3])}</li>);
        index += 1;
      }
      blocks.push(ordered ? <ol key={blocks.length} start={Number(listMarker[2])}>{items}</ol> : <ul key={blocks.length}>{items}</ul>);
      continue;
    }
    const alignments = index + 1 < lines.length ? tableAlignments(lines[index + 1]) : undefined;
    if (alignments && line.includes("|")) {
      const columnCount = alignments.length;
      const header = tableRowCells(line, columnCount);
      const rows: string[][] = [];
      index += 2;
      while (index < lines.length && lines[index].trim() && lines[index].includes("|")) {
        rows.push(tableRowCells(lines[index], columnCount));
        index += 1;
      }
      blocks.push(
        <table key={blocks.length}>
          <thead>
            <tr>
              {header.map((cell, cellIndex) => <th key={cellIndex} style={{ textAlign: alignments[cellIndex] }}>{inline(cell)}</th>)}
            </tr>
          </thead>
          {rows.length > 0 && (
            <tbody>
              {rows.map((row, rowIndex) => (
                <tr key={rowIndex}>
                  {row.map((cell, cellIndex) => <td key={cellIndex} style={{ textAlign: alignments[cellIndex] }}>{inline(cell)}</td>)}
                </tr>
              ))}
            </tbody>
          )}
        </table>,
      );
      continue;
    }
    const paragraph: string[] = [line];
    index += 1;
    while (index < lines.length && lines[index].trim() && !headingPattern.test(lines[index]) && !listPattern.test(lines[index]) && !fencePattern.test(lines[index])) paragraph.push(lines[index++]);
    blocks.push(<p key={blocks.length}>{inline(paragraph.join(" "))}</p>);
  }
  return <div className={`markdown-renderer ${className}`}>{blocks}</div>;
}
