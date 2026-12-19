import type { AsyncStateDatabase } from "../state-database";
import { registryCronDue, registryRecovery, type RegistryRecovery } from "../registry-recovery";
import { FactoryError } from "./errors";
import { canonicalJson, type Clock, type IdSource, utcIso } from "./foundation";
import { resources, type Pools } from "./scheduler-protections";

type JsonObject = Record<string, unknown>;
type QueueRow = { job_id: string; epoch: string; station: string; line: string | null; enqueued_at: string; status: string };
export type AsyncScheduleJob = { id: string; epoch: string; station: string; line?: string | null; state: string };
export type AsyncClaim = { jobId: string; station: string; owner: string; cpu: number; memoryMb: number; gpu: number; pool: string };
export type AsyncClaimLimits = { pools?: Pools; compartment?: Pools; wip?: readonly { station: string; max: number }[] };
export type AsyncDeadLetter = { jobId: string; station: string; errorCode: string; error: JsonObject; at: string };
export type AsyncTriggerCursor = { name: string; seq: number };

function splitSqlScript(script: string): string[] {
  const statements: string[] = [];
  let start = 0;
  let quote: string | undefined;
  for (let index = 0; index < script.length; index += 1) {
    const character = script[index];
    const next = script[index + 1];
    if (quote) {
      if (character === quote) {
        if (next === quote) index += 1;
        else quote = undefined;
      }
      continue;
    }
    if (character === "'" || character === '"' || character === "`") { quote = character; continue; }
    if (character === ";") {
      const statement = script.slice(start, index).trim();
      if (statement) statements.push(statement);
      start = index + 1;
    }
  }
  const tail = script.slice(start).trim();
  if (tail) statements.push(tail);
  return statements;
}

function providerErrorText(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const detail = error && typeof error === "object" && "detail" in error
    ? (error as { detail?: { reason?: unknown } }).detail?.reason : undefined;
  return `${error.message} ${String(detail ?? "")}`;
}

const insertTables = {
  async_schedule_queue: ["job_id", "epoch", "station", "line", "enqueued_at", "status"],
  async_dispatches: ["job_id", "status", "attempt", "updated_at", "error"],
  async_schedule_claims: ["job_id", "station", "owner", "cpu", "memory_mb", "gpu", "pool", "claimed_at"],
  async_schedule_admission: ["id"],
  async_schedule_runs: ["run_id"],
  async_dead_letters: ["job_id", "station", "error_code", "error", "at"],
  async_trigger_pending: ["seq", "bean_id"],
  async_trigger_cursors: ["name", "seq"],
  async_trigger_fires: ["line", "bean_id", "run_id", "at"],
  async_quarantines: ["bean_id", "reason", "by_actor", "at", "source"],
} as const;

function insertIgnore(dialect: AsyncStateDatabase["dialect"], table: string, columns: readonly string[]): string {
  const allowed = insertTables[table as keyof typeof insertTables];
  if (!allowed || columns.some((column) => !(allowed as readonly string[]).includes(column))) {
    throw new FactoryError("SQL_IDENTIFIER_INVALID", "异步调度表或列不在固定 allowlist 中", { table, columns });
  }
  const values = columns.map(() => "?").join(",");
  if (dialect === "postgres") return `INSERT INTO ${table}(${columns.join(",")}) VALUES (${values}) ON CONFLICT DO NOTHING`;
  if (dialect === "mysql") return `INSERT IGNORE INTO ${table}(${columns.join(",")}) VALUES (${values})`;
  return `INSERT OR IGNORE INTO ${table}(${columns.join(",")}) VALUES (${values})`;
}

/** Promise-only queue and trigger state boundary for remote Legacy schedulers. */
export class AsyncSchedulerRepository {
  constructor(readonly db: AsyncStateDatabase, readonly clock: Clock, readonly ids?: IdSource) {}

  static async open(db: AsyncStateDatabase, clock: Clock, ids?: IdSource): Promise<AsyncSchedulerRepository> {
    const repository = new AsyncSchedulerRepository(db, clock, ids);
    await repository.init();
    return repository;
  }

