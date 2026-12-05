import { recoveredPublication } from "../archive-publications";
import { asyncTableColumns, type AsyncStateDatabase } from "../state-database";
import { insertIgnore } from "../sql";
import { receiptIdentityDigest } from "./connectors";
import { FactoryError } from "./errors";
import { canonicalJson, type Clock, type IdSource, randomUuid, utcIso } from "./foundation";
import type { Receipt, ReceiptItem, ReceiptPayload, ReceiptStatus } from "./connectors";

type ReceiptRow = Omit<Receipt, "inputs" | "locator" | "items"> & { inputs: string; locator: string; items: string; idempotency_digest?: string };
export type AsyncReceiptClaim = { station: string; key: string; jobId: string; runId?: string | null; inputs: Record<string, string[]>; verifyMethod: string };

function decode(row: ReceiptRow): Receipt {
  const { idempotency_digest: _digest, ...value } = row;
  return { ...value, inputs: JSON.parse(row.inputs), locator: JSON.parse(row.locator), items: JSON.parse(row.items) };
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
      idempotency_key TEXT NOT NULL, idempotency_digest VARCHAR(64), job_id VARCHAR(255) NOT NULL, run_id VARCHAR(255), inputs TEXT NOT NULL,
         status VARCHAR(32) NOT NULL, target TEXT, locator TEXT NOT NULL DEFAULT '{}', items TEXT NOT NULL DEFAULT '[]', note TEXT,
        verify_method VARCHAR(255) NOT NULL, verify_detail TEXT, verified_at VARCHAR(64), voided_by VARCHAR(255), void_reason TEXT,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
    `;
    const schemaSql = this.db.dialect === "mysql"
      ? schema.replace(/\bTEXT\b/g, "LONGTEXT").replace(/LONGTEXT NOT NULL DEFAULT ('[^']*')/g, "LONGTEXT NOT NULL DEFAULT ($1)")
      : schema;
    for (const statement of splitSqlScript(schemaSql)) await this.db.exec(statement);
    await this.db.exec("CREATE TABLE IF NOT EXISTS async_receipt_claims (digest VARCHAR(64) PRIMARY KEY, receipt_id VARCHAR(255) NOT NULL UNIQUE)");
    if (!(await asyncTableColumns(this.db, "receipts")).has("idempotency_digest")) {
      try { await this.db.exec("ALTER TABLE receipts ADD COLUMN idempotency_digest VARCHAR(64)"); }
      catch (error) {
        if (!(await asyncTableColumns(this.db, "receipts")).has("idempotency_digest")) throw error;
      }
    }
    if (this.db.dialect === "mysql") {
      const key = await this.db.query<{ data_type: string }>("SELECT DATA_TYPE AS data_type FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=? AND COLUMN_NAME=?").get("receipts", "idempotency_key");
      if (key?.data_type === "varchar") {
        const index = await this.db.query("SELECT 1 FROM INFORMATION_SCHEMA.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=? AND INDEX_NAME=? AND COLUMN_NAME=?")
          .get("receipts", "receipts_idem", "idempotency_key");
        if (index) {
          try { await this.db.exec("DROP INDEX receipts_idem ON receipts"); }
          catch (error) {
            const existing = await this.db.query("SELECT 1 FROM INFORMATION_SCHEMA.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=? AND INDEX_NAME=? AND COLUMN_NAME=?")
              .get("receipts", "receipts_idem", "idempotency_key");
            if (existing) throw error;
          }
        }
        await this.db.exec("ALTER TABLE receipts MODIFY COLUMN idempotency_key LONGTEXT NOT NULL");
      }
    } else {
      await this.db.exec("DROP INDEX IF EXISTS receipts_idem");
      await this.db.exec("CREATE INDEX IF NOT EXISTS async_receipts_digest ON receipts(station_name,idempotency_digest)");
    }
    await this.db.transaction(async (db) => {
      const rows = await db.query<ReceiptRow>(db.dialect === "mysql" || db.dialect === "postgres"
        ? "SELECT * FROM receipts WHERE status!='void' ORDER BY created_at,id FOR UPDATE"
        : "SELECT * FROM receipts WHERE status!='void' ORDER BY created_at,id").all();
      for (const row of rows) {
        const digest = receiptIdentityDigest(row.station_name, row.idempotency_key);
        if (row.idempotency_digest !== digest) await db.query("UPDATE receipts SET idempotency_digest=? WHERE id=?").run(digest, row.id);
        await db.query(insertIgnore(db.dialect ?? "sqlite", "async_receipt_claims", ["digest", "receipt_id"], ["digest"])).run(digest, row.id);
      }
    });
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
    const digest = receiptIdentityDigest(stationName, key);
    return this.db.transaction(async (db) => {
      const recovered = runId && await recoveredPublication(db, runId, digest);
      if (recovered) return { kind: "duplicate", receipt: recovered };
      const at = utcIso(this.clock.now());
      const id = this.ids?.new("rc") ?? randomUuid();
      const claimed = await db.query(insertIgnore(db.dialect ?? "sqlite", "async_receipt_claims", ["digest", "receipt_id"], ["digest"])).run(digest, id);
      if (!claimed.changes) {
        const active = await db.query<ReceiptRow>(db.dialect === "postgres" || db.dialect === "mysql"
          ? "SELECT receipts.* FROM receipts JOIN async_receipt_claims AS claims ON claims.receipt_id=receipts.id WHERE claims.digest=? FOR UPDATE"
          : "SELECT receipts.* FROM receipts JOIN async_receipt_claims AS claims ON claims.receipt_id=receipts.id WHERE claims.digest=?").get(digest);
        if (active?.idempotency_key === key && active.station_name === stationName) {
          if (active.status === "verified") return { kind: "duplicate", receipt: decode(active) };
          if (active.status === "failed") throw new FactoryError("RECEIPT_UNVERIFIED_EXISTS", "同键已有未通过核验的回执", { station, receipt: active.id });
        }
        throw new FactoryError("IDEMPOTENCY_CONFLICT", "幂等键已被占用", { station, receipt: active?.id });
      }
      await db.query("INSERT INTO receipts (id,station_name,station,idempotency_key,idempotency_digest,job_id,run_id,inputs,status,locator,items,verify_method,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,'claimed',?,?,?,?,?)")
        .run(id, stationName, station, key, digest, jobId, runId ?? null, canonicalJson(inputs), "{}", "[]", verifyMethod, at, at);
      return { kind: "new", receipt: await this.getWith(db, id) };
    });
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
      await db.query("DELETE FROM async_receipt_claims WHERE receipt_id=?").run(id);
    });
  }

  async noteFormatError(id: string, detail: unknown): Promise<void> {
    await this.db.query("UPDATE receipts SET verify_detail=?,updated_at=? WHERE id=? AND status='claimed'")
      .run(canonicalJson(detail), utcIso(this.clock.now()), id);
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
      // Match claim's lock order on the reservation and then the receipt.
      if (db.dialect === "postgres" || db.dialect === "mysql") {
        await db.query("SELECT digest FROM async_receipt_claims WHERE receipt_id=? FOR UPDATE").get(id);
      }
      const row = await db.query<ReceiptRow>(db.dialect === "postgres" || db.dialect === "mysql"
        ? "SELECT * FROM receipts WHERE id=? FOR UPDATE" : "SELECT * FROM receipts WHERE id=?").get(id);
      if (!row) throw new FactoryError("RECEIPT_NOT_FOUND", "找不到回执", { receipt: id });
      const current = decode(row);
      if (!states.includes(current.status)) throw stateError(current, op);
      await write(db, current, utcIso(this.clock.now()));
      return this.getWith(db, id);
    });
  }
}
