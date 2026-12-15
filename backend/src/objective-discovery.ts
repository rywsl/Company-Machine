import { readAssetFactoryConfig, withActiveAssetSnapshot } from "./asset-cli";
import { FactoryError } from "./legacy/errors";
import { canonicalBytes, canonicalJson, digestBytes, RandomIds, utcIso, type Clock } from "./legacy/foundation";
import type { Snapshot } from "./legacy/snapshot";
import { ObjectiveContractAuthority } from "./objective-authority";
import { ObjectiveBudgetLedger, objectiveWrite } from "./objective-budget";
import { initializeObjectiveRestoreState, readObjectiveRestoreState } from "./objective-grants";
import type { BlobProvider } from "./providers";
import { buildInClause } from "./sql";
import { asyncTableColumns, type AsyncStateDatabase } from "./state-database";

type DueGrant = { id: string; asset_id: string; grant_json: string; standards: string; next_due_at: string; active_cycle: string | null };
type DiscoveryGrant = { agents: string[]; lines: string[]; every_s: number; expires_at: string; max_cycle_s: number;
  extensions?: { policies: string[] } };

export class ObjectiveDiscovery {
  private constructor(private readonly root: string, private readonly db: AsyncStateDatabase, private readonly blob: BlobProvider,
    private readonly clock: Clock, private readonly assets: ObjectiveContractAuthority) {}

  static async open(root: string, db: AsyncStateDatabase, blob: BlobProvider, clock: Clock) {
    await initializeObjectiveRestoreState(db);
    await db.exec(db.dialect === "mysql" ? `CREATE TABLE IF NOT EXISTS objective_cycles (
      id VARCHAR(128) PRIMARY KEY, objective_id VARCHAR(128) NOT NULL, number INTEGER NOT NULL,
      state VARCHAR(32) NOT NULL, plan_asset VARCHAR(128), checks LONGTEXT NOT NULL, evidence LONGTEXT NOT NULL,
      watermark BIGINT NOT NULL, context LONGTEXT NOT NULL, created_at VARCHAR(64) NOT NULL, finished_at VARCHAR(64),
      UNIQUE(objective_id,number)
    )` : `CREATE TABLE IF NOT EXISTS objective_cycles (
      id VARCHAR(128) PRIMARY KEY, objective_id VARCHAR(128) NOT NULL, number INTEGER NOT NULL,
      state VARCHAR(32) NOT NULL, plan_asset VARCHAR(128), checks TEXT NOT NULL, evidence TEXT NOT NULL,
      watermark BIGINT NOT NULL, context TEXT NOT NULL, created_at VARCHAR(64) NOT NULL, finished_at VARCHAR(64),
      UNIQUE(objective_id,number)
    )`);
    await db.exec(`CREATE TABLE IF NOT EXISTS objective_cycle_inboxes (
      cycle_id VARCHAR(128) PRIMARY KEY, inbox_id VARCHAR(128) NOT NULL UNIQUE,
      objective_id VARCHAR(128) NOT NULL, prepared_at VARCHAR(64) NOT NULL
    )`);
    return new ObjectiveDiscovery(root, db, blob, clock, await ObjectiveContractAuthority.open(db, clock));
  }

  async collect(): Promise<string[]> {
    const config = await readAssetFactoryConfig(this.root);
    if (config?.continuity?.enabled !== true) return [];
    const environment = config.assets?.environment;
    if (config.foreman?.mode !== "resident" || !environment || typeof environment !== "object" || Array.isArray(environment) || !Object.keys(environment).length) {
      throw new FactoryError("CONTINUITY_CONFIG_INVALID", "目标发现需启用资产、常驻 Foreman 和 Registry");
    }
    const at = utcIso(this.clock.now());
    const restore = await readObjectiveRestoreState(this.db);
    if (restore && !restore.accepted_at) return [];
    await this.closeExpired(at);
    const due = await this.db.query<DueGrant>(`SELECT id,asset_id,grant_json,standards,next_due_at,active_cycle FROM objectives
      WHERE state='active' AND active_cycle IS NULL AND next_due_at<=? ORDER BY next_due_at,id LIMIT 20`).all(at);
    if (!due.length) return [];
    return withActiveAssetSnapshot(this.db, this.blob, this.root, async (snapshot) => {
      const opened: string[] = [];
      for (const target of due) {
        const id = await this.openCycle(target, snapshot, at);
        if (id) opened.push(id);
      }
      return opened;
    });
  }

