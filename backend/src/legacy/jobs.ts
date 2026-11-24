import type { StateDatabase } from "../state-database";
import { canonicalJson, type Clock, type IdSource, utcIso } from "./foundation";
import { FactoryError } from "./errors";
import { assertIdentifier, insertIgnore } from "../sql";
import { ensureColumn, hasTable, tableColumns } from "./schema";

export type JobState = "PENDING" | "PROVISIONING" | "RUNNING" | "AWAITING_APPROVAL" | "AWAITING_FOREMAN" | "GATING" | "SEALED" | "REJECTED" | "FAILED" | "DEAD";
export type JobPhase = "propose" | "execute";
export const terminalStates = new Set<JobState>(["SEALED", "DEAD"]);
const edges: Record<JobState, JobState[]> = {
  PENDING: ["PROVISIONING", "SEALED", "DEAD"],
  PROVISIONING: ["RUNNING", "SEALED", "FAILED", "DEAD"],
  RUNNING: ["AWAITING_APPROVAL", "AWAITING_FOREMAN", "GATING", "FAILED", "DEAD"],
  AWAITING_APPROVAL: ["RUNNING", "FAILED"],
  AWAITING_FOREMAN: ["RUNNING", "FAILED"],
  GATING: ["SEALED", "REJECTED", "FAILED", "DEAD"],
  REJECTED: ["PENDING", "DEAD"],
  FAILED: ["PENDING", "DEAD"],
  SEALED: [],
  DEAD: [],
};

export interface Job {
  id: string;
  station: string;
  epoch: string;
  state: JobState;
  phase: JobPhase;
  attempt: number;
  inputs: Record<string, string[]>;
  params: Record<string, unknown>;
  runValue?: Record<string, unknown>;
  idempotencyKey?: string;
  proposalOnly?: boolean;
  timeoutMs?: number;
  outputs: Record<string, string[]>;
  costUsd: number;
  error?: Record<string, unknown>;
  feedback?: string;
  createdAt: string;
  updatedAt: string;
}

type JobRow = {
  id: string; station: string; epoch: string; state: JobState; attempt: number;
  inputs: string; params: string; outputs: string; cost_usd: number;
  error: string | null; feedback: string | null; created_at: string; updated_at: string;
  run_value: string | null; idempotency_key: string | null;
  phase: string;
  proposal_only: number | string | boolean;
  timeout_ms: number | null;
};

type JobPatch = Partial<Pick<Job, "error" | "feedback" | "outputs" | "costUsd" | "phase">> & { external?: boolean };

export function ensureEdge(job: Job, next: JobState): void {
  if (!edges[job.state]?.includes(next)) {
    throw new FactoryError("JOB_STATE_INVALID", `不能从 ${job.state} 转到 ${next}`, { jobId: job.id, state: job.state });
  }
}

export function dumpJob(job: Job): Record<string, unknown> {
  return {
    id: job.id, station: job.station, epoch: job.epoch, state: job.state, phase: job.phase, attempt: job.attempt,
    inputs: job.inputs, params: job.params, outputs: job.outputs, cost_usd: job.costUsd,
    error: job.error ?? null, feedback: job.feedback ?? null, created_at: job.createdAt, updated_at: job.updatedAt,
    ...(job.proposalOnly ? { proposal_only: true } : {}),
    ...(job.timeoutMs === undefined ? {} : { timeout_ms: job.timeoutMs }),
  };
}

