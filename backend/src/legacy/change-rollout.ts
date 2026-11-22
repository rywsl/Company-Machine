import type { Context } from "./context";
import { governanceLimits } from "./change-facts";
import { JobStore } from "./jobs";
import { RunStore } from "./runs";
import { canonicalJson, digestBytes, utcIso } from "./foundation";
import { buildInClause } from "../sql";

interface SafeModeStatus {
  on: boolean;
  level: number;
  since: string | null;
  until: string | null;
}

export class GovernanceSafeMode {
  constructor(private readonly context: Context) {
    context.db.exec(`
      CREATE TABLE IF NOT EXISTS governance_mode (
        id INTEGER PRIMARY KEY CHECK (id=1), level INTEGER NOT NULL, since TEXT, until TEXT, on_flag INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS governance_changeset_events_time ON events(at) WHERE kind='changeset.state';
    `);
  }

  current(): SafeModeStatus {
    const row = this.context.db.query<Omit<SafeModeStatus, "on"> & { on_flag: number }>(
      "SELECT level, since, until, on_flag FROM governance_mode WHERE id=1",
    ).get();
    if (!row) return { on: false, level: 0, since: null, until: null };
    const { on_flag, ...status } = row;
    return { ...status, on: on_flag === 1 };
  }

  evaluate(): SafeModeStatus {
    const { db, clock, ids } = this.context;
    return db.transaction(() => {
      const current = this.current();
      const now = clock.now();
      if (current.on && current.until && Date.parse(current.until) > now.getTime()) return current;
      const limits = governanceLimits();
      const at = utcIso(now);
      const since = utcIso(new Date(now.getTime() - limits.safe_mode_window_s * 1000));
      const rollbacks = db.query<{ data: string }>("SELECT data FROM events WHERE kind='changeset.state' AND at>=? AND at<=?").all(since, at)
        .filter(({ data }) => { try { return JSON.parse(data)?.code === "SLO_ROLLBACK"; } catch { return false; } }).length;
      const auditTable = db.query("SELECT 1 FROM sqlite_master WHERE type='table' AND name='audit_findings'").get();
      const audit = auditTable && db.query("SELECT 1 FROM audit_findings WHERE state='wake' LIMIT 1").get();
      const reason = rollbacks >= limits.safe_mode_rollbacks ? "slo-rollbacks" : audit ? "audit-wake" : null;
      if (!current.on && !reason) return current;
      const next = { ...current, on: reason !== null };
      if (reason) {
        if (!current.on) { next.level++; next.since = at; }
        const cooldown = limits.safe_mode_cooldown_s * 1000 * 2 ** (next.level - 1);
        next.until = utcIso(new Date(Math.min(now.getTime() + cooldown, 8.64e15)));
      }
      if (db.query("SELECT id FROM governance_mode WHERE id=1").get()) {
        db.query("UPDATE governance_mode SET level=?,since=?,until=?,on_flag=? WHERE id=1")
          .run(next.level, next.since, next.until, Number(next.on));
      } else {
        db.query("INSERT INTO governance_mode (id, level, since, until, on_flag) VALUES (1, ?, ?, ?, ?)")
          .run(next.level, next.since, next.until, Number(next.on));
      }
      db.query("INSERT INTO events (id,at,kind,job_id,data) VALUES (?,?,'governance.safe_mode',NULL,?)")
        .run(ids.new("ev"), at, canonicalJson({ ...next, reason }));
      return next;
    }).immediate();
  }
}

interface RolloutMetrics {
  runs: number;
  jobs: number;
  success_rate: number | null;
  gate_reject_rate: number | null;
  cost_per_run_usd: number | null;
}

export function runMetrics(context: Context, epoch: string, since: string): RolloutMetrics {
  const { db, clock, ids } = context;
  new RunStore(db, clock, ids);
  new JobStore(db, clock, ids);
  const samples = db.query<{ id: string; state: string; spent_usd: number | null }>(
    "SELECT id,state,spent_usd FROM runs WHERE epoch=? AND created_at>=? AND state IN ('SUCCEEDED','FAILED','CANCELLED') AND sink_mode='execute'",
  ).all(epoch, since);
  const sampleIds = buildInClause(samples.map(({ id }) => id));
  const linkedJobs = sampleIds.params.length
    ? db.query<{ job_id: string }>(`SELECT DISTINCT job_id FROM run_node_jobs WHERE run_id IN (${sampleIds.sql})`).all(...sampleIds.params)
    : [];
  const jobIds = buildInClause(linkedJobs.map(({ job_id }) => job_id));
  const rejectionRows = jobIds.params.length
    ? [
      ...db.query<{ job_id: string; data: string }>(`SELECT job_id,data FROM job_events WHERE job_id IN (${jobIds.sql}) AND kind='job.state'`).all(...jobIds.params),
      ...db.query<{ job_id: string; data: string }>(`SELECT job_id,data FROM events WHERE job_id IN (${jobIds.sql}) AND kind='job.state'`).all(...jobIds.params),
    ]
    : [];
  const rejected = new Set(rejectionRows.filter(({ data }) => { try { return JSON.parse(data)?.to === "REJECTED"; } catch { return false; } }).map(({ job_id }) => job_id));
  const spent = samples.map(({ spent_usd }) => spent_usd).filter((value): value is number => typeof value === "number" && Number.isFinite(value));
  return {
    runs: samples.length,
    jobs: linkedJobs.length,
    success_rate: samples.length ? samples.filter(({ state }) => state === "SUCCEEDED").length / samples.length : null,
    gate_reject_rate: linkedJobs.length ? rejected.size / linkedJobs.length : null,
    cost_per_run_usd: spent.length ? Number((spent.reduce((sum, value) => sum + value, 0) / spent.length).toFixed(6)) : null,
  };
}

export function sloViolation(metrics: RolloutMetrics, slo: Record<string, unknown>) {
  const { runs: _runs, jobs: _jobs, ...rates } = metrics;
  for (const metric of Object.keys(rates) as Array<keyof typeof rates>) {
    const value = rates[metric];
    const bound = slo[metric];
    if (value === null || typeof bound !== "string") continue;
    const match = /^(>=|<=|>|<)\s*(\d+(?:\.\d+)?)$/.exec(bound);
    if (!match) continue;
    const limit = Number(match[2]);
    const ok = match[1] === ">=" ? value >= limit : match[1] === "<=" ? value <= limit : match[1] === ">" ? value > limit : value < limit;
    if (!ok) return { metric, value, bound };
  }
}

export function canaryBucket(key: string): number {
  return Number.parseInt(digestBytes(new TextEncoder().encode(key)).slice(7, 15), 16) % 100;
}
