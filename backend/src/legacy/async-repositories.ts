import type { AsyncStateDatabase } from "../state-database";
import { assertIdentifier, insertIgnore } from "../sql";
import { FactoryError } from "./errors";
import { canonicalBytes, canonicalJson, digestBytes, type Clock, type IdSource, utcIso } from "./foundation";
import { ensureEdge, type Job, type JobPhase, type JobState } from "./jobs";

type JobRow = {
  id: string; station: string; epoch: string; state: JobState; attempt: number;
  inputs: string; params: string; outputs: string; cost_usd: number;
  error: string | null; feedback: string | null; created_at: string; updated_at: string;
  run_value: string | null; idempotency_key: string | null; phase: JobPhase;
  proposal_only: number | string | boolean; timeout_ms: number | null;
};

const serviceOperationKey = "execute";
type ServiceOperationState = "prepared" | "submitting" | "submitted" | "polling" | "fetching" | "completed" | "outcome_unknown";
type ServiceOperation = {
  state: ServiceOperationState; task_id: string | null; request_digest: string; provider_digest: string;
};
type ServiceOutput = { path: string; digest: string };

function decode(row: JobRow): Job {
  return {
    id: row.id, station: row.station, epoch: row.epoch, state: row.state, phase: row.phase,
    attempt: Number(row.attempt), inputs: JSON.parse(row.inputs), params: JSON.parse(row.params),
    outputs: JSON.parse(row.outputs), costUsd: Number(row.cost_usd),
    error: row.error ? JSON.parse(row.error) : undefined, feedback: row.feedback ?? undefined,
    createdAt: row.created_at, updatedAt: row.updated_at,
    ...(row.run_value ? { runValue: JSON.parse(row.run_value) } : {}),
    ...(row.idempotency_key === null ? {} : { idempotencyKey: row.idempotency_key }),
    ...(Boolean(row.proposal_only) ? { proposalOnly: true } : {}),
    ...(row.timeout_ms === null ? {} : { timeoutMs: Number(row.timeout_ms) }),
  };
}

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
    if (character === "'" || character === '"' || character === "`") {
      quote = character;
      continue;
    }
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

function errorText(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const detail = "detail" in error && error.detail && typeof error.detail === "object" && "reason" in error.detail
    ? String(error.detail.reason) : "";
  return `${error.message} ${detail}`;
}

/**
 * Promise-only Legacy job repository.
 *
 * The station compatibility classes still expose synchronous APIs for local
 * callers. Production async control planes use this repository so a remote
 * Bun.SQL provider never crosses the synchronous StateDatabase boundary.
 */
export class AsyncJobRepository {
  constructor(readonly db: AsyncStateDatabase, readonly clock: Clock, readonly ids: IdSource) {}

  static async open(db: AsyncStateDatabase, clock: Clock, ids: IdSource): Promise<AsyncJobRepository> {
    const repository = new AsyncJobRepository(db, clock, ids);
    await repository.init();
    return repository;
  }

