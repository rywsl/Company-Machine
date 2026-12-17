import type { AsyncBusinessStore } from "./async-db";
import type { SqliteStore } from "./db";
import type { AsyncStateDatabase, StateDatabase } from "./state-database";
import { architectureGraph, parseBusinessArchitecture, validateBusinessArchitecture } from "./production-architecture";
import { externalInputs, freezeProduction } from "./production-delivery";
import { canonicalJson } from "./legacy/foundation";

type HistoricalUnit = {
  run_id: string; business_system_id: string; created_at: string; run_status: string; metadata: string;
  id: string; unit_id: string; status: string; inputs: string; outputs: string; edges: string | null; binding: string | null;
};
type Release = { id: string; business_system_id: string; published_at: string; graph: string };
type Update = { data: string; created_at: string };
const releases = "SELECT id,business_system_id,published_at,graph FROM business_graph_releases WHERE published_at IS NOT NULL AND graph LIKE '%mao.business-architecture/1%'";
const updates = "SELECT data,created_at FROM business_events WHERE type='business.architecture.updated' ORDER BY created_at DESC,seq DESC";
const restore = `UPDATE unit_runs SET production_contract=? WHERE id=? AND production_contract IS NULL
  AND status NOT IN ('completed','cancelled') AND EXISTS (
    SELECT 1 FROM business_runs r WHERE r.id=unit_runs.run_id AND r.status NOT IN ('completed','cancelled'))`;

function historicalUnits(async: boolean, audit = false) {
  return `SELECT r.id AS run_id,r.business_system_id,r.created_at,r.status AS run_status,r.metadata,
    u.id,u.unit_id,u.status,u.inputs,u.outputs,p.edges,${async ? "e.binding" : "NULL"} AS binding
    FROM business_runs r JOIN unit_runs u ON r.id=u.run_id
    LEFT JOIN ${async ? "async_business_run_plans" : "business_run_graphs"} p ON p.run_id=r.id
    ${async ? "LEFT JOIN async_unit_execution e ON e.unit_run_id=u.id" : ""}
    WHERE u.production_contract IS NULL AND ${audit ? "r.business_system_id=?" : "r.status NOT IN ('completed','cancelled') AND r.metadata LIKE '%graphReleaseId%'"}
    ORDER BY r.id,u.unit_id`;
}

function groups(rows: HistoricalUnit[]) {
  const runs = new Map<string, HistoricalUnit[]>();
  for (const row of rows) {
    if (!runs.has(row.run_id)) runs.set(row.run_id, []);
    runs.get(row.run_id)!.push(row);
  }
  return runs.values();
}

function parse(text?: string | null) {
  try { return JSON.parse(text ?? "null"); } catch { return null; }
}

