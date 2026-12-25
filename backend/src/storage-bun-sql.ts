import { ProviderError, type ProviderStatus, type StateProviderKind } from "./providers";
import { insertIgnore } from "./sql";

/** The small async boundary needed by Bun.SQL-backed state storage. */
export interface AsyncStateTransaction {
  query<T = Record<string, unknown>>(sql: string, params?: readonly unknown[]): Promise<T[]>;
  execute(sql: string, params?: readonly unknown[]): Promise<{ changes: number; lastInsertRowid?: number }>;
}

/**
 * Async counterpart to StateProvider. It intentionally does not extend
 * StateProvider because the existing repository is synchronous.
 */
export interface AsyncStateProvider {
  /** All SQL providers expose the same Promise-only contract. */
  readonly kind: Extract<StateProviderKind, "sqlite" | "postgres" | "mysql">;
  query<T = Record<string, unknown>>(sql: string, params?: readonly unknown[]): Promise<T[]>;
  execute(sql: string, params?: readonly unknown[]): Promise<{ changes: number; lastInsertRowid?: number }>;
  transaction<T>(work: (transaction: AsyncStateTransaction) => Promise<T> | T): Promise<T>;
  migrate(migrations?: readonly string[]): Promise<number>;
  verify(): Promise<Array<Record<string, string>>>;
  status(): Promise<ProviderStatus>;
  close(): Promise<void>;
}

export interface BunSqlClient {
  unsafe<T = Record<string, unknown>>(sql: string, params?: readonly unknown[]): Promise<T[]>;
  begin<T>(work: (transaction: BunSqlClient) => Promise<T> | T): Promise<T>;
  close(): Promise<void>;
  readonly options?: Record<string, unknown>;
}

export interface BunSqlStateProviderOptions {
  /** A DSN. If omitted, the provider reads its kind-specific environment variable. */
  dsn?: string;
  env?: NodeJS.ProcessEnv;
  /** Bun.SQL pool options. Bun.SQL interprets idle/connection/lifetime values as seconds. */
  max?: number;
  idleTimeout?: number;
  connectionTimeout?: number;
  maxLifetime?: number;
  prepare?: boolean;
  client?: BunSqlClient;
  sqlFactory?: (dsn: string, options: Record<string, unknown>) => BunSqlClient;
}

type SqlResult = Array<Record<string, unknown>> & {
  count?: number;
  changes?: number;
  affectedRows?: number | bigint;
  lastInsertRowid?: number | bigint;
};

function environmentName(kind: AsyncStateProvider["kind"]): "MAO_SQLITE_DSN" | "MAO_POSTGRES_DSN" | "MAO_MYSQL_DSN" {
  if (kind === "sqlite") return "MAO_SQLITE_DSN";
  return kind === "postgres" ? "MAO_POSTGRES_DSN" : "MAO_MYSQL_DSN";
}

function requireDsn(kind: AsyncStateProvider["kind"], options: BunSqlStateProviderOptions): string {
  const name = environmentName(kind);
  const dsn = options.dsn?.trim() || options.env?.[name]?.trim() || process.env[name]?.trim();
  if (!dsn) throw new ProviderError("PROVIDER_UNAVAILABLE", `${kind} provider is not configured`, { reason: `${name} is missing` });
  const expected = kind === "sqlite" ? /^sqlite:\/\//i : kind === "postgres" ? /^(postgres|postgresql):\/\//i : /^mysql:\/\//i;
  if (!expected.test(dsn)) throw new ProviderError("PROVIDER_CONFIG_INVALID", `${kind} DSN is invalid`, { name });
  return dsn;
}

/** Converts the repository's SQLite-compatible ? placeholders to PostgreSQL $n. */
function postgresPlaceholders(sql: string): string {
  let result = "";
  let parameter = 0;
  let quote: string | undefined;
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
        } else quote = undefined;
      }
      continue;
    }
    if ((character === "'" || character === '"' || character === "`") && !quote) {
      quote = character;
      result += character;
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
    if (character === "?") {
      parameter += 1;
      result += `$${parameter}`;
      continue;
    }
    result += character;
  }
  return result;
}