  private async openCycle(target: DueGrant, snapshot: Snapshot, at: string): Promise<string | undefined> {
    return this.db.transaction(async (db) => {
      await db.query('UPDATE epoch_pointers SET "commit"="commit" WHERE name=?').run("active");
      const restore = await readObjectiveRestoreState(db, true);
      if (restore && !restore.accepted_at) return;
      const active = await db.query<{ epoch: string }>('SELECT "commit" AS epoch FROM epoch_pointers WHERE name=?').get("active");
      if (active?.epoch !== snapshot.epoch) return;
      await db.query("UPDATE objectives SET state=state WHERE id=?").run(target.id);
      const live = await db.query<DueGrant>(`SELECT id,asset_id,grant_json,standards,next_due_at,active_cycle FROM objectives
        WHERE id=? AND state='active' AND active_cycle IS NULL AND next_due_at<=?`).get(target.id, at);
      if (!live) return;
      const grant = JSON.parse(live.grant_json) as DiscoveryGrant;
      if (grant.expires_at <= at) {
        await db.query("UPDATE objectives SET state='expired',reason='authorization_expired',updated_at=? WHERE id=?").run(at, live.id);
        return;
      }
      const { document } = await this.assets.getObjective(live.asset_id, db);
      let standards: string;
      try {
        const { standards_digest: contract } = await this.assets.requireAuthorized(document.data.contract, snapshot, db);
        const policies = Object.fromEntries((grant.extensions?.policies ?? []).map((key) => [key, digestBytes(canonicalBytes(snapshot.doc(key)))]));
        standards = canonicalJson({ contract, policies });
      } catch (error) {
        if (!(error instanceof FactoryError) || !["ASSET_CONTEXT_STALE", "ASSET_NOT_AUTHORIZED", "SPEC_NOT_FOUND"].includes(error.code)) throw error;
        standards = "";
      }
      const activeAgents = new Set(snapshot.keys("Agent").map((key) => snapshot.doc(key).metadata.name));
      const accessible = grant.agents.every((name) => activeAgents.has(name)) && grant.lines.every((line) => Object.hasOwn(snapshot.docs, line));
      if (standards !== live.standards || !accessible) {
        await db.query("UPDATE objectives SET state='paused',reason='standards_stale',updated_at=? WHERE id=?").run(at, live.id);
        return;
      }
      const lines = buildInClause(grant.lines);
      const samples = await db.query<{ id: string | null; line: string | null; epoch: string | null; state: string | null; outputs: string | null; watermark: number }>(`WITH sample AS (
        SELECT id,line,epoch,state,outputs,updated_at FROM runs
        WHERE line IN (${lines.sql}) AND state IN ('SUCCEEDED','FAILED','CANCELLED') AND sink_mode<>'dry-run'
        ORDER BY updated_at DESC,id LIMIT 25
      ) SELECT sample.id,sample.line,sample.epoch,sample.state,sample.outputs,event_watermark.watermark FROM
        (SELECT COALESCE(MAX(seq),0) AS watermark FROM events) AS event_watermark LEFT JOIN sample ON 1=1
        ORDER BY sample.updated_at DESC,sample.id`).all(...lines.params);
      const watermark = Number(samples[0]?.watermark ?? 0);
      const recent = samples.filter(({ id }) => id !== null).map(({ id, line, epoch, state }) => ({ id, line, epoch, state }));
      const { value: prior = 0 } = await db.query<{ value: number }>("SELECT COALESCE(MAX(number),0) AS value FROM objective_cycles WHERE objective_id=?").get(live.id) ?? {};
      const id = new RandomIds().new("oc");
      const observation = {
        key: "objective/" + id + "/observation", kind: "evidence", summary: "目标发现时的授权产线运行记录", scope: { subject: "factory" },
        beans: [], requires: [live.asset_id], evidence: recent.map(({ id }) => ({ kind: "run", id })).sort((a, b) => a.id! < b.id! ? -1 : a.id! > b.id! ? 1 : 0),
        data: { objective_id: live.id, cycle_id: id, watermark, epoch: snapshot.epoch, recent_runs: recent },
      };
      const observationId = "asset:" + digestBytes(canonicalBytes(observation));
      await db.query("INSERT INTO asset_records (id,document,by_actor,created_at) VALUES (?,?,?,?)")
        .run(observationId, canonicalJson(observation), "system:objective-discovery", at);
      await db.query("INSERT INTO asset_edges (asset_id,kind,ref_id) VALUES (?,?,?)").run(observationId, "requires", live.asset_id);
      for (const { id: runId } of observation.evidence) {
        await db.query("INSERT INTO asset_edges (asset_id,kind,ref_id) VALUES (?,?,?)").run(observationId, "run", runId);
      }
      const inputIds = [...new Set(samples.flatMap(({ outputs }) => outputs ? Object.values(JSON.parse(outputs) as Record<string, string[]>).flat() : []))].slice(0, 100);
      const inputFilter = buildInClause(inputIds);
      const availableInputs = inputIds.length ? await db.query<{ id: string; type: string }>(`SELECT id,type FROM beans WHERE id IN (${inputFilter.sql}) AND sealed=1 AND expired_at IS NULL ORDER BY id`).all(...inputFilter.params) : [];
      const workerLines = snapshot.keys("Agent").map((key) => snapshot.doc(key))
        .filter(({ metadata }) => metadata.name !== "foreman" && (metadata.lifecycle ?? "active") === "active" && grant.agents.includes(metadata.name))
        .sort((a, b) => Number(b.metadata.version) - Number(a.metadata.version));
      const latest = new Map<string, string[]>();
      for (const worker of workerLines) {
        if (latest.has(worker.metadata.name)) continue;
        const authorized = (worker.spec.lines ?? []).map((line: string) => snapshot.key("Line", line)).filter((line: string) => grant.lines.includes(line));
        latest.set(worker.metadata.name, authorized);
      }
      const context = { epoch: snapshot.epoch, standards: JSON.parse(standards), observation_scope: document.data.observation_scope,
        intent: document.data.intent, objective_asset_id: live.asset_id, review_every_s: grant.every_s,
        lines: grant.lines, recent_runs: recent, observation_asset: observationId,
        available_inputs: availableInputs.map(({ id, type }) => ({ id, type })),
        worker_lines: Object.fromEntries(latest) };
      await db.query("INSERT INTO objective_cycles (id,objective_id,number,state,checks,evidence,watermark,context,created_at) VALUES (?,?,?,?,?,?,?,?,?)")
        .run(id, live.id, Number(prior) + 1, "discovering", "[]", "{}", watermark, canonicalJson(context), at);
      await db.query("UPDATE objectives SET active_cycle=?,updated_at=? WHERE id=?").run(id, at, live.id);
      return id;
    });
  }

