import { FactoryError } from "./legacy/errors";
import { AsyncRunRepository } from "./legacy/async-runs";
import { canaryBucket } from "./legacy/change-rollout";
import { compileDynamicRunPlan } from "./legacy/dynamic-switch";
import { compileEgress } from "./legacy/egress";
import { canonicalBytes, canonicalJson, digestBytes, RandomIds, utcIso, type Clock } from "./legacy/foundation";
import type { Snapshot } from "./legacy/snapshot";
import { ObjectiveContractAuthority } from "./objective-authority";
import { ObjectiveBudgetLedger, objectiveWrite } from "./objective-budget";
import { initializeObjectiveRestoreState, readObjectiveRestoreState, requireObjectiveRestoreAcceptance } from "./objective-grants";
import { readRegistryRunRoute } from "./registry-run-route";
import type { AsyncStateDatabase } from "./state-database";

type ForemanClaim = { cycleId: string; inboxId: string; claimToken: string };
type Task = { id: string; agent: string; line: string; inputs: Record<string, string | string[]> };
type Target = {
  id: string;
  asset_id: string;
  active_cycle: string | null;
  state: string;
  standards: string;
  grant_json: string;
};
type Cycle = { id: string; objective_id: string; state: string; plan_asset: string | null; context: string; created_at: string };
type Grant = { agents: readonly string[]; lines: readonly string[]; expires_at: string; max_cycle_s: number; extensions?: { policies: string[] } };
export type ObjectiveWorkerBinding = { agent_key: string; runtime_key: string; digest: string };
type AssignmentRow = {
  message_id: string;
  cycle_id: string;
  task_id: string;
  plan_asset: string;
  epoch: string;
  payload: string;
  state: string;
  owner: string | null;
  generation: number | string | bigint;
  claim_until: string | null;
};
type Assignment = {
  message_id: string;
  cycle_id: string;
  task_id: string;
  objective_id: string;
  plan_asset: string;
  epoch: string;
  task: Task;
  worker: ObjectiveWorkerBinding;
};
export type ObjectiveWorkerClaim = { assignment: Assignment; owner: string; generation: number; claim_until: string; turn_id: string };
export type ObjectiveTaskResult = {
  kind: "objective_task_result"; objective_id: string; cycle_id: string; task_id: string; run_id: string;
  state: "SUCCEEDED" | "FAILED" | "CANCELLED"; epoch: string; event_id: string; event_seq: number; recorded_at: string;
};
type RunRequest = { line: string; inputs: Record<string, string | string[]>; requestKey: string; cycleId?: string; taskId?: string };
type TerminalTask = Pick<ObjectiveTaskResult, "objective_id" | "cycle_id" | "task_id" | "run_id" | "state" | "epoch"> & {
  message_id: string; spent_usd: number | string;
};
const unsettledTask = `
  SELECT cycle.objective_id,dispatch.cycle_id,dispatch.task_id,dispatch.message_id,runs.id AS run_id,runs.state,runs.epoch,runs.spent_usd
  FROM objective_dispatches AS dispatch
  JOIN objective_cycles AS cycle ON cycle.id=dispatch.cycle_id AND cycle.plan_asset=dispatch.plan_asset
  JOIN objectives AS target ON target.id=cycle.objective_id
  JOIN run_requests AS request ON request.cycle_id=dispatch.cycle_id AND request.task_id=dispatch.task_id
  JOIN runs ON runs.id=request.run_id AND runs.epoch=dispatch.epoch
  JOIN execution_origins AS origin ON origin.kind='run' AND origin.execution_id=runs.id
    AND origin.objective_id=cycle.objective_id AND origin.cycle_id=dispatch.cycle_id AND origin.task_id=dispatch.task_id
  LEFT JOIN objective_task_results AS result ON result.cycle_id=dispatch.cycle_id AND result.task_id=dispatch.task_id
  WHERE dispatch.state IN ('claimed','done') AND runs.state IN ('SUCCEEDED','FAILED','CANCELLED') AND result.run_id IS NULL
    AND EXISTS (SELECT 1 FROM events WHERE events.run_id=runs.id AND events.kind='run.state')
`;
const taskIdPattern = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,127}$/;

