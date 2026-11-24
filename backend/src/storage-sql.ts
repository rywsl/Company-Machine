import { ProviderError, type ProviderStatus, type StateProvider, type StateProviderKind } from "./providers";
import { join } from "node:path";
import { SqliteStateProvider } from "./providers";
import { ProviderStateDatabase, type StateDatabase } from "./state-database";

type SqlValue = string | number | boolean | null | Uint8Array;

export type SqlDialect = "generic" | "postgres" | "mysql";

function quote(value: unknown, dialect: SqlDialect = "generic"): string {
  if (value === null || value === undefined) return "NULL";
  if (typeof value === "boolean") return dialect === "postgres" ? (value ? "TRUE" : "FALSE") : (value ? "1" : "0");
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new ProviderError("PROVIDER_CONFIG_INVALID", "SQL 参数必须是有限数字");
    return String(value);
  }
  if (typeof value === "string") {
    if (value.includes("\u0000")) throw new ProviderError("PROVIDER_CONFIG_INVALID", "SQL 参数不能包含 NUL 字符");
    // MySQL treats backslashes as string escapes unless NO_BACKSLASH_ESCAPES
    // is configured. Preserve JSON and Windows paths while keeping the
    // provider-side literal safely quoted.
    const escaped = dialect === "mysql" ? value.replaceAll("\\", "\\\\") : value;
    return `'${escaped.replaceAll("'", "''")}'`;
  }
  if (value instanceof Uint8Array) {
    const hex = Buffer.from(value).toString("hex");
    return dialect === "postgres" ? `decode('${hex}', 'hex')` : `X'${hex}'`;
  }
  throw new ProviderError("PROVIDER_CONFIG_INVALID", "SQL 参数类型不受支持");
}

function bind(sql: string, params: readonly unknown[], dialect: SqlDialect = "generic"): string {
  let index = 0;
  let result = "";
  for (let cursor = 0; cursor < sql.length; cursor += 1) {
    const character = sql[cursor];
    if (character === "'" || character === '"' || character === "`") {
      const quoteMark = character;
      result += character;
      while (++cursor < sql.length) {
        result += sql[cursor];
        if (sql[cursor] === quoteMark) {
          if (sql[cursor + 1] === quoteMark) result += sql[++cursor];
          else break;
        }
      }
      continue;
    }
    if (character === "-" && sql[cursor + 1] === "-") {
      const end = sql.indexOf("\n", cursor);
      const stop = end < 0 ? sql.length : end;
      result += sql.slice(cursor, stop);
      cursor = stop - 1;
      continue;
    }
    if (character === "/" && sql[cursor + 1] === "*") {
      const end = sql.indexOf("*/", cursor + 2);
      if (end < 0) throw new ProviderError("PROVIDER_CONFIG_INVALID", "SQL 注释没有闭合");
      result += sql.slice(cursor, end + 2);
      cursor = end + 1;
      continue;
    }
    if (character === "?") {
      if (index >= params.length) throw new ProviderError("PROVIDER_CONFIG_INVALID", "SQL 参数数量不匹配");
      const value = params[index++];
      if (dialect !== "generic" && /\bIS\s*$/i.test(result)) {
        result = result.replace(/\bIS\s*$/i, "");
        result += value === null || value === undefined ? "IS NULL" : `= ${quote(value, dialect)}`;
      } else if (dialect !== "generic" && /\bIS\s+NOT\s*$/i.test(result)) {
        result = result.replace(/\bIS\s+NOT\s*$/i, "");
        result += value === null || value === undefined ? "IS NOT NULL" : `<> ${quote(value, dialect)}`;
      } else {
        result += quote(value, dialect);
      }
      continue;
    }
    result += character;
  }
  if (index !== params.length) throw new ProviderError("PROVIDER_CONFIG_INVALID", "SQL 参数数量不匹配");
  return result;
}

export function bindSqlParameters(sql: string, params: readonly unknown[], dialect: SqlDialect = "generic"): string {
  return bind(sql, params, dialect);
}

