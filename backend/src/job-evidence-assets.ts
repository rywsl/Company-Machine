import { AsyncJobRepository } from "./legacy/async-repositories";
import { AsyncRunRepository } from "./legacy/async-runs";
import { AsyncWarehouse } from "./legacy/async-warehouse";
import { FactoryError } from "./legacy/errors";
import { advanceLegacyEventSequence, insertLegacyEvent } from "./legacy/event-sequence";
import { canonicalBytes, canonicalJson, digestBytes, RandomIds, SystemClock, utcIso, type Clock } from "./legacy/foundation";
import { terminalStates } from "./legacy/jobs";
import { ObjectiveContractAuthority } from "./objective-authority";
import { objectiveWrite } from "./objective-budget";
import type { BlobProvider } from "./providers";
import { insertIgnore } from "./sql";
import { asyncTableColumns, type AsyncStateDatabase } from "./state-database";

type Json = Record<string, unknown>;
type Edge = { kind: "bean" | "job" | "requires"; ref_id: string };
type AssetRow = { id: string; document: string; by_actor: string; created_at: string; released_at: string | null };
type EvidenceDocument = {
  key: string; kind: "evidence"; summary: string; scope: { subject: string; conditions?: string };
  beans: string[]; requires: string[]; evidence: { kind: "job"; id: string }[]; data: Json;
};
const name = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/;
const asset = /^asset:sha256:[a-f0-9]{64}$/;
const bean = /^sha256:[a-f0-9]{64}$/;
const job = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const subject = /^(?:factory|station:[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*@\d+)$/;

function invalid(field: string): never {
  throw new FactoryError("ASSET_INVALID", "证据资产文档不合法", { field });
}

function invalidReference(kind: string, id: string): never {
  throw new FactoryError("ASSET_REFERENCE_INVALID", "证据资产引用无法核验", { kind, id });
}

function persistedJson(value: string, kind: string, id: string): unknown {
  try { return JSON.parse(value); }
  catch { return invalidReference(kind, id); }
}

function record(value: unknown, field: string, fields?: string[]): Json {
  if (!value || typeof value !== "object" || Array.isArray(value)) return invalid(field);
  const input = value as Json;
  if (fields && Object.keys(input).some((key) => !fields.includes(key))) return invalid(field);
  return input;
}

function text(value: unknown, field: string, pattern?: RegExp): string {
  if (typeof value !== "string" || !value.trim() || (pattern && !pattern.test(value))) return invalid(field);
  return value;
}

function refs(value: unknown, field: string, pattern: RegExp): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) return invalid(field);
  return [...new Set(value.map((id) => text(id, field, pattern)))].sort();
}

function normalize(value: unknown): EvidenceDocument {
  const input = record(value, "document", ["key", "kind", "summary", "scope", "beans", "requires", "evidence", "data"]);
  if (input.kind !== "evidence") invalid("kind");
  const scope = record(input.scope, "scope", ["subject", "conditions"]);
  if (!Array.isArray(input.evidence) || !input.evidence.length) invalid("evidence");
  const jobIds = new Set(input.evidence.map((entry) => {
    const reference = record(entry, "evidence", ["kind", "id"]);
    if (reference.kind !== "job") invalid("evidence.kind");
    return text(reference.id, "evidence.id", job);
  }));
  return {
    key: text(input.key, "key", name), kind: "evidence", summary: text(input.summary, "summary"),
    scope: { subject: text(scope.subject, "scope.subject", subject),
      ...(scope.conditions !== undefined && { conditions: text(scope.conditions, "scope.conditions") }) },
    beans: refs(input.beans, "beans", bean), requires: refs(input.requires, "requires", asset),
    evidence: [...jobIds].sort().map((id) => ({ kind: "job", id })),
    data: input.data === undefined ? {} : record(input.data, "data"),
  };
}

function directEdges(document: EvidenceDocument): Edge[] {
  return [
    ...document.requires.map((ref_id): Edge => ({ kind: "requires", ref_id })),
    ...document.evidence.map(({ id }): Edge => ({ kind: "job", ref_id: id })),
    ...document.beans.map((ref_id): Edge => ({ kind: "bean", ref_id })),
  ];
}

