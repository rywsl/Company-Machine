import type { BusinessSystem } from "./models";
import { buildInClause } from "./sql";
import { businessRunParameters, BusinessRunContractError, BusinessRunParameterError } from "./business-run-parameters";
import { architectureInputGraph, readBusinessArchitecture } from "./production-architecture";
import type { FactoryInputSelection } from "./factory-run-inputs";

export type FactoryRunMode = "debug" | "start";
export type FactoryJoin = "per_source" | "all_success" | "any_success";
export type FactoryRunRequest = { mode: FactoryRunMode; join?: FactoryJoin; canStartTarget?: (systemId: string) => boolean };
export const isFactoryJoin = (value: unknown): value is FactoryJoin =>
  value === "per_source" || value === "all_success" || value === "any_success";
export const factoryJoin = (metadata: Record<string, unknown>) =>
  isFactoryJoin(metadata.factory_join) ? metadata.factory_join : "per_source";
export const invalidFactoryJoin = { code: "FACTORY_JOIN_INVALID", message: "请选择有效的工厂汇合策略" };
export const invalidContinuation = { code: "FACTORY_CONTINUATION_INVALID", message: "补充输入时须选择一条等待输入的连线" };
export const continuationChanged = { code: "FACTORY_CONTINUATION_CHANGED", message: "当前连线已不再等待输入，请刷新后核对运行记录" };

export function continuationSource(body: Record<string, unknown>): string | undefined | null {
  if (body.continuation === undefined) return;
  const continuation = body.continuation;
  if (body.mode !== "start" || body.factory_join !== undefined || !continuation || typeof continuation !== "object"
    || !("sourceRunId" in continuation) || typeof continuation.sourceRunId !== "string" || !continuation.sourceRunId.trim()
    || ["idempotency_key", "idempotencyKey", "external_id", "externalId"].some(key => body[key] !== undefined)) return null;
  return continuation.sourceRunId;
}

export type FactoryAdmission = { reason: string } | {
  metadata: Record<string, unknown>;
  resume?: {
    canStartTarget: (systemId: string) => boolean;
    parameters?: unknown;
    inputs: string[];
    rawInputs: string[];
    upstream: FactoryInputSelection;
    dispatch: boolean;
  };
};

export function factoryAdmissionFailure(error: unknown) {
  if (error instanceof Error && ["BUSINESS_SYSTEM_DISABLED", "BUSINESS_ACCEPTANCE_REQUIRED",
    "business system was not found", "BUSINESS_INPUT_CONTRACT_MISSING"].includes(error.message)) return { reason: error.message };
  if (error instanceof BusinessRunContractError) return { reason: error.code };
  if (error instanceof BusinessRunParameterError) return { reason: "FACTORY_INPUT_REQUIRED" };
  throw error;
}

export function factoryTargetUnavailable(system?: { status: string }): string | undefined {
  if (!system) return "BUSINESS_SYSTEM_NOT_FOUND";
  if (system.status === "disabled") return "BUSINESS_SYSTEM_DISABLED";
  if (system.status === "archived") return "BUSINESS_SYSTEM_ARCHIVED";
  return undefined;
}

export function runAcceptanceFailure(system?: Pick<BusinessSystem, "metadata">, systems: readonly Pick<BusinessSystem, "metadata">[] = []) {
  const portability = (candidate?: Pick<BusinessSystem, "metadata">) => (candidate?.metadata.portability as { state?: string } | undefined)?.state;
  if (portability(system) === "needs_acceptance" || portability(system) === "rolled_back") return { code: "BUSINESS_ACCEPTANCE_REQUIRED", message: "业务系统需要在当前环境通过买方验收" };
  const installationId = system?.metadata.bundleInstallationId;
  if (typeof installationId === "string" && systems.some((candidate) => candidate.metadata.bundleInstallationId === installationId && portability(candidate) !== "accepted")) {
    return { code: "BUSINESS_BUNDLE_ACCEPTANCE_REQUIRED", message: "整包验收尚未全部通过，暂不能启动生产单元" };
  }
}

type FactoryRunEdge = { source_system_id: string; target_system_id: string; policy?: FactoryJoin };

