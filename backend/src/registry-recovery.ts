import { hasTable } from "./legacy/schema";
import { asyncTableColumns, type AsyncStateDatabase, type StateDatabase } from "./state-database";

export type RegistryRecovery = { pending: boolean; acceptedAt?: number };
type Restore = {restore_generation: number|string|bigint; accepted_at: string|null; accepted_by: string|null};
const table = "objective_restore_state";
const current = "SELECT restore_generation,accepted_at,accepted_by FROM objective_restore_state WHERE singleton=1";

function recovery(row: Restore|null): RegistryRecovery {
  if (!row) return { pending: false };
  const generation = Number(row.restore_generation);
  const acceptedAt = Date.parse(row.accepted_at ?? "");
  if (!Number.isSafeInteger(generation) || generation < 1 || !row.accepted_by?.trim() || !Number.isFinite(acceptedAt)) {
    return { pending: true };
  }
  return { pending: false, acceptedAt };
}

export function syncRegistryRecovery(db: StateDatabase): RegistryRecovery {
  return recovery(hasTable(db, table) ? db.query<Restore>(current).get() : null);
}

export async function registryRecovery(db: AsyncStateDatabase): Promise<RegistryRecovery> {
  return recovery((await asyncTableColumns(db, table)).size ? await db.query<Restore>(current).get() : null);
}

/** Skip every missed interval through acceptance. Preserve the phase of the
 * last actual fire without inserting synthetic runs or moving its cursor. */
export function registryCronDue(previous: string|undefined, intervalMs: number, now: number, acceptedAt?: number): boolean {
  if (!Number.isFinite(intervalMs) || intervalMs <= 0 || !Number.isFinite(now)) return false;
  if (previous === undefined) return acceptedAt === undefined || now >= acceptedAt + intervalMs;
  const last = Date.parse(previous);
  if (!Number.isFinite(last)) return false;
  const steps = acceptedAt === undefined ? 1 : Math.max(1, Math.floor((acceptedAt - last) / intervalMs) + 1);
  return now >= last + steps * intervalMs;
}