  async init(): Promise<void> {
    const schema = `
      CREATE TABLE IF NOT EXISTS async_schedule_queue (job_id VARCHAR(255) PRIMARY KEY, epoch VARCHAR(255) NOT NULL, station VARCHAR(255) NOT NULL, line VARCHAR(255), enqueued_at VARCHAR(64) NOT NULL, status VARCHAR(32) NOT NULL DEFAULT 'queued');
      CREATE TABLE IF NOT EXISTS async_schedule_claims (job_id VARCHAR(255) PRIMARY KEY, station VARCHAR(255) NOT NULL, owner VARCHAR(255) NOT NULL, cpu DOUBLE NOT NULL, memory_mb BIGINT NOT NULL, gpu BIGINT NOT NULL, pool VARCHAR(255) NOT NULL, claimed_at VARCHAR(64) NOT NULL);
      CREATE TABLE IF NOT EXISTS async_schedule_admission (id INTEGER PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS async_schedule_runs (run_id VARCHAR(255) PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS async_dead_letters (job_id VARCHAR(255) PRIMARY KEY, station VARCHAR(255) NOT NULL, error_code VARCHAR(255) NOT NULL, error TEXT NOT NULL, at VARCHAR(64) NOT NULL);
      CREATE TABLE IF NOT EXISTS async_trigger_pending (seq BIGINT PRIMARY KEY, bean_id VARCHAR(255) NOT NULL UNIQUE);
      CREATE TABLE IF NOT EXISTS async_trigger_cursors (name VARCHAR(255) PRIMARY KEY, seq BIGINT NOT NULL);
      CREATE TABLE IF NOT EXISTS async_trigger_fires (line VARCHAR(255) NOT NULL, bean_id VARCHAR(255) NOT NULL, run_id VARCHAR(255) NOT NULL, at VARCHAR(64) NOT NULL, PRIMARY KEY(line,bean_id));
      CREATE TABLE IF NOT EXISTS async_cron_fires (line VARCHAR(255) PRIMARY KEY, last_at VARCHAR(64) NOT NULL, run_id VARCHAR(255) NOT NULL);
      CREATE TABLE IF NOT EXISTS async_dispatches (job_id VARCHAR(255) PRIMARY KEY, status VARCHAR(32) NOT NULL, attempt BIGINT NOT NULL DEFAULT 0, updated_at VARCHAR(64) NOT NULL, error TEXT);
      CREATE TABLE IF NOT EXISTS async_quarantines (bean_id VARCHAR(255) PRIMARY KEY, reason TEXT NOT NULL, by_actor VARCHAR(255) NOT NULL, at VARCHAR(64) NOT NULL, source VARCHAR(32) NOT NULL);
    `;
    const schemaSql = this.db.dialect === "postgres"
      ? schema.replace(/\bDOUBLE\b/g, "DOUBLE PRECISION")
      : this.db.dialect === "mysql" ? schema.replace(/\bTEXT\b/g, "LONGTEXT") : schema;
    for (const statement of splitSqlScript(schemaSql)) {
      try { await this.db.exec(statement); }
      catch (error) { if (!/already exists|duplicate|exists/i.test(providerErrorText(error))) throw error; }
    }
    await this.db.query(insertIgnore(this.db.dialect, "async_schedule_admission", ["id"])).run(1);
  }

  private now(): string { return utcIso(this.clock.now()); }

  async enqueue(jobs: readonly AsyncScheduleJob[]): Promise<string[]> {
    const inserted: string[] = [];
    await this.db.transaction(async (db) => {
      for (const job of [...jobs].sort((a, b) => a.id.localeCompare(b.id))) {
        if (["SEALED", "DEAD", "CANCELLED", "SUCCEEDED", "FAILED"].includes(job.state)) continue;
        const existed = await db.query("SELECT 1 FROM async_schedule_queue WHERE job_id=?").get(job.id);
        await db.query(insertIgnore(db.dialect, "async_schedule_queue", ["job_id", "epoch", "station", "line", "enqueued_at", "status"]))
          .run(job.id, job.epoch, job.station, job.line ?? null, this.now(), "queued");
        if (!existed) inserted.push(job.id);
        await db.query(insertIgnore(db.dialect, "async_dispatches", ["job_id", "status", "attempt", "updated_at", "error"]))
          .run(job.id, "queued", 0, this.now(), null);
      }
    });
    return inserted.sort();
  }

