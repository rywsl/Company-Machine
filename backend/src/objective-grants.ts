import { FactoryError } from "./legacy/errors";
import { canonicalBytes, canonicalJson, digestBytes, RandomIds, SystemClock, utcIso, type Clock } from "./legacy/foundation";
import type { Snapshot } from "./legacy/snapshot";
import { ObjectiveContractAuthority } from "./objective-authority";
import { ObjectiveBudgetLedger, objectiveWrite } from "./objective-budget";
import { asyncTableColumns, type AsyncStateDatabase } from "./state-database";

type Data = Record<string, unknown>;
type Extensions = { agent_prefixes: string[]; line_prefixes: string[]; max_risk_tier: "T1" | "T2" | "T3"; policies: string[] };
type Grant = { agents: string[]; lines: string[]; total_usd: number; daily_usd: number; every_s: number; expires_at: string; max_cycle_s: number; extensions?: Extensions };
type State = "active" | "paused" | "revoked" | "expired";
type ObjectiveRow = { id: string; asset_id: string; grant_json: string; standards: string; state: State; next_due_at: string; active_cycle: string | null; reason: string; by_actor: string; updated_at: string };

function invalid(field: string): never {
  throw new FactoryError("OBJECTIVE_INVALID", "目标授权结构或范围无效", { field });
}

function object(value: unknown, fields: string[], field: string): Data {
  if (!value || typeof value !== "object" || Array.isArray(value)) return invalid(field);
  const result = value as Data;
  if (Object.keys(result).some((key) => !fields.includes(key))) return invalid(field);
  return result;
}

function names(value: unknown, field: string, empty = false): string[] {
  if (!Array.isArray(value) || (!empty && !value.length) || value.some((item) => typeof item !== "string" || !item)) return invalid(field);
  return [...new Set(value as string[])].sort();
}

function positive(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return invalid(field);
  return value;
}

function seconds(value: unknown, field: string, max = Number.MAX_SAFE_INTEGER): number {
  const interval = positive(value, field);
  if (!Number.isSafeInteger(interval) || interval < 60 || interval > max) return invalid(field);
  return interval;
}

function extensionPrefixes(value: unknown, field: string) {
  const prefixes = names(value, field, true);
  if (prefixes.some((prefix) => !/^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*\.$/.test(prefix))) return invalid(field);
  return prefixes;
}

function normalizeGrant(input: unknown, snapshot: Snapshot): { grant: Grant; policies: Record<string, string> } {
  const data = object(input, ["agents", "lines", "total_usd", "daily_usd", "every_s", "expires_at", "max_cycle_s", "extensions"], "grant");
  const agents = names(data.agents, "grant.agents");
  const lines = names(data.lines, "grant.lines");
  if (lines.some((line) => !line.startsWith("Line:") || !Object.hasOwn(snapshot.docs, line))) return invalid("grant.lines");
  const agentSpecs = new Map<string, { version: number; lines: string[] }>();
  for (const key of snapshot.keys("Agent")) {
    const doc = snapshot.doc(key);
    const { name, version } = doc.metadata;
    if ((agentSpecs.get(name)?.version ?? -1) > version) continue;
    agentSpecs.set(name, { version, lines: (doc.spec.lines ?? []).map((line: string) => snapshot.key("Line", line)) });
  }
  if (agents.some((name) => !agentSpecs.has(name))) return invalid("grant.agents");
  if (!agents.some((agent) => agentSpecs.get(agent)!.lines.some((line) => lines.includes(line)))) return invalid("grant.lines");
  if (typeof data.expires_at !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(data.expires_at)) return invalid("grant.expires_at");
  const expires = new Date(data.expires_at);
  if (!Number.isFinite(expires.getTime()) || !utcIso(expires).startsWith(data.expires_at.slice(0, 19))) return invalid("grant.expires_at");
  const grant: Grant = { agents, lines, expires_at: utcIso(expires), total_usd: positive(data.total_usd, "grant.total_usd"),
    daily_usd: positive(data.daily_usd, "grant.daily_usd"), every_s: seconds(data.every_s, "grant.every_s", 86_400),
    max_cycle_s: seconds(data.max_cycle_s, "grant.max_cycle_s") };
  const policies: Record<string, string> = Object.create(null);
  if (data.extensions !== undefined) {
    const ext = object(data.extensions, ["agent_prefixes", "line_prefixes", "max_risk_tier", "policies"], "grant.extensions");
    const tier = ext.max_risk_tier;
    if (tier !== "T1" && tier !== "T2" && tier !== "T3") return invalid("grant.extensions.max_risk_tier");
    const allowed = names(ext.policies, "grant.extensions.policies");
    for (const policy of allowed) {
      if (!policy.startsWith("Policy:") || !Object.hasOwn(snapshot.docs, policy)) return invalid("grant.extensions.policies");
      policies[policy] = digestBytes(canonicalBytes(snapshot.doc(policy)));
    }
    grant.extensions = { agent_prefixes: extensionPrefixes(ext.agent_prefixes, "grant.extensions.agent_prefixes"),
      line_prefixes: extensionPrefixes(ext.line_prefixes, "grant.extensions.line_prefixes"), max_risk_tier: tier, policies: allowed };
  }
  return { grant, policies };
}

