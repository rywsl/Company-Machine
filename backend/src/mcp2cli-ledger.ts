import { canonicalBytes, canonicalJson, digestBytes, randomUuid, utcIso } from "./legacy/foundation";
import { FactoryError } from "./legacy/errors";
import type { AsyncStateDatabase, StateDatabase } from "./state-database";

type Database = StateDatabase | AsyncStateDatabase;
type Statement<T> = { get(...params: any[]): T | null | Promise<T | null>; all(...params: any[]): T[] | Promise<T[]>; run(...params: any[]): { changes?: number } | Promise<{ changes?: number }> };
export type Mcp2CliOperationRow = {
  request_id: string; source_id: string; action_id: string; surface: string; revision: string;
  input_digest: string; state: LedgerState; lease_id: string | null; lease_epoch: number;
  result_json: string | null; receipt_json: string | null; error_code: string | null;
  created_at: string; updated_at: string;
};
type LeaseRow = { lease_id: string; request_id: string; owner: string; epoch: number; status: LeaseStatus | "provisional"; expires_at: string; heartbeat_at: string };
type EventRow = { event_id: string; request_id: string; kind: string; body: string; at: string; event_seq: number };

export type LedgerState = "pending" | "leased" | "returned" | "unknown" | "failed";
export type LeaseStatus = "active" | "released" | "expired" | "revoked";
export type OperationInput = {
  requestId: string; sourceId: string; actionId: string; surface: "native" | "cli"; revision: string; input: unknown; now?: string;
};
export type OperationReceipt = {
  requestId: string; sourceId: string; actionId: string; surface: "native" | "cli"; revision: string;
  inputDigest: string; state: "returned" | "failed"; result?: unknown; errorCode?: string; reconciled?: boolean; at: string;
};
export type Lease = { leaseId: string; requestId: string; owner: string; epoch: number; expiresAt: string; heartbeatAt: string };

const identifier = (value: string, field: string) => {
  if (!/^[A-Za-z0-9][A-Za-z0-9_.:@/-]{0,191}$/.test(value)) throw new FactoryError("MCP2CLI_INVALID_IDENTIFIER", `${field} 无效`, { field });
  return value;
};
const instant = (value: string) => { if (!Number.isFinite(Date.parse(value))) throw new FactoryError("MCP2CLI_INVALID_TIME", "时间戳无效"); return value; };
const json = (value: unknown) => canonicalJson(value);
const digest = (value: unknown) => digestBytes(canonicalBytes(value));
const promise = <T>(value: T | Promise<T>) => Promise.resolve(value);
const changed = async (result: { changes?: number } | Promise<{ changes?: number }>) => (await result).changes ?? 0;

async function query<T>(db: Database, sql: string, ...params: unknown[]): Promise<T[]> {
  return promise((db.query<T>(sql) as unknown as Statement<T>).all(...params));
}
async function one<T>(db: Database, sql: string, ...params: unknown[]): Promise<T | null> {
  return promise((db.query<T>(sql) as unknown as Statement<T>).get(...params));
}
async function run(db: Database, sql: string, ...params: unknown[]): Promise<number> {
  return changed((db.query(sql) as unknown as Statement<unknown>).run(...params));
}