function forbidden(id: string, reason: string): never {
  throw new FactoryError("OBJECTIVE_FORBIDDEN", "目标任务操作未获授权", { id, reason });
}

function leaseLost(resource: string, owner: string, generation: number): never {
  throw new FactoryError("LEASE_LOST", "目标任务认领已失效", { resource, owner, generation });
}

function pinWorker(snapshot: Snapshot, task: Task, grant: Grant, cycleId: string): ObjectiveWorkerBinding {
  if (task.agent === "foreman" || !grant.agents.includes(task.agent) || !grant.lines.includes(task.line)
    || !task.line.startsWith("Line:") || !Object.hasOwn(snapshot.docs, task.line)
    || snapshot.doc(task.line).metadata.lifecycle === "retired") forbidden(cycleId, "task-out-of-scope");
  const agents = snapshot.keys("Agent").map((key) => ({ key, document: snapshot.doc(key) }))
    .filter(({ document }) => document.metadata.name === task.agent && (document.metadata.lifecycle ?? "active") === "active")
    .sort((left, right) => Number(right.document.metadata.version) - Number(left.document.metadata.version));
  const worker = agents[0];
  if (!worker?.document.spec.lines?.some((line: string) => snapshot.key("Line", line) === task.line)) forbidden(cycleId, "worker-line-not-authorized");
  const runtimeKey = snapshot.key("OperatorRuntime", worker.document.spec.runtime);
  const runtime = Object.hasOwn(snapshot.docs, runtimeKey) ? snapshot.doc(runtimeKey) : undefined;
  if (!runtimeKey.startsWith("OperatorRuntime:") || runtime?.metadata.lifecycle === "retired" || runtime?.spec.kind !== "agent-cli"
    || !Array.isArray(runtime.spec.invoke?.resume) || !runtime.spec.invoke.resume.length) forbidden(cycleId, "worker-runtime-unavailable");
  return { agent_key: worker.key, runtime_key: runtimeKey, digest: digestBytes(canonicalBytes({ agent: worker.document, runtime })) };
}

function offlineRunPlan(snapshot: Snapshot, task: Task, cycleId: string) {
  const plan = compileDynamicRunPlan(snapshot, task.line);
  const cap = plan.budgetCapUsd;
  if (!plan.nodes.length || cap === null || !Number.isFinite(cap) || cap < 0) forbidden(cycleId, "offline-run-budget-unavailable");
  for (const node of plan.nodes) {
    if (node.kind !== "station" && node.kind !== "converter") forbidden(cycleId, "offline-run-unavailable");
    const station = snapshot.spec(node.station);
    if (!["transform", "converter"].includes(node.role) || !station.machine || !station.operator?.runtime) forbidden(cycleId, "offline-run-unavailable");
    const machine = snapshot.spec(snapshot.key("Machine", station.machine));
    const operator = snapshot.spec(snapshot.key("OperatorRuntime", station.operator.runtime));
    if (machine.form !== "tool" || (machine.runtime?.instance ?? "per_job") !== "per_job" || operator.kind !== "script"
      || compileEgress(snapshot, node.station, {}).network !== "none") forbidden(cycleId, "offline-run-unavailable");
  }
  return { plan, cap };
}

export class ObjectiveTaskDispatchStore {
  private constructor(readonly db: AsyncStateDatabase, readonly clock: Clock,
    readonly assets: ObjectiveContractAuthority, readonly budget: ObjectiveBudgetLedger) {}

