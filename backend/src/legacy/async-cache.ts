import type { AsyncStateDatabase } from "../state-database";
import { insertIgnore } from "../sql";
import { FactoryError } from "./errors";
import { canonicalBytes, canonicalJson, digestBytes, type Clock, type IdSource, utcIso } from "./foundation";
import { AsyncJobRepository } from "./async-repositories";
import type { Job } from "./jobs";
import type { Snapshot } from "./snapshot";
import { KeyMaterial, cacheableRoles, specDigest, type CacheEntry, type InvalidationScope } from "./cache";
import { paramsValue } from "./values";

type JsonObject = Record<string, unknown>;
type JobInputs = Record<string, string | readonly string[]>;
type CacheRow = { seq: number; job_id: string; job_key: string; variant: string; material: string; created_at: string };

function providerErrorText(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const detail = error && typeof error === "object" && "detail" in error
    ? (error as { detail?: { reason?: unknown } }).detail?.reason : undefined;
  return `${error.message} ${String(detail ?? "")}`;
}

const lookupSql = `
  SELECT cache.job_id, cache.seq
  FROM job_keys AS cache
  JOIN jobs AS job ON job.id = cache.job_id
  WHERE cache.job_key = ? AND job.state = 'SEALED'
    AND NOT EXISTS (SELECT 1 FROM cache_invalidations AS invalidation WHERE scope = 'key' AND value = cache.job_key AND max_seq >= cache.seq)
    AND NOT EXISTS (SELECT 1 FROM cache_invalidations AS invalidation WHERE scope = 'job' AND value = cache.job_id AND max_seq >= cache.seq)
    AND NOT EXISTS (SELECT 1 FROM cache_invalidations AS invalidation WHERE scope = 'station' AND value = job.station AND max_seq >= cache.seq)
  ORDER BY cache.seq
`;

/** Promise-only cache repository used by async Legacy coordinators. */
export class AsyncJobCache {
  private actorColumn: "by_actor" | "by" = "by_actor";
  constructor(readonly db: AsyncStateDatabase, readonly clock: Clock, readonly ids: IdSource, readonly jobs: AsyncJobRepository) {}

  static async open(db: AsyncStateDatabase, clock: Clock, ids: IdSource): Promise<AsyncJobCache> {
    const jobs = await AsyncJobRepository.open(db, clock, ids);
    const cache = new AsyncJobCache(db, clock, ids, jobs);
    await cache.init();
    return cache;
  }

  async init(): Promise<void> {
    const schema = `
      CREATE TABLE IF NOT EXISTS job_keys (seq BIGINT PRIMARY KEY, job_id VARCHAR(255) NOT NULL UNIQUE, job_key VARCHAR(255) NOT NULL, variant VARCHAR(255) NOT NULL, material TEXT NOT NULL, created_at VARCHAR(64) NOT NULL);
      CREATE TABLE IF NOT EXISTS cache_invalidations (id VARCHAR(255) PRIMARY KEY, scope VARCHAR(32) NOT NULL, value VARCHAR(255) NOT NULL, max_seq BIGINT NOT NULL, reason TEXT NOT NULL, by_actor TEXT NOT NULL, at VARCHAR(64) NOT NULL);
      CREATE TABLE IF NOT EXISTS cache_sequences (name VARCHAR(255) PRIMARY KEY, value BIGINT NOT NULL);
      CREATE INDEX IF NOT EXISTS job_keys_key ON job_keys(job_key);
      CREATE INDEX IF NOT EXISTS cache_invalidation_scope ON cache_invalidations(scope,value,max_seq);
    `;
    const statements = schema.split(";").map((statement) => statement.trim()).filter(Boolean);
    for (const statement of statements) {
      const sql = this.db.dialect === "mysql" ? statement.replaceAll(" IF NOT EXISTS", "") : statement;
      try { await this.db.exec(sql); }
      catch (error) {
        const message = providerErrorText(error);
        if (!/duplicate|already exists/i.test(message)) throw error;
      }
    }
    const columns = await this.columns("cache_invalidations");
    if (!columns.has("by_actor") && columns.has("by")) this.actorColumn = "by";
    const dialect = this.db.dialect === "postgres" || this.db.dialect === "mysql" ? this.db.dialect : "sqlite";
    for (const name of ["job_keys"] as const) {
      await this.db.query(insertIgnore(dialect, "cache_sequences", ["name", "value"], ["name"], ["?", "?"])).run(name, 0);
    }
  }

