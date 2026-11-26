import type { AsyncStateDatabase } from "../state-database";
import { FactoryError } from "./errors";
import { advanceLegacyEventSequence, insertLegacyEvent, seedLegacyEventSequence } from "./event-sequence";
import { canonicalJson, digestBytes, utcIso, type Clock, type IdSource } from "./foundation";
import { RunPlan, type CoordinationSpec } from "./runplan";
import type { Job } from "./jobs";
import type { NodeState, Run, RunEvent, RunNode, RunState } from "./runs";
import { attachedPlanNodes } from "./dynamic-plan";
import { assertIdentifier } from "../sql";

type PortIds = Record<string, string[]>;
type JsonObject = Record<string, unknown>;
type RunRow = {
  id: string; line: string; epoch: string; state: RunState; plan_digest: string; inputs: string; variants: string;
  budget_cap_usd: number; spent_usd: number; reserved_usd: number; outputs: string; error: string | null;
  trigger: string; rebuilt_from: string | null; use_cache: number | string | boolean; sink_mode: "execute" | "dry-run"; coordination: string | null;
  created_at: string; updated_at: string;
};
type NodeRow = {
  run_id: string; node_id: string; state: NodeState; job_id: string | null; cache_hit: number | string | boolean;
  outputs: string; params: string | null; reserved_usd: number; error: string | null; updated_at: string;
};
type RunOptions = {
  inputs: Record<string, string | readonly string[]>; variants?: Record<string, string>; budgetCapUsd?: number;
  trigger?: JsonObject; rebuiltFrom?: string; useCache?: boolean; sinkMode?: "execute" | "dry-run"; coordination?: CoordinationSpec;
};

type NodePatch = { params?: JsonObject; reservedUsd?: number; jobId?: string };

const transitions: Record<RunState, readonly RunState[]> = {
  PENDING: ["RUNNING", "CANCELLING"], RUNNING: ["FAILING", "CANCELLING", "SUCCEEDED"],
  FAILING: ["FAILED", "RUNNING", "CANCELLING"], CANCELLING: ["CANCELLED"], SUCCEEDED: [], FAILED: ["RUNNING"], CANCELLED: [],
};

function splitSqlScript(script: string): string[] {
  const statements: string[] = [];
  let start = 0;
  let quote: string | undefined;
  for (let index = 0; index < script.length; index += 1) {
    const character = script[index];
    const next = script[index + 1];
    if (quote) {
      if (character === quote) {
        if (next === quote) index += 1;
        else quote = undefined;
      }
      continue;
    }
    if (character === "'" || character === '"' || character === "`") { quote = character; continue; }
    if (character === ";") {
      const statement = script.slice(start, index).trim();
      if (statement) statements.push(statement);
      start = index + 1;
    }
  }
  const tail = script.slice(start).trim();
  if (tail) statements.push(tail);
  return statements;
}

function decodeRun(row: RunRow): Run {
  return {
    id: row.id, line: row.line, epoch: row.epoch, state: row.state, planDigest: row.plan_digest,
    inputs: JSON.parse(row.inputs), variants: JSON.parse(row.variants), budgetCapUsd: Number(row.budget_cap_usd),
    spentUsd: Number(row.spent_usd), reservedUsd: Number(row.reserved_usd), outputs: JSON.parse(row.outputs),
    error: row.error === null ? null : JSON.parse(row.error), trigger: JSON.parse(row.trigger), rebuiltFrom: row.rebuilt_from,
    useCache: row.use_cache === true || row.use_cache === 1 || row.use_cache === "1", sinkMode: row.sink_mode,
    ...(row.coordination ? { coordination: JSON.parse(row.coordination) as CoordinationSpec } : {}),
    createdAt: row.created_at, updatedAt: row.updated_at,
  };
}

function decodeNode(row: NodeRow): RunNode {
  return {
    runId: row.run_id, nodeId: row.node_id, state: row.state, jobId: row.job_id,
    cacheHit: row.cache_hit === true || row.cache_hit === 1 || row.cache_hit === "1", outputs: JSON.parse(row.outputs),
    params: row.params === null ? null : JSON.parse(row.params), reservedUsd: Number(row.reserved_usd),
    error: row.error === null ? null : JSON.parse(row.error), updatedAt: row.updated_at,
  };
}

function normalizeInputs(plan: RunPlan, provided: RunOptions["inputs"]): PortIds {
  const inputs = Object.fromEntries(Object.entries(provided).map(([port, ids]) => [port, typeof ids === "string" ? [ids] : [...ids]]));
  const problems: Array<{ port: string; reason: string }> = [];
  for (const [port, type] of Object.entries(plan.inputs)) {
    const value = inputs[port];
    if (!value) problems.push({ port, reason: "missing" });
    else if (!value.length || (!type.startsWith("list<") && value.length !== 1) || value.some((id) => typeof id !== "string" || !id)) problems.push({ port, reason: "cardinality" });
  }
  for (const port of Object.keys(inputs)) if (!Object.hasOwn(plan.inputs, port)) problems.push({ port, reason: "extra" });
  if (problems.length) throw new FactoryError("RUN_INPUT_INVALID", "产线输入不合法", { problems });
  return inputs;
}

