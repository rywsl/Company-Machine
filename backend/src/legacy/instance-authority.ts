import { FactoryError } from "./errors";
import type { InstanceRecord } from "./instances";

export const authoritySchema = `CREATE TABLE IF NOT EXISTS instance_heads (
  station VARCHAR(255) PRIMARY KEY, instance_id VARCHAR(255) NOT NULL,
  desired VARCHAR(16) NOT NULL, revision INTEGER NOT NULL
)`;

export const instanceQuery = `SELECT i.id,i.station,i.mode,i.digest,i.state,i.sandbox,i.job,i.jobs_served,
  i.failures,i.next_restart_at,i.idle_since,i.started_at,i.updated_at,i.error,h.desired,h.revision
  FROM instances i LEFT JOIN instance_heads h ON h.station=i.station AND h.instance_id=i.id ORDER BY i.id`;

export function staleInstance(station: string) {
  return new FactoryError("INSTANCE_STALE", "实例的控制代次已改变，请重新核对", { station });
}

// The head is a durable single-writer fence. It advances in the same
// transaction as the observation and its event, including a manual stop.
export function residentWrite(record: InstanceRecord, insert: string) {
  if (record.mode !== "resident") return;
  const desired = record.desired ?? "running";
  if (record.revision === undefined) {
    return { sql: insert, args: [record.station, record.id, desired, 1], revision: 1 };
  }
  return {
    sql: "UPDATE instance_heads SET instance_id=?,desired=?,revision=revision+1 WHERE station=? AND revision=?",
    args: [record.id, desired, record.station, record.revision], revision: record.revision + 1,
  };
}

export const headColumns = ["station", "instance_id", "desired", "revision"];