  static async open(db: AsyncStateDatabase, clock: Clock) {
    await initializeObjectiveRestoreState(db);
    const schema = db.dialect === "mysql" ? `CREATE TABLE IF NOT EXISTS objective_dispatches (
      cycle_id VARCHAR(128) NOT NULL, task_id VARCHAR(128) NOT NULL, message_id VARCHAR(128) NOT NULL UNIQUE,
      plan_asset VARCHAR(128) NOT NULL, epoch VARCHAR(128) NOT NULL, payload MEDIUMTEXT NOT NULL, state VARCHAR(32) NOT NULL,
      owner VARCHAR(128), generation BIGINT NOT NULL DEFAULT 0, claim_until VARCHAR(64), PRIMARY KEY(cycle_id,task_id)
    )` : `CREATE TABLE IF NOT EXISTS objective_dispatches (
      cycle_id VARCHAR(128) NOT NULL, task_id VARCHAR(128) NOT NULL, message_id VARCHAR(128) NOT NULL UNIQUE,
      plan_asset VARCHAR(128) NOT NULL, epoch VARCHAR(128) NOT NULL, payload TEXT NOT NULL, state VARCHAR(32) NOT NULL,
      owner VARCHAR(128), generation BIGINT NOT NULL DEFAULT 0, claim_until VARCHAR(64), PRIMARY KEY(cycle_id,task_id)
    )`;
    await db.exec(schema);
    await db.exec(`CREATE TABLE IF NOT EXISTS execution_origins (
      kind VARCHAR(32) NOT NULL, execution_id VARCHAR(128) NOT NULL, objective_id VARCHAR(128) NOT NULL,
      cycle_id VARCHAR(128) NOT NULL, task_id VARCHAR(128), parent_kind VARCHAR(32) NOT NULL, parent_id VARCHAR(300) NOT NULL,
      PRIMARY KEY(kind,execution_id)
    )`);
    await db.exec(`CREATE TABLE IF NOT EXISTS run_requests (
      agent VARCHAR(128) NOT NULL, request_key VARCHAR(128) NOT NULL, args_digest VARCHAR(128) NOT NULL, run_id VARCHAR(128) NOT NULL UNIQUE,
      cycle_id VARCHAR(128), task_id VARCHAR(128), PRIMARY KEY(agent,request_key), UNIQUE(cycle_id,task_id)
    )`);
    await db.exec(`CREATE TABLE IF NOT EXISTS objective_task_results (
      cycle_id VARCHAR(128) NOT NULL, task_id VARCHAR(128) NOT NULL, objective_id VARCHAR(128) NOT NULL,
      run_id VARCHAR(128) NOT NULL UNIQUE, state VARCHAR(32) NOT NULL, epoch VARCHAR(128) NOT NULL,
      event_id VARCHAR(128) NOT NULL UNIQUE, event_seq BIGINT NOT NULL, recorded_at VARCHAR(64) NOT NULL,
      PRIMARY KEY(cycle_id,task_id)
    )`);
    return new ObjectiveTaskDispatchStore(db, clock, await ObjectiveContractAuthority.open(db, clock), await ObjectiveBudgetLedger.open(db, clock));
  }

  private async appendBusinessEvent(db: AsyncStateDatabase, type: string, data: Record<string, unknown>): Promise<void> {
    await db.query("UPDATE business_sequences SET value=value+1 WHERE name='business_events'").run();
    const seq = Number((await db.query<{ value: number }>("SELECT value FROM business_sequences WHERE name='business_events'").get())?.value ?? 1);
    await db.query("INSERT INTO business_events(seq,id,type,data,created_at) VALUES (?,?,?,?,?)")
      .run(seq, new RandomIds().new("evt"), type, canonicalJson(data), utcIso(this.clock.now()));
  }

  private async fenceEpoch(db: AsyncStateDatabase, snapshot: Snapshot, id: string) {
    await db.query('UPDATE epoch_pointers SET "commit"="commit" WHERE name=?').run("active");
    await requireObjectiveRestoreAcceptance(db);
    const active = await db.query<{ epoch: string }>('SELECT "commit" AS epoch FROM epoch_pointers WHERE name=?').get("active");
    if (active?.epoch !== snapshot.epoch) throw new FactoryError("ASSET_CONTEXT_STALE", "目标任务的 Registry 已变化", { id });
  }