function actor(value: string): string {
  if (!value.trim() || value.length > 255 || /[\u0000-\u001f\u007f]/.test(value)) return invalid("by");
  return value.trim();
}

export async function initializeObjectiveRestoreState(db: AsyncStateDatabase): Promise<void> {
  if (db.dialect === "postgres" || db.dialect === "mysql") {
    await db.exec(`CREATE TABLE IF NOT EXISTS objective_restore_state (
      singleton INTEGER PRIMARY KEY CHECK(singleton=1), restore_generation BIGINT NOT NULL, accepted_at TEXT, accepted_by TEXT
    )`);
  }
}

export async function readObjectiveRestoreState(db: AsyncStateDatabase, lock = false) {
  const remote = db.dialect === "postgres" || db.dialect === "mysql";
  if (!remote && !(await asyncTableColumns(db, "objective_restore_state")).size) return;
  const row = await db.query<{ restore_generation: number | bigint | string; accepted_at: string | null; accepted_by: string | null }>(
    remote && lock ? "SELECT restore_generation,accepted_at,accepted_by FROM objective_restore_state WHERE singleton=1 FOR UPDATE"
      : "SELECT restore_generation,accepted_at,accepted_by FROM objective_restore_state WHERE singleton=1",
  ).get();
  if (!row) return undefined;
  const generation = Number(row.restore_generation);
  if (!Number.isSafeInteger(generation) || generation <= 0) return invalid("restore_generation");
  return { restore_generation: generation, accepted_at: row.accepted_at, accepted_by: row.accepted_by };
}

export async function requireObjectiveRestoreAcceptance(db: AsyncStateDatabase): Promise<void> {
  const state = await readObjectiveRestoreState(db, true);
  if (state && !state.accepted_at) {
    throw new FactoryError("OBJECTIVE_STATE_INVALID", "宿主必须先确认本次恢复", { restore_generation: state.restore_generation, reason: "restore_needs_acceptance" });
  }
}

export class ObjectiveGrantStore {
  private constructor(private readonly db: AsyncStateDatabase, private readonly assets: ObjectiveContractAuthority,
    private readonly budget: ObjectiveBudgetLedger, private readonly clock: Clock) {}

  static async open(db: AsyncStateDatabase, clock: Clock = new SystemClock()) {
    const assets = await ObjectiveContractAuthority.open(db, clock);
    await db.exec(db.dialect === "mysql" ? `CREATE TABLE IF NOT EXISTS objectives (
      id VARCHAR(128) PRIMARY KEY, asset_id VARCHAR(128) NOT NULL UNIQUE, grant_json LONGTEXT NOT NULL, standards LONGTEXT NOT NULL,
      state VARCHAR(32) NOT NULL, next_due_at VARCHAR(64) NOT NULL, active_cycle VARCHAR(128),
      reason TEXT NOT NULL, by_actor VARCHAR(255) NOT NULL, updated_at VARCHAR(64) NOT NULL
    )` : `CREATE TABLE IF NOT EXISTS objectives (
      id VARCHAR(128) PRIMARY KEY, asset_id VARCHAR(128) NOT NULL UNIQUE, grant_json TEXT NOT NULL, standards TEXT NOT NULL,
      state VARCHAR(32) NOT NULL, next_due_at VARCHAR(64) NOT NULL, active_cycle VARCHAR(128),
      reason TEXT NOT NULL, by_actor VARCHAR(255) NOT NULL, updated_at VARCHAR(64) NOT NULL
    )`);
    await initializeObjectiveRestoreState(db);
    return new ObjectiveGrantStore(db, assets, await ObjectiveBudgetLedger.open(db, clock), clock);
  }

  private async result(row: ObjectiveRow, db = this.db) {
    const grant = JSON.parse(row.grant_json) as Grant;
    const expired = row.state !== "revoked" && grant.expires_at <= utcIso(this.clock.now());
    return { id: row.id, asset_id: row.asset_id, grant, state: expired ? "expired" as const : row.state, next_due_at: row.next_due_at,
      active_cycle: row.active_cycle, ...(await this.budget.balances(row.id, db)), reason: expired ? "authorization_expired" : row.reason };
  }

  private async row(id: string, db = this.db): Promise<ObjectiveRow> {
    const row = await db.query<ObjectiveRow>("SELECT * FROM objectives WHERE id=?").get(id);
    if (!row) throw new FactoryError("OBJECTIVE_NOT_FOUND", "找不到目标授权", { id });
    return row;
  }

  async get(id: string) { return this.result(await this.row(id)); }

  async list() { return Promise.all((await this.db.query<ObjectiveRow>("SELECT * FROM objectives ORDER BY id").all()).map((row) => this.result(row))); }