  private async closeExpired(at: string) {
    const active = await this.db.query<DueGrant>(`SELECT id,asset_id,grant_json,standards,next_due_at,active_cycle FROM objectives
      WHERE active_cycle IS NOT NULL ORDER BY id`).all();
    if (!active.length) return;
    const hasDispatches = (await asyncTableColumns(this.db, "objective_dispatches")).size > 0;
    const budget = hasDispatches ? await ObjectiveBudgetLedger.open(this.db, this.clock) : undefined;
    for (const { id } of active) await objectiveWrite(this.db, async (db) => {
      await db.query('UPDATE epoch_pointers SET "commit"="commit" WHERE name=?').run("active");
      const epoch = await db.query<{ commit: string }>('SELECT "commit" FROM epoch_pointers WHERE name=?').get("active");
      await db.query("UPDATE objectives SET state=state WHERE id=?").run(id);
      const current = await db.query<{ state: string; grant_json: string; active_cycle: string | null }>("SELECT state,grant_json,active_cycle FROM objectives WHERE id=?").get(id);
      if (!current?.active_cycle) return;
      const cycle = await db.query<{ state: string; created_at: string; context: string; plan_asset: string | null }>(
        "SELECT state,created_at,context,plan_asset FROM objective_cycles WHERE id=? AND objective_id=?",
      ).get(current.active_cycle, id);
      if (!cycle || (cycle.state !== "discovering" && cycle.state !== "executing")) return;
      const grant = JSON.parse(current.grant_json) as DiscoveryGrant;
      const expired = grant.expires_at <= at;
      const stopped = current.state === "revoked" || expired;
      const stale = epoch?.commit !== JSON.parse(cycle.context).epoch;
      const elapsed = Date.parse(at) - Date.parse(cycle.created_at);
      if (!stopped && !stale && (current.state === "paused" || elapsed < grant.max_cycle_s * 1_000)) return;
      const reason = stopped ? "authorization_stopped" : stale ? "standards_stale" : cycle.state === "executing" ? "execution_timeout" : "discovery_timeout";
      const state = stopped ? (expired && current.state !== "revoked" ? "expired" : current.state) : stale ? "paused" : current.state;
      let interval = grant.every_s;
      if (cycle.state === "executing" && budget) {
        await db.query(`UPDATE objective_dispatches SET state='failed',owner=NULL,claim_until=NULL
          WHERE cycle_id=? AND state IN ('pending','claimed') AND NOT EXISTS (
            SELECT 1 FROM run_requests WHERE run_requests.cycle_id=objective_dispatches.cycle_id AND run_requests.task_id=objective_dispatches.task_id
          )`).run(current.active_cycle);
        await budget.finish(id, "objective-closeout:" + current.active_cycle, "release", 0, db);
        const plan = await db.query<{ document: string }>("SELECT document FROM asset_records WHERE id=?").get(cycle.plan_asset);
        const review = plan && JSON.parse(plan.document).data?.review_after_s;
        if (Number.isSafeInteger(review) && review >= grant.every_s && review <= 86_400) interval = review;
      }
      await db.query("UPDATE objective_cycles SET state='failed',checks=?,finished_at=? WHERE id=? AND objective_id=? AND state=?")
        .run(canonicalJson([{ reason }]), at, current.active_cycle, id, cycle.state);
      await db.query("UPDATE objectives SET state=?,active_cycle=NULL,reason=?,next_due_at=?,updated_at=? WHERE id=?")
        .run(state, reason, utcIso(new Date(Date.parse(at) + interval * 1_000)), at, id);
    });
  }
}

export function isLocalObjectiveProfile(profile: { execution_mode?: unknown; image?: unknown; network?: unknown } | undefined) {
  return profile?.execution_mode === "native_host" && !profile.image && (!profile.network || profile.network === "none");
}

export function isOfflineObjectiveProfile(profile: { image?: unknown; network?: unknown } | undefined): boolean {
  return profile?.network === "none" && typeof profile.image === "string" && /^[^\s@]+@sha256:[0-9a-f]{64}$/.test(profile.image);
}