/** Quote MySQL reserved identifiers without touching literals or comments. */
function mysqlIdentifiers(sql: string): string {
  let result = "";
  let quote: string | undefined;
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
        } else quote = undefined;
      }
      continue;
    }
    if (character === '"' && !quote) {
      let end = index + 1;
      while (end < sql.length) {
        if (sql[end] === '"') {
          if (sql[end + 1] === '"') { end += 2; continue; }
          break;
        }
        end += 1;
      }
      const identifier = sql.slice(index + 1, end);
      if (identifier.toLowerCase() === "commit") {
        result += "`commit`";
        index = end;
        continue;
      }
      quote = character;
      result += character;
      continue;
    }
    if ((character === "'" || character === "`") && !quote) {
      quote = character;
      result += character;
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
    if (character === "#") {
      result += character;
      lineComment = true;
      continue;
    }
    const token = sql.slice(index).match(/^[A-Za-z_][A-Za-z0-9_]*/)?.[0];
    if (token) {
      const lower = token.toLowerCase();
      const previousWord = sql.slice(0, index).match(/[A-Za-z_][A-Za-z0-9_]*\s*$/)?.[0].trim().toLowerCase();
      const before = sql[index - 1];
      const after = sql[index + token.length];
      const boundary = !before?.match(/[A-Za-z0-9_$]/) && !after?.match(/[A-Za-z0-9_$]/);
      const createObject = previousWord === "create" || previousWord === "drop" || previousWord === "alter";
      const structuralKey = lower === "key" && ["primary", "unique", "foreign", "duplicate"].includes(previousWord ?? "");
      const orderBy = lower === "by" && (previousWord === "order" || previousWord === "group");
      const reservedColumn = ["trigger", "key", "value", "at", "by"].includes(lower);
      const reservedAlias = ["signal", "grant", "system"].includes(lower)
        && (previousWord === "as" || previousWord === "operator_foreman_signals" || previousWord === "business_systems" || after === ".");
      if (boundary && (reservedAlias || (reservedColumn && !createObject && !structuralKey && !orderBy))) {
        result += `\`${token}\``;
        index += token.length - 1;
        continue;
      }
    }
    result += character;
  }
  return result;
}

function translate(kind: AsyncStateProvider["kind"], sql: string): string {
  const statement = sql.replace(/;\s*$/, "");
  if (kind === "postgres") return postgresPlaceholders(statement);
  return kind === "mysql" ? mysqlIdentifiers(statement) : statement;
}

function resultMetadata(result: unknown): { changes: number; lastInsertRowid?: number } {
  const metadata = result as SqlResult;
  const changes = Number(metadata?.changes ?? metadata?.affectedRows ?? metadata?.count ?? 0);
  const rawLastInsert = metadata?.lastInsertRowid;
  const lastInsertRowid = rawLastInsert === undefined ? undefined : Number(rawLastInsert);
  return { changes: Number.isFinite(changes) ? changes : 0, ...(lastInsertRowid === undefined || !Number.isFinite(lastInsertRowid) ? {} : { lastInsertRowid }) };
}

function providerError(kind: string, error: unknown): ProviderError {
  if (error instanceof ProviderError) return error;
  const reason = error instanceof Error ? error.message : String(error);
  const safeReason = reason
    .replace(/\b(postgres(?:ql)?|mysql):\/\/[^@\s]+@/gi, "$1://[REDACTED]@")
    .replace(/\b(password|pwd|token|secret|api[_-]?key)\s*[:=]\s*[^\s,;]+/gi, (match) => `${match.split(/[:=]/, 1)[0]}=[REDACTED]`)
    .replace(/\bBearer\s+[^\s,;]+/gi, "Bearer [REDACTED]")
    .replace(/'(?:''|[^'])*'/g, "'[REDACTED]'");
  return new ProviderError("PROVIDER_UNAVAILABLE", `${kind} provider operation failed`, { reason: safeReason.slice(0, 240) });
}

