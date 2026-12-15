import { createHash } from "node:crypto";
import { open } from "node:fs/promises";
import { join } from "node:path";
import { BunPostgresStateProvider, type AsyncStateTransaction } from "./storage-bun-sql";
import { resourceObject, resourceSetting, type ExternalResourceAdapter, type ResourceObject, type ResourcePart } from "./external-resource-types";
import { captureNativePostgres, nativePostgresScope, restoreNativePostgres, verifyNativePostgres } from "./postgres-native-resource";

type Table = { name: string; identity: string[]; scopeColumn?: string; scopeValue?: string; redact: string[] };
type Column = { name: string; type: string };
type SnapshotTable = { name: string; columns: Column[]; rows: number; digest: string };
type Sequence = { name: string; value: string; used: boolean };

function identifier(value: unknown): string {
  if (typeof value !== "string" || !/^[A-Za-z_][A-Za-z_0-9]{0,62}$/.test(value)) throw new Error("invalid PostgreSQL resource identifier");
  return '"' + value + '"';
}

function configuredTables(config: ResourceObject): Table[] {
  if (!Array.isArray(config.tables) || !config.tables.length) throw new Error("PostgreSQL resource tables must be registered");
  const names = new Set<string>();
  return config.tables.map((entry: unknown) => {
    const table = resourceObject(entry);
    const name = table?.name;
    const identity = table?.identity;
    const redact = table?.redact ?? [];
    const scoped = table && ("scopeColumn" in table || "scopeValue" in table);
    if (typeof name !== "string" || names.has(name) || name === "mao_archive_receipts" || !Array.isArray(identity)
      || identity.length === 0 || new Set(identity).size !== identity.length || !Array.isArray(redact)
      || (scoped && (typeof table.scopeColumn !== "string" || typeof table.scopeValue !== "string"))) {
      throw new Error("invalid PostgreSQL resource table declaration");
    }
    [name, ...identity, ...redact, ...(scoped ? [table.scopeColumn] : [])].forEach(identifier);
    names.add(name);
    return { name, identity, redact, ...(scoped ? { scopeColumn: String(table.scopeColumn), scopeValue: String(table.scopeValue) } : {}) };
  });
}

function tableName(schema: string, name: string): string {
  return identifier(schema) + "." + identifier(name);
}

async function columnInfo(db: AsyncStateTransaction, schema: string, name: string): Promise<Column[]> {
  const columns = await db.query<Column>(
    "SELECT a.attname AS name, format_type(a.atttypid,a.atttypmod) AS type FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=? AND c.relname=? AND c.relkind IN ('r','p') AND a.attnum>0 AND NOT a.attisdropped AND a.attgenerated='' ORDER BY a.attnum",
    [schema, name],
  );
  if (!columns.length) throw new Error("registered PostgreSQL table is unavailable");
  for (const column of columns) identifier(column.name);
  return Array.from(columns, ({ name, type }) => ({ name, type }));
}

function tableOrder(table: Table, columns: Column[]): string {
  const allowed = new Set(columns.map(({ name }) => name));
  if ([...table.identity, ...(table.scopeColumn ? [table.scopeColumn] : [])].some((name) => !allowed.has(name))) throw new Error("PostgreSQL resource selectors must reference exported columns");
  return table.identity.map(identifier).join(",");
}

type WireRow = Record<string, string | null>;
function wireRow(value: unknown, columns: Column[]): WireRow {
  const row = resourceObject(value);
  if (!row || Object.keys(row).length !== columns.length) throw new Error("invalid PostgreSQL archive row shape");
  return Object.fromEntries(columns.map(({ name }) => {
    const value = row[name];
    if (typeof value !== "string" && value !== null) throw new Error("invalid PostgreSQL archive row value");
    return [name, value];
  }));
}