export function redactSqlDiagnostic(value: string): string {
  const columns: string[] = [];
  const marked = value.replace(/(\bcolumn\s+)'([A-Za-z_][A-Za-z0-9_]*)'/gi, (_match, prefix: string, column: string) => {
    const index = columns.push(column) - 1;
    return `${prefix}__MAO_COLUMN_${index}__`;
  });
  return marked
    .replace(/\b(postgres(?:ql)?|mysql):\/\/[^@\s]+@/gi, "$1://[REDACTED]@")
    .replace(/\b(?:password|pwd|token|secret|api[_-]?key)\s*[:=]\s*[^\s,;]+/gi, (match) => `${match.split(/[:=]/, 1)[0]}=[REDACTED]`)
    .replace(/\bBearer\s+[^\s,;]+/gi, "Bearer [REDACTED]")
    // CLI clients may echo the SQL statement on failure. Redact quoted
    // literals so bound secrets and JSON payloads cannot leak through the
    // provider error detail.
    .replace(/'(?:''|[^'])*'/g, "'[REDACTED]'")
    .replace(/__MAO_COLUMN_(\d+)__/g, (_match, index: string) => columns[Number(index)] ?? "[COLUMN]")
    .slice(0, 240);
}

function outputText(result: ReturnType<typeof Bun.spawnSync>): string {
  if (result.exitCode !== 0) {
    const stderr = result.stderr instanceof Uint8Array ? new TextDecoder().decode(result.stderr) : "";
    throw new ProviderError("PROVIDER_UNAVAILABLE", "SQL provider command failed", { reason: redactSqlDiagnostic(stderr.trim()) });
  }
  return result.stdout instanceof Uint8Array ? new TextDecoder().decode(result.stdout) : "";
}

abstract class CliStateProvider implements StateProvider {
  abstract readonly kind: StateProviderKind;
  abstract readonly command: string;
  abstract readonly dsnEnv: string;
  abstract readonly mode: "production";

  readonly database: StateDatabase;
  protected constructor(protected readonly env: NodeJS.ProcessEnv = process.env) {
    this.database = new ProviderStateDatabase(this);
  }
  private transactionStatements: string[] | undefined;

  protected dsn(): string {
    const value = this.env[this.dsnEnv]?.trim();
    if (!value) throw new ProviderError("PROVIDER_UNAVAILABLE", `${this.kind} provider is not configured`, { reason: `${this.dsnEnv} is missing` });
    return value;
  }

  protected run(sql: string): string {
    if (this.transactionStatements) {
      this.transactionStatements.push(sql);
      return "";
    }
    return this.runImmediate(sql);
  }

  private runImmediate(sql: string): string {
    this.dsn();
    const prefix = this.commandPrefix(this.commandPrefixName());
    const executable = prefix[0] ?? this.command;
    if (!Bun.which(executable)) throw new ProviderError("PROVIDER_UNAVAILABLE", `${executable} is not installed`, { reason: "command-not-found" });
    try {
      return outputText(Bun.spawnSync(this.argv(sql), { stdout: "pipe", stderr: "pipe", env: this.environment() }));
    } catch (error) {
      // MySQL has no CREATE INDEX IF NOT EXISTS form. Legacy initialization is
      // intentionally repeatable, so an already-created index is a successful
      // no-op at this provider boundary.
      const reason = error instanceof ProviderError && error.detail && typeof error.detail.reason === "string"
        ? error.detail.reason : error instanceof Error ? error.message : String(error);
      if (this.kind === "mysql" && /duplicate key name|already exists/i.test(reason)) return "";
      throw error;
    }
  }

  protected environment(): Record<string, string> {
    return { ...this.env } as Record<string, string>;
  }