export async function ensureMcp2CliLedgerSchema(db: Database): Promise<void> {
  await promise(db.exec(`
    CREATE TABLE IF NOT EXISTS mcp2cli_operations (
      request_id VARCHAR(192) PRIMARY KEY,
      source_id VARCHAR(192) NOT NULL,
      action_id VARCHAR(192) NOT NULL,
      surface VARCHAR(16) NOT NULL,
      revision VARCHAR(255) NOT NULL,
      input_digest VARCHAR(255) NOT NULL,
      state VARCHAR(16) NOT NULL,
      lease_id VARCHAR(192),
      lease_epoch INTEGER NOT NULL DEFAULT 0,
      result_json TEXT,
      receipt_json TEXT,
      error_code VARCHAR(192),
      created_at VARCHAR(64) NOT NULL,
      updated_at VARCHAR(64) NOT NULL
    );
    CREATE INDEX IF NOT EXISTS mcp2cli_operations_state_idx ON mcp2cli_operations(state, updated_at);
    CREATE TABLE IF NOT EXISTS mcp2cli_leases (
      lease_id VARCHAR(192) PRIMARY KEY,
      request_id VARCHAR(192) NOT NULL,
      owner VARCHAR(192) NOT NULL,
      epoch INTEGER NOT NULL,
      status VARCHAR(16) NOT NULL,
      expires_at VARCHAR(64) NOT NULL,
      heartbeat_at VARCHAR(64) NOT NULL,
      created_at VARCHAR(64) NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS mcp2cli_active_lease_idx ON mcp2cli_leases(request_id, status);
    CREATE INDEX IF NOT EXISTS mcp2cli_lease_expiry_idx ON mcp2cli_leases(status, expires_at);
    CREATE TABLE IF NOT EXISTS mcp2cli_events (
      event_id VARCHAR(192) PRIMARY KEY,
      request_id VARCHAR(192) NOT NULL,
      kind VARCHAR(64) NOT NULL,
      body TEXT NOT NULL,
      at VARCHAR(64) NOT NULL,
      event_seq INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS mcp2cli_events_request_idx ON mcp2cli_events(request_id, event_seq, at);
    CREATE UNIQUE INDEX IF NOT EXISTS mcp2cli_events_request_seq_idx ON mcp2cli_events(request_id, event_seq);
  `));
  // Add the causal sequence to ledgers created before the production event
  // ordering contract. SQLite and provider backends expose the same ALTER TABLE
  // boundary. Existing rows are backfilled on first read by their timestamp.
  try { await promise(db.exec("ALTER TABLE mcp2cli_events ADD COLUMN event_seq INTEGER NOT NULL DEFAULT 0")); } catch (error) { if (!/duplicate|already exists|exists/i.test(String(error))) throw error; }

}

export class Mcp2CliLedger {
  constructor(private readonly db: Database, private readonly clock: () => string = () => utcIso()) {}

  async open(): Promise<this> { await ensureMcp2CliLedgerSchema(this.db); return this; }

  private now(now?: string) { return instant(now ?? this.clock()); }
  private async event(requestId: string, kind: string, body: unknown, at: string) {
    for (let attempt = 0; attempt < 4; attempt++) {
      const row = await one<{ next: number }>(this.db, "SELECT COALESCE(MAX(event_seq),0)+1 AS next FROM mcp2cli_events WHERE request_id=?", requestId);
      try {
        await run(this.db, "INSERT INTO mcp2cli_events(event_id,request_id,kind,body,at,event_seq) VALUES (?,?,?,?,?,?)", randomUuid(), requestId, kind, json(body), at, Number(row?.next ?? 1));
        return;
      } catch (error) {
        if (!/unique|constraint/i.test(String(error)) || attempt === 3) throw error;
      }
    }
  }
  private async operation(requestId: string): Promise<Mcp2CliOperationRow | null> {
    return one<Mcp2CliOperationRow>(this.db, "SELECT * FROM mcp2cli_operations WHERE request_id=?", requestId);
  }
  private async lease(leaseId: string): Promise<LeaseRow | null> {
    return one<LeaseRow>(this.db, "SELECT * FROM mcp2cli_leases WHERE lease_id=?", leaseId);
  }

  async begin(input: OperationInput): Promise<Mcp2CliOperationRow> {
    const requestId = identifier(input.requestId, "requestId"), sourceId = identifier(input.sourceId, "sourceId");
    const actionId = identifier(input.actionId, "actionId"), revision = identifier(input.revision, "revision");
    const at = this.now(input.now), inputDigest = digest(input.input);
    const existing = await this.operation(requestId);
    if (existing) {
      if (existing.input_digest !== inputDigest || existing.source_id !== sourceId || existing.action_id !== actionId || existing.surface !== input.surface || existing.revision !== revision) {
        throw new FactoryError("MCP2CLI_REQUEST_CONFLICT", "请求标识已经绑定到不同输入", { requestId });
      }
      return existing;
    }
    await run(this.db, "INSERT INTO mcp2cli_operations(request_id,source_id,action_id,surface,revision,input_digest,state,created_at,updated_at) VALUES (?,?,?,?,?,?,?, ?,?)",
      requestId, sourceId, actionId, input.surface, revision, inputDigest, "pending", at, at);
    await this.event(requestId, "created", { sourceId, actionId, surface: input.surface, revision, inputDigest }, at);
    return (await this.operation(requestId))!;
  }