function selectSql(schema: string, table: Table, columns: Column[], scoped: boolean): string {
  const names = columns.map(({name}) => identifier(name) + "::text AS " + identifier(name)).join(",");
  const where = scoped && table.scopeColumn ? " WHERE " + identifier(table.scopeColumn) + "::text=?" : "";
  // ORDER BY aliases would sort the cast text values. Qualify identity columns
  // so batching and restore verification use the database's native ordering.
  tableOrder(table, columns);
  const identity = table.identity.map((column) => "src." + identifier(column)).join(",");
  return "SELECT " + names + " FROM " + tableName(schema, table.name) + " src" + where + " ORDER BY " + identity + " LIMIT ? OFFSET ?";
}

async function tableRows(
  db: AsyncStateTransaction, schema: string, table: Table, columns: Column[], scoped: boolean,
  handle: (row: WireRow) => Promise<boolean>,
): Promise<number> {
  const sql = selectSql(schema, table, columns, scoped);
  const args = scoped && table.scopeColumn ? [table.scopeValue] : [];
  const batchSize = 128;
  let accepted = 0;
  for (let offset = 0; ; offset += batchSize) {
    const batch = await db.query<WireRow>(sql, [...args, batchSize, offset]);
    for (const row of batch) if (await handle(wireRow(row, columns))) accepted += 1;
    if (batch.length < batchSize) return accepted;
  }
}

async function* lines(path: string): AsyncGenerator<string> {
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let pending = "";
  for await (const block of Bun.file(path).stream() as AsyncIterable<Uint8Array>) {
    pending += decoder.decode(block, { stream: true });
    let start = 0;
    for (let end = pending.indexOf("\n", start); end !== -1; end = pending.indexOf("\n", start)) {
      yield pending.slice(start, end);
      start = end + 1;
    }
    pending = pending.slice(start);
  }
  if (pending + decoder.decode()) throw new Error("PostgreSQL archive row is incomplete");
}

async function sequenceState(db: AsyncStateTransaction, schema: string, configured: unknown): Promise<Sequence[]> {
  if (configured === undefined) return [];
  if (!Array.isArray(configured) || new Set(configured).size !== configured.length) throw new Error("invalid PostgreSQL resource sequences");
  const states: Sequence[] = [];
  for (const name of configured) {
    const nameSql = tableName(schema, String(name));
    const [state] = await db.query<{ value: string; used: boolean }>("SELECT last_value::text AS value,is_called AS used FROM " + nameSql);
    states.push({ name: String(name), value: state.value, used: state.used });
  }
  return states;
}

async function configuration(db: AsyncStateTransaction): Promise<void> {
  // Use the same text representation in the source and destination, including
  // bytea, timestamps and intervals.
  await db.execute("SET LOCAL TimeZone TO 'UTC'");
  await db.execute("SET LOCAL DateStyle TO 'ISO, YMD'");
  await db.execute("SET LOCAL IntervalStyle TO 'postgres'");
  await db.execute("SET LOCAL bytea_output TO 'hex'");
  await db.execute("SET LOCAL extra_float_digits TO 3");
  await db.execute("SET LOCAL search_path TO pg_catalog");
}

function postgresSettings(config: ResourceObject) {
  const schema = String(config.schema ?? "public");
  identifier(schema);
  return {
    schema, tables: configuredTables(config), db: new BunPostgresStateProvider({
      dsn: resourceSetting(config.dsnEnv), max: 1, connectionTimeout: 15,
    }),
  };
}

function versionedManifest(value: unknown): { tables: SnapshotTable[]; sequences: Sequence[] } {
  const manifest = resourceObject(value);
  if (manifest?.format !== "mao.postgresql-resource/1" || !Array.isArray(manifest.tables) || !Array.isArray(manifest.sequences)) throw new Error("invalid PostgreSQL archive manifest");
  const tableNames = new Set<string>();
  for (const table of manifest.tables) {
    identifier(table?.name);
    if (tableNames.has(table.name) || !Array.isArray(table.columns) || !table.columns.length
      || !Number.isSafeInteger(table.rows) || table.rows < 0 || !/^[a-f0-9]{64}$/.test(table.digest)) throw new Error("invalid PostgreSQL archive table manifest");
    for (const column of table.columns) {
      identifier(column?.name);
      if (typeof column.type !== "string") throw new Error("invalid PostgreSQL archive column type");
    }
    tableNames.add(table.name);
  }
  const sequences = new Set<string>();
  for (const sequence of manifest.sequences) {
    identifier(sequence?.name);
    if (sequences.has(sequence.name) || typeof sequence.value !== "string" || !/^-?\d+$/.test(sequence.value) || typeof sequence.used !== "boolean") throw new Error("invalid PostgreSQL archive sequence");
    sequences.add(sequence.name);
  }
  return { tables: manifest.tables, sequences: manifest.sequences };
}