  private async activeCycle(db: AsyncStateDatabase, snapshot: Snapshot, cycleId: string) {
    const original = await db.query<{ objective_id: string }>("SELECT objective_id FROM objective_cycles WHERE id=?").get(cycleId);
    if (!original) forbidden(cycleId, "cycle-unavailable");
    await db.query("UPDATE objectives SET state=state WHERE id=?").run(original.objective_id);
    const cycle = await db.query<Cycle>("SELECT * FROM objective_cycles WHERE id=? AND objective_id=?").get(cycleId, original.objective_id);
    const target = await db.query<Target>("SELECT * FROM objectives WHERE id=?").get(original.objective_id);
    if (!cycle?.plan_asset || cycle.state !== "executing" || target?.state !== "active" || target.active_cycle !== cycleId) {
      forbidden(cycleId, "cycle-not-executing");
    }
    const grant = JSON.parse(target.grant_json) as Grant;
    const now = this.clock.now().getTime();
    const deadline = Math.min(Date.parse(grant.expires_at), Date.parse(cycle.created_at) + grant.max_cycle_s * 1_000);
    if (!Number.isFinite(deadline) || now >= deadline) forbidden(cycleId, "authorization-stopped");
    if (JSON.parse(cycle.context).epoch !== snapshot.epoch) throw new FactoryError("ASSET_CONTEXT_STALE", "目标计划固定的 Registry 已变化", { id: cycleId });
    const objective = await this.assets.getObjective(target.asset_id, db);
    const { standards_digest: contract } = await this.assets.requireAuthorized(objective.document.data.contract, snapshot, db);
    const policies = Object.fromEntries((grant.extensions?.policies ?? []).map((key) => [key, digestBytes(canonicalBytes(snapshot.doc(key)))]));
    if (canonicalJson({ contract, policies }) !== target.standards) throw new FactoryError("ASSET_CONTEXT_STALE", "目标固定的验收标准已变化", { id: target.id });
    return { cycle, target, grant, deadline, planAsset: cycle.plan_asset };
  }

  private async planTask(db: AsyncStateDatabase, cycleId: string, planAsset: string, taskId: string) {
    await db.query("UPDATE asset_records SET id=id WHERE id=?").run(planAsset);
    const asset = await db.query<{ document: string }>("SELECT document FROM asset_records WHERE id=? AND released_at IS NULL").get(planAsset);
    if (!asset) forbidden(cycleId, "plan-unavailable");
    const document = JSON.parse(asset.document) as { kind: string; data: { cycle_id: string; disposition: string; tasks: Task[] } };
    if ("asset:" + digestBytes(canonicalBytes(document)) !== planAsset || document.kind !== "objective_plan"
      || document.data?.cycle_id !== cycleId || document.data.disposition !== "work") forbidden(cycleId, "plan-unavailable");
    const matches = document.data.tasks.filter(({ id }) => id === taskId);
    const task = matches[0];
    if (matches.length !== 1 || !task) forbidden(cycleId, "task-out-of-scope");
    return task;
  }

  async dispatch(snapshot: Snapshot, claim: ForemanClaim, taskId: string): Promise<Assignment> {
    if (!taskIdPattern.test(taskId)) forbidden(claim.cycleId, "task-out-of-scope");
    return objectiveWrite(this.db, async (db) => {
      await this.fenceEpoch(db, snapshot, claim.cycleId);
      const { cycle, target, grant, planAsset } = await this.activeCycle(db, snapshot, claim.cycleId);
      await db.query("UPDATE foreman_outbox SET status=status WHERE id=?").run(claim.inboxId);
      const foreman = await db.query(
        "SELECT mail.id FROM foreman_outbox AS mail JOIN objective_cycle_inboxes AS link ON link.inbox_id=mail.id WHERE mail.id=? AND link.cycle_id=? AND link.objective_id=? AND mail.status='claimed' AND mail.claim_token=?",
      ).get(claim.inboxId, cycle.id, target.id, claim.claimToken);
      if (!foreman) forbidden(claim.cycleId, "foreman-claim-lost");
      const task = await this.planTask(db, cycle.id, planAsset, taskId);
      return this.stage(db, snapshot, { cycleId: cycle.id, objectiveId: target.id, planAsset, grant }, task);
    });
  }