  async queued(limit = 256): Promise<AsyncScheduleJob[]> {
    const bounded = Math.max(0, Math.min(10000, Math.trunc(limit)));
    const rows = await this.db.query<QueueRow>("SELECT job_id,epoch,station,line,enqueued_at,status FROM async_schedule_queue WHERE status='queued' ORDER BY enqueued_at,job_id LIMIT ?").all(bounded);
    return rows.map((row) => ({ id: row.job_id, epoch: row.epoch, station: row.station, line: row.line, state: row.status }));
  }

  private async admit(work: (db: AsyncStateDatabase) => Promise<boolean>): Promise<boolean> {
    try {
      return await this.db.transaction(async (db) => {
        // Use a write lock so capacity checks are serialized across connections.
        await db.query("UPDATE async_schedule_admission SET id=id WHERE id=1").run();
        if ((await registryRecovery(db)).pending) return false;
        return work(db);
      });
    } catch (error) {
      // SQLite may fail a concurrent write immediately. The caller will poll
      // again, as it does when capacity is unavailable.
      if (this.db.dialect === "sqlite" && /database is locked/i.test(providerErrorText(error))) return false;
      throw error;
    }
  }

  async admitRun(runId: string, limit: number): Promise<boolean> {
    return this.admit(async (db) => {
      await db.query("DELETE FROM async_schedule_runs WHERE NOT EXISTS (SELECT 1 FROM runs WHERE id=async_schedule_runs.run_id AND state NOT IN ('SUCCEEDED','FAILED','CANCELLED'))").run();
      const lock = db.dialect === "sqlite" ? "" : " FOR UPDATE";
      const admitted = await db.query<{ run_id: string }>(`SELECT run_id FROM async_schedule_runs${lock}`).all();
      if (admitted.some(({ run_id }) => run_id === runId)) return true;
      if (admitted.length >= limit) return false;
      const run = await db.query("SELECT 1 FROM runs WHERE id=? AND state NOT IN ('SUCCEEDED','FAILED','CANCELLED')").get(runId);
      if (!run) return false;
      await db.query(insertIgnore(db.dialect, "async_schedule_runs", ["run_id"])).run(runId);
      return true;
    });
  }

  async claim(claim: AsyncClaim, limits?: AsyncClaimLimits): Promise<boolean> {
    return this.admit(async (db) => {
      if (limits && !await this.fitsLimits(db, claim, limits)) return false;
      const queued = await db.query("UPDATE async_schedule_queue SET status='claimed' WHERE job_id=? AND status='queued'").run(claim.jobId);
      if (!queued.changes) return false;
      await db.query("INSERT INTO async_schedule_claims(job_id,station,owner,cpu,memory_mb,gpu,pool,claimed_at) VALUES (?,?,?,?,?,?,?,?)")
        .run(claim.jobId, claim.station, claim.owner, claim.cpu, claim.memoryMb, claim.gpu, claim.pool, this.now());
      await db.query("UPDATE async_dispatches SET status='claimed',attempt=attempt+1,updated_at=? WHERE job_id=?").run(this.now(), claim.jobId);
      return true;
    });
  }

  private async fitsLimits(db: AsyncStateDatabase, claim: AsyncClaim, limits: AsyncClaimLimits): Promise<boolean> {
    type Active = { station: string; pool: string; cpu: number; memory_mb: number; gpu: number };
    const lock = db.dialect === "sqlite" ? "" : " FOR UPDATE";
    const rows = await db.query<Active>(`SELECT station,pool,cpu,memory_mb,gpu FROM async_schedule_claims${lock}`).all();
    const local = rows.filter(({ pool }) => pool === claim.pool);
    for (const [field, column] of resources) {
      const total = (claims: readonly Active[]) => claims.reduce((sum, row) => sum + Number(row[column]), 0) + claim[field];
      const globalCap = limits.pools?.[column];
      if (globalCap != null && total(rows) > globalCap) return false;
      const localCap = limits.compartment?.[column];
      if (localCap != null && total(local) > localCap) return false;
    }
    return (limits.wip ?? []).every(({ station, max }) =>
      rows.filter((row) => row.station === station || row.station.split("@", 1)[0] === station).length < max);
  }

