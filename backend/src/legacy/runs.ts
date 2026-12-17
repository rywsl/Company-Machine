import type { StateDatabase } from "../state-database";
import { FactoryError } from "./errors";
import { canonicalJson, digestBytes, utcIso, type Clock, type IdSource } from "./foundation";
import type { Job } from "./jobs";
import { attachedPlanNodes } from "./dynamic-plan";
import { RunPlan, type CoordinationSpec } from "./runplan";
import { ensureColumn } from "./schema";
import { insertIgnore } from "../sql";
import { ensureRegistryRunIndexes } from "../sqlite-business-indexes";

type JsonObject = Record<string, unknown>;
type PortIds = Record<string, string[]>;
type SinkMode = "execute" | "dry-run";
export type RunState = "PENDING" | "RUNNING" | "FAILING" | "CANCELLING" | "SUCCEEDED" | "FAILED" | "CANCELLED";
export type NodeState = "WAITING" | "SUBMITTED" | "DONE" | "FAILED" | "SKIPPED";

export const runTerminalStates: ReadonlySet<RunState> = new Set(["SUCCEEDED", "FAILED", "CANCELLED"]);
const edges: Record<RunState, RunState[]> = {
  PENDING: ["RUNNING", "CANCELLING"],
  RUNNING: ["FAILING", "CANCELLING", "SUCCEEDED"],
  FAILING: ["FAILED", "RUNNING"],
  CANCELLING: ["CANCELLED"],
  SUCCEEDED: [],
  FAILED: ["RUNNING"],
  CANCELLED: [],
};

export interface Run {
  id: string;
  line: string;
  epoch: string;
  state: RunState;
  planDigest: string;
  inputs: PortIds;
  variants: Record<string, string>;
  budgetCapUsd: number;
  spentUsd: number;
  reservedUsd: number;
  outputs: PortIds;
  error: JsonObject | null;
  trigger: JsonObject;
  rebuiltFrom: string | null;
  useCache: boolean;
  sinkMode: SinkMode;
  coordination?: CoordinationSpec;
  createdAt: string;
  updatedAt: string;
}

export interface RunNode {
  runId: string;
  nodeId: string;
  state: NodeState;
  jobId: string | null;
  cacheHit: boolean;
  outputs: PortIds;
  params: JsonObject | null;
  reservedUsd: number;
  error: JsonObject | null;
  updatedAt: string;
}

export interface RunEvent {
  seq: number;
  id: string;
  runId: string;
  kind: string;
  at: string;
  data: JsonObject;
}

interface RunOptions {
  inputs: Record<string, string | readonly string[]>;
  variants?: Record<string, string>;
  budgetCapUsd?: number;
  trigger?: JsonObject;
  rebuiltFrom?: string;
  useCache?: boolean;
  sinkMode?: SinkMode;
  coordination?: CoordinationSpec;
}

type RunPatch = Partial<Pick<Run, "error" | "outputs">> & { reason?: string };
type RunRow = {
  id: string; line: string; epoch: string; state: RunState; plan_digest: string;
  inputs: string; variants: string; budget_cap_usd: number; spent_usd: number; reserved_usd: number;
  outputs: string; error: string | null; trigger: string; rebuilt_from: string | null; use_cache: number | string | boolean;
  sink_mode: SinkMode; coordination: string | null; created_at: string; updated_at: string;
};
type NodeRow = {
  run_id: string; node_id: string; state: NodeState; job_id: string | null; cache_hit: number | string | boolean;
  outputs: string; params: string | null; reserved_usd: number; error: string | null; updated_at: string;
};

function decodeRun(row: RunRow): Run {
  return {
    id: row.id, line: row.line, epoch: row.epoch, state: row.state, planDigest: row.plan_digest,
    inputs: JSON.parse(row.inputs), variants: JSON.parse(row.variants), budgetCapUsd: Number(row.budget_cap_usd),
    spentUsd: Number(row.spent_usd), reservedUsd: Number(row.reserved_usd), outputs: JSON.parse(row.outputs),
    error: row.error === null ? null : JSON.parse(row.error), trigger: JSON.parse(row.trigger),
    rebuiltFrom: row.rebuilt_from, useCache: row.use_cache === true || row.use_cache === 1 || row.use_cache === "1", sinkMode: row.sink_mode,
    ...(row.coordination ? { coordination: JSON.parse(row.coordination) as CoordinationSpec } : {}),
    createdAt: row.created_at, updatedAt: row.updated_at,
  };
}

function decodeNode(row: NodeRow): RunNode {
  return {
    runId: row.run_id, nodeId: row.node_id, state: row.state, jobId: row.job_id, cacheHit: row.cache_hit === true || row.cache_hit === 1 || row.cache_hit === "1",
    outputs: JSON.parse(row.outputs), params: row.params === null ? null : JSON.parse(row.params), reservedUsd: Number(row.reserved_usd),
    error: row.error === null ? null : JSON.parse(row.error), updatedAt: row.updated_at,
  };
}

