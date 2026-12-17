import type { Artifact } from "./models";
import { deliveryAvailable, selectArtifactGate } from "./production-delivery";
import { buildInClause } from "./sql";

export const factoryRunInputSchema = `
  CREATE TABLE IF NOT EXISTS business_run_upstream_inputs (
    run_id VARCHAR(255) NOT NULL, artifact_id VARCHAR(255) NOT NULL, ref VARCHAR(512) NOT NULL,
    PRIMARY KEY (run_id, artifact_id)
  );
  CREATE INDEX IF NOT EXISTS business_run_upstream_artifact ON business_run_upstream_inputs(artifact_id,run_id);
  CREATE TABLE IF NOT EXISTS business_upstream_artifact_snapshots (
    id VARCHAR(255) PRIMARY KEY, project_id TEXT NOT NULL, source_id TEXT, kind TEXT NOT NULL,
    ref TEXT NOT NULL, metadata TEXT NOT NULL, created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS business_upstream_artifact_files (
    artifact_id VARCHAR(255) NOT NULL, position INTEGER NOT NULL, digest VARCHAR(255) NOT NULL, size BIGINT NOT NULL,
    PRIMARY KEY (artifact_id, position)
  );
`;

export type FactoryInputAccess = (sourceSystemId: string, projectId: string) => boolean;
export type FactoryInputSelection = { refs: string[]; canRead: FactoryInputAccess };
export type RunInputFileGrant = { artifactId: string; position: number; digest: string; size: number };
export type RunMaterialReference = { ref: string; record?: Artifact; upstream?: true; upstreamFiles?: RunInputFileGrant[] };
export type FactoryInputAssetRow = {
  source_system_id: string; source_system_name: string; source_metadata: string; target_metadata: string;
  project_id: string; id: string; ref: string; kind: string; source_id: string | null; created_at: string; metadata: string;
};
export type FactoryInputOutputRow = { source_system_id: string; project_id: string | null; outputs: string };

const reference = /^(?:artifact|material):\/\/([A-Za-z0-9][A-Za-z0-9._:@-]{0,254})$/;
export function parseFactoryInputRefs(value: unknown): string[] | undefined {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 200 || value.some((ref) => typeof ref !== "string" || !reference.test(ref))) return;
  return [...new Set<string>(value)];
}

export const upstreamInputUnavailable = { code: "UPSTREAM_INPUT_UNAVAILABLE", message: "所选上游产物已不可用，请刷新后重新选择" };
export const upstreamInputInvalid = { code: "UPSTREAM_INPUT_INVALID", message: "上游产物选择必须包含有效的产物或物料引用" };
export const rawInputUnavailable = { code: "RAW_INPUT_UNAVAILABLE", message: "所选原始物料已不可用，请刷新后重新选择" };
export const rawInputInvalid = { code: "RAW_INPUT_INVALID", message: "原始物料选择必须包含有效的物料引用" };

export function parseRawInputRefs(value: unknown) {
  const refs = parseFactoryInputRefs(value);
  return refs?.every((ref) => ref.startsWith("material://")) ? refs : undefined;
}

export function factoryInputAssetsQuery(targetId: string, refs?: string[], lock = false) {
  const filter = refs ? buildInClause(refs.map((ref) => reference.exec(ref)?.[1] ?? "")) : undefined;
  return {
    sql: `SELECT artifact.*, ${selectArtifactGate}, source.id AS source_system_id, source.name AS source_system_name,
      source.metadata AS source_metadata, target.metadata AS target_metadata
      FROM factory_links AS link
      JOIN business_systems AS source ON source.id=link.source_system_id AND source.status IN ('active','disabled')
      JOIN business_systems AS target ON target.id=link.target_system_id AND target.status='active'
      JOIN projects AS project ON project.business_system_id=source.id
      JOIN artifacts AS artifact ON artifact.project_id=project.id
      WHERE link.target_system_id=? AND link.source_system_id<>link.target_system_id
        AND NOT EXISTS (SELECT 1 FROM business_recycle_bin AS recycle
          WHERE recycle.business_system_id IN (link.source_system_id,link.target_system_id))`
      + (filter ? ` AND artifact.id IN (${filter.sql})` : "")
      + " ORDER BY artifact.created_at DESC,artifact.id DESC" + (lock ? " FOR UPDATE" : ""),
    params: [targetId, ...(filter?.params ?? [])],
  };
}