  async assertOwner(db: AsyncStateDatabase, jobId: string, owner: string, claimedAt?: string): Promise<boolean> {
    if (db.dialect === "sqlite") await db.query("UPDATE async_schedule_claims SET claimed_at=claimed_at WHERE job_id=? AND owner=?").run(jobId, owner);
    const suffix = db.dialect === "sqlite" ? "" : " FOR UPDATE";
    const claim = await db.query<{ claimed_at: string }>(`SELECT claimed_at FROM async_schedule_claims WHERE job_id=? AND owner=?${suffix}`).get(jobId, owner);
    if (claimedAt !== undefined) return claim?.claimed_at === claimedAt;
    if (!claim) throw new FactoryError("JOB_STATE_INVALID", "工位任务执行权已结束", { jobId });
    return true;
  }

  async heartbeat(jobId: string, owner: string): Promise<void> {
    await this.db.query("UPDATE async_schedule_claims SET claimed_at=? WHERE job_id=? AND owner=?").run(this.now(), jobId, owner);
  }

  async expired(before: string): Promise<Array<{ jobId: string; owner: string; claimedAt: string }>> {
    const rows = await this.db.query<{ job_id: string; owner: string; claimed_at: string }>(
      "SELECT job_id,owner,claimed_at FROM async_schedule_claims WHERE claimed_at<? ORDER BY claimed_at,job_id",
    ).all(before);
    return rows.map(({ job_id, owner, claimed_at }) => ({ jobId: job_id, owner, claimedAt: claimed_at }));
  }

  async release(jobId: string, owner: string, status: "queued" | "completed" | "failed" = "queued", error?: string): Promise<void> {
    await this.db.transaction(async (db) => {
      const released = await db.query("DELETE FROM async_schedule_claims WHERE job_id=? AND owner=?").run(jobId, owner);
      if (!released.changes) return;
      if (status === "queued") {
        await db.query("UPDATE async_schedule_queue SET status='queued' WHERE job_id=?").run(jobId);
        await db.query("UPDATE async_dispatches SET status='queued',updated_at=?,error=? WHERE job_id=?").run(this.now(), error ?? null, jobId);
      } else {
        await db.query("DELETE FROM async_schedule_queue WHERE job_id=?").run(jobId);
        await db.query("UPDATE async_dispatches SET status=?,updated_at=?,error=? WHERE job_id=?").run(status, this.now(), error ?? null, jobId);
      }
    });
  }

  async recordDead(letter: AsyncDeadLetter): Promise<void> {
    await this.db.transaction(async (db) => {
      await db.query(insertIgnore(db.dialect, "async_dead_letters", ["job_id", "station", "error_code", "error", "at"]))
        .run(letter.jobId, letter.station, letter.errorCode, canonicalJson(letter.error), letter.at);
      await db.query("DELETE FROM async_schedule_queue WHERE job_id=?").run(letter.jobId);
      await db.query("UPDATE async_dispatches SET status='dead',updated_at=?,error=? WHERE job_id=?").run(letter.at, canonicalJson(letter.error), letter.jobId);
    });
  }

  async listDead(limit = 256): Promise<AsyncDeadLetter[]> {
    const bounded = Math.max(0, Math.min(10000, Math.trunc(limit)));
    const rows = await this.db.query<{ job_id: string; station: string; error_code: string; error: string; at: string }>("SELECT job_id,station,error_code,error,at FROM async_dead_letters ORDER BY at,job_id LIMIT ?").all(bounded);
    return rows.map((row) => ({ jobId: row.job_id, station: row.station, errorCode: row.error_code, error: JSON.parse(row.error), at: row.at }));
  }

