import type { SqliteStore } from "./db";
import type { AsyncBusinessStore } from "./async-db";
import type { AsyncStateDatabase, StateDatabase } from "./state-database";
import { jsonField, purgeAsyncBusinessRows, purgeBusinessRows } from "./business-purge";
import type { SecretProvider } from "./providers";
import type { Event } from "./models";
import { recoverableOperatorFaultParams, recoverableOperatorFaults } from "./operator-faults";
import { ownedProjectSecretRef } from "./project-secret-update";
import { deletionPhrase, locales } from "../../shared/locales";
import { insertIgnore, upsert, type SqlDialect } from "./sql";

export const businessRecycleSchema = `
  CREATE TABLE IF NOT EXISTS business_recycle_bin (
    business_system_id VARCHAR(192) PRIMARY KEY, previous_status VARCHAR(16) NOT NULL,
    deletion_scope VARCHAR(32) NOT NULL, project_count INTEGER NOT NULL,
    deleted_at VARCHAR(32) NOT NULL, expires_at VARCHAR(32) NOT NULL
  );
  CREATE INDEX IF NOT EXISTS business_recycle_expiry ON business_recycle_bin(expires_at);
  CREATE TABLE IF NOT EXISTS business_recycle_projects (
    business_system_id VARCHAR(192) NOT NULL, project_id VARCHAR(192) NOT NULL,
    PRIMARY KEY (business_system_id,project_id)
  );
  CREATE TABLE IF NOT EXISTS business_recycle_secrets (vault_ref VARCHAR(128) PRIMARY KEY);
  CREATE TABLE IF NOT EXISTS business_recycle_stops (
    run_id VARCHAR(192) PRIMARY KEY, stop_id VARCHAR(192) NOT NULL
  );
  CREATE TABLE IF NOT EXISTS business_recycle_claims (
    run_id VARCHAR(192) NOT NULL, session_id VARCHAR(192) NOT NULL,
    PRIMARY KEY (run_id,session_id)
  );
  CREATE TABLE IF NOT EXISTS business_recycle_purge_lock (id VARCHAR(16) PRIMARY KEY, lock_value INTEGER NOT NULL);
`;

const retentionMs = 24 * 60 * 60 * 1000;
const listEntries = `SELECT b.*, s.name FROM business_recycle_bin b
  JOIN business_systems s ON s.id=b.business_system_id WHERE b.expires_at>?
  ORDER BY b.deleted_at DESC, b.business_system_id`;
const findEntry = "SELECT * FROM business_recycle_bin WHERE business_system_id=?";
const findExpired = "SELECT business_system_id FROM business_recycle_bin WHERE expires_at<=? ORDER BY expires_at,business_system_id";
const removeEntry = "DELETE FROM business_recycle_bin WHERE business_system_id=?";
const lockSystem = "UPDATE business_systems SET updated_at=updated_at WHERE id=?";
const findSystem = "SELECT name,status FROM business_systems WHERE id=?";
const pendingRuns = `SELECT id FROM business_runs WHERE business_system_id=? AND (
  status IN ('queued','running','paused') OR (status='failed' AND (
    EXISTS (SELECT 1 FROM unit_runs u WHERE u.run_id=business_runs.id AND u.status IN ('queued','running','paused','waiting_resources'))
    OR EXISTS (SELECT 1 FROM operator_faults f JOIN unit_runs u ON u.id=f.unit_run_id
      WHERE u.run_id=business_runs.id AND f.status IN ('open','waiting_human'))
    OR EXISTS (${recoverableOperatorFaults} AND unit.run_id=business_runs.id)
  ))) ORDER BY id`;
const resetUnits = "UPDATE business_units SET status='ready',updated_at=? WHERE business_system_id=? AND status='running'";
const cancelIngress = `UPDATE ingress_requests SET status='cancelled',updated_at=? WHERE business_system_id=?
  AND status IN ('received','authenticated','materializing','queued','running')`;
const cancelUnboundIngress = cancelIngress + " AND run_id IS NULL";
const cancelRunIngress = cancelIngress + " AND run_id=?";
const archiveSystem = "UPDATE business_systems SET status='archived',updated_at=? WHERE id=?";
const restoreSystem = "UPDATE business_systems SET status=?,updated_at=? WHERE id=?";
// Another branch may have finished while this completed source was invisible.
// Only re-evaluate joins, never replace a claimed join or a request for user input.
const recheckRestoredJoins = `UPDATE factory_run_continuations SET status='pending',reason=NULL
  WHERE status='waiting_join' AND source_run_id IN (
    SELECT id FROM business_runs WHERE business_system_id=? AND status='completed')`;
