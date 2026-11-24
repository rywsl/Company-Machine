import type { Context } from "./context";
import { ConversionStore } from "./conversion-requests";
import { FactoryError } from "./errors";
import { advanceLegacyEventSequence, insertLegacyEvent } from "./event-sequence";
import { canonicalJson, utcIso } from "./foundation";
import { rebuildLineRun } from "./line-runner";
import { RunStore } from "./runs";
import type { Snapshot } from "./snapshot";
import { hasTable } from "./schema";

export function hasLateBlockedRuns(context: Context, epoch: string, changesetId: string): boolean {
  const { db } = context;
  if (!hasTable(db, "conversion_requests") || !hasTable(db, "runs")) return false;
  ensureRecoveryTables(context);
  const checked = new Set(db.query<{ request_id: string }>("SELECT request_id FROM conversion_rebuild_checks WHERE epoch=?").all(epoch).map((row) => row.request_id));
  const rebuilt = new Set(db.query<{ run_id: string }>("SELECT run_id FROM conversion_rebuilds WHERE epoch=?").all(epoch).map((row) => row.run_id));
  const requests = conversionRequests(context);
  const outstanding = new Set(requests.filter((request) => request.status !== "resolved").flatMap((request) => request.blockedRuns));
  const runs = db.query<{ id: string; state: string; epoch: string }>("SELECT id,state,epoch FROM runs WHERE state='FAILED'").all();
  return runs.some((run) => !rebuilt.has(run.id) && requests.some((request) => request.blockedRuns.includes(run.id) &&
    ((request.status === "resolved" && request.changesetId === changesetId && !outstanding.has(run.id)) ||
      (request.status !== "resolved" && run.epoch !== epoch && !checked.has(request.id)))));
}

export function prepareConversionRebuild(context: Context): { conversions: ConversionStore; runs?: RunStore } {
  const { db, clock, ids } = context;
  const conversions = new ConversionStore(context);
  ensureRecoveryTables(context);
  const runs = hasTable(db, "runs") ? new RunStore(db, clock, ids) : undefined;
  return { conversions, runs };
}

export function rebuildResolvedRuns(context: Context, snapshot: Snapshot, changesetId: string, prepared: ReturnType<typeof prepareConversionRebuild>): void {
  const { db, clock, ids } = context;
  const { conversions, runs } = prepared;
  if (!runs) return;
  db.transaction(() => {
    const checked = new Set(db.query<{ request_id: string }>("SELECT request_id FROM conversion_rebuild_checks WHERE epoch=?").all(snapshot.epoch).map((row) => row.request_id));
    const requests = conversionRequests(context);
    const failedRuns = db.query<{ id: string; epoch: string }>("SELECT id,epoch FROM runs WHERE state='FAILED'").all();
    const late = requests.filter((request) => request.status !== "resolved" && !checked.has(request.id) && request.blockedRuns.some((runId) => failedRuns.some((run) => run.id === runId && run.epoch !== snapshot.epoch)));
    if (late.length) {
      conversions.resolveMatching(changesetId, snapshot, new Set(late.map(({ id }) => id)));
      const check = db.query("INSERT INTO conversion_rebuild_checks (request_id, epoch) VALUES (?, ?)");
      for (const { id } of late) check.run(id, snapshot.epoch);
    }
    const rebuilt = new Set(db.query<{ run_id: string }>("SELECT run_id FROM conversion_rebuilds WHERE epoch=?").all(snapshot.epoch).map((row) => row.run_id));
    const outstanding = new Set(requests.filter((request) => request.status !== "resolved").flatMap((request) => request.blockedRuns));
    const blocked = failedRuns.filter((run) => !rebuilt.has(run.id) && !outstanding.has(run.id) && requests.some((request) => request.status === "resolved" && request.changesetId === changesetId && request.blockedRuns.includes(run.id))).map((run) => ({ id: run.id }));
    if (!blocked.length) return;
    const record = db.query("INSERT INTO conversion_rebuilds (run_id, epoch, changeset_id, replacement, error) VALUES (?, ?, ?, ?, ?)");
    const event = (id: string, kind: string, data: Record<string, unknown>) => {
      db.query(advanceLegacyEventSequence).run();
      db.query(insertLegacyEvent).run(ids.new("ev"), utcIso(clock.now()), kind, null, canonicalJson(data), id);
    };
    for (const { id } of blocked) {
      try {
        const rebuilt = rebuildLineRun(context, snapshot, runs, id, { on: "conversion", changeset: changesetId });
        record.run(id, snapshot.epoch, changesetId, rebuilt.id, null);
        event(id, "conversion.rebuilt", { replacement: rebuilt.id, epoch: snapshot.epoch, changeset: changesetId });
      } catch (error) {
        if (!(error instanceof FactoryError)) throw error;
        const failure = { code: error.code, message: error.message, detail: error.detail };
        record.run(id, snapshot.epoch, changesetId, null, canonicalJson(failure));
        event(id, "conversion.rebuild_failed", { epoch: snapshot.epoch, changeset: changesetId, error: failure });
      }
    }
  }).immediate();
}

type ConversionRequestRow = { id: string; status: string; changesetId: string | null; blockedRuns: string[] };

function conversionRequests(context: Context): ConversionRequestRow[] {
  return context.db.query<{ id: string; status: string; changeset_id: string | null; blocked_runs: string }>("SELECT id,status,changeset_id,blocked_runs FROM conversion_requests").all().map((row) => {
    try {
      const blocked = JSON.parse(row.blocked_runs);
      return { id: row.id, status: row.status, changesetId: row.changeset_id, blockedRuns: Array.isArray(blocked) ? blocked.filter((item): item is string => typeof item === "string") : [] };
    } catch { return { id: row.id, status: row.status, changesetId: row.changeset_id, blockedRuns: [] }; }
  });
}

function ensureRecoveryTables({ db }: Context): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS conversion_rebuilds (
      run_id TEXT NOT NULL, epoch TEXT NOT NULL, changeset_id TEXT NOT NULL,
      replacement TEXT, error TEXT, PRIMARY KEY (run_id, epoch)
    );
    CREATE TABLE IF NOT EXISTS conversion_rebuild_checks (
      request_id TEXT NOT NULL, epoch TEXT NOT NULL, PRIMARY KEY (request_id, epoch)
    );
  `);
}