function errorText(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const detail = "detail" in error && error.detail && typeof error.detail === "object" && "reason" in error.detail ? String(error.detail.reason) : "";
  return `${error.message} ${detail}`;
}

/** Promise-only core Run repository for remote production coordinators. */
export class AsyncRunRepository {
  constructor(readonly db: AsyncStateDatabase, readonly clock: Clock, readonly ids: IdSource) {}

  static async open(db: AsyncStateDatabase, clock: Clock, ids: IdSource): Promise<AsyncRunRepository> {
    const repository = new AsyncRunRepository(db, clock, ids);
    await repository.init();
    return repository;
  }

  async init(): Promise<void> {
    const schema = `
      CREATE TABLE IF NOT EXISTS runs (
        id TEXT PRIMARY KEY, line TEXT NOT NULL, epoch TEXT NOT NULL, state TEXT NOT NULL,
        plan TEXT NOT NULL, plan_digest TEXT NOT NULL, inputs TEXT NOT NULL, variants TEXT NOT NULL DEFAULT '{}',
        budget_cap_usd REAL NOT NULL, spent_usd REAL NOT NULL DEFAULT 0, reserved_usd REAL NOT NULL DEFAULT 0,
        outputs TEXT NOT NULL DEFAULT '{}', error TEXT, trigger TEXT NOT NULL, rebuilt_from TEXT,
        use_cache INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
        sink_mode TEXT NOT NULL DEFAULT 'execute', coordination TEXT
      );
      CREATE TABLE IF NOT EXISTS run_nodes (
        run_id TEXT NOT NULL, node_id TEXT NOT NULL, ord INTEGER NOT NULL, state TEXT NOT NULL, job_id TEXT,
        cache_hit INTEGER NOT NULL DEFAULT 0, outputs TEXT NOT NULL DEFAULT '{}', params TEXT,
        reserved_usd REAL NOT NULL DEFAULT 0, error TEXT, updated_at TEXT NOT NULL, PRIMARY KEY (run_id, node_id)
      );
      CREATE TABLE IF NOT EXISTS run_node_jobs (run_id TEXT NOT NULL, node_id TEXT NOT NULL, job_id TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY (run_id, node_id, job_id));
      CREATE TABLE IF NOT EXISTS run_plan_attachments (run_id TEXT NOT NULL, node_id TEXT NOT NULL, plan TEXT NOT NULL, digest TEXT NOT NULL, PRIMARY KEY (run_id, node_id));
      CREATE TABLE IF NOT EXISTS events (seq INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, at TEXT NOT NULL, kind TEXT NOT NULL, job_id TEXT, data TEXT NOT NULL, run_id TEXT);
      CREATE TABLE IF NOT EXISTS legacy_sequences (name TEXT PRIMARY KEY, value INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS run_nodes_order ON run_nodes(run_id, ord);
      CREATE INDEX IF NOT EXISTS run_nodes_state ON run_nodes(run_id, state);
      CREATE INDEX IF NOT EXISTS events_run ON events(run_id, seq);
    `;
    const schemaSql = this.db.dialect === "mysql"
      ? schema.replace(/\bTEXT\b/g, "LONGTEXT")
        .replace(/\b(id|line|epoch|plan_digest|job_id|run_id|node_id|state|kind|at|created_at|updated_at|sink_mode)\s+LONGTEXT\b/gi, "$1 VARCHAR(255)")
        .replace(/LONGTEXT NOT NULL DEFAULT ('[^']*')/gi, "LONGTEXT NOT NULL DEFAULT ($1)")
        .replace(/CREATE INDEX IF NOT EXISTS /g, "CREATE INDEX ")
      : schema;
    for (const statement of splitSqlScript(schemaSql)) {
      try { await this.db.exec(statement); }
      catch (error) { if (!/duplicate|already exists/i.test(errorText(error))) throw error; }
    }
    const sinkModeDefinition = this.db.dialect === "mysql" ? "VARCHAR(255) NOT NULL DEFAULT 'execute'" : "TEXT NOT NULL DEFAULT 'execute'";
    for (const [table, column, definition] of [
      ["runs", "sink_mode", sinkModeDefinition], ["runs", "coordination", this.db.dialect === "mysql" ? "LONGTEXT" : "TEXT"],
      ["events", "run_id", this.db.dialect === "mysql" ? "VARCHAR(255)" : "TEXT"],
    ] as const) {
      try { await this.db.exec(`ALTER TABLE ${assertIdentifier(table, "table")} ADD COLUMN ${assertIdentifier(column, "column")} ${definition}`); }
      catch (error) { if (!/duplicate column|column .* already exists|duplicate field/i.test(errorText(error))) throw error; }
    }
    await this.db.query(seedLegacyEventSequence(this.db.dialect)).run();
  }

  private now(): string { return utcIso(this.clock.now()); }

  private async getWith(db: AsyncStateDatabase, id: string): Promise<Run> {
    const row = await db.query<RunRow>("SELECT * FROM runs WHERE id=?").get(id);
    if (!row) throw new FactoryError("RUN_NOT_FOUND", "找不到 run " + id, { runId: id });
    return decodeRun(row);
  }

  async get(id: string): Promise<Run> { return this.getWith(this.db, id); }

  async getForUpdate(db: AsyncStateDatabase, id: string): Promise<Run> {
    if (db.dialect === "sqlite") {
      await db.query("UPDATE runs SET state=state WHERE id=?").run(id);
      return this.getWith(db, id);
    }
    const row = await db.query<RunRow>("SELECT * FROM runs WHERE id=? FOR UPDATE").get(id);
    if (!row) throw new FactoryError("RUN_NOT_FOUND", "找不到 run " + id, { runId: id });
    return decodeRun(row);
  }

  async list(state?: RunState): Promise<Run[]> {
    const rows = state === undefined
      ? await this.db.query<RunRow>("SELECT * FROM runs ORDER BY id").all()
      : await this.db.query<RunRow>("SELECT * FROM runs WHERE state=? ORDER BY id").all(state);
    return rows.map(decodeRun);
  }

  async create(plan: RunPlan, options: RunOptions): Promise<Run> {
    const inputs = normalizeInputs(plan, options.inputs);
    const variants = options.variants ?? {};
    const steps = new Set(plan.nodes.filter((node) => !node.implicit).map((node) => node.step));
    for (const [step, variant] of Object.entries(variants)) if (!steps.has(step) || !variant) throw new FactoryError("RUN_INPUT_INVALID", "产线 variant 不合法", { step });
    const sinkMode = options.sinkMode ?? "execute";
    if (sinkMode !== "execute" && sinkMode !== "dry-run") throw new FactoryError("RUN_INPUT_INVALID", "sinkMode 不合法", { sinkMode });
    const cap = options.budgetCapUsd ?? plan.budgetCapUsd;
    if (cap === null || cap === undefined || !Number.isFinite(cap) || cap < 0 || (plan.budgetCapUsd !== null && cap > plan.budgetCapUsd)) throw new FactoryError("RUN_BUDGET_INVALID", "run 预算不合法", { capUsd: cap });
    const coordination = options.coordination ?? plan.coordination;
    if (coordination && (!Number.isSafeInteger(coordination.maxRounds) || coordination.maxRounds < 1
      || !Number.isSafeInteger(coordination.maxSteps) || coordination.maxSteps < 1
      || !Number.isFinite(coordination.budgetUsd) || coordination.budgetUsd < 0 || coordination.budgetUsd > cap)) {
      throw new FactoryError("RUN_BUDGET_INVALID", "协作包络预算或边界超出 run 上限", { line: plan.line, budgetUsd: coordination.budgetUsd, capUsd: cap });
    }
    const wire = canonicalJson(plan.toJSON());
    const digest = digestBytes(new TextEncoder().encode(wire));
    return this.db.transaction(async (db) => {
      const previous = options.rebuiltFrom ? await this.getWith(db, options.rebuiltFrom) : undefined;
      if (previous && (previous.line !== plan.line || !["SUCCEEDED", "FAILED", "CANCELLED"].includes(previous.state))) throw new FactoryError("RUN_STATE_INVALID", "只能从终态 run 重建", { runId: previous.id });
      const id = this.ids.new("r");
      const now = this.now();
      await db.query("INSERT INTO runs (id,line,epoch,state,plan,plan_digest,inputs,variants,budget_cap_usd,trigger,rebuilt_from,use_cache,created_at,updated_at,sink_mode,coordination) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
        .run(id, plan.line, plan.epoch, "PENDING", wire, digest, canonicalJson(inputs), canonicalJson(variants), cap, canonicalJson(options.trigger ?? { on: "manual", by: "" }), options.rebuiltFrom ?? null, Number(options.useCache ?? true), now, now, sinkMode,
          coordination ? canonicalJson(coordination) : null);
      for (const [ord, node] of plan.nodes.entries()) await db.query("INSERT INTO run_nodes(run_id,node_id,ord,state,updated_at) VALUES (?,?,?,'WAITING',?)").run(id, node.id, ord, now);
      await this.event(db, id, "run.created", { line: plan.line, epoch: plan.epoch, plan_digest: digest, inputs, budget_cap_usd: cap, trigger: options.trigger ?? { on: "manual", by: "" },
        ...(coordination ? { coordination } : {}) }, now);
      return this.getWith(db, id);
    });
  }

  async plan(id: string): Promise<RunPlan> {
    const row = await this.db.query<{ line: string; epoch: string; plan: string; plan_digest: string }>("SELECT line,epoch,plan,plan_digest FROM runs WHERE id=?").get(id);
    if (!row) throw new FactoryError("RUN_NOT_FOUND", "找不到 run " + id, { runId: id });
    try {
      const digest = digestBytes(new TextEncoder().encode(row.plan));
      const plan = RunPlan.fromJSON(JSON.parse(row.plan));
      if (digest !== row.plan_digest || plan.line !== row.line || plan.epoch !== row.epoch) throw new Error("计划摘要或标识不匹配");
      return plan;
    } catch (error) { throw new FactoryError("RUN_PLAN_INVALID", "无法恢复 run 的持久化计划", { runId: id, reason: String(error) }); }
  }

  async executionPlan(id: string): Promise<RunPlan> {
    const run = await this.get(id);
    const original = await this.plan(id);
    const attachments = await this.db.query<{ node_id: string; plan: string; digest: string }>(
      "SELECT node_id,plan,digest FROM run_plan_attachments WHERE run_id=? ORDER BY node_id",
    ).all(id);
    if (!attachments.length) return original;
    const appended = attachments.flatMap((row) => {
      try {
        const wire = RunPlan.fromJSON(JSON.parse(row.plan));
        const digest = digestBytes(new TextEncoder().encode(row.plan));
        if (wire.line === run.line && wire.epoch === run.epoch && digest === row.digest) return attachedPlanNodes(row.node_id, wire);
      } catch {
        // The persisted attachment is reported using its owning Run and node.
      }
      throw new FactoryError("RUN_PLAN_INVALID", "无法恢复 planner 附加计划", { run: id, node: row.node_id });
    });
    return new RunPlan({ ...original, nodes: [...original.nodes, ...appended] });
  }

  async attachPlannerOutput(runId: string, nodeId: string, job: Pick<Job, "id" | "state" | "epoch" | "outputs" | "costUsd">, beanId: string, plan: RunPlan): Promise<RunNode> {
    return this.db.transaction(async (db) => {
      const run = await this.getWith(db, runId);
      const node = await this.nodeWith(db, runId, nodeId);
      if (job.state !== "SEALED" || !["SUBMITTED", "DONE"].includes(node.state) || node.jobId !== job.id || job.epoch !== run.epoch
        || plan.epoch !== run.epoch || plan.line !== run.line || run.state !== "RUNNING") {
        throw new FactoryError("RUN_STATE_INVALID", "异步 planner 计划不能挂接", { runId, nodeId, jobId: job.id });
      }
      const wire = canonicalJson(plan.toJSON());
      const digest = digestBytes(new TextEncoder().encode(wire));
      const existing = await db.query<{ digest: string }>("SELECT digest FROM run_plan_attachments WHERE run_id=? AND node_id=?").get(runId, nodeId);
      if (existing) {
        if (existing.digest !== digest) throw new FactoryError("RUN_PLAN_INVALID", "planner 附加计划摘要冲突", { run: runId, node: nodeId });
        return node;
      }
      const owners = new Map(plan.nodes.flatMap((member) => member.map?.family.map(({ id }) => [id, member.id] as const) ?? []));
      const reserves = new Map<string, number>();
      for (const [id, usd] of plan.budgetItems) {
        const owner = owners.get(id) ?? id;
        reserves.set(`${nodeId}/${owner}`, (reserves.get(`${nodeId}/${owner}`) ?? 0) + usd);
      }
      const attached = attachedPlanNodes(nodeId, plan);
      const total = attached.reduce((sum, member) => sum + (reserves.get(member.id) ?? 0), 0);
      const projected = run.spentUsd + run.reservedUsd + total + (node.state === "SUBMITTED" ? job.costUsd - node.reservedUsd : 0);
      if (projected > run.budgetCapUsd + Number.EPSILON * Math.max(run.budgetCapUsd, projected) * 8) {
        throw new FactoryError("RUN_BUDGET_EXHAUSTED", "planner 附加计划超出 run 预算", { runId, nodeId, need: total, cap: run.budgetCapUsd });
      }
      const now = this.now();
      await db.query("INSERT INTO run_plan_attachments(run_id,node_id,plan,digest) VALUES (?,?,?,?)").run(runId, nodeId, wire, digest);
      const next = await db.query<{ ord: number }>("SELECT COALESCE(MAX(ord),-1)+1 AS ord FROM run_nodes WHERE run_id=?").get(runId);
      const insert = db.query("INSERT INTO run_nodes(run_id,node_id,ord,state,reserved_usd,updated_at) VALUES (?,?,?,'WAITING',?,?)");
      for (const [index, member] of attached.entries()) await insert.run(runId, member.id, Number(next?.ord ?? 0) + index, reserves.get(member.id) ?? 0, now);
      if (total) await db.query("UPDATE runs SET reserved_usd=reserved_usd+?,updated_at=? WHERE id=?").run(total, now, runId);
      if (node.state === "SUBMITTED") await new AsyncRunRepository(db, this.clock, this.ids).settleNode(runId, nodeId, job);
      await this.event(db, runId, "run.plan", { node: nodeId, plan: beanId, digest }, now);
      return this.nodeWith(db, runId, nodeId);
    });
  }

  async nodes(id: string): Promise<RunNode[]> {
    await this.get(id);
    return (await this.db.query<NodeRow>("SELECT * FROM run_nodes WHERE run_id=? ORDER BY ord").all(id)).map(decodeNode);
  }

  async node(runId: string, nodeId: string): Promise<RunNode> {
    const row = await this.db.query<NodeRow>("SELECT * FROM run_nodes WHERE run_id=? AND node_id=?").get(runId, nodeId);
    if (!row) throw new FactoryError("NODE_NOT_FOUND", "找不到 run 节点", { runId, nodeId });
    return decodeNode(row);
  }

  async submitNode(runId: string, nodeId: string, patch: NodePatch): Promise<RunNode> {
    return this.db.transaction(async (db) => {
      const run = await this.getWith(db, runId);
      const node = await this.nodeWith(db, runId, nodeId);
      const reservedUsd = patch.reservedUsd ?? 0;
      if (run.state !== "RUNNING" || node.state !== "WAITING" || !patch.jobId) {
        throw new FactoryError("RUN_STATE_INVALID", "当前运行状态不允许提交节点", { runId, nodeId, state: run.state, nodeState: node.state });
      }
      if (!Number.isFinite(reservedUsd) || reservedUsd < 0) throw new FactoryError("RUN_BUDGET_INVALID", "节点预算不合法", { runId, nodeId, reservedUsd });
      const deltaReserved = reservedUsd - node.reservedUsd;
      const projected = run.spentUsd + run.reservedUsd + deltaReserved;
      if (!Number.isFinite(projected) || projected > run.budgetCapUsd + Number.EPSILON * Math.max(run.budgetCapUsd, projected) * 8) {
        throw new FactoryError("RUN_BUDGET_EXHAUSTED", "预留会超出 run 预算", { runId, nodeId, reservedUsd, cap: run.budgetCapUsd });
      }
      const now = this.now();
      await db.query("UPDATE run_nodes SET state='SUBMITTED',job_id=?,params=?,reserved_usd=?,updated_at=? WHERE run_id=? AND node_id=?")
        .run(patch.jobId, canonicalJson(patch.params ?? {}), reservedUsd, now, runId, nodeId);
      await db.query("INSERT INTO run_node_jobs(run_id,node_id,job_id,created_at) VALUES (?,?,?,?)").run(runId, nodeId, patch.jobId, now);
      await db.query("UPDATE runs SET reserved_usd=reserved_usd+?,updated_at=? WHERE id=?").run(deltaReserved, now, runId);
      await this.event(db, runId, "run.node", { node: nodeId, from: node.state, to: "SUBMITTED", job: patch.jobId }, now);
      return this.nodeWith(db, runId, nodeId);
    });
  }

  async settleNode(runId: string, nodeId: string, job: { id: string; state: string; costUsd: number; outputs: PortIds; error?: JsonObject }): Promise<RunNode> {
    return this.db.transaction(async (db) => {
      const run = await this.getForUpdate(db, runId);
      const node = await this.nodeWith(db, runId, nodeId);
      const target = job.state === "SEALED" ? "DONE" : job.state === "DEAD" ? "FAILED" : undefined;
      if (!target || node.state !== "SUBMITTED" || node.jobId !== job.id) {
        if (node.state === target && node.jobId === job.id) return node;
        throw new FactoryError("RUN_STATE_INVALID", "节点结算状态不合法", { runId, nodeId, jobId: job.id, state: node.state });
      }
      if (!Number.isFinite(job.costUsd) || job.costUsd < 0) throw new FactoryError("RUN_BUDGET_INVALID", "节点结算金额不合法", { runId, nodeId, costUsd: job.costUsd });
      const now = this.now();
      const outputs = target === "DONE" ? job.outputs : {};
      const error = target === "FAILED" ? job.error ?? { code: "JOB_FAILED" } : null;
      await db.query("UPDATE run_nodes SET state=?,outputs=?,error=?,reserved_usd=0,updated_at=? WHERE run_id=? AND node_id=?")
        .run(target, canonicalJson(outputs), error ? canonicalJson(error) : null, now, runId, nodeId);
      await db.query("UPDATE runs SET reserved_usd=(SELECT COALESCE(SUM(reserved_usd),0) FROM run_nodes WHERE run_id=?),spent_usd=spent_usd+?,updated_at=? WHERE id=?")
        .run(runId, job.costUsd, now, runId);
      await this.event(db, runId, "run.node", { node: nodeId, from: node.state, to: target, job: job.id }, now);
      return this.nodeWith(db, runId, nodeId);
    });
  }

  async completeNode(runId: string, nodeId: string, outputs: PortIds = {}, params?: JsonObject): Promise<RunNode> {
    return this.db.transaction(async (db) => {
      const run = await this.getWith(db, runId);
      const node = await this.nodeWith(db, runId, nodeId);
      if (run.state !== "RUNNING" || node.state !== "WAITING") throw new FactoryError("RUN_STATE_INVALID", "节点不能完成", { runId, nodeId, state: node.state });
      const now = this.now();
      await db.query("UPDATE run_nodes SET state='DONE',outputs=?,params=COALESCE(?,params),reserved_usd=0,updated_at=? WHERE run_id=? AND node_id=?")
        .run(canonicalJson(outputs), params === undefined ? null : canonicalJson(params), now, runId, nodeId);
      if (node.reservedUsd) await db.query("UPDATE runs SET reserved_usd=reserved_usd-?,updated_at=? WHERE id=?").run(node.reservedUsd, now, runId);
      await this.event(db, runId, "run.node", { node: nodeId, from: node.state, to: "DONE" }, now);
      return this.nodeWith(db, runId, nodeId);
    });
  }

  async completeCachedNode(runId: string, nodeId: string, params: JsonObject, job: Job): Promise<void> {
    await this.db.transaction(async (db) => {
      const run = await this.getWith(db, runId);
      const node = await this.nodeWith(db, runId, nodeId);
      if (run.state !== "RUNNING" || node.state !== "WAITING" || job.state !== "SEALED") {
        throw new FactoryError("RUN_STATE_INVALID", "节点不能接受缓存产物", { runId, nodeId });
      }
      const now = this.now();
      await db.query("UPDATE run_nodes SET state='DONE',job_id=?,cache_hit=1,outputs=?,params=?,reserved_usd=0,updated_at=? WHERE run_id=? AND node_id=?")
        .run(job.id, canonicalJson(job.outputs), canonicalJson(params), now, runId, nodeId);
      await db.query("INSERT INTO run_node_jobs(run_id,node_id,job_id,created_at) VALUES (?,?,?,?)").run(runId, nodeId, job.id, now);
      if (node.reservedUsd) await db.query("UPDATE runs SET reserved_usd=reserved_usd-?,updated_at=? WHERE id=?").run(node.reservedUsd, now, runId);
      await this.event(db, runId, "run.node", { node: nodeId, from: node.state, to: "DONE", job: job.id, cache_hit: true }, now);
    });
  }

  async attachSubline(runId: string, nodeId: string, child: Run): Promise<RunNode> {
    return this.db.transaction(async (db) => {
      const run = await this.getWith(db, runId);
      const node = await this.nodeWith(db, runId, nodeId);
      const cap = child.budgetCapUsd;
      if (run.state !== "RUNNING" || node.state !== "WAITING" || node.params?.child_run || child.epoch !== run.epoch
        || child.trigger.on !== "subline" || child.trigger.parent !== runId || child.trigger.step !== nodeId) {
        throw new FactoryError("RUN_STATE_INVALID", "异步子产线不能挂接", { runId, nodeId, child: child.id });
      }
      const projected = run.spentUsd + run.reservedUsd + cap - node.reservedUsd;
      if (projected > run.budgetCapUsd + Number.EPSILON * Math.max(run.budgetCapUsd, projected) * 8) {
        throw new FactoryError("RUN_BUDGET_EXHAUSTED", "子产线预算超过 run 余量", { runId, nodeId, cap });
      }
      const now = this.now();
      await db.query("UPDATE run_nodes SET params=?,reserved_usd=?,updated_at=? WHERE run_id=? AND node_id=?")
        .run(canonicalJson({ child_run: child.id }), cap, now, runId, nodeId);
      await db.query("UPDATE runs SET reserved_usd=reserved_usd+?,updated_at=? WHERE id=?").run(cap - node.reservedUsd, now, runId);
      await this.event(db, runId, "run.subline", { node: nodeId, child: child.id, epoch: child.epoch }, now);
      return this.nodeWith(db, runId, nodeId);
    });
  }

  async settleSubline(runId: string, nodeId: string, childId: string): Promise<RunNode> {
    return this.db.transaction(async (db) => {
      const run = await this.getWith(db, runId);
      const node = await this.nodeWith(db, runId, nodeId);
      const child = await this.getWith(db, childId);
      if (node.state !== "WAITING" || node.params?.child_run !== child.id || child.epoch !== run.epoch
        || !["SUCCEEDED", "FAILED", "CANCELLED"].includes(child.state)) {
        throw new FactoryError("RUN_STATE_INVALID", "异步子产线不能结算", { runId, nodeId, child: childId });
      }
      const now = this.now();
      const ok = child.state === "SUCCEEDED";
      const error = ok ? null : { code: "SUBLINE_FAILED", message: "子产线没有成功", detail: { step: nodeId, child: child.id, child_state: child.state } };
      await db.query("UPDATE run_nodes SET state=?,outputs=?,error=?,reserved_usd=0,updated_at=? WHERE run_id=? AND node_id=?")
        .run(ok ? "DONE" : "FAILED", canonicalJson(ok ? child.outputs : {}), error ? canonicalJson(error) : null, now, runId, nodeId);
      await db.query("UPDATE runs SET reserved_usd=(SELECT COALESCE(SUM(reserved_usd),0) FROM run_nodes WHERE run_id=?),spent_usd=spent_usd+?,updated_at=? WHERE id=?")
        .run(runId, child.spentUsd, now, runId);
      await this.event(db, runId, "run.subline", { node: nodeId, child: child.id, state: ok ? "DONE" : "FAILED" }, now);
      return this.nodeWith(db, runId, nodeId);
    });
  }

  async prepareInstances(runId: string, controllerId: string, instanceIds: readonly string[]): Promise<void> {
    await this.db.transaction(async (db) => {
      const run = await this.getWith(db, runId);
      const controller = await this.nodeWith(db, runId, controllerId);
      if (run.state !== "RUNNING" || controller.state !== "WAITING") throw new FactoryError("RUN_STATE_INVALID", "动态节点不能展开", { runId, nodeId: controllerId, state: controller.state });
      const now = this.now();
      const next = await db.query<{ ord: number }>("SELECT COALESCE(MAX(ord), -1) + 1 AS ord FROM run_nodes WHERE run_id=?").get(runId);
      let ordinal = Number(next?.ord ?? 0);
      for (const nodeId of instanceIds) {
        const existing = await db.query("SELECT 1 FROM run_nodes WHERE run_id=? AND node_id=?").get(runId, nodeId);
        if (existing) continue;
        await db.query("INSERT INTO run_nodes(run_id,node_id,ord,state,updated_at) VALUES (?,?,?,'WAITING',?)").run(runId, nodeId, ordinal, now);
        ordinal += 1;
      }
      await this.event(db, runId, "run.instances", { node: controllerId, count: instanceIds.length }, now);
    });
  }

  async skipNode(runId: string, nodeId: string, params?: JsonObject): Promise<RunNode> {
    return this.db.transaction(async (db) => {
      const run = await this.getWith(db, runId);
      const node = await this.nodeWith(db, runId, nodeId);
      if (!["RUNNING", "FAILING", "CANCELLING"].includes(run.state) || node.state !== "WAITING") throw new FactoryError("RUN_STATE_INVALID", "节点不能跳过", { runId, nodeId, state: node.state });
      const now = this.now();
      await db.query("UPDATE run_nodes SET state='SKIPPED',outputs='{}',params=COALESCE(?,params),reserved_usd=0,updated_at=? WHERE run_id=? AND node_id=?")
        .run(params === undefined ? null : canonicalJson(params), now, runId, nodeId);
      await db.query("UPDATE runs SET reserved_usd=(SELECT COALESCE(SUM(reserved_usd),0) FROM run_nodes WHERE run_id=?),updated_at=? WHERE id=?")
        .run(runId, now, runId);
      await this.event(db, runId, "run.node", { node: nodeId, from: node.state, to: "SKIPPED" }, now);
      return this.nodeWith(db, runId, nodeId);
    });
  }

  async failNode(runId: string, nodeId: string, error: JsonObject): Promise<RunNode> {
    return this.db.transaction(async (db) => {
      const run = await this.getWith(db, runId);
      const node = await this.nodeWith(db, runId, nodeId);
      if (run.state !== "RUNNING" || node.state !== "WAITING") throw new FactoryError("RUN_STATE_INVALID", "节点不能失败", { runId, nodeId, state: node.state });
      const now = this.now();
      await db.query("UPDATE run_nodes SET state='FAILED',outputs='{}',error=?,reserved_usd=0,updated_at=? WHERE run_id=? AND node_id=?")
        .run(canonicalJson(error), now, runId, nodeId);
      await this.event(db, runId, "run.node", { node: nodeId, from: node.state, to: "FAILED", error }, now);
      return this.nodeWith(db, runId, nodeId);
    });
  }

  async events(id: string, afterSeq = 0): Promise<RunEvent[]> {
    await this.get(id);
    const rows = await this.db.query<{ seq: number; id: string; kind: string; at: string; data: string }>("SELECT seq,id,kind,at,data FROM events WHERE run_id=? AND seq>? ORDER BY seq").all(id, afterSeq);
    return rows.map(({ data, ...row }) => ({ ...row, runId: id, data: JSON.parse(data) }));
  }

  private async nodeWith(db: AsyncStateDatabase, runId: string, nodeId: string): Promise<RunNode> {
    const row = await db.query<NodeRow>("SELECT * FROM run_nodes WHERE run_id=? AND node_id=?").get(runId, nodeId);
    if (!row) throw new FactoryError("NODE_NOT_FOUND", "找不到 run 节点", { runId, nodeId });
    return decodeNode(row);
  }

  async transition(id: string, state: RunState, reason?: string, outputs?: PortIds, error?: JsonObject): Promise<Run> {
    return this.transitionLocked(id, state, reason, outputs, error);
  }

  async transitionFrom(id: string, previous: RunState, state: RunState, reason?: string, outputs?: PortIds, error?: JsonObject): Promise<Run> {
    return this.transitionLocked(id, state, reason, outputs, error, previous);
  }

  private async transitionLocked(id: string, state: RunState, reason?: string, outputs?: PortIds, error?: JsonObject, previous?: RunState): Promise<Run> {
    return this.db.transaction(async (db) => {
      const run = await this.getForUpdate(db, id);
      if (previous !== undefined && run.state !== previous) return run;
      if (run.state === "FAILED" || !transitions[run.state].includes(state)) throw new FactoryError("RUN_STATE_INVALID", "run 状态迁移不合法", { runId: id, from: run.state, to: state });
      const now = this.now();
      await db.query("UPDATE runs SET state=?,outputs=COALESCE(?,outputs),error=COALESCE(?,error),updated_at=? WHERE id=?")
        .run(state, outputs === undefined ? null : canonicalJson(outputs), error === undefined ? null : canonicalJson(error), now, id);
      await this.event(db, id, "run.state", { from: run.state, to: state, ...(reason ? { reason } : {}), ...(outputs ? { outputs } : {}) }, now);
      return this.getWith(db, id);
    });
  }

  private async event(db: AsyncStateDatabase, runId: string, kind: string, data: JsonObject, at: string): Promise<void> {
    await db.query(advanceLegacyEventSequence).run();
    const row = await db.query<{ coordination: string | null; trigger: string; line: string }>("SELECT coordination,trigger,line FROM runs WHERE id=?").get(runId);
    let coordination: CoordinationSpec | undefined;
    if (row?.coordination) {
      try { coordination = JSON.parse(row.coordination) as CoordinationSpec; } catch { coordination = undefined; }
    }
    await db.query(insertLegacyEvent).run(this.ids.new("event"), at, kind, null,
      canonicalJson(coordination ? { ...data, coordination_id: runId, context_ref: coordination.contextRef } : data), runId);
    if (coordination && (kind === "run.created" || kind === "run.state")) {
      const terminal = data.to === "SUCCEEDED" ? "collaboration.completed" : data.to === "FAILED" ? "collaboration.failed" : data.to === "CANCELLED" ? "collaboration.cancelled" : undefined;
      if (kind === "run.created" || terminal) {
        let trigger: JsonObject = {};
        try { trigger = JSON.parse(row?.trigger ?? "{}"); } catch { trigger = {}; }
        await this.coordinationEvent(db, terminal ?? "collaboration.started", {
          coordination_id: runId, context_ref: coordination.contextRef, run_id: runId, line: row?.line ?? "",
          ...(typeof trigger.objective_id === "string" ? { objective_id: trigger.objective_id } : {}),
          ...(typeof trigger.cycle_id === "string" ? { cycle_id: trigger.cycle_id } : {}),
          ...(terminal ? { state: data.to } : {}),
        }, at);
      }
    }
  }

  private async coordinationEvent(db: AsyncStateDatabase, type: string, data: JsonObject, at: string): Promise<void> {
    try {
      const sequence = await db.query<{ value: number | string | bigint }>("SELECT value FROM business_sequences WHERE name='business_events'").get();
      if (!sequence) return;
      const maximum = Number((await db.query<{ value: number | string | bigint }>("SELECT COALESCE(MAX(seq),0) AS value FROM business_events").get())?.value ?? 0);
      const next = Math.max(Number(sequence.value), maximum) + 1;
      await db.query("UPDATE business_sequences SET value=? WHERE name='business_events'").run(next);
      await db.query("INSERT INTO business_events(seq,id,type,data,created_at) VALUES (?,?,?,?,?)")
        .run(next, this.ids.new("event"), type, canonicalJson(data), at);
    } catch (error) {
      const detail = error && typeof error === "object" && "detail" in error ? (error as { detail?: { reason?: unknown } }).detail?.reason : undefined;
      if (/no such table|does not exist|unknown table|unknown column|business_sequences|business_events/i.test(String(detail ?? error))) return;
      throw error;
    }
  }
}