  /** Optional argv prefix for managed runtimes such as a Podman/Kiri helper. */
  protected commandPrefix(name: string): string[] {
    const raw = this.env[name]?.trim();
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed) || parsed.some((item) => typeof item !== "string")) throw new Error("must be a JSON string array");
      return parsed;
    } catch (error) {
      throw new ProviderError("PROVIDER_CONFIG_INVALID", `${name} must be a JSON string array`, { reason: error instanceof Error ? error.message : String(error) });
    }
  }

  private commandPrefixName(): string {
    return this.kind === "postgres" ? "MAO_POSTGRES_COMMAND_PREFIX" : "MAO_MYSQL_COMMAND_PREFIX";
  }

  protected abstract argv(sql: string): string[];

  protected bindParameters(sql: string, params: readonly unknown[]): string {
    const dialect: SqlDialect = this.kind === "postgres" || this.kind === "mysql" ? this.kind : "generic";
    return bindSqlParameters(sql, params, dialect);
  }

  protected querySql(sql: string): string {
    return this.runImmediate(sql);
  }

  protected parseRows(text: string): Array<Record<string, unknown>> {
    const trimmed = text.trim();
    if (!trimmed) return [];
    return trimmed.split(/\r?\n/).filter(Boolean).map((line) => {
      try {
        const parsed = JSON.parse(line);
        if (Array.isArray(parsed)) return { value: parsed };
        if (parsed && typeof parsed === "object") return parsed as Record<string, unknown>;
      } catch {
        // The MySQL adapter below parses its tabular output after this method.
      }
      return { value: line };
    });
  }

  query<T = Record<string, unknown>>(sql: string, params: readonly unknown[] = []): T[] {
    // Translate the fixed SQL template before binding values. Dialect
    // normalization must never inspect or rewrite a caller-provided string.
    const statement = this.bindParameters(this.translateQuery(sql), params);
    if (this.transactionStatements) {
      const script = ["BEGIN", ...this.transactionStatements, statement, "ROLLBACK"].join(";\n");
      return this.parseRows(this.querySql(script)) as T[];
    }
    return this.parseRows(this.querySql(statement)) as T[];
  }

  protected translateQuery(sql: string): string { return sql; }

  execute(sql: string, params: readonly unknown[] = []): { changes: number; lastInsertRowid?: number } {
    const statement = this.bindParameters(this.translateExecute(sql), params);
    if (statement.trim()) this.run(statement);
    return { changes: 0 };
  }

  protected translateExecute(sql: string): string { return sql; }

  transaction<T>(_work: () => T): T {
    // Repository methods may compose other transactional methods.  The CLI
    // provider has one physical transaction per call, so a nested boundary is
    // flattened into the outer statement list.  Keep the outer statements
    // intact when the nested operation fails, while removing statements that
    // the failed nested operation appended before throwing.
    if (this.transactionStatements) {
      const start = this.transactionStatements.length;
      try { return _work(); }
      catch (error) {
        this.transactionStatements.length = start;
        throw error;
      }
    }
    this.transactionStatements = [];
    try {
      const result = _work();
      const statements = this.transactionStatements;
      this.transactionStatements = undefined;
      if (statements.length > 0) this.runImmediate(["BEGIN", ...statements, "COMMIT"].join(";\n"));
      return result;
    } catch (error) {
      this.transactionStatements = undefined;
      throw error;
    }
  }

  migrate(migrations: readonly string[] = []): number {
    if (migrations.length === 0) {
      this.run("SELECT 1");
      return 0;
    }
    this.runImmediate("CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY)");
    const applied = new Set(this.query<Record<string, unknown>>("SELECT version FROM schema_migrations").map((row) => Number(row.version ?? row.value)).filter(Number.isFinite));
    this.transaction(() => {
      migrations.forEach((migration, index) => {
        if (applied.has(index + 1)) return;
        const translated = this.translateMigration(migration);
        this.execute(translated);
        const version = index + 1;
        this.execute(this.kind === "postgres"
          ? `INSERT INTO schema_migrations(version) VALUES (${version}) ON CONFLICT DO NOTHING`
          : `INSERT IGNORE INTO schema_migrations(version) VALUES (${version})`);
      });
    });
    return migrations.length;
  }

  private translateMigration(sql: string): string {
    const hadIgnore = /\bINSERT\s+OR\s+IGNORE\b/i.test(sql);
    const dialect = this.kind === "postgres" ? "postgres" : "mysql";
    const translated = normalizeSql(sql, dialect);
    if (this.kind === "postgres" && hadIgnore && !/\bON\s+CONFLICT\b/i.test(translated)) {
      return `${translated.replace(/;\s*$/, "")} ON CONFLICT DO NOTHING;`;
    }
    return translated;
  }

  verify(): Array<Record<string, string>> {
    try {
      this.run("SELECT 1");
      return [];
    } catch (error) {
      return [{ kind: "provider_unavailable", reason: error instanceof Error ? error.message : String(error) }];
    }
  }

  status(): ProviderStatus {
    try {
      this.dsn();
      const prefix = this.commandPrefix(this.commandPrefixName());
      if (!Bun.which(prefix[0] ?? this.command)) return { kind: this.kind, mode: this.mode, available: false, code: "PROVIDER_UNAVAILABLE", reason: "command-not-found" };
      return { kind: this.kind, mode: this.mode, available: true };
    } catch (error) {
      return { kind: this.kind, mode: this.mode, available: false, code: "PROVIDER_UNAVAILABLE", reason: error instanceof Error ? error.message : String(error) };
    }
  }

  close(): void {}
}

