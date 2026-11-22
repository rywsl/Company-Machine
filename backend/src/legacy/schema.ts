import type { StateDatabase } from "../state-database";
import { assertIdentifier } from "../sql";

/**
 * SQLite schema introspection for the legacy adapter.
 *
 * The legacy runtime is intentionally backed by Bun SQLite. Keeping PRAGMA
 * access in this module gives the rest of the legacy code a typed boundary
 * and prevents callers from interpolating unchecked table names.
 */
export function tableColumns(db: StateDatabase, table: string): ReadonlySet<string> {
  const safeTable = assertIdentifier(table, "table");
  if (db.dialect === "postgres") {
    return new Set(db.query<{ name: string }>(
      "SELECT column_name AS name FROM information_schema.columns WHERE table_schema=current_schema() AND table_name=? ORDER BY ordinal_position",
    ).all(safeTable).map(({ name }) => name));
  }
  if (db.dialect === "mysql") {
    return new Set(db.query<{ name: string }>(
      "SELECT COLUMN_NAME AS name FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=? ORDER BY ORDINAL_POSITION",
    ).all(safeTable).map(({ name }) => name));
  }
  return new Set(db.query<{ name: string }>(`PRAGMA table_info(${safeTable})`).all().map(({ name }) => name));
}

export function hasTable(db: StateDatabase, table: string): boolean {
  const safeTable = assertIdentifier(table, "table");
  if (db.dialect === "postgres") {
    return Boolean(db.query("SELECT 1 FROM information_schema.tables WHERE table_schema=current_schema() AND table_name=? LIMIT 1").get(safeTable));
  }
  if (db.dialect === "mysql") {
    return Boolean(db.query("SELECT 1 FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=? LIMIT 1").get(safeTable));
  }
  return Boolean(db.query("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(safeTable));
}

export function hasColumn(db: StateDatabase, table: string, column: string): boolean {
  return tableColumns(db, table).has(assertIdentifier(column, "column"));
}

export function ensureColumn(db: StateDatabase, table: string, column: string, definition: string): void {
  const safeTable = assertIdentifier(table, "table");
  const safeColumn = assertIdentifier(column, "column");
  if (!hasColumn(db, safeTable, safeColumn)) db.exec(`ALTER TABLE ${safeTable} ADD COLUMN ${safeColumn} ${definition}`);
}
