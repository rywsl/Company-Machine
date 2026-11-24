import { asyncTableColumns, type AsyncStateDatabase } from "../state-database";
import { approvalReviewQuorum } from "./approvals";
import { FactoryError } from "./errors";
import { canonicalJson, type Clock, type IdSource, randomUuid, utcIso } from "./foundation";
import type { Approval, ApprovalDecision, ApprovalRoute, ApprovalStatus } from "./approvals";
import type { Snapshot } from "./snapshot";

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
  automaticDecision?: ApprovalDecision;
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
    const names = await asyncTableColumns(this.db, "approval_votes");
    if (!names.has("by_actor") && names.has("by")) this.actorColumn = "by";
    if (!names.has("by_actor") && !names.has("by")) {
      try { await this.db.exec("ALTER TABLE approval_votes ADD COLUMN by_actor VARCHAR(255)"); }
      catch (error) { const text = error instanceof Error ? error.message : String(error); if (!/already exists|duplicate/i.test(text)) throw error; }
    }
    if (this.db.dialect === "mysql") {
      const column = await this.db.query<{ data_type: string }>("SELECT DATA_TYPE AS data_type FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=? AND COLUMN_NAME=?")
        .get("approvals", "request_id");
      if (column?.data_type.endsWith("text")) {
        await this.db.exec("ALTER TABLE approvals MODIFY COLUMN request_id VARCHAR(255) NOT NULL");
      }
      const findIndex = () => this.db.query("SELECT 1 FROM INFORMATION_SCHEMA.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=? AND INDEX_NAME=?")
        .get("approvals", "approvals_request");
      if (!await findIndex()) {
        try { await this.db.exec("CREATE UNIQUE INDEX approvals_request ON approvals(request_id)"); }
        catch (error) { if (!await findIndex()) throw error; }
      }
    } else {
      await this.db.exec("CREATE UNIQUE INDEX IF NOT EXISTS approvals_request ON approvals(request_id)");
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
        const decision = input.automaticDecision;
        const status = decision === undefined ? "pending" : decision === "approve" ? "approved" : "denied";
        await db.query("INSERT INTO approvals(id,job_id,attempt,request_id,phase,kind,summary,cost_usd,status,route,payload,deadline,note,created_at,decision,decided_by,decided_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
          .run(id, input.jobId, input.attempt, requestId, input.phase, redact(input.kind), redact(input.summary), input.costUsd, status, input.route, canonicalJson(payload), input.deadline ?? null, input.note ?? "", now, decision ?? null, decision ? "auto" : null, decision ? now : null);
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

  async decide(id: string, decision: ApprovalDecision, options: { by: string; note?: string; snapshot?: Snapshot }): Promise<Approval> {
    const by = options.by?.trim();
    if (!by || by.toLowerCase() === "auto" || by.toLowerCase() === "timeout") throw new FactoryError("APPROVAL_BY_INVALID", "审批需要有效的决定者", { approvalId: id });
    return this.db.transaction(async (db) => {
      const row = await db.query<ApprovalRow>(db.dialect === "postgres" || db.dialect === "mysql"
        ? "SELECT * FROM approvals WHERE id=? FOR UPDATE"
        : "SELECT * FROM approvals WHERE id=?").get(id);
      if (!row) throw new FactoryError("APPROVAL_NOT_FOUND", "找不到审批", { approvalId: id });
      const current = decode(row);
      if (current.status !== "pending") throw new FactoryError("APPROVAL_STATE_INVALID", "审批不在可决定状态", { approvalId: id, status: current.status });
      const at = utcIso(this.clock.now());
      if (current.deadline && Date.parse(current.deadline) <= Date.parse(at)) {
        await db.query("UPDATE approvals SET status='timed_out',decision='deny',decided_by='timeout',note=?,decided_at=? WHERE id=? AND status='pending'").run("APPROVAL_TIMEOUT", at, id);
      } else {
        let decidedBy = by;
        if (current.route === "review") {
          const quorum = options.snapshot && approvalReviewQuorum(options.snapshot);
          if (!quorum) throw new FactoryError("REVIEW_QUORUM_UNSET", "复核法定人数没有设置", { approvalId: id });
          const runtime = /^runtime:([a-z][a-z0-9-]*)@[0-9]+$/.exec(by)?.[1];
          if (!runtime) throw new FactoryError("APPROVAL_BY_INVALID", "复核决定者必须包含 Runtime 名称和版本", { approvalId: id });
          if (await db.query("SELECT 1 FROM approval_votes WHERE approval_id=? AND runtime=?").get(id, runtime)) {
            throw new FactoryError("APPROVAL_STATE_INVALID", "同一 Runtime 不能重复复核", { approvalId: id, runtime });
          }
          if (this.actorColumn === "by") {
            const actor = db.dialect === "mysql" ? "`by`" : '"by"';
            await db.query(`INSERT INTO approval_votes(approval_id,runtime,${actor},decision,note,at) VALUES (?,?,?,?,?,?)`)
              .run(id, runtime, by, decision, redact(options.note ?? ""), at);
          } else {
            await db.query("INSERT INTO approval_votes(approval_id,runtime,by_actor,decision,note,at) VALUES (?,?,?,?,?,?)")
              .run(id, runtime, by, decision, redact(options.note ?? ""), at);
          }
          const votes = await this.readVotes(db, id);
          if (decision === "approve" && votes.length < quorum) return current;
          if (decision === "approve") decidedBy = votes.map((vote) => vote.by).join(",");
        }
        await db.query("UPDATE approvals SET status=?,decision=?,decided_by=?,note=?,decided_at=? WHERE id=? AND status='pending'")
          .run(decision === "approve" ? "approved" : "denied", decision, decidedBy, redact(options.note ?? ""), at, id);
      }
      return this.getWith(db, id);
    });
  }

  async expireDue(filter: { jobId?: string; attempt?: number } = {}): Promise<string[]> {
    const rows = await this.db.query<ApprovalRow>("SELECT * FROM approvals WHERE status='pending' AND deadline<=? AND job_id=COALESCE(?,job_id) AND attempt=COALESCE(?,attempt) ORDER BY id")
      .all(utcIso(this.clock.now()), filter.jobId ?? null, filter.attempt ?? null);
    const ids: string[] = [];
    for (const row of rows) { await this.decideTimeout(row.id); ids.push(row.id); }
    return ids;
  }

  async closePending(jobId: string, attempt: number, note: string): Promise<void> {
    await this.db.query("UPDATE approvals SET status='denied',decision='deny',decided_by='system',note=?,decided_at=? WHERE job_id=? AND attempt=? AND phase='in_run' AND status='pending'")
      .run(note, utcIso(this.clock.now()), jobId, attempt);
  }

  async cancelPending(jobId: string, attempt: number, note: string): Promise<void> {
    await this.db.query("UPDATE approvals SET status='denied',decision='deny',decided_by='system',note=?,decided_at=? WHERE job_id=? AND attempt=? AND status='pending'")
      .run(note, utcIso(this.clock.now()), jobId, attempt);
  }

  async list(filter: { jobId?: string; attempt?: number; status?: ApprovalStatus } = {}): Promise<Approval[]> {
    const job = filter.jobId ?? null;
    const attempt = filter.attempt ?? null;
    const rows = filter.status === "denied"
      ? await this.db.query<ApprovalRow>("SELECT * FROM approvals WHERE job_id=COALESCE(?,job_id) AND attempt=COALESCE(?,attempt) AND status IN ('denied','timed_out') ORDER BY created_at,id").all(job, attempt)
      : await this.db.query<ApprovalRow>("SELECT * FROM approvals WHERE job_id=COALESCE(?,job_id) AND attempt=COALESCE(?,attempt) AND status=COALESCE(?,status) ORDER BY created_at,id").all(job, attempt, filter.status ?? null);
    return rows.map(decode);
  }

  async votes(approvalId: string): Promise<Array<{ approvalId: string; runtime: string; by: string; decision: ApprovalDecision; note: string; at: string }>> {
    return this.readVotes(this.db, approvalId);
  }

  private readVotes(db: AsyncStateDatabase, approvalId: string): Promise<Array<{ approvalId: string; runtime: string; by: string; decision: ApprovalDecision; note: string; at: string }>> {
    const quotedBy = db.dialect === "mysql" ? "`by`" : '"by"';
    const actor = this.actorColumn === "by" ? quotedBy : "by_actor";
    return db.query<{ approvalId: string; runtime: string; by: string; decision: ApprovalDecision; note: string; at: string }>(`SELECT approval_id AS approvalId,runtime,${actor} AS ${quotedBy},decision,note,at FROM approval_votes WHERE approval_id=? ORDER BY runtime`).all(approvalId);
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