function budgetCap(plan: RunPlan, given: number | undefined, inherited?: number): number {
  if (given !== undefined && (!Number.isFinite(given) || given <= 0 || (plan.budgetCapUsd !== null && given > plan.budgetCapUsd))) {
    throw new FactoryError("RUN_BUDGET_INVALID", "run 预算必须大于 0 且在产线上限内", { budgetUsd: given, capUsd: plan.budgetCapUsd });
  }
  const cap = given ?? inherited ?? plan.budgetCapUsd;
  if (cap === null) throw new FactoryError("RUN_BUDGET_REQUIRED", "产线需要预算上限", { line: plan.line });
  if (!Number.isFinite(cap) || cap < 0 || (plan.budgetCapUsd !== null && cap > plan.budgetCapUsd)) {
    throw new FactoryError("RUN_BUDGET_INVALID", "产线预算不合法", { capUsd: cap, lineCapUsd: plan.budgetCapUsd });
  }
  return cap;
}

function normalizeInputs(plan: RunPlan, provided: RunOptions["inputs"]): PortIds {
  const inputs = Object.fromEntries(Object.entries(provided).map(([port, ids]) => [port, typeof ids === "string" ? [ids] : ids]));
  const problems: Array<{ port: string; reason: string }> = [];
  for (const [port, type] of Object.entries(plan.inputs)) {
    if (!Object.hasOwn(inputs, port)) problems.push({ port, reason: "missing" });
    else if (!Array.isArray(inputs[port]) || !inputs[port].length || (!type.startsWith("list<") && inputs[port].length !== 1)
      || inputs[port].some((id) => typeof id !== "string" || !id)) problems.push({ port, reason: "cardinality" });
  }
  for (const port of Object.keys(inputs)) {
    if (!Object.hasOwn(plan.inputs, port)) problems.push({ port, reason: "extra" });
  }
  if (problems.length) throw new FactoryError("RUN_INPUT_INVALID", "产线输入不合法", { problems });
  return Object.fromEntries(Object.entries(inputs).map(([port, ids]) => [port, [...ids]]));
}