export const selectFactoryInputOutputs = `SELECT run.business_system_id AS source_system_id, unit.project_id, execution.outputs
  FROM factory_links AS link JOIN business_runs AS run ON run.business_system_id=link.source_system_id
  JOIN unit_runs AS execution ON execution.run_id=run.id AND execution.status='completed'
  JOIN business_units AS unit ON unit.id=execution.unit_id AND unit.business_system_id=run.business_system_id
  WHERE link.target_system_id=? AND link.source_system_id<>link.target_system_id
    AND NOT EXISTS (SELECT 1 FROM business_recycle_bin AS recycle
      WHERE recycle.business_system_id IN (link.source_system_id,link.target_system_id))`;

export const selectLocalInputAssets = `SELECT artifact.*, system.id AS source_system_id, system.name AS source_system_name,
  system.metadata AS source_metadata, system.metadata AS target_metadata
  FROM business_systems AS system JOIN projects AS project ON project.business_system_id=system.id
  JOIN artifacts AS artifact ON artifact.project_id=project.id
  WHERE system.id=? AND NOT EXISTS (SELECT 1 FROM business_recycle_bin AS recycle
    WHERE recycle.business_system_id=system.id) ORDER BY artifact.created_at DESC,artifact.id DESC`;

export const selectLocalInputOutputs = `SELECT run.business_system_id AS source_system_id, unit.project_id, execution.outputs
  FROM business_runs AS run JOIN unit_runs AS execution ON execution.run_id=run.id AND execution.status='completed'
  JOIN business_units AS unit ON unit.id=execution.unit_id AND unit.business_system_id=run.business_system_id
  WHERE run.business_system_id=? AND NOT EXISTS (SELECT 1 FROM business_recycle_bin AS recycle
    WHERE recycle.business_system_id=run.business_system_id)`;

const authorizedRunInput = `WITH selected_input AS (
  SELECT grant_input.artifact_id FROM business_run_upstream_inputs AS grant_input
  JOIN business_runs AS run ON run.id=grant_input.run_id
  WHERE grant_input.run_id=? AND run.business_system_id=? AND grant_input.ref=?
    AND NOT EXISTS (SELECT 1 FROM business_recycle_bin AS recycle WHERE recycle.business_system_id=run.business_system_id)
)`;

// The recorded grant survives source retirement. The snapshot is reachable
// only here, and never participates in current artifact or input selection.
export const selectRunUpstreamInput = `${authorizedRunInput}
  SELECT snapshot.*, NULL AS delivery_gate FROM selected_input JOIN business_upstream_artifact_snapshots AS snapshot ON snapshot.id=selected_input.artifact_id
  UNION ALL
  SELECT artifact.id,artifact.project_id,artifact.source_id,artifact.kind,artifact.ref,artifact.metadata,artifact.created_at,${selectArtifactGate}
  FROM selected_input JOIN artifacts AS artifact ON artifact.id=selected_input.artifact_id
  WHERE NOT EXISTS (SELECT 1 FROM business_upstream_artifact_snapshots AS snapshot WHERE snapshot.id=artifact.id)`;

export const selectRunUpstreamInputFiles = `${authorizedRunInput}
  SELECT file_grant.artifact_id,file_grant.position,file_grant.digest,file_grant.size
  FROM selected_input JOIN business_upstream_artifact_files AS file_grant ON file_grant.artifact_id=selected_input.artifact_id
  UNION ALL
  SELECT file_grant.artifact_id,file_grant.position,file_grant.digest,file_grant.size
  FROM selected_input JOIN artifact_file_grants AS file_grant ON file_grant.artifact_id=selected_input.artifact_id
  WHERE NOT EXISTS (SELECT 1 FROM business_upstream_artifact_snapshots AS snapshot WHERE snapshot.id=file_grant.artifact_id)
  ORDER BY position`;

