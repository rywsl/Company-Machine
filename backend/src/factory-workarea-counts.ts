export type FactoryWorkareaCountRow = {
  system_id: string;
  project_id: string | null;
  active: number;
  project_count: number;
};

export const unitActivityChangedEvent = "business-unit.activity.changed";

export const runningUnitActivityProjects = `
  SELECT DISTINCT definition.project_id
  FROM unit_runs AS unit JOIN business_units AS definition ON definition.id=unit.unit_id
  WHERE unit.run_id=? AND unit.status='running'
`;

export const factoryWorkareaCountsQuery = `
  SELECT business_system_id AS system_id, id AS project_id, 0 AS active, 1 AS project_count
  FROM projects WHERE business_system_id IS NOT NULL
  UNION ALL
  SELECT run.business_system_id AS system_id, definition.project_id,
    COUNT(DISTINCT unit.unit_id) AS active, 0 AS project_count
  FROM unit_runs AS unit
  JOIN business_runs AS run ON run.id=unit.run_id
  JOIN business_units AS definition ON definition.id=unit.unit_id
  WHERE unit.status='running'
  GROUP BY run.business_system_id, definition.project_id
`;

export function factoryWorkareaCounts(
  rows: FactoryWorkareaCountRow[],
  visible?: (systemId: string, projectId: string | null) => boolean,
) {
  const counts = new Map<string, { active: number; project_count: number }>();
  for (const { system_id, project_id, active, project_count } of rows) {
    if (visible && !visible(system_id, project_id)) continue;
    const count = counts.get(system_id) ?? { active: 0, project_count: 0 };
    count.active += Number(active);
    count.project_count += Number(project_count);
    counts.set(system_id, count);
  }
  return counts;
}

export function countRunningFactoryWorkstations(nodes: ReadonlyArray<{ metadata: { active: number } }>): number {
  return nodes.reduce((total, node) => total + node.metadata.active, 0);
}