export type FactoryRunContinuation = {
  sourceRunId: string;
  sourceSystemId: string;
  targetSystemId: string;
  rootRunId: string;
};

export type FactoryRunContinuationRow = FactoryRunEdge & {
  source_run_id: string;
  root_run_id: string;
};

export function factoryRunContinuation(row: FactoryRunContinuationRow): FactoryRunContinuation {
  return { sourceRunId: row.source_run_id, sourceSystemId: row.source_system_id, targetSystemId: row.target_system_id, rootRunId: row.root_run_id };
}

export const factoryRunSchema = `
  CREATE TABLE IF NOT EXISTS factory_run_plans (
    root_run_id VARCHAR(255) PRIMARY KEY, edges TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS factory_run_continuations (
    source_run_id VARCHAR(255) NOT NULL, target_system_id VARCHAR(255) NOT NULL,
    root_run_id VARCHAR(255) NOT NULL, status VARCHAR(16) NOT NULL,
    child_run_id VARCHAR(255), reason TEXT,
    PRIMARY KEY (source_run_id,target_system_id)
  );
  CREATE INDEX IF NOT EXISTS factory_run_continuations_status ON factory_run_continuations(status,source_run_id);
  CREATE INDEX IF NOT EXISTS factory_run_target ON factory_run_continuations(target_system_id,root_run_id);
  CREATE TABLE IF NOT EXISTS factory_run_joins (
    root_run_id VARCHAR(255) NOT NULL, target_system_id VARCHAR(255) NOT NULL,
    source_run_id VARCHAR(255) NOT NULL, sources TEXT NOT NULL,
    PRIMARY KEY (root_run_id,target_system_id)
  );
`;

export const selectFactoryRunEdges = `SELECT link.source_system_id,link.target_system_id,target.metadata AS target_metadata
  FROM factory_links AS link JOIN business_systems AS target ON target.id=link.target_system_id
  WHERE NOT EXISTS (SELECT 1 FROM business_recycle_bin AS recycle
    WHERE recycle.business_system_id IN (link.source_system_id,link.target_system_id))
  ORDER BY link.source_system_id,link.target_system_id`;

export const selectPendingFactoryRunContinuations = `
  SELECT continuation.source_run_id, source.business_system_id AS source_system_id,
    continuation.target_system_id, continuation.root_run_id
  FROM factory_run_continuations AS continuation JOIN business_runs AS source ON source.id=continuation.source_run_id
  WHERE continuation.status='pending' AND source.status='completed' AND NOT EXISTS (
    SELECT 1 FROM business_recycle_bin AS recycle WHERE recycle.business_system_id=source.business_system_id)
`;

const continuationRows = `SELECT c.source_run_id,c.target_system_id,c.root_run_id,c.status,c.reason,c.child_run_id,
  source.business_system_id AS source_system_id, source.status AS source_status
  FROM factory_run_continuations c JOIN business_runs source ON source.id=c.source_run_id`;
const visibleSource = `NOT EXISTS (SELECT 1 FROM business_recycle_bin recycle WHERE recycle.business_system_id=source.business_system_id)`;
export const selectFactoryRunContinuation = `${continuationRows} JOIN factory_run_plans p ON p.root_run_id=c.root_run_id
  WHERE c.source_run_id=? AND c.target_system_id=? AND c.status=? AND source.status='completed' AND ${visibleSource}`;
export const selectFactoryPlan = "SELECT edges FROM factory_run_plans WHERE root_run_id=?";
export const selectJoinSources = `${continuationRows} WHERE c.root_run_id=? AND c.target_system_id=? AND source.status='completed'
  AND ${visibleSource} ORDER BY source.updated_at,source.id`;
export type FactoryJoinClaim = { source_run_id: string; sources: string };
export const selectJoinClaim = "SELECT source_run_id,sources FROM factory_run_joins WHERE root_run_id=? AND target_system_id=?";
export const insertJoinClaim = "INSERT INTO factory_run_joins(root_run_id,target_system_id,source_run_id,sources) VALUES (?,?,?,?)";
export const releaseJoinWaits = `UPDATE factory_run_continuations SET status='skipped',reason='FACTORY_JOIN_CLAIMED'
  WHERE root_run_id=? AND target_system_id=? AND status='waiting_join'`;

