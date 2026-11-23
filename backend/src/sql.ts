/** Provider-neutral SQL construction helpers. */
export type SqlDialect = "sqlite" | "postgres" | "mysql";
export type SqlStatement = { operation: string; sql: string; params: readonly unknown[] };

const identifierPattern = /^[A-Za-z_][A-Za-z0-9_]*$/;
const identifiers = (values: readonly string[], label = "identifier") => values.map((value) => assertIdentifier(value, label));
const valueExpressionPattern = /^(?:\?|NULL|TRUE|FALSE|-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?|'(?:''|[^'])*')$/i;

function assertValueExpressions(values: readonly string[]): string[] {
  return values.map((value) => {
    if (!valueExpressionPattern.test(value.trim())) throw new Error("value expression must be a bound placeholder or fixed literal");
    return value.trim();
  });
}

export function assertIdentifier(value: string, label = "identifier"): string {
  if (!identifierPattern.test(value)) throw new Error(`${label} is invalid`);
  return value;
}
export function assertAllowedTable<T extends string>(value: string, allowed: readonly T[]): T {
  assertIdentifier(value, "table"); if (!allowed.includes(value as T)) throw new Error("table is not allowed"); return value as T;
}
export function assertAllowedColumn<T extends string>(value: string, allowed: readonly T[]): T {
  assertIdentifier(value, "column"); if (!allowed.includes(value as T)) throw new Error("column is not allowed"); return value as T;
}
export function assertAllowedOrder<T extends string>(value: string, allowed: readonly T[]): T { return assertAllowedColumn(value, allowed); }
export function buildInClause(values: readonly unknown[]): { sql: string; params: readonly unknown[] } {
  return values.length ? { sql: values.map(() => "?").join(","), params: [...values] } : { sql: "NULL", params: [] };
}
export function statement(operation: string, sql: string, params: readonly unknown[] = []): SqlStatement {
  if (!operation.trim() || !sql.trim()) throw new Error("SQL statement requires an operation and SQL text");
  return { operation, sql, params };
}
export function insertIgnore(dialect: SqlDialect, table: string, columns: readonly string[], conflictColumns: readonly string[] = [], valueExpressions?: readonly string[]): string {
  const tableName = assertIdentifier(table, "table"); const fields = identifiers(columns, "column");
  if (!fields.length) throw new Error("insertIgnore requires columns");
  const expressions = assertValueExpressions(valueExpressions ?? fields.map(() => "?"));
  if (expressions.length !== fields.length) throw new Error("insertIgnore columns and values must have the same length");
  const values = expressions.join(",");
  if (dialect === "mysql") return `INSERT IGNORE INTO ${tableName}(${fields.join(",")}) VALUES (${values})`;
  if (dialect === "postgres") { const conflict = conflictColumns.length ? ` (${identifiers(conflictColumns, "column").join(",")})` : ""; return `INSERT INTO ${tableName}(${fields.join(",")}) VALUES (${values}) ON CONFLICT${conflict} DO NOTHING`; }
  return `INSERT OR IGNORE INTO ${tableName}(${fields.join(",")}) VALUES (${values})`;
}
export function upsert(dialect: SqlDialect, table: string, columns: readonly string[], conflictColumns: readonly string[], updateColumns: readonly string[]): string {
  const tableName = assertIdentifier(table, "table"); const fields = identifiers(columns, "column"); const conflicts = identifiers(conflictColumns, "column"); const updates = identifiers(updateColumns, "column");
  if (!fields.length || !conflicts.length || !updates.length) throw new Error("upsert requires columns");
  const values = fields.map(() => "?").join(",");
  if (dialect === "mysql") return `INSERT INTO ${tableName}(${fields.join(",")}) VALUES (${values}) ON DUPLICATE KEY UPDATE ${updates.map((column) => `${column}=VALUES(${column})`).join(",")}`;
  return `INSERT INTO ${tableName}(${fields.join(",")}) VALUES (${values}) ON CONFLICT (${conflicts.join(",")}) DO UPDATE SET ${updates.map((column) => `${column}=excluded.${column}`).join(",")}`;
}
