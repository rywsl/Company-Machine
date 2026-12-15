import { createHmac, timingSafeEqual } from "node:crypto";
import { open, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Substitution } from "./archive-linked-credentials";
import { inspectPortableFile } from "./business-package";
import { inlineResourceConnection, resourceObject, resourceSetting, type ResourceObject, type ResourcePart, type ReviewRecord } from "./external-resource-types";
import { BunPostgresStateProvider } from "./storage-bun-sql";
import { canonicalJson } from "./legacy/foundation";
import { nativePostgresCredentialCommitment, readNativePostgresCredentialCommitment, rewriteNativePostgresTar } from "./postgres-tar-credentials";

type Scope = "native-database" | "native-schema";
type ToolProcess = { stdout: ReadableStream<Uint8Array>; exited: Promise<number>; kill(): void };
type NativeManifest = {
  format: "mao.postgresql-native/1"; scope: Scope; schema: string | null; entries: string[];
  credentialPlaceholders?: string[];
};

export class MissingNativePostgresCredentials extends Error {
  constructor() { super("PostgreSQL native archive credentials must be configured before restore"); }
}

export function resolveNativePostgresCredentials(manifest: NativeManifest, substitutions: readonly Substitution[]): Substitution[] {
  const available = new Map(substitutions.map(item => [item.from, item]));
  return (manifest.credentialPlaceholders ?? []).map(placeholder => {
    const item = available.get(placeholder);
    if (!item) throw new MissingNativePostgresCredentials();
    return item;
  });
}

export function nativePostgresScope(config: ResourceObject): Scope | undefined {
  if (config.mode === undefined || config.mode === "rows") return;
  if (config.mode === "native-database" || config.mode === "native-schema") return config.mode;
  throw new Error("invalid PostgreSQL business resource mode");
}

