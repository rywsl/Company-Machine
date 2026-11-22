import { readFileSync } from "node:fs";
import { relative } from "node:path";

const sqlCall = /\b(?:query|unsafe|exec|execute|prepare)\s*\(/g;
const interpolation = /\$\{([^}]+)\}/g;
const safeInterpolation = /(?:\.map\s*\(\s*[^=]*=>\s*["']\?["']\s*\)\s*\.join\s*\(|assert(?:Allowed|Identifier)|buildInClause)/;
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
      const tail = source.slice(start, Math.min(source.length, start + 900));
      if (!sqlKeyword.test(tail)) continue;
      const templateStart = tail.indexOf("`");
      let templateProblem = false;
      if (templateStart >= 0) {
        const templateEnd = tail.indexOf("`", templateStart + 1);
        const text = templateEnd >= 0 ? tail.slice(templateStart + 1, templateEnd) : tail.slice(templateStart + 1);
        for (const interpolationMatch of text.matchAll(interpolation)) {
          const expression = interpolationMatch[1];
          if (/(?:user|input|request|query|sort|table|column|field|identifier|external|url|body|name)/i.test(expression) && !safeInterpolation.test(expression)) {
            problems.push(`${path}:${lineOf(source, start)} SQL 模板中的动态值必须通过参数绑定`);
            templateProblem = true;
            break;
          }
        }
      }
      const statementTail = templateStart >= 0 && tail.indexOf("`", templateStart + 1) >= 0
        ? tail.slice(0, tail.indexOf("`", templateStart + 1) + 1) : tail.slice(0, 250);
      const concatenated = /["'`]\s*\+\s*(?:user|input|request|query|sort|table|column|field|name)/i.test(statementTail);
      if (concatenated && !templateProblem) problems.push(`${path}:${lineOf(source, start)} SQL 值禁止通过字符串拼接写入`);
      if (/\b(?:FROM|JOIN|ORDER\s+BY|GROUP\s+BY)\s*\$\{/.test(statementTail)) {
        problems.push(`${path}:${lineOf(source, start)} SQL 动态标识符必须通过 allowlist 校验`);
      }
    }
    if (/Bun\.SQL\.unsafe\s*\(/.test(source)) problems.push(`${path}:1: Bun.SQL.unsafe 只能位于 SQL Provider 边界`);
  }
  return [...new Set(problems)];
}