export class RunStore {
  constructor(readonly db: StateDatabase, readonly clock: Clock, readonly ids: IdSource) {
    db.transaction(() => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS runs (
          id TEXT PRIMARY KEY, line TEXT NOT NULL, epoch TEXT NOT NULL, state TEXT NOT NULL,
          plan TEXT NOT NULL, plan_digest TEXT NOT NULL, inputs TEXT NOT NULL, variants TEXT NOT NULL DEFAULT '{}',
          budget_cap_usd REAL NOT NULL, spent_usd REAL NOT NULL DEFAULT 0, reserved_usd REAL NOT NULL DEFAULT 0,
          outputs TEXT NOT NULL DEFAULT '{}', error TEXT, trigger TEXT NOT NULL, rebuilt_from TEXT REFERENCES runs(id),
          use_cache INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
          sink_mode TEXT NOT NULL DEFAULT 'execute', coordination TEXT
        );
        CREATE INDEX IF NOT EXISTS runs_state_id ON runs(state, id);
        CREATE TABLE IF NOT EXISTS run_nodes (
          run_id TEXT NOT NULL REFERENCES runs(id), node_id TEXT NOT NULL, ord INTEGER NOT NULL,
          state TEXT NOT NULL, job_id TEXT, cache_hit INTEGER NOT NULL DEFAULT 0, outputs TEXT NOT NULL DEFAULT '{}',
          params TEXT, reserved_usd REAL NOT NULL DEFAULT 0, error TEXT, updated_at TEXT NOT NULL,
          PRIMARY KEY (run_id, node_id)
        );
        CREATE INDEX IF NOT EXISTS run_nodes_order ON run_nodes(run_id, ord);
        CREATE INDEX IF NOT EXISTS run_nodes_state ON run_nodes(run_id, state);
        CREATE TABLE IF NOT EXISTS run_node_jobs (
          run_id TEXT NOT NULL, node_id TEXT NOT NULL, job_id TEXT NOT NULL, created_at TEXT NOT NULL,
          PRIMARY KEY (run_id, node_id, job_id)
        );
        CREATE TABLE IF NOT EXISTS run_plan_attachments (
          run_id TEXT NOT NULL REFERENCES runs(id), node_id TEXT NOT NULL,
          plan TEXT NOT NULL, digest TEXT NOT NULL,
          PRIMARY KEY (run_id, node_id)
        );
        CREATE TABLE IF NOT EXISTS events (
          seq INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, at TEXT NOT NULL,
          kind TEXT NOT NULL, job_id TEXT, data TEXT NOT NULL, run_id TEXT
        );
        CREATE TABLE IF NOT EXISTS legacy_sequences (name TEXT PRIMARY KEY, value INTEGER NOT NULL);
      `);
      if (!db.query("SELECT 1 FROM legacy_sequences WHERE name = 'events'").get()) {
        db.query("INSERT INTO legacy_sequences(name,value) SELECT 'events',COALESCE(MAX(seq),0) FROM events").run();
      }
      const eventMax = Number(db.query<{ value: number }>("SELECT COALESCE(MAX(seq),0) AS value FROM events").get()?.value ?? 0);
      if (Number(db.query<{ value: number }>("SELECT value FROM legacy_sequences WHERE name='events'").get()?.value ?? 0) < eventMax) {
        db.query("UPDATE legacy_sequences SET value=? WHERE name='events'").run(eventMax);
      }
      ensureColumn(db, "runs", "sink_mode", "TEXT NOT NULL DEFAULT 'execute'");
      ensureColumn(db, "runs", "coordination", "TEXT");
      ensureColumn(db, "events", "run_id", "TEXT");
      db.exec("CREATE INDEX IF NOT EXISTS events_run ON events(run_id, seq)");
      ensureRegistryRunIndexes(db);
    }).immediate();
  }

  create(plan: RunPlan, options: RunOptions): Run {
    const inputs = normalizeInputs(plan, options.inputs);
    const variants = options.variants ?? {};
    const steps = new Set(plan.nodes.filter((node) => !node.implicit).map((node) => node.step));
    for (const [step, variant] of Object.entries(variants)) {
      if (!steps.has(step) || typeof variant !== "string" || !variant) {
        throw new FactoryError("RUN_INPUT_INVALID", "产线 variant 不合法", { step });
      }
    }
    const sinkMode = options.sinkMode ?? "execute";
    if (sinkMode !== "execute" && sinkMode !== "dry-run") throw new FactoryError("RUN_INPUT_INVALID", "sinkMode 不合法", { sinkMode });
    const trigger = options.trigger ?? { on: "manual", by: "" };
    const wire = canonicalJson(plan.toJSON());
    const digest = digestBytes(new TextEncoder().encode(wire));
    return this.db.transaction(() => {
      const previous = options.rebuiltFrom ? this.get(options.rebuiltFrom) : undefined;
      if (previous && (previous.line !== plan.line || !runTerminalStates.has(previous.state))) this.invalidState(previous, "rebuild");
      const cap = budgetCap(plan, options.budgetCapUsd, previous?.budgetCapUsd);
      const coordination = options.coordination ?? plan.coordination;
      if (coordination && (!Number.isSafeInteger(coordination.maxRounds) || coordination.maxRounds < 1
        || !Number.isSafeInteger(coordination.maxSteps) || coordination.maxSteps < 1
        || !Number.isFinite(coordination.budgetUsd) || coordination.budgetUsd < 0 || coordination.budgetUsd > cap)) {
        throw new FactoryError("RUN_BUDGET_INVALID", "协作包络预算或边界超出 run 上限", { runId: plan.line, budgetUsd: coordination.budgetUsd, capUsd: cap });
      }
      const id = this.ids.new("r");
      const now = this.now();
      this.db.query(`
        INSERT INTO runs (id, line, epoch, state, plan, plan_digest, inputs, variants,
                           budget_cap_usd, trigger, rebuilt_from, use_cache, created_at, updated_at, sink_mode, coordination)
        VALUES (?, ?, ?, 'PENDING', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(id, plan.line, plan.epoch, wire, digest, canonicalJson(inputs), canonicalJson(variants),
        cap, canonicalJson(trigger), options.rebuiltFrom ?? null, Number(options.useCache ?? true), now, now, sinkMode,
        coordination ? canonicalJson(coordination) : null);
      const insert = this.db.query(`
        INSERT INTO run_nodes (run_id, node_id, ord, state, updated_at)
        VALUES (?, ?, ?, 'WAITING', ?)
      `);
      plan.nodes.forEach((node, ordinal) => insert.run(id, node.id, ordinal, now));
      this.event(id, "run.created", {
        line: plan.line, epoch: plan.epoch, plan_digest: digest, inputs, budget_cap_usd: cap, trigger,
        ...(coordination ? { coordination } : {}),
      }, now);
      return this.get(id);
    }).immediate();
  }

  get(id: string): Run {
    const row = this.db.query<RunRow>("SELECT * FROM runs WHERE id = ?").get(id);
    if (!row) throw new FactoryError("RUN_NOT_FOUND", "找不到 run " + id, { runId: id });
    return decodeRun(row);
  }

  list(state?: RunState): Run[] {
    const rows = state === undefined
      ? this.db.query<RunRow>("SELECT * FROM runs ORDER BY id").all()
      : this.db.query<RunRow>("SELECT * FROM runs WHERE state = ? ORDER BY id").all(state);
    return rows.map(decodeRun);
  }

  plan(id: string): RunPlan {
    const row = this.db.query<{ line: string; epoch: string; plan: string; plan_digest: string }>(
      "SELECT line, epoch, plan, plan_digest FROM runs WHERE id = ?",
    ).get(id);
    if (!row) throw new FactoryError("RUN_NOT_FOUND", "找不到 run " + id, { runId: id });
    const digest = digestBytes(new TextEncoder().encode(row.plan));
    try {
      const plan = RunPlan.fromJSON(JSON.parse(row.plan));
      if (digest !== row.plan_digest || plan.line !== row.line || plan.epoch !== row.epoch) throw new Error("计划摘要或标识不匹配");
      return plan;
    } catch (error) {
      throw new FactoryError("RUN_PLAN_INVALID", "无法恢复 run 的持久化计划", { runId: id, reason: String(error) });
    }
  }