const insertEntry = `INSERT INTO business_recycle_bin
  (business_system_id,previous_status,deletion_scope,project_count,deleted_at,expires_at) VALUES (?,?,?,?,?,?)`;
const projectCount = "SELECT COUNT(*) AS total FROM projects WHERE business_system_id=?";
const rememberProjects = `INSERT INTO business_recycle_projects(business_system_id,project_id)
  SELECT business_system_id,id FROM projects WHERE business_system_id=?`;
const detachProjects = "UPDATE projects SET business_system_id=NULL WHERE business_system_id=?";
const reattachProjects = `UPDATE projects SET business_system_id=? WHERE business_system_id IS NULL
  AND id IN (SELECT project_id FROM business_recycle_projects WHERE business_system_id=?)`;
const forgetProjects = "DELETE FROM business_recycle_projects WHERE business_system_id=?";

// Use the original message scope even when ordinary project reads hide the owner.
function recycledMessages(dialect: SqlDialect | undefined, oneSystem: boolean) {
  const system = jsonField(dialect, "business_system_id");
  const project = jsonField(dialect, "project_id");
  return `SELECT message.id FROM business_talk_messages message JOIN business_recycle_bin bin
    ON (${system}=bin.business_system_id OR (bin.deletion_scope='unit_and_projects' AND ${system} IS NULL
      AND ${project} IN (SELECT id FROM projects WHERE business_system_id=bin.business_system_id)))
    WHERE message.id=foreman_outbox.message_id${oneSystem ? " AND bin.business_system_id=?" : ""}`;
}

export function availableForemanTurn(dialect: SqlDialect | undefined) {
  return `NOT EXISTS (${recycledMessages(dialect, false)})`;
}

type RecycledTurn = { id: string; status: "queued" | "claimed" | "paused"; claim_token: string | null };
function recycledTurns(dialect: SqlDialect | undefined) {
  return `SELECT id,status,claim_token FROM foreman_outbox WHERE status IN ('queued','claimed','paused')
    AND EXISTS (${recycledMessages(dialect, true)}) ORDER BY id`;
}

type BinRow = {
  business_system_id: string;
  previous_status: string;
  deletion_scope: string;
  project_count: number;
  deleted_at: string;
  expires_at: string;
};

function entryView(row: BinRow & { name: string }) {
  return {
    id: row.business_system_id, name: row.name, scope: row.deletion_scope, projectCount: Number(row.project_count),
    deletedAt: row.deleted_at, expiresAt: row.expires_at,
  };
}

export async function recycleBin(store: SqliteStore | AsyncBusinessStore, allowed: (id: string) => boolean) {
  const serverTime = store.timestamp();
  const rows = await store.db.query<BinRow & { name: string }>(listEntries).all(serverTime);
  return { items: rows.filter(row => allowed(row.business_system_id)).map(entryView), serverTime };
}

export async function isRecycled(db: StateDatabase | AsyncStateDatabase, id: string) {
  return Boolean(await db.query(findEntry).get(id));
}

type Mutation = { id: string; restore: boolean; confirmation?: unknown; scope?: unknown };
type SystemRow = { name: string; status: string };
type Change = {
  type: "business-system.deleted" | "business-system.restored";
  statements: [string, ...(string | number)[]][];
  data: { id: string; businessSystemId: string; scope: string; projectCount: number; expiresAt?: string };
};
type Failure = { code: string; status: number };
type Stop = { run_id: string; stop_id?: string };
type Result = Failure | { data: Change["data"]; stops: Stop[]; turnIds: string[]; event: Event };

