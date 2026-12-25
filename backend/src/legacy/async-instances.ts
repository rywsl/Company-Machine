import type { AsyncStateDatabase } from "../state-database";
import { authoritySchema, headColumns, instanceQuery, residentWrite, staleInstance } from "./instance-authority";
import { insertIgnore, upsert } from "../sql";
import { AsyncJobRepository } from "./async-repositories";
import { utcIso, type Clock, type IdSource } from "./foundation";
import type { InstanceStorage, InstanceRecord, PersistedInstance } from "./instances";
import type { Job } from "./jobs";

const instanceColumns = [
  "id", "station", "mode", "digest", "state", "sandbox", "job", "jobs_served", "failures",
  "next_restart_at", "idle_since", "started_at", "updated_at", "error",
] as const;

export class AsyncInstanceStorage implements InstanceStorage {
  constructor(readonly root: string, private readonly database: AsyncStateDatabase, readonly clock: Clock, readonly ids: IdSource) {}

  async init(): Promise<void> {
    await this.database.exec(authoritySchema);
    await this.database.exec(`CREATE TABLE IF NOT EXISTS instances (
      id VARCHAR(255) PRIMARY KEY, station VARCHAR(255) NOT NULL, mode VARCHAR(20) NOT NULL,
      digest TEXT NOT NULL, state VARCHAR(32) NOT NULL, sandbox VARCHAR(255) NOT NULL, job VARCHAR(255),
      jobs_served INTEGER NOT NULL DEFAULT 0, failures INTEGER NOT NULL DEFAULT 0,
      next_restart_at VARCHAR(64), idle_since VARCHAR(64), started_at VARCHAR(64) NOT NULL,
      updated_at VARCHAR(64) NOT NULL, error TEXT
    )`);
    await this.database.exec(`CREATE TABLE IF NOT EXISTS emits (
      id VARCHAR(255) PRIMARY KEY, instance VARCHAR(255), station VARCHAR(255) NOT NULL, port VARCHAR(255) NOT NULL,
      bean VARCHAR(255) NOT NULL, trigger TEXT NOT NULL, at VARCHAR(64) NOT NULL
    )`);
  }

  list(): Promise<PersistedInstance[]> {
    return this.database.query<PersistedInstance>(instanceQuery).all();
  }

  async save(record: InstanceRecord, event?: [string, Record<string, unknown>]): Promise<void> {
    const stamp = record.updatedAt ?? utcIso(this.clock.now());
    const write = residentWrite(record, insertIgnore(this.database.dialect ?? "sqlite", "instance_heads", headColumns, ["station"]));
    await this.database.transaction(async (db) => {
      if (write && (await db.query(write.sql).run(...write.args)).changes !== 1) throw staleInstance(record.station);
      await db.query(upsert(db.dialect ?? "sqlite", "instances", instanceColumns, ["id"], instanceColumns.slice(1)))
        .run(record.id, record.station, record.mode, record.digest ?? "", record.state, record.sandbox ?? `mao-inst-${record.id}`,
          record.job ?? null, record.jobsServed, record.failures, record.nextRestartAt ?? null, record.idleSince ?? null,
          record.startedAt ?? stamp, stamp, record.error ? JSON.stringify(record.error) : null);
      if (event) {
        const job = typeof event[1].job === "string" ? event[1].job : record.id;
        await new AsyncJobRepository(db, this.clock, this.ids).appendEvent(job, ...event);
      }
    });
    if (write) record.revision = write.revision;
  }

  async emitCount(station: string, since: string): Promise<number> {
    const row = await this.database.query<{ count: number }>("SELECT COUNT(*) AS count FROM emits WHERE station=? AND at>=?").get(station, since);
    return Number(row?.count ?? 0);
  }

  async recordEmit(job: Job, data: { station: string; instanceId?: string; port: string; trigger: Record<string, unknown>; by: string }): Promise<void> {
    await this.database.transaction(async (db) => {
      const jobs = new AsyncJobRepository(db, this.clock, this.ids);
      const at = utcIso(this.clock.now());
      for (const bean of Object.values(job.outputs).flat()) {
        await db.query("INSERT INTO emits(id,instance,station,port,bean,trigger,at) VALUES (?,?,?,?,?,?,?)")
          .run(this.ids.new("emit"), data.instanceId ?? null, data.station, data.port, bean, JSON.stringify(data.trigger), at);
        await jobs.appendEvent(job.id, "instance.emit", { instance: data.instanceId ?? null, station: data.station, port: data.port, bean, job: job.id });
      }
    });
  }
}
