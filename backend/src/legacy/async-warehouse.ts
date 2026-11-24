import { createHash } from "node:crypto";
import { mkdir, readFile, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { BlobProvider } from "../providers";
import type { AsyncStateDatabase } from "../state-database";
import { FactoryError } from "./errors";
import { canonicalBytes, canonicalJson, type Clock, type IdSource, digestBytes, randomUuid, utcIso } from "./foundation";
import type { Bean, BeanDraft, FileRef } from "./warehouse";
import { mediaTypeOf } from "./warehouse";
import { insertIgnore, upsert } from "../sql";

const TYPE = /^[A-Za-z0-9][A-Za-z0-9._-]*@[0-9]+\.[0-9]+$/;
const DIGEST = /^sha256:[0-9a-f]{64}$/;

type PayloadRow = { path: string; digest: string; size: number; media_type: string; position?: number | null };
type BeanRow = { id: string; type: string; meta_json: string; facts_json: string; sealed: number | string | boolean; created_at: string; expired_at: string | null };

function checkDigest(value: string): void {
  if (!DIGEST.test(value)) throw new FactoryError("DIGEST_INVALID", "摘要格式不合法", { digest: value });
}

function checkPath(path: string): void {
  if (!path || path.startsWith("/") || /[\\:*?"<>|]/.test(path)) throw new FactoryError("PAYLOAD_PATH_INVALID", "payload 路径不合法", { path });
  const parts = path.replaceAll("\\", "/").split("/");
  if (parts.some((part) => !part || part === "." || part === "..")) throw new FactoryError("PAYLOAD_PATH_INVALID", "payload 路径不合法", { path });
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
      const value = script.slice(start, index).trim();
      if (value) statements.push(value);
      start = index + 1;
    }
  }
  const tail = script.slice(start).trim();
  if (tail) statements.push(tail);
  return statements;
}

function digestBytesWithSize(bytes: Uint8Array): { digest: string; size: number } {
  return { digest: `sha256:${createHash("sha256").update(bytes).digest("hex")}`, size: bytes.byteLength };
}

function beanIdentity(type: string, meta: Record<string, unknown>, payload: readonly PayloadRow[]): string {
  return digestBytes(canonicalBytes({ type, meta, payload }));
}

/** Promise-only CAS warehouse for remote Bun.SQL providers. */
export class AsyncWarehouse {
  constructor(
    readonly root: string,
    readonly db: AsyncStateDatabase,
    readonly clock: Clock,
    readonly ids?: IdSource,
    readonly blob?: BlobProvider,
  ) {}

  static async open(root: string, db: AsyncStateDatabase, clock: Clock, ids?: IdSource, blob?: BlobProvider): Promise<AsyncWarehouse> {
    const warehouse = new AsyncWarehouse(root, db, clock, ids, blob);
    await warehouse.init();
    return warehouse;
  }

  async init(): Promise<void> {
    await mkdir(join(this.root, "cas"), { recursive: true });
    const sealId = this.db.dialect === "mysql" ? "BIGINT AUTO_INCREMENT" : this.db.dialect === "postgres" ? "BIGSERIAL" : "TEXT";
    const schema = `
      CREATE TABLE IF NOT EXISTS beans (id TEXT PRIMARY KEY, type TEXT NOT NULL, meta_json TEXT NOT NULL, facts_json TEXT NOT NULL, sealed INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, expired_at TEXT);
      CREATE TABLE IF NOT EXISTS payload_files (bean_id TEXT NOT NULL, path TEXT NOT NULL, digest TEXT NOT NULL, size INTEGER NOT NULL, media_type TEXT NOT NULL, position INTEGER, PRIMARY KEY(bean_id,path));
      CREATE TABLE IF NOT EXISTS seals (id ${sealId} PRIMARY KEY, bean_id TEXT NOT NULL, job_id TEXT, report_digest TEXT NOT NULL, facts_json TEXT NOT NULL, sealed_at TEXT NOT NULL, UNIQUE(bean_id, report_digest, job_id));
      CREATE TABLE IF NOT EXISTS lineage (job_id TEXT NOT NULL, direction TEXT NOT NULL, port TEXT NOT NULL, ordinal INTEGER NOT NULL, bean_id TEXT NOT NULL, PRIMARY KEY(job_id,direction,port,ordinal));
      CREATE TABLE IF NOT EXISTS bean_labels (bean_id TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, set_by TEXT NOT NULL, at TEXT NOT NULL, PRIMARY KEY(bean_id,key));
      CREATE TABLE IF NOT EXISTS warehouse_sequences (name TEXT PRIMARY KEY, value BIGINT NOT NULL);
    `;
    const schemaSql = this.db.dialect === "mysql"
      ? schema.replace(/\bTEXT\b/g, "LONGTEXT")
        .replace(/\b(id|bean_id|type|path|digest|job_id|report_digest|created_at|sealed_at|key|set_by|name|direction|port|media_type)\s+LONGTEXT\b/gi, "$1 VARCHAR(255)")
        .replace(/CREATE INDEX IF NOT EXISTS /g, "CREATE INDEX ")
      : schema;
    for (const statement of splitSqlScript(schemaSql)) await this.db.exec(statement);
    const dialect = this.db.dialect === "postgres" || this.db.dialect === "mysql" ? this.db.dialect : "sqlite";
    await this.db.query(insertIgnore(dialect, "warehouse_sequences", ["name", "value"], ["name"], ["?", "?"])).run("seals", 0);
    const maxIdSql = dialect === "mysql"
      ? "SELECT MAX(CAST(id AS SIGNED)) AS max FROM seals"
      : "SELECT MAX(CAST(id AS BIGINT)) AS max FROM seals";
    const existingMax = await this.db.query<{ max: string | number | null }>(maxIdSql).get();
    const max = Number(existingMax?.max);
    if (Number.isFinite(max) && max > 0) {
      await this.db.query("UPDATE warehouse_sequences SET value=CASE WHEN value<? THEN ? ELSE value END WHERE name=?").run(max, max, "seals");
      if (dialect === "postgres") {
        const sequence = await this.db.query<{ sequence: string | null }>("SELECT pg_get_serial_sequence(?,?) AS sequence").get("seals", "id");
        if (sequence?.sequence) await this.db.query("SELECT setval(?,?)").get(sequence.sequence, max);
      }
    }
    try { await this.db.exec("ALTER TABLE payload_files ADD COLUMN position INTEGER"); } catch (error) {
      const detail = error && typeof error === "object" && "detail" in error && (error as { detail?: { reason?: unknown } }).detail?.reason;
      const message = `${error instanceof Error ? error.message : String(error)} ${String(detail ?? "")}`;
      if (!/duplicate column|already exists|duplicate field/i.test(message)) throw error;
    }
  }

  blobPath(digest: string): string {
    checkDigest(digest);
    if (this.blob) return this.blob.blobPath(digest);
    const hex = digest.slice(7);
    return join(this.root, "cas", "sha256", hex.slice(0, 2), hex.slice(2));
  }

  async ensureLocal(digest: string): Promise<string> {
    checkDigest(digest);
    const destination = this.blobPath(digest);
    if (this.blob) {
      try { await this.blob.getFile(digest, destination); }
      catch (error) { throw new FactoryError("CAS_MISSING", "provider blob cannot be materialized locally", { digest, reason: error instanceof Error ? error.message : String(error) }); }
    }
    return destination;
  }

  private async storeFile(source: string): Promise<{ digest: string; size: number }> {
    if (this.blob) {
      const digest = await this.blob.putFile(source);
      checkDigest(digest);
      const size = (await stat(source)).size;
      return { digest, size };
    }
    const bytes = await readFile(source);
    const stored = digestBytesWithSize(bytes);
    const destination = this.blobPath(stored.digest);
    await mkdir(dirname(destination), { recursive: true });
    let exists = true;
    try { await stat(destination); } catch (error) {
      if ((error as { code?: string }).code === "ENOENT") exists = false;
      else throw error;
    }
    if (!exists) await Bun.write(destination, bytes);
    return stored;
  }

  private async beanWith(db: AsyncStateDatabase, id: string): Promise<Bean> {
    const row = await db.query<BeanRow>("SELECT * FROM beans WHERE id=?").get(id);
    if (!row) throw new FactoryError("BEAN_NOT_FOUND", `Bean ${id} 不存在`, { beanId: id });
    const payload = await db.query<PayloadRow>("SELECT path,digest,size,media_type,position FROM payload_files WHERE bean_id=? ORDER BY position,path").all(id);
    return {
      id: row.id, type: row.type, meta: JSON.parse(row.meta_json), facts: JSON.parse(row.facts_json),
      payload: payload.map((item) => ({ path: item.path, digest: item.digest, size: Number(item.size), mediaType: item.media_type })),
      sealed: row.sealed === true || row.sealed === 1 || row.sealed === "1", createdAt: row.created_at,
      ...(row.expired_at ? { expiredAt: row.expired_at } : {}),
    };
  }

  async get(id: string): Promise<Bean> { return this.beanWith(this.db, id); }

  async label(id: string, key: string, value: string, by: string): Promise<void> {
    await this.db.query(upsert(this.db.dialect ?? "sqlite", "bean_labels", ["bean_id", "key", "value", "set_by", "at"], ["bean_id", "key"], ["value", "set_by", "at"]))
      .run(id, key, value, by, utcIso(this.clock.now()));
  }

  async add(draft: BeanDraft): Promise<Bean> {
    if (!TYPE.test(draft.type)) throw new FactoryError("BEAN_TYPE_INVALID", "Bean 类型必须带 minor", { type: draft.type });
    const meta = draft.meta ?? {};
    canonicalJson(meta);
    const records: PayloadRow[] = [];
    for (const [path, source] of Object.entries(draft.files)) {
      checkPath(path);
      const stored = await this.storeFile(source);
      records.push({ path, digest: stored.digest, size: stored.size, media_type: mediaTypeOf(path) });
    }
    const ordered = [...records].sort((left, right) => Buffer.from(left.path).compare(Buffer.from(right.path)));
    let id = beanIdentity(draft.type, meta, ordered);
    const previous = records.length > 1 ? beanIdentity(draft.type, meta, [...records].sort((a, b) => a.path.localeCompare(b.path))) : id;
    await this.db.transaction(async (db) => {
      if (await db.query("SELECT id FROM beans WHERE id=?").get(id)) return;
      if (previous !== id && await db.query("SELECT id FROM beans WHERE id=?").get(previous)) { id = previous; return; }
      const at = utcIso(this.clock.now());
      await db.query("INSERT INTO beans (id,type,meta_json,facts_json,sealed,created_at,expired_at) VALUES (?,?,?,?,0,?,NULL)").run(id, draft.type, canonicalJson(meta), canonicalJson({}), at);
      const insert = db.query("INSERT INTO payload_files (bean_id,path,digest,size,media_type,position) VALUES (?,?,?,?,?,?)");
      for (const [position, item] of ordered.entries()) await insert.run(id, item.path, item.digest, item.size, item.media_type, position);
    });
    return this.get(id);
  }

  async list(options: { typePrefix?: string; sealedOnly?: boolean; includeExpired?: boolean } = {}): Promise<Bean[]> {
    const clauses: string[] = [];
    if (options.sealedOnly ?? true) clauses.push("sealed=1");
    if (!options.includeExpired) clauses.push("expired_at IS NULL");
    const where = clauses.length ? ` WHERE ${clauses.join(" AND ")}` : "";
    const rows = await this.db.query<{ id: string }>(`SELECT id FROM beans${where} ORDER BY created_at,id`).all();
    const beans = await Promise.all(rows.map((row) => this.get(row.id)));
    return options.typePrefix ? beans.filter((bean) => bean.type.startsWith(options.typePrefix!)) : beans;
  }

  async sealMany(items: Array<[string, Record<string, unknown>]>, jobId: string | null, reportDigest: string): Promise<void> {
    checkDigest(reportDigest);
    await this.db.transaction(async (db) => {
      for (const [id, facts] of items) {
        const row = await db.query<{ facts_json: string; sealed: number | string | boolean }>("SELECT facts_json,sealed FROM beans WHERE id=?").get(id);
        if (!row) throw new FactoryError("BEAN_NOT_FOUND", `Bean ${id} 不存在`, { beanId: id });
        const factsJson = canonicalJson(facts);
        const firstSeal = await db.query("SELECT 1 FROM seals WHERE bean_id=? LIMIT 1").get(id);
        const sealed = row.sealed === true || row.sealed === 1 || row.sealed === "1";
        if (!firstSeal && !sealed) {
          await db.query("UPDATE beans SET facts_json=?,sealed=1 WHERE id=?").run(factsJson, id);
          await db.query("INSERT INTO seals (id,bean_id,job_id,report_digest,facts_json,sealed_at) VALUES (?,?,?,?,?,?)").run(await this.nextSealId(db), id, jobId, reportDigest, factsJson, utcIso(this.clock.now()));
        } else if (row.facts_json !== factsJson) throw new FactoryError("FACTS_CONFLICT", "封存 facts 与首次封存不一致", { beanId: id });
        else {
          const existing = jobId === null
            ? await db.query("SELECT 1 FROM seals WHERE bean_id=? AND report_digest=? AND job_id IS NULL").get(id, reportDigest)
            : await db.query("SELECT 1 FROM seals WHERE bean_id=? AND report_digest=? AND job_id=?").get(id, reportDigest, jobId);
          if (!existing) await db.query("INSERT INTO seals (id,bean_id,job_id,report_digest,facts_json,sealed_at) VALUES (?,?,?,?,?,?)").run(await this.nextSealId(db), id, jobId, reportDigest, factsJson, utcIso(this.clock.now()));
        }
      }
    });
  }

  private async nextSealId(db: AsyncStateDatabase): Promise<string> {
    const dialect = db.dialect === "postgres" || db.dialect === "mysql" ? db.dialect : "sqlite";
    await db.query(insertIgnore(dialect, "warehouse_sequences", ["name", "value"], ["name"], ["?", "?"])).run("seals", 0);
    await db.query("UPDATE warehouse_sequences SET value=value+1 WHERE name=?").run("seals");
    const row = await db.query<{ value: number }>("SELECT value FROM warehouse_sequences WHERE name=?").get("seals");
    if (!row) throw new FactoryError("BEAN_STATE_INVALID", "无法分配封存序号");
    return String(Number(row.value));
  }

  async materialize(id: string, destination: string, layout: "port" | "bean"): Promise<void> {
    if (layout !== "port" && layout !== "bean") throw new Error("layout must be port or bean");
    const bean = await this.get(id);
    if (bean.expiredAt) throw new FactoryError("BEAN_EXPIRED", "Bean 已过期", { beanId: id });
    try { if ((await stat(destination)).isFile()) throw new FactoryError("DEST_INVALID", "物化目标不是目录", { dest: destination }); }
    catch (error) { if ((error as { code?: string }).code !== "ENOENT") throw error; }
    await mkdir(destination, { recursive: true });
    const prefix = layout === "bean" ? join(destination, "payload") : destination;
    for (const file of bean.payload) {
      const target = join(prefix, ...file.path.replaceAll("\\", "/").split("/"));
      await mkdir(dirname(target), { recursive: true });
      await Bun.write(target, Bun.file(await this.ensureLocal(file.digest)));
    }
    await Bun.write(join(destination, "bean.json"), canonicalBytes({ id: bean.id, type: bean.type, facts: bean.facts, meta: bean.meta, payload: bean.payload.map((file) => ({ ...file, media_type: file.mediaType })) }));
  }

  async recordLineage(jobId: string, inputs: Record<string, string[]>, outputs: Record<string, string[]>): Promise<void> {
    await this.db.transaction(async (db) => {
      for (const id of [...Object.values(inputs), ...Object.values(outputs)].flat()) await this.beanWith(db, id);
      await db.query("DELETE FROM lineage WHERE job_id=?").run(jobId);
      for (const [direction, ports] of [["in", inputs], ["out", outputs]] as const) {
        for (const port of Object.keys(ports).sort()) for (const [ordinal, id] of ports[port].entries()) await db.query("INSERT INTO lineage (job_id,direction,port,ordinal,bean_id) VALUES (?,?,?,?,?)").run(jobId, direction, port, ordinal, id);
      }
    });
  }

  async lineage(id: string, direction: "up" | "down"): Promise<{ id: string; direction: "up" | "down"; jobs: Array<{ jobId: string; inputs: Record<string, string[]>; outputs: Record<string, string[]> }>; beans: string[] }> {
    await this.get(id);
    if (direction !== "up" && direction !== "down") throw new Error("direction must be up or down");
    const visitedBeans = new Set([id]);
    const visitedJobs = new Set<string>();
    const queue = [id];
    const sourceDirection = direction === "up" ? "out" : "in";
    const targetDirection = direction === "up" ? "in" : "out";
    for (let index = 0; index < queue.length; index += 1) {
      const relatedJobs = await this.db.query<{ job_id: string }>("SELECT DISTINCT job_id FROM lineage WHERE bean_id=? AND direction=?").all(queue[index], sourceDirection);
      for (const row of relatedJobs) {
        if (visitedJobs.has(row.job_id)) continue;
        visitedJobs.add(row.job_id);
        const relatedBeans = await this.db.query<{ bean_id: string }>("SELECT DISTINCT bean_id FROM lineage WHERE job_id=? AND direction=?").all(row.job_id, targetDirection);
        for (const item of relatedBeans) if (!visitedBeans.has(item.bean_id)) { visitedBeans.add(item.bean_id); queue.push(item.bean_id); }
      }
    }
    const jobs = await Promise.all([...visitedJobs].sort().map(async (jobId) => ({ jobId, inputs: await this.ports(jobId, "in"), outputs: await this.ports(jobId, "out") })));
    return { id, direction, jobs, beans: [...visitedBeans].filter((item) => item !== id).sort() };
  }

  private async ports(jobId: string, direction: string): Promise<Record<string, string[]>> {
    const ports: Record<string, string[]> = Object.create(null);
    const rows = await this.db.query<{ port: string; bean_id: string }>("SELECT port,bean_id FROM lineage WHERE job_id=? AND direction=? ORDER BY port,ordinal").all(jobId, direction);
    for (const row of rows) (ports[row.port] ??= []).push(row.bean_id);
    return { ...ports };
  }

  async verify(): Promise<Array<Record<string, string>>> {
    const digests = (await this.db.query<{ digest: string }>("SELECT DISTINCT digest FROM payload_files").all()).map((row) => row.digest);
    if (this.blob) return this.blob.verify(digests);
    const problems: Array<Record<string, string>> = [];
    for (const digest of digests) {
      try {
        const path = this.blobPath(digest);
        const info = await stat(path);
        if (!info.isFile()) { problems.push({ kind: "missing_blob", digest }); continue; }
        const actual = digestBytesWithSize(await readFile(path)).digest;
        if (actual !== digest) problems.push({ kind: "digest_mismatch", digest });
      }
      catch { problems.push({ kind: "missing_blob", digest }); }
    }
    return problems;
  }
}

export async function rejectExpiredAsync(warehouse: AsyncWarehouse, inputs: Record<string, string | string[]>): Promise<void> {
  for (const values of Object.values(inputs)) for (const id of Array.isArray(values) ? values : [values]) if ((await warehouse.get(id)).expiredAt) throw new FactoryError("BEAN_EXPIRED", "Bean 已过期", { beanId: id });
}