/** Append a job event with a provider-neutral durable sequence. */
export function appendJobEvent(db: StateDatabase, ids: IdSource, jobId: string, kind: string, data: unknown, at: string): void {
  ensureColumn(db, "job_events", "seq", "INTEGER");
  if (!hasTable(db, "legacy_sequences")) db.exec("CREATE TABLE legacy_sequences (name TEXT PRIMARY KEY, value INTEGER NOT NULL)");
  if (!db.query("SELECT 1 FROM legacy_sequences WHERE name='job_events'").get()) {
    const current = Number(db.query<{ value: number }>("SELECT COALESCE(MAX(seq),0) AS value FROM job_events").get()?.value ?? 0);
    db.query("INSERT INTO legacy_sequences(name,value) VALUES ('job_events',?)").run(current);
  } else {
    const current = Number(db.query<{ value: number }>("SELECT COALESCE(MAX(seq),0) AS value FROM job_events").get()?.value ?? 0);
    const sequence = Number(db.query<{ value: number }>("SELECT value FROM legacy_sequences WHERE name='job_events'").get()?.value ?? 0);
    if (sequence < current) db.query("UPDATE legacy_sequences SET value=? WHERE name='job_events'").run(current);
  }
  // Advance under the sequence-row lock while observing the latest committed
  // event maximum. This keeps remote CLI providers from reusing a sequence
  // after another transaction has appended an event.
  db.query("UPDATE legacy_sequences SET value=CASE WHEN value < (SELECT COALESCE(MAX(seq),0)+1 FROM job_events) THEN (SELECT COALESCE(MAX(seq),0)+1 FROM job_events) ELSE value+1 END WHERE name='job_events'").run();
  let seq = Number(db.query<{ value: number }>("SELECT value FROM legacy_sequences WHERE name='job_events'").get()?.value ?? 0);
  if (!seq) throw new FactoryError("JOB_STATE_INVALID", "无法分配 job event 序号", { jobId });
  const dialect = db.dialect === "postgres" || db.dialect === "mysql" ? db.dialect : "sqlite";
  const insert = insertIgnore(dialect, "job_events", ["id", "seq", "job_id", "kind", "data", "at"], ["seq"], ["?", "?", "?", "?", "?", "?"]);
  const payload = canonicalJson(data);
  for (let attempt = 0; attempt < 32; attempt += 1) {
    db.query(insert).run(ids.new("event"), seq, jobId, kind, payload, at);
    const existing = db.query<{ job_id: string }>("SELECT job_id FROM job_events WHERE seq=?").get(seq);
    if (!existing || existing.job_id === jobId) {
      db.query("UPDATE legacy_sequences SET value=? WHERE name=? AND value<?").run(seq, "job_events", seq);
      return;
    }
    seq += 1;
    db.query("UPDATE legacy_sequences SET value=? WHERE name=?").run(seq, "job_events");
  }
  throw new FactoryError("JOB_STATE_INVALID", "无法分配唯一 job event 序号", { jobId });
}

