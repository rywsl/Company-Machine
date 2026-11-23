import type { AsyncStateDatabase } from "../state-database";
import { FactoryError } from "./errors";
import { canonicalJson, type Clock, type IdSource, randomUuid, utcIso } from "./foundation";
import type { Approval, ApprovalDecision, ApprovalRoute, ApprovalStatus } from "./approvals";

type ApprovalRow = {
  id: string; job_id: string; attempt: number; request_id: string; phase: "in_run" | "propose";
  kind: string; summary: string; cost_usd: number; status: ApprovalStatus | "timed_out"; route: ApprovalRoute;
  payload: string; deadline: string | null; decision: ApprovalDecision | null; decided_by: string | null;
  note: string; created_at: string; decided_at: string | null;
};
export type AsyncApprovalInput = {
  jobId: string; attempt: number; requestId?: string; phase: "in_run" | "propose";
  route: ApprovalRoute; kind: string; summary: string; costUsd: number;
  payload: Record<string, unknown>; deadline?: string | null; note?: string;
};

const secretPattern = /\b(api[_-]?key|secret|token|password|authorization|cookie)(\s*[:=]\s*)(?:bearer\s+)?(?:"[^"]*"|\S+)/gi;
function redact(value: unknown): unknown {
  if (typeof value === "string") return value.replace(secretPattern, "$1$2[REDACTED]");
  if (Array.isArray(value)) return value.map(redact);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, /api[_-]?key|secret|token|password|authorization|cookie/i.test(key) ? "[REDACTED]" : redact(item)]));
  return value;
}
function decode(row: ApprovalRow): Approval {
  const timedOut = row.status === "timed_out";
  const stored = JSON.parse(row.payload);
  const payload = row.phase === "propose"
    ? { summary: row.summary, cost_estimate_usd: row.cost_usd, time_estimate_s: 0, ...stored }
    : { kind: row.kind, summary: row.summary, cost_usd: row.cost_usd, ...stored };
  return {
    id: row.id, jobId: row.job_id, attempt: Number(row.attempt), requestId: row.request_id, phase: row.phase,
    status: timedOut ? "denied" : row.status, route: row.route, payload,
    deadline: row.deadline, decision: timedOut ? "deny" : row.decision, decidedBy: timedOut ? "timeout" : row.decided_by,
    note: row.note, createdAt: row.created_at, decidedAt: row.decided_at,
  } as Approval;
}

function splitSqlScript(script: string): string[] {
  return script.split(";").map((item) => item.trim()).filter(Boolean);
}

/** Promise-only persistence boundary for Legacy approval requests and votes. */
export class AsyncApprovalRepository {
  private actorColumn: "by_actor" | "by" = "by_actor";
  constructor(readonly db: AsyncStateDatabase, readonly clock: Clock, readonly ids?: IdSource) {}

  static async open(db: AsyncStateDatabase, clock: Clock, ids?: IdSource): Promise<AsyncApprovalRepository> {
    const repository = new AsyncApprovalRepository(db, clock, ids);
    await repository.init();
    return repository;
  }