/** Host catalog for evidence backed by terminal Registry jobs and Warehouse records. */
export class JobEvidenceAssetStore {
  private readonly ids = new RandomIds();

  constructor(private readonly db: AsyncStateDatabase, private readonly root: string, private readonly blob: BlobProvider,
    private readonly clock: Clock = new SystemClock()) {}

  async put(input: unknown, actor: string, verifySecrets?: (db: AsyncStateDatabase, serialized: string) => Promise<void>) {
    const document = normalize(input);
    const by = text(actor, "by").trim();
    if (by.length > 255 || /[\u0000-\u001f\u007f]/.test(by)) invalid("by");
    const serialized = canonicalJson(document);
    const bytes = new TextEncoder().encode(serialized);
    if (bytes.length > 256 * 1024) invalid("document");
    const id = "asset:" + digestBytes(bytes);
    if (!(await asyncTableColumns(this.db, "jobs")).size) invalidReference("job", document.evidence[0]!.id);
    if (!(await asyncTableColumns(this.db, "asset_edges")).size) await ObjectiveContractAuthority.open(this.db, this.clock);
    if (!(await asyncTableColumns(this.db, "events")).size) await AsyncRunRepository.open(this.db, this.clock, this.ids);
    return objectiveWrite(this.db, async (db) => {
      await verifySecrets?.(db, serialized);
      const prior = await this.readRow(db, id);
      if (prior) return this.decode(db, prior);
      const edges = await this.verifyReferences(db, document);
      const createdAt = utcIso(this.clock.now());
      const insertion = await db.query(insertIgnore(db.dialect ?? "sqlite", "asset_records", ["id", "document", "by_actor", "created_at"], ["id"]))
        .run(id, serialized, by, createdAt);
      if (insertion.changes) {
        for (const { kind, ref_id } of edges) {
          await db.query("INSERT INTO asset_edges(asset_id,kind,ref_id) VALUES (?,?,?)").run(id, kind, ref_id);
        }
        await db.query(advanceLegacyEventSequence).run();
        await db.query(insertLegacyEvent).run(this.ids.new("event"), createdAt, "asset.created", null,
          canonicalJson({ id, subject: document.scope.subject, state: "registered" }), null);
      }
      const stored = await this.readRow(db, id, true);
      if (!stored) invalidReference("asset", id);
      return this.decode(db, stored, true);
    });
  }

  async get(id: string) {
    text(id, "id", asset);
    if ((await asyncTableColumns(this.db, "asset_records")).size) {
      return this.db.transaction(async (db) => {
        const row = await this.readRow(db, id);
        if (!row) throw new FactoryError("ASSET_NOT_FOUND", "找不到工位证据资产", { id });
        return this.decode(db, row);
      });
    }
    throw new FactoryError("ASSET_NOT_FOUND", "找不到工位证据资产", { id });
  }

  private readRow(db: AsyncStateDatabase, id: string, current = false) {
    const lock = current && db.dialect === "mysql" ? " FOR UPDATE" : "";
    return db.query<AssetRow>("SELECT id,document,by_actor,created_at,released_at FROM asset_records WHERE id=?" + lock).get(id);
  }

  private async decode(db: AsyncStateDatabase, row: AssetRow, current = false) {
    const source = persistedJson(row.document, "asset", row.id) as Json | null;
    if (source?.kind !== "evidence" || !Array.isArray(source.evidence) || !source.evidence.length
      || source.evidence.some((entry) => entry?.kind !== "job")) {
      throw new FactoryError("ASSET_NOT_FOUND", "找不到工位证据资产", { id: row.id });
    }
    const document = normalize(source);
    if ("asset:" + digestBytes(canonicalBytes(document)) !== row.id) invalidReference("asset", row.id);
    const lock = current && db.dialect === "mysql" ? " FOR UPDATE" : "";
    const edges = await db.query<{ kind: string; ref_id: string }>("SELECT kind,ref_id FROM asset_edges WHERE asset_id=?" + lock).all(row.id);
    const keys = new Set(edges.map(({ kind, ref_id }) => kind + ":" + ref_id));
    for (const { kind, ref_id } of directEdges(document)) if (!keys.has(kind + ":" + ref_id)) invalidReference(kind, ref_id);
    return { id: row.id, document, by: row.by_actor, created_at: row.created_at, released: row.released_at !== null };
  }

