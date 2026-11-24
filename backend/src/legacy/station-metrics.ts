import { join } from "node:path";
import { FactoryError } from "./errors";
import { loadSnapshot, restoreRegistrySnapshot } from "./snapshot";

const metrics = ["success_rate", "gate_reject_rate", "cost_per_run_usd"] as const;
type Metric = typeof metrics[number];
type MetricRow = {
  kind: "active" | "run" | "plan" | "station" | "job_event" | "watermark";
  id: string | null; data: string | null; detail: string | null; digest: string | null;
  numeric_value: number | string | bigint | null;
};
type MetricReader = {
  hasTable(table: string): boolean | Promise<boolean>;
  read(sql: string, params: readonly (string | null)[]): MetricRow[] | Promise<MetricRow[]>;
};

function parseBound(value: string | undefined, field: string): string | null {
  if (value === undefined) return null;
  const match = /^(\d{4}-\d{2}-\d{2})(?:T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d))?$/.exec(value);
  const invalid = () => new FactoryError("QUERY_DENIED", "指标窗口需要 ISO 日期或带时区的 ISO 时间", { field });
  if (!match) throw invalid();
  const instant = Date.parse(value);
  const date = Date.parse(match[1]);
  if (!Number.isFinite(date) || !new Date(date).toISOString().startsWith(match[1] + "T") || !Number.isFinite(instant)) throw invalid();
  return new Date(instant).toISOString();
}

const activeRow = `SELECT 'active' AS kind, ptr."commit" AS id, snap.payload AS data,
  snap.tree_digest AS detail, snap.payload_digest AS digest, CAST(NULL AS DECIMAL(30,9)) AS numeric_value
  FROM epoch_pointers AS ptr LEFT JOIN registry_snapshots AS snap ON snap.epoch=ptr."commit"
  WHERE ptr.name='active'`;
const activeWithoutSnapshot = `SELECT 'active' AS kind, "commit" AS id, NULL AS data, NULL AS detail, NULL AS digest, CAST(NULL AS DECIMAL(30,9)) AS numeric_value
  FROM epoch_pointers WHERE name='active'`;
const watermark = `SELECT 'watermark', NULL, NULL, NULL, NULL, CAST(COALESCE(MAX(seq),0) AS DECIMAL(30,0)) FROM events`;
const sampleRows = `SELECT 'run',id,plan,state,NULL,CAST(spent_usd AS DECIMAL(30,9)) FROM sample`;
const attachedPlans = `SELECT 'plan',sample.id,attachment.plan,NULL,NULL,CAST(NULL AS DECIMAL(30,9)) FROM sample
  JOIN run_plan_attachments AS attachment ON attachment.run_id=sample.id`;
const links = `links AS (
  SELECT sample.id AS run_id,link.job_id FROM sample JOIN run_node_jobs AS link ON link.run_id=sample.id
  UNION
  SELECT sample.id AS run_id,node.job_id FROM sample JOIN run_nodes AS node ON node.run_id=sample.id WHERE node.job_id IS NOT NULL
)`;
const linkedStations = `SELECT DISTINCT 'station',links.run_id,job.station,NULL,NULL,CAST(NULL AS DECIMAL(30,9))
  FROM links JOIN jobs AS job ON job.id=links.job_id`;
const attemptEvents = `SELECT DISTINCT 'job_event',links.run_id,entry.data,NULL,NULL,CAST(NULL AS DECIMAL(30,9))
  FROM links JOIN job_events AS entry ON entry.job_id=links.job_id WHERE entry.kind='job.state'`;
const historicalEvents = `SELECT DISTINCT 'job_event',links.run_id,entry.data,NULL,NULL,CAST(NULL AS DECIMAL(30,9))
  FROM links JOIN events AS entry ON entry.job_id=links.job_id WHERE entry.kind='job.state'`;

function containsStation(plan: string, station: string): boolean {
  const decoded = JSON.parse(plan) as { nodes: Array<{ station?: string }> };
  return decoded.nodes.some((node) => node.station === station);
}

function wasRejected(data: string): boolean {
  const event = JSON.parse(data) as { gate_rejected?: boolean; to?: string };
  return event.gate_rejected ?? event.to === "REJECTED";
}