  async enqueueBean(seq: number, beanId: string): Promise<boolean> {
    const result = await this.db.query(insertIgnore(this.db.dialect, "async_trigger_pending", ["seq", "bean_id"])).run(seq, beanId);
    return Number(result.changes ?? 0) > 0;
  }

  async pending(limit = 256): Promise<Array<{ seq: number; beanId: string }>> {
    const bounded = Math.max(0, Math.min(10000, Math.trunc(limit)));
    return (await this.db.query<{ seq: number; bean_id: string }>("SELECT seq,bean_id FROM async_trigger_pending ORDER BY seq LIMIT ?").all(bounded)).map((row) => ({ seq: Number(row.seq), beanId: row.bean_id }));
  }

  async consumeBean(beanId: string): Promise<void> { await this.db.query("DELETE FROM async_trigger_pending WHERE bean_id=?").run(beanId); }

  async cursor(name: string): Promise<AsyncTriggerCursor> {
    const row = await this.db.query<{ name: string; seq: number }>("SELECT name,seq FROM async_trigger_cursors WHERE name=?").get(name);
    return row ? { name: row.name, seq: Number(row.seq) } : { name, seq: 0 };
  }

  async advanceCursor(name: string, seq: number): Promise<void> {
    await this.db.query(insertIgnore(this.db.dialect, "async_trigger_cursors", ["name", "seq"])).run(name, seq);
    await this.db.query("UPDATE async_trigger_cursors SET seq=CASE WHEN seq<? THEN ? ELSE seq END WHERE name=?").run(seq, seq, name);
  }

  async recordBeanFire(line: string, beanId: string, runId: string): Promise<boolean> {
    const existed = await this.db.query("SELECT 1 FROM async_trigger_fires WHERE line=? AND bean_id=?").get(line, beanId);
    await this.db.query(insertIgnore(this.db.dialect, "async_trigger_fires", ["line", "bean_id", "run_id", "at"])).run(line, beanId, runId, this.now());
    return !existed;
  }

  async cronDue(line: string, intervalMs: number, now = this.clock.now(), recovery?: RegistryRecovery): Promise<boolean> {
    if (!Number.isFinite(intervalMs) || intervalMs <= 0) throw new FactoryError("CRON_INVALID", "cron interval must be positive");
    const state = recovery ?? await registryRecovery(this.db);
    if (state.pending) return false;
    const row = await this.db.query<{ last_at: string }>("SELECT last_at FROM async_cron_fires WHERE line=?").get(line);
    return registryCronDue(row?.last_at, intervalMs, now.getTime(), state.acceptedAt);
  }

  async recordCron(line: string, runId: string, at = this.now()): Promise<void> {
    const existing = await this.db.query("SELECT line FROM async_cron_fires WHERE line=?").get(line);
    if (existing) await this.db.query("UPDATE async_cron_fires SET last_at=?,run_id=? WHERE line=?").run(at, runId, line);
    else await this.db.query("INSERT INTO async_cron_fires(line,last_at,run_id) VALUES (?,?,?)").run(line, at, runId);
  }

  async isQuarantined(beanId: string): Promise<boolean> {
    return Boolean(await this.db.query("SELECT 1 FROM async_quarantines WHERE bean_id=?").get(beanId));
  }

  async quarantine(beanId: string, input: { by: string; reason: string; source?: "manual" | "auto" }): Promise<boolean> {
    const existed = await this.db.query("SELECT 1 FROM async_quarantines WHERE bean_id=?").get(beanId);
    await this.db.query(insertIgnore(this.db.dialect, "async_quarantines", ["bean_id", "reason", "by_actor", "at", "source"]))
      .run(beanId, input.reason, input.by, this.now(), input.source ?? "manual");
    return !existed;
  }

  async releaseQuarantine(beanId: string): Promise<boolean> {
    const result = await this.db.query("DELETE FROM async_quarantines WHERE bean_id=?").run(beanId);
    return Number(result.changes ?? 0) > 0;
  }
}