// Use catalog-sourced type names only, and parameterize all archive content.
// PostgreSQL's column input function consumes each value's lossless text.
function insertSql(schema: string, table: string, columns: Column[]): string {
  const names = columns.map(({ name }) => identifier(name)).join(",");
  const placeholders = columns.map(({ type }) => "CAST(CAST(? AS text) AS " + type + ")").join(",");
  return "INSERT INTO " + tableName(schema, table) + " (" + names + ") OVERRIDING SYSTEM VALUE VALUES (" + placeholders + ")";
}

export const postgresResource: ExternalResourceAdapter = {
  version: "1",
  async verifyBinding(config) {
    const native = nativePostgresScope(config);
    if (native) return verifyNativePostgres(config, native);
    const { schema, tables, db } = postgresSettings(config);
    try {
      await db.transaction(async (tx) => {
        await tx.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
        await configuration(tx);
        for (const table of tables) {
          const columns = await columnInfo(tx, schema, table.name);
          const sql = selectSql(schema, table, columns, true);
          await tx.query(sql, [...(table.scopeColumn ? [table.scopeValue] : []), 1, 0]);
        }
        await sequenceState(tx, schema, config.sequences);
      });
    } finally { await db.close(); }
  },
  async capture(config, directory, review, includeSensitive, substitutions) {
    const native = nativePostgresScope(config);
    if (native) return captureNativePostgres(config, native, directory, review, includeSensitive, substitutions);
    const { schema, tables, db } = postgresSettings(config);
    const manifest: SnapshotTable[] = [];
    const parts: ResourcePart[] = [];
    try {
      await db.transaction(async (tx) => {
        await tx.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
        await configuration(tx);
        for (const table of tables) {
          const columns = await columnInfo(tx, schema, table.name);
          const key = table.name + ".ndjson";
          const path = join(directory, key);
          const output = await open(path, "wx");
          const hash = createHash("sha256");
          let omitted = false;
          try {
            const rows = await tableRows(tx, schema, table, columns, true, async (row) => {
              const protectedColumns = new Set([...table.identity, table.scopeColumn]);
              const decision = await review(row, (path, value, operation) => operation === "replace" && typeof value === "string"
                && path.length === 1 && table.redact.includes(path[0]) && !protectedColumns.has(path[0]));
              if (decision === undefined) {
                omitted = true;
                return false;
              }
              const line = JSON.stringify(wireRow(decision, columns)) + "\n";
              const bytes = new TextEncoder().encode(line);
              for (let offset = 0; offset < bytes.length; ) {
                const { bytesWritten } = await output.write(bytes, offset, bytes.length - offset, null);
                if (!bytesWritten) throw new Error("PostgreSQL snapshot write stopped");
                offset += bytesWritten;
              }
              hash.update(line);
              return true;
            });
            if (omitted) throw new Error("PostgreSQL resource has an unreviewed row");
            manifest.push({ name: table.name, rows, digest: hash.digest("hex"), columns });
            parts.push({ key, path });
          } finally { await output.close(); }
        }
        const sequences = await sequenceState(tx, schema, config.sequences);
        const settings = { format: "mao.postgresql-resource/1", tables: manifest, sequences };
        if (await review(settings, () => false) === undefined) throw new Error("PostgreSQL resource has an unreviewed row");
        const path = join(directory, "postgresql.json");
        await Bun.write(path, JSON.stringify(settings, null, 2));
        parts.unshift({ key: "postgresql.json", path });
      });
      return parts;
    } catch (error) {
      if (!includeSensitive && error instanceof Error && error.message === "PostgreSQL resource has an unreviewed row") return undefined;
      throw error;
    } finally { await db.close(); }
  },
  async restore(config, files, restoreKey, substitutions) {
    const native = nativePostgresScope(config);
    if (native) return restoreNativePostgres(config, native, files, restoreKey, substitutions);
    const manifestPath = files.get("postgresql.json");
    if (!manifestPath) throw new Error("PostgreSQL resource manifest missing");
    const manifest = versionedManifest(JSON.parse(await Bun.file(manifestPath).text()));
    const { schema, tables, db } = postgresSettings(config);
    try {
      if (manifest.tables.length !== tables.length || files.size !== tables.length + 1) throw new Error("PostgreSQL archive table scope differs from target");
      const allowedSequences = Array.isArray(config.sequences) ? config.sequences : [];
      if (manifest.sequences.length !== allowedSequences.length || manifest.sequences.some(({ name }) => !allowedSequences.includes(name))) {
        throw new Error("PostgreSQL archive sequence scope differs from target");
      }
      await db.transaction(async (tx) => {
        await configuration(tx);
        await tx.query("SELECT pg_advisory_xact_lock(hashtext(?),hashtext(?))", ["mao_business_archive", schema]);
        const safeTable = tableName(schema, "mao_archive_receipts");
        await tx.execute(`CREATE TABLE IF NOT EXISTS ${safeTable} (restore_key text primary key)`);
        const [receipt] = await tx.query(`SELECT restore_key FROM ${safeTable} LIMIT 1`);
        if (receipt?.restore_key === restoreKey) return;
        if (receipt) throw new Error("PostgreSQL restore destination belongs to another installation");
        await tx.execute("SET CONSTRAINTS ALL DEFERRED");
        for (const [index, table] of tables.entries()) {
          const uploaded = manifest.tables[index];
          const path = files.get(table.name + ".ndjson");
          if (uploaded.name !== table.name || !path) throw new Error("PostgreSQL restore requires the registered table order");
          const columns = await columnInfo(tx, schema, table.name);
          if (JSON.stringify(columns.map(({ name }) => name)) !== JSON.stringify(uploaded.columns.map(({ name }) => name))) {
            throw new Error("PostgreSQL target must provide the application's table schema");
          }
          const safeTable = tableName(schema, table.name);
          const [occupied] = await tx.query(`SELECT 1 FROM ${safeTable} LIMIT 1`);
          if (occupied) throw new Error("PostgreSQL restore destination is not empty");
          const insert = insertSql(schema, table.name, columns);
          for await (const line of lines(path)) {
            const row = wireRow(JSON.parse(line), columns);
            if (table.scopeColumn && row[table.scopeColumn] !== table.scopeValue) throw new Error("PostgreSQL restore row is outside the registered business scope");
            await tx.execute(insert, columns.map(({ name }) => row[name]));
          }
          const hash = createHash("sha256");
          const rows = await tableRows(tx, schema, table, columns, false, async (row) => {
            hash.update(JSON.stringify(row) + "\n");
            return true;
          });
          if (rows !== uploaded.rows || hash.digest("hex") !== uploaded.digest) throw new Error("PostgreSQL restored table does not match snapshot");
        }
        await tx.execute("SET CONSTRAINTS ALL IMMEDIATE");
        for (const sequence of manifest.sequences) {
          // ALTER SEQUENCE RESTART is transactional. nextval returns the
          // archived value for an unused sequence and the next value otherwise.
          const safeTable = tableName(schema, sequence.name);
          const [properties] = await tx.query<{ increment: string }>(
            "SELECT increment_by::text AS increment FROM pg_sequences WHERE schemaname=? AND sequencename=?", [schema, sequence.name],
          );
          if (!properties) throw new Error("registered PostgreSQL sequence unavailable");
          const restart = BigInt(sequence.value) + (sequence.used ? BigInt(properties.increment) : 0n);
          const restartSequence = "ALTER SEQUENCE " + safeTable + " RESTART WITH " + String(restart);
          await tx.execute(restartSequence);
        }
        await tx.execute(`INSERT INTO ${safeTable} (restore_key) VALUES (?)`, [restoreKey]);
      });
    } finally { await db.close(); }
  },
};