export class PostgresStateProvider extends CliStateProvider {
  readonly kind = "postgres" as const;
  readonly command: string;
  readonly dsnEnv: string;
  readonly mode = "production" as const;
  constructor(env: NodeJS.ProcessEnv = process.env) {
    super(env);
    this.command = env.MAO_POSTGRES_COMMAND?.trim() || "psql";
    this.dsnEnv = env.MAO_POSTGRES_DSN ? "MAO_POSTGRES_DSN" : "MAO_PG_DSN";
  }
  protected argv(sql: string): string[] {
    const dsn = this.dsn();
    let database: string | undefined;
    try {
      if (dsn.startsWith("postgres://") || dsn.startsWith("postgresql://")) database = new URL(dsn).pathname.slice(1) || undefined;
    } catch { throw new ProviderError("PROVIDER_CONFIG_INVALID", "PostgreSQL DSN is invalid"); }
    return [...this.commandPrefix("MAO_POSTGRES_COMMAND_PREFIX"), this.command, "-X", "-q", "-t", "-A", "-F", "\t", "-v", "ON_ERROR_STOP=1", ...(database ? ["-d", database] : []), "-c", sql];
  }
  protected environment(): Record<string, string> {
    const env = { ...this.env } as Record<string, string>;
    const dsn = this.dsn();
    if (dsn.startsWith("postgres://") || dsn.startsWith("postgresql://")) {
      try {
        const url = new URL(dsn);
        if (url.hostname) env.PGHOST = url.hostname;
        if (url.port) env.PGPORT = url.port;
        if (url.username) env.PGUSER = decodeURIComponent(url.username);
        if (url.password) env.PGPASSWORD = decodeURIComponent(url.password);
        if (url.pathname.length > 1) env.PGDATABASE = url.pathname.slice(1);
      } catch { throw new ProviderError("PROVIDER_CONFIG_INVALID", "PostgreSQL DSN is invalid"); }
    } else {
      env.PGSERVICE = dsn;
    }
    return env;
  }
  protected translateQuery(sql: string): string {
    const statement = sql.replace(/;\s*$/, "");
    const pragma = /^PRAGMA\s+table_info\(([^)]+)\)$/i.exec(statement.trim());
    if (pragma) {
      const table = pragma[1].replace(/["'`]/g, "");
      return `SELECT column_name AS name FROM information_schema.columns WHERE table_name=${quoteSql(table)} ORDER BY ordinal_position`;
    }
    if (/^PRAGMA\s+data_version$/i.test(statement.trim())) return "SELECT 1 AS data_version";
    if (/^PRAGMA\b/i.test(statement.trim())) return "SELECT 1";
    return `SELECT COALESCE(json_agg(row_to_json(q))::text, '[]') FROM (${statement}) AS q`;
  }
  protected translateExecute(sql: string): string { return normalizeSql(sql, "postgres"); }
  protected parseRows(text: string): Array<Record<string, unknown>> {
    const trimmed = text.trim();
    if (!trimmed) return [];
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) return parsed as Array<Record<string, unknown>>;
    } catch {
      // Fall back to the bounded diagnostic shape for a malformed client response.
    }
    return super.parseRows(text);
  }
}

