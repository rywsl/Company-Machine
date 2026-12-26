import { canonicalBytes, canonicalJson, digestBytes, randomUuid, utcIso } from "./legacy/foundation";
import { FactoryError } from "./legacy/errors";
import type { AsyncStateDatabase, StateDatabase } from "./state-database";

type Database = StateDatabase | AsyncStateDatabase;
type Statement<T> = { get(...params: any[]): T | null | Promise<T | null>; all(...params: any[]): T[] | Promise<T[]>; run(...params: any[]): { changes?: number } | Promise<{ changes?: number }> };
export type Mcp2CliOperationRow = {
  request_id: string; source_id: string; machine_id: string; source_generation: string | null; action_id: string; surface: string; revision: string;
  input_digest: string; state: LedgerState; lease_id: string | null; lease_epoch: number;
  result_json: string | null; receipt_json: string | null; error_code: string | null;
  reconciliation_id: string | null; reconciler_id: string | null; evidence_digest: string | null; reconciliation_digest: string | null;
  created_at: string; updated_at: string;
};
type LeaseRow = { lease_id: string; request_id: string; owner: string; epoch: number; status: LeaseStatus | "provisional"; expires_at: string; heartbeat_at: string };
type EventRow = { event_id: string; request_id: string; kind: string; body: string; at: string; event_seq: number };

export type LedgerState = "pending" | "leased" | "returned" | "unknown" | "failed";
export type LeaseStatus = "active" | "released" | "expired" | "revoked";
export type OperationInput = {
  requestId: string; sourceId: string; machineId?: string; sourceGeneration?: string; actionId: string; surface: "native" | "cli"; revision: string; input: unknown; now?: string;
};
export type OperationReceipt = {
  requestId: string; sourceId: string; machineId?: string; sourceGeneration?: string; actionId: string; surface: "native" | "cli"; revision: string;
  inputDigest: string; state: "returned" | "failed"; result?: unknown; errorCode?: string; reconciled?: boolean;
  reconciliationId?: string; reconcilerId?: string; evidenceDigest?: string; at: string;
};
export type Lease = { leaseId: string; requestId: string; owner: string; epoch: number; expiresAt: string; heartbeatAt: string };
export type Mcp2CliPrincipalRole = "foreman" | "operator";
export type Mcp2CliAuthorizationContext = {
  requestId: string; sourceId: string; machineId: string; sourceGeneration?: string; actionId: string;
  surface: "native" | "cli"; revision: string; inputDigest: string; principalId: string;
};
export type Mcp2CliAuthorization = {
  machine?: (context: Mcp2CliAuthorizationContext) => boolean | void | Promise<boolean | void>;
  operator?: (context: Mcp2CliAuthorizationContext) => boolean | void | Promise<boolean | void>;
  foreman?: (context: Mcp2CliAuthorizationContext) => boolean | void | Promise<boolean | void>;
};
export type Mcp2CliReconciliationEvidence = {
  sourceId: string; machineId: string; actionId: string; revision: string; inputDigest: string;
  sourceGeneration?: string; observedAt?: string; payload?: unknown; [key: string]: unknown;
};

const identifier = (value: string, field: string) => {
  if (!/^[A-Za-z0-9][A-Za-z0-9_.:@/-]{0,191}$/.test(value)) throw new FactoryError("MCP2CLI_INVALID_IDENTIFIER", `${field} 无效`, { field });
  return value;
};
const instant = (value: string) => { if (!Number.isFinite(Date.parse(value))) throw new FactoryError("MCP2CLI_INVALID_TIME", "时间戳无效"); return value; };
const json = (value: unknown) => canonicalJson(value);
const digest = (value: unknown) => digestBytes(canonicalBytes(value));
const promise = <T>(value: T | Promise<T>) => Promise.resolve(value);
const changed = async (result: { changes?: number } | Promise<{ changes?: number }>) => (await result).changes ?? 0;
const isPromise = (value: unknown): value is Promise<unknown> => Boolean(value && typeof (value as Promise<unknown>).then === "function");