class TransactionCallbackError extends Error {
  constructor(readonly original: unknown) { super("transaction callback failed", { cause: original }); }
}

class TransactionClientError extends Error {
  constructor(readonly original: unknown) { super("transaction client operation failed", { cause: original }); }
}

/**
 * Bun.SQL-backed SQL provider. Bun.SQL owns a persistent pool (or SQLite
 * connection) and automatically reuses it between calls. Every operation is
 * Promise-based, so callers cannot accidentally perform blocking SQL.
 */
export class BunSqlStateProvider implements AsyncStateProvider {
  readonly database = undefined;
  readonly kind: AsyncStateProvider["kind"];
  private readonly dsnValue: string;
  private readonly client: BunSqlClient;
  private transactionTail: Promise<void> = Promise.resolve();
  private closed = false;

  constructor(kind: AsyncStateProvider["kind"], options: BunSqlStateProviderOptions = {}) {
    this.kind = kind;
    this.dsnValue = requireDsn(kind, options);
    const sqlOptions: Record<string, unknown> = {};
    for (const name of ["max", "idleTimeout", "connectionTimeout", "maxLifetime", "prepare"] as const) {
      const value = options[name];
      if (value !== undefined) sqlOptions[name] = value;
    }
    this.client = options.client ?? options.sqlFactory?.(this.dsnValue, sqlOptions) ?? new Bun.SQL(this.dsnValue, sqlOptions) as unknown as BunSqlClient;
  }

  private ensureOpen(): void {
    if (this.closed) throw new ProviderError("PROVIDER_UNAVAILABLE", `${this.kind} provider is closed`, { reason: "closed" });
  }

  // Native busy_timeout blocks the Bun thread, including a writer on
  // another local connection. Yield instead. Never retry a transaction
  // callback, a multi-statement batch or an upgrade of an existing read.
  private async statement<T>(client: BunSqlClient, sql: string, params: readonly unknown[], first = true): Promise<T[]> {
    const query = translate(this.kind, sql);
    if (!first || this.kind !== "sqlite" || query.includes(";")) return client.unsafe<T>(query, params);
    for (let attempt = 0; ; attempt++) {
      try { return await client.unsafe<T>(query, params); }
      catch (error) {
        if (attempt >= 12 || (error as { code?: string })?.code !== "SQLITE_BUSY") throw error;
        await new Promise(resolve => setTimeout(resolve, Math.min(10 * 2 ** attempt, 100)));
      }
    }
  }

  async query<T = Record<string, unknown>>(sql: string, params: readonly unknown[] = []): Promise<T[]> {
    this.ensureOpen();
    try { return await this.statement<T>(this.client, sql, params); }
    catch (error) { throw providerError(this.kind, error); }
  }

  async execute(sql: string, params: readonly unknown[] = []): Promise<{ changes: number; lastInsertRowid?: number }> {
    this.ensureOpen();
    try { return resultMetadata(await this.statement(this.client, sql, params)); }
    catch (error) { throw providerError(this.kind, error); }
  }