  async stage(db: AsyncStateDatabase, snapshot: Snapshot, context: { cycleId: string; objectiveId: string; planAsset: string; grant: Grant },
    task: Task, validateWorker?: (snapshot: Snapshot, worker: ObjectiveWorkerBinding) => void): Promise<Assignment> {
    const { cycleId, objectiveId, planAsset, grant } = context;
    if (!taskIdPattern.test(task.id)) forbidden(cycleId, "task-out-of-scope");
    const worker = pinWorker(snapshot, task, grant, cycleId);
    validateWorker?.(snapshot, worker);
    offlineRunPlan(snapshot, task, cycleId);
    const payload = canonicalJson({ task, worker });
    const existing = await db.query<AssignmentRow>("SELECT * FROM objective_dispatches WHERE cycle_id=? AND task_id=?").get(cycleId, task.id);
    let messageId = existing?.message_id;
    if (existing) {
      if (existing.plan_asset !== planAsset || existing.epoch !== snapshot.epoch || existing.payload !== payload) forbidden(cycleId, "assignment-mismatch");
    } else {
      messageId = new RandomIds().new("otask");
      await db.query("INSERT INTO objective_dispatches (cycle_id,task_id,message_id,plan_asset,epoch,payload,state) VALUES (?,?,?,?,?,?,?)")
        .run(cycleId, task.id, messageId, planAsset, snapshot.epoch, payload, "pending");
      const parentId = cycleId + "/" + task.id;
      await db.query("INSERT INTO execution_origins(kind,execution_id,objective_id,cycle_id,task_id,parent_kind,parent_id) VALUES (?,?,?,?,?,?,?)")
        .run("agent_message", messageId, objectiveId, cycleId, task.id, "task", parentId);
    }
    return { message_id: messageId!, cycle_id: cycleId, task_id: task.id, objective_id: objectiveId,
      plan_asset: planAsset, epoch: snapshot.epoch, task, worker };
  }

  async listReady(limit: number): Promise<string[]> {
    const restore = await readObjectiveRestoreState(this.db);
    if (restore && !restore.accepted_at) return [];
    const rows = await this.db.query<{ message_id: string }>(`
      SELECT dispatch.message_id FROM objective_dispatches AS dispatch JOIN objective_cycles AS cycle ON cycle.id=dispatch.cycle_id
      JOIN objectives AS target ON target.id=cycle.objective_id
      WHERE (dispatch.state='pending' OR (dispatch.state='claimed' AND dispatch.claim_until<=?))
        AND cycle.state='executing' AND target.state='active' AND target.active_cycle=cycle.id
        AND NOT EXISTS (SELECT 1 FROM run_requests WHERE cycle_id=dispatch.cycle_id AND task_id=dispatch.task_id)
      ORDER BY dispatch.cycle_id,dispatch.task_id LIMIT ?
    `).all(utcIso(this.clock.now()), limit);
    return rows.map(({ message_id }) => message_id);
  }

  private async readAssignment(db: AsyncStateDatabase, snapshot: Snapshot, messageId: string) {
    await this.fenceEpoch(db, snapshot, messageId);
    const initial = await db.query<{ cycle_id: string }>("SELECT cycle_id FROM objective_dispatches WHERE message_id=?").get(messageId);
    if (!initial) forbidden(messageId, "assignment-unavailable");
    const { target, grant, deadline, planAsset } = await this.activeCycle(db, snapshot, initial.cycle_id);
    await db.query("UPDATE objective_dispatches SET state=state WHERE message_id=?").run(messageId);
    const row = await db.query<AssignmentRow>("SELECT * FROM objective_dispatches WHERE message_id=?").get(messageId);
    if (!row || row.plan_asset !== planAsset || row.epoch !== snapshot.epoch) forbidden(initial.cycle_id, "assignment-mismatch");
    const task = await this.planTask(db, row.cycle_id, planAsset, row.task_id);
    const worker = pinWorker(snapshot, task, grant, row.cycle_id);
    if (row.payload !== canonicalJson({ task, worker })) forbidden(row.cycle_id, "assignment-mismatch");
    const assignment: Assignment = { message_id: row.message_id, cycle_id: row.cycle_id, task_id: row.task_id,
      objective_id: target.id, plan_asset: planAsset, epoch: row.epoch, task, worker };
    return { row, assignment, deadline };
  }