export class MysqlStateProvider extends CliStateProvider {
  readonly kind = "mysql" as const;
  readonly command: string;
  readonly dsnEnv: string;
  readonly mode = "production" as const;
  constructor(env: NodeJS.ProcessEnv = process.env) {
    super(env);
    this.command = env.MAO_MYSQL_COMMAND?.trim() || "mysql";
    this.dsnEnv = env.MAO_MYSQL_DSN ? "MAO_MYSQL_DSN" : "MAO_MYSQL_URL";
  }
  protected argv(sql: string): string[] {
    const dsn = this.dsn();
    const prefix = this.commandPrefix("MAO_MYSQL_COMMAND_PREFIX");
    // `--binary-mode` keeps JSON backslashes intact in batch output. Without
    // it MySQL's client interprets sequences such as `\u` while serializing
    // repository JSON, which makes a valid stored payload unparsable.
    const args = [...prefix, this.command, "--batch", "--raw", "--binary-mode", "--protocol=TCP"];
    if (dsn.startsWith("mysql://")) {
      try {
        const url = new URL(dsn);
        if (!prefix.length && url.hostname) args.push("-h", url.hostname);
        if (!prefix.length && url.port) args.push("-P", url.port);
        if (url.username) args.push("-u", decodeURIComponent(url.username));
        if (url.pathname.length > 1) args.push("-D", url.pathname.slice(1));
      } catch { throw new ProviderError("PROVIDER_CONFIG_INVALID", "MAO_MYSQL_DSN is invalid"); }
    }
    return [...args, "-e", sql];
  }
  protected environment(): Record<string, string> {
    const env = { ...this.env } as Record<string, string>;
    const dsn = this.dsn();
    if (dsn.startsWith("mysql://")) {
      try {
        const url = new URL(dsn);
        if (url.username) env.MYSQL_USER = decodeURIComponent(url.username);
        if (url.password) env.MYSQL_PWD = decodeURIComponent(url.password);
        if (url.hostname) env.MYSQL_HOST = url.hostname;
        if (url.port) env.MYSQL_TCP_PORT = url.port;
        if (url.pathname.length > 1) env.MYSQL_DATABASE = url.pathname.slice(1);
      } catch { throw new ProviderError("PROVIDER_CONFIG_INVALID", "MAO_MYSQL_DSN is invalid"); }
    } else {
      env.MYSQL_PWD ??= dsn;
    }
    return env;
  }
  protected translateQuery(sql: string): string {
    const statement = sql.replace(/;\s*$/, "");
    const pragma = /^PRAGMA\s+table_info\(([^)]+)\)$/i.exec(statement.trim());
    if (pragma) {
      const table = pragma[1].replace(/["'`]/g, "");
      return `SELECT COLUMN_NAME AS name FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=${quoteSql(table)} ORDER BY ORDINAL_POSITION`;
    }
    if (/^PRAGMA\s+data_version$/i.test(statement.trim())) return "SELECT 1 AS data_version";
    if (/^PRAGMA\b/i.test(statement.trim())) return "SELECT 1";
    return normalizeSql(statement, "mysql");
  }
  protected translateExecute(sql: string): string { return normalizeSql(sql, "mysql"); }
  protected parseRows(text: string): Array<Record<string, unknown>> {
    const lines = text.trim().split(/\r?\n/).filter(Boolean);
    if (lines.length < 2) return [];
    const headers = lines.shift()!.split("\t");
    return lines.map((line) => {
      const values = line.split("\t");
      return Object.fromEntries(headers.map((header, index) => {
        const value = values[index];
        return [header, value === undefined || value === "NULL" ? null : value];
      }));
    });
  }
}

function quoteSql(value: string): string { return `'${value.replaceAll("'", "''")}'`; }

/** Translate ANSI/SQLite double-quoted identifiers for MySQL without touching
 * JSON or other string literals embedded in SQL. */
function mysqlQuotedIdentifiers(sql: string): string {
  let result = "";
  let quote: "'" | "\"" | undefined;
  let lineComment = false;
  let blockComment = false;
  for (let index = 0; index < sql.length; index += 1) {
    const character = sql[index];
    const next = sql[index + 1];
    if (lineComment) {
      result += character;
      if (character === "\n") lineComment = false;
      continue;
    }
    if (blockComment) {
      result += character;
      if (character === "*" && next === "/") {
        result += next;
        index += 1;
        blockComment = false;
      }
      continue;
    }
    if (quote) {
      result += character;
      if (character === quote) {
        if (next === quote) {
          result += next;
          index += 1;
        } else {
          quote = undefined;
        }
      }
      continue;
    }
    if (character === "-" && next === "-") {
      result += "--";
      index += 1;
      lineComment = true;
      continue;
    }
    if (character === "/" && next === "*") {
      result += "/*";
      index += 1;
      blockComment = true;
      continue;
    }
    if (character === "'") {
      quote = "'";
      result += character;
      continue;
    }
    if (character === '"') {
      let end = index + 1;
      while (end < sql.length) {
        if (sql[end] === '"') {
          if (sql[end + 1] === '"') {
            end += 2;
            continue;
          }
          break;
        }
        end += 1;
      }
      const identifier = sql.slice(index + 1, end);
      if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(identifier)) {
        result += `\`${identifier}\``;
        index = end;
        continue;
      }
      result += sql.slice(index, Math.min(end + 1, sql.length));
      index = end;
      continue;
    }
    result += character;
  }
  return result;
}

