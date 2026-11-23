import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { hasTable } from "../src/legacy/schema";
import type { StateDatabase } from "../src/state-database";
import { SqliteStore } from "../src/db";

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

test("legacy schema and asset pagination use remote provider metadata", () => {
  const queries: string[] = [];
  const database = {
    dialect: "postgres",
    exec: () => {},
    query: <T = any>(sql: string) => {
      queries.push(sql);
      return {
        all: (..._params: any[]) => [] as T[],
        get: (..._params: any[]) => ({ exists: 1 } as T),
        run: (..._params: any[]) => ({ changes: 0 }),
      };
    },
    transaction: Object.assign((work: () => unknown) => work(), { immediate: (work: () => unknown) => work() }),
    close: () => {},
  } as unknown as StateDatabase;
  expect(hasTable(database, "asset_records")).toBe(true);
  expect(queries[0]).toMatch(/information_schema\.tables/i);
  queries.length = 0;
  const store = Object.create(SqliteStore.prototype) as { legacyAssetRows: (source: StateDatabase, limit?: number, older?: { source: "legacy"; createdAt: string; rowId: string }) => unknown[] };
  const rows = store.legacyAssetRows(database, 2, { source: "legacy", createdAt: "2026-01-01T00:00:00.000Z", rowId: "asset-2" });
  expect(rows).toEqual([]);
  expect(queries[0]).toMatch(/\(created_at,id\) < \(\?,\?\)/i);
  expect(queries[0]).not.toMatch(/rowid/i);
});
