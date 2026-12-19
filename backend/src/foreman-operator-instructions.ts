import type { AsyncBusinessStore } from "./async-db";
import type { SqliteStore } from "./db";
import { effectiveOperatorRequirements } from "./prompt-composition";

export type OperatorInstructions = { requirements: string } & (
  { source: "revision"; revisionId: string } | { source: "project" }
);

function record(json: string): Record<string, unknown> | undefined {
  try {
    const value = JSON.parse(json);
    if (value && typeof value === "object" && !Array.isArray(value)) return value;
  } catch { /* A damaged record cannot establish which instructions apply. */ }
}

// This is the current production definition, independent of a run's frozen binding.
export function foremanOperatorInstructions(store: SqliteStore | AsyncBusinessStore, message: Record<string, unknown>) {
  if (message.signal_kind === "operator_configuration_fault" || message.signal_kind === "permission_request") return;
  return async (systemId: string, projectId: string, unitId: string): Promise<OperatorInstructions | undefined> => {
    const row = await store.db.query<{
      unit_metadata: string; project_metadata: string; revision_id: string | null; configuration: string | null;
    }>(`SELECT u.metadata AS unit_metadata,p.metadata AS project_metadata,r.id AS revision_id,r.configuration
      FROM business_units AS u
      JOIN projects AS p ON p.id=u.project_id AND p.business_system_id=u.business_system_id
      LEFT JOIN runtime_revisions AS r ON r.business_system_id=u.business_system_id
        AND r.target_kind='operator' AND r.target_id=u.id AND r.status='active'
      WHERE u.business_system_id=? AND u.project_id=? AND u.id=? AND u.kind='operator' AND u.status<>'archived'
        AND NOT EXISTS (SELECT 1 FROM business_recycle_bin AS recycle WHERE recycle.business_system_id=u.business_system_id)
      ORDER BY r.activated_at DESC,r.id DESC LIMIT 1`).get(systemId, projectId, unitId);
    if (!row) return;
    const unit = record(row.unit_metadata);
    if (!unit || unit.operator_role === "developer") return;
    if (row.revision_id !== null) {
      const configuration = row.configuration && record(row.configuration);
      if (!configuration) return;
      const requirements = effectiveOperatorRequirements(undefined, { configuration });
      if (typeof requirements === "string") return { requirements, source: "revision", revisionId: row.revision_id };
    }
    const initial = record(row.project_metadata)?.requirements;
    if (typeof initial === "string" && initial.trim()) return { requirements: initial.trim(), source: "project" };
  };
}