export class JobStore {
  constructor(readonly db: StateDatabase, readonly clock: Clock, readonly ids: IdSource) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS jobs (
        id TEXT PRIMARY KEY, station TEXT NOT NULL, epoch TEXT NOT NULL, state TEXT NOT NULL,
        attempt INTEGER NOT NULL, inputs TEXT NOT NULL, params TEXT NOT NULL, outputs TEXT NOT NULL,
        cost_usd REAL NOT NULL DEFAULT 0, error TEXT, feedback TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
        run_value TEXT, idempotency_key TEXT, phase TEXT NOT NULL DEFAULT 'execute',
        proposal_only INTEGER NOT NULL DEFAULT 0, timeout_ms REAL
      );
      CREATE TABLE IF NOT EXISTS job_events (
        id TEXT PRIMARY KEY, seq INTEGER, job_id TEXT NOT NULL, kind TEXT NOT NULL, data TEXT NOT NULL, at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS job_events_kind ON job_events(job_id, kind);
      CREATE TABLE IF NOT EXISTS job_execution_locks (job_id TEXT PRIMARY KEY, pid INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS legacy_sequences (name TEXT PRIMARY KEY, value INTEGER NOT NULL);
    `);
    ensureColumn(db, "job_events", "seq", "INTEGER");
    const existing = db.query<{ id: string; seq: number | null }>("SELECT id,seq FROM job_events ORDER BY at,id").all();
    let next = existing.reduce((maximum, row) => Math.max(maximum, Number(row.seq ?? 0)), 0);
    for (const row of existing) {
      if (row.seq !== null && row.seq !== undefined) continue;
      next += 1;
      db.query("UPDATE job_events SET seq=? WHERE id=?").run(next, row.id);
    }
    if (!db.query("SELECT 1 FROM legacy_sequences WHERE name='job_events'").get()) {
      db.query("INSERT INTO legacy_sequences(name,value) VALUES ('job_events',?)").run(next);
    } else if (Number(db.query<{ value: number }>("SELECT value FROM legacy_sequences WHERE name='job_events'").get()?.value ?? 0) < next) {
      db.query("UPDATE legacy_sequences SET value=? WHERE name='job_events'").run(next);
    }
    db.exec("CREATE UNIQUE INDEX IF NOT EXISTS job_events_seq ON job_events(seq)");
    const definitions: Record<string, string> = {
      run_value: "TEXT", idempotency_key: "TEXT", phase: "TEXT NOT NULL DEFAULT 'execute'",
      proposal_only: "INTEGER NOT NULL DEFAULT 0", timeout_ms: "REAL",
    };
    const missing = () => {
      const columns = tableColumns(db, "jobs");
      return Object.keys(definitions).filter((name) => !columns.has(name));
    };
    if (missing().length) {
      db.transaction(() => {
        for (const column of missing()) db.exec(`ALTER TABLE jobs ADD COLUMN ${assertIdentifier(column, "column")} ${definitions[column]}`);
      }).immediate();
    }
  }

  create(input: Pick<Job, "station" | "epoch" | "inputs" | "params" | "runValue" | "idempotencyKey" | "proposalOnly" | "timeoutMs"> & { phase?: JobPhase }): Job {
    return this.db.transaction(() => {
      const at = utcIso(this.clock.now());
      const job: Job = { ...input, id: this.ids.new("job"), state: "PENDING", phase: input.phase ?? "execute", attempt: 1, outputs: {}, costUsd: 0, createdAt: at, updatedAt: at };
      this.db.query("INSERT INTO jobs (id,station,epoch,state,attempt,inputs,params,outputs,created_at,updated_at,run_value,idempotency_key,phase,proposal_only,timeout_ms) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
        .run(job.id, job.station, job.epoch, job.state, job.attempt, canonicalJson(job.inputs), canonicalJson(job.params), canonicalJson(job.outputs), at, at,
          job.runValue === undefined ? null : canonicalJson(job.runValue), job.idempotencyKey ?? null, job.phase, Number(Boolean(job.proposalOnly)), job.timeoutMs ?? null);
      this.event(job, "job.created", Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined)));
      return job;
    }).immediate();
  }

  get(id: string): Job {
    const row = this.db.query<JobRow>("SELECT * FROM jobs WHERE id = ?").get(id);
    if (!row) throw new FactoryError("JOB_NOT_FOUND", `找不到 job ${id}`, { jobId: id });
    if (row.phase !== "propose" && row.phase !== "execute") throw new FactoryError("PHASE_INVALID", "无效的 Job 阶段", { jobId: id, phase: row.phase });
    return {
      id: row.id, station: row.station, epoch: row.epoch, state: row.state, phase: row.phase, attempt: Number(row.attempt),
      inputs: JSON.parse(row.inputs), params: JSON.parse(row.params), outputs: JSON.parse(row.outputs),
      costUsd: Number(row.cost_usd), error: row.error ? JSON.parse(row.error) : undefined,
      feedback: row.feedback ?? undefined, createdAt: row.created_at, updatedAt: row.updated_at,
      ...(row.run_value ? { runValue: JSON.parse(row.run_value) } : {}),
      ...(row.idempotency_key === null ? {} : { idempotencyKey: row.idempotency_key }),
      ...(row.proposal_only === true || row.proposal_only === 1 || row.proposal_only === "1" ? { proposalOnly: true } : {}),
      ...(row.timeout_ms === null ? {} : { timeoutMs: Number(row.timeout_ms) }),
    };
  }

  transition(id: string, state: JobState, patch: JobPatch = {}): Job {
    return this.db.transaction(() => {
      const before = this.get(id);
      if (before.proposalOnly && patch.phase === "execute") {
        throw new FactoryError("JOB_STATE_INVALID", "试运行任务只可执行方案阶段", { jobId: id, state: before.state });
      }
      const phaseSwitch = before.phase === "propose" && patch.phase === "execute" && state === "PROVISIONING" &&
        (before.state === "RUNNING" || before.state === "AWAITING_APPROVAL" || before.state === "AWAITING_FOREMAN");
      const proposalComplete = before.proposalOnly && before.phase === "propose" && state === "SEALED" &&
        (before.state === "RUNNING" || before.state === "AWAITING_APPROVAL" || before.state === "AWAITING_FOREMAN");
      if (!phaseSwitch && !proposalComplete) ensureEdge(before, state);
      const retry = state === "PENDING";
      const { external, ...changes } = patch;
      const job: Job = {
        ...before, ...changes, state,
        attempt: before.attempt + Number(retry),
        error: retry || state === "SEALED" ? undefined : patch.error ?? before.error,
        updatedAt: utcIso(this.clock.now()),
      };
      this.db.query("UPDATE jobs SET state=?,attempt=?,phase=?,outputs=?,cost_usd=?,error=?,feedback=?,updated_at=? WHERE id=?")
        .run(state, job.attempt, job.phase, canonicalJson(job.outputs), job.costUsd, job.error ? canonicalJson(job.error) : null, job.feedback ?? null, job.updatedAt, id);
      this.event(job, "job.state", { from: before.state, to: state, attempt: job.attempt,
        ...(state === "REJECTED" || patch.error?.code === "GATE_REJECTED" ? { gate_rejected: patch.error?.code === "GATE_REJECTED" } : {}) });
      if (job.phase !== before.phase) this.event(job, "job.phase", { from: before.phase, to: job.phase, attempt: job.attempt });
      if (state === "SEALED") {
        const provenance = external ? { external, station: job.station, params: job.params } : {};
        this.event(job, "job.sealed", { outputs: job.outputs, ...provenance });
        for (const [port, beans] of Object.entries(job.outputs)) {
          beans.forEach((bean, index) => this.event(job, "bean.sealed", { port, bean, index, ...provenance }));
        }
      }
      return job;
    }).immediate();
  }

  countTransitions(id: string, state: JobState): number {
    return this.db.query<{ data: string }>(
      "SELECT data FROM job_events WHERE job_id = ? AND kind = 'job.state'",
    ).all(id).filter((row) => {
      try { return (JSON.parse(row.data) as Record<string, unknown>).to === state; }
      catch { return false; }
    }).length;
  }

  acquireExecution(id: string): void {
    this.db.transaction(() => {
      const lock = this.db.query<{ pid: number }>("SELECT pid FROM job_execution_locks WHERE job_id = ?").get(id);
      if (lock) {
        try {
          process.kill(lock.pid, 0);
          throw new FactoryError("JOB_STATE_INVALID", "工位已有执行进程", { jobId: id });
        } catch (error) {
          if ((error as { code?: unknown }).code !== "ESRCH") throw error;
        }
      }
      const updated = this.db.query("UPDATE job_execution_locks SET pid=? WHERE job_id=?").run(process.pid, id);
      if (!updated.changes) this.db.query("INSERT INTO job_execution_locks (job_id,pid) VALUES (?,?)").run(id, process.pid);
    }).immediate();
  }

  releaseExecution(id: string): void {
    this.db.query("DELETE FROM job_execution_locks WHERE job_id = ? AND pid = ?").run(id, process.pid);
  }

  private event(job: Job, kind: string, data: unknown): void {
    appendJobEvent(this.db, this.ids, job.id, kind, data, utcIso(this.clock.now()));
  }
}
