import type { AsyncStateDatabase } from "../state-database";
import { FactoryError } from "./errors";
import { canonicalJson, type Clock, type IdSource, randomUuid, utcIso } from "./foundation";
import type { Receipt, ReceiptItem, ReceiptPayload, ReceiptStatus } from "./connectors";

type ReceiptRow = Omit<Receipt, "inputs" | "locator" | "items"> & { inputs: string; locator: string; items: string };
export type AsyncReceiptClaim = { station: string; key: string; jobId: string; runId?: string | null; inputs: Record<string, string[]>; verifyMethod: string };

function decode(row: ReceiptRow): Receipt {
  return { ...row, inputs: JSON.parse(row.inputs), locator: JSON.parse(row.locator), items: JSON.parse(row.items) };
}

function stateError(receipt: Receipt, op: string): FactoryError {
  return new FactoryError("RECEIPT_STATE_INVALID", `回执状态 ${receipt.status} 不允许执行 ${op}`, { receipt: receipt.id, status: receipt.status, op });
}

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function validatePayload(value: unknown, jobId?: string): ReceiptPayload {
  const problems: string[] = [];
  const detail = jobId ? { job: jobId } : {};
  if (!object(value)) throw new FactoryError("RECEIPT_INVALID", "回执载荷不合法", { ...detail, problems: ["receipt"] });
  if (typeof value.target !== "string" || !value.target) problems.push("target");
  if (!object(value.locator) || Object.values(value.locator).some((item) => typeof item !== "string")) problems.push("locator");
  if (value.items !== undefined && (!Array.isArray(value.items) || value.items.some((item) => !object(item)
    || typeof item.bean !== "string" || typeof item.locator !== "string"
    || (item.digest !== undefined && typeof item.digest !== "string")))) problems.push("items");
  if (value.note !== undefined && typeof value.note !== "string") problems.push("note");
  if (problems.length) throw new FactoryError("RECEIPT_INVALID", "回执载荷不合法", { ...detail, problems });
  return value as ReceiptPayload;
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

/** Promise-only Sink receipt repository for remote Bun.SQL providers. */
export class AsyncReceiptRepository {
  constructor(readonly db: AsyncStateDatabase, readonly clock: Clock, readonly ids?: IdSource) {}

  static async open(db: AsyncStateDatabase, clock: Clock, ids?: IdSource): Promise<AsyncReceiptRepository> {
    const repository = new AsyncReceiptRepository(db, clock, ids);
    await repository.init();
    return repository;
  }

  async init(): Promise<void> {
    const schema = `
      CREATE TABLE IF NOT EXISTS receipts (
        id VARCHAR(255) PRIMARY KEY, station_name VARCHAR(255) NOT NULL, station VARCHAR(255) NOT NULL,
        idempotency_key VARCHAR(255) NOT NULL, job_id VARCHAR(255) NOT NULL, run_id VARCHAR(255), inputs TEXT NOT NULL,
        status VARCHAR(32) NOT NULL, target TEXT, locator TEXT NOT NULL, items TEXT NOT NULL, note TEXT,
        verify_method VARCHAR(255) NOT NULL, verify_detail TEXT, verified_at VARCHAR(64), voided_by VARCHAR(255), void_reason TEXT,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
    `;
    for (const statement of splitSqlScript(schema)) await this.db.exec(statement);
    try {
      await this.db.exec(this.db.dialect === "mysql"
        ? "CREATE UNIQUE INDEX receipts_idem ON receipts(station_name,idempotency_key,status)"
        : "CREATE UNIQUE INDEX IF NOT EXISTS receipts_idem ON receipts(station_name,idempotency_key,status)");
    } catch (error) {
      const detail = error && typeof error === "object" && "detail" in error && (error as { detail?: { reason?: unknown } }).detail?.reason;
      const message = `${error instanceof Error ? error.message : String(error)} ${String(detail ?? "")}`;
      if (!/already exists|duplicate key|duplicate index|duplicate.*name/i.test(message)) throw error;
    }
  }

  private async getWith(db: AsyncStateDatabase, id: string): Promise<Receipt> {
    const row = await db.query<ReceiptRow>("SELECT * FROM receipts WHERE id=?").get(id);
    if (!row) throw new FactoryError("RECEIPT_NOT_FOUND", `找不到回执 ${id}`, { receipt: id });
    return decode(row);
  }

  async get(id: string): Promise<Receipt> { return this.getWith(this.db, id); }

  async claim(input: AsyncReceiptClaim): Promise<{ kind: "new" | "duplicate"; receipt: Receipt }> {
    const { station, key, jobId, runId, inputs, verifyMethod } = input;
    if (!key) throw new FactoryError("IDEMPOTENCY_KEY_EMPTY", "幂等键为空", { station });
    const stationName = station.replace(/^Station:/, "").replace(/@[^@]+$/, "");
    try {
      return await this.db.transaction(async (db) => {
      const active = await db.query<ReceiptRow>("SELECT * FROM receipts WHERE station_name=? AND idempotency_key=? AND status!='void'").get(stationName, key);
      if (active) {
        if (active.status === "verified") return { kind: "duplicate", receipt: decode(active) };
        if (active.status === "failed") throw new FactoryError("RECEIPT_UNVERIFIED_EXISTS", "同键已有未通过核验的回执", { station, key, receipt: active.id });
        throw new FactoryError("IDEMPOTENCY_CONFLICT", "幂等键已被占用", { station, key, receipt: active.id });
      }
      const at = utcIso(this.clock.now());
      const id = this.ids?.new("rc") ?? randomUuid();
      await db.query("INSERT INTO receipts (id,station_name,station,idempotency_key,job_id,run_id,inputs,status,locator,items,verify_method,created_at,updated_at) VALUES (?,?,?,?,?,?,?,'claimed',?, ?,?,?,?)")
        .run(id, stationName, station, key, jobId, runId ?? null, canonicalJson(inputs), "{}", "[]", verifyMethod, at, at);
      return { kind: "new", receipt: await this.getWith(db, id) };
      });
    } catch (error) {
      // A concurrent claimant may win the unique index after our initial
      // read. The transaction has rolled back, so re-read on a fresh
      // connection and preserve the repository-level idempotency result.
      const active = await this.db.query<ReceiptRow>("SELECT * FROM receipts WHERE station_name=? AND idempotency_key=? AND status!='void'").get(stationName, key);
      if (active?.status === "verified") return { kind: "duplicate", receipt: decode(active) };
      if (active?.status === "failed") throw new FactoryError("RECEIPT_UNVERIFIED_EXISTS", "同键已有未通过核验的回执", { station, key, receipt: active.id });
      if (active) throw new FactoryError("IDEMPOTENCY_CONFLICT", "幂等键已被占用", { station, key, receipt: active.id });
      throw error;
    }
  }

  async publish(id: string, value: unknown): Promise<Receipt> {
    return this.update(id, "publish", ["claimed"], async (db, current, at) => {
      const { target, locator, items = [], note = "" } = validatePayload(value, current.job_id);
      await db.query("UPDATE receipts SET status='published',target=?,locator=?,items=?,note=?,updated_at=? WHERE id=?")
        .run(target, canonicalJson(locator), canonicalJson(items), note, at, id);
    });
  }

  async settle(id: string, result: { ok: boolean; detail: string }): Promise<Receipt> {
    return this.update(id, "settle", ["published", "verified", "failed"], async (db, _current, at) => {
      await db.query("UPDATE receipts SET status=?,verify_detail=?,verified_at=?,updated_at=? WHERE id=?")
        .run(result.ok ? "verified" : "failed", result.detail, at, at, id);
    });
  }

  async void(id: string, input: { by: string; reason: string }): Promise<Receipt> {
    return this.update(id, "void", ["claimed", "published", "verified", "failed"], async (db, _current, at) => {
      await db.query("UPDATE receipts SET status='void',voided_by=?,void_reason=?,updated_at=? WHERE id=?")
        .run(input.by, input.reason, at, id);
    });
  }

  async list(options: { station?: string; status?: ReceiptStatus } = {}): Promise<Receipt[]> {
    const filters: string[] = [];
    const values: string[] = [];
    if (options.station) {
      filters.push("(station=? OR station_name=?)");
      values.push(options.station.startsWith("Station:") ? options.station : `Station:${options.station}`, options.station);
    }
    if (options.status) { filters.push("status=?"); values.push(options.status); }
    const where = filters.length ? ` WHERE ${filters.join(" AND ")}` : "";
    return (await this.db.query<ReceiptRow>(`SELECT * FROM receipts${where} ORDER BY created_at,id`).all(...values)).map(decode);
  }

  async forJob(jobId: string): Promise<Receipt | undefined> {
    const row = await this.db.query<ReceiptRow>("SELECT * FROM receipts WHERE job_id=? AND status!='void' ORDER BY created_at DESC,id DESC LIMIT 1").get(jobId);
    return row ? decode(row) : undefined;
  }

  private async update(id: string, op: string, states: readonly ReceiptStatus[], write: (db: AsyncStateDatabase, current: Receipt, at: string) => Promise<void>): Promise<Receipt> {
    return this.db.transaction(async (db) => {
      const current = await this.getWith(db, id);
      if (!states.includes(current.status)) throw stateError(current, op);
      await write(db, current, utcIso(this.clock.now()));
      return this.getWith(db, id);
    });
  }
}