  async init(): Promise<void> {
    const schema = `
      CREATE TABLE IF NOT EXISTS jobs (
        id TEXT PRIMARY KEY, station TEXT NOT NULL, epoch TEXT NOT NULL, state TEXT NOT NULL,
        attempt INTEGER NOT NULL, inputs TEXT NOT NULL, params TEXT NOT NULL, outputs TEXT NOT NULL,
        cost_usd REAL NOT NULL DEFAULT 0, error TEXT, feedback TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
        run_value TEXT, idempotency_key TEXT, phase VARCHAR(255) NOT NULL DEFAULT 'execute',
        proposal_only INTEGER NOT NULL DEFAULT 0, timeout_ms REAL
      );
      CREATE TABLE IF NOT EXISTS job_events (
        id TEXT PRIMARY KEY, seq INTEGER, job_id TEXT NOT NULL, kind TEXT NOT NULL, data TEXT NOT NULL, at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS legacy_sequences (name TEXT PRIMARY KEY, value INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS service_operations (
        job_id VARCHAR(255) NOT NULL, operation_key VARCHAR(64) NOT NULL, request_digest VARCHAR(71) NOT NULL,
        provider_digest VARCHAR(71) NOT NULL, state VARCHAR(32) NOT NULL, idempotency_key VARCHAR(71) NOT NULL,
        task_id TEXT, outputs TEXT NOT NULL, error TEXT, updated_at VARCHAR(64) NOT NULL,
        PRIMARY KEY(job_id,operation_key)
      );
    `;
    // Execute one statement per provider call. Bun.SQL accepts a single
    // statement for PostgreSQL and MySQL, and SQLite remains compatible with
    // the same path. The splitter only recognizes quoted SQL text, which is
    // sufficient for this fixed schema.
    const schemaSql = this.db.dialect === "mysql"
      ? schema.replace(/\bTEXT\b/g, "LONGTEXT")
        .replace(/\b(id|station|epoch|job_id|kind|at|name|phase)\s+LONGTEXT\b/gi, "$1 VARCHAR(255)")
        .replace(/\bstate LONGTEXT\b/gi, "state VARCHAR(32)")
        .replace(/\bupdated_at LONGTEXT\b/gi, "updated_at VARCHAR(64)")
        .replace(/LONGTEXT NOT NULL DEFAULT '[^']*'/gi, "LONGTEXT NOT NULL")
      : schema;
    for (const statement of splitSqlScript(schemaSql)) await this.db.exec(statement);
    for (const [name, definition] of [
      ["seq", "INTEGER"],
      ["run_value", "TEXT"],
      ["idempotency_key", "TEXT"],
      ["phase", this.db.dialect === "mysql" ? "VARCHAR(255) NOT NULL DEFAULT 'execute'" : "TEXT NOT NULL DEFAULT 'execute'"],
      ["proposal_only", "INTEGER NOT NULL DEFAULT 0"],
      ["timeout_ms", "REAL"],
    ] as const) {
      try {
        const table = name === "seq" ? "job_events" : "jobs";
        await this.db.exec(`ALTER TABLE ${assertIdentifier(table, "table")} ADD COLUMN ${assertIdentifier(name, "column")} ${definition}`);
      } catch (error) {
        if (!/duplicate column|column .* already exists|duplicate field/i.test(errorText(error))) throw error;
      }
    }
    await this.db.query("INSERT INTO legacy_sequences(name,value) VALUES (?,?)").run("job_events", 0).catch(() => undefined);
    const maxEvent = await this.db.query<{ value: number }>("SELECT COALESCE(MAX(seq),0) AS value FROM job_events").get();
    const currentEvent = await this.db.query<{ value: number }>("SELECT value FROM legacy_sequences WHERE name=?").get("job_events");
    if (Number(maxEvent?.value ?? 0) > Number(currentEvent?.value ?? 0)) {
      await this.db.query("UPDATE legacy_sequences SET value=? WHERE name=?").run(Number(maxEvent?.value ?? 0), "job_events");
    }
  }

  private async getWith(db: AsyncStateDatabase, id: string): Promise<Job> {
    const row = await db.query<JobRow>("SELECT * FROM jobs WHERE id=?").get(id);
    if (!row) throw new FactoryError("JOB_NOT_FOUND", `找不到 job ${id}`, { jobId: id });
    if (row.phase !== "propose" && row.phase !== "execute") throw new FactoryError("PHASE_INVALID", "无效的 Job 阶段", { jobId: id, phase: row.phase });
    return decode(row);
  }

  async get(id: string): Promise<Job> { return this.getWith(this.db, id); }

  async appendEvent(jobId: string, kind: string, data: unknown): Promise<void> {
    await this.db.transaction((db) => this.event(db, jobId, kind, data, utcIso(this.clock.now())));
  }

  async countTransitions(jobId: string, state: JobState): Promise<number> {
    const rows = await this.db.query<{ data: string }>("SELECT data FROM job_events WHERE job_id=? AND kind='job.state'").all(jobId);
    return rows.filter((row) => JSON.parse(row.data).to === state).length;
  }

