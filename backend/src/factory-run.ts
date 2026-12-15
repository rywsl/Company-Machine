import type { BusinessSystem } from "./models";
import { factoryLinksQuery } from "./factory-links";

export type FactoryRunMode = "debug" | "start";
export type FactoryRunRequest = { mode: FactoryRunMode; canStartTarget?: (systemId: string) => boolean };

export function factoryTargetUnavailable(system?: { status: string }): string | undefined {
  if (!system) return "BUSINESS_SYSTEM_NOT_FOUND";
  if (system.status === "disabled") return "BUSINESS_SYSTEM_DISABLED";
  if (system.status === "archived") return "BUSINESS_SYSTEM_ARCHIVED";
  return undefined;
}

export function runAcceptanceFailure(system?: Pick<BusinessSystem, "metadata">, systems: readonly Pick<BusinessSystem, "metadata">[] = []) {
  const portability = (candidate?: Pick<BusinessSystem, "metadata">) => (candidate?.metadata.portability as { state?: string } | undefined)?.state;
  if (portability(system) === "needs_acceptance") return { code: "BUSINESS_ACCEPTANCE_REQUIRED", message: "业务系统需要在当前环境通过买方验收" };
  const installationId = system?.metadata.bundleInstallationId;
  if (typeof installationId === "string" && systems.some((candidate) => candidate.metadata.bundleInstallationId === installationId && portability(candidate) !== "accepted")) {
    return { code: "BUSINESS_BUNDLE_ACCEPTANCE_REQUIRED", message: "整包验收尚未全部通过，暂不能启动生产单元" };
  }
}

type FactoryRunEdge = { source_system_id: string; target_system_id: string };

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
`;

export const selectFactoryRunEdges = factoryLinksQuery().sql;

export const selectPendingFactoryRunContinuations = `
  SELECT continuation.source_run_id, source.business_system_id AS source_system_id,
    continuation.target_system_id, continuation.root_run_id
  FROM factory_run_continuations AS continuation JOIN business_runs AS source ON source.id=continuation.source_run_id
  WHERE continuation.status='pending' AND source.status='completed' AND NOT EXISTS (
    SELECT 1 FROM business_recycle_bin AS recycle WHERE recycle.business_system_id=source.business_system_id)
`;

export const selectFactoryRunContinuation = `
  ${selectPendingFactoryRunContinuations} AND continuation.source_run_id=? AND continuation.target_system_id=?
`;

export const insertFactoryRunContinuation = `
  INSERT INTO factory_run_continuations(source_run_id,target_system_id,root_run_id,status) VALUES (?,?,?,'pending')
`;

export const updateFactoryRunContinuation = `
  UPDATE factory_run_continuations SET status=?,child_run_id=?,reason=?
  WHERE source_run_id=? AND target_system_id=? AND status='pending'
`;

export const factoryRunDispatchEvent = "factory.link.dispatched";

export function factoryRunPlan(edges: FactoryRunEdge[], startSystemId: string, canStartTarget?: FactoryRunRequest["canStartTarget"]): FactoryRunEdge[] {
  const targetsBySource = new Map<string, FactoryRunEdge[]>();
  for (const edge of edges) {
    const targets = targetsBySource.get(edge.source_system_id) ?? [];
    targets.push(edge);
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
