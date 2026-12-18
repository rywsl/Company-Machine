import { sanitizePortableText } from "./portable-sanitizer";
import type { SqlDialect } from "./sql";
import { assetTypeCondition } from "./web-windows";

export type FactoryWorkareaCountRow = {
  system_id: string;
  project_id: string | null;
  active: number;
  project_count: number;
  run_id: string | null;
  run_created: string | null;
  run_status: string | null;
  output_id: string | null;
  output_created: string | null;
  output_title: string | null;
  output_kind: string | null;
};

export const unitActivityChangedEvent = "business-unit.activity.changed";

export const runningUnitActivityProjects = `
  SELECT DISTINCT definition.project_id
  FROM unit_runs AS unit JOIN business_units AS definition ON definition.id=unit.unit_id
  WHERE unit.run_id=? AND unit.status='running'
`;

// Keep one row per project plus a system-only row for runs without any visible
// workstation. The caller applies its existing project grants before folding rows.
export function factoryWorkareaCountsQuery(dialect: SqlDialect = "sqlite") {
  const refs = dialect === "postgres" ? "json_array_elements_text(CAST(u.outputs AS json)) AS output_refs(ref)"
    : dialect === "mysql" ? "JSON_TABLE(u.outputs, '$[*]' COLUMNS(ref VARCHAR(512) PATH '$')) AS output_refs"
    : "json_each(u.outputs) AS output_refs";
  const ref = dialect === "sqlite" ? "output_refs.value" : "output_refs.ref";
  const field = (key: "title" | "summary" | "status") => {
    const column = key === "status" ? "a.metadata" : "product.metadata";
    if (dialect === "postgres") return `CASE WHEN json_typeof(CAST(${column} AS json)->'${key}')='string'
      THEN CAST(${column} AS json)->>'${key}' END`;
    if (dialect === "mysql") return `CASE WHEN JSON_TYPE(JSON_EXTRACT(${column},'$.${key}'))='STRING'
      THEN JSON_UNQUOTE(JSON_EXTRACT(${column},'$.${key}')) END`;
    return `CASE WHEN json_type(${column},'$.${key}')='text' THEN json_extract(${column},'$.${key}') END`;
  };
  // Walk the existing project/creation index newest first. Modern output is
  // proven through the artifact receipt index. Legacy references have no such
  // index, so build their independent ID set only if a candidate needs it.
  return `
  WITH areas AS (
    SELECT business_system_id AS system_id, id AS project_id, 1 AS project_count FROM projects WHERE business_system_id IS NOT NULL
    UNION ALL SELECT business_system_id, NULL, 0 FROM business_runs GROUP BY business_system_id
  ), activity AS (
    SELECT run.business_system_id AS system_id, definition.project_id, COUNT(DISTINCT unit.unit_id) AS active
    FROM unit_runs AS unit JOIN business_runs AS run ON run.id=unit.run_id
    JOIN business_units AS definition ON definition.id=unit.unit_id AND definition.business_system_id=run.business_system_id
    WHERE unit.status='running' GROUP BY run.business_system_id, definition.project_id
  ), legacy_outputs AS (
    SELECT previous.id
    FROM unit_runs u JOIN business_runs r ON r.id=u.run_id
    JOIN business_units d ON d.id=u.unit_id AND d.business_system_id=r.business_system_id
    JOIN projects p ON p.id=d.project_id AND p.business_system_id=r.business_system_id
    CROSS JOIN ${refs} CROSS JOIN artifacts previous
    WHERE u.status='completed' AND u.production_contract IS NULL AND SUBSTR(${ref},1,11)='artifact://'
      AND previous.id=SUBSTR(${ref},12) AND previous.project_id=p.id
  )
  SELECT area.system_id,area.project_id,area.project_count,COALESCE(activity.active,0) AS active,
    recent.id AS run_id,recent.created_at AS run_created,
    CASE WHEN recent.status='running' AND (
      SELECT MIN(CASE WHEN u.status='waiting_resources' THEN 1 ELSE 0 END)
      FROM unit_runs u JOIN business_units d ON d.id=u.unit_id AND d.business_system_id=recent.business_system_id
      WHERE u.run_id=recent.id AND (area.project_id IS NULL OR d.project_id=area.project_id)
    )=1 THEN 'waiting_resources' ELSE recent.status END AS run_status,
    product.id AS output_id,product.created_at AS output_created,product.kind AS output_kind,
    COALESCE(NULLIF(TRIM(${field("title")}),''),NULLIF(TRIM(${field("summary")}),'')) AS output_title
  FROM areas area
  LEFT JOIN activity ON activity.system_id=area.system_id AND (activity.project_id=area.project_id
    OR (activity.project_id IS NULL AND area.project_id IS NULL))
  LEFT JOIN business_runs recent ON recent.id=(
    SELECT r.id FROM business_runs r WHERE r.business_system_id=area.system_id AND (area.project_id IS NULL OR EXISTS (
      SELECT 1 FROM unit_runs u JOIN business_units d ON d.id=u.unit_id
      WHERE u.run_id=r.id AND d.business_system_id=r.business_system_id AND d.project_id=area.project_id))
    ORDER BY r.created_at DESC,r.id DESC LIMIT 1)
  LEFT JOIN artifacts product ON product.id=(
    SELECT a.id FROM artifacts a WHERE a.project_id=area.project_id AND a.source_id IS NULL
      AND a.kind NOT IN ('project.source','source.activation')${assetTypeCondition(dialect,"a.metadata","artifact")}
      AND COALESCE(${field("status")},'produced') IN ('produced','validated','sealed','archived')
      AND (EXISTS (
        SELECT 1 FROM unit_machine_products link CROSS JOIN unit_runs u
        JOIN business_runs r ON r.id=u.run_id
        JOIN business_units d ON d.id=u.unit_id AND d.business_system_id=r.business_system_id
        CROSS JOIN ${refs}
        WHERE link.artifact_id=a.id AND u.id=link.unit_run_id AND u.attempt=link.attempt
          AND r.business_system_id=area.system_id AND d.project_id=a.project_id
          AND u.status='completed' AND u.production_receipt IS NOT NULL
          AND SUBSTR(${ref},1,11)='artifact://' AND SUBSTR(${ref},12)=a.id
      ) OR a.id IN (SELECT id FROM legacy_outputs))
    ORDER BY a.created_at DESC,a.id DESC LIMIT 1)`;
}

