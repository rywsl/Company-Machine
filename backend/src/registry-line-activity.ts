import type { SqliteStore } from "./db";
import { hasTable } from "./legacy/schema";
import { buildInClause } from "./sql";
import type { StateDatabase } from "./state-database";

type RunFact = { id: string; state: string; created_at: string };
type LineActivity = { latest?: RunFact; runs: number; exceptions: number };
type SourceRow = RunFact & { source_id: string; total?: number; exceptions?: number };

function mappedSystems(store: SqliteStore, lines: Map<string, string>) {
  const systems = new Map<string, string>();
  const rows = (store.db.dialect ?? "sqlite") === "sqlite"
    ? store.db.query<{ id: string; line: unknown }>(`
        SELECT id,CASE WHEN json_valid(metadata) THEN json_extract(metadata,'$.kernel.line') END AS line
        FROM business_systems WHERE NOT EXISTS (
          SELECT 1 FROM business_recycle_bin recycle WHERE recycle.business_system_id=business_systems.id)
        ORDER BY created_at`).all()
    : store.listBusinessSystems().map(({ id, metadata }) => ({ id, line: (metadata.kernel as { line?: unknown } | null)?.line }));
  for (const { id, line } of rows) {
    const key = typeof line === "string" && lines.get(line);
    if (key) systems.set(id, key);
  }
  return systems;
}

function sourceActivity(db: StateDatabase, sources: Map<string, string>, legacy: boolean, totals: boolean) {
  if (!sources.size) return [];
  const keys = (db.dialect ?? "sqlite") === "sqlite"
    ? { sql: "SELECT value FROM json_each(?)", params: [JSON.stringify([...sources.keys()])] }
    : buildInClause([...sources.keys()]);
  // A line detail only needs its newest state. Keep all ties at the newest
  // timestamp because JS localeCompare and database ID collation can disagree.
  if (!totals) {
    const sql = legacy
      ? `SELECT line AS source_id,id,state,created_at FROM runs WHERE line IN (${keys.sql})
          AND created_at=(SELECT MAX(created_at) FROM runs WHERE line IN (${keys.sql}))`
      : `SELECT business_system_id AS source_id,id,status AS state,created_at FROM business_runs
          WHERE business_system_id IN (${keys.sql})
          AND created_at=(SELECT MAX(created_at) FROM business_runs WHERE business_system_id IN (${keys.sql}))`;
    return db.query<SourceRow>(sql).all(...keys.params, ...keys.params);
  }
  const sql = legacy
    ? `WITH counts AS (
         SELECT line AS source_id,COUNT(*) AS total,MAX(created_at) AS latest,
           SUM(CASE WHEN upper(state) IN ('FAILED','FAILING') THEN 1 ELSE 0 END) AS exceptions
         FROM runs WHERE line IN (${keys.sql}) GROUP BY line
       ) SELECT counts.source_id,counts.total,counts.exceptions,r.id,r.state,r.created_at
         FROM counts JOIN runs r ON r.line=counts.source_id AND r.created_at=counts.latest`
    : `WITH counts AS (
         SELECT business_system_id AS source_id,COUNT(*) AS total,
           SUM(CASE WHEN upper(status) IN ('FAILED','FAILING') THEN 1 ELSE 0 END) AS exceptions
         FROM business_runs WHERE business_system_id IN (${keys.sql}) GROUP BY business_system_id
       ) SELECT counts.source_id,counts.total,counts.exceptions,r.id,r.status AS state,r.created_at
         FROM counts JOIN business_runs r ON r.business_system_id=counts.source_id
           AND r.created_at=(SELECT MAX(created_at) FROM business_runs WHERE business_system_id=counts.source_id)`;
  return db.query<SourceRow>(sql).all(...keys.params);
}

export function registryLineActivity(store: SqliteStore, lineKeys: string[], view: "factory" | "workarea") {
  const result = new Map<string, LineActivity>();
  if (!lineKeys.length) return result;
  const lines = new Map(lineKeys.flatMap((key) => [[key, key], [key.slice(key.indexOf(":") + 1), key]] as const));
  const totals = view === "factory";
  const merge = (rows: SourceRow[], sources: Map<string, string>) => {
    const counted = new Set<string>();
    for (const row of rows) {
      const line = sources.get(row.source_id);
      if (!line) continue;
      const activity: LineActivity = result.get(line) ?? { runs: 0, exceptions: 0 };
      if (totals && !counted.has(row.source_id)) {
        activity.runs += Number(row.total);
        activity.exceptions += Number(row.exceptions);
        counted.add(row.source_id);
      }
      const prior = activity.latest;
      if (!prior || (row.created_at.localeCompare(prior.created_at) || row.id.localeCompare(prior.id)) >= 0) activity.latest = row;
      result.set(line, activity);
    }
  };
  const legacy = store.legacy ?? store.db;
  try {
    if (hasTable(legacy, "runs")) merge(sourceActivity(legacy, lines, true, totals), lines);
  } catch {
    // Legacy installations can lack the expected run columns.
  }
  const business = () => {
    const systems = mappedSystems(store, lines);
    merge(sourceActivity(store.db, systems, false, totals), systems);
  };
  if ((store.db.dialect ?? "sqlite") === "sqlite") store.db.transaction(business)();
  else business();
  return result;
}