  executionPlan(run: Run): RunPlan {
    const original = this.plan(run.id);
    if (!original.nodes.some((node) => node.role === "planner")) return original;
    const attachments = this.db.query<{ node_id: string; plan: string; digest: string }>(`
      SELECT node_id, plan, digest FROM run_plan_attachments WHERE run_id = ? ORDER BY node_id
    `).all(run.id);
    if (!attachments.length) return original;
    const appended = attachments.flatMap((row) => {
      try {
        const plan = RunPlan.fromJSON(JSON.parse(row.plan));
        const digest = digestBytes(new TextEncoder().encode(row.plan));
        if (plan.line === run.line && plan.epoch === run.epoch && digest === row.digest) return attachedPlanNodes(row.node_id, plan);
      } catch {
        // The persisted attachment is reported using its owning Run and node.
      }
      throw new FactoryError("RUN_PLAN_INVALID", "无法恢复 planner 附加计划", { run: run.id, node: row.node_id });
    });
    return new RunPlan({ ...original, nodes: [...original.nodes, ...appended] });
  }

  plannerNode(runId: string, jobId: string): RunNode | null {
    const row = this.db.query<NodeRow>("SELECT * FROM run_nodes WHERE run_id = ? AND job_id = ? AND state = 'SUBMITTED'").get(runId, jobId);
    return row ? decodeNode(row) : null;
  }

  attachPlannerOutput(run: Run, node: RunNode, job: Job, beanId: string, plan: RunPlan): void {
    this.db.transaction(() => {
      if (job.state !== "SEALED" || job.epoch !== run.epoch || plan.epoch !== run.epoch || plan.line !== run.line || run.state !== "RUNNING") {
        this.invalidState(run, "attach_plan", node);
      }
      const now = this.now();
      const wire = canonicalJson(plan.toJSON());
      const digest = digestBytes(new TextEncoder().encode(wire));
      this.db.query("INSERT INTO run_plan_attachments (run_id, node_id, plan, digest) VALUES (?, ?, ?, ?)")
        .run(run.id, node.nodeId, wire, digest);
      const first = this.db.query<{ ord: number }>("SELECT COALESCE(MAX(ord), -1) + 1 AS ord FROM run_nodes WHERE run_id = ?").get(run.id)!.ord;
      const reserves = new Map<string, number>();
      const owners = new Map(plan.nodes.flatMap((member) => member.map?.family.map(({ id }) => [id, member.id] as const) ?? []));
      for (const [id, usd] of plan.budgetItems) {
        const owner = owners.get(id) ?? id;
        reserves.set(`${node.nodeId}/${owner}`, (reserves.get(`${node.nodeId}/${owner}`) ?? 0) + usd);
      }
      const insert = this.db.query("INSERT INTO run_nodes (run_id, node_id, ord, state, reserved_usd, updated_at) VALUES (?, ?, ?, 'WAITING', ?, ?)");
      attachedPlanNodes(node.nodeId, plan).forEach(({ id }, index) => {
        const reserve = reserves.get(id) ?? 0;
        insert.run(run.id, id, first + index, reserve, now);
        if (reserve) this.budgetEvent(run, id, reserve, 0, now);
      });
      this.settleNode(run.id, node.nodeId, job);
      this.event(run.id, "run.plan", { node: node.nodeId, plan: beanId, digest }, now);
    }).immediate();
  }

  nodes(id: string): RunNode[] {
    this.get(id);
    return this.db.query<NodeRow>("SELECT * FROM run_nodes WHERE run_id = ? ORDER BY ord").all(id).map(decodeNode);
  }

  node(runId: string, nodeId: string): RunNode {
    const row = this.db.query<NodeRow>("SELECT * FROM run_nodes WHERE run_id = ? AND node_id = ?").get(runId, nodeId);
    if (!row) throw new FactoryError("NODE_NOT_FOUND", "找不到 run 节点", { runId, nodeId });
    return decodeNode(row);
  }

  events(id: string, afterSeq = 0): RunEvent[] {
    this.get(id);
    const rows = this.db.query<{ seq: number; id: string; kind: string; at: string; data: string }>(
      "SELECT seq, id, kind, at, data FROM events WHERE run_id = ? AND seq > ? ORDER BY seq",
    ).all(id, afterSeq);
    return rows.map(({ data, ...row }) => ({ ...row, runId: id, data: JSON.parse(data) }));
  }

  jobHistory(runId: string, nodeId: string): string[] {
    this.node(runId, nodeId);
    return this.db.query<{ job_id: string }>(
      "SELECT job_id FROM run_node_jobs WHERE run_id = ? AND node_id = ? ORDER BY job_id",
    ).all(runId, nodeId).map((row) => row.job_id);
  }

  transition(id: string, state: RunState, patch: RunPatch = {}): Run {
    return this.db.transaction(() => {
      const run = this.get(id);
      if (run.state === "FAILED" || (run.state === "FAILING" && state === "RUNNING")) {
        this.invalidState(run, "transition");
      }
      return this.setRun(run, state, patch, this.now());
    }).immediate();
  }

