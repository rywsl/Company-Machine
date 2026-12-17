import { createHash } from "node:crypto";
import { canonicalJson } from "./legacy/foundation";
import type { BusinessSystem } from "./models";
import { architectureGraph, readBusinessArchitecture, type BusinessArchitecture } from "./production-architecture";

export const architectureGraphConflict = {
  code: "GRAPH_MANAGED_BY_ARCHITECTURE",
  message: "当前编排由生产架构管理，请读取架构并按版本提交变更。",
};
export const staleGraphConflict = {
  code: "GRAPH_RELEASE_STALE",
  message: "当前生效图已经变化，请根据最新版本重新保存草稿。",
};

export function graphRevision(releaseId: unknown, graph: string): string {
  return createHash("sha256").update(JSON.stringify([releaseId ?? null, graph])).digest("hex");
}

export function architectureSnapshot(architecture: BusinessArchitecture) {
  return { ...architectureGraph(architecture), productionArchitecture: architecture };
}

// Older systems can carry a release pointer to a graph ignored by the scheduler.
// Only a full, identical frozen architecture proves that the pointer applies.
export function matchesArchitecture(graph: unknown, architecture: BusinessArchitecture): boolean {
  if (!graph || typeof graph !== "object") return false;
  const metadata = graph as Record<string, unknown>;
  const frozen = readBusinessArchitecture({ id: architecture.systemId, metadata });
  if (!frozen) return false;
  const canonical = (value: unknown) => canonicalJson(JSON.parse(JSON.stringify(value)));
  return canonical(frozen) === canonical(architecture)
    && canonical({ nodes: metadata.nodes, edges: metadata.edges }) === canonical(architectureGraph(architecture));
}

export function activeGraphReleaseId(metadata: Record<string, unknown>, architecture?: BusinessArchitecture) {
  if (typeof metadata.graphReleaseId !== "string") return undefined;
  if (architecture && !matchesArchitecture(metadata.graph, architecture)) return undefined;
  return metadata.graphReleaseId;
}

export const insertArchitectureRelease = `INSERT INTO business_graph_releases
  (id,business_system_id,graph,base_graph,base_release_id,created_at,published_at) VALUES (?,?,?,?,?,?,?)`;

export function architectureRelease(system: BusinessSystem, architecture: BusinessArchitecture, version: string | undefined, id: string, at: string) {
  const graph = architectureSnapshot(architecture);
  const previous = readBusinessArchitecture(system);
  const base = previous ? architectureSnapshot(previous) : system.metadata.graph ?? { nodes: [], edges: [] };
  const baseId = activeGraphReleaseId(system.metadata, previous);
  return {
    params: [id, system.id, JSON.stringify(graph), JSON.stringify(base), baseId ?? null, at, at] as const,
    metadata: { ...system.metadata, graph, graphReleaseId: id, productionArchitecture: architecture,
      productionArchitectureMode: "value-boundary-v1", productionArchitectureRevisionId: architecture.revisionId, productionSetupVersion: version },
  };
}