  private async legacyServiceOperation(jobId: string): Promise<{ state: ServiceOperationState; taskId: string | null }> {
    const rows = await this.db.query<{ kind: string; data: string }>("SELECT kind,data FROM job_events WHERE job_id=? AND kind IN ('service.submit.started','service.submit') ORDER BY seq").all(jobId);
    const unmatched = new Map<unknown, number>();
    const tasks = new Set<string>();
    for (const row of rows) {
      const event = JSON.parse(row.data);
      const pending = unmatched.get(event.attempt) ?? 0;
      if (row.kind === "service.submit" && typeof event.task_id === "string" && event.task_id) {
        tasks.add(event.task_id);
        if (pending === 1) unmatched.delete(event.attempt);
        if (pending > 1) unmatched.set(event.attempt, pending - 1);
      } else {
        unmatched.set(event.attempt, pending + 1);
      }
    }
    if (unmatched.size || tasks.size > 1) return { state: "outcome_unknown", taskId: null };
    const taskId = tasks.values().next().value ?? null;
    return { state: taskId ? "submitted" : "prepared", taskId };
  }

  async prepareServiceOperation(jobId: string, requestDigest: string, providerDigest: string): Promise<ServiceOperation> {
    const dialect = this.db.dialect ?? "sqlite";
    const select = "SELECT state,task_id,request_digest,provider_digest FROM service_operations WHERE job_id=? AND operation_key=?";
    const sql = dialect === "sqlite" ? select : select + " FOR UPDATE";
    const operation = await this.db.query<ServiceOperation>(sql).get(jobId, serviceOperationKey);
    if (operation) {
      if (operation.request_digest !== requestDigest || operation.provider_digest !== providerDigest) {
        throw new FactoryError("SERVICE_OPERATION_CONFLICT", "服务操作的请求或供应商配置已变化", { job: jobId });
      }
      return operation;
    }
    const { state, taskId } = await this.legacyServiceOperation(jobId);
    const columns = ["job_id", "operation_key", "request_digest", "provider_digest", "state", "idempotency_key", "task_id", "outputs", "error", "updated_at"];
    await this.db.query(insertIgnore(dialect, "service_operations", columns, ["job_id", "operation_key"]))
      .run(jobId, serviceOperationKey, requestDigest, providerDigest, state, digestBytes(canonicalBytes([jobId, serviceOperationKey])),
        taskId, "[]", state === "outcome_unknown" ? canonicalJson({ code: "SERVICE_OUTCOME_UNKNOWN" }) : null, utcIso(this.clock.now()));
    const stored = await this.db.query<ServiceOperation>(sql).get(jobId, serviceOperationKey);
    if (!stored || stored.request_digest !== requestDigest || stored.provider_digest !== providerDigest) {
      throw new FactoryError("SERVICE_OPERATION_CONFLICT", "服务操作无法使用当前请求或供应商配置", { job: jobId });
    }
    return stored;
  }

  async assertServiceAttempt(jobId: string, attempt: number, state: "RUNNING" | "GATING"): Promise<void> {
    const select = "SELECT id FROM jobs WHERE id=? AND state=? AND attempt=?";
    const active = await this.db.query(this.db.dialect === "sqlite" || !this.db.dialect ? select : select + " FOR UPDATE").get(jobId, state, attempt);
    if (!active) throw new FactoryError("SERVICE_OPERATION_CONFLICT", "服务工位尝试已失效", { job: jobId, attempt });
  }

  async serviceOperationState(jobId: string): Promise<ServiceOperationState | undefined> {
    return (await this.db.query<{ state: ServiceOperationState }>("SELECT state FROM service_operations WHERE job_id=? AND operation_key=?")
      .get(jobId, serviceOperationKey))?.state;
  }

  async serviceOutputCheckpoint(jobId: string): Promise<{ complete: boolean; outputs: ServiceOutput[] } | undefined> {
    const operation = await this.db.query<{ state: ServiceOperationState; outputs: string }>(
      "SELECT state,outputs FROM service_operations WHERE job_id=? AND operation_key=? AND task_id IS NOT NULL",
    ).get(jobId, serviceOperationKey);
    return operation ? { complete: operation.state === "completed", outputs: JSON.parse(operation.outputs) } : undefined;
  }

