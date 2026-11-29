import type { StateDatabase } from "../state-database";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, renameSync, statSync, unlinkSync } from "node:fs";
import { open } from "node:fs/promises";
import { dirname, join } from "node:path";
import { canonicalBytes, canonicalJson, digestBytes, digestFile, randomUuid, utcIso, type Clock, type IdSource } from "./foundation";
import { FactoryError } from "./errors";
import { listFiles } from "../../mrl/factory/paths";
import type { BlobProvider } from "../providers";
import { ensureColumn } from "./schema";

const TYPE = /^[A-Za-z0-9][A-Za-z0-9._-]*@[0-9]+\.[0-9]+$/;
const DIGEST = /^sha256:[0-9a-f]{64}$/;
const MEDIA: Record<string, string> = {
  aac: "audio/aac", avif: "image/avif", bmp: "image/bmp", css: "text/css", csv: "text/csv", gif: "image/gif",
  htm: "text/html", html: "text/html", jpeg: "image/jpeg", jpg: "image/jpeg", js: "text/javascript", json: "application/json",
  m4a: "audio/mp4", md: "text/markdown", markdown: "text/markdown", mov: "video/quicktime", mp3: "audio/mpeg", mp4: "video/mp4",
  pdf: "application/pdf", png: "image/png", srt: "application/x-subrip", svg: "image/svg+xml", ts: "text/typescript", txt: "text/plain",
  vtt: "text/vtt", wav: "audio/wav", webm: "video/webm", webp: "image/webp", xml: "application/xml", yaml: "application/yaml", yml: "application/yaml",
};
const MEDIA_EXTENSIONS: Record<string, string> = Object.fromEntries(Object.entries(MEDIA).map(([extension, mediaType]) => [mediaType, extension]));
const bun = () => (globalThis as { Bun?: { file: (path: string) => unknown; write: (path: string, source: unknown) => Promise<number> } }).Bun;
async function copyFile(source: string, destination: string): Promise<void> {
  const runtime = bun();
  if (!runtime) throw new FactoryError("RUNTIME_UNAVAILABLE", "Bun runtime is required");
  await runtime.write(destination, runtime.file(source));
}
function checkDigest(digest: string): void { if (!DIGEST.test(digest)) throw new FactoryError("DIGEST_INVALID", "摘要格式不合法", { digest }); }
function jsonParse(value: unknown): any { return typeof value === "string" ? JSON.parse(value) : value; }
function isObject(value: unknown): value is Record<string, unknown> { return Boolean(value) && typeof value === "object" && !Array.isArray(value); }

export interface FileRef { path: string; digest: string; size: number; mediaType: string; }
export interface Bean { id: string; type: string; meta: Record<string, unknown>; facts: Record<string, unknown>; payload: FileRef[]; sealed: boolean; createdAt: string; expiredAt?: string; }
export interface BeanDraft { type: string; meta?: Record<string, unknown>; files: Record<string, string>; }
type PayloadIdentity = { path: string; digest: string; size: number; media_type: string };
type OpenFileReader = Pick<Awaited<ReturnType<typeof open>>, "read">;

function beanId(type: string, meta: Record<string, unknown>, payload: PayloadIdentity[]): string {
  return digestBytes(canonicalBytes({ type, meta, payload }));
}