  async acceptRestore(generation: number, by: string) {
    const author = actor(by);
    if (!Number.isSafeInteger(generation) || generation <= 0) return invalid("restore_generation");
    return objectiveWrite(this.db, async (db) => {
      const current = await readObjectiveRestoreState(db, true);
      if (!current || current.restore_generation !== generation) {
        throw new FactoryError("OBJECTIVE_STATE_INVALID", "恢复代次与本工厂不匹配", { restore_generation: generation, operation: "accept-restore" });
      }
      if (current.accepted_at) return current;
      const at = utcIso(this.clock.now());
      await db.query(`
        UPDATE objective_restore_state SET accepted_at=?,accepted_by=?
        WHERE singleton=1 AND restore_generation=? AND COALESCE(accepted_at,'')=''
      `)
        .run(at, author, generation);
      const accepted = await readObjectiveRestoreState(db, true);
      if (accepted?.restore_generation !== generation || !accepted.accepted_at) {
        throw new FactoryError("OBJECTIVE_STATE_INVALID", "目标恢复确认未生效", { restore_generation: generation, operation: "accept-restore" });
      }
      return accepted;
    });
  }

  async authorize(assetId: string, input: unknown, snapshot: Snapshot, by: string) {
    const asset = await this.assets.getObjective(assetId);
    const { grant, policies } = normalizeGrant(input, snapshot);
    const { standards_digest: contract } = await this.assets.requireAuthorized(asset.document.data.contract, snapshot);
    const serialized = canonicalJson(grant);
    const standards = canonicalJson({ contract, policies });
    const author = actor(by);
    return this.db.transaction(async (db) => {
      await db.query('UPDATE epoch_pointers SET "commit"="commit" WHERE name=?').run("active");
      const active = await db.query<{ epoch: string }>('SELECT "commit" AS epoch FROM epoch_pointers WHERE name=?').get("active");
      if (active?.epoch !== snapshot.epoch) throw new FactoryError("ASSET_CONTEXT_STALE", "已激活的 Registry epoch 已变化", { id: assetId });
      await requireObjectiveRestoreAcceptance(db);
      await this.assets.getObjective(assetId, db);
      const prior = await db.query<ObjectiveRow>("SELECT * FROM objectives WHERE asset_id=?").get(assetId);
      if (prior) {
        if (prior.grant_json !== serialized || prior.standards !== standards) throw new FactoryError("OBJECTIVE_STATE_INVALID", "相同目标版本已有不同授权", { id: prior.id });
        return this.result(prior, db);
      }
      const now = utcIso(this.clock.now());
      if (grant.expires_at <= now) return invalid("grant.expires_at");
      const id = new RandomIds().new("obj");
      await db.query("INSERT INTO objectives (id,asset_id,grant_json,standards,state,next_due_at,reason,by_actor,updated_at) VALUES (?,?,?,?,?,?,?,?,?)")
        .run(id, assetId, serialized, standards, "active", now, "", author, now);
      return this.result(await this.row(id, db), db);
    });
  }

  async change(id: string, action: "pause" | "resume" | "revoke", by: string, reason = "", snapshot?: Snapshot) {
    const author = actor(by);
    if (action !== "resume" && !reason.trim()) return invalid("reason");
    return this.db.transaction(async (db) => {
      if (action === "resume") {
        await db.query('UPDATE epoch_pointers SET "commit"="commit" WHERE name=?').run("active");
        await requireObjectiveRestoreAcceptance(db);
      }
      await db.query("UPDATE objectives SET state=state WHERE id=?").run(id);
      const row = await this.row(id, db);
      const current = await this.result(row, db);
      const state = action === "pause" ? "paused" : action === "resume" ? "active" : "revoked";
      if (current.state === state) return current;
      if (current.state === "revoked" || current.state === "expired") {
        throw new FactoryError("OBJECTIVE_STATE_INVALID", "目标授权已经终止", { id, state: current.state, operation: action });
      }
      if (action === "resume") {
        if (!snapshot) return invalid("epoch");
        const active = await db.query<{ epoch: string }>('SELECT "commit" AS epoch FROM epoch_pointers WHERE name=?').get("active");
        if (active?.epoch !== snapshot.epoch) throw new FactoryError("ASSET_CONTEXT_STALE", "已激活的 Registry epoch 已变化", { id });
        const asset = await this.assets.getObjective(row.asset_id, db);
        const { policies } = normalizeGrant(current.grant, snapshot);
        const { standards_digest: contract } = await this.assets.requireAuthorized(asset.document.data.contract, snapshot, db);
        if (row.standards !== canonicalJson({ contract, policies })) {
          throw new FactoryError("ASSET_CONTEXT_STALE", "目标授权标准已变化", { id });
        }
      }
      await db.query("UPDATE objectives SET state=?,reason=?,by_actor=?,updated_at=? WHERE id=?")
        .run(state, action === "resume" ? "" : reason.trim(), author, utcIso(this.clock.now()), id);
      return this.result(await this.row(id, db), db);
    });
  }
}