  async claim(requestId: string, owner: string, leaseSeconds = 30, now?: string): Promise<Lease> {
    identifier(requestId, "requestId"); identifier(owner, "owner");
    if (!Number.isFinite(leaseSeconds) || leaseSeconds <= 0 || leaseSeconds > 86400) throw new FactoryError("MCP2CLI_LEASE_INVALID", "租约时长无效");
    const at = this.now(now), current = await this.operation(requestId);
    if (!current) throw new FactoryError("MCP2CLI_OPERATION_NOT_FOUND", "操作台账不存在", { requestId });
    const existing = current.lease_id ? await this.lease(current.lease_id) : null;
    if (existing?.status === "active" && Date.parse(existing.expires_at) > Date.parse(at)) {
      if (existing.owner === owner) return { leaseId: existing.lease_id, requestId, owner, epoch: existing.epoch, expiresAt: existing.expires_at, heartbeatAt: existing.heartbeat_at };
      throw new FactoryError("MCP2CLI_LEASE_HELD", "操作已被其他执行者领取", { requestId });
    }
    if (existing?.status === "active") await run(this.db, "UPDATE mcp2cli_leases SET status='expired' WHERE lease_id=? AND status='active'", existing.lease_id);
    const epoch = current.lease_epoch + 1, leaseId = randomUuid(), expiresAt = new Date(Date.parse(at) + leaseSeconds * 1000).toISOString();
    try {
      await run(this.db, "INSERT INTO mcp2cli_leases(lease_id,request_id,owner,epoch,status,expires_at,heartbeat_at,created_at) VALUES (?,?,?,?,?,?,?,?)", leaseId, requestId, owner, epoch, "provisional", expiresAt, at, at);
    } catch (error) {
      if (/unique|constraint/i.test(String(error))) throw new FactoryError("MCP2CLI_LEASE_HELD", "操作已被其他执行者领取", { requestId });
      throw error;
    }
    if (!await run(this.db, "UPDATE mcp2cli_operations SET state='leased',lease_id=?,lease_epoch=?,updated_at=? WHERE request_id=? AND lease_id IS NULL AND lease_epoch=? AND state IN ('pending','unknown')", leaseId, epoch, at, requestId, current.lease_epoch)) {
      await run(this.db, "UPDATE mcp2cli_leases SET status='revoked' WHERE lease_id=?", leaseId);
      const winner = await this.operation(requestId);
      if (winner?.state === "leased" || winner?.lease_id) throw new FactoryError("MCP2CLI_LEASE_HELD", "操作已被其他执行者领取", { requestId });
      throw new FactoryError("MCP2CLI_LEASE_CONFLICT", "操作代次已经变化", { requestId });
    }
    await run(this.db, "UPDATE mcp2cli_leases SET status='active' WHERE lease_id=? AND status='provisional'", leaseId);
    await this.event(requestId, "claimed", { leaseId, owner, epoch, expiresAt }, at);
    return { leaseId, requestId, owner, epoch, expiresAt, heartbeatAt: at };
  }

  async renew(leaseId: string, owner: string, leaseSeconds = 30, now?: string): Promise<Lease> {
    identifier(leaseId, "leaseId"); identifier(owner, "owner");
    const at = this.now(now), lease = await this.lease(leaseId);
    if (!lease || lease.owner !== owner || lease.status !== "active" || Date.parse(lease.expires_at) <= Date.parse(at)) throw new FactoryError("MCP2CLI_LEASE_EXPIRED", "租约已失效", { leaseId });
    const expiresAt = new Date(Date.parse(at) + leaseSeconds * 1000).toISOString();
    if (!await run(this.db, "UPDATE mcp2cli_leases SET expires_at=?,heartbeat_at=? WHERE lease_id=? AND status='active'", expiresAt, at, leaseId)) throw new FactoryError("MCP2CLI_LEASE_CONFLICT", "租约续期失败", { leaseId });
    await this.event(lease.request_id, "renewed", { leaseId, expiresAt }, at);
    return { leaseId, requestId: lease.request_id, owner, epoch: lease.epoch, expiresAt, heartbeatAt: at };
  }

