import type { AsyncStateDatabase } from "./state-database";
import { asyncTableColumns } from "./state-database";
import { FactoryError } from "./legacy/errors";

export type RegistryRunRoute = { active: string | null; candidate: string | null; canaryPercent: number | null };

export async function readRegistryRunRoute(db: AsyncStateDatabase, lock = false): Promise<RegistryRunRoute> {
  if (!(await asyncTableColumns(db, "epoch_pointers")).size) return { active: null, candidate: null, canaryPercent: null };
  if (lock && db.dialect === "sqlite") {
    await db.query('UPDATE epoch_pointers SET "commit"="commit" WHERE name=?').run("active");
  }
  const lockClause = lock && db.dialect !== "sqlite" ? " FOR UPDATE" : "";
  const pointers = db.query<{ commit: string }>('SELECT "commit" FROM epoch_pointers WHERE name=?' + lockClause);
  const active = (await pointers.get("active"))?.commit ?? null;
  const candidate = (await pointers.get("candidate"))?.commit ?? null;
  if (!active || !candidate || !(await asyncTableColumns(db, "changesets")).size) return { active, candidate, canaryPercent: null };
  const row = await db.query<{ document: string }>(
    `SELECT document FROM changesets WHERE "commit"=? AND base_epoch=? AND state='canary'` + lockClause,
  ).get(candidate, active);
  let percent: unknown;
  try { percent = row && JSON.parse(row.document).spec?.rollout?.canary?.percent; }
  catch { return { active, candidate, canaryPercent: null }; }
  return {
    active, candidate,
    canaryPercent: typeof percent === "number" && Number.isInteger(percent) && percent >= 1 && percent <= 100 ? percent : null,
  };
}

export async function verifyRegistryRunRoute(db: AsyncStateDatabase, pin: unknown) {
  if (!pin || typeof pin !== "object" || !("registry_route" in pin)) return;
  const binding = pin as { epoch?: unknown; registry_route?: Partial<RegistryRunRoute>&{selectedCommit?:unknown} };
  if (!binding.registry_route || !binding.registry_route.active) throw staleRegistryRoute();
  const current = await readRegistryRunRoute(db, true);
  const expected = binding.registry_route;
  const selected=expected.selectedCommit??binding.epoch;
  if (current.active !== expected.active || current.candidate !== expected.candidate || current.canaryPercent !== expected.canaryPercent
      || typeof selected!=="string" || typeof binding.epoch!=="string"
      || (selected !== current.active && (current.canaryPercent === null || selected !== current.candidate))) {
    throw staleRegistryRoute();
  }
  if(selected!==binding.epoch) {
    const mapped=await db.query("SELECT s.epoch FROM async_registry_sources s JOIN registry_snapshots r ON r.epoch=s.epoch "+
      "AND r.tree_digest=s.tree_digest AND r.payload_digest=s.payload_digest WHERE s.source_oid=? AND s.epoch=?")
      .get(selected,binding.epoch);
    if(!mapped)throw staleRegistryRoute();
  }
  return {commit:selected,channel:selected===current.active?"active" as const:"candidate" as const};
}

function staleRegistryRoute(): FactoryError {
  return new FactoryError("REGISTRY_ROUTE_CHANGED", "Registry 路由已变化，请按当前配置重新开单");
}
