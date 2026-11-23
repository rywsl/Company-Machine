import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

test("sync business repository keeps SQLite-only JSON and date functions out of business SQL", () => {
  const source = readFileSync(join(import.meta.dir, "../src/db.ts"), "utf8");
  expect(source).not.toMatch(/\bjson_each\s*\(/i);
  expect(source).not.toMatch(/\bjson_extract\s*\(/i);
  expect(source).not.toMatch(/\bjson_valid\s*\(/i);
  expect(source).not.toMatch(/\bjson_set\s*\(/i);
  expect(source).not.toMatch(/\bjulianday\s*\(/i);
  expect(source).not.toMatch(/\bINDEXED\s+BY\b/i);
  expect(source).not.toMatch(/\bAUTOINCREMENT\b/i);
  expect(source).not.toMatch(/\bWITHOUT\s+ROWID\b/i);
  expect(source).not.toMatch(/CREATE\s+INDEX[^;]+\bWHERE\b/i);
  expect(source).not.toMatch(/PRAGMA\s+table_info/i);
});

test("Foreman recovery keeps dialect-specific SQL inside the provider boundary", () => {
  const source = readFileSync(join(import.meta.dir, "../src/server.ts"), "utf8");
  expect(source).not.toMatch(/\bRETURNING\b/i);
});

test("scheduler protection indexes are portable", () => {
  const source = readFileSync(join(import.meta.dir, "../src/legacy/scheduler-protections.ts"), "utf8");
  expect(source).not.toMatch(/CREATE\s+INDEX[^;]+\bWHERE\b/i);
});