// Both repositories use the same validation and ordered writes inside their
// respective transactions. Read the name and the clock only after taking the lock.
function planChange(action: Mutation, row: SystemRow | null, entry: BinRow | null, count: number, at: string): Change | Failure {
  const { id, restore, scope, confirmation } = action;
  if (!row || (restore ? !entry : entry)) return { code: "RECYCLE_NOT_FOUND", status: 404 };
  const statements: Change["statements"] = [];
  if (entry) {
    if (entry.expires_at <= at) return { code: "RECYCLE_EXPIRED", status: 410 };
    if (entry.deletion_scope === "unit_only") statements.push([reattachProjects, id, id], [forgetProjects, id]);
    statements.push([restoreSystem, entry.previous_status, at, id], [removeEntry, id], [recheckRestoredJoins, id]);
    return { type: "business-system.restored", statements,
      data: { id, businessSystemId: id, scope: entry.deletion_scope, projectCount: Number(entry.project_count) } };
  }
  if (!locales.some(locale => confirmation === deletionPhrase(locale, row.name))) {
    return { code: "RECYCLE_CONFIRMATION_INVALID", status: 400 };
  }
  if (scope !== "unit_only" && scope !== "unit_and_projects") return { code: "RECYCLE_SCOPE_INVALID", status: 400 };
  const expiresAt = new Date(Date.parse(at) + retentionMs).toISOString();
  statements.push([resetUnits, at, id], [cancelUnboundIngress, at, id],
    [insertEntry, id, row.status, scope, count, at, expiresAt], [archiveSystem, at, id]);
  if (scope === "unit_only") statements.push([rememberProjects, id], [detachProjects, id]);
  return { type: "business-system.deleted", statements,
    data: { id, businessSystemId: id, scope, projectCount: count, expiresAt } };
}

function applyChange(store: SqliteStore, action: Mutation): Result {
  const { db } = store;
  const { id } = action;
  return db.transaction(() => {
    const change = planChange(action, db.query<SystemRow>(findSystem).get(id), db.query<BinRow>(findEntry).get(id),
      Number(db.query<{ total: number }>(projectCount).get(id)?.total), store.timestamp());
    if ("code" in change) return change;
    const stops: Stop[] = [];
    if (!action.restore) {
      for (const run of db.query<{ id: string }>(pendingRuns).all(id, ...recoverableOperatorFaultParams)) {
        if (store.cancelBusinessRun(run.id)?.status !== "cancelled") continue;
        db.query(cancelRunIngress).run(store.timestamp(), id, run.id);
        stops.push({ run_id: run.id });
      }
      for (const [sql, ...params] of change.statements) db.query(sql).run(...params);
    }
    // Check again before restore to retire delayed messages queued during retention.
    const turns = db.query<RecycledTurn>(recycledTurns(db.dialect)).all(id);
    for (const turn of turns) store.cancelForemanTurn(turn.id, turn.status, turn.claim_token ?? undefined);
    if (action.restore) for (const [sql, ...params] of change.statements) db.query(sql).run(...params);
    return { data: change.data, stops, turnIds: turns.map(turn => turn.id), event: store.appendEvent(change.type, change.data) };
  }).immediate();
}

function applyAsyncChange(store: AsyncBusinessStore, action: Mutation, trackClaims: boolean): Promise<Result> {
  const { id } = action;
  return store.transaction(async db => {
    await db.query(lockSystem).run(id);
    const change = planChange(action, await db.query<SystemRow>(findSystem).get(id), await db.query<BinRow>(findEntry).get(id),
      Number((await db.query<{ total: number }>(projectCount).get(id))?.total), store.timestamp());
    if ("code" in change) return change;
    const stops: Stop[] = [];
    if (!action.restore) {
      for (const run of await db.query<{ id: string }>(pendingRuns).all(id, ...recoverableOperatorFaultParams)) {
        if (!await store.cancelBusinessRunIn(db, run.id, trackClaims)) continue;
        await db.query(cancelRunIngress).run(store.timestamp(), id, run.id);
        const stop = { run_id: run.id, stop_id: store.uuid() };
        await db.query(upsert(db.dialect ?? "sqlite", "business_recycle_stops", ["run_id", "stop_id"], ["run_id"], ["stop_id"]))
          .run(stop.run_id, stop.stop_id);
        stops.push(stop);
      }
      for (const [sql, ...params] of change.statements) await db.query(sql).run(...params);
    }
    const turns = await db.query<RecycledTurn>(recycledTurns(db.dialect)).all(id);
    for (const turn of turns) await store.cancelForemanMessageWith(db, turn.id);
    if (action.restore) for (const [sql, ...params] of change.statements) await db.query(sql).run(...params);
    return { data: change.data, stops, turnIds: turns.map(turn => turn.id), event: await store.appendRecycleEvent(db, change.type, change.data) };
  });
}

type RecycleContext = {
  store: SqliteStore | AsyncBusinessStore;
  response: (body: unknown, status?: number) => Response;
  canManage: boolean;
  allowed: (id: string) => boolean;
  notify?: (event: Event) => void;
  resumeSource?: (runId: string) => void | Promise<void>;
  stopRun: (id: string) => Promise<void>;
  trackClaims?: boolean;
  stopTurn: (id: string) => Promise<void> | void;
  reconcile: () => Promise<unknown>;
};