  material(snapshot: Snapshot, stationRef: string, inputs: JobInputs, params: JsonObject, options: { variant?: string } = {}): KeyMaterial {
    const stationKey = snapshot.key("Station", stationRef);
    const stationDoc = snapshot.doc(stationKey);
    const station = stationDoc.spec;
    if (!cacheableRoles.has(station.role)) throw new FactoryError("CACHE_NOT_CACHEABLE", "工位角色不能缓存", { station: stationKey, role: station.role });
    const machineKey = snapshot.key("Machine", station.machine);
    const machine = snapshot.doc(machineKey);
    const runtimeKey = snapshot.key("OperatorRuntime", station.operator.runtime);
    const policyKey = snapshot.key("Policy", station.policy);
    return new KeyMaterial({
      v: 1, station: stationKey, station_digest: specDigest(stationDoc),
      machine: machineKey, machine_digest: specDigest(machine), image: machine.spec.runtime?.image ?? "",
      recipe: station.recipe ?? "", runtime: runtimeKey, runtime_digest: specDigest(snapshot.doc(runtimeKey)),
      model: station.operator.model ?? "", policy: policyKey, policy_digest: specDigest(snapshot.doc(policyKey)),
      inputs: Object.fromEntries(Object.keys(inputs).sort().map((port) => [port, typeof inputs[port] === "string" ? [inputs[port] as string] : [...inputs[port] as readonly string[]]])),
      params: paramsValue(snapshot, stationKey, params), variant: options.variant ?? "",
    });
  }

  async bind(jobId: string, material: KeyMaterial): Promise<void> {
    await this.db.transaction(async (db) => {
      await this.jobs.get(jobId);
      if (await db.query("SELECT 1 FROM job_keys WHERE job_id=?").get(jobId)) throw new FactoryError("CACHE_BIND_CONFLICT", "Job 已绑定缓存键", { jobId });
      const seq = await this.nextSequence(db);
      await db.query("INSERT INTO job_keys(seq,job_id,job_key,variant,material,created_at) VALUES (?,?,?,?,?,?)")
        .run(seq, jobId, material.key(), material.variant, canonicalJson(material.toJSON()), utcIso(this.clock.now()));
    });
  }

  async lookup(key: string): Promise<Job | null> {
    const candidates = await this.db.query<{ job_id: string; seq: number }>(lookupSql).all(key);
    for (const candidate of candidates) {
      const job = await this.jobs.get(candidate.job_id);
      if (await this.beansUsable(job, Number(candidate.seq))) return job;
    }
    return null;
  }

  async invalidate(scope: InvalidationScope, value: string, options: { reason: string; by: string }): Promise<string> {
    if (!["key", "job", "station", "bean"].includes(scope)
      || (scope === "station" && !value.startsWith("Station:"))
      || (scope === "bean" && !value.startsWith("sha256:"))) {
      throw new FactoryError("CACHE_INVALIDATION_INVALID", "失效范围或值不合法", { scope, value });
    }
    return this.db.transaction(async (db) => {
      const row = await db.query<{ value: number }>("SELECT value FROM cache_sequences WHERE name=?").get("job_keys");
      const maxSeq = Number(row?.value ?? 0);
      const id = this.ids.new("ci");
      const actorColumn = this.actorColumn === "by" ? (db.dialect === "mysql" ? "`by`" : db.dialect === "postgres" ? '"by"' : "by") : "by_actor";
      const insert = actorColumn === "by_actor"
        ? "INSERT INTO cache_invalidations(id,scope,value,max_seq,reason,by_actor,at) VALUES (?,?,?,?,?,?,?)"
        : `INSERT INTO cache_invalidations(id,scope,value,max_seq,reason,${actorColumn},at) VALUES (?,?,?,?,?,?,?)`;
      await db.query(insert)
        .run(id, scope, value, maxSeq, options.reason, options.by, utcIso(this.clock.now()));
      return id;
    });
  }