function nativeSettings(config: ResourceObject, scope: Scope) {
  const dsn = inlineResourceConnection(config)?.dsn ?? resourceSetting(config.dsnEnv);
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

function sign(manifest: NativeManifest, dumpDigest: string, signingKey: string): string {
  const key = Buffer.from(signingKey, "base64");
  if (key.length < 32) throw new Error("PostgreSQL native archive signing key must be at least 32 bytes");
  return createHmac("sha256", key).update(canonicalJson({ manifest, dumpDigest })).digest("hex");
}

function nativeSigningKey(config: ResourceObject): string | undefined {
  return inlineResourceConnection(config)?.signingKey ?? (config.signingKeyEnv === undefined ? undefined : resourceSetting(config.signingKeyEnv));
}

export async function captureNativePostgres(
  config: ResourceObject, scope: Scope, stage: string, review: ReviewRecord, includeSensitive: boolean,
  substitutions: readonly Substitution[] = [],
): Promise<ResourcePart[] | undefined> {
  // Client tools can include stored executable definitions and bytea values.
  // Only the explicit original-data path may capture a native dump.
  if (!includeSensitive) return;
  const { db, env, schema } = nativeSettings(config, scope);
  try {
    const catalog = await db.query<{ entry: string }>(statisticsSql, [schema ?? null, schema ?? null]);
    const entries = catalog.map(({ entry }) => entry);
    const manifest: NativeManifest = { format: "mao.postgresql-native/1", scope, schema: schema ?? null, entries };
    if (substitutions.some(item => entries.some(entry => entry.includes(item.from)) || schema?.includes(item.from))) {
      throw new Error("a vault credential appears in a PostgreSQL catalog name");
    }
    if (await review(manifest, () => false) === undefined) return;
    const args = command(config.dumpCommand, "pg_dump");
    const path = join(stage, "postgresql.dump");
    const original = substitutions.length ? join(stage, ".postgresql-original.dump") : path;
    await copyOutput(run([...args, substitutions.length ? "--format=tar" : "--format=custom",
      ...(substitutions.length ? ["--encoding=UTF8"] : []),
      "--no-owner", "--no-acl", "--no-tablespaces", "--no-security-labels", "--exclude-schema=mao_archive_control",
      ...(schema ? ["--schema=" + schema] : [])], { env }), original);
    if (substitutions.length) {
      const matched = await rewriteNativePostgresTar(original, path, substitutions, true);
      await unlink(original);
      if (matched.length) manifest.credentialPlaceholders = matched;
    }
    const description = join(stage, "postgresql-native.json");
    const signingKey = nativeSigningKey(config);
    const signature = signingKey && sign(manifest, (await inspectPortableFile(path)).digest, signingKey);
    await Bun.write(description, JSON.stringify({ ...manifest, ...(signature ? { signature } : {}) }, null, 2));
    return [{ key: "postgresql-native.json", path: description }, { key: "postgresql.dump", path }];
  } finally { await db.close(); }
}

export async function verifyNativePostgresArchive(
  config: ResourceObject, scope: Scope, files: ReadonlyMap<string, string>, checkedDigest?: string,
): Promise<NativeManifest> {
  const path = files.get("postgresql.dump");
  const description = files.get("postgresql-native.json");
  if (!path || !description || files.size !== 2) throw new Error("PostgreSQL native archive files are incomplete");
  const actual = checkedDigest ?? (await inspectPortableFile(path)).digest;
  const schema = scope === "native-schema" && typeof config.schema === "string" ? config.schema : null;
  const raw = resourceObject(JSON.parse(await Bun.file(description).text()));
  if (raw?.format !== "mao.postgresql-native/1" || raw.scope !== scope || raw.schema !== schema
    || !Array.isArray(raw.entries) || !raw.entries.every((entry) => typeof entry === "string")) throw new Error("PostgreSQL native archive scope differs from target");
  const placeholders = raw.credentialPlaceholders;
  if (placeholders !== undefined && (!Array.isArray(placeholders) || !placeholders.length
    || placeholders.some(value => typeof value !== "string" || !value || value.includes("\0"))
    || new Set(placeholders).size !== placeholders.length)) throw new Error("invalid PostgreSQL native archive credential placeholders");
  const manifest: NativeManifest = { format: raw.format, scope, schema, entries: raw.entries, ...(placeholders && { credentialPlaceholders: placeholders }) };
  // Native archives contain executable DDL and require a local trust pin or authenticated receipt.
  const signingKey = nativeSigningKey(config);
  const authorized = config.trustedDumpDigest === actual || (
    signingKey !== undefined && typeof raw.signature === "string" && /^[a-f0-9]{64}$/.test(raw.signature)
    && timingSafeEqual(Buffer.from(raw.signature, "hex"), Buffer.from(sign(manifest, actual, signingKey), "hex"))
  );
  if (!authorized) throw new Error("PostgreSQL native archive trust binding is missing");
  const commitment = await readNativePostgresCredentialCommitment(path);
  if (commitment !== (placeholders && nativePostgresCredentialCommitment(placeholders))) {
    throw new Error("PostgreSQL native archive credential binding does not match its dump");
  }
  return manifest;
}

export async function restoreNativePostgres(
  config: ResourceObject, scope: Scope, files: ReadonlyMap<string, string>, restoreKey: string,
  substitutions: readonly Substitution[] = [],
): Promise<void> {
  const manifest = await verifyNativePostgresArchive(config, scope, files);
  const required = resolveNativePostgresCredentials(manifest, substitutions);
  const original = files.get("postgresql.dump")!;
  const path = required.length ? join(dirname(original), ".postgresql-credentials.dump") : original;
  const { db, env, schema } = nativeSettings(config, scope);
  try {
    if (required.length) {
      const matched = new Set<string>();
      await rewriteNativePostgresTar(original, path, required.map(item => ({ ...item, onMatch() { matched.add(item.from); item.onMatch?.(); } })));
      if (matched.size !== required.length) throw new Error("PostgreSQL native archive credential placeholders do not match its COPY data");
    }
    const lock = schema ?? "database";
    const scopeArgs = [schema ?? null, schema ?? null];
    const keyArgs = [lock, restoreKey];
    await db.transaction(async (tx) => {
      await tx.query("SELECT pg_advisory_xact_lock(hashtext(?),hashtext(?))", ["mao_postgres_native", lock]);
      await tx.execute("CREATE SCHEMA IF NOT EXISTS mao_archive_control");
      await tx.execute("CREATE TABLE IF NOT EXISTS mao_archive_control.native_restores(scope text primary key, restore_key text not null, state text not null)");
      await tx.execute("ALTER TABLE mao_archive_control.native_restores ADD COLUMN IF NOT EXISTS state text NOT NULL DEFAULT 'complete'");
      const [receipt] = await tx.query("SELECT restore_key FROM mao_archive_control.native_restores WHERE scope=?", [lock]);
      if (receipt?.restore_key === restoreKey) return;
      if (receipt) throw new Error("PostgreSQL native target belongs to another installation");
      if ((await tx.query(statisticsSql, scopeArgs)).length) throw new Error("PostgreSQL native target must be empty");
      await tx.execute("INSERT INTO mao_archive_control.native_restores(scope,restore_key,state) VALUES (?,?,'prepared')", keyArgs);
    });
    await db.transaction(async (tx) => {
      await tx.query("SELECT pg_advisory_xact_lock(hashtext(?),hashtext(?))", ["mao_postgres_native", lock]);
      const [receipt] = await tx.query("SELECT restore_key,state FROM mao_archive_control.native_restores WHERE scope=?", [lock]);
      if (receipt?.restore_key !== restoreKey) throw new Error("PostgreSQL native restore reservation lost");
      if (receipt.state === "complete") return;
      const existing = await tx.query<{ entry: string }>(statisticsSql, scopeArgs);
      // pg_restore commits the dump in one transaction. A populated catalog
      // in this exclusively reserved target can also be the result of an
      // interrupted caller after pg_restore committed, before the receipt.
      if (!existing.length) {
        const args = command(config.restoreCommand, "pg_restore");
        const task = run([...args, "--dbname=" + env.PGDATABASE, "--single-transaction", "--exit-on-error", "--no-owner", "--no-acl", "--no-tablespaces"],
          { env, stdin: Bun.file(path) });
        if (await task.exited !== 0) throw new Error("pg_restore did not finish successfully");
      }
      const catalog = await tx.query<{ entry: string }>(statisticsSql, scopeArgs);
      if (JSON.stringify(catalog.map(({ entry }) => entry)) !== JSON.stringify(manifest.entries)) throw new Error("restored PostgreSQL catalog does not match the native snapshot");
      await tx.execute("UPDATE mao_archive_control.native_restores SET state='complete' WHERE scope=? AND restore_key=?", keyArgs);
    });
  } finally {
    try { await db.close(); }
    finally { if (required.length) await unlink(path).catch(() => undefined); }
  }
}

export async function verifyNativePostgres(config: ResourceObject, scope: Scope): Promise<void> {
  const { db, schema } = nativeSettings(config, scope);
  try {
    if (!(await db.query(statisticsSql, [schema ?? null, schema ?? null])).length) throw new Error("registered PostgreSQL resource has no tables");
  } finally { await db.close(); }
}