  async hasServiceSubmission(jobId: string): Promise<boolean> {
    return ((await this.serviceOperationState(jobId)) ?? (await this.legacyServiceOperation(jobId)).state) !== "prepared";
  }

  async beginServiceSubmission(jobId: string, attempt: number): Promise<boolean> {
    const updated = await this.db.query("UPDATE service_operations SET state='submitting',updated_at=? WHERE job_id=? AND operation_key=? AND state='prepared'")
      .run(utcIso(this.clock.now()), jobId, serviceOperationKey);
    if (!updated.changes) return false;
    await this.appendEvent(jobId, "service.submit.started", { job: jobId, attempt });
    return true;
  }

  async recordServiceTask(jobId: string, attempt: number, taskId: string, endpoint: { method: string; path: string }): Promise<void> {
    const updated = await this.db.query("UPDATE service_operations SET state='submitted',task_id=?,updated_at=? WHERE job_id=? AND operation_key=? AND state='submitting'")
      .run(taskId, utcIso(this.clock.now()), jobId, serviceOperationKey);
    if (!updated.changes) throw new FactoryError("SERVICE_OPERATION_CONFLICT", "服务提交认领已失效", { job: jobId });
    await this.appendEvent(jobId, "service.submit", { job: jobId, attempt, task_id: taskId, ...endpoint });
  }

  async markServiceOutcomeUnknown(jobId: string): Promise<void> {
    const updated = await this.db.query("UPDATE service_operations SET state='outcome_unknown',error=?,updated_at=? WHERE job_id=? AND operation_key=? AND state='submitting'")
      .run(canonicalJson({ code: "SERVICE_OUTCOME_UNKNOWN" }), utcIso(this.clock.now()), jobId, serviceOperationKey);
    if (updated.changes) await this.appendEvent(jobId, "service.outcome_unknown", { job: jobId, operation_key: serviceOperationKey });
  }

  async recordServiceProgress(jobId: string, taskId: string, state: "polling" | "fetching" | "completed", outputs: ServiceOutput[] = []): Promise<void> {
    const updated = await this.db.query("UPDATE service_operations SET state=?,outputs=?,updated_at=? WHERE job_id=? AND operation_key=? AND task_id=?")
      .run(state, canonicalJson(outputs), utcIso(this.clock.now()), jobId, serviceOperationKey, taskId);
    // A repeat poll/fetch can write the same values at the same clock tick.
    if (!updated.changes) {
      const row = await this.db.query("SELECT 1 FROM service_operations WHERE job_id=? AND operation_key=? AND task_id=?").get(jobId, serviceOperationKey, taskId);
      if (!row) throw new FactoryError("SERVICE_OPERATION_CONFLICT", "服务任务 ID 已变化", { job: jobId });
    }
    if (state === "completed") await this.appendEvent(jobId, "service.fetch", { job: jobId, count: outputs.length });
  }

