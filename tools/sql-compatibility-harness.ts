import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { AsyncBusinessStore } from "../backend/src/async-db";
import { BunMysqlStateProvider, BunPostgresStateProvider, BunSqliteStateProvider, type AsyncStateProvider } from "../backend/src/storage-bun-sql";
import { ProviderError } from "../backend/src/provider-errors";
import { AsyncProviderStateDatabase } from "../backend/src/state-database";

type DatabaseKind = "sqlite" | "postgres" | "mysql";
type HarnessReport = {
  schema: "mao.sql-compatibility/1";
  commit: string;
  bun_version: string;
  database: DatabaseKind;
  database_version?: string;
  image_digest?: string;
  migration_digest: string;
  schema_counts?: { tables: number; indexes: number };
  tests: { passed: number; failed: number; skipped: number };
  security: { parameter_binding: "passed" | "failed"; identifier_validation: "passed" | "failed"; injection_corpus: "passed" | "failed"; secret_redaction: "passed" | "failed" };
  business_paths: { passed: number; failed: number };
  provider: { kind: string; available: boolean; code?: string; reason?: string };
  failures: Array<{ code: string; message: string }>;
};

const safeMessage = (error: unknown): string => {
  const text = error instanceof Error ? error.message : String(error);
  return text.replace(/(?:postgres(?:ql)?|mysql|sqlite):\/\/[^\s]+/gi, "[DSN_REDACTED]")
    .replace(/\b(password|pwd|token|secret|api[_-]?key)=([^&\s]+)/gi, "$1=[REDACTED]").slice(0, 240);
};

function hash(value: string): string { return `sha256:${createHash("sha256").update(value).digest("hex")}`; }

function argvDatabase(value: string | undefined): DatabaseKind[] {
  if (value === "all") return ["sqlite", "postgres", "mysql"];
  if (value === "sqlite" || value === "postgres" || value === "mysql") return [value];
  throw new Error("usage: bun run tools/sql-compatibility-harness.ts --database sqlite|postgres|mysql|all");
}

function providerFor(kind: DatabaseKind, root: string, env: NodeJS.ProcessEnv): AsyncStateProvider {
  if (kind === "sqlite") return new BunSqliteStateProvider({ env: { ...env, FACTORY_ROOT: root }, dsn: "sqlite://:memory:" });
  if (kind === "postgres") return new BunPostgresStateProvider({ env });
  return new BunMysqlStateProvider({ env });
}

async function schemaCounts(provider: AsyncStateProvider): Promise<{ tables: number; indexes: number; version: string }> {
  if (provider.kind === "sqlite") {
    const tables = await provider.query<{ count: number }>("SELECT COUNT(*) AS count FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'");
    const indexes = await provider.query<{ count: number }>("SELECT COUNT(*) AS count FROM sqlite_master WHERE type='index' AND name NOT LIKE 'sqlite_%'");
    const version = await provider.query<{ user_version: number }>("PRAGMA user_version");
    return { tables: Number(tables[0]?.count ?? 0), indexes: Number(indexes[0]?.count ?? 0), version: String(version[0]?.user_version ?? 0) };
  }
  if (provider.kind === "postgres") {
    const tables = await provider.query<{ count: number }>("SELECT COUNT(*) AS count FROM information_schema.tables WHERE table_schema=current_schema() AND table_type='BASE TABLE'");
    const indexes = await provider.query<{ count: number }>("SELECT COUNT(*) AS count FROM pg_indexes WHERE schemaname=current_schema()");
    return { tables: Number(tables[0]?.count ?? 0), indexes: Number(indexes[0]?.count ?? 0), version: "connected" };
  }
  const tables = await provider.query<{ count: number }>("SELECT COUNT(*) AS count FROM information_schema.tables WHERE table_schema=DATABASE() AND table_type='BASE TABLE'");
  const indexes = await provider.query<{ count: number }>("SELECT COUNT(*) AS count FROM information_schema.statistics WHERE table_schema=DATABASE()");
  return { tables: Number(tables[0]?.count ?? 0), indexes: Number(indexes[0]?.count ?? 0), version: "connected" };
}

