import { buildInClause } from "./sql";

export function assetWindowQueries(projectIds: readonly string[], limit: number, older?: { createdAt: string; id: string }) {
  const projects = buildInClause(projectIds);
  const scope = `FROM artifacts a JOIN projects p ON p.id=a.project_id
    WHERE a.project_id IN (${projects.sql}) AND NOT EXISTS (
      SELECT 1 FROM business_recycle_bin recycle WHERE recycle.business_system_id=p.business_system_id)`;
  return {
    count: `SELECT COUNT(*) AS total ${scope}`,
    page: `SELECT a.*,p.business_system_id ${scope}${older ? " AND (a.created_at,a.id) < (?,?)" : ""}
      ORDER BY a.created_at DESC,a.id DESC LIMIT ?`,
    params: [...projects.params, ...(older ? [older.createdAt, older.id] : []), limit + 1],
  };
}

export type RunWindow = { limit: number; pinned?: string };

export function readRunWindow(url: URL): RunWindow | undefined | null {
  const raw = url.searchParams.get("limit");
  if (raw === null) return undefined;
  if (!/^(?:[1-9][0-9]?|100)$/.test(raw)) return null;
  return { limit: Number(raw), pinned: url.searchParams.get("pinned") || undefined };
}

function runScope(systemIds: readonly string[], projectIds?: readonly string[]) {
  const systems = buildInClause(systemIds);
  const projects = projectIds && buildInClause(projectIds);
  const visible = projects ? ` AND EXISTS (
    SELECT 1 FROM unit_runs ur JOIN business_units u ON u.id=ur.unit_id
    WHERE ur.run_id=r.id AND u.business_system_id=r.business_system_id AND u.project_id IN (${projects.sql}))` : "";
  return {
    sql: `FROM business_runs r WHERE r.business_system_id IN (${systems.sql})
      AND NOT EXISTS (SELECT 1 FROM business_recycle_bin recycle WHERE recycle.business_system_id=r.business_system_id)${visible}`,
    params: [...systems.params, ...(projects?.params ?? [])],
  };
}

export function runStatusQuery(systemIds: readonly string[], projectIds?: readonly string[]) {
  const scope = runScope(systemIds, projectIds);
  return { sql: `SELECT r.status,COUNT(*) AS total ${scope.sql} GROUP BY r.status`, params: scope.params };
}

export function runWindowQueries(systemId: string, projectIds?: readonly string[], window?: RunWindow) {
  const scope = runScope([systemId], projectIds);
  const select = `SELECT r.* ${scope.sql}`;
  const recent = `${select} ORDER BY r.created_at DESC,r.id DESC LIMIT ?`;
  const page = window?.pinned
    ? `WITH recent AS (${recent}) SELECT * FROM recent UNION ALL
       ${select} AND r.id=? AND NOT EXISTS (SELECT 1 FROM recent WHERE recent.id=r.id) ORDER BY created_at DESC,id DESC`
    : window ? recent : `${select} ORDER BY r.created_at DESC,r.id DESC`;
  return {
    count: `SELECT COUNT(*) AS total ${scope.sql}`,
    countParams: scope.params,
    page,
    params: [...scope.params, ...(window ? [window.limit] : []), ...(window?.pinned ? [...scope.params, window.pinned] : [])],
  };
}

export function runUnitQuery(systemId: string, projectIds: readonly string[] | undefined, runIds: string[] | undefined, operatorFirst: boolean) {
  const runs = runIds && buildInClause(runIds);
  const projects = projectIds && buildInClause(projectIds);
  const selected = runs?.sql ?? "SELECT id FROM business_runs WHERE business_system_id=?";
  const order = operatorFirst ? "CASE u.kind WHEN 'operator' THEN 0 ELSE 1 END," : "";
  return {
    sql: `SELECT ur.* FROM unit_runs ur ${operatorFirst || projects ? "JOIN business_units u ON u.id=ur.unit_id" : ""}
      WHERE ur.run_id IN (${selected})${projects ? ` AND u.business_system_id=? AND u.project_id IN (${projects.sql})` : ""}
      ORDER BY ur.run_id,${order}ur.created_at,ur.id`,
    params: [...(runs?.params ?? [systemId]), ...(projects ? [systemId, ...projects.params] : [])],
  };
}

/** Rows arrive newest first. Keep the existing chronological list and separate an older open detail. */
export function runWindowResult<T>(rows: T[], total: number, window?: RunWindow) {
  const pinned = window && rows.length > window.limit ? rows.pop() : undefined;
  return { items: rows.reverse(), total, pinned };
}