export async function handleRecycleRequest(request: Request, path: string, context: RecycleContext) {
  const { store, response, canManage, allowed } = context;
  if ((path === "/api/v1/recycle-bin" || path === "/api/async/recycle-bin") && request.method === "GET") {
    if (!canManage) return response({ code: "FORBIDDEN_ROLE" }, 403);
    return response(await recycleBin(store, allowed));
  }
  const match = /^\/api\/(?:v1|async)\/business-systems\/([^/]+)(\/.*)?$/.exec(path);
  if (!match) return;
  let id: string;
  try { id = decodeURIComponent(match[1]); } catch { return response({ code: "RECYCLE_NOT_FOUND" }, 404); }
  const restore = match[2] === "/restore" && request.method === "POST";
  if (!restore && (match[2] || request.method !== "DELETE")) {
    if (await isRecycled(store.db, id)) return response({ code: "RECYCLE_NOT_FOUND" }, 404);
    return;
  }
  if (!canManage) return response({ code: "FORBIDDEN_ROLE" }, 403);
  if (!allowed(id)) return response({ code: "FORBIDDEN_SCOPE" }, 403);
  const input = restore ? undefined : await request.json().catch(() => undefined);
  const action = { id, restore, scope: input?.scope, confirmation: input?.confirmation };
  const result = "cancelBusinessRunIn" in store ? await applyAsyncChange(store, action, context.trackClaims ?? false) : applyChange(store, action);
  if ("code" in result) return response({ code: result.code }, result.status);
  context.notify?.(result.event);
  if (restore && context.resumeSource) {
    const pending = await store.db.query<{ source_run_id: string }>(`SELECT DISTINCT c.source_run_id FROM factory_run_continuations c
      JOIN business_runs r ON r.id=c.source_run_id WHERE r.business_system_id=? AND r.status='completed' AND c.status='pending'`).all(id);
    await Promise.allSettled(pending.map(({ source_run_id }) => context.resumeSource!(source_run_id)));
  }
  // No worker is interrupted on a validation failure or a transaction rollback.
  const [stopped] = await Promise.all([
    Promise.allSettled(result.stops.map(stop => stopRecycledRun(store, stop, context.stopRun))),
    Promise.allSettled(result.turnIds.map(async id => context.stopTurn(id))),
  ]);
  await context.reconcile().catch(() => undefined);
  const stoppedRuns = stopped.filter(r => r.status === "fulfilled" && r.value).length;
  return response({ ...result.data, stoppedRuns,
    ...(stoppedRuns < result.stops.length ? { warning: "RECYCLE_STOP_PENDING" } : {}) });
}