  submitNode(
    runId: string, nodeId: string, options: { params: JsonObject; reservedUsd: number; reserveFrom?: string }, createJob: () => { id: string },
  ): RunNode {
    return this.db.transaction(() => {
      const run = this.get(runId);
      const node = this.node(runId, nodeId);
      const need = options.reservedUsd;
      if (run.state !== "RUNNING" || node.state !== "WAITING") this.invalidState(run, "submit", node);
      if (!Number.isFinite(need) || need < 0) throw new FactoryError("RUN_BUDGET_INVALID", "节点预算不合法", { runId, nodeId, need });
      const owner = options.reserveFrom ? this.node(runId, options.reserveFrom) : undefined;
      const additional = need - node.reservedUsd;
      if (owner && (owner.state !== "WAITING" || owner.reservedUsd + Number.EPSILON * Math.max(need, owner.reservedUsd) * 8 < additional)) {
        this.invalidState(run, "transfer_reservation", owner);
      }
      if (!owner) this.checkBudget(run, nodeId, additional);
      const params = canonicalJson(options.params);
      const { id: jobId } = createJob();
      const now = this.now();
      this.db.query(`
        UPDATE run_nodes SET state = 'SUBMITTED', job_id = ?, params = ?, reserved_usd = ?, updated_at = ?
        WHERE run_id = ? AND node_id = ?
      `).run(jobId, params, need, now, runId, nodeId);
      this.db.query("INSERT INTO run_node_jobs (run_id, node_id, job_id, created_at) VALUES (?, ?, ?, ?)").run(runId, nodeId, jobId, now);
      if (owner) {
        const remaining = Math.max(0, owner.reservedUsd - Math.max(0, additional));
        this.db.query("UPDATE run_nodes SET reserved_usd = ?, updated_at = ? WHERE run_id = ? AND node_id = ?").run(remaining, now, runId, owner.nodeId);
        this.budgetEvent(run, owner.nodeId, remaining, 0, now);
      }
      const reserved = Math.max(0, run.reservedUsd + (owner ? Math.min(0, additional) : additional));
      this.db.query("UPDATE runs SET reserved_usd = ?, updated_at = ? WHERE id = ?")
        .run(reserved, now, runId);
      this.nodeEvent(node, "SUBMITTED", jobId, now);
      this.budgetEvent(run, nodeId, need, 0, now);
      return this.node(runId, nodeId);
    }).immediate();
  }

  prepareIteration(runId: string, controllerId: string, iterationId: string, remainingBudget: number): void {
    this.prepareInstances(runId, controllerId, [iterationId], remainingBudget);
  }

  prepareInstances(runId: string, controllerId: string, instanceIds: readonly string[], remainingBudget: number): void {
    this.db.transaction(() => {
      const run = this.get(runId);
      const controller = this.node(runId, controllerId);
      if (run.state !== "RUNNING" || controller.state !== "WAITING") this.invalidState(run, "prepare_iteration", controller);
      const now = this.now();
      this.reserveWaiting(run, controller, remainingBudget, now);
      const next = this.db.query<{ ord: number }>("SELECT COALESCE(MAX(ord), -1) + 1 AS ord FROM run_nodes WHERE run_id = ?").get(runId)!.ord;
      const insert = this.db.query("INSERT INTO run_nodes (run_id, node_id, ord, state, updated_at) VALUES (?, ?, ?, 'WAITING', ?)");
      instanceIds.forEach((id, index) => {
        if (!this.db.query("SELECT 1 FROM run_nodes WHERE run_id=? AND node_id=?").get(runId, id)) insert.run(runId, id, next + index, now);
      });
    }).immediate();
  }

  releaseUnusedReservation(runId: string, controllerId: string, budget: number): void {
    this.db.transaction(() => {
      const run = this.get(runId);
      const controller = this.node(runId, controllerId);
      if (run.state !== "RUNNING" || controller.state !== "WAITING") this.invalidState(run, "release_reservation", controller);
      const unused = controller.reservedUsd - budget;
      if (unused <= Number.EPSILON * controller.reservedUsd * 8) return;
      const now = this.now();
      this.db.query("UPDATE run_nodes SET reserved_usd = ?, updated_at = ? WHERE run_id = ? AND node_id = ?").run(budget, now, runId, controllerId);
      this.db.query("UPDATE runs SET reserved_usd = ?, updated_at = ? WHERE id = ?").run(Math.max(0, run.reservedUsd - unused), now, runId);
      this.budgetEvent(run, controllerId, budget, 0, now);
    }).immediate();
  }

  attachSubline(runId: string, nodeId: string, cap: number, start: () => Run): RunNode {
    return this.db.transaction(() => {
      const run = this.get(runId);
      const node = this.node(runId, nodeId);
      if (run.state !== "RUNNING" || node.state !== "WAITING" || node.params?.child_run) this.invalidState(run, "start_subline", node);
      const now = this.now();
      this.reserveWaiting(run, node, cap, now);
      const child = start();
      if (child.epoch !== run.epoch || child.budgetCapUsd !== cap || child.trigger.on !== "subline" || child.trigger.parent !== runId || child.trigger.step !== nodeId) {
        this.invalidState(run, "attach_subline", node);
      }
      this.db.query("UPDATE run_nodes SET params = ?, updated_at = ? WHERE run_id = ? AND node_id = ?")
        .run(canonicalJson({ child_run: child.id }), now, runId, nodeId);
      this.event(runId, "run.subline", { node: nodeId, child: child.id, epoch: child.epoch }, now);
      return this.node(runId, nodeId);
    }).immediate();
  }

