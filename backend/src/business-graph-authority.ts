import { createHash } from "node:crypto";
import { canonicalJson } from "./legacy/foundation";
import type { BusinessSystem } from "./models";
import { sanitizePortableText } from "./portable-sanitizer";
import { buildInClause } from "./sql";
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

// Some unpublished systems only have a parameter schema. Include their effective
// workstations and dependencies in both the read snapshot and the write fence.
export function graphBaseline(value: unknown, units: { id: string; kind: string }[], fallbackEdges: () => unknown[] = () => []) {
  const graph = value && typeof value === "object" ? value as Record<string, unknown> : {};
  return {
    ...graph,
    nodes: Array.isArray(graph.nodes) ? graph.nodes : units.map(({ id, kind }) => ({ id, type: kind })),
    edges: Array.isArray(graph.edges) ? graph.edges : fallbackEdges(),
  };
}

// Expose only editable fields. Run parameters are carried forward by the server.
export function graphEditorSnapshot(graph: ReturnType<typeof graphBaseline>) {
  const text = (value: unknown) => typeof value === "string" ? sanitizePortableText(value) : undefined;
  return {
    nodes: graph.nodes.flatMap(node => typeof node?.id === "string" ? [{
      id: text(node.id), type: text(node.type), label: text(node.label),
      position: Number.isFinite(node.position?.x) && Number.isFinite(node.position?.y)
        ? { x: node.position.x, y: node.position.y } : undefined,
    }] : []),
    edges: graph.edges.flatMap(edge => typeof edge?.source === "string" && typeof edge?.target === "string" ? [{
      id: text(edge.id), source: text(edge.source), target: text(edge.target),
      kind: text(edge.kind), condition: edge.condition === null ? null : text(edge.condition),
    }] : []),
  };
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

export type PublishedGraph = { id: string; business_system_id: string; graph: string };

// A stored pointer alone is not a publication. Resolve only the referenced rows, in
// batches for system lists. The caller supplies freshly decoded metadata, never
// persisted run snapshots. Older data may have missing, foreign or stale pointers.
export function* graphPublicationChecks(systems: BusinessSystem[]) {
  const candidates = systems.filter(system => system.metadata.graphReleaseId !== undefined);
  for (let index = 0; index < candidates.length; index += 250) {
    const batch = candidates.slice(index, index + 250);
    const ids = buildInClause(batch.flatMap(({ metadata }) =>
      typeof metadata.graphReleaseId === "string" ? [metadata.graphReleaseId] : []));
    yield {
      sql: `SELECT id,business_system_id,graph FROM business_graph_releases WHERE published_at IS NOT NULL AND id IN (${ids.sql})`,
      params: ids.params,
      verify(rows: PublishedGraph[]) {
        const byId = new Map(rows.map(row => [row.id, row]));
        for (const { id, metadata } of batch) {
          const row = typeof metadata.graphReleaseId === "string" && byId.get(metadata.graphReleaseId);
          if (row && row.business_system_id === id && metadata.graph) {
            try {
              if (JSON.stringify(metadata.graph) === row.graph || canonicalJson(metadata.graph) === canonicalJson(JSON.parse(row.graph))) continue;
            } catch { /* A malformed historical snapshot cannot identify an active graph. */ }
          }
          delete metadata.graphReleaseId;
        }
      },
    };
  }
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