  async transaction<T>(work: (transaction: AsyncStateTransaction) => Promise<T> | T): Promise<T> {
    this.ensureOpen();
    let release!: () => void;
    const previous = this.transactionTail;
    this.transactionTail = new Promise<void>((resolve) => { release = resolve; });
    await previous;
    try {
      this.ensureOpen();
      return await this.client.begin(async (client) => {
        let statements = 0;
        try {
          return await work({
            query: async <R = Record<string, unknown>>(sql: string, params: readonly unknown[] = []) => {
              try { return await this.statement<R>(client, sql, params, statements++ === 0); }
              catch (error) { throw new TransactionClientError(error); }
            },
            execute: async (sql: string, params: readonly unknown[] = []) => {
              try { return resultMetadata(await this.statement(client, sql, params, statements++ === 0)); }
              catch (error) { throw new TransactionClientError(error); }
            },
          });
        } catch (error) {
          throw new TransactionCallbackError(error);
        }
      });
    } catch (error) {
      if (error instanceof TransactionCallbackError) {
        if (error.original instanceof TransactionClientError) throw providerError(this.kind, error.original.original);
        throw error.original;
      }
      // Domain repositories use FactoryError for expected state conflicts.
      // Keep that error intact so async callers receive the domain code instead
      // of a generic provider failure.
      if (error instanceof ProviderError || (error instanceof Error && error.name === "FactoryError")) throw error;
      throw providerError(this.kind, error);
    }
    finally { release(); }
  }

  async migrate(migrations: readonly string[] = []): Promise<number> {
    this.ensureOpen();
    if (migrations.length === 0) {
      await this.execute("SELECT 1");
      return 0;
    }
    await this.execute("CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY)");
    const applied = new Set((await this.query<{ version: number }>("SELECT version FROM schema_migrations")).map((row) => Number(row.version)).filter(Number.isFinite));
    await this.transaction(async (transaction) => {
      for (const [index, migration] of migrations.entries()) {
        const version = index + 1;
        if (applied.has(version)) continue;
        await transaction.execute(migration);
        await transaction.execute(insertIgnore(this.kind, "schema_migrations", ["version"], ["version"]), [version]);
      }
    });
    return migrations.length;
  }

  async verify(): Promise<Array<Record<string, string>>> {
    try {
      await this.query("SELECT 1");
      return [];
    } catch (error) {
      const wrapped = providerError(this.kind, error);
      return [{ kind: "provider_unavailable", reason: wrapped.message }];
    }
  }

  async status(): Promise<ProviderStatus> {
    if (this.closed) return { kind: this.kind, mode: "production", available: false, code: "PROVIDER_UNAVAILABLE", reason: "closed" };
    try {
      await this.query("SELECT 1");
      return { kind: this.kind, mode: "production", available: true };
    } catch (error) {
      const wrapped = providerError(this.kind, error);
      return { kind: this.kind, mode: "production", available: false, code: wrapped.code, reason: wrapped.message };
    }
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    await this.transactionTail;
    try { await this.client.close(); }
    catch (error) { throw providerError(this.kind, error); }
  }
}

export class BunPostgresStateProvider extends BunSqlStateProvider {
  constructor(options: BunSqlStateProviderOptions = {}) { super("postgres", options); }
}

export class BunMysqlStateProvider extends BunSqlStateProvider {
  constructor(options: BunSqlStateProviderOptions = {}) { super("mysql", options); }
}

/** Promise-only SQLite provider backed by Bun.SQL. */
export class BunSqliteStateProvider extends BunSqlStateProvider {
  constructor(options: BunSqlStateProviderOptions = {}) {
    const dsn = options.dsn ?? options.env?.MAO_SQLITE_DSN ?? process.env.MAO_SQLITE_DSN
      ?? `sqlite://${options.env?.BUSINESS_DB_PATH ?? process.env.BUSINESS_DB_PATH ?? options.env?.FACTORY_DB_PATH ?? process.env.FACTORY_DB_PATH ?? ".factory/factory.db"}`;
    super("sqlite", { ...options, dsn });
  }
}

export interface AsyncSecretProvider {
  readonly kind: "local" | "openbao";
  put(ref: string, value: string): Promise<void>;
  get(ref: string): Promise<string | undefined>;
  has(ref: string): Promise<boolean>;
  delete(ref: string): Promise<boolean>;
  status(): Promise<ProviderStatus> | ProviderStatus;
}