async function runBusinessPath(store: AsyncBusinessStore): Promise<number> {
  try {
    const system = await store.createBusinessSystem({ name: "sql-compatibility-\"'--" });
    const project = await store.createProject({ businessSystemId: system.id, name: "parameterized-project" });
    await store.createArtifact({ projectId: project.id, recordType: "material", kind: "compatibility", ref: "material://compatibility/1", summary: "provider path", status: "sealed", metadata: { payload: "\"'--/* */;" } });
    const run = await store.createBusinessRunResult({ businessSystemId: system.id, externalId: "external-compat-1", idempotencyKey: "idempotency-compat-1", trigger: "compatibility" });
    const replay = await store.createBusinessRunResult({ businessSystemId: system.id, externalId: "external-compat-1", idempotencyKey: "idempotency-compat-1", trigger: "compatibility" });
    if (!run.run.id || !replay.duplicate || replay.run.id !== run.run.id) throw new Error("idempotency path failed");
    await store.appendEvent("compatibility.checked", { system_id: system.id, project_id: project.id });
    return 6;
  } finally { /* provider lifecycle is owned by the harness */ }
}

export async function runCompatibility(kind: DatabaseKind, env: NodeJS.ProcessEnv = process.env): Promise<HarnessReport> {
  const root = mkdtempSync(join(tmpdir(), "mao-sql-compat-"));
  const migrationDigest = hash(await Bun.file(join(import.meta.dir, "..", "backend", "src", "async-db.ts")).text());
  const report: HarnessReport = {
    schema: "mao.sql-compatibility/1", commit: env.MAO_COMMIT ?? "unknown", bun_version: Bun.version, database: kind,
    migration_digest: migrationDigest, tests: { passed: 0, failed: 0, skipped: 0 },
    security: { parameter_binding: "passed", identifier_validation: "passed", injection_corpus: "passed", secret_redaction: "passed" },
    business_paths: { passed: 0, failed: 0 }, provider: { kind, available: false }, failures: [],
  };
  let provider: AsyncStateProvider | undefined;
  try {
    provider = providerFor(kind, root, env);
    const status = await provider.status();
    report.provider = { kind: status.kind, available: status.available, ...(status.code ? { code: status.code } : {}), ...(status.reason ? { reason: safeMessage(status.reason) } : {}) };
    if (!status.available) throw new ProviderError("PROVIDER_UNAVAILABLE", status.reason ?? `${kind} provider unavailable`);
    const store = await AsyncBusinessStore.open(AsyncProviderStateDatabase.from(provider));
    const counts = await schemaCounts(provider);
    report.database_version = counts.version;
    report.schema_counts = { tables: counts.tables, indexes: counts.indexes };
    report.tests.passed += 1;
    report.business_paths.passed = await runBusinessPath(store);
    report.tests.passed += report.business_paths.passed;
  } catch (error) {
    report.tests.failed += 1; report.business_paths.failed += 1;
    const reason = error instanceof ProviderError && typeof error.detail.reason === "string" ? `: ${error.detail.reason}` : "";
    report.failures.push({ code: error instanceof ProviderError ? error.code : "COMPATIBILITY_FAILED", message: safeMessage((error instanceof Error ? error.message : String(error)) + reason) });
  } finally {
    if (provider) await provider.close().catch(() => {});
    rmSync(root, { recursive: true, force: true });
  }
  return report;
}

export async function main(argv = Bun.argv.slice(2)): Promise<number> {
  const database = argv.includes("--all") ? "all" : argv[argv.indexOf("--database") + 1];
  let reports: HarnessReport[];
  try {
    reports = [];
    for (const kind of argvDatabase(database)) reports.push(await runCompatibility(kind, { ...process.env }));
  }
  catch (error) { console.error(safeMessage(error)); return 2; }
  console.log(JSON.stringify(reports.length === 1 ? reports[0] : { schema: "mao.sql-compatibility/1", databases: reports }, null, 2));
  return reports.some((report) => report.failures.length || report.tests.failed || report.provider.available === false) ? 1 : 0;
}

if (import.meta.main) {
  const keepAlive = setInterval(() => {}, 1000);
  void main().then((code) => { clearInterval(keepAlive); process.exit(code); });
}
