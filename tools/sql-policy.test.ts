import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { assertAllowedColumn, assertIdentifier, buildInClause, insertIgnore, upsert } from "../backend/src/sql";
import { sqlPolicyProblems } from "./sql-policy";

function scan(source: string): string[] {
  const root = mkdtempSync(join(tmpdir(), "mao-sql-policy-"));
  try {
    const file = join(root, "backend/src/repository.ts");
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, source, "utf8");
    return sqlPolicyProblems(root, [file]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}

test("SQL values use parameters and IN clauses preserve values separately", () => {
  expect(buildInClause(["'", "--", "\u0000"]).sql).toBe("?,?,?");
  expect(buildInClause(["'", "--"]).params).toEqual(["'", "--"]);
  expect(() => assertIdentifier("users; DROP TABLE users")).toThrow();
  expect(() => assertAllowedColumn("password", ["id", "name"])).toThrow();
});

test("SQL policy rejects interpolated values and identifiers", () => {
  const problems = scan([
    "const userInput = request.query;",
    "db.query(`SELECT * FROM users WHERE name = '${userInput}'`);",
    "db.query(`SELECT * FROM ${userInput}`);",
  ].join("\n"));
  expect(problems).toHaveLength(2);
  expect(problems.every((problem) => problem.includes("参数绑定") || problem.includes("allowlist"))).toBe(true);
});

test("SQL policy rejects every unvalidated dynamic identifier position", () => {
  const problems = scan([
    "const column = request.query.sort;",
    "const table = request.query.table;",
    "db.query(`SELECT * FROM users ORDER BY ${column}`);",
    "db.query(`SELECT * FROM ${table}`);",
    "db.query(`ALTER TABLE ${table} ADD COLUMN name TEXT`);",
  ].join("\n"));
  expect(problems).toHaveLength(3);
  expect(problems.every((problem) => problem.includes("动态标识符"))).toBe(true);
});

test("SQL policy rejects concatenated ALTER TABLE identifiers", () => {
  const problems = scan([
    "const table = request.query.table;",
    "db.exec('ALTER TABLE ' + table + ' ADD COLUMN name TEXT');",
  ].join("\n"));
  expect(problems).toHaveLength(1);
  expect(problems[0]).toContain("动态标识符");
});

test("SQL policy rejects multiline SQL concatenation", () => {
  const problems = scan([
    "const payload = request.body;",
    "db.query(",
    "  'SELECT * FROM users WHERE payload = ' + payload",
    ");",
  ].join("\n"));
  expect(problems).toHaveLength(1);
  expect(problems[0]).toContain("字符串拼接");
});

test("SQL policy treats generic repository values as tainted", () => {
  const problems = scan([
    "const payload = request.body;",
    "const metadata = request.metadata;",
    "db.query(`SELECT * FROM materials WHERE payload = '${payload}' AND metadata = '${metadata}'`);",
  ].join("\n"));
  expect(problems).toHaveLength(1);
  expect(problems[0]).toContain("参数绑定");
});

test("SQL policy permits generated placeholders", () => {
  expect(scan("db.query(`SELECT * FROM users WHERE id IN (${ids.map(() => '?').join(',')})`).all(...ids);")).toEqual([]);
});

test("SQL policy rejects direct Bun SQL unsafe outside provider boundary", () => {
  expect(scan("Bun.SQL.unsafe('SELECT 1');")).toEqual(["backend/src/repository.ts:1: Bun.SQL.unsafe 只能位于 SQL Provider 边界"]);
});

test("dialect builders preserve parameters and isolate syntax differences", () => {
  expect(insertIgnore("sqlite", "items", ["id", "name"], ["id"])).toContain("INSERT OR IGNORE");
  expect(insertIgnore("postgres", "items", ["id", "name"], ["id"])).toContain("ON CONFLICT (id) DO NOTHING");
  expect(insertIgnore("mysql", "items", ["id", "name"], ["id"])).toContain("INSERT IGNORE");
  expect(upsert("postgres", "items", ["id", "name"], ["id"], ["name"])).toContain("excluded.name");
  expect(upsert("mysql", "items", ["id", "name"], ["id"], ["name"])).toContain("VALUES(name)");
  expect(() => upsert("sqlite", "items; DROP", ["id"], ["id"], ["id"])).toThrow();
});

test("dialect builders reject executable VALUES fragments", () => {
  expect(() => insertIgnore("sqlite", "items", ["id"], ["id"], ["?); DROP TABLE items; --"])).toThrow();
  expect(() => insertIgnore("sqlite", "items", ["id", "status"], ["id"], ["?"])).toThrow();
  expect(insertIgnore("postgres", "items", ["id", "status"], ["id"], ["?", "'queued'"])).toContain("'queued'");
});