// A slow shutdown must neither block the API indefinitely nor start duplicate
// local cancellations when periodic recovery observes the same durable request.
const stopping = new WeakMap<AsyncBusinessStore, Map<string, Promise<boolean>>>();
async function stopRecycledRun(store: SqliteStore | AsyncBusinessStore, stop: Stop, cancel: RecycleContext["stopRun"]) {
  if (!("cancelBusinessRunIn" in store) || !stop.stop_id) {
    return requestStop(stop.run_id, cancel);
  }
  const token = stop.stop_id;
  const pending = stopping.get(store) ?? new Map<string, Promise<boolean>>();
  stopping.set(store, pending);
  let work = pending.get(token);
  if (!work) {
    work = confirmStop(store, stop.run_id, token, cancel).finally(() => pending.delete(token));
    pending.set(token, work);
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([work, new Promise<boolean>(resolve => { timer = setTimeout(() => resolve(false), 2_000); })]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function requestStop(id: string, cancel: RecycleContext["stopRun"], current?: () => Promise<unknown>) {
  if (current && !await current()) return false;
  try { await cancel(id); }
  catch {
    if (current && !await current()) return false;
    await cancel(id);
  }
  return true;
}

async function confirmStop(store: AsyncBusinessStore, id: string, token: string, cancel: RecycleContext["stopRun"]) {
  const current = () => store.db.query(`SELECT 1 FROM business_recycle_stops s JOIN business_runs r ON r.id=s.run_id
    WHERE s.run_id=? AND s.stop_id=? AND r.status='cancelled'`).get(id, token);
  if (!await requestStop(id, cancel, current)) return false;
  // A different replica may still own the process. Only its finalizer can acknowledge it.
  if (await store.db.query("SELECT 1 FROM business_recycle_claims WHERE run_id=?").get(id)) return false;
  await store.db.query("DELETE FROM business_recycle_stops WHERE run_id=? AND stop_id=?").run(id, token);
  return true;
}

export async function recoverRecycleStops(store: AsyncBusinessStore, cancel: RecycleContext["stopRun"]) {
  const stops = await store.db.query<Stop>("SELECT run_id,stop_id FROM business_recycle_stops").all();
  await Promise.allSettled(stops.map(stop => stopRecycledRun(store, stop, cancel)));
}

const secretRefs = `SELECT DISTINCT r.vault_ref FROM secret_requests r
  JOIN projects p ON r.project_id=p.id WHERE p.business_system_id=?`;

function queueSecret(db: StateDatabase | AsyncStateDatabase) {
  return insertIgnore(db.dialect ?? "sqlite", "business_recycle_secrets", ["vault_ref"], ["vault_ref"], ["?"]);
}

// The SQL transaction owns the deletion. Vault work is retryable across restarts
// and runs only after commit, never on the restore path.
async function drainSecretQueue(store: SqliteStore | AsyncBusinessStore, vault: SecretProvider) {
  const rows = await store.db.query<{ vault_ref: string }>("SELECT vault_ref FROM business_recycle_secrets").all();
  for (const { vault_ref: ref } of rows) {
    // OpenBao paths can alias caller-managed keys. An opaque reference alone
    // does not grant ownership of the external value.
    if (vault.kind === "local" && ownedProjectSecretRef(ref) && !await store.hasProjectSecretReference(ref)
      && !await store.db.query("SELECT 1 FROM ingress_routes WHERE secret_ref=? UNION ALL SELECT 1 FROM delivery_webhooks WHERE secret_ref=?").get(ref, ref)) {
      try { await vault.delete(ref); }
      catch { continue; }
    }
    await store.db.query("DELETE FROM business_recycle_secrets WHERE vault_ref=?").run(ref);
  }
}

export function purgeExpiredBusinessSystems(store: SqliteStore, vault: SecretProvider) {
  const { db } = store;
  const expired = db.query<Pick<BinRow, "business_system_id">>(findExpired).all(store.timestamp());
  for (const { business_system_id: id } of expired) {
    db.transaction(() => {
      const entry = db.query<BinRow>(findEntry).get(id);
      if (!entry || entry.expires_at > store.timestamp()) return;
      for (const { vault_ref: ref } of db.query<{ vault_ref: string }>(secretRefs).all(id)) {
        if (ownedProjectSecretRef(ref)) db.query(queueSecret(db)).run(ref);
      }
      if (entry.deletion_scope === "unit_only") db.query(detachProjects).run(id);
      purgeBusinessRows(db, id);
      db.query(forgetProjects).run(id);
      db.query(removeEntry).run(id);
      store.appendEvent("business-system.purged", { businessSystemId: id });
    }).immediate();
  }
  return drainSecretQueue(store, vault);
}

export async function purgeExpiredAsyncBusinessSystems(store: AsyncBusinessStore, vault: SecretProvider) {
  const expired = await store.db.query<Pick<BinRow, "business_system_id">>(findExpired).all(store.timestamp());
  for (const { business_system_id: id } of expired) {
    await store.transaction(async db => {
      // Take the shared write lock before reading the expiry entry. Purges of
      // different units can share run inputs and published skill versions.
      await db.query(upsert(db.dialect ?? "sqlite", "business_recycle_purge_lock", ["id", "lock_value"], ["id"], ["lock_value"])).run("expiry", 1);
      await db.query(lockSystem).run(id);
      const entry = await db.query<BinRow>(findEntry).get(id);
      if (!entry || entry.expires_at > store.timestamp()) return;
      for (const { vault_ref: ref } of await db.query<{ vault_ref: string }>(secretRefs).all(id)) {
        if (ownedProjectSecretRef(ref)) await db.query(queueSecret(db)).run(ref);
      }
      if (entry.deletion_scope === "unit_only") await db.query(detachProjects).run(id);
      await purgeAsyncBusinessRows(db, id);
      await db.query(forgetProjects).run(id);
      await db.query(removeEntry).run(id);
      await store.appendRecycleEvent(db, "business-system.purged", { businessSystemId: id });
    });
  }
  await drainSecretQueue(store, vault);
}