  async claim(snapshot: Snapshot, messageId: string, owner: string, leaseSeconds: number,
    authorize?: (db:AsyncStateDatabase,assignment:Assignment,until:string)=>Promise<boolean>): Promise<ObjectiveWorkerClaim | undefined> {
    if (!owner.trim() || owner.length > 128 || !Number.isSafeInteger(leaseSeconds) || leaseSeconds <= 0) forbidden(messageId, "invalid-owner-or-lease");
    return objectiveWrite(this.db, async (db) => {
      const { row, assignment, deadline } = await this.readAssignment(db, snapshot, messageId);
      const now = this.clock.now().getTime();
      const previousExpiry = row.claim_until ? Date.parse(row.claim_until) : NaN;
      if (row.state !== "pending" && (row.state !== "claimed" || !Number.isFinite(previousExpiry) || previousExpiry > now)) return;
      const generation = Number(row.generation) + 1;
      if (!Number.isSafeInteger(generation) || now >= deadline) forbidden(messageId, "invalid-generation-or-deadline");
      const claimUntil = utcIso(new Date(Math.min(now + leaseSeconds * 1_000, deadline)));
      if(authorize&&!await authorize(db,assignment,claimUntil))return;
      await db.query("UPDATE objective_dispatches SET state='claimed',owner=?,generation=?,claim_until=? WHERE message_id=?")
        .run(owner, generation, claimUntil, messageId);
      const turnId = messageId + "/" + generation;
      await db.query("INSERT INTO execution_origins(kind,execution_id,objective_id,cycle_id,task_id,parent_kind,parent_id) VALUES (?,?,?,?,?,?,?)")
        .run("turn", turnId, assignment.objective_id, assignment.cycle_id, assignment.task_id, "agent_message", messageId);
      return { assignment, owner, generation, claim_until: claimUntil, turn_id: turnId };
    });
  }

  async withClaim<T>(snapshot: Snapshot, claim: ObjectiveWorkerClaim, work: (db: AsyncStateDatabase, assignment: Assignment) => Promise<T>): Promise<T> {
    return objectiveWrite(this.db, async (db) => {
      const { row, assignment, deadline } = await this.readAssignment(db, snapshot, claim.assignment.message_id);
      const now = this.clock.now().getTime();
      if (row.state !== "claimed" || row.owner !== claim.owner || Number(row.generation) !== claim.generation
        || row.claim_until !== claim.claim_until || claim.turn_id !== row.message_id + "/" + row.generation
        || !row.claim_until || Date.parse(row.claim_until) <= now || deadline <= now) {
        leaseLost(assignment.message_id, claim.owner, claim.generation);
      }
      return work(db, assignment);
    });
  }

  async fail(snapshot: Snapshot, claim: ObjectiveWorkerClaim): Promise<boolean> {
    return this.withClaim(snapshot, claim, async (db, assignment) => {
      const started = await db.query("SELECT run_id FROM run_requests WHERE cycle_id=? AND task_id=?").get(assignment.cycle_id, assignment.task_id);
      if (started) return false;
      await db.query("UPDATE objective_dispatches SET state='failed',owner=NULL,claim_until=NULL WHERE message_id=?").run(assignment.message_id);
      return true;
    });
  }

  async settleRuns(limit: number): Promise<void> {
    const pending = await this.db.query<TerminalTask>(unsettledTask + " ORDER BY dispatch.cycle_id,dispatch.task_id LIMIT ?").all(limit);
    for (const task of pending) {
      await objectiveWrite(this.db, async (db) => {
        await db.query("UPDATE objectives SET state=state WHERE id=?").run(task.objective_id);
        const settled = await db.query<TerminalTask>(unsettledTask + " AND dispatch.message_id=?").get(task.message_id);
        if (!settled || settled.objective_id !== task.objective_id) return;
        const event = await db.query<{ id: string; seq: number | bigint | string; data: string }>(
          "SELECT id,seq,data FROM events WHERE run_id=? AND kind='run.state' ORDER BY seq DESC LIMIT 1",
        ).get(settled.run_id);
        const seq = Number(event?.seq);
        if (!event || !Number.isSafeInteger(seq) || seq < 1 || JSON.parse(event.data).to !== settled.state) return;
        await this.budget.finish(settled.objective_id, "objective-run:" + settled.message_id, "settle", Number(settled.spent_usd), db);
        await db.query(`
          INSERT INTO objective_task_results(cycle_id,task_id,objective_id,run_id,state,epoch,event_id,event_seq,recorded_at)
          VALUES (?,?,?,?,?,?,?,?,?)
        `).run(settled.cycle_id, settled.task_id, settled.objective_id, settled.run_id, settled.state, settled.epoch,
          event.id, seq, utcIso(this.clock.now()));
        await this.appendBusinessEvent(db, "objective.task.completed", {
          objective_id: settled.objective_id, cycle_id: settled.cycle_id, task_id: settled.task_id, run_id: settled.run_id,
          state: settled.state, epoch: settled.epoch, event_id: event.id, event_seq: seq, spent_usd: Number(settled.spent_usd),
        });
        await db.query("UPDATE objective_dispatches SET state='done',owner=NULL,claim_until=NULL WHERE message_id=? AND state='claimed'").run(settled.message_id);
      });
    }
  }