  private async requireLease(leaseId: string, now?: string): Promise<LeaseRow> {
    const at = this.now(now), lease = await this.lease(leaseId);
    if (!lease || lease.status !== "active" || Date.parse(lease.expires_at) <= Date.parse(at)) throw new FactoryError("MCP2CLI_LEASE_EXPIRED", "租约已失效", { leaseId });
    return lease;
  }

  async returned(leaseId: string, owner: string, result: unknown, now?: string, reconciled = false): Promise<OperationReceipt> {
    const at = this.now(now), lease = await this.requireLease(leaseId, at);
    if (lease.owner !== owner) throw new FactoryError("MCP2CLI_LEASE_OWNER", "租约所有者不匹配", { leaseId });
    const op = await this.operation(lease.request_id); if (!op || op.lease_epoch !== lease.epoch) throw new FactoryError("MCP2CLI_LEASE_CONFLICT", "操作代次不匹配");
    const receipt: OperationReceipt = { requestId: op.request_id, sourceId: op.source_id, actionId: op.action_id, surface: op.surface as "native" | "cli", revision: op.revision, inputDigest: op.input_digest, state: "returned", result, ...(reconciled && { reconciled: true }), at };
    await run(this.db, "UPDATE mcp2cli_operations SET state='returned',result_json=?,receipt_json=?,lease_id=NULL,updated_at=? WHERE request_id=? AND lease_epoch=?", json(result), json(receipt), at, op.request_id, lease.epoch);
    await run(this.db, "UPDATE mcp2cli_leases SET status='released',heartbeat_at=? WHERE lease_id=? AND status='active'", at, leaseId);
    await this.event(op.request_id, reconciled ? "reconciled" : "returned", receipt, at);
    return receipt;
  }

  async unknown(leaseId: string, owner: string, errorCode = "EFFECT_UNKNOWN", now?: string): Promise<void> {
    const at = this.now(now), lease = await this.requireLease(leaseId, at);
    if (lease.owner !== owner) throw new FactoryError("MCP2CLI_LEASE_OWNER", "租约所有者不匹配", { leaseId });
    const op = await this.operation(lease.request_id); if (!op || op.lease_epoch !== lease.epoch) throw new FactoryError("MCP2CLI_LEASE_CONFLICT", "操作代次不匹配");
    await run(this.db, "UPDATE mcp2cli_operations SET state='unknown',error_code=?,lease_id=NULL,updated_at=? WHERE request_id=? AND lease_epoch=?", identifier(errorCode, "errorCode"), at, op.request_id, lease.epoch);
    await run(this.db, "UPDATE mcp2cli_leases SET status='released',heartbeat_at=? WHERE lease_id=? AND status='active'", at, leaseId);
    await this.event(op.request_id, "unknown", { errorCode }, at);
  }

  async reconcile(requestId: string, outcome: { state: "returned" | "failed"; result?: unknown; errorCode?: string; evidence: unknown }, now?: string): Promise<OperationReceipt> {
    const at = this.now(now), op = await this.operation(requestId);
    if (!op) throw new FactoryError("MCP2CLI_OPERATION_NOT_FOUND", "操作台账不存在", { requestId });
    if (op.state !== "unknown") throw new FactoryError("MCP2CLI_RECONCILE_INVALID", "只有未知效果可以对账", { requestId, state: op.state });
    const state = outcome.state, receipt: OperationReceipt = { requestId: op.request_id, sourceId: op.source_id, actionId: op.action_id, surface: op.surface as "native" | "cli", revision: op.revision, inputDigest: op.input_digest, state, ...(state === "returned" ? { result: outcome.result } : { errorCode: outcome.errorCode ?? "EFFECT_FAILED" }), reconciled: true, at };
    await run(this.db, "UPDATE mcp2cli_operations SET state=?,result_json=?,receipt_json=?,error_code=?,updated_at=? WHERE request_id=? AND state='unknown'", state, state === "returned" ? json(outcome.result) : null, json(receipt), state === "failed" ? identifier(outcome.errorCode ?? "EFFECT_FAILED", "errorCode") : null, at, requestId);
    await this.event(requestId, "reconciled", { receipt, evidence: outcome.evidence }, at);
    return receipt;
  }