  settleSubline(runId: string, nodeId: string, childId: string): RunNode {
    return this.db.transaction(() => {
      const run = this.get(runId);
      const node = this.node(runId, nodeId);
      const child = this.get(childId);
      if (node.state !== "WAITING" || node.params?.child_run !== child.id || child.epoch !== run.epoch || !runTerminalStates.has(child.state)) this.invalidState(run, "settle_subline", node);
      const now = this.now();
      const ok = child.state === "SUCCEEDED";
      const error = ok ? null : { code: "SUBLINE_FAILED", message: "子产线没有成功", detail: { step: nodeId, child: child.id, child_state: child.state } };
      this.setNode(node, ok ? "DONE" : "FAILED", ok ? child.outputs : {}, error, now);
      this.db.query("UPDATE runs SET reserved_usd = ?, spent_usd = spent_usd + ?, updated_at = ? WHERE id = ?")
        .run(Math.max(0, run.reservedUsd - node.reservedUsd), child.spentUsd, now, runId);
      this.budgetEvent(run, nodeId, 0, child.spentUsd, now);
      return this.node(runId, nodeId);
    }).immediate();
  }

  completeCachedNode(
    runId: string, nodeId: string, options: { params: JsonObject }, job: Pick<Job, "id" | "state" | "outputs">,
  ): RunNode {
    return this.db.transaction(() => {
      const run = this.get(runId);
      const node = this.node(runId, nodeId);
      if (job.state === "SEALED" && node.state === "DONE" && node.cacheHit && node.jobId === job.id) return node;
      if (run.state !== "RUNNING" || node.state !== "WAITING" || job.state !== "SEALED") {
        this.invalidState(run, "complete_cached_node", node);
      }
      const now = this.now();
      this.db.query(`
        UPDATE run_nodes SET state = 'DONE', job_id = ?, cache_hit = 1, params = ?, outputs = ?,
                             reserved_usd = 0, error = NULL, updated_at = ?
        WHERE run_id = ? AND node_id = ?
      `).run(job.id, canonicalJson(options.params), canonicalJson(job.outputs), now, runId, nodeId);
      if (!this.db.query("SELECT 1 FROM run_node_jobs WHERE run_id=? AND node_id=? AND job_id=?").get(runId, nodeId, job.id)) {
        this.db.query("INSERT INTO run_node_jobs (run_id, node_id, job_id, created_at) VALUES (?, ?, ?, ?)").run(runId, nodeId, job.id, now);
      }
      this.db.query("UPDATE runs SET reserved_usd = ?, updated_at = ? WHERE id = ?")
        .run(Math.max(0, run.reservedUsd - node.reservedUsd), now, runId);
      this.nodeEvent(node, "DONE", job.id, now, true);
      if (node.reservedUsd) this.budgetEvent(run, nodeId, 0, 0, now);
      return this.node(runId, nodeId);
    }).immediate();
  }

  settleNode(runId: string, nodeId: string, job: Pick<Job, "id" | "state" | "costUsd" | "outputs" | "error">): RunNode {
    return this.db.transaction(() => {
      const run = this.get(runId);
      const node = this.node(runId, nodeId);
      const target = job.state === "SEALED" ? "DONE" : job.state === "DEAD" ? "FAILED" : null;
      if (node.jobId === job.id && node.state === target) return node;
      if (!target || node.state !== "SUBMITTED" || node.jobId !== job.id) this.invalidState(run, "settle", node);
      if (!Number.isFinite(job.costUsd) || job.costUsd < 0 || !Number.isFinite(run.spentUsd + job.costUsd)) {
        throw new FactoryError("RUN_BUDGET_INVALID", "节点结算金额不合法", { runId, nodeId, costUsd: job.costUsd });
      }
      const now = this.now();
      const outputs = target === "DONE" ? job.outputs : {};
      const error = target === "FAILED" ? job.error ?? { code: "JOB_FAILED" } : null;
      this.setNode(node, target, outputs, error, now);
      this.db.query(`
        UPDATE runs SET reserved_usd = (SELECT COALESCE(SUM(reserved_usd), 0) FROM run_nodes WHERE run_id = ?),
                        spent_usd = spent_usd + ?, updated_at = ? WHERE id = ?
      `).run(runId, job.costUsd, now, runId);
      this.budgetEvent(run, nodeId, 0, job.costUsd, now);
      return this.node(runId, nodeId);
    }).immediate();
  }

  failNode(runId: string, nodeId: string, error: JsonObject): RunNode {
    return this.changeWaitingNode(runId, nodeId, "FAILED", error);
  }

  skipNode(runId: string, nodeId: string): RunNode {
    return this.changeWaitingNode(runId, nodeId, "SKIPPED", null);
  }

  completeSwitch(runId: string, nodeId: string, selected: string): RunNode {
    return this.changeWaitingNode(runId, nodeId, "DONE", null, { selected });
  }

  completeAggregate(runId: string, nodeId: string, outputs: PortIds): RunNode {
    return this.changeWaitingNode(runId, nodeId, "DONE", null, undefined, outputs);
  }

  cancel(id: string, by: string): Run {
    return this.transition(id, "CANCELLING", {
      reason: "cancel by=" + by, error: { code: "RUN_CANCELLED", message: "run 已取消", by },
    });
  }