  private async verifyReferences(db: AsyncStateDatabase, document: EvidenceDocument) {
    const edges = directEdges(document);
    for (const id of document.requires) {
      await db.query("UPDATE asset_records SET id=id WHERE id=?").run(id);
      const row = await this.readRow(db, id, true);
      if (!row || row.released_at !== null || "asset:" + digestBytes(canonicalBytes(persistedJson(row.document, "requires", id))) !== id) invalidReference("requires", id);
    }
    const repo = new AsyncJobRepository(db, this.clock, this.ids);
    const involved = new Set<string>();
    for (const { id } of document.evidence) {
      await db.query("UPDATE jobs SET state=state WHERE id=?").run(id);
      let stored;
      try { stored = await repo.get(id); }
      catch (error) {
        if (error instanceof FactoryError && error.code === "JOB_NOT_FOUND") return invalidReference("job", id);
        throw error;
      }
      const actualSubject = "station:" + stored.station.replace(/^Station:/, "");
      if (!terminalStates.has(stored.state) || stored.phase !== "execute"
        || (document.scope.subject !== "factory" && document.scope.subject !== actualSubject)) invalidReference("job", id);
      const event = await db.query<{ data: string }>("SELECT data FROM job_events WHERE job_id=? AND kind='job.state' ORDER BY seq DESC LIMIT 1").get(id);
      const transition = event && persistedJson(event.data, "job", id) as { to: string; attempt: number };
      if (!transition || transition.to !== stored.state || transition.attempt !== stored.attempt) invalidReference("job", id);
      const material = Object.values(stored.inputs).flat();
      const outputs = Object.values(stored.outputs).flat();
      if (stored.state === "SEALED" && outputs.length) {
        const lineage = await db.query<{ direction: string; port: string; ordinal: number; bean_id: string }>(
          "SELECT direction,port,ordinal,bean_id FROM lineage WHERE job_id=?",
        ).all(id);
        const expected = (["in", "out"] as const).flatMap((direction) => Object.entries(direction === "in" ? stored.inputs : stored.outputs)
          .sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0)
          .flatMap(([port, ids]) => ids.map((beanId, ordinal) => ({ direction, port, ordinal, bean_id: beanId }))));
        const actual = lineage.map((item) => ({ ...item, ordinal: Number(item.ordinal) })).sort((left, right) => {
          const a = left.direction + ":" + left.port;
          const b = right.direction + ":" + right.port;
          return a < b ? -1 : a > b ? 1 : left.ordinal - right.ordinal;
        });
        if (canonicalJson(actual) !== canonicalJson(expected)) invalidReference("job", id);
        const seals = await db.query<{ bean_id: string; report_digest: string }>("SELECT bean_id,report_digest FROM seals WHERE job_id=?").all(id);
        if (outputs.some((output) => !seals.some(({ bean_id, report_digest }) => bean_id === output && bean.test(report_digest)))) invalidReference("job", id);
      } else if (outputs.length) invalidReference("job", id);
      for (const id of [...material, ...outputs]) involved.add(id);
    }
    for (const id of document.beans) if (!involved.has(id)) invalidReference("bean", id);
    const warehouse = new AsyncWarehouse(this.root, db, this.clock, this.ids, this.blob);
    const verifiedBlobs = new Map<string, number>();
    for (const id of [...involved].sort()) {
      await db.query("UPDATE beans SET sealed=sealed WHERE id=?").run(id);
      let stored;
      try { stored = await warehouse.get(id); }
      catch (error) {
        if (error instanceof FactoryError && error.code === "BEAN_NOT_FOUND") return invalidReference("bean", id);
        throw error;
      }
      if (!stored.sealed || stored.expiredAt) invalidReference("bean", id);
      for (const file of stored.payload) {
        if (!verifiedBlobs.has(file.digest)) {
          const head = await this.blob.head(file.digest);
          if (!head || head.digest !== file.digest) invalidReference("blob", file.digest);
          verifiedBlobs.set(file.digest, head.size);
        }
        if (verifiedBlobs.get(file.digest) !== file.size) invalidReference("blob", file.digest);
      }
      if (!document.beans.includes(id)) edges.push({ kind: "bean", ref_id: id });
    }
    return edges;
  }
}