  async expire(now?: string): Promise<string[]> {
    const at = this.now(now), leases = await query<LeaseRow>(this.db, "SELECT * FROM mcp2cli_leases WHERE status='active' AND expires_at<=?", at), expired: string[] = [];
    for (const lease of leases) {
      if (!await run(this.db, "UPDATE mcp2cli_leases SET status='expired',heartbeat_at=? WHERE lease_id=? AND status='active'", at, lease.lease_id)) continue;
      await run(this.db, "UPDATE mcp2cli_operations SET state='unknown',lease_id=NULL,updated_at=?,error_code='LEASE_EXPIRED' WHERE request_id=? AND state='leased' AND lease_epoch=?", at, lease.request_id, lease.epoch);
      await this.event(lease.request_id, "expired", { leaseId: lease.lease_id, epoch: lease.epoch }, at); expired.push(lease.request_id);
    }
    return expired;
  }

  async get(requestId: string): Promise<Mcp2CliOperationRow | null> { identifier(requestId, "requestId"); return this.operation(requestId); }
  async receipt(requestId: string): Promise<OperationReceipt | undefined> {
    const row = await this.get(requestId);
    return row?.receipt_json ? JSON.parse(row.receipt_json) as OperationReceipt : undefined;
  }
  async events(requestId: string): Promise<Array<EventRow & { body: unknown }>> {
    const rows = await query<EventRow>(this.db, "SELECT * FROM mcp2cli_events WHERE request_id=? ORDER BY event_seq,at,event_id", requestId);
    return rows.map(row => ({ ...row, body: JSON.parse(row.body) }));
  }
}

/** Execute one MCP, OpenAPI, or GraphQL action through the shared durable
 * ledger. The protocol adapter remains outside this module, while every
 * adapter gets identical claim, unknown-effect, and receipt semantics. */
export async function executeMcp2CliOperation<T>(ledger: Mcp2CliLedger, input: OperationInput & { owner: string; leaseSeconds?: number }, invoke: () => Promise<T>, now?: string): Promise<{ receipt: OperationReceipt; value: T }> {
  await ledger.begin(input);
  const lease = await ledger.claim(input.requestId, input.owner, input.leaseSeconds ?? 30, now);
  let value: T;
  try {
    value = await invoke();
  } catch (error) {
    try { await ledger.unknown(lease.leaseId, input.owner, error instanceof FactoryError ? error.code : "TRANSPORT_ERROR", now); } catch { /* preserve the transport failure; recovery can expire or reconcile the lease */ }
    throw error;
  }
  try {
    const receipt = await ledger.returned(lease.leaseId, input.owner, value, now);
    return { receipt, value };
  } catch (error) {
    throw new FactoryError("MCP2CLI_COMMIT_FAILED", "操作结果已产生但回执提交失败", { requestId: input.requestId, cause: error instanceof Error ? error.message : String(error) });
  }
}

export type Mcp2CliCatalogCall = OperationInput & { owner: string; leaseSeconds?: number };

/** Integration boundary for a Catalog-like adapter. Protocol implementations
 * only provide an invocation callback. Durable replay, lease ownership and
 * unknown-effect fencing stay identical for MCP, OpenAPI and GraphQL. */
export class Mcp2CliCatalogBridge {
  constructor(private readonly ledger: Mcp2CliLedger, private readonly defaultOwner: string, private readonly leaseSeconds = 30) {}

  async call<T>(input: Omit<Mcp2CliCatalogCall, "owner" | "leaseSeconds"> & { owner?: string; leaseSeconds?: number }, invoke: () => Promise<T>): Promise<{ receipt: OperationReceipt; value: T; replayed: boolean }> {
    const owner = input.owner ?? this.defaultOwner;
    const existing = await this.ledger.get(input.requestId);
    if (existing?.state === "returned") {
      const receipt = await this.ledger.receipt(input.requestId);
      if (!receipt) throw new FactoryError("MCP2CLI_RECEIPT_MISSING", "已完成操作缺少持久回执", { requestId: input.requestId });
      return { receipt, value: receipt.result as T, replayed: true };
    }
    if (existing?.state === "unknown") throw new FactoryError("MCP2CLI_RECONCILIATION_REQUIRED", "操作效果未知，必须先对账", { requestId: input.requestId });
    const result = await executeMcp2CliOperation(this.ledger, { ...input, owner, leaseSeconds: input.leaseSeconds ?? this.leaseSeconds }, invoke);
    return { ...result, replayed: false };
  }
}