  retryNode(id: string, nodeId: string, by: string): Run {
    return this.db.transaction(() => {
      const run = this.get(id);
      const node = this.node(id, nodeId);
      if ((run.state !== "FAILED" && run.state !== "FAILING") || node.state !== "FAILED") this.invalidState(run, "retry_node", node);
      const now = this.now();
      this.db.query(`
        UPDATE run_nodes SET state = 'WAITING', job_id = NULL, cache_hit = 0, outputs = '{}',
                             params = NULL, reserved_usd = 0, error = NULL, updated_at = ?
        WHERE run_id = ? AND (node_id = ? OR state = 'SKIPPED')
      `).run(now, id, nodeId);
      this.nodeEvent(node, "WAITING", null, now);
      return this.setRun(run, "RUNNING", { reason: "retry_node by=" + by, error: null }, now);
    }).immediate();
  }

  private setRun(run: Run, state: RunState, patch: RunPatch, now: string): Run {
    if (!edges[run.state]?.includes(state)) this.invalidState(run, "transition");
    if (runTerminalStates.has(state)) {
      const active = this.db.query<NodeRow>(
        "SELECT * FROM run_nodes WHERE run_id = ? AND state IN ('SUBMITTED', 'WAITING', 'FAILED') ORDER BY ord",
      ).all(run.id).map(decodeNode);
      if (active.some((node) => node.state === "SUBMITTED" || (node.state === "WAITING" && node.params?.child_run)) || (state === "SUCCEEDED" && active.length)) {
        this.invalidState(run, "finish");
      }
      for (const node of active.filter((node) => node.state === "WAITING")) {
        this.setNode(node, "SKIPPED", {}, null, now);
        if (node.reservedUsd) this.budgetEvent(run, node.nodeId, 0, 0, now);
      }
      this.db.query("UPDATE runs SET reserved_usd = 0 WHERE id = ?").run(run.id);
    }
    const error = patch.error === undefined ? run.error : patch.error;
    const outputs = patch.outputs ?? run.outputs;
    this.db.query("UPDATE runs SET state = ?, error = ?, outputs = ?, updated_at = ? WHERE id = ?")
      .run(state, error === null ? null : canonicalJson(error), canonicalJson(outputs), now, run.id);
    this.event(run.id, "run.state", { from: run.state, to: state, reason: patch.reason ?? "", error }, now);
    if (state === "SUCCEEDED") this.event(run.id, "run.done", { outputs }, now);
    return this.get(run.id);
  }

  private changeWaitingNode(runId: string, nodeId: string, state: "FAILED" | "SKIPPED" | "DONE", error: JsonObject | null, params?: JsonObject, outputs: PortIds = {}): RunNode {
    return this.db.transaction(() => {
      const run = this.get(runId);
      const node = this.node(runId, nodeId);
      if (node.state !== "WAITING" || run.state !== "RUNNING") this.invalidState(run, "change_node", node);
      const now = this.now();
      this.setNode(node, state, outputs, error, now);
      if (params) this.db.query("UPDATE run_nodes SET params = ? WHERE run_id = ? AND node_id = ?").run(canonicalJson(params), runId, nodeId);
      this.db.query("UPDATE runs SET reserved_usd = ?, updated_at = ? WHERE id = ?").run(Math.max(0, run.reservedUsd - node.reservedUsd), now, runId);
      if (node.reservedUsd) this.budgetEvent(run, nodeId, 0, 0, now);
      return this.node(runId, nodeId);
    }).immediate();
  }

  private checkBudget(run: Run, nodeId: string, need: number): void {
    // CLI-backed PostgreSQL/MySQL providers expose tabular numerics as text.
    // Normalize at this arithmetic boundary so a provider representation can
    // never turn `0 + 0 + need` into string concatenation and a false budget
    // rejection.
    const spent = Number(run.spentUsd);
    const reserved = Number(run.reservedUsd);
    const cap = Number(run.budgetCapUsd);
    const projected = spent + reserved + need;
    const rounding = Number.EPSILON * Math.max(Math.abs(projected), Math.abs(cap)) * 4;
    if (!Number.isFinite(projected) || !Number.isFinite(cap) || projected - cap > rounding) {
      throw new FactoryError("RUN_BUDGET_EXHAUSTED", "预留会超出 run 预算", {
        runId: run.id, node: nodeId, spent, reserved, need, cap,
      });
    }
  }

  private reserveWaiting(run: Run, node: RunNode, budget: number, now: string): void {
    if (!Number.isFinite(budget) || budget < 0) throw new FactoryError("RUN_BUDGET_INVALID", "控制节点预算不合法", { runId: run.id, node: node.nodeId, budget });
    const need = budget - node.reservedUsd;
    if (need <= Number.EPSILON * budget * 8) return;
    this.checkBudget(run, node.nodeId, need);
    this.db.query("UPDATE run_nodes SET reserved_usd = ?, updated_at = ? WHERE run_id = ? AND node_id = ?").run(budget, now, run.id, node.nodeId);
    this.db.query("UPDATE runs SET reserved_usd = reserved_usd + ?, updated_at = ? WHERE id = ?").run(need, now, run.id);
    this.budgetEvent(run, node.nodeId, budget, 0, now);
  }