  async explain(jobId: string): Promise<{ key: string; material: JsonObject; hits: string[] }> {
    const row = await this.db.query<CacheRow>("SELECT * FROM job_keys WHERE job_id=?").get(jobId);
    if (!row) throw new FactoryError("CACHE_NOT_CACHEABLE", "Job 没有缓存键", { jobId });
    const hits = (await this.db.query<{ job_id: string }>("SELECT job_id FROM job_keys WHERE job_key=? ORDER BY seq").all(row.job_key)).map((item) => item.job_id);
    return { key: row.job_key, material: JSON.parse(row.material), hits };
  }

  async list(station?: string): Promise<CacheEntry[]> {
    const rows = station === undefined
      ? await this.db.query<CacheRow>("SELECT * FROM job_keys ORDER BY seq").all()
      : await this.db.query<CacheRow>("SELECT job_keys.* FROM job_keys JOIN jobs ON jobs.id=job_keys.job_id WHERE jobs.station=? ORDER BY job_keys.seq").all(station.startsWith("Station:") ? station : `Station:${station}`);
    return rows.map((row) => ({ seq: Number(row.seq), jobId: row.job_id, key: row.job_key, variant: row.variant, material: JSON.parse(row.material), createdAt: row.created_at }));
  }

  private async nextSequence(db: AsyncStateDatabase): Promise<number> {
    await db.query("UPDATE cache_sequences SET value=value+1 WHERE name=?").run("job_keys");
    const row = await db.query<{ value: number }>("SELECT value FROM cache_sequences WHERE name=?").get("job_keys");
    if (!row) throw new FactoryError("CACHE_SCHEMA_INVALID", "缓存序列表未初始化", { name: "job_keys" });
    return Number(row.value);
  }

  private async columns(table: string): Promise<Set<string>> {
    const rows = this.db.dialect === "postgres"
      ? await this.db.query<{ name: string }>("SELECT column_name AS name FROM information_schema.columns WHERE table_schema=current_schema() AND table_name=?").all(table)
      : this.db.dialect === "mysql"
        ? await this.db.query<{ name: string }>("SELECT COLUMN_NAME AS name FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=?").all(table)
        : await this.db.query<{ name: string }>("PRAGMA table_info(cache_invalidations)").all();
    return new Set(rows.map((row) => row.name));
  }

  private async beansUsable(job: Job, cacheSeq: number): Promise<boolean> {
    const ids = Object.values(job.inputs).flat().concat(Object.values(job.outputs).flat());
    for (const beanId of ids) if (await this.db.query("SELECT 1 FROM cache_invalidations WHERE scope='bean' AND value=? AND max_seq>=?").get(beanId, cacheSeq)) return false;
    for (const beanId of Object.values(job.outputs).flat()) {
      const bean = await this.db.query<{ sealed: number | string | boolean; expired_at: string | null }>("SELECT sealed,expired_at FROM beans WHERE id=?").get(beanId);
      if (!bean || !(bean.sealed === true || bean.sealed === 1 || bean.sealed === "1") || bean.expired_at !== null) return false;
      try { if (await this.db.query("SELECT 1 FROM quarantines WHERE bean_id=?").get(beanId)) return false; }
      catch { /* Optional legacy table. */ }
    }
    return true;
  }
}