  async create(input: Pick<Job, "station" | "epoch" | "inputs" | "params" | "runValue" | "idempotencyKey" | "proposalOnly" | "timeoutMs"> & { phase?: JobPhase }): Promise<Job> {
    return this.db.transaction(async (db) => {
      const at = utcIso(this.clock.now());
      const job: Job = { ...input, id: this.ids.new("job"), state: "PENDING", phase: input.phase ?? "execute", attempt: 1, outputs: {}, costUsd: 0, createdAt: at, updatedAt: at };
      await db.query("INSERT INTO jobs (id,station,epoch,state,attempt,inputs,params,outputs,created_at,updated_at,run_value,idempotency_key,phase,proposal_only,timeout_ms) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
        .run(job.id, job.station, job.epoch, job.state, job.attempt, canonicalJson(job.inputs), canonicalJson(job.params), canonicalJson(job.outputs), at, at,
          job.runValue === undefined ? null : canonicalJson(job.runValue), job.idempotencyKey ?? null, job.phase, Number(Boolean(job.proposalOnly)), job.timeoutMs ?? null);
      await this.event(db, job.id, "job.created", Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined)), at);
      return job;
    });
  }

  async transition(id: string, state: JobState, patch: Partial<Pick<Job, "error" | "feedback" | "outputs" | "costUsd" | "phase">> & { external?: boolean } = {}): Promise<Job> {
    try {
      return await this.db.transaction(async (db) => {
      const before = await this.getWith(db, id);
      if (before.proposalOnly && patch.phase === "execute") throw new FactoryError("JOB_STATE_INVALID", "试运行任务只可执行方案阶段", { jobId: id, state: before.state });
      const phaseSwitch = before.phase === "propose" && patch.phase === "execute" && state === "PROVISIONING" &&
        (before.state === "RUNNING" || before.state === "AWAITING_APPROVAL" || before.state === "AWAITING_FOREMAN");
      const proposalComplete = before.proposalOnly && before.phase === "propose" && state === "SEALED" &&
        (before.state === "RUNNING" || before.state === "AWAITING_APPROVAL" || before.state === "AWAITING_FOREMAN");
      if (!phaseSwitch && !proposalComplete) ensureEdge(before, state);
      const retry = state === "PENDING";
      const { external, ...fields } = patch;
      const job: Job = {
        ...before, ...fields, state,
        attempt: before.attempt + Number(retry),
        error: retry || state === "SEALED" ? undefined : patch.error ?? before.error,
        updatedAt: utcIso(this.clock.now()),
      };
      const changed = await db.query("UPDATE jobs SET state=?,attempt=?,phase=?,outputs=?,cost_usd=?,error=?,feedback=?,updated_at=? WHERE id=? AND state=? AND attempt=? AND phase=?")
        .run(state, job.attempt, job.phase, canonicalJson(job.outputs), job.costUsd, job.error ? canonicalJson(job.error) : null, job.feedback ?? null, job.updatedAt, id, before.state, before.attempt, before.phase);
      if (!changed.changes) throw new FactoryError("JOB_STATE_INVALID", "任务已由其他执行者推进", { jobId: id, state });
      await this.event(db, id, "job.state", { from: before.state, to: state, attempt: job.attempt,
        ...(state === "REJECTED" || patch.error?.code === "GATE_REJECTED" ? { gate_rejected: patch.error?.code === "GATE_REJECTED" } : {}) }, job.updatedAt);
      if (job.phase !== before.phase) await this.event(db, id, "job.phase", { from: before.phase, to: job.phase, attempt: job.attempt }, job.updatedAt);
      if (state === "SEALED") await this.event(db, id, "job.sealed", { outputs: job.outputs, ...(external ? { external, station: job.station, params: job.params } : {}) }, job.updatedAt);
        return job;
      });
    } catch (error) {
      // Bun.SQL provider transactions wrap callback failures in a provider
      // error. Restore the repository-level state error so callers do not
      // lose the domain boundary when the transaction rolls back.
      const reason = error && typeof error === "object" && "detail" in error
        && (error as { detail?: { reason?: unknown } }).detail?.reason;
      if (typeof reason === "string" && reason.startsWith("不能从 ")) {
        throw new FactoryError("JOB_STATE_INVALID", reason, { jobId: id, state });
      }
      throw error;
    }
  }

  private async event(db: AsyncStateDatabase, jobId: string, kind: string, data: unknown, at: string): Promise<void> {
    const dialect = db.dialect === "postgres" || db.dialect === "mysql" ? db.dialect : "sqlite";
    await db.query(insertIgnore(dialect, "legacy_sequences", ["name", "value"], ["name"], ["?", "?"])).run("job_events", 0);
    const row = await db.query<{ value: number }>(dialect === "postgres" || dialect === "mysql"
      ? "SELECT value FROM legacy_sequences WHERE name=? FOR UPDATE"
      : "SELECT value FROM legacy_sequences WHERE name=?").get("job_events");
    const seq = Number(row?.value ?? 0) + 1;
    if (!seq) throw new FactoryError("JOB_STATE_INVALID", "无法分配 job event 序号", { jobId });
    await db.query("UPDATE legacy_sequences SET value=? WHERE name=?").run(seq, "job_events");
    await db.query("INSERT INTO job_events (id,seq,job_id,kind,data,at) VALUES (?,?,?,?,?,?)")
      .run(this.ids.new("event"), seq, jobId, kind, canonicalJson(data), at);
  }
}