export const selectTargetContinuations = `SELECT c.*,source.business_system_id AS source_system_id,source.status AS source_status,origin.name AS source_name,
  p.edges,j.sources,j.source_run_id AS joined_by
  FROM factory_run_continuations c JOIN business_runs source ON source.id=c.source_run_id
  JOIN business_systems origin ON origin.id=source.business_system_id
  JOIN factory_run_plans p ON p.root_run_id=c.root_run_id
  LEFT JOIN factory_run_joins j ON j.root_run_id=c.root_run_id AND j.target_system_id=c.target_system_id
  WHERE c.target_system_id=? AND ${visibleSource}
  ORDER BY CASE WHEN c.status='waiting_inputs' THEN 0 WHEN c.status IN ('pending','waiting_join') THEN 1 ELSE 2 END,
    source.updated_at DESC,c.source_run_id DESC LIMIT 200 OFFSET ?`;
export type FactoryStateRow = FactoryRunContinuationRow & {
  source_status: string; source_name: string; status: string; child_run_id: string | null; reason: string | null;
  edges: string; sources: string | null; joined_by: string | null;
};

function visibleHistory(rows: FactoryStateRow[], canRead: (systemId: string) => boolean) {
  return rows.flatMap(row => {
    const edges = JSON.parse(row.edges) as FactoryRunEdge[];
    if (edges.some(edge => !canRead(edge.source_system_id) || !canRead(edge.target_system_id))) return [];
    const policy = edges.find(edge => edge.target_system_id === row.target_system_id)?.policy ?? "per_source";
    // The source may be explicitly retried. Its ineligible edge then becomes runnable again.
    const failed = row.status === "pending" && ["failed", "cancelled"].includes(row.source_status);
    return [{ ...factoryRunContinuation(row), policy, sourceStatus: row.source_status, sourceSystemName: row.source_name,
      sourceRunIds: row.sources ? JSON.parse(row.sources) as string[] : [row.source_run_id],
      joinedBy: row.joined_by ?? undefined, childRunId: row.child_run_id ?? undefined,
      status: failed ? "failed" : row.status, reason: failed ? "FACTORY_SOURCE_" + row.source_status.toUpperCase() : row.reason ?? undefined }];
  });
}

// Read in bounded batches. Pending user actions remain reachable, and only
// authorized records count against the history window.
export function factoryHistory(canRead: (systemId: string) => boolean) {
  const items: ReturnType<typeof visibleHistory> = [];
  let historyCount = 0;
  function* append(rows: FactoryStateRow[]) {
    const visible = visibleHistory(rows, canRead);
    // A visible claimant may refer to a different workstation in the recycle bin.
    const ids = [...new Set(visible.flatMap(item => item.joinedBy ? item.sourceRunIds : []))];
    const available = new Set<string>();
    for (let i = 0; i < ids.length; i += 250) {
      const batch = buildInClause(ids.slice(i, i + 250));
      yield {
        sql: `SELECT source.id FROM business_runs source WHERE source.id IN (${batch.sql}) AND ${visibleSource}`,
        params: batch.params,
        accept: (records: { id: string }[]) => { for (const record of records) available.add(record.id); },
      };
    }
    for (const item of visible) {
      if (item.joinedBy && item.sourceRunIds.some(id => !available.has(id))) continue;
      if (item.status !== "waiting_inputs" && ++historyCount > 200) break;
      items.push(item);
    }
  }
  return { items, append, complete: (rows: FactoryStateRow[]) => rows.length < 200 || historyCount >= 200 };
}

export const insertFactoryRunContinuation = `
  INSERT INTO factory_run_continuations(source_run_id,target_system_id,root_run_id,status) VALUES (?,?,?,'pending')
`;

export const updateFactoryRunContinuation = `
  UPDATE factory_run_continuations SET status=?,child_run_id=?,reason=?
  WHERE source_run_id=? AND target_system_id=? AND status=?
`;