export async function stationMetrics(database: MetricReader, root: string, requestedStation: string, requestedMetric: string, bounds: {
  since?: string; until?: string;
} = {}) {
  if (!metrics.includes(requestedMetric as Metric)) throw new FactoryError("QUERY_DENIED", "未知的工位指标", { metric: requestedMetric });
  const since = parseBound(bounds.since, "since");
  const until = parseBound(bounds.until, "until");
  if (since !== null && until !== null && since > until) throw new FactoryError("QUERY_DENIED", "指标窗口起点晚于终点");
  const tables = ["epoch_pointers", "registry_snapshots", "events", "runs", "run_plan_attachments", "run_nodes", "run_node_jobs", "jobs", "job_events"] as const;
  const exists = new Set((await Promise.all(tables.map(async (table) => await database.hasTable(table) ? table : null))).filter(Boolean));
  if (!exists.has("epoch_pointers")) throw new FactoryError("EPOCH_UNSET", "没有已激活的 Registry epoch");
  const sql = [exists.has("registry_snapshots") ? activeRow : activeWithoutSnapshot];
  if (exists.has("events")) sql.push(watermark);
  const ctes: string[] = [];
  const params: string[] = [];
  if (exists.has("runs")) {
    const window: string[] = [];
    if (since !== null) { window.push(" AND created_at>=?"); params.push(since); }
    if (until !== null) { window.push(" AND created_at<?"); params.push(until); }
    ctes.push(`sample AS (
      SELECT id,state,plan,spent_usd FROM runs WHERE state IN ('SUCCEEDED','FAILED','CANCELLED')${window.join("")}
    )`);
    sql.push(sampleRows);
    if (exists.has("run_plan_attachments")) sql.push(attachedPlans);
    if (exists.has("run_nodes") && exists.has("run_node_jobs")) {
      ctes.push(links);
      if (exists.has("jobs")) sql.push(linkedStations);
      if (requestedMetric === "gate_reject_rate") {
        if (exists.has("job_events")) sql.push(attemptEvents);
        if (exists.has("events")) sql.push(historicalEvents);
      }
    }
  }
  // One SQL statement pins the pointer, event watermark, Run states and attempt history
  // even when the server's default isolation is READ COMMITTED.
  const rows = await database.read((ctes.length ? `WITH ${ctes.join(", ")} ` : "") + sql.join(" UNION ALL "), params);
  const active = rows.find(({ kind }) => kind === "active");
  if (!active?.id) throw new FactoryError("EPOCH_UNSET", "没有已激活的 Registry epoch");
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(active.id)) throw new FactoryError("EPOCH_CORRUPT", "已激活的 Registry commit 无效");
  const snapshot = active.data !== null && active.detail !== null && active.digest !== null
    ? restoreRegistrySnapshot(active.id, { payload: active.data, tree_digest: active.detail, payload_digest: active.digest })
    : await loadSnapshot(join(root, "epochs", active.id, "registry"));
  const station = snapshot.key("Station", requestedStation);
  if (!station.startsWith("Station:") || !Object.hasOwn(snapshot.docs, station)) {
    throw new FactoryError("QUERY_DENIED", "工位不存在于已激活的 Registry", { station });
  }
  const runIds = new Set<string>();
  const rejected = new Set<string>();
  for (const row of rows) {
    if (!row.id || row.data === null) continue;
    if ((row.kind === "run" || row.kind === "plan") && containsStation(row.data, station)) runIds.add(row.id);
    if (row.kind === "station" && row.data === station) runIds.add(row.id);
    if (row.kind === "job_event" && wasRejected(row.data)) rejected.add(row.id);
  }
  const eligible = rows.filter((row): row is MetricRow & { id: string } => row.kind === "run" && row.id !== null && runIds.has(row.id))
    .sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const total = eligible.length;
  let value: number | null = null;
  if (total) {
    if (requestedMetric === "success_rate") value = eligible.filter((row) => row.detail === "SUCCEEDED").length / total;
    if (requestedMetric === "gate_reject_rate") value = eligible.filter((row) => rejected.has(row.id)).length / total;
    if (requestedMetric === "cost_per_run_usd") value = Number((eligible.reduce((sum, row) => sum + Number(row.numeric_value), 0) / total).toFixed(6));
  }
  return {
    station, metric: requestedMetric, value, sample_count: total, since, until,
    run_ids: eligible.map(({ id }) => id), as_of_seq: Number(rows.find(({ kind }) => kind === "watermark")?.numeric_value ?? 0),
  };
}
