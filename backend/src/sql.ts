/** Provider-neutral SQL construction helpers.
 *
 * Repository code keeps values in `params` and uses these guards for the
 * small set of identifiers that cannot be bound by a database driver.
 */
export type SqlStatement = {
  operation: string;
  sql: string;
  params: readonly unknown[];
};

const identifierPattern = /^[A-Za-z_][A-Za-z0-9_]*$/;

export function assertIdentifier(value: string, label = "identifier"): string {
  if (!identifierPattern.test(value)) throw new Error(`${label} is invalid`);
  return value;
}

export function assertAllowedTable<T extends string>(value: string, allowed: readonly T[]): T {
  assertIdentifier(value, "table");
  if (!allowed.includes(value as T)) throw new Error("table is not allowed");
  return value as T;
}

export function assertAllowedColumn<T extends string>(value: string, allowed: readonly T[]): T {
  assertIdentifier(value, "column");
  if (!allowed.includes(value as T)) throw new Error("column is not allowed");
  return value as T;
}

export function assertAllowedOrder<T extends string>(value: string, allowed: readonly T[]): T {
  return assertAllowedColumn(value, allowed);
}

export function buildInClause(values: readonly unknown[]): { sql: string; params: readonly unknown[] } {
  if (!values.length) return { sql: "NULL", params: [] };
  return { sql: values.map(() => "?").join(","), params: [...values] };
}

export function statement(operation: string, sql: string, params: readonly unknown[] = []): SqlStatement {
  if (!operation.trim() || !sql.trim()) throw new Error("SQL statement requires an operation and SQL text");
  return { operation, sql, params };
}

type SqlDialect = "sqlite" | "postgres" | "mysql";
const identifiers = (values: readonly string[]): string[] => values.map((value) => assertIdentifier(value));

export function insertIgnore(dialect: SqlDialect, table: string, columns: readonly string[], conflictColumns: readonly string[] = []): string {
  const target = assertIdentifier(table);
  const fields = identifiers(columns);
  const placeholders = fields.map(() => "?").join(",");
  if (dialect === "mysql") return `INSERT IGNORE INTO ${target}(${fields.join(",")}) VALUES (${placeholders})`;
  const conflict = conflictColumns.length ? `(${identifiers(conflictColumns).join(",")})` : "";
  return dialect === "postgres"
    ? `INSERT INTO ${target}(${fields.join(",")}) VALUES (${placeholders}) ON CONFLICT${conflict} DO NOTHING`
    : `INSERT OR IGNORE INTO ${target}(${fields.join(",")}) VALUES (${placeholders})`;
}

export function upsert(dialect: SqlDialect, table: string, columns: readonly string[], conflictColumns: readonly string[], updateColumns: readonly string[]): string {
  const target = assertIdentifier(table);
  const fields = identifiers(columns);
  const conflict = identifiers(conflictColumns);
  const updates = identifiers(updateColumns);
  if (!conflict.length || !updates.length) throw new Error("upsert requires conflict and update columns");
  const placeholders = fields.map(() => "?").join(",");
  if (dialect === "mysql") return `INSERT INTO ${target}(${fields.join(",")}) VALUES (${placeholders}) ON DUPLICATE KEY UPDATE ${updates.map((column) => `${column}=VALUES(${column})`).join(",")}`;
  const prefix = `INSERT INTO ${target}(${fields.join(",")}) VALUES (${placeholders}) ON CONFLICT (${conflict.join(",")}) DO UPDATE SET`;
  return `${prefix} ${updates.map((column) => `${column}=excluded.${column}`).join(",")}`;
}

type SqlDialect = "sqlite" | "postgres" | "mysql";
const identifierList = (values: readonly string[]) => values.map((value) => assertIdentifier(value)).join(",");
const placeholders = (count: number) => Array.from({ length: count }, () => "?").join(",");

export function insertIgnore(dialect: SqlDialect, table: string, columns: readonly string[], conflictColumns: readonly string[]): string {
  assertIdentifier(table); if (!columns.length || !conflictColumns.length) throw new Error("insertIgnore requires columns");
  const fields = identifierList(columns); const values = placeholders(columns.length); const conflict = identifierList(conflictColumns);
  if (dialect === "mysql") return `INSERT IGNORE INTO ${table}(${fields}) VALUES (${values})`;
  if (dialect === "postgres") return `INSERT INTO ${table}(${fields}) VALUES (${values}) ON CONFLICT (${conflict}) DO NOTHING`;
  return `INSERT OR IGNORE INTO ${table}(${fields}) VALUES (${values})`;
}

export function upsert(dialect: SqlDialect, table: string, columns: readonly string[], conflictColumns: readonly string[], updateColumns: readonly string[]): string {
  assertIdentifier(table); if (!columns.length || !conflictColumns.length) throw new Error("upsert requires columns");
  const fields = identifierList(columns); const values = placeholders(columns.length); const conflict = identifierList(conflictColumns); const updates = identifierList(updateColumns).split(",");
  if (!updates.length || (updates.length === 1 && updates[0] === "")) throw new Error("upsert requires update columns");
  if (dialect === "mysql") return `INSERT INTO ${table}(${fields}) VALUES (${values}) ON DUPLICATE KEY UPDATE ${updates.map((column) => `${column}=VALUES(${column})`).join(",")}`;
  return `INSERT INTO ${table}(${fields}) VALUES (${values}) ON CONFLICT (${conflict}) DO UPDATE SET ${updates.map((column) => `${column}=excluded.${column}`).join(",")}`;
}

export type SqlDialect = "sqlite" | "postgres" | "mysql";

function columnList(columns: readonly string[]): string {
  return columns.map((column) => assertIdentifier(column, "column")).join(",");
}

export function insertIgnore(dialect: SqlDialect, table: string, columns: readonly string[], conflictColumns: readonly string[], valueExpressions?: readonly string[]): string {
  const tableName = assertIdentifier(table, "table");
  const values = (valueExpressions ?? columns.map(() => "?")).join(",");
  const columnsSql = columnList(columns);
  if (dialect === "postgres") return `INSERT INTO ${tableName}(${columnsSql}) VALUES (${values}) ON CONFLICT (${columnList(conflictColumns)}) DO NOTHING`;
  if (dialect === "mysql") return `INSERT IGNORE INTO ${tableName}(${columnsSql}) VALUES (${values})`;
  return `INSERT OR IGNORE INTO ${tableName}(${columnsSql}) VALUES (${values})`;
}

export function upsert(dialect: SqlDialect, table: string, columns: readonly string[], conflictColumns: readonly string[], updateColumns: readonly string[]): string {
  const tableName = assertIdentifier(table, "table");
  const columnsSql = columnList(columns);
  const values = columns.map(() => "?").join(",");
  const updates = updateColumns.map((column) => assertIdentifier(column, "column"));
  if (!updates.length) return insertIgnore(dialect, tableName, columns, conflictColumns);
  if (dialect === "mysql") return `INSERT INTO ${tableName}(${columnsSql}) VALUES (${values}) ON DUPLICATE KEY UPDATE ${updates.map((column) => `${column}=VALUES(${column})`).join(",")}`;
  return `INSERT INTO ${tableName}(${columnsSql}) VALUES (${values}) ON CONFLICT (${columnList(conflictColumns)}) DO UPDATE SET ${updates.map((column) => `${column}=excluded.${column}`).join(",")}`;
}
