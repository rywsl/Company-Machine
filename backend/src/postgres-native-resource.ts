import { open } from "node:fs/promises";
import { join } from "node:path";
import { inspectPortableFile } from "./business-package";
import { resourceObject, resourceSetting, type ResourceObject, type ResourcePart, type ReviewRecord } from "./external-resource-types";
import { BunPostgresStateProvider } from "./storage-bun-sql";

type Scope = "native-database" | "native-schema";
type ToolProcess = { stdout: ReadableStream<Uint8Array>; exited: Promise<number>; kill(): void };

export function nativePostgresScope(config: ResourceObject): Scope | undefined {
  if (config.mode === undefined || config.mode === "rows") return;
  if (config.mode === "native-database" || config.mode === "native-schema") return config.mode;
  throw new Error("invalid PostgreSQL business resource mode");
}

function nativeSettings(config: ResourceObject, scope: Scope) {
  const dsn = resourceSetting(config.dsnEnv);
  const url = new URL(dsn);
  if (!["postgres:", "postgresql:"].includes(url.protocol) || !url.hostname || !url.pathname.slice(1) || url.hash) {
    throw new Error("invalid PostgreSQL native resource connection");
  }
  const sslmode = url.searchParams.get("sslmode") ?? "prefer";
  if ([...url.searchParams.keys()].some((key) => key !== "sslmode") || !["disable", "allow", "prefer", "require", "verify-ca", "verify-full"].includes(sslmode)) {
    throw new Error("invalid PostgreSQL native resource connection options");
  }
  const schema = scope === "native-schema" ? config.schema : undefined;
  if (scope === "native-schema" && (typeof schema !== "string" || !/^[A-Za-z_][A-Za-z0-9_]{0,62}$/.test(schema)
    || schema === "public" || schema === "information_schema" || schema.startsWith("pg_"))) {
    throw new Error("native PostgreSQL schema scope must be a dedicated named schema");
  }
  const db = new BunPostgresStateProvider({ dsn, max: 1, connectionTimeout: 15 });
  return {
    db, schema: typeof schema === "string" ? schema : undefined,
    env: {
      ...process.env, PGHOST: url.hostname, PGPORT: url.port || "5432", PGDATABASE: decodeURIComponent(url.pathname.slice(1)),
      PGUSER: decodeURIComponent(url.username), PGPASSWORD: decodeURIComponent(url.password), PGSSLMODE: sslmode,
      PGOPTIONS: undefined, PGSERVICE: undefined, PGSERVICEFILE: undefined,
    },
  };
}

function command(value: unknown, fallback: string): string[] {
  if (value === undefined) return [fallback];
  if (!Array.isArray(value) || !value.length || value.some((arg) => typeof arg !== "string" || !arg.length || arg.includes("\0"))) {
    throw new Error("invalid PostgreSQL native resource command");
  }
  return value;
}

function run(argv: string[], options: { env: NodeJS.ProcessEnv; stdin?: Blob }): ToolProcess {
  const spawn = Bun.spawn as unknown as (argv: string[], options: {
    env: NodeJS.ProcessEnv; stdin?: Blob; stdout: "pipe"; stderr: "ignore";
  }) => ToolProcess;
  return spawn(argv, { ...options, stdout: "pipe", stderr: "ignore" });
}

async function copyOutput(child: ToolProcess, path: string): Promise<void> {
  const file = await open(path, "wx");
  const reader = child.stdout.getReader();
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      for (let offset = 0; offset < chunk.value.length; ) {
        const { bytesWritten } = await file.write(chunk.value, offset, chunk.value.length - offset, null);
        if (!bytesWritten) throw new Error("PostgreSQL native dump write stopped");
        offset += bytesWritten;
      }
    }
    if (await child.exited !== 0) throw new Error("pg_dump did not finish successfully");
  } catch (error) {
    child.kill();
    await child.exited.catch(() => undefined);
    throw error;
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
    await file.close();
  }
}

const statisticsSql = "SELECT n.nspname||'.'||c.relname||':'||c.relkind::text AS entry FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE c.relkind IN ('r','p','S','v','m','f') AND n.nspname NOT IN ('pg_catalog','information_schema','mao_archive_control') AND n.nspname NOT LIKE 'pg_%' AND (?::text IS NULL OR n.nspname=?) ORDER BY 1";