export function normalizeSql(sql: string, dialect: "postgres" | "mysql"): string {
  let value = sql.replace(/PRAGMA\s+[^;]+;?/gi, "").replace(/\bWITHOUT\s+ROWID\b/gi, "");
  value = value.replace(/\bSTRICT\b/gi, "");
  // Legacy registry tables quote the `commit` identifier with PostgreSQL and
  // SQLite's double-quote form. MySQL uses backticks for identifiers unless
  // ANSI_QUOTES is enabled, so translate simple quoted identifiers at the
  // provider boundary before the command client receives the statement.
  if (dialect === "mysql") value = mysqlQuotedIdentifiers(value);
  if (dialect === "postgres") value = value.replace(/\bREAL\b/gi, "DOUBLE PRECISION");
  // Legacy schemas use SQLite's implicit rowid form for a few surrogate keys.
  // Give those keys an explicit provider-native generator before the SQL reaches
  // a remote database. Without this, PostgreSQL rejects an omitted INTEGER PK
  // and MySQL inserts NULL into a non-auto-increment key.
  // A singleton guard such as `CHECK (singleton = 1)` cannot reference a MySQL
  // AUTO_INCREMENT column. Keep that key explicit because callers insert the
  // singleton value themselves.
  if (dialect === "mysql") {
    value = value.replace(/\b(id|singleton)(\s+)INTEGER\s+PRIMARY\s+KEY(?=\s+CHECK\s*\(\s*\1\s*=\s*1\s*\))/gi, "$1$2BIGINT PRIMARY KEY");
  }
  value = value.replace(/\bINTEGER\s+PRIMARY\s+KEY\s+AUTOINCREMENT\b/gi, dialect === "postgres" ? "BIGSERIAL PRIMARY KEY" : "BIGINT AUTO_INCREMENT PRIMARY KEY");
  value = value.replace(/\bINTEGER\s+PRIMARY\s+KEY\b/gi, dialect === "postgres" ? "BIGSERIAL PRIMARY KEY" : "BIGINT AUTO_INCREMENT PRIMARY KEY");
  if (dialect === "mysql") {
    // MySQL cannot index an unbounded TEXT column. Legacy schemas use TEXT for
    // identifiers because SQLite permits it, so narrow only identifier-like
    // columns that participate in keys or indexes. JSON and payload columns
    // remain TEXT and keep their original capacity.
    value = value.replace(/\b(?:id|name|kind|type|station|station_name|epoch|job_id|job_key|run_id|node_id|bean_id|line|port|direction|state|phase|pool|status|scope|subject|value|reason|from_type|to_type|key|request_id|mailbox_request_id|approval_id|deadline|profile_id|commit|legacy_seq|path|digest|idempotency_digest|report_digest|target|at|created_at|updated_at)\s+TEXT\b/gi, (column) => `${column.split(/\s+/)[0]} VARCHAR(128)`);
    value = value.replace(/`(?:id|name|kind|type|station|station_name|epoch|job_id|job_key|run_id|node_id|bean_id|line|port|direction|state|phase|pool|status|scope|subject|value|reason|from_type|to_type|key|request_id|mailbox_request_id|approval_id|deadline|profile_id|commit|legacy_seq|path|digest|idempotency_digest|report_digest|target|at|created_at|updated_at)`\s+TEXT\b/gi, (column) => `${column.replace(/\s+TEXT$/i, " VARCHAR(128)")}`);
    value = value.replace(/\bkey\s+(VARCHAR\(255\)|TEXT)\b/gi, "`key` $1");
    value = value.replace(/\b(SELECT|WHERE|AND|OR|ORDER\s+BY|GROUP\s+BY)\s+key\b/gi, "$1 `key`");
    value = value.replace(/([,(])\s*key\b/gi, "$1 `key`");
    // `trigger` is a reserved word in MySQL but remains an ordinary business
    // column in the legacy schema. Quote column positions while leaving CREATE
    // TRIGGER statements and string literals untouched.
    value = value.replace(/([,(]\s*)trigger\b/gi, "$1`trigger`");
    value = value.replace(/(\bSET\s+)trigger\b/gi, "$1`trigger`");
    value = value.replace(/\b(SELECT|WHERE|AND|OR|ORDER\s+BY|GROUP\s+BY)\s+trigger\b/gi, "$1 `trigger`");
    value = value.replace(/([,(]\s*)by\b/gi, "$1`by`");
    value = value.replace(/\b(SELECT|WHERE|AND|OR|ORDER\s+BY|GROUP\s+BY)\s+by\b/gi, "$1 `by`");
  }
  value = value.replace(/\bAUTOINCREMENT\b/gi, dialect === "postgres" ? "" : "AUTO_INCREMENT");
  if (dialect === "mysql") value = value.replace(/\b(?:TEXT|LONGTEXT)\b(\s+NOT NULL)?\s+DEFAULT\s+('[^']*')/gi, (_match, required = "", defaultValue: string) => `VARCHAR(4096)${required} DEFAULT ${defaultValue}`);
  value = value.replace(/CREATE\s+(?:UNIQUE\s+)?INDEX[^;]*(?:json_valid|CASE\s+WHEN)[^;]*;?/gi, "");
  if (dialect === "mysql") value = value.replace(/CREATE\s+(?:UNIQUE\s+)?INDEX[^;]*\bWHERE\b[^;]*;?/gi, "");
  value = value.replace(/UPDATE\s+[^;]*json_set[^;]*;?/gi, "");
  if (dialect === "mysql") value = value.replace(/(CREATE\s+(?:UNIQUE\s+)?INDEX)\s+IF\s+NOT\s+EXISTS\s+/gi, "$1 ");
  if (dialect === "mysql") value = value.replace(/\bINSERT\s+OR\s+IGNORE\b/gi, "INSERT IGNORE");
  else value = value.replace(/\bINSERT\s+OR\s+IGNORE\b/gi, "INSERT");
  return value;
}

export function stateProviderFor(kind: StateProviderKind, root: string, env: NodeJS.ProcessEnv = process.env): StateProvider {
  if (kind === "sqlite") return new SqliteStateProvider(join(root, "factory.db"));
  return kind === "postgres" ? new PostgresStateProvider(env) : new MysqlStateProvider(env);
}

export type { SqlValue };