export function mediaTypeOf(path: string): string {
  const name = path.replaceAll("\\", "/").split("/").pop() ?? path;
  const dot = name.lastIndexOf(".");
  return dot < 0 ? "application/octet-stream" : MEDIA[name.slice(dot + 1).toLowerCase()] ?? "application/octet-stream";
}
export function mediaTypeFromBytes(bytes: Uint8Array): string | undefined {
  if (bytes.length >= 5 && new TextDecoder().decode(bytes.subarray(0, 5)) === "%PDF-") return "application/pdf";
  const text = new TextDecoder().decode(bytes.subarray(0, 1024)).replace(/^\uFEFF/, "").trimStart();
  if (/^<!doctype\s+html(?:\s|>)/i.test(text) || /^<html(?:\s|>)/i.test(text)) return "text/html";
  return undefined;
}
export function extensionForMediaType(mediaType: string | undefined): string | undefined {
  return mediaType ? MEDIA_EXTENSIONS[mediaType.toLowerCase()] : undefined;
}
export function fileDownloadName(path: string | undefined, mediaType: string | undefined, fallback: string): string {
  const basename = path?.replaceAll("\\", "/").split("/").at(-1)?.trim();
  const name = basename && !basename.includes(":") ? basename : fallback;
  if (/\.[a-z0-9]{1,12}$/i.test(name)) return name;
  const extension = extensionForMediaType(mediaType) ?? extensionForMediaType(mediaTypeOf(name));
  return extension ? `${name}.${extension}` : name;
}
function checkPayloadPath(path: string): void {
  if (!path || path.startsWith("/") || /[\\:*?"<>|]/.test(path)) throw new FactoryError("PAYLOAD_PATH_INVALID", "payload 路径不合法", { path });
  const parts = path.replaceAll("\\", "/").split("/");
  if (parts.some((part) => !part || part === "." || part === "..")) throw new FactoryError("PAYLOAD_PATH_INVALID", "payload 路径不合法", { path });
}

export class Warehouse {
  private readonly root: string;
  constructor(root: string, readonly db: StateDatabase, readonly clock: Clock, readonly ids?: IdSource, private readonly blob?: BlobProvider) {
    this.root = root;
    mkdirSync(join(root, "cas"), { recursive: true });
    mkdirSync(join(root, "tmp"), { recursive: true });
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS beans (id TEXT PRIMARY KEY, type TEXT NOT NULL, meta_json TEXT NOT NULL, facts_json TEXT NOT NULL, sealed INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, expired_at TEXT);
      CREATE TABLE IF NOT EXISTS payload_files (bean_id TEXT NOT NULL REFERENCES beans(id), path TEXT NOT NULL, digest TEXT NOT NULL, size INTEGER NOT NULL, media_type TEXT NOT NULL, position INTEGER, PRIMARY KEY(bean_id,path));
      CREATE TABLE IF NOT EXISTS seals (id INTEGER PRIMARY KEY, bean_id TEXT NOT NULL REFERENCES beans(id), job_id TEXT, report_digest TEXT NOT NULL, facts_json TEXT NOT NULL, sealed_at TEXT NOT NULL, UNIQUE(bean_id, report_digest, job_id));
      CREATE TABLE IF NOT EXISTS lineage (job_id TEXT NOT NULL, direction TEXT NOT NULL, port TEXT NOT NULL, ordinal INTEGER NOT NULL, bean_id TEXT NOT NULL REFERENCES beans(id), PRIMARY KEY(job_id,direction,port,ordinal));
      CREATE TABLE IF NOT EXISTS bean_labels (bean_id TEXT NOT NULL REFERENCES beans(id), key TEXT NOT NULL, value TEXT NOT NULL, set_by TEXT NOT NULL, at TEXT NOT NULL, PRIMARY KEY(bean_id,key));
      CREATE INDEX IF NOT EXISTS beans_type ON beans(type);
      CREATE INDEX IF NOT EXISTS lineage_bean ON lineage(bean_id);
    `);
    ensureColumn(db, "payload_files", "position", "INTEGER");
    this.ensurePayloadPositions();
    db.exec("CREATE INDEX IF NOT EXISTS payload_files_order ON payload_files(bean_id,position)");
    this.syncPostgresSealSequence();
  }
  private syncPostgresSealSequence(): void {
    if (this.db.dialect !== "postgres") return;
    const sequence = this.db.query<{ sequence: string | null }>("SELECT pg_get_serial_sequence(?,?) AS sequence").get("seals", "id");
    const max = this.db.query<{ max: number | null }>("SELECT MAX(CAST(id AS BIGINT)) AS max FROM seals").get();
    if (sequence?.sequence && Number.isFinite(Number(max?.max)) && Number(max?.max) > 0) {
      this.db.query("SELECT setval(?,?)").get(sequence.sequence, Number(max?.max));
    }
  }
  private ensurePayloadPositions(): void {
    const beans = this.db.query<{ id: string; type: string; meta_json: string }>("SELECT id,type,meta_json FROM beans").all();
    for (const bean of beans) {
      const rows = this.db.query<PayloadIdentity & { position: number | null }>("SELECT path,digest,size,media_type,position FROM payload_files WHERE bean_id=?").all(bean.id);
      if (!rows.length || rows.every((row) => row.position !== null && row.position !== undefined)) continue;
      const utf8 = [...rows].sort((left, right) => Buffer.from(left.path, "utf8").compare(Buffer.from(right.path, "utf8")));
      const locale = [...rows].sort((left, right) => left.path.localeCompare(right.path));
      let ordered = utf8;
      const meta = jsonParse(bean.meta_json);
      if (beanId(bean.type, meta, utf8) !== bean.id && beanId(bean.type, meta, locale) === bean.id) ordered = locale;
      const update = this.db.query("UPDATE payload_files SET position=? WHERE bean_id=? AND path=?");
      ordered.forEach((row, position) => update.run(position, bean.id, row.path));
    }
  }
  blobPath(digest: string): string {
    checkDigest(digest);
    if (this.blob) return this.blob.blobPath(digest);
    const hex = digest.slice("sha256:".length);
    return join(this.root, "cas", "sha256", hex.slice(0, 2), hex.slice(2));
  }
  /** Ensure a provider-backed object is materialized in the local cache path. */
  async ensureLocal(digest: string): Promise<string> {
    checkDigest(digest);
    const destination = this.blobPath(digest);
    if (!this.blob) return destination;
    try {
      await this.blob.getFile(digest, destination);
    } catch (error) {
      throw new FactoryError("CAS_MISSING", "provider blob cannot be materialized locally", { digest, reason: error instanceof Error ? error.message : String(error) });
    }
    return destination;
  }
  async putFile(source: string): Promise<string> {
    if (this.blob) return this.blob.putFile(source);
    return (await this.storeFile(source)).digest;
  }
  private async storeFile(source: string): Promise<{ digest: string; size: number }> {
    if (this.blob) {
      const digest = await this.blob.putFile(source);
      const size = statSync(source).size;
      return { digest, size };
    }
    const input = await open(source, "r");
    try { return await this.putOpenedFile(input); }
    finally { await input.close(); }
  }

  /** Store a validated open file without opening its original path again. The caller owns the handle. */
  async putOpenedFile(input: OpenFileReader, expectedSize?: number, inspectChunk?: (chunk: Uint8Array) => void): Promise<{ digest: string; size: number }> {
    const scratch = join(this.root, "tmp");
    mkdirSync(scratch, { recursive: true });
    const part = join(scratch, `cas-${randomUuid()}.part`);
    let ownsPart = false;
    const hash = createHash("sha256");
    const buffer = new Uint8Array(1024 * 1024);
    let size = 0;
    try {
      const output = await open(part, "wx");
      ownsPart = true;
      try {
        while (true) {
          const { bytesRead } = await input.read(buffer, 0, buffer.length, size);
          if (bytesRead === 0) break;
          if (expectedSize !== undefined && size + bytesRead > expectedSize) {
            throw new FactoryError("CAS_SIZE_CHANGED", "收货过程中读取的字节数与已检查的文件大小不符");
          }
          const chunk = buffer.subarray(0, bytesRead);
          inspectChunk?.(chunk);
          let offset = 0;
          while (offset < bytesRead) {
            const { bytesWritten } = await output.write(buffer, offset, bytesRead - offset, null);
            if (bytesWritten === 0) throw new Error("CAS staging file stopped accepting bytes");
            offset += bytesWritten;
          }
          hash.update(chunk);
          size += bytesRead;
        }
        if (expectedSize !== undefined && size !== expectedSize) {
          throw new FactoryError("CAS_SIZE_CHANGED", "收货过程中读取的字节数与已检查的文件大小不符");
        }
      } finally { await output.close(); }

      const digest = `sha256:${hash.digest("hex")}`;
      if (this.blob) {
        let stored: string;
        try { stored = await this.blob.putFile(part); }
        catch (error) { throw new FactoryError("PROVIDER_UNAVAILABLE", "provider blob cannot be stored", { reason: error instanceof Error ? error.message : String(error) }); }
        if (stored !== digest) throw new FactoryError("CAS_CONFLICT", "provider returned an unexpected blob digest", { digest, stored });
        return { digest, size };
      }
      const destination = this.blobPath(digest);
      if (!existsSync(destination)) {
        mkdirSync(dirname(destination), { recursive: true });
        // Serialize only publication across processes sharing the warehouse database.
        this.db.transaction(() => {
          if (!existsSync(destination)) {
            renameSync(part, destination);
            ownsPart = false;
          }
        }).immediate();
      }
      return { digest, size };
    } finally {
      if (ownsPart) unlinkSync(part);
    }
  }
  async add(draft: BeanDraft): Promise<Bean> {
    if (!TYPE.test(draft.type)) throw new FactoryError("BEAN_TYPE_INVALID", "Bean 类型必须带 minor", { type: draft.type });
    const meta = draft.meta ?? {};
    canonicalJson(meta);
    const payload: FileRef[] = [];
    for (const [path, source] of Object.entries(draft.files)) {
      checkPayloadPath(path);
      const { digest, size } = await this.storeFile(source);
      payload.push({ path, digest, size, mediaType: mediaTypeOf(path) });
    }
    const records = payload.map(({ path, digest, size, mediaType }) => ({ path, digest, size, media_type: mediaType }));
    const ordered = records.map((record) => ({ record, pathBytes: Buffer.from(record.path, "utf8") }))
      .sort((left, right) => left.pathBytes.compare(right.pathBytes))
      .map(({ record }) => record);
    let id = beanId(draft.type, meta, ordered);
    const timestamp = utcIso(this.clock.now());
    this.db.transaction(() => {
      const find = this.db.query("SELECT id FROM beans WHERE id = ?");
      if (!find.get(id)) {
        // Earlier Bun builds sorted by locale before hashing and inserting payload rows.
        const previous = records.length > 1 ? beanId(draft.type, meta, records.sort((a, b) => a.path.localeCompare(b.path))) : id;
        if (previous !== id && find.get(previous)) id = previous;
        else {
          this.db.query("INSERT INTO beans (id,type,meta_json,facts_json,sealed,created_at,expired_at) VALUES (?,?,?,?,0,?,NULL)").run(id, draft.type, canonicalJson(meta), canonicalJson({}), timestamp);
          const insert = this.db.query("INSERT INTO payload_files (bean_id,path,digest,size,media_type,position) VALUES (?,?,?,?,?,?)");
          ordered.forEach((item, position) => insert.run(id, item.path, item.digest, item.size, item.media_type, position));
        }
      }
    }).immediate();
    return this.get(id);
  }
  get(id: string): Bean {
    const row = this.db.query("SELECT * FROM beans WHERE id = ?").get(id) as any;
    if (!row) throw new FactoryError("BEAN_NOT_FOUND", `Bean ${id} 不存在`, { beanId: id });
    const payload = (this.db.query("SELECT path,digest,size,media_type FROM payload_files WHERE bean_id = ? ORDER BY position, path").all(id) as any[]).map((item) => ({ path: item.path, digest: item.digest, size: item.size, mediaType: item.media_type }));
    const sealed = row.sealed === true || row.sealed === 1 || row.sealed === "1";
    return { id: row.id, type: row.type, meta: jsonParse(row.meta_json), facts: jsonParse(row.facts_json), payload, sealed, createdAt: row.created_at, ...(row.expired_at ? { expiredAt: row.expired_at } : {}) };
  }
  list(options: { typePrefix?: string; sealedOnly?: boolean; includeExpired?: boolean } = {}): Bean[] {
    const clauses: string[] = [];
    if (options.sealedOnly ?? true) clauses.push("sealed = 1");
    if (!options.includeExpired) clauses.push("expired_at IS NULL");
    const where = clauses.length ? ` WHERE ${clauses.join(" AND ")}` : "";
    const rows = this.db.query(`SELECT id FROM beans${where} ORDER BY created_at,id`).all() as any[];
    return rows.map((row) => this.get(row.id)).filter((bean) => !options.typePrefix || bean.type.startsWith(options.typePrefix));
  }
  sealMany(items: Array<[string, Record<string, unknown>]>, jobId: string | null, reportDigest: string): void {
    checkDigest(reportDigest);
    this.db.transaction(() => {
      for (const [id, facts] of items) {
        const row = this.db.query("SELECT facts_json,sealed FROM beans WHERE id = ?").get(id) as any;
        if (!row) throw new FactoryError("BEAN_NOT_FOUND", `Bean ${id} 不存在`, { beanId: id });
        const factsJson = canonicalJson(facts);
        const firstSeal = this.db.query("SELECT 1 FROM seals WHERE bean_id = ? LIMIT 1").get(id);
        const sealed = row.sealed === true || row.sealed === 1 || row.sealed === "1";
        if (!firstSeal && !sealed) {
          this.db.query("UPDATE beans SET facts_json = ?, sealed = 1 WHERE id = ?").run(factsJson, id);
          this.db.query("INSERT INTO seals (bean_id,job_id,report_digest,facts_json,sealed_at) VALUES (?,?,?,?,?)").run(id, jobId, reportDigest, factsJson, utcIso(this.clock.now()));
        } else if (row.facts_json !== factsJson) throw new FactoryError("FACTS_CONFLICT", "封存 facts 与首次封存不一致", { beanId: id });
        else if (!this.db.query("SELECT 1 FROM seals WHERE bean_id = ? AND report_digest = ? AND job_id IS ?").get(id, reportDigest, jobId)) this.db.query("INSERT INTO seals (bean_id,job_id,report_digest,facts_json,sealed_at) VALUES (?,?,?,?,?)").run(id, jobId, reportDigest, factsJson, utcIso(this.clock.now()));
      }
    }).immediate();
  }
  async materialize(id: string, destination: string, layout: "port" | "bean"): Promise<void> {
    const bean = this.get(id);
    if (bean.expiredAt) throw new FactoryError("BEAN_EXPIRED", "Bean 已过期", { beanId: id });
    if (layout !== "port" && layout !== "bean") throw new Error("layout must be port or bean");
    const target = statSync(destination, { throwIfNoEntry: false });
    if (target && !target.isDirectory()) throw new FactoryError("DEST_INVALID", "物化目标不是目录", { dest: destination });
    mkdirSync(destination, { recursive: true });
    const prefix = layout === "bean" ? join(destination, "payload") : destination;
    for (const file of bean.payload) { const target = join(prefix, ...file.path.replaceAll("\\", "/").split("/")); mkdirSync(join(target, ".."), { recursive: true }); await copyFile(await this.ensureLocal(file.digest), target); }
    const body = { id: bean.id, type: bean.type, facts: bean.facts, meta: bean.meta, payload: bean.payload.map((file) => ({ path: file.path, digest: file.digest, size: file.size, media_type: file.mediaType })) };
    const runtime = bun(); if (!runtime) throw new FactoryError("RUNTIME_UNAVAILABLE", "Bun runtime is required"); await runtime.write(join(destination, "bean.json"), canonicalBytes(body));
  }
  recordLineage(jobId: string, inputs: Record<string, string[]>, outputs: Record<string, string[]>): void {
    this.db.transaction(() => {
      for (const ids of [...Object.values(inputs), ...Object.values(outputs)]) for (const id of ids) { this.get(id); }
      this.db.query("DELETE FROM lineage WHERE job_id = ?").run(jobId);
      for (const [direction, ports] of [["in", inputs], ["out", outputs]] as const) for (const port of Object.keys(ports).sort()) ports[port].forEach((id, ordinal) => this.db.query("INSERT INTO lineage (job_id,direction,port,ordinal,bean_id) VALUES (?,?,?,?,?)").run(jobId, direction, port, ordinal, id));
    }).immediate();
  }
  lineage(id: string, direction: "up" | "down"): { id: string; direction: "up" | "down"; jobs: Array<{ jobId: string; inputs: Record<string, string[]>; outputs: Record<string, string[]> }>; beans: string[] } {
    this.get(id);
    if (direction !== "up" && direction !== "down") throw new Error("direction must be up or down");
    const visitedBeans = new Set([id]); const visitedJobs = new Set<string>(); const queue = [id];
    const sourceDirection = direction === "up" ? "out" : "in";
    const targetDirection = direction === "up" ? "in" : "out";
    const relatedJobs = this.db.query<{ job_id: string }>("SELECT DISTINCT job_id FROM lineage WHERE bean_id = ? AND direction = ?");
    const relatedBeans = this.db.query<{ bean_id: string }>("SELECT DISTINCT bean_id FROM lineage WHERE job_id = ? AND direction = ?");
    for (let index = 0; index < queue.length; index += 1) {
      const rows = relatedJobs.all(queue[index], sourceDirection);
      for (const row of rows) {
        if (visitedJobs.has(row.job_id)) continue;
        visitedJobs.add(row.job_id);
        for (const item of relatedBeans.all(row.job_id, targetDirection)) {
          if (visitedBeans.has(item.bean_id)) continue;
          visitedBeans.add(item.bean_id);
          queue.push(item.bean_id);
        }
      }
    }
    const jobs = [...visitedJobs].sort().map((jobId) => ({ jobId, inputs: this.ports(jobId, "in"), outputs: this.ports(jobId, "out") }));
    return { id, direction, jobs, beans: [...visitedBeans].filter((item) => item !== id).sort() };
  }
  private ports(jobId: string, direction: string): Record<string, string[]> {
    const ports: Record<string, string[]> = Object.create(null);
    const rows = this.db.query<{ port: string; bean_id: string }>(
      "SELECT port,bean_id FROM lineage WHERE job_id = ? AND direction = ? ORDER BY port,ordinal",
    ).all(jobId, direction);
    for (const { port, bean_id } of rows) (ports[port] ??= []).push(bean_id);
    return { ...ports };
  }
  labels(id: string): Record<string, string> { this.get(id); return Object.fromEntries((this.db.query("SELECT key,value FROM bean_labels WHERE bean_id = ?").all(id) as any[]).map((row) => [row.key, row.value])); }
  label(id: string, key: string, value: string, by: string): void {
    this.get(id);
    this.db.transaction(() => {
      const at = utcIso(this.clock.now());
      const existing = this.db.query("SELECT 1 FROM bean_labels WHERE bean_id=? AND key=?").get(id, key);
      if (existing) this.db.query("UPDATE bean_labels SET value=?,set_by=?,at=? WHERE bean_id=? AND key=?").run(value, by, at, id, key);
      else this.db.query("INSERT INTO bean_labels (bean_id,key,value,set_by,at) VALUES (?,?,?,?,?)").run(id, key, value, by, at);
    }).immediate();
  }
  async verify(): Promise<Array<Record<string, string>>> {
    if (this.blob) {
      const digests = this.db.query<{ digest: string }>("SELECT DISTINCT digest FROM payload_files").all().map(({ digest }) => digest);
      return this.blob.verify(digests);
    }
    const problems: Array<Record<string, string>> = [];
    const cas = join(this.root, "cas", "sha256");
    for (const file of listFiles(cas)) if (statSync(file).isFile()) { const parts = file.replaceAll("\\", "/").split("/"); const expected = `sha256:${parts.at(-2)}${parts.at(-1)}`; if (await digestFile(file) !== expected) problems.push({ kind: "digest_mismatch", path: file, bean_id: "", digest: expected }); }
    for (const row of this.db.query("SELECT bean_id,path,digest FROM payload_files").all() as any[]) {
      if (!statSync(this.blobPath(row.digest), { throwIfNoEntry: false })?.isFile()) {
        problems.push({ kind: "missing_blob", path: row.path, bean_id: row.bean_id, digest: row.digest });
      }
    }
    for (const row of this.db.query("SELECT id,type,meta_json,facts_json,sealed FROM beans").all() as any[]) {
      const payload = this.db.query<PayloadIdentity>("SELECT path,digest,size,media_type FROM payload_files WHERE bean_id = ? ORDER BY position, path").all(row.id);
      const meta = jsonParse(row.meta_json);
      const expected = beanId(row.type, meta, payload);
      if (expected !== row.id) {
        const publishedOrder = this.db.query<PayloadIdentity>("SELECT path,digest,size,media_type FROM payload_files WHERE bean_id = ? ORDER BY position, path").all(row.id);
        const legacyOrder = [...publishedOrder].sort((left, right) => left.path.localeCompare(right.path));
        if (beanId(row.type, meta, publishedOrder) !== row.id && beanId(row.type, meta, legacyOrder) !== row.id) problems.push({ kind: "id_mismatch", path: "", bean_id: row.id, digest: expected });
      }
      const hasSeal = Boolean(this.db.query("SELECT 1 FROM seals WHERE bean_id = ? LIMIT 1").get(row.id));
      const sealed = row.sealed === true || row.sealed === 1 || row.sealed === "1";
      if (sealed !== hasSeal) problems.push({ kind: "seal_flag", path: "", bean_id: row.id, digest: "" });
      if (!row.sealed && row.facts_json !== canonicalJson({})) problems.push({ kind: "facts_unsealed", path: "", bean_id: row.id, digest: "" });
    }
    return problems.sort((a, b) => [a.kind, a.path, a.bean_id, a.digest].join("\0").localeCompare([b.kind, b.path, b.bean_id, b.digest].join("\0")));
  }
}
export async function rejectExpired(warehouse: Warehouse, inputs: Record<string, string | string[]>): Promise<void> { for (const values of Object.values(inputs)) for (const id of Array.isArray(values) ? values : [values]) if (warehouse.get(id).expiredAt) throw new FactoryError("BEAN_EXPIRED", "Bean 已过期", { beanId: id }); }