export const factoryRunDispatchEvent = "factory.link.dispatched";

export function factoryRunPlan(edges: (FactoryRunEdge & { target_metadata?: string })[], startSystemId: string, canStartTarget?: FactoryRunRequest["canStartTarget"], override?: FactoryJoin): FactoryRunEdge[] {
  const targetsBySource = new Map<string, FactoryRunEdge[]>();
  for (const edge of edges) {
    const targets = targetsBySource.get(edge.source_system_id) ?? [];
    const policy = override ?? (edge.target_metadata ? factoryJoin(JSON.parse(edge.target_metadata)) : "per_source");
    targets.push({ source_system_id: edge.source_system_id, target_system_id: edge.target_system_id, policy });
    targetsBySource.set(edge.source_system_id, targets);
  }
  const visited = new Set([startSystemId]);
  const systems = [startSystemId];
  const reachable: FactoryRunEdge[] = [];
  for (const source of systems) {
    for (const edge of targetsBySource.get(source) ?? []) {
      reachable.push(edge);
      if (visited.has(edge.target_system_id)) continue;
      if (canStartTarget && !canStartTarget(edge.target_system_id)) throw new Error("FACTORY_LINE_SCOPE_REQUIRED");
      visited.add(edge.target_system_id);
      systems.push(edge.target_system_id);
    }
  }
  return reachable;
}

export type { FactoryRunEdge };

export function factoryJoinDecision(row: FactoryRunContinuationRow, edges: FactoryRunEdge[],
  claim: FactoryJoinClaim | null | undefined, completed: FactoryRunContinuationRow[], result: FactoryAdmission,
  target: Pick<BusinessSystem, "id" | "metadata"> | undefined, unavailable?: string) {
  const incoming = edges.filter(edge => edge.target_system_id === row.target_system_id);
  const policy = incoming[0]?.policy ?? "per_source";
  const resume = "resume" in result ? result.resume : undefined;
  if (resume && edges.some(edge => !resume.canStartTarget(edge.source_system_id) || !resume.canStartTarget(edge.target_system_id))) {
    throw new Error("FACTORY_LINE_SCOPE_REQUIRED");
  }
  if (policy !== "per_source" && claim && claim.source_run_id !== row.source_run_id) {
    return { policy, status: "skipped", reason: "FACTORY_JOIN_CLAIMED" };
  }
  const frozen = policy === "all_success" && claim ? JSON.parse(claim.sources) as string[] : undefined;
  if (resume && frozen) {
    const available = new Set(completed.map(source => source.source_run_id));
    // Do not consume the wait or substitute a newer run from the same system.
    if (frozen.some(id => !available.has(id))) return;
  }
  const sources = new Map<string, string>();
  for (const source of completed) if (!sources.has(source.source_system_id)) sources.set(source.source_system_id, source.source_run_id);
  if (policy === "all_success" && !claim && incoming.some(edge => !sources.has(edge.source_system_id))) {
    return { policy, status: "waiting_join", reason: "FACTORY_WAITING_FOR_SOURCES" };
  }
  const sourceRunIds = frozen ?? (policy === "all_success" ? [...sources.values()] : [row.source_run_id]);
  const acquire = policy !== "per_source" && !claim;
  const reason = unavailable ?? ("reason" in result ? result.reason : undefined);
  if (reason && reason !== "FACTORY_INPUT_REQUIRED") return { policy, status: "failed", reason, sourceRunIds, acquire };
  if (target) {
    const architecture = readBusinessArchitecture(target);
    const graph = architecture ? architectureInputGraph(architecture) : target.metadata.graph;
    const required = businessRunParameters(graph).filter(field => field.required);
    if (resume && !architecture && required.length && resume.parameters === undefined) {
      throw new BusinessRunParameterError("为必填项", required[0]);
    }
    if (!resume && (required.length || reason === "FACTORY_INPUT_REQUIRED")) {
      return { policy, status: "waiting_inputs", reason: "FACTORY_INPUT_REQUIRED", sourceRunIds, acquire };
    }
  }
  return { policy, status: "started", sourceRunIds, acquire };
}
