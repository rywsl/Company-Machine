import { assertIdentifier } from "./sql";

export interface StateStatement<T = any> {
  all(...params: any[]): T[];
  get(...params: any[]): T | null;
  run(...params: any[]): { changes?: number; lastInsertRowid?: number | bigint };
}

export interface StateTransaction<T = any> {
  (): T;
  immediate(): T;
}

/** Synchronous database surface used by the existing business repository. */
export interface StateDatabase {
  readonly dialect?: "sqlite" | "postgres" | "mysql";
  exec(sql: string): void;
  query<T = any>(sql: string): StateStatement<T>;
  transaction<T>(work: () => T): StateTransaction<T>;
  close(force?: boolean): void;
}

/** Promise-based repository surface for Bun.SQL-backed state providers. */
export interface AsyncStateStatement<T = any> {
  all(...params: any[]): Promise<T[]>;
  get(...params: any[]): Promise<T | null>;
  run(...params: any[]): Promise<{ changes?: number; lastInsertRowid?: number }>;
}

export interface AsyncStateDatabase {
  readonly dialect?: "sqlite" | "postgres" | "mysql";
  exec(sql: string): Promise<void>;
  query<T = any>(sql: string): AsyncStateStatement<T>;
  transaction<T>(work: (database: AsyncStateDatabase) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

/** Provider-owned schema introspection for Promise-only repositories. */
export async function asyncTableColumns(database: Pick<AsyncStateDatabase, "dialect" | "query">, table: string): Promise<Set<string>> {
  const safeTable = assertIdentifier(table, "table");
  const rows = database.dialect === "postgres"
    ? await database.query<{ name: string }>("SELECT column_name AS name FROM information_schema.columns WHERE table_schema=current_schema() AND table_name=? ORDER BY ordinal_position").all(safeTable)
    : database.dialect === "mysql"
      ? await database.query<{ name: string }>("SELECT COLUMN_NAME AS name FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=? ORDER BY ORDINAL_POSITION").all(safeTable)
      : await database.query<{ name: string }>(`PRAGMA table_info(${safeTable})`).all();
  return new Set(rows.map(({ name }) => name));
}

type AsyncQuery = <T = Record<string, unknown>>(sql: string, params?: readonly unknown[]) => Promise<T[]>;
type AsyncExecute = (sql: string, params?: readonly unknown[]) => Promise<{ changes: number; lastInsertRowid?: number }>;

class AsyncProviderStatement<T> implements AsyncStateStatement<T> {
  constructor(private readonly query: AsyncQuery, private readonly execute: AsyncExecute, private readonly sql: string) {}
  all(...params: any[]): Promise<T[]> { return this.query<T>(this.sql, params); }
  async get(...params: any[]): Promise<T | null> { return (await this.query<T>(this.sql, params))[0] ?? null; }
  run(...params: any[]): Promise<{ changes?: number; lastInsertRowid?: number }> { return this.execute(this.sql, params); }
}

/**
 * Adapts an AsyncStateProvider to a repository-shaped async database. The
 * adapter deliberately exposes no synchronous escape hatch, so callers cannot
 * accidentally put Promise-backed providers behind the legacy SqliteStore.
 */
export class AsyncProviderStateDatabase implements AsyncStateDatabase {
  readonly dialect: "sqlite" | "postgres" | "mysql";
  constructor(
    private readonly queryProvider: AsyncQuery,
    private readonly executeProvider: AsyncExecute,
    private readonly transactionProvider: <T>(work: (database: AsyncStateDatabase) => Promise<T>) => Promise<T>,
    private readonly closeProvider: () => Promise<void>,
    dialect: "sqlite" | "postgres" | "mysql" = "sqlite",
  ) { this.dialect = dialect; }

  static from(provider: {
    kind: "sqlite" | "postgres" | "mysql";
    query: AsyncQuery;
    execute: AsyncExecute;
    transaction<T>(work: (transaction: { query: AsyncQuery; execute: AsyncExecute }) => Promise<T> | T): Promise<T>;
    close(): Promise<void>;
  }): AsyncProviderStateDatabase {
    return new AsyncProviderStateDatabase(
      provider.query.bind(provider),
      provider.execute.bind(provider),
      (work) => provider.transaction((transaction) => {
        // Repository methods can compose transactional helpers. The provider
        // already owns the physical transaction, so a nested boundary must
        // reuse that transaction instead of opening a second one or failing
        // after earlier statements have been queued.
        let transactionDatabase!: AsyncProviderStateDatabase;
        transactionDatabase = new AsyncProviderStateDatabase(
          transaction.query.bind(transaction),
          transaction.execute.bind(transaction),
          async (nestedWork) => nestedWork(transactionDatabase),
          async () => {},
          provider.kind,
        );
        return work(transactionDatabase);
      }),
      provider.close.bind(provider),
      provider.kind,
    );
  }

  exec(sql: string): Promise<void> { return this.executeProvider(sql).then(() => undefined); }
  query<T = any>(sql: string): AsyncStateStatement<T> { return new AsyncProviderStatement<T>(this.queryProvider, this.executeProvider, sql); }
  transaction<T>(work: (database: AsyncStateDatabase) => Promise<T>): Promise<T> { return this.transactionProvider(work); }
  close(): Promise<void> { return this.closeProvider(); }
}

import type { StateProvider } from "./providers";

class ProviderStatement<T> implements StateStatement<T> {
  constructor(private readonly provider: StateProvider, private readonly sql: string) {}
  all(...params: any[]): T[] { return this.provider.query<T>(this.sql, params); }
  get(...params: any[]): T | null { return this.provider.query<T>(this.sql, params)[0] ?? null; }
  run(...params: any[]): { changes?: number; lastInsertRowid?: number | bigint } { return this.provider.execute(this.sql, params); }
}

/** Adapts a synchronous StateProvider to the database surface used by the repository. */
export class ProviderStateDatabase implements StateDatabase {
  private transactionDepth = 0;
  constructor(readonly provider: StateProvider) {}
  /** Read the provider kind lazily because CLI provider subclasses assign it after super(). */
  get dialect(): "sqlite" | "postgres" | "mysql" { return this.provider.kind; }
  exec(sql: string): void { this.provider.execute(sql); }
  query<T = any>(sql: string): StateStatement<T> { return new ProviderStatement<T>(this.provider, sql); }
  transaction<T>(work: () => T): StateTransaction<T> {
    let ran = false;
    let value: T;
    const run = () => {
      if (!ran) {
        if (this.transactionDepth > 0) {
          value = work();
        } else {
          this.transactionDepth += 1;
          try { value = this.provider.transaction(work); }
          finally { this.transactionDepth -= 1; }
        }
        ran = true;
      }
      return value;
    };
    return Object.assign(run, { immediate: run });
  }
  close(): void { this.provider.close(); }
}