// A release pointer is written by the store. Neither user run metadata nor today's system definition is a snapshot.
function inspect(rows: HistoricalUnit[], published: Release[], changes: Update[]) {
  const first = rows[0], systemId = first.business_system_id;
  const releaseId = parse(first.metadata)?.graphReleaseId;
  const release = published.find(r => r.id === releaseId && r.business_system_id === systemId && r.published_at <= first.created_at);
  const graph = parse(release?.graph);
  const declared = graph?.productionArchitecture ?? graph?.architecture;
  const update = changes.find(e => e.created_at <= first.created_at && parse(e.data)?.businessSystemId === systemId);
  const partial = rows.some(row => parse(row.binding)?.unit?.metadata?.productionUnit);
  if (!declared && !partial && !update) return; // No historical evidence of a production declaration.
  const review = { staged: undefined, status: "needs_review" as const, runId: first.run_id, runStatus: first.run_status,
    unitRunIds: rows.map(row => row.id), emptyOutputs: rows.filter(row => row.status === "completed" && !parse(row.outputs)?.length).map(row => row.id) };
  if (["completed", "cancelled"].includes(first.run_status) || rows.some(row => ["completed", "cancelled"].includes(row.status))) {
    return { ...review, reason: "historical-receipts-unverified" };
  }
  try {
    const arch = parseBusinessArchitecture(declared, systemId, { allowLegacy: true });
    // Setup commits the revision event and snapshot in the same transaction.
    // Unlinked historical updates still require strictly older evidence.
    if (!release || !arch || !first.edges || update && update.created_at >= release.published_at
      && parse(update.data)?.graphReleaseId !== release.id) {
      return { ...review, reason: "original-architecture-unproven" };
    }
    const projection = architectureGraph(arch);
    const edges = projection.edges.map(({ source, target }) => ({ source, target }));
    if (canonicalJson(parse(first.edges)) !== canonicalJson(edges)
      || canonicalJson(projection.nodes.map(node => node.id).sort()) !== canonicalJson(rows.map(row => row.unit_id).sort())
      || canonicalJson({ nodes: graph.nodes, edges: graph.edges }) !== canonicalJson(parse(JSON.stringify(projection)))) {
      return { ...review, reason: "frozen-graph-mismatch" };
    }
    // Validate the immutable roles from the projection. Live unit metadata may already describe a different stage.
    const identities = arch.units.flatMap(unit => [
      { kind: "operator" as const, id: unit.primaryOperatorId, businessSystemId: systemId },
      { kind: "machine" as const, id: unit.primaryMachineId, businessSystemId: systemId },
    ]);
    if (validateBusinessArchitecture(arch, identities).errors.length) return { ...review, reason: "invalid-historical-architecture" };
    const staged = rows.map(row => {
      const captured = parse(row.binding)?.unit?.metadata?.productionUnit;
      if (captured && canonicalJson(captured) !== canonicalJson(parse(JSON.stringify(arch.units.find(unit => unit.primaryOperatorId === row.unit_id))))) {
        throw new Error("historical-unit-mismatch");
      }
      const inputs: string[] = JSON.parse(row.inputs);
      const contract = freezeProduction(arch, inputs.map(ref => ({ ref }))).get(row.unit_id)!;
      const bound = externalInputs(contract);
      if (inputs.some(ref => !bound.includes(ref) && !arch.systemInputs.some(p => ref.startsWith(p.portId + "=")))
        || row.status === "running" && (contract.incoming.length || canonicalJson(inputs) !== canonicalJson(bound))) throw new Error();
      return { id: row.id, contract: JSON.stringify(contract) };
    });
    return { ...review, reason: "recoverable", staged };
  } catch { return { ...review, reason: "incomplete-frozen-evidence" }; }
}

/** Diagnostic only. Never emit input values, snapshot bodies, secrets or host paths. */
export async function inspectDeliveryHistory(store: SqliteStore | AsyncBusinessStore, systemId: string) {
  const rows = await store.db.query<HistoricalUnit>(historicalUnits("getUnitExecution" in store, true)).all(systemId);
  const published = await store.db.query<Release>(releases + " AND business_system_id=?").all(systemId);
  const changes = await store.db.query<Update>(updates).all();
  return [...groups(rows)].flatMap(group => {
    const result = inspect(group, published, changes);
    if (!result) return [];
    const { staged: _private, ...summary } = result;
    return [summary];
  });
}

export function restoreDeliveryHistory(db: StateDatabase) {
  db.transaction(() => {
    const rows = db.query<HistoricalUnit>(historicalUnits(false)).all();
    if (!rows.length) return;
    const published = db.query<Release>(releases).all(), changes = db.query<Update>(updates).all();
    for (const group of groups(rows)) {
      for (const item of inspect(group, published, changes)?.staged ?? []) db.query(restore).run(item.contract, item.id);
    }
  }).immediate();
}

export async function restoreAsyncDeliveryHistory(db: AsyncStateDatabase) {
  // Most upgrades have no recoverable execution. Do not start a transaction for an empty scan.
  if (!await db.query(historicalUnits(true) + " LIMIT 1").get()) return;
  await db.transaction(async tx => {
    const rows = await tx.query<HistoricalUnit>(historicalUnits(true)).all();
    if (!rows.length) return;
    const published = await tx.query<Release>(releases).all(), changes = await tx.query<Update>(updates).all();
    for (const group of groups(rows)) {
      for (const item of inspect(group, published, changes)?.staged ?? []) await tx.query(restore).run(item.contract, item.id);
    }
  });
}