export async function captureNativePostgres(
  config: ResourceObject, scope: Scope, stage: string, review: ReviewRecord, includeSensitive: boolean,
): Promise<ResourcePart[] | undefined> {
  // Client tools can include stored executable definitions and bytea values.
  // Only the explicit original-data path may capture a native dump.
  if (!includeSensitive) return;
  const { db, env, schema } = nativeSettings(config, scope);
  try {
    const catalog = await db.query<{ entry: string }>(statisticsSql, [schema ?? null, schema ?? null]);
    const entries = catalog.map(({ entry }) => entry);
    const manifest = { format: "mao.postgresql-native/1", scope, schema: schema ?? null, entries };
    if (await review(manifest, () => false) === undefined) return;
    const args = command(config.dumpCommand, "pg_dump");
    const path = join(stage, "postgresql.dump");
    await copyOutput(run([...args, "--format=custom", "--no-owner", "--no-acl", "--no-tablespaces", "--no-security-labels", "--exclude-schema=mao_archive_control",
      ...(schema ? ["--schema=" + schema] : [])], { env }), path);
    const description = join(stage, "postgresql-native.json");
    await Bun.write(description, JSON.stringify(manifest, null, 2));
    return [{ key: "postgresql-native.json", path: description }, { key: "postgresql.dump", path }];
  } finally { await db.close(); }
}

export async function restoreNativePostgres(
  config: ResourceObject, scope: Scope, files: ReadonlyMap<string, string>, restoreKey: string,
): Promise<void> {
  const path = files.get("postgresql.dump");
  const description = files.get("postgresql-native.json");
  if (!path || !description || files.size !== 2) throw new Error("PostgreSQL native archive files are incomplete");
  const actual = await inspectPortableFile(path);
  // A native custom dump contains executable DDL. Authenticate the original
  // dump separately from the untrusted archive before handing it to pg_restore.
  if (config.trustedDumpDigest !== actual.digest) throw new Error("PostgreSQL native archive trust binding is missing");
  const { db, env, schema } = nativeSettings(config, scope);
  try {
    const manifest = resourceObject(JSON.parse(await Bun.file(description).text()));
    if (manifest?.format !== "mao.postgresql-native/1" || manifest.scope !== scope || manifest.schema !== (schema ?? null)
      || !Array.isArray(manifest.entries) || !manifest.entries.every((entry) => typeof entry === "string")) throw new Error("PostgreSQL native archive scope differs from target");
    await db.transaction(async (tx) => {
      const lock = schema ?? "database";
      await tx.query("SELECT pg_advisory_xact_lock(hashtext(?),hashtext(?))", ["mao_postgres_native", lock]);
      await tx.execute("CREATE SCHEMA IF NOT EXISTS mao_archive_control");
      await tx.execute("CREATE TABLE IF NOT EXISTS mao_archive_control.native_restores(scope text primary key, restore_key text not null)");
      const [receipt] = await tx.query("SELECT restore_key FROM mao_archive_control.native_restores WHERE scope=?", [lock]);
      if (receipt?.restore_key === restoreKey) return;
      if (receipt) throw new Error("PostgreSQL native target belongs to another installation");
      if ((await tx.query(statisticsSql, [schema ?? null, schema ?? null])).length) throw new Error("PostgreSQL native target must be empty");
      const args = command(config.restoreCommand, "pg_restore");
      const task = run([...args, "--dbname=" + env.PGDATABASE, "--single-transaction", "--exit-on-error", "--no-owner", "--no-acl", "--no-tablespaces",
      ], { env, stdin: Bun.file(path) });
      if (await task.exited !== 0) throw new Error("pg_restore did not finish successfully");
      const catalog = await tx.query<{ entry: string }>(statisticsSql, [schema ?? null, schema ?? null]);
      if (JSON.stringify(catalog.map(({ entry }) => entry)) !== JSON.stringify(manifest.entries)) throw new Error("restored PostgreSQL catalog does not match the native snapshot");
      await tx.execute("INSERT INTO mao_archive_control.native_restores(scope,restore_key) VALUES (?,?)", [lock, restoreKey]);
    });
  } finally { await db.close(); }
}

export async function verifyNativePostgres(config: ResourceObject, scope: Scope): Promise<void> {
  const { db, schema } = nativeSettings(config, scope);
  try {
    if (!(await db.query(statisticsSql, [schema ?? null, schema ?? null])).length) throw new Error("registered PostgreSQL resource has no tables");
  } finally { await db.close(); }
}
