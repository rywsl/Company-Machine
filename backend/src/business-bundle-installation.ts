import type { AsyncBusinessStore } from "./async-db";
import type { BusinessSystem } from "./models";
import type { AsyncStateDatabase } from "./state-database";
import { insertIgnore } from "./sql";

type State = "needs_acceptance" | "accepted" | "rolled_back";
type Installation = { installationId: string; ids: string[]; state: State };
type Row = { member_ids: string; state: State };
export type AcceptanceCommit = (db: AsyncStateDatabase) => Promise<Record<string, unknown>>;

export function packageProjection(system: BusinessSystem): { portability?: { state: string }; bundleInstallationId?: string } {
  const { portability, bundleInstallationId } = system.metadata;
  const state = (portability as { state?: string } | undefined)?.state;
  return state ? { portability: { state }, ...(typeof bundleInstallationId === "string" && { bundleInstallationId }) } : {};
}

export function registerBundleInstallation(db: AsyncStateDatabase, id: string, members: readonly { id: string }[], at: string, state: State = "needs_acceptance") {
  return db.query(insertIgnore(db.dialect ?? "sqlite", "archive_bundle_installations",
    ["installation_id", "member_ids", "state", "updated_at"], ["installation_id"]))
    .run(id, JSON.stringify(members.map(item => item.id).sort()), state, at);
}

const selectInstallation = "SELECT member_ids,state FROM archive_bundle_installations WHERE installation_id=?";

/** Older installations have an immutable receipt, or only per-member metadata on pre-receipt databases. */
export async function bundleInstallation(store: AsyncBusinessStore, installationId: string, systems?: BusinessSystem[]): Promise<Installation> {
  let row = await store.db.query<Row>(selectInstallation).get(installationId);
  if (!row) {
    const members = systems ?? (await store.listBusinessSystems(true)).filter(s => s.metadata.bundleInstallationId === installationId);
    const receipt = await store.db.query<{ result: string }>("SELECT result FROM archive_import_receipts WHERE installation_id=?").get(installationId);
    const original = receipt && JSON.parse(receipt.result);
    const expected = Array.isArray(original) ? original : members;
    if (!members.length || !expected.length) throw new Error("business bundle members changed");
    const state = members.every(s => packageProjection(s).portability?.state === "accepted") ? "accepted"
      : members.every(s => s.status === "archived" && s.metadata.hidden === true) ? "rolled_back" : "needs_acceptance";
    await registerBundleInstallation(store.db, installationId, expected, store.timestamp(), state);
    row = await store.db.query<Row>(selectInstallation).get(installationId);
  }
  if (!row) throw new Error("business bundle installation missing");
  const ids = JSON.parse(row.member_ids) as string[];
  if (systems && JSON.stringify(systems.map(s => s.id).sort()) !== row.member_ids) throw new Error("business bundle members changed");
  return { installationId, ids, state: row.state };
}

/** Lock the installation first, then every member in stable order. Never hold these locks while running a worker. */
async function lockBundle(db: AsyncStateDatabase, installation: Installation) {
  const { installationId, ids } = installation;
  const lock = !db.dialect || db.dialect === "sqlite" ? "" : " FOR UPDATE";
  if (!lock) await db.query("UPDATE archive_bundle_installations SET state=state WHERE installation_id=?").run(installationId);
  const row = await db.query<Row>(selectInstallation + lock).get(installationId);
  if (!row || row.member_ids !== JSON.stringify(ids)) throw new Error("business bundle members changed");
  const members = new Map<string, Record<string, unknown>>();
  for (const id of ids) {
    const member = await db.query<{ metadata: string }>("SELECT metadata FROM business_systems WHERE id=?" + lock).get(id);
    const metadata = member && JSON.parse(member.metadata);
    if (metadata?.bundleInstallationId !== installationId || await db.query("SELECT 1 FROM business_recycle_bin WHERE business_system_id=?").get(id)) {
      throw new Error("business bundle members changed");
    }
    members.set(id, metadata);
  }
  return { members, state: row.state };
}