  async init(): Promise<void> {
    const schema = `
      CREATE TABLE IF NOT EXISTS approvals (id VARCHAR(255) PRIMARY KEY, job_id VARCHAR(255) NOT NULL, attempt BIGINT NOT NULL, request_id VARCHAR(255) NOT NULL, phase VARCHAR(32) NOT NULL, kind VARCHAR(255) NOT NULL, summary TEXT NOT NULL, cost_usd DOUBLE NOT NULL, status VARCHAR(32) NOT NULL, route VARCHAR(32) NOT NULL, payload TEXT NOT NULL, deadline VARCHAR(64), decision VARCHAR(16), decided_by VARCHAR(255), note TEXT NOT NULL, created_at VARCHAR(64) NOT NULL, decided_at VARCHAR(64));
      CREATE TABLE IF NOT EXISTS approval_votes (approval_id VARCHAR(255) NOT NULL, runtime VARCHAR(255) NOT NULL, by_actor VARCHAR(255) NOT NULL, decision VARCHAR(16) NOT NULL, note TEXT NOT NULL, at VARCHAR(64) NOT NULL, PRIMARY KEY(approval_id,runtime));
    `;
    const schemaSql = this.db.dialect === "postgres" ? schema.replace(/\bDOUBLE\b/g, "DOUBLE PRECISION") : schema;
    for (const statement of splitSqlScript(schemaSql)) await this.db.exec(statement);
    const columns = this.db.dialect === "postgres"
      ? await this.db.query<{ name: string }>("SELECT column_name AS name FROM information_schema.columns WHERE table_schema=current_schema() AND table_name=?").all("approval_votes")
      : this.db.dialect === "mysql"
        ? await this.db.query<{ name: string }>("SELECT COLUMN_NAME AS name FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=?").all("approval_votes")
        : await this.db.query<{ name: string }>("PRAGMA table_info(approval_votes)").all();
    const names = new Set(columns.map((column) => column.name));
    if (!names.has("by_actor") && names.has("by")) this.actorColumn = "by";
    if (!names.has("by_actor") && !names.has("by")) {
      try { await this.db.exec("ALTER TABLE approval_votes ADD COLUMN by_actor VARCHAR(255)"); }
      catch (error) { const text = error instanceof Error ? error.message : String(error); if (!/already exists|duplicate/i.test(text)) throw error; }
    }
    try {
      await this.db.exec(this.db.dialect === "mysql" ? "CREATE UNIQUE INDEX approvals_request ON approvals(request_id)" : "CREATE UNIQUE INDEX IF NOT EXISTS approvals_request ON approvals(request_id)");
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      // The synchronous legacy schema used TEXT for request_id. MySQL cannot
      // index an unbounded TEXT column, so normalize that historical column at
      // the async repository boundary before creating the idempotency index.
      if (this.db.dialect === "mysql" && /BLOB\/TEXT column .* used in key specification/i.test(text)) {
        await this.db.exec("ALTER TABLE approvals MODIFY COLUMN request_id VARCHAR(255) NOT NULL");
        await this.db.exec("CREATE UNIQUE INDEX approvals_request ON approvals(request_id)");
      } else if (!/duplicate|already exists/i.test(text)) throw error;
    }
  }

  async get(id: string): Promise<Approval> {
    const row = await this.db.query<ApprovalRow>("SELECT * FROM approvals WHERE id=?").get(id);
    if (!row) throw new FactoryError("APPROVAL_NOT_FOUND", "找不到审批", { approvalId: id });
    return decode(row);
  }