  private setNode(node: RunNode, state: NodeState, outputs: PortIds, error: JsonObject | null, now: string): void {
    this.db.query(`
      UPDATE run_nodes SET state = ?, outputs = ?, error = ?, reserved_usd = 0, updated_at = ?
      WHERE run_id = ? AND node_id = ?
    `).run(state, canonicalJson(outputs), error === null ? null : canonicalJson(error), now, node.runId, node.nodeId);
    this.nodeEvent(node, state, node.jobId, now);
  }

  private invalidState(run: Run, op: string, node?: RunNode): never {
    throw new FactoryError("RUN_STATE_INVALID", "当前运行状态不允许此操作", {
      runId: run.id, state: run.state, op, ...(node && { node: node.nodeId, nodeState: node.state }),
    });
  }

  private now(): string { return utcIso(this.clock.now()); }

  private event(runId: string, kind: string, data: JsonObject, at: string): void {
    const dialect = this.db.dialect === "postgres" ? "postgres" : this.db.dialect === "mysql" ? "mysql" : "sqlite";
    this.db.query(insertIgnore(dialect, "legacy_sequences", ["name", "value"], ["name"], ["?", "?"])).run("events", 0);
    const current = Number(this.db.query<{ value: number }>(dialect === "postgres" || dialect === "mysql"
      ? "SELECT value FROM legacy_sequences WHERE name=? FOR UPDATE"
      : "SELECT value FROM legacy_sequences WHERE name=?").get("events")?.value ?? 0);
    const maximum = Number(this.db.query<{ value: number }>("SELECT COALESCE(MAX(seq),0) AS value FROM events").get()?.value ?? 0);
    let seq = Math.max(current, maximum) + 1;
    const eventId = this.ids.new("ev");
    const insert = insertIgnore(dialect, "events", ["seq", "id", "at", "kind", "data", "run_id"], ["seq"], ["?", "?", "?", "?", "?", "?"]);
    const row = this.db.query<{ coordination: string | null; trigger: string; line: string }>("SELECT coordination,trigger,line FROM runs WHERE id=?").get(runId);
    let coordination: CoordinationSpec | undefined;
    if (row?.coordination) {
      try { coordination = JSON.parse(row.coordination) as CoordinationSpec; } catch { coordination = undefined; }
    }
    const payload = canonicalJson(coordination
      ? { ...data, coordination_id: runId, context_ref: coordination.contextRef }
      : data);
    for (let attempt = 0; attempt < 32; attempt += 1) {
      this.db.query("UPDATE legacy_sequences SET value=? WHERE name=?").run(seq, "events");
      this.db.query(insert).run(seq, eventId, at, kind, payload, runId);
      const existing = this.db.query<{ id: string; run_id: string }>("SELECT id,run_id FROM events WHERE seq=?").get(seq);
      if (!existing || existing.id === eventId) {
        if (coordination && (kind === "run.created" || kind === "run.state")) {
          const terminal = data.to === "SUCCEEDED" ? "collaboration.completed" : data.to === "FAILED" ? "collaboration.failed" : data.to === "CANCELLED" ? "collaboration.cancelled" : undefined;
          if (kind === "run.created" || terminal) {
            let trigger: JsonObject = {};
            try { trigger = JSON.parse(row?.trigger ?? "{}"); } catch { trigger = {}; }
            this.coordinationEvent(terminal ?? "collaboration.started", {
              coordination_id: runId, context_ref: coordination.contextRef, run_id: runId, line: row?.line ?? "",
              ...(typeof trigger.objective_id === "string" ? { objective_id: trigger.objective_id } : {}),
              ...(typeof trigger.cycle_id === "string" ? { cycle_id: trigger.cycle_id } : {}),
              ...(terminal ? { state: data.to } : {}),
            }, at);
          }
        }
        return;
      }
      seq += 1;
    }
    throw new FactoryError("RUN_STATE_INVALID", "无法分配唯一 run event 序号", { runId });
  }

  private coordinationEvent(type: string, data: JsonObject, at: string): void {
    try {
      const sequence = this.db.query<{ value: number }>("SELECT value FROM business_sequences WHERE name=?").get("business_events");
      if (!sequence) return;
      const maximum = Number(this.db.query<{ value: number }>("SELECT COALESCE(MAX(seq),0) AS value FROM business_events").get()?.value ?? 0);
      const next = Math.max(Number(sequence.value), maximum) + 1;
      this.db.query("UPDATE business_sequences SET value=? WHERE name=?").run(next, "business_events");
      this.db.query("INSERT INTO business_events(seq,id,type,data,created_at) VALUES (?,?,?,?,?)")
        .run(next, this.ids.new("evt"), type, canonicalJson(data), at);
    } catch {
      // Legacy-only databases may not have the business event journal.
    }
  }

  private nodeEvent(node: RunNode, state: NodeState, jobId: string | null, at: string, cacheHit = node.cacheHit): void {
    this.event(node.runId, "run.node", { node: node.nodeId, from: node.state, to: state, job: jobId, cache_hit: cacheHit }, at);
  }

  private budgetEvent(run: Run, nodeId: string, reservedUsd: number, spentUsd: number, at: string): void {
    this.event(run.id, "run.budget", {
      node: nodeId, reserved_usd: reservedUsd, spent_usd: spentUsd, run_spent_usd: run.spentUsd + spentUsd,
    }, at);
  }
}