  async startRun(snapshot: Snapshot, claim: ObjectiveWorkerClaim, request: RunRequest, authorized?:(db:AsyncStateDatabase)=>Promise<boolean>) {
    return this.withClaim(snapshot, claim, async (db, assignment) => {
      if(authorized&&!await authorized(db))leaseLost(assignment.message_id,claim.owner,claim.generation);
      const { task, cycle_id: cycleId, task_id: taskId } = assignment;
      if ((request.cycleId !== undefined && request.cycleId !== cycleId) || (request.taskId !== undefined && request.taskId !== taskId)
        || !taskIdPattern.test(request.requestKey)) forbidden(cycleId, "run-request-context-mismatch");
      const normalized = (ports: RunRequest["inputs"]) => Object.fromEntries(Object.entries(ports)
        .map(([port, refs]) => [port, typeof refs === "string" ? [refs] : refs]));
      const inputs = normalized(task.inputs);
      const digest = (line: string, refs: RunRequest["inputs"]) => digestBytes(canonicalBytes({ line, inputs: normalized(refs) }));
      const argsDigest = digest(task.line, task.inputs);
      if (digest(request.line, request.inputs) !== argsDigest) forbidden(cycleId, "run-request-input-mismatch");
      const conflict = () => new FactoryError("RUN_REQUEST_CONFLICT", "目标任务的请求键已用于其他运行", { agent: task.agent, request_key: request.requestKey });
      const sameKey = await db.query<{ cycle_id: string; task_id: string; args_digest: string }>("SELECT cycle_id,task_id,args_digest FROM run_requests WHERE agent=? AND request_key=?")
        .get(task.agent, request.requestKey);
      if (sameKey && (sameKey.cycle_id !== cycleId || sameKey.task_id !== taskId || sameKey.args_digest !== argsDigest)) throw conflict();
      const runs = new AsyncRunRepository(db, this.clock, new RandomIds());
      const sameTask = await db.query<{ run_id: string; args_digest: string }>("SELECT run_id,args_digest FROM run_requests WHERE cycle_id=? AND task_id=?")
        .get(cycleId, taskId);
      if (sameTask) {
        if (sameTask.args_digest !== argsDigest) throw conflict();
        return runs.get(sameTask.run_id);
      }
      const route = await readRegistryRunRoute(db, true);
      if (route.active !== snapshot.epoch || (route.canaryPercent !== null && canaryBucket(task.line + ":" + canonicalJson(inputs)) < route.canaryPercent)) {
        throw new FactoryError("REGISTRY_ROUTE_CHANGED", "目标任务当前路由超出固定的 Registry 版本", { id: cycleId });
      }
      const { plan, cap } = offlineRunPlan(snapshot, task, cycleId);
      for (const id of new Set(Object.values(inputs).flat())) {
        await db.query("UPDATE beans SET sealed=sealed WHERE id=?").run(id);
        const available = await db.query("SELECT id FROM beans WHERE id=? AND sealed=1 AND expired_at IS NULL").get(id);
        if (!available) forbidden(cycleId, "offline-run-input-unavailable");
      }
      const operation = "objective-run:" + assignment.message_id;
      await this.budget.reserve(assignment.objective_id, operation, cap, db);
      const run = await runs.create(plan, { inputs, useCache: false, trigger: { on: "objective" } });
      await db.query("INSERT INTO run_requests(agent,request_key,args_digest,run_id,cycle_id,task_id) VALUES (?,?,?,?,?,?)")
        .run(task.agent, request.requestKey, argsDigest, run.id, cycleId, taskId);
      await db.query("INSERT INTO execution_origins(kind,execution_id,objective_id,cycle_id,task_id,parent_kind,parent_id) VALUES (?,?,?,?,?,?,?)")
        .run("run", run.id, assignment.objective_id, cycleId, taskId, "turn", claim.turn_id);
      return run;
    });
  }
}
