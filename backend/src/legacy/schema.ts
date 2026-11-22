import type { Database } from "bun:sqlite";
import { assertIdentifier } from "../sql";

/**
 * SQLite schema introspection for the legacy adapter.
 *
 * The legacy runtime is intentionally backed by Bun SQLite. Keeping PRAGMA
 * access in this module gives the rest of the legacy code a typed boundary
 * and prevents callers from interpolating unchecked table names.
 */
export function tableColumns(db: Database, table: string): ReadonlySet<string> {
  const safeTable = assertIdentifier(table, "table");
  return new Set(db.query<{ name: string }>(`PRAGMA table_info(${safeTable})`).all().map(({ name }) => name));
}

export function hasColumn(db: Database, table: string, column: string): boolean {
  return tableColumns(db, table).has(assertIdentifier(column, "column"));
}

export function ensureColumn(db: Database, table: string, column: string, definition: string): void {
  const safeTable = assertIdentifier(table, "table");
  const safeColumn = assertIdentifier(column, "column");
  if (!hasColumn(db, safeTable, safeColumn)) db.exec(`ALTER TABLE ${safeTable} ADD COLUMN ${safeColumn} ${definition}`);
}