/** Run one ledger state transition inside a real database transaction. Bun's
 * synchronous SQLite surface cannot await inside transaction(callback), so it
 * uses an explicit writer transaction. Promise-only providers use their
 * transaction callback and pass the transactional connection through. */
async function withTransaction<T>(db: Database, work: (tx: Database) => Promise<T>): Promise<T> {
  const probe = (db.query("SELECT 1") as unknown as Statement<unknown>).get();
  if (isPromise(probe)) return (db as AsyncStateDatabase).transaction(tx => work(tx));
  const sync = db as StateDatabase;
  sync.exec(sync.dialect === "sqlite" ? "BEGIN IMMEDIATE" : "BEGIN");
  try {
    const value = await work(sync);
    sync.exec("COMMIT");
    return value;
  } catch (error) {
    try { sync.exec("ROLLBACK"); } catch { /* preserve the original transition error */ }
    throw error;
  }
}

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
      machine_id VARCHAR(192) NOT NULL,
      source_generation VARCHAR(192),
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
      reconciliation_id VARCHAR(192),
      reconciler_id VARCHAR(192),
      evidence_digest VARCHAR(255),
      reconciliation_digest VARCHAR(255),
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
    CREATE TABLE IF NOT EXISTS mcp2cli_event_counters (
      request_id VARCHAR(192) PRIMARY KEY,
      next_seq INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS mcp2cli_schema (
      id INTEGER PRIMARY KEY,
      version INTEGER NOT NULL
    );
  `));
  // Add the causal sequence to ledgers created before the production event
  // ordering contract. SQLite and provider backends expose the same ALTER TABLE
  // boundary. Existing rows are backfilled on first read by their timestamp.
  try { await promise(db.exec("ALTER TABLE mcp2cli_events ADD COLUMN event_seq INTEGER NOT NULL DEFAULT 0")); }
  catch (error) {
    const detail = `${String(error)} ${JSON.stringify(error)}`;
    if (!/duplicate(?:\s+column)?|already exists|exists/i.test(detail)) throw error;
  }
  for (const statement of [
    "ALTER TABLE mcp2cli_operations ADD COLUMN machine_id VARCHAR(192)",
    "ALTER TABLE mcp2cli_operations ADD COLUMN source_generation VARCHAR(192)",
    "ALTER TABLE mcp2cli_operations ADD COLUMN reconciliation_id VARCHAR(192)",
    "ALTER TABLE mcp2cli_operations ADD COLUMN reconciler_id VARCHAR(192)",
    "ALTER TABLE mcp2cli_operations ADD COLUMN evidence_digest VARCHAR(255)",
    "ALTER TABLE mcp2cli_operations ADD COLUMN reconciliation_digest VARCHAR(255)",
  ]) {
    try { await promise(db.exec(statement)); }
    catch (error) {
      const detail = `${String(error)} ${JSON.stringify(error)}`;
      if (!/duplicate(?:\s+column)?|already exists|exists/i.test(detail)) throw error;
    }
  }
  await run(db, "UPDATE mcp2cli_operations SET machine_id=source_id WHERE machine_id IS NULL OR machine_id='' ");
  if (db.dialect === "mysql") {
    await run(db, "INSERT INTO mcp2cli_schema(id,version) VALUES (1,4) ON DUPLICATE KEY UPDATE version=GREATEST(version,4)");
  } else {
    await run(db, "INSERT INTO mcp2cli_schema(id,version) VALUES (1,4) ON CONFLICT(id) DO UPDATE SET version=CASE WHEN version<4 THEN 4 ELSE version END");
  }
}

export class Mcp2CliLedger {
  constructor(
    private readonly db: Database,
    private readonly clock: () => string = () => utcIso(),
    /** Maximum caller/server clock skew accepted for explicit operation times. */
    private readonly maxClockSkewMs = 5 * 60 * 1000,
    private readonly authorization: Mcp2CliAuthorization = {},
  ) {}

  async open(): Promise<this> { await ensureMcp2CliLedgerSchema(this.db); return this; }

  private now(now?: string) {
    const serverNow = instant(this.clock());
    if (!now) return serverNow;
    const requested = instant(now);
    if (Math.abs(Date.parse(requested) - Date.parse(serverNow)) > this.maxClockSkewMs) {
      throw new FactoryError("MCP2CLI_CLOCK_SKEW", "调用方时间超出服务端允许偏差", {
        serverTime: serverNow,
        requestedTime: requested,
        maxClockSkewMs: this.maxClockSkewMs,
      });
    }
    return requested;
  }
  private async event(requestId: string, kind: string, body: unknown, at: string, db: Database = this.db) {
    let sequence = await one<{ next_seq: number }>(db, "SELECT next_seq FROM mcp2cli_event_counters WHERE request_id=?", requestId);
    if (!sequence) {
      const max = await one<{ max_seq: number | null }>(db, "SELECT MAX(event_seq) AS max_seq FROM mcp2cli_events WHERE request_id=?", requestId);
      const initial = Number(max?.max_seq ?? 0) + 1;
      const insertCounter = db.dialect === "mysql"
        ? "INSERT IGNORE INTO mcp2cli_event_counters(request_id,next_seq) VALUES (?,?)"
        : "INSERT INTO mcp2cli_event_counters(request_id,next_seq) VALUES (?,?) ON CONFLICT(request_id) DO NOTHING";
      await run(db, insertCounter, requestId, initial);
      sequence = await one<{ next_seq: number }>(db, "SELECT next_seq FROM mcp2cli_event_counters WHERE request_id=?", requestId);
    }
    const eventSeq = Number(sequence?.next_seq ?? 1);
    await run(db, "UPDATE mcp2cli_event_counters SET next_seq=? WHERE request_id=?", eventSeq + 1, requestId);
    await run(db, "INSERT INTO mcp2cli_events(event_id,request_id,kind,body,at,event_seq) VALUES (?,?,?,?,?,?)", randomUuid(), requestId, kind, json(body), at, eventSeq);
  }
  private async operation(requestId: string, db: Database = this.db): Promise<Mcp2CliOperationRow | null> {
    return one<Mcp2CliOperationRow>(db, "SELECT * FROM mcp2cli_operations WHERE request_id=?", requestId);
  }
  private async authorize(role: "machine" | Mcp2CliPrincipalRole, context: Mcp2CliAuthorizationContext): Promise<void> {
    const callback = this.authorization[role];
    if (!callback) return;
    const result = await callback(context);
    if (result === false) throw new FactoryError("MCP2CLI_AUTHZ_DENIED", `${role} 未授权此操作`, { role, principalId: context.principalId, requestId: context.requestId });
  }
  private async lease(leaseId: string, db: Database = this.db): Promise<LeaseRow | null> {
    return one<LeaseRow>(db, "SELECT * FROM mcp2cli_leases WHERE lease_id=?", leaseId);
  }

  async begin(input: OperationInput): Promise<Mcp2CliOperationRow> {
    return withTransaction(this.db, tx => this.beginTx(input, tx));
  }

  private async beginTx(input: OperationInput, db: Database): Promise<Mcp2CliOperationRow> {
    const requestId = identifier(input.requestId, "requestId"), sourceId = identifier(input.sourceId, "sourceId"), machineId = identifier(input.machineId ?? input.sourceId, "machineId");
    const sourceGeneration = input.sourceGeneration === undefined ? undefined : identifier(input.sourceGeneration, "sourceGeneration");
    const actionId = identifier(input.actionId, "actionId"), revision = identifier(input.revision, "revision");
    const at = this.now(input.now), inputDigest = digest(input.input);
    await this.authorize("machine", { requestId, sourceId, machineId, ...(sourceGeneration && { sourceGeneration }), actionId, surface: input.surface, revision, inputDigest, principalId: machineId });
    const existing = await this.operation(requestId, db);
    if (existing) {
      if ((existing.source_generation ?? null) !== (sourceGeneration ?? null) && (existing.source_generation !== null || sourceGeneration !== undefined)) {
        throw new FactoryError("MCP2CLI_SOURCE_CHANGED", "外部应用实例已经变化，必须重新核验状态", { requestId });
      }
      if (existing.input_digest !== inputDigest || existing.source_id !== sourceId || (existing.machine_id || existing.source_id) !== machineId || existing.action_id !== actionId || existing.surface !== input.surface || existing.revision !== revision) {
        throw new FactoryError("MCP2CLI_REQUEST_CONFLICT", "请求标识已经绑定到不同输入", { requestId });
      }
      return existing;
    }
    await run(db, "INSERT INTO mcp2cli_operations(request_id,source_id,machine_id,source_generation,action_id,surface,revision,input_digest,state,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
      requestId, sourceId, machineId, sourceGeneration ?? null, actionId, input.surface, revision, inputDigest, "pending", at, at);
    await this.event(requestId, "created", { sourceId, machineId, sourceGeneration: sourceGeneration ?? null, actionId, surface: input.surface, revision, inputDigest }, at, db);
    return (await this.operation(requestId, db))!;
  }

  async claim(requestId: string, owner: string, leaseSeconds = 30, now?: string, role: Mcp2CliPrincipalRole = "operator"): Promise<Lease> {
    try { return await withTransaction(this.db, tx => this.claimTx(requestId, owner, leaseSeconds, now, role, tx)); }
    catch (error) {
      if (/unique|constraint|locked|transaction/i.test(String(error))) throw new FactoryError("MCP2CLI_LEASE_HELD", "操作已被其他执行者领取", { requestId });
      throw error;
    }
  }

  private async claimTx(requestId: string, owner: string, leaseSeconds = 30, now?: string, role: Mcp2CliPrincipalRole = "operator", db: Database = this.db): Promise<Lease> {
    identifier(requestId, "requestId"); identifier(owner, "owner");
    if (!Number.isFinite(leaseSeconds) || leaseSeconds <= 0 || leaseSeconds > 86400) throw new FactoryError("MCP2CLI_LEASE_INVALID", "租约时长无效");
    const at = this.now(now), initial = await this.operation(requestId, db);
    let current = initial;
    if (!current) throw new FactoryError("MCP2CLI_OPERATION_NOT_FOUND", "操作台账不存在", { requestId });
    await this.authorize(role, { requestId, sourceId: current.source_id, machineId: current.machine_id || current.source_id, ...(current.source_generation && { sourceGeneration: current.source_generation }), actionId: current.action_id, surface: current.surface as "native" | "cli", revision: current.revision, inputDigest: current.input_digest, principalId: owner });
    const existing = current.lease_id ? await this.lease(current.lease_id, db) : null;
    if (existing?.status === "active" && Date.parse(existing.expires_at) > Date.parse(at)) {
      if (existing.owner === owner) return { leaseId: existing.lease_id, requestId, owner, epoch: existing.epoch, expiresAt: existing.expires_at, heartbeatAt: existing.heartbeat_at };
      throw new FactoryError("MCP2CLI_LEASE_HELD", "操作已被其他执行者领取", { requestId });
    }
    if (existing?.status === "active") {
      await run(db, "UPDATE mcp2cli_leases SET status='expired',heartbeat_at=? WHERE lease_id=? AND status='active'", at, existing.lease_id);
      // A claimant may arrive before the periodic expiry sweeper. Close the
      // stale lease here so the request can move into the explicit unknown
      // state and be reclaimed under a fresh epoch without a hidden deadlock.
      await run(db, "UPDATE mcp2cli_operations SET state='unknown',lease_id=NULL,error_code='LEASE_EXPIRED',updated_at=? WHERE request_id=? AND state='leased' AND lease_epoch=?", at, requestId, existing.epoch);
      await this.event(requestId, "expired", { leaseId: existing.lease_id, epoch: existing.epoch }, at, db);
      current = await this.operation(requestId, db);
      if (!current) throw new FactoryError("MCP2CLI_OPERATION_NOT_FOUND", "操作台账不存在", { requestId });
    }
    const epoch = current.lease_epoch + 1, leaseId = randomUuid(), expiresAt = new Date(Date.parse(at) + leaseSeconds * 1000).toISOString();
    try {
      await run(db, "INSERT INTO mcp2cli_leases(lease_id,request_id,owner,epoch,status,expires_at,heartbeat_at,created_at) VALUES (?,?,?,?,?,?,?,?)", leaseId, requestId, owner, epoch, "provisional", expiresAt, at, at);
    } catch (error) {
      if (/unique|constraint/i.test(String(error))) throw new FactoryError("MCP2CLI_LEASE_HELD", "操作已被其他执行者领取", { requestId });
      throw error;
    }
    if (!await run(db, "UPDATE mcp2cli_operations SET state='leased',lease_id=?,lease_epoch=?,updated_at=? WHERE request_id=? AND lease_id IS NULL AND lease_epoch=? AND state IN ('pending','unknown')", leaseId, epoch, at, requestId, current.lease_epoch)) {
      await run(db, "UPDATE mcp2cli_leases SET status='revoked' WHERE lease_id=?", leaseId);
      const winner = await this.operation(requestId, db);
      if (winner?.state === "leased" || winner?.lease_id) throw new FactoryError("MCP2CLI_LEASE_HELD", "操作已被其他执行者领取", { requestId });
      throw new FactoryError("MCP2CLI_LEASE_CONFLICT", "操作代次已经变化", { requestId });
    }
    await run(db, "UPDATE mcp2cli_leases SET status='active' WHERE lease_id=? AND status='provisional'", leaseId);
    await this.event(requestId, "claimed", { leaseId, owner, epoch, expiresAt }, at, db);
    return { leaseId, requestId, owner, epoch, expiresAt, heartbeatAt: at };
  }

  async renew(leaseId: string, owner: string, leaseSeconds = 30, now?: string): Promise<Lease> {
    return withTransaction(this.db, tx => this.renewTx(leaseId, owner, leaseSeconds, now, tx));
  }

  private async renewTx(leaseId: string, owner: string, leaseSeconds = 30, now?: string, db: Database = this.db): Promise<Lease> {
    identifier(leaseId, "leaseId"); identifier(owner, "owner");
    const at = this.now(now), lease = await this.lease(leaseId, db);
    if (!lease || lease.owner !== owner || lease.status !== "active" || Date.parse(lease.expires_at) <= Date.parse(at)) throw new FactoryError("MCP2CLI_LEASE_EXPIRED", "租约已失效", { leaseId });
    const op = await this.operation(lease.request_id, db);
    if (!op || op.state !== "leased" || op.lease_id !== leaseId || op.lease_epoch !== lease.epoch) throw new FactoryError("MCP2CLI_LEASE_CONFLICT", "租约没有绑定当前 leased 操作", { leaseId });
    const expiresAt = new Date(Date.parse(at) + leaseSeconds * 1000).toISOString();
    if (!await run(db, "UPDATE mcp2cli_leases SET expires_at=?,heartbeat_at=? WHERE lease_id=? AND status='active'", expiresAt, at, leaseId)) throw new FactoryError("MCP2CLI_LEASE_CONFLICT", "租约续期失败", { leaseId });
    await this.event(lease.request_id, "renewed", { leaseId, expiresAt }, at, db);
    return { leaseId, requestId: lease.request_id, owner, epoch: lease.epoch, expiresAt, heartbeatAt: at };
  }

  private async requireLease(leaseId: string, now?: string): Promise<LeaseRow> {
    const at = this.now(now), lease = await this.lease(leaseId);
    if (!lease || lease.status !== "active" || Date.parse(lease.expires_at) <= Date.parse(at)) throw new FactoryError("MCP2CLI_LEASE_EXPIRED", "租约已失效", { leaseId });
    return lease;
  }

  async returned(leaseId: string, owner: string, result: unknown, now?: string, reconciled = false): Promise<OperationReceipt> {
    return withTransaction(this.db, async tx => {
      const at = this.now(now), lease = await this.lease(leaseId, tx);
      if (!lease || lease.status !== "active" || Date.parse(lease.expires_at) <= Date.parse(at)) throw new FactoryError("MCP2CLI_LEASE_EXPIRED", "租约已失效", { leaseId });
      if (lease.owner !== owner) throw new FactoryError("MCP2CLI_LEASE_OWNER", "租约所有者不匹配", { leaseId });
      const op = await this.operation(lease.request_id, tx); if (!op || op.state !== "leased" || op.lease_id !== leaseId || op.lease_epoch !== lease.epoch) throw new FactoryError("MCP2CLI_LEASE_CONFLICT", "租约没有绑定当前 leased 操作");
      const receipt: OperationReceipt = { requestId: op.request_id, sourceId: op.source_id, machineId: op.machine_id || op.source_id, ...(op.source_generation && { sourceGeneration: op.source_generation }), actionId: op.action_id, surface: op.surface as "native" | "cli", revision: op.revision, inputDigest: op.input_digest, state: "returned", result, ...(reconciled && { reconciled: true }), at };
      await run(tx, "UPDATE mcp2cli_operations SET state='returned',result_json=?,receipt_json=?,lease_id=NULL,updated_at=? WHERE request_id=? AND lease_epoch=?", json(result), json(receipt), at, op.request_id, lease.epoch);
      await run(tx, "UPDATE mcp2cli_leases SET status='released',heartbeat_at=? WHERE lease_id=? AND status='active'", at, leaseId);
      await this.event(op.request_id, reconciled ? "reconciled" : "returned", receipt, at, tx);
      return receipt;
    });
  }

  async unknown(leaseId: string, owner: string, errorCode = "EFFECT_UNKNOWN", now?: string): Promise<void> {
    await withTransaction(this.db, async tx => {
      const at = this.now(now), lease = await this.lease(leaseId, tx);
      if (!lease || lease.status !== "active" || Date.parse(lease.expires_at) <= Date.parse(at)) throw new FactoryError("MCP2CLI_LEASE_EXPIRED", "租约已失效", { leaseId });
      if (lease.owner !== owner) throw new FactoryError("MCP2CLI_LEASE_OWNER", "租约所有者不匹配", { leaseId });
      const op = await this.operation(lease.request_id, tx); if (!op || op.state !== "leased" || op.lease_id !== leaseId || op.lease_epoch !== lease.epoch) throw new FactoryError("MCP2CLI_LEASE_CONFLICT", "租约没有绑定当前 leased 操作");
      await run(tx, "UPDATE mcp2cli_operations SET state='unknown',error_code=?,lease_id=NULL,updated_at=? WHERE request_id=? AND lease_epoch=?", identifier(errorCode, "errorCode"), at, op.request_id, lease.epoch);
      await run(tx, "UPDATE mcp2cli_leases SET status='released',heartbeat_at=? WHERE lease_id=? AND status='active'", at, leaseId);
      await this.event(op.request_id, "unknown", { errorCode }, at, tx);
    });
  }

  async reconcile(requestId: string, outcome: { state: "returned" | "failed"; result?: unknown; errorCode?: string; evidence: Mcp2CliReconciliationEvidence; reconciliationId: string; reconcilerId: string; reconcilerRole?: Mcp2CliPrincipalRole }, now?: string): Promise<OperationReceipt> {
    return withTransaction(this.db, async tx => {
      identifier(requestId, "requestId");
      const reconciliationId = identifier(outcome.reconciliationId, "reconciliationId");
      const reconcilerId = identifier(outcome.reconcilerId, "reconcilerId");
      const at = this.now(now), op = await this.operation(requestId, tx);
      if (!op) throw new FactoryError("MCP2CLI_OPERATION_NOT_FOUND", "操作台账不存在", { requestId });
      const evidence = outcome.evidence;
      if (!evidence || typeof evidence !== "object" || Array.isArray(evidence)) throw new FactoryError("MCP2CLI_EVIDENCE_INVALID", "对账证据必须是对象", { requestId });
      const expectedMachineId = op.machine_id || op.source_id;
      if (evidence.sourceId !== op.source_id || evidence.machineId !== expectedMachineId || evidence.actionId !== op.action_id || evidence.revision !== op.revision || evidence.inputDigest !== op.input_digest || (evidence.sourceGeneration ?? null) !== (op.source_generation ?? null)) {
        throw new FactoryError("MCP2CLI_EVIDENCE_MISMATCH", "对账证据未绑定当前 source、machine、action、revision 和输入摘要", { requestId });
      }
      if (evidence.observedAt) this.now(evidence.observedAt);
      await this.authorize(outcome.reconcilerRole ?? "foreman", { requestId, sourceId: op.source_id, machineId: expectedMachineId, ...(op.source_generation && { sourceGeneration: op.source_generation }), actionId: op.action_id, surface: op.surface as "native" | "cli", revision: op.revision, inputDigest: op.input_digest, principalId: reconcilerId });
      const evidenceDigest = digest(evidence);
      const state = outcome.state;
      const errorCode = state === "failed" ? identifier(outcome.errorCode ?? "EFFECT_FAILED", "errorCode") : undefined;
      const reconciliationDigest = digest({ state, result: outcome.result ?? null, errorCode: errorCode ?? null, evidenceDigest });
      if (op.state !== "unknown") {
        if (op.state === state && op.reconciliation_id === reconciliationId && op.reconciliation_digest === reconciliationDigest && op.receipt_json) {
          return JSON.parse(op.receipt_json) as OperationReceipt;
        }
        throw new FactoryError("MCP2CLI_RECONCILE_CONFLICT", "对账标识已经绑定到不同结果", { requestId, reconciliationId });
      }
      const receipt: OperationReceipt = { requestId: op.request_id, sourceId: op.source_id, machineId: expectedMachineId, ...(op.source_generation && { sourceGeneration: op.source_generation }), actionId: op.action_id, surface: op.surface as "native" | "cli", revision: op.revision, inputDigest: op.input_digest, state, ...(state === "returned" ? { result: outcome.result } : { errorCode: errorCode ?? "EFFECT_FAILED" }), reconciled: true, reconciliationId, reconcilerId, evidenceDigest, at };
      await run(tx, "UPDATE mcp2cli_operations SET state=?,result_json=?,receipt_json=?,error_code=?,reconciliation_id=?,reconciler_id=?,evidence_digest=?,reconciliation_digest=?,updated_at=? WHERE request_id=? AND state='unknown'", state, state === "returned" ? json(outcome.result) : null, json(receipt), errorCode ?? null, reconciliationId, reconcilerId, evidenceDigest, reconciliationDigest, at, requestId);
      await this.event(requestId, "reconciled", { receipt, evidenceDigest, reconciliationId, reconcilerId }, at, tx);
      return receipt;
    });
  }

  async expire(now?: string): Promise<string[]> {
    return withTransaction(this.db, async tx => {
      const at = this.now(now), leases = await query<LeaseRow>(tx, "SELECT * FROM mcp2cli_leases WHERE status='active' AND expires_at<=?", at), expired: string[] = [];
      for (const lease of leases) {
        if (!await run(tx, "UPDATE mcp2cli_leases SET status='expired',heartbeat_at=? WHERE lease_id=? AND status='active'", at, lease.lease_id)) continue;
        await run(tx, "UPDATE mcp2cli_operations SET state='unknown',lease_id=NULL,updated_at=?,error_code='LEASE_EXPIRED' WHERE request_id=? AND state='leased' AND lease_epoch=?", at, lease.request_id, lease.epoch);
        await this.event(lease.request_id, "expired", { leaseId: lease.lease_id, epoch: lease.epoch }, at, tx); expired.push(lease.request_id);
      }
      return expired;
    });
  }

  /** Repair rows left by a process crash before a provisional lease was
   * promoted. The sweep is idempotent and never re-dispatches an effect. */
  async recover(now?: string): Promise<string[]> {
    return withTransaction(this.db, async tx => {
      const at = this.now(now), rows = await query<LeaseRow>(tx, "SELECT * FROM mcp2cli_leases WHERE status='provisional'"), repaired: string[] = [];
      for (const lease of rows) {
        await run(tx, "UPDATE mcp2cli_leases SET status='revoked',heartbeat_at=? WHERE lease_id=? AND status='provisional'", at, lease.lease_id);
        const op = await this.operation(lease.request_id, tx);
        if (op?.state === "leased" && op.lease_id === lease.lease_id) {
          await run(tx, "UPDATE mcp2cli_operations SET state='unknown',lease_id=NULL,error_code='LEASE_RECOVERY',updated_at=? WHERE request_id=? AND state='leased' AND lease_epoch=?", at, lease.request_id, lease.epoch);
          await this.event(lease.request_id, "recovered", { leaseId: lease.lease_id, epoch: lease.epoch }, at, tx);
        }
        repaired.push(lease.request_id);
      }
      return repaired;
    });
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
export async function executeMcp2CliOperation<T>(ledger: Mcp2CliLedger, input: OperationInput & { owner: string; role?: Mcp2CliPrincipalRole; leaseSeconds?: number }, invoke: () => Promise<T>, now?: string): Promise<{ receipt: OperationReceipt; value: T }> {
  await ledger.begin(input);
  const lease = await ledger.claim(input.requestId, input.owner, input.leaseSeconds ?? 30, now, input.role ?? "operator");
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

export type Mcp2CliCatalogCall = OperationInput & { owner: string; role?: Mcp2CliPrincipalRole; leaseSeconds?: number };

/** Integration boundary for a Catalog-like adapter. Protocol implementations
 * only provide an invocation callback. Durable replay, lease ownership and
 * unknown-effect fencing stay identical for MCP, OpenAPI and GraphQL. */
export class Mcp2CliCatalogBridge {
  constructor(private readonly ledger: Mcp2CliLedger, private readonly defaultOwner: string, private readonly leaseSeconds = 30) {}

  async call<T>(input: Omit<Mcp2CliCatalogCall, "owner" | "leaseSeconds"> & { owner?: string; leaseSeconds?: number }, invoke: () => Promise<T>): Promise<{ receipt: OperationReceipt; value: T; replayed: boolean }> {
    const owner = input.owner ?? this.defaultOwner;
    // Bind request identity before any replay shortcut. This keeps returned
    // receipts idempotent while still rejecting a reused requestId whose
    // source, action, surface, revision, or input differs from the original.
    await this.ledger.begin(input);
    const existing = await this.ledger.get(input.requestId);
    if (existing?.state === "returned") {
      const receipt = await this.ledger.receipt(input.requestId);
      if (!receipt) throw new FactoryError("MCP2CLI_RECEIPT_MISSING", "已完成操作缺少持久回执", { requestId: input.requestId });
      return { receipt, value: receipt.result as T, replayed: true };
    }
    if (existing?.state === "unknown") throw new FactoryError("MCP2CLI_RECONCILIATION_REQUIRED", "操作效果未知，必须先对账", { requestId: input.requestId });
    const result = await executeMcp2CliOperation(this.ledger, { ...input, owner, role: input.role ?? "operator", leaseSeconds: input.leaseSeconds ?? this.leaseSeconds }, invoke);
    return { ...result, replayed: false };
  }
}
