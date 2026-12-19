import type { AsyncStateDatabase } from "./state-database";
import { asyncTableColumns } from "./state-database";
import { FactoryError } from "./legacy/errors";
import { canonicalBytes, digestBytes } from "./legacy/foundation";
import type { FrozenRegistryRow } from "./legacy/snapshot";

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

type Source=NonNullable<Awaited<ReturnType<typeof verifyRegistryRunRoute>>>;
export type RegistryRelease={epoch:string;line:string;mode:"execution"|"validation";treeDigest:string;payloadDigest:string;source?:Source};

/** Keep only immutable facts from the validated snapshot. No material values,
 * machine directories, credentials or executable Registry payloads enter lineage. */
export function registryRelease(pin:unknown,row:Pick<FrozenRegistryRow,"tree_digest"|"payload_digest">,source?:Source):RegistryRelease {
  const {epoch,line,execution}=pin as Record<string,unknown>;
  const digest=/^sha256:[a-f0-9]{64}$/;
  if(typeof epoch!=="string"||typeof line!=="string"||!line.startsWith("Line:")||
    !digest.test(row.tree_digest)||!digest.test(row.payload_digest)||
    epoch!=="e-"+row.tree_digest.slice(7,23)&&epoch!==source?.commit)
    throw new FactoryError("EPOCH_CORRUPT","Registry 版本与冻结的执行快照不符");
  return {epoch,line,mode:execution==="legacy"?"execution":"validation",treeDigest:row.tree_digest,payloadDigest:row.payload_digest,
    ...(source&&{source})};
}

export async function registryRunRelease(db:AsyncStateDatabase,pin:unknown) {
  const source=await verifyRegistryRunRoute(db,pin);
  const binding=pin as Record<string,unknown>|undefined;
  if(!binding||binding.registry_root!=="registry://configured")return;
  const {epoch,line}=binding;
  if(typeof epoch!=="string"||typeof line!=="string")throw staleRegistryRoute();
  const row=await db.query<FrozenRegistryRow&{files:string}>(
    "SELECT r.tree_digest,r.payload,r.payload_digest,f.files FROM registry_snapshots r JOIN async_registry_files f ON f.epoch=r.epoch WHERE r.epoch=?"
  ).get(epoch);
  if(!row)throw new FactoryError("EPOCH_NOT_FOUND","运行依赖的 Registry 快照或文件清单缺失");
  const {restoreRegistrySnapshot}=await import("./legacy/snapshot");
  const snapshot=restoreRegistrySnapshot(epoch,row,digestBytes(canonicalBytes(JSON.parse(row.files))));
  if(!Object.hasOwn(snapshot.docs,line))throw new FactoryError("EPOCH_MISMATCH","执行配方不属于已冻结的 Registry");
  return registryRelease(pin,row,source);
}