export async function commitBundleAcceptance(store: AsyncBusinessStore, installation: Installation, commits: ReadonlyMap<string, AcceptanceCommit>) {
  return store.transaction(async db => {
    const { state, members } = await lockBundle(db, installation);
    if (state === "rolled_back") throw new Error("business bundle rolled back");
    const results = new Map<string, Record<string, unknown>>();
    for (const [id, metadata] of members) {
      const current = metadata.portability as Record<string, unknown> | undefined;
      if (current?.state === "accepted") results.set(id, current);
      else {
        const commit = commits.get(id);
        if (!commit || state !== "needs_acceptance") throw new Error("business bundle members changed");
        results.set(id, await commit(db));
      }
    }
    if (state !== "accepted") {
      await db.query("UPDATE archive_bundle_installations SET state='accepted',updated_at=? WHERE installation_id=?")
        .run(store.timestamp(), installation.installationId);
    }
    return results;
  });
}

export async function rollbackBundleInstallation(store: AsyncBusinessStore, installation: Installation, stop: (id: string) => Promise<void>) {
  await store.transaction(async db => {
    const { state, members } = await lockBundle(db, installation);
    if (state === "accepted") throw new Error("business bundle accepted");
    for (const [id, metadata] of members) {
      const runs = await db.query<{ id: string }>("SELECT id FROM business_runs WHERE business_system_id=? AND status NOT IN ('completed','cancelled') ORDER BY id").all(id);
      for (const run of runs) {
        if (await store.cancelBusinessRunIn(db, run.id)) {
          await db.query("INSERT INTO archive_bundle_stops(run_id,installation_id) VALUES (?,?)").run(run.id, installation.installationId);
        }
      }
      await db.query("UPDATE ingress_routes SET enabled=0 WHERE business_system_id=?").run(id);
      await db.query("UPDATE delivery_webhooks SET enabled=0 WHERE business_system_id=?").run(id);
      if ((metadata.portability as { state?: string } | undefined)?.state === "rolled_back") continue;
      await db.query("UPDATE business_systems SET status='archived',metadata=?,updated_at=? WHERE id=?")
        .run(JSON.stringify({ ...metadata, hidden: true, portability: { state: "rolled_back" } }), store.timestamp(), id);
    }
    if (state !== "rolled_back") {
      await db.query("UPDATE archive_bundle_installations SET state='rolled_back',updated_at=? WHERE installation_id=?")
        .run(store.timestamp(), installation.installationId);
      await store.appendEventInTransaction(db, "business.bundle.rolled_back", { installationId: installation.installationId });
    }
  });
  await recoverBundleStops(store, stop, installation.installationId);
}

const stopping = new WeakMap<AsyncBusinessStore, Map<string, Promise<void>>>();

export async function recoverBundleStops(store: AsyncBusinessStore, stop: (id: string) => Promise<void>, installationId?: string) {
  // Worker cancellation can await a callback which itself needs a database transaction.
  const stops = await store.db.query<{ run_id: string }>("SELECT run_id FROM archive_bundle_stops" + (installationId ? " WHERE installation_id=?" : ""))
    .all(...(installationId ? [installationId] : []));
  const active = stopping.get(store) ?? new Map<string, Promise<void>>();
  stopping.set(store, active);
  const results = await Promise.allSettled(stops.map(({ run_id }) => {
    const pending = active.get(run_id);
    if (pending) return pending;
    // Share one bounded wait. A timeout leaves the real cancellation in flight until it settles.
    let timer: ReturnType<typeof setTimeout>;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("bundle stop pending")), 2_000);
    });
    const work = (async () => {
      if (!await store.db.query("SELECT 1 FROM archive_bundle_stops WHERE run_id=?").get(run_id)) return;
      await stop(run_id);
      await store.db.query("DELETE FROM archive_bundle_stops WHERE run_id=?").run(run_id);
    })().finally(() => {
      clearTimeout(timer);
      active.delete(run_id);
    });
    const result = Promise.race([work, timeout]);
    active.set(run_id, result);
    return result;
  }));
  if (results.some(result => result.status === "rejected")) throw new Error("bundle stop pending");
}
