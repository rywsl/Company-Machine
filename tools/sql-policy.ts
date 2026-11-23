import { readFileSync } from "node:fs";
import { relative } from "node:path";

const sqlCall = /\b(?:query|unsafe|exec|execute|prepare)\s*\(/g;
const interpolation = /\$\{([^}]+)\}/g;
const safeInterpolation = /(?:\.map\s*\(\s*[^=]*=>\s*["']\?["']\s*\)\s*\.join\s*\(|assert(?:Allowed|Identifier)|buildInClause|identifier\s*\(|(?:names|placeholders|safeTable|safeColumn|triggerColumn|actor|actorColumn|columns|definition|definitions)\b)/;
const sqlKeyword = /\b(?:SELECT|INSERT|UPDATE|DELETE|ALTER|CREATE|DROP)\b/i;

export const sqlBoundaryFiles = new Set([
  "backend/src/providers.ts", "backend/src/storage-bun-sql.ts", "backend/src/storage-sql.ts",
  "backend/src/state-database.ts", "backend/src/sql.ts",
]);

export function identifierProblems(value: string, allowed?: readonly string[]): string[] {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(value)) return ["identifier is invalid"];
  if (allowed && !allowed.includes(value)) return ["identifier is not allowed"];
  return [];
}

function lineOf(source: string, offset: number): number { return source.slice(0, offset).split(/\r?\n/).length; }

export function sqlPolicyProblems(root: string, files: readonly string[]): string[] {
  const problems: string[] = [];
  for (const file of files) {
    const path = relative(root, file).replaceAll("\\", "/");
    const source = readFileSync(file, "utf8");
    if (sqlBoundaryFiles.has(path)) continue;
    for (const match of source.matchAll(sqlCall)) {
      const start = match.index ?? 0;
      if (/\brequest\.$/i.test(source.slice(Math.max(0, start - 8), start))) continue;
      const lineEnd = source.indexOf("\n", start);
      let tail = source.slice(start, lineEnd < 0 ? source.length : lineEnd);
      if ((tail.match(/`/g)?.length ?? 0) % 2 === 1) {
        const closing = source.indexOf("`", (lineEnd < 0 ? source.length : lineEnd) + 1);
        if (closing >= 0) tail = source.slice(start, closing + 1);
      }
      if (!sqlKeyword.test(tail)) {
        // SQL calls are often formatted across lines. Capture only the
        // current call up to its closing `);` so a multiline concatenation is
        // checked without scanning unrelated following code.
        const close = source.indexOf(");", start);
        const candidate = source.slice(start, close >= 0 ? close + 2 : start + 1000);
        if (sqlKeyword.test(candidate)) tail = candidate;
      }
      if (!sqlKeyword.test(tail)) continue;
      const templateStart = tail.indexOf("`");
      let templateProblem = false;
      if (templateStart >= 0) {
        const templateEnd = tail.indexOf("`", templateStart + 1);
        const text = templateEnd >= 0 ? tail.slice(templateStart + 1, templateEnd) : tail.slice(templateStart + 1);
        for (const interpolationMatch of text.matchAll(interpolation)) {
          const expression = interpolationMatch[1];
          const before = text.slice(0, interpolationMatch.index ?? 0);
          const identifierPosition = /(?:FROM|JOIN|ORDER\s+BY|GROUP\s+BY)\s*$/i.test(before);
          const schemaStatement = /\b(?:PRAGMA\s+table_info|ALTER\s+TABLE)\b/i.test(text);
          // Treat every commonly user-controlled value as tainted.  The
          // policy intentionally includes generic names such as `value`,
          // `payload`, and `metadata` because callers frequently rename
          // request fields before handing them to a repository.  A template
          // is safe only when it uses an approved placeholder/identifier
          // helper or a fixed SQL fragment.
          if ((identifierPosition || schemaStatement) && !safeInterpolation.test(expression)) {
            problems.push(`${path}:${lineOf(source, start)} SQL 动态标识符必须通过 allowlist 校验`);
            templateProblem = true;
            break;
          }
          if (!identifierPosition && !schemaStatement && /(?:user|input|request|query|sort|table|column|field|identifier|external|url|body|payload|metadata|value|content|data|text|secret|credential|name)/i.test(expression) && !safeInterpolation.test(expression)) {
            problems.push(`${path}:${lineOf(source, start)} SQL 模板中的动态值必须通过参数绑定`);
            templateProblem = true;
            break;
          }
        }
      }
      const statementTail = templateStart >= 0 && tail.indexOf("`", templateStart + 1) >= 0
        ? tail.slice(0, tail.indexOf("`", templateStart + 1) + 1) : tail.slice(0, 250);
      const concatenated = /["'`]\s*\+\s*(?:user|input|request|query|sort|table|column|field|name)/i.test(statementTail);
      if (concatenated && !templateProblem) {
        const alterStatement = /\bALTER\s+TABLE\b/i.test(statementTail) || /\bALTER\s+TABLE\b/i.test(tail);
        problems.push(`${path}:${lineOf(source, start)} ${alterStatement ? "SQL 动态标识符必须通过 allowlist 校验" : "SQL 值禁止通过字符串拼接写入"}`);
      }
      if (/(?:user|input|request|sort|external)/i.test(statementTail) && /\b(?:FROM|JOIN|ORDER\s+BY|GROUP\s+BY)\s*\$\{/.test(statementTail)) {
        problems.push(`${path}:${lineOf(source, start)} SQL 动态标识符必须通过 allowlist 校验`);
      }
    }
    // The line-oriented check above intentionally keeps diagnostics close to
    // the call site. Add a bounded multiline pass for string concatenation so
    // a SQL literal split across lines cannot bypass the value/identifier
    // policy merely by moving the `+ input` onto another line.
    const multilineConcat = /\b(?:query|unsafe|exec|execute|prepare)\s*\(\s*(["'`])([^;]{0,1200}?)\1\s*\+\s*([A-Za-z_$][\w$]*)/g;
    for (const match of source.matchAll(multilineConcat)) {
      const sqlText = match[2] ?? "";
      if (!sqlKeyword.test(sqlText)) continue;
      const offset = match.index ?? 0;
      const identifier = /(?:FROM|JOIN|ORDER\s+BY|GROUP\s+BY|ALTER\s+TABLE)\s*$/i.test(sqlText.trim());
      const message = identifier ? "SQL 动态标识符必须通过 allowlist 校验" : "SQL 值禁止通过字符串拼接写入";
      problems.push(`${path}:${lineOf(source, offset)} ${message}`);
    }
    if (/Bun\.SQL\.unsafe\s*\(/.test(source)) problems.push(`${path}:1: Bun.SQL.unsafe 只能位于 SQL Provider 边界`);
  }
  return [...new Set(problems)];
}
