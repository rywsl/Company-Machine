import { canonicalJson, digestBytes, SystemClock, utcIso, type Clock } from "./legacy/foundation";
import { inspectObjectiveSourceClosure, type ObjectiveClosureReaders } from "./objective-source-closure";
import { ProviderError } from "./provider-errors";
import { assertAllowedTable, buildInClause } from "./sql";
import { AsyncProviderStateDatabase, type AsyncStateDatabase } from "./state-database";
import type { AsyncStateProvider } from "./storage-bun-sql";

const objectiveTables = [
  "asset_authorizations", "asset_edges", "asset_records", "async_registry_files", "budget_entries",
  "epoch_pointers", "execution_origins", "foreman_outbox", "job_events", "jobs", "objective_closeout_claims", "objective_cycle_inboxes",
  "objective_cycles", "objective_dispatches", "objective_restore_state", "objective_task_results", "objectives", "receipts",
  "run_requests", "runs", "service_operations",
] as const;
const requiredTables = objectiveTables.filter((name) => name !== "objective_restore_state");

type Row = Record<string, unknown>;
type ServiceEvent = { job_id: string; kind: string; data: string };

function hasOpenSubmission(events: ServiceEvent[]): boolean {
  const pending = new Map<string, "started" | "submitted">();
  for (const { job_id, kind, data } of events) {
    const phase = pending.get(job_id);
    if (kind === "service.submit.started" && !phase) pending.set(job_id, "started");
    else if (kind === "service.submit" && phase !== "submitted") {
      const task = (JSON.parse(data) as { task_id?: unknown }).task_id;
      pending.set(job_id, typeof task === "string" && task ? "submitted" : "started");
    } else if (kind === "service.fetch" && phase === "submitted") pending.delete(job_id);
    else if (kind !== "service.fetch") return true;
  }
  return pending.size > 0;
}

async function blockers(db: AsyncStateDatabase, tables: ReadonlySet<string>, at: string): Promise<string[]> {
  const result: string[] = [];
  if (tables.has("objective_restore_state") && await db.query(
    "SELECT 1 FROM objective_restore_state WHERE singleton=1 AND COALESCE(accepted_at,'')='' LIMIT 1",
  ).get()) result.push("restore_needs_acceptance");
  if (tables.has("objectives")) {
    const active = await db.query<{ grant_json: string }>("SELECT grant_json FROM objectives WHERE state='active'").all();
    if (active.some(({ grant_json }) => {
      const { expires_at } = JSON.parse(grant_json) as { expires_at?: unknown };
      return typeof expires_at !== "string" || expires_at > at;
    })) result.push("active_objective_grant");
  }
  if (tables.has("objective_cycles") && await db.query(
    "SELECT 1 FROM objective_cycles WHERE state IN ('discovering','executing') LIMIT 1",
  ).get()) result.push("unfinished_objective_cycle");
  if (tables.has("objective_closeout_claims") && await db.query(
    "SELECT 1 FROM objective_closeout_claims WHERE claim_until>? LIMIT 1",
  ).get(at)) result.push("active_objective_closeout");
  if (tables.has("objective_dispatches") && await db.query(
    "SELECT 1 FROM objective_dispatches WHERE state='claimed' AND claim_until>? LIMIT 1",
  ).get(at)) result.push("active_objective_dispatch");
  if (tables.has("objective_cycle_inboxes") && tables.has("foreman_outbox") && await db.query(`
    SELECT 1 FROM foreman_outbox AS mail JOIN objective_cycle_inboxes AS objective ON objective.inbox_id=mail.id
    WHERE mail.status='claimed' AND (mail.claimed_at IS NULL OR mail.claimed_at>=?) LIMIT 1
  `).get(utcIso(new Date(Date.parse(at) - 15 * 60_000)))) result.push("active_objective_planner");
  if (tables.has("runs")) {
    const unfinished = await db.query<{ trigger: string }>(`
      SELECT "trigger" FROM runs WHERE state IN ('PENDING','RUNNING','FAILING','CANCELLING')
    `).all();
    const trigger = unfinished.some((run) => (JSON.parse(run.trigger) as { on?: unknown }).on === "objective");
    const origin = tables.has("execution_origins") && await db.query(`
      SELECT 1 FROM runs JOIN execution_origins AS origin ON origin.kind='run' AND origin.execution_id=runs.id
      WHERE runs.state IN ('PENDING','RUNNING','FAILING','CANCELLING') LIMIT 1
    `).get();
    const request = tables.has("run_requests") && await db.query(`
      SELECT 1 FROM runs JOIN run_requests AS request ON request.run_id=runs.id
      WHERE request.cycle_id IS NOT NULL AND runs.state IN ('PENDING','RUNNING','FAILING','CANCELLING') LIMIT 1
    `).get();
    if (trigger || origin || request) result.push("unfinished_objective_run");
  }
  if (tables.has("execution_origins")) {
    if (tables.has("jobs") && await db.query(`
      SELECT 1 FROM jobs JOIN execution_origins AS origin ON origin.kind='job' AND origin.execution_id=jobs.id
      WHERE jobs.state NOT IN ('SEALED','DEAD') LIMIT 1
    `).get()) result.push("unfinished_objective_job");
    const unresolved = await db.query(`
      SELECT 1 FROM service_operations AS operation
      JOIN execution_origins AS origin ON origin.kind='job' AND origin.execution_id=operation.job_id
      WHERE operation.state NOT IN ('prepared','completed') LIMIT 1
    `).get();
    if (unresolved) result.push("unresolved_objective_service");
    else {
      const events = await db.query<ServiceEvent>(`
        SELECT event.job_id,event.kind,event.data FROM job_events AS event
        JOIN execution_origins AS origin ON origin.kind='job' AND origin.execution_id=event.job_id
        WHERE event.kind IN ('service.submit.started','service.submit','service.fetch')
          AND NOT EXISTS (SELECT 1 FROM service_operations AS operation WHERE operation.job_id=event.job_id)
        ORDER BY event.job_id,event.seq
      `).all();
      if (hasOpenSubmission(events)) result.push("unresolved_objective_service");
    }
    if (tables.has("receipts") && await db.query(`
      SELECT 1 FROM receipts AS receipt JOIN execution_origins AS origin ON origin.kind='job' AND origin.execution_id=receipt.job_id
      WHERE receipt.status IN ('claimed','published','failed') LIMIT 1
    `).get()) result.push("unresolved_objective_sink");
  }
  return result;
}

