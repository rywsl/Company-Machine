import { capturePublications } from "./archive-publications";
import { factoryLinkProblem, parseFactoryLink, type FactoryLink } from "./factory-links";
import { sanitizePortableValue } from "./portable-sanitizer";
import type { AsyncStateDatabase, StateDatabase } from "./state-database";

type Json = Record<string, unknown>;
type StateRow = { unit_id: string; revision: number; value: string };

const machineStates = `SELECT s.unit_id,s.revision,s.value FROM authored_machine_state s
  JOIN business_units u ON u.id=s.unit_id WHERE u.business_system_id=? AND u.kind='machine' ORDER BY s.unit_id`;
const ingressHistory = `SELECT i.route_id,i.project_id,i.external_id,i.idempotency_key,i.received_at
  FROM ingress_requests i LEFT JOIN business_runs r ON r.id=i.run_id
  WHERE i.business_system_id=? AND (i.status='completed' OR r.status='completed')
  AND (i.external_id IS NOT NULL OR i.idempotency_key IS NOT NULL) ORDER BY i.route_id,i.id`;

function portableStates(rows: StateRow[], secrets: readonly string[] | null) {
  return rows.map(row => {
    const value = JSON.parse(row.value);
    return { unitId: row.unit_id, revision: Number(row.revision), value: secrets === null ? value : sanitizePortableValue(value, secrets) ?? null };
  });
}

export function localArchiveStates(db: StateDatabase, systemId: string, secrets: readonly string[]) {
  return portableStates(db.query<StateRow>(machineStates).all(systemId), secrets);
}

export async function captureArchiveContinuity(db: AsyncStateDatabase, systemId: string, secrets: readonly string[] | null) {
  const states = await db.query<StateRow>(machineStates).all(systemId);
  const ingressReceipts = await db.query(ingressHistory).all(systemId);
  const links = await db.query<{target_system_id: string}>("SELECT target_system_id FROM factory_links WHERE source_system_id=? ORDER BY target_system_id").all(systemId);
  return { publications: await capturePublications(db, systemId, secrets), machineStates: portableStates(states, secrets),
    ingressReceipts: secrets === null ? ingressReceipts : sanitizePortableValue(ingressReceipts, secrets), linkedSystems: links.map(row => row.target_system_id) };
}

function rows(value: unknown): Json[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some(row => !row || typeof row !== "object" || Array.isArray(row))) throw new Error("invalid archive continuity records");
  return value;
}

function stateWrites(value: unknown, units: ReadonlyMap<string, string>) {
  return rows(value).map(row => {
    const id = typeof row.unitId === "string" && units.get(row.unitId);
    if (!id || !Number.isSafeInteger(row.revision) || Number(row.revision) < 1 || !Object.hasOwn(row, "value")) throw new Error("invalid archived machine state");
    return { id, revision: row.revision, value: JSON.stringify(row.value) };
  });
}
const insertState = "INSERT INTO authored_machine_state(unit_id,revision,value) VALUES (?,?,?)";

export function restoreLocalArchiveStates(db: StateDatabase, value: unknown, units: ReadonlyMap<string, string>) {
  for (const state of stateWrites(value, units)) db.query(insertState).run(state.id,state.revision,state.value);
}

export async function restoreArchiveStates(db: AsyncStateDatabase, value: unknown, units: ReadonlyMap<string, string>) {
  for (const state of stateWrites(value, units)) await db.query(insertState).run(state.id,state.revision,state.value);
}

export async function restoreIngressReceipts(db: AsyncStateDatabase, history: unknown, routes: ReadonlyMap<string, {id: string; project: string; originalProject: string}>, systemId: string, uuid: () => string) {
  for (const row of rows(history)) {
    const route = typeof row.route_id === "string" && routes.get(row.route_id);
    if (!route || route.originalProject !== row.project_id || typeof row.received_at !== "string"
      || (row.external_id != null && typeof row.external_id !== "string")
      || (row.idempotency_key != null && typeof row.idempotency_key !== "string")
      || (!row.external_id && !row.idempotency_key)) throw new Error("invalid archived ingress receipt");
    await db.query("INSERT INTO ingress_requests(id,route_id,business_system_id,project_id,external_id,idempotency_key,status,received_at,updated_at) VALUES (?,?,?,?,?,?,'completed',?,?)")
      .run(uuid(),route.id,systemId,route.project,row.external_id ?? null,row.idempotency_key ?? null,row.received_at,row.received_at);
  }
}

function memberId(document: Json): string {
  const id = (document.system as Json)?.id;
  if (typeof id !== "string" || !id) throw new Error("archive member business ID is missing");
  return id;
}

/** Links to factories outside a selected installation are never attached by an untrusted source ID. */
export function scopeArchiveLinks(documents: readonly Json[]): void {
  const selected = new Set(documents.map(memberId));
  for (const document of documents) {
    const continuity = document.continuity as Json | undefined;
    if (Array.isArray(continuity?.linkedSystems)) continuity.linkedSystems = continuity.linkedSystems.filter(id => selected.has(id));
  }
}

export function validateArchiveLinks(value: unknown, memberIds: ReadonlySet<string>): FactoryLink[] {
  if (!Array.isArray(value)) throw new Error("invalid archive links");
  const links: FactoryLink[] = [];
  const pairs = new Set<string>();
  for (const item of value) {
    const link = parseFactoryLink(item);
    if (!link || !memberIds.has(link.sourceSystemId) || !memberIds.has(link.targetSystemId)) {
      throw new Error("archive link target is outside the installation");
    }
    const pair = JSON.stringify([link.sourceSystemId, link.targetSystemId]);
    if (pairs.has(pair)) throw new Error("invalid archive links");
    if (factoryLinkProblem(link, links)) throw new Error("archive factory links contain a cycle");
    pairs.add(pair);
    links.push(link);
  }
  return links;
}

export function archiveMemberLinks(documents: readonly Json[], explicit?: unknown): FactoryLink[] {
  if (Array.isArray(explicit) && !explicit.length) return [];
  if (explicit === undefined && !documents.some(doc => (doc.continuity as Json | undefined)?.linkedSystems !== undefined)) return [];
  const ids = documents.map(memberId);
  const memberIds = new Set(ids);
  if (memberIds.size !== ids.length) throw new Error("duplicate archive member");
  if (explicit !== undefined) return validateArchiveLinks(explicit, memberIds);
  const legacy = documents.flatMap((doc, index) => {
    const targets = (doc.continuity as Json | undefined)?.linkedSystems ?? [];
    if (!Array.isArray(targets)) throw new Error("invalid archive links");
    return targets.map(targetSystemId => ({ sourceSystemId: ids[index], targetSystemId }));
  });
  return validateArchiveLinks(legacy, memberIds);
}

export async function restoreArchiveLinks(db: AsyncStateDatabase, documents: readonly Json[], installed: readonly string[], explicit?: readonly FactoryLink[]) {
  const links = archiveMemberLinks(documents, explicit);
  if (!links.length) return;
  const members = new Map(documents.map((doc,index) => [memberId(doc), installed[index]]));
  if (members.size !== documents.length || documents.length !== installed.length) throw new Error("duplicate or missing archive member");
  for (const link of links) {
    await db.query("INSERT INTO factory_links(source_system_id,target_system_id) VALUES (?,?)")
      .run(members.get(link.sourceSystemId)!, members.get(link.targetSystemId)!);
  }
}