export type RunInputFileRow = { artifact_id: string; position: number | bigint; digest: string; size: number | bigint };
export function runInputFileFromRow(row: RunInputFileRow): RunInputFileGrant {
  return { artifactId: row.artifact_id, position: Number(row.position), digest: row.digest, size: Number(row.size) };
}

export const insertRunUpstreamInput = "INSERT INTO business_run_upstream_inputs(run_id,artifact_id,ref) VALUES (?,?,?)";

function object(value: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(value);
  return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
}

function platformSource(record: Artifact): boolean {
  return record.kind === "project.source" || record.kind === "source.activation"
    || /^(?:material|record|artifact):\/\/project-source\//.test(record.ref);
}

function selectable(record: Artifact): boolean {
  return !["archived", "cancelled", "failed", "draft", "pending", "rejected", "partial"].includes(record.status ?? "");
}

function displayTitle(record: Artifact) {
  return [record.title, record.summary].find((value) => typeof value === "string" && value.trim())?.trim() || record.kind;
}

const producerKey = (system: string, project?: string) => JSON.stringify([system, project ?? null]);

function outputsByProject(outputs: readonly FactoryInputOutputRow[]) {
  const byProject = new Map<string, Set<string>>();
  for (const row of outputs) {
    const refs: unknown = JSON.parse(row.outputs);
    if (!Array.isArray(refs)) continue;
    const key = producerKey(row.source_system_id, row.project_id ?? undefined);
    const known = byProject.get(key) ?? new Set<string>();
    for (const ref of refs) if (typeof ref === "string") known.add(ref);
    byProject.set(key, known);
  }
  return byProject;
}

function produced(outputRefs: Set<string> | undefined, record: Artifact) {
  const source = record.metadata.source as { run?: unknown; node?: unknown } | undefined;
  if (record.producer?.operator || record.producer?.machine || typeof record.metadata.run_id === "string"
    || typeof source?.run === "string" || typeof source?.node === "string") return true;
  return [record.ref, `material://${record.id}`, `artifact://${record.id}`, `record://${record.id}`, record.id].some((ref) => outputRefs?.has(ref));
}

export function factoryInputCandidates(assets: readonly FactoryInputAssetRow[], outputs: readonly FactoryInputOutputRow[],
  canRead: FactoryInputAccess, fromRow: (row: FactoryInputAssetRow) => Artifact) {
  const byProject = outputsByProject(outputs);
  return assets.flatMap((row) => {
    if (!canRead(row.source_system_id, row.project_id) || object(row.source_metadata).hidden === true || object(row.target_metadata).hidden === true
      || !deliveryAvailable(row)) return [];
    const record = fromRow(row);
    if (platformSource(record) || record.sourceId !== undefined || /^(?:material|record|artifact):\/\/ingress\//.test(record.ref)
      || typeof record.metadata.ingress_request_id === "string" || !selectable(record)) return [];
    const recordType = record.recordType === "material" ? "material" : "artifact";
    const ref = `${recordType}://${record.id}`;
    if (!reference.test(ref)) return [];
    if (recordType === "material" && !produced(byProject.get(producerKey(row.source_system_id, row.project_id)), record)) return [];
    return [{ id: record.id, record, ref, project_id: row.project_id, title: displayTitle(record), kind: record.kind,
      record_type: recordType, created_at: record.createdAt, source_system_id: row.source_system_id, source_system_name: row.source_system_name }];
  });
}

export function rawFactoryInputs(assets: readonly FactoryInputAssetRow[], outputs: readonly FactoryInputOutputRow[],
  fromRow: (row: FactoryInputAssetRow) => Artifact) {
  const byProject = outputsByProject(outputs);
  return assets.flatMap((row) => {
    const record = fromRow(row);
    return record.recordType === "material" && selectable(record) && !platformSource(record)
      && !produced(byProject.get(producerKey(row.source_system_id, row.project_id)), record) ? [record] : [];
  });
}

export function publicFactoryInputCandidates<T extends { id: string }>(candidates: ReturnType<typeof factoryInputCandidates>, assets: T[], rawInputs: T[]) {
  const byId = new Map(assets.map((asset) => [asset.id, asset]));
  return { items: candidates.map(({ id, record: _record, ...candidate }) => ({ ...candidate, asset: byId.get(id) })), raw_inputs: rawInputs };
}