function stableColumn(value: unknown): unknown {
  if (typeof value === "bigint") return Number.isSafeInteger(Number(value)) ? Number(value) : { integer: value.toString() };
  if (value instanceof Date) return { timestamp: value.toISOString() };
  return value;
}

export async function inspectRemoteObjectiveMigration(source: AsyncStateProvider, clock: Clock = new SystemClock(), readers?: ObjectiveClosureReaders) {
  if (source.kind === "sqlite") throw new ProviderError("MIGRATE_UNSUPPORTED", "Expected a PostgreSQL or MySQL migration source");
  const database = AsyncProviderStateDatabase.from(source);
  return database.transaction(async (db) => {
    if (source.kind === "postgres") await db.exec("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    else {
      const mode = await db.query<{ isolation_level: string }>("SELECT @@transaction_isolation AS isolation_level").get();
      if (mode?.isolation_level.toUpperCase() !== "REPEATABLE-READ") {
        throw new ProviderError("MIGRATE_UNSUPPORTED", "MySQL objective inspection requires REPEATABLE READ", { reason: "source_isolation" });
      }
    }
    const names = buildInClause(objectiveTables);
    const metadata = source.kind === "postgres" ? await db.query<{ name: string; engine: string }>(`
      SELECT table_name AS name, 'PostgreSQL' AS engine FROM information_schema.tables
      WHERE table_schema=current_schema() AND table_type='BASE TABLE' AND table_name IN (${names.sql}) ORDER BY table_name
    `).all(...names.params) : await db.query<{ name: string; engine: string }>(`
      SELECT TABLE_NAME AS name, ENGINE AS engine FROM INFORMATION_SCHEMA.TABLES
      WHERE TABLE_SCHEMA=DATABASE() AND TABLE_TYPE='BASE TABLE' AND TABLE_NAME IN (${names.sql}) ORDER BY TABLE_NAME
    `).all(...names.params);
    if (source.kind === "mysql" && metadata.some(({ engine }) => engine !== "InnoDB")) {
      throw new ProviderError("MIGRATE_UNSUPPORTED", "MySQL objective inspection requires InnoDB tables", { reason: "source_engine" });
    }
    const known = new Set(metadata.map(({ name }) => name));
    const missing = requiredTables.filter((name) => !known.has(name));
    if (missing.length) {
      throw new ProviderError("MIGRATE_UNSUPPORTED", "Remote source is missing required factory tables or SELECT privileges", {
        reason: "source_schema_incomplete", missing_tables: missing,
      });
    }
    const blocked = await blockers(db, known, utcIso(clock.now()));
    const tables = [];
    for (const { name } of metadata) {
      const safeTable = assertAllowedTable(name, objectiveTables);
      const rows = await db.query<Row>(`SELECT * FROM ${safeTable}`).all();
      const encoded = rows.map((row) => canonicalJson(Object.fromEntries(
        Object.entries(row).map(([key, value]) => [key, stableColumn(value)]),
      ))).sort();
      tables.push({ name, rows: rows.length, digest: digestBytes(new TextEncoder().encode(canonicalJson(encoded))) });
    }
    const closure = readers === undefined ? undefined : await inspectObjectiveSourceClosure(db, readers);
    return { source: source.kind, dryRun: true, switched: false, eligible: blocked.length === 0 && (closure?.complete ?? true),
      blocked, tables, ...(closure ? { closure } : {}) };
  });
}
