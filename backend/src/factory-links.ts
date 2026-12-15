import { digestBytes, canonicalBytes } from "./legacy/foundation";
import type { Event } from "./models";

export type FactoryLink = {
  sourceSystemId: string;
  targetSystemId: string;
};

export type FactoryLinkRow = {
  source_system_id: string;
  target_system_id: string;
};

export const factoryLinksSchema = `CREATE TABLE IF NOT EXISTS factory_links (
  source_system_id VARCHAR(192) NOT NULL,
  target_system_id VARCHAR(192) NOT NULL,
  PRIMARY KEY (source_system_id, target_system_id)
);`;

export function factoryLinksQuery(sourceSystemId?: string) {
  const filter = sourceSystemId === undefined ? "" : " AND source_system_id=?";
  return {
    sql: `SELECT source_system_id,target_system_id FROM factory_links WHERE NOT EXISTS (
      SELECT 1 FROM business_recycle_bin AS recycle WHERE recycle.business_system_id IN (factory_links.source_system_id,factory_links.target_system_id)
    )` + filter + " ORDER BY source_system_id,target_system_id",
    params: sourceSystemId === undefined ? [] : [sourceSystemId],
  };
}

export function lockedFactoryLinksQueries(dialect?: string) {
  if (dialect === "postgres" || dialect === "mysql") {
    return {
      find: "SELECT 1 FROM factory_links WHERE source_system_id=? AND target_system_id=? FOR UPDATE",
      list: "SELECT source_system_id,target_system_id FROM factory_links ORDER BY source_system_id,target_system_id FOR UPDATE",
    };
  }
  return {
    find: "SELECT 1 FROM factory_links WHERE source_system_id=? AND target_system_id=?",
    list: "SELECT source_system_id,target_system_id FROM factory_links ORDER BY source_system_id,target_system_id",
  };
}

export function factoryLinkFromRow(row: FactoryLinkRow): FactoryLink {
  return { sourceSystemId: row.source_system_id, targetSystemId: row.target_system_id };
}

const systemIdentifier = /^[A-Za-z0-9][A-Za-z0-9_.:@-]{0,191}$/;

export function parseFactoryLink(value: unknown): FactoryLink | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return;
  const { sourceSystemId, targetSystemId } = value as Partial<FactoryLink>;
  if (typeof sourceSystemId !== "string" || !systemIdentifier.test(sourceSystemId)
    || typeof targetSystemId !== "string" || !systemIdentifier.test(targetSystemId)) return;
  return { sourceSystemId, targetSystemId };
}

export type FactoryLinkMutation = { changed: boolean; event?: Event }
  | { code: "FACTORY_LINK_CYCLE" | "FACTORY_LINK_SYSTEM_NOT_FOUND" };

export function factoryLinkListing(systems: Array<{ id: string; name: string; status: string }>, links: FactoryLink[]) {
  const visibleSystems = new Set(systems.map((system) => system.id));
  return {
    systems: systems.map(({ id, name, status }) => ({ id, name, status })),
    links: links.filter(({ sourceSystemId, targetSystemId }) => visibleSystems.has(sourceSystemId) && visibleSystems.has(targetSystemId)),
  };
}

export function factoryLinkResponse(link: FactoryLink, result: FactoryLinkMutation) {
  const { body, status } = "code" in result
    ? result.code === "FACTORY_LINK_CYCLE"
      ? { body: { code: result.code, message: "该连线会形成循环产线" }, status: 409 }
      : { body: { code: result.code, message: "连线目标生产单元不存在" }, status: 404 }
    : { body: { ...link, changed: result.changed }, status: 200 };
  return { body, status };
}

export function factoryLinkProblem(link: FactoryLink, links: FactoryLink[]): "FACTORY_LINK_CYCLE" | undefined {
  const outgoing = new Map<string, string[]>();
  for (const { sourceSystemId, targetSystemId } of links) {
    const targets = outgoing.get(sourceSystemId) ?? [];
    targets.push(targetSystemId);
    outgoing.set(sourceSystemId, targets);
  }
  const pending = [link.targetSystemId];
  const visited = new Set<string>();
  while (pending.length) {
    const current = pending.pop()!;
    if (current === link.sourceSystemId) return "FACTORY_LINK_CYCLE";
    if (!visited.has(current)) {
      visited.add(current);
      for (const target of outgoing.get(current) ?? []) pending.push(target);
    }
  }
}

export function factoryLinkEdges(links: FactoryLink[], visibleSystems: ReadonlySet<string>) {
  return links.filter(({ sourceSystemId, targetSystemId }) => visibleSystems.has(sourceSystemId) && visibleSystems.has(targetSystemId))
    .map(({ sourceSystemId, targetSystemId }) => ({
      id: "factory-link:" + digestBytes(canonicalBytes([sourceSystemId, targetSystemId])),
      source: sourceSystemId, target: targetSystemId, kind: "default",
      metadata: { factory_link: true },
    }));
}

export function isFactoryLinkEvent(type: string): boolean {
  return type === "factory.link.connected" || type === "factory.link.disconnected" || type === "factory.link.dispatched";
}