  async open(input: AsyncApprovalInput): Promise<Approval> {
    if (!input.requestId && input.phase === "in_run") throw new FactoryError("APPROVAL_PAYLOAD_INVALID", "in_run 审批需要 requestId");
    if (!Number.isFinite(input.costUsd) || input.costUsd < 0) throw new FactoryError("APPROVAL_PAYLOAD_INVALID", "审批费用必须为有限非负数");
    const requestId = input.requestId ?? this.ids?.new("a") ?? randomUuid();
    const payload = redact(input.payload);
    try {
      return await this.db.transaction(async (db) => {
        const existing = await db.query<ApprovalRow>("SELECT * FROM approvals WHERE request_id=?").get(requestId);
        if (existing) {
          if (existing.job_id !== input.jobId || existing.attempt !== input.attempt || canonicalJson(JSON.parse(existing.payload)) !== canonicalJson(payload)) {
            throw new FactoryError("APPROVAL_PAYLOAD_INVALID", "审批请求标识已用于其他载荷", { approvalId: existing.id });
          }
          return decode(existing);
        }
        const id = this.ids?.new("a") ?? randomUuid();
        const now = utcIso(this.clock.now());
        await db.query("INSERT INTO approvals(id,job_id,attempt,request_id,phase,kind,summary,cost_usd,status,route,payload,deadline,note,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
          .run(id, input.jobId, input.attempt, requestId, input.phase, input.kind, input.summary, input.costUsd, "pending", input.route, canonicalJson(payload), input.deadline ?? null, input.note ?? "", now);
        return this.getWith(db, id);
      });
    } catch (error) {
      if (error instanceof FactoryError) throw error;
      const duplicate = error instanceof Error && /duplicate|unique|constraint/i.test(error.message);
      if (duplicate) {
        const existing = await this.db.query<ApprovalRow>("SELECT * FROM approvals WHERE request_id=?").get(requestId);
        if (existing) {
          if (existing.job_id !== input.jobId || existing.attempt !== input.attempt || canonicalJson(JSON.parse(existing.payload)) !== canonicalJson(payload)) {
            throw new FactoryError("APPROVAL_PAYLOAD_INVALID", "审批请求标识已用于其他载荷", { approvalId: existing.id });
          }
          return decode(existing);
        }
      }
      throw error;
    }
  }

  async decide(id: string, decision: ApprovalDecision, options: { by: string; note?: string }): Promise<Approval> {
    const by = options.by?.trim();
    if (!by || by.toLowerCase() === "auto" || by.toLowerCase() === "timeout") throw new FactoryError("APPROVAL_BY_INVALID", "审批需要有效的决定者", { approvalId: id });
    return this.db.transaction(async (db) => {
      const current = await this.getWith(db, id);
      if (current.status !== "pending") throw new FactoryError("APPROVAL_STATE_INVALID", "审批不在可决定状态", { approvalId: id, status: current.status });
      const at = utcIso(this.clock.now());
      if (current.deadline && Date.parse(current.deadline) <= Date.parse(at)) {
        await db.query("UPDATE approvals SET status='timed_out',decision='deny',decided_by='timeout',note=?,decided_at=? WHERE id=?").run("APPROVAL_TIMEOUT", at, id);
      } else {
        await db.query("UPDATE approvals SET status=?,decision=?,decided_by=?,note=?,decided_at=? WHERE id=? AND status='pending'")
          .run(decision === "approve" ? "approved" : "denied", decision, by, redact(options.note ?? ""), at, id);
      }
      return this.getWith(db, id);
    });
  }

  async expireDue(filter: { jobId?: string; attempt?: number } = {}): Promise<string[]> {
    const rows = await this.db.query<ApprovalRow>("SELECT * FROM approvals WHERE status='pending' AND deadline IS NOT NULL AND deadline<=? AND (? IS NULL OR job_id=?) AND (? IS NULL OR attempt=?) ORDER BY id")
      .all(utcIso(this.clock.now()), filter.jobId ?? null, filter.jobId ?? null, filter.attempt ?? null, filter.attempt ?? null);
    const ids: string[] = [];
    for (const row of rows) { await this.decideTimeout(row.id); ids.push(row.id); }
    return ids;
  }

  async list(filter: { jobId?: string; attempt?: number; status?: ApprovalStatus } = {}): Promise<Approval[]> {
    const statusClause = filter.status === "denied" ? "(? IS NULL OR status IN ('denied','timed_out'))" : "(? IS NULL OR status=?)";
    const sql = `SELECT * FROM approvals WHERE (? IS NULL OR job_id=?) AND (? IS NULL OR attempt=?) AND ${statusClause} ORDER BY created_at,id`;
    const params = filter.status === "denied"
      ? [filter.jobId ?? null, filter.jobId ?? null, filter.attempt ?? null, filter.attempt ?? null, filter.status]
      : [filter.jobId ?? null, filter.jobId ?? null, filter.attempt ?? null, filter.attempt ?? null, filter.status ?? null, filter.status ?? null];
    const rows = await this.db.query<ApprovalRow>(sql).all(...params);
    return rows.map(decode);
  }

  async votes(approvalId: string): Promise<Array<{ approvalId: string; runtime: string; by: string; decision: ApprovalDecision; note: string; at: string }>> {
    const actor = this.actorColumn === "by" ? (this.db.dialect === "mysql" ? "`by`" : this.db.dialect === "postgres" ? '"by"' : "by") : "by_actor";
    return this.db.query<{ approvalId: string; runtime: string; by: string; decision: ApprovalDecision; note: string; at: string }>(`SELECT approval_id AS approvalId,runtime,${actor} AS by,decision,note,at FROM approval_votes WHERE approval_id=? ORDER BY runtime`).all(approvalId);
  }

  private async getWith(db: AsyncStateDatabase, id: string): Promise<Approval> {
    const row = await db.query<ApprovalRow>("SELECT * FROM approvals WHERE id=?").get(id);
    if (!row) throw new FactoryError("APPROVAL_NOT_FOUND", "找不到审批", { approvalId: id });
    return decode(row);
  }

  private async decideTimeout(id: string): Promise<void> {
    await this.db.query("UPDATE approvals SET status='timed_out',decision='deny',decided_by='timeout',note='APPROVAL_TIMEOUT',decided_at=? WHERE id=? AND status='pending'").run(utcIso(this.clock.now()), id);
  }
}