export function factoryWorkareaCounts(
  rows: FactoryWorkareaCountRow[],
  visible?: (systemId: string, projectId: string | null) => boolean,
) {
  const counts = new Map<string, { active: number; project_count: number; recent_status?: string; latest?: string }>();
  const newestRun = new Map<string, string>();
  const newestOutput = new Map<string, string>();
  for (const row of rows) {
    const { system_id, project_id, active, project_count } = row;
    if (visible && !visible(system_id, project_id)) continue;
    const count = counts.get(system_id) ?? { active: 0, project_count: 0 };
    count.active += Number(active);
    count.project_count += Number(project_count);
    const runKey = row.run_created + ":" + row.run_id;
    const currentRun = newestRun.get(system_id) ?? "";
    // A shared run is waiting only if all of its visible workstations are waiting.
    if (row.run_status && row.run_created && row.run_id && (runKey > currentRun
      || runKey === currentRun && row.run_status === "running")) {
      count.recent_status = row.run_status;
      newestRun.set(system_id, runKey);
    }
    const outputKey = row.output_created + ":" + row.output_id;
    if (row.output_created && row.output_id && row.output_kind && outputKey > (newestOutput.get(system_id) ?? "")) {
      const label = typeof row.output_title === "string" ? row.output_title.trim() : "";
      count.latest = sanitizePortableText(label || row.output_kind).slice(0, 200);
      newestOutput.set(system_id, outputKey);
    }
    counts.set(system_id, count);
  }
  return counts;
}

export function countRunningFactoryWorkstations(nodes: ReadonlyArray<{ metadata: { active: number } }>): number {
  return nodes.reduce((total, node) => total + node.metadata.active, 0);
}
