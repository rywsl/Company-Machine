import { AsyncJobRepository } from "./async-repositories";
import { AsyncSchedulerRepository } from "./async-scheduler";
import { AsyncJobCache } from "./async-cache";
import { cacheableRoles } from "./cache";
import type { Snapshot } from "./snapshot";
import { paramsValue } from "./values";
import { AsyncRunRepository } from "./async-runs";
import { FactoryError } from "./errors";
import { type Clock, type IdSource } from "./foundation";
import type { Run, RunNode } from "./runs";
import type { RunPlan, PlanNode, CoordinationSpec } from "./runplan";
import { compileExpr, type EvalEnvironment, type MrlValue } from "../../mrl/evaluator";
import { compileTemplate } from "../../mrl/template";
import { BOOL, DYN, INT, record } from "../../mrl/types";
import { switchTargets } from "./dynamic-switch";
import { mapCount, mapFamily } from "./dynamic-map";
import { restoreSubline } from "./dynamic-subline";
import { untilIteration } from "./dynamic-until";
import type { Job } from "./jobs";

type PortIds = Record<string, string[]>;
type JsonObject = Record<string, unknown>;
type Execution = {
  snapshot: Snapshot;
  cache?: AsyncJobCache;
  checkInputs(station: string, inputs: Record<string, string | string[]>, params: JsonObject): Promise<void>;
};

function nodeInputs(run: Run, node: PlanNode, nodes: ReadonlyMap<string, RunNode>, item?: string): Record<string, string[]> {
  const result: Record<string, string[]> = {};
  for (const binding of node.inputs) {
    const values = binding.source === "item" ? (item === undefined ? undefined : [item])
      : binding.source === "input" ? run.inputs[binding.outPort] : nodes.get(binding.node)?.outputs[binding.outPort];
    if (!values?.length) throw new FactoryError("INPUT_MISSING", "异步产线节点没有可用输入", { node: node.id, port: binding.port });
    result[binding.port] = [...values];
  }
  return result;
}

/**
 * Advances a frozen Run and submits ready Jobs in the async state provider.
 */
export class AsyncLineRunner {
  constructor(
    readonly runs: AsyncRunRepository,
    readonly jobs: AsyncJobRepository,
    readonly clock: Clock,
    readonly ids: IdSource,
    readonly materialValue: (id: string) => Promise<unknown> = async (id) => ({ id }),
    readonly planResolver?: (id: string) => Promise<RunPlan>,
    readonly execution?: Execution,
  ) {}

  async start(plan: RunPlan, options: { inputs: Record<string, string | readonly string[]>; budgetCapUsd?: number; trigger?: JsonObject; sinkMode?: "execute" | "dry-run"; coordination?: CoordinationSpec }): Promise<Run> {
    return this.runs.create(plan, options);
  }

  async tick(runId: string): Promise<string[]> {
    let run = await this.runs.get(runId);
    let plan = await this.runs.executionPlan(runId);
    if (run.state === "PENDING") run = await this.runs.transitionFrom(runId, "PENDING", "RUNNING");
    if (["SUCCEEDED", "FAILED", "CANCELLED"].includes(run.state)) return [];
    let nodes = new Map((await this.runs.nodes(runId)).map((node) => [node.nodeId, node]));
    for (const node of nodes.values()) {
      if (node.state !== "SUBMITTED" || !node.jobId) continue;
      const job = await this.jobs.get(node.jobId);
      if (job.state === "SEALED" || job.state === "DEAD") nodes.set(node.nodeId, await this.runs.settleNode(runId, node.nodeId, job));
    }
    const failed = [...nodes.values()].find(({ state }) => state === "FAILED");
    if (run.state === "RUNNING" && failed) {
      run = await this.runs.transitionFrom(runId, "RUNNING", "FAILING", "async node failed", undefined, failed.error ?? { code: "NODE_FAILED" });
      if (["SUCCEEDED", "FAILED", "CANCELLED"].includes(run.state)) return [];
    }
    if (run.state === "FAILING" || run.state === "CANCELLING") {
      for (const node of nodes.values()) {
        if (node.state !== "WAITING") continue;
        const childId = node.params?.child_run;
        if (typeof childId === "string") {
          const child = await this.runs.get(childId);
          if (["PENDING", "RUNNING", "FAILING"].includes(child.state)) await this.runs.transitionFrom(childId, child.state, "CANCELLING");
          await this.tick(childId);
          if (!["CANCELLED", "SUCCEEDED", "FAILED"].includes((await this.runs.get(childId)).state)) continue;
          await this.runs.settleSubline(runId, node.nodeId, childId);
        } else await this.runs.skipNode(runId, node.nodeId);
      }
      if ((await this.runs.nodes(runId)).every(({ state }) => state !== "WAITING" && state !== "SUBMITTED")) {
        await this.runs.transitionFrom(runId, run.state, run.state === "FAILING" ? "FAILED" : "CANCELLED");
      }
      return [];
    }
    for (const planned of plan.nodes) {
      if (planned.role !== "planner") continue;
      const node = nodes.get(planned.id);
      if (!node || node.state !== "DONE" || !node.jobId || !this.planResolver) continue;
      const job = await this.jobs.get(node.jobId);
      if (job.state !== "SEALED") continue;
      const refs = job.outputs.plan ?? [];
      if (refs.length !== 1) throw new FactoryError("PLAN_INVALID", "planner 必须产出一个 plan 物料", { node: planned.id, count: refs.length });
      const generated = await this.planResolver(refs[0]!);
      await this.runs.attachPlannerOutput(runId, planned.id, job as Pick<Job, "id" | "state" | "epoch" | "outputs" | "costUsd">, refs[0]!, generated);
    }
    plan = await this.runs.executionPlan(runId);
    nodes = new Map((await this.runs.nodes(runId)).map((node) => [node.nodeId, node]));
    const submitted: string[] = [];
    for (const planned of plan.nodes) {
      if (planned.kind !== "subline" || !planned.subline) continue;
      const node = nodes.get(planned.id);
      if (!node || node.state !== "WAITING") continue;
      const childId = typeof node.params?.child_run === "string" ? node.params.child_run : undefined;
      if (childId) {
        const child = await this.runs.get(childId);
        if (!["SUCCEEDED", "FAILED", "CANCELLED"].includes(child.state)) submitted.push(...await this.tick(child.id));
        const settled = await this.runs.get(child.id);
        if (["SUCCEEDED", "FAILED", "CANCELLED"].includes(settled.state)) {
          nodes.set(planned.id, await this.runs.settleSubline(runId, planned.id, settled.id));
        }
        continue;
      }
      const readiness = this.readiness(plan, planned, nodes);
      if (readiness === "waiting") continue;
      if (readiness === "skipped") { await this.runs.skipNode(runId, planned.id); continue; }
      const childPlan = restoreSubline(planned.subline, run.epoch, planned.step);
      const childInputs = nodeInputs(run, planned, nodes);
      const child = await this.runs.db.transaction(async (db) => {
        await db.query("UPDATE runs SET updated_at=updated_at WHERE id=?").run(runId);
        const runs = new AsyncRunRepository(db, this.clock, this.ids);
        const alreadyAttached = (await runs.node(runId, planned.id)).params?.child_run;
        if (typeof alreadyAttached === "string") return runs.get(alreadyAttached);
        const created = await runs.create(childPlan, {
          inputs: childInputs, budgetCapUsd: childPlan.budgetCapUsd ?? undefined,
          useCache: run.useCache, sinkMode: run.sinkMode,
          coordination: childPlan.coordination ?? run.coordination,
          trigger: { on: "subline", parent: runId, step: planned.id },
        });
        await runs.attachSubline(runId, planned.id, created);
        return created;
      });
      submitted.push(...await this.tick(child.id));
    }
    nodes = new Map((await this.runs.nodes(runId)).map((node) => [node.nodeId, node]));
    for (const planned of plan.nodes) {
      if (planned.kind !== "switch") continue;
      const node = nodes.get(planned.id);
      if (!node || node.state !== "WAITING" || !planned.switch) continue;
      const definition = planned.switch;
      const readiness = this.readiness(plan, planned, nodes);
      if (readiness === "waiting") continue;
      if (readiness === "skipped") { await this.runs.skipNode(runId, planned.id); continue; }
      const sourceIds = definition.on.source === "input"
        ? run.inputs[definition.on.port] ?? []
        : nodes.get(definition.on.node)?.outputs[definition.on.port] ?? [];
      if (!sourceIds.length) throw new FactoryError("INPUT_MISSING", "异步 switch 没有可用输入", { node: planned.id });
      const values = await Promise.all(sourceIds.map((id) => this.materialValue(id)));
      const env: EvalEnvironment = { bean: (values.length === 1 ? values[0] : values) as unknown as MrlValue };
      let selected = definition.default;
      for (const [index, branch] of definition.cases.entries()) {
        try {
          if (compileExpr(branch.when, { environment: { bean: DYN }, expect: BOOL }).evaluate(env) === true) { selected = branch.goto; break; }
        } catch (error) {
          throw new FactoryError("SWITCH_EVAL", "异步 switch 条件求值失败", { step: planned.step, index, reason: error instanceof Error ? error.message : String(error) });
        }
      }
      if (!switchTargets(definition).includes(selected)) throw new FactoryError("RUN_PLAN_INVALID", "switch 选中的步骤不在计划里", { step: planned.step, selected });
      await this.runs.completeNode(runId, planned.id, {}, { selected });
      nodes.set(planned.id, await this.runs.node(runId, planned.id));
    }
    nodes = new Map((await this.runs.nodes(runId)).map((node) => [node.nodeId, node]));
    for (const planned of plan.nodes) {
      if (planned.kind !== "map") continue;
      const node = nodes.get(planned.id);
      if (!node || node.state !== "WAITING" || !planned.map) continue;
      const dependencies = planned.deps.filter((dependency) => plan.nodes.find(({ id }) => id === dependency)?.mapInstance?.owner !== planned.id);
      const readiness = this.readiness(plan, planned, nodes, dependencies);
      if (readiness === "waiting") continue;
      if (readiness === "skipped") {
        await this.runs.skipNode(runId, planned.id);
        for (const member of (plan.mapInstances(planned.id) ?? []).flat()) {
          if (nodes.get(member.id)?.state === "WAITING") await this.runs.skipNode(runId, member.id);
        }
        continue;
      }
      const definition = planned.map;
      const { over } = definition;
      const items = "items" in over ? over.items
        : over.source === "input" ? run.inputs[over.port]
        : nodes.get(over.node)?.outputs[over.port];
      if (!items) throw new FactoryError("INPUT_MISSING", "异步 map 来源没有列表物料", { step: planned.step });
      const count = mapCount(definition, items.length);
      if (count === undefined) throw new FactoryError("DYNAMIC_OVERFLOW", "异步 map 列表长度超过展开上限", { line: run.line, step: planned.step, length: items.length, max_items: definition.maxItems });
      const compiled = plan.mapInstances(planned.id);
      const families = compiled ?? Array.from({ length: count }, (_, index) => mapFamily(definition.family, index));
      if (!compiled) {
        await this.runs.prepareInstances(runId, planned.id, families.flatMap((family) => family.map((member) => member.id)));
        nodes = new Map((await this.runs.nodes(runId)).map((stored) => [stored.nodeId, stored]));
      }
      let opened = families.reduce((count, family) => count + Number(family.some((member) => member.kind === "station" && nodes.get(member.id)?.state === "SUBMITTED")), 0);
      const submittedMap: string[] = [];
      for (const [index, family] of families.entries()) {
        const item = "items" in over ? undefined : String(items[index]);
        for (const member of family) {
          const stored = nodes.get(member.id);
          if (!stored || stored.state !== "WAITING" || !member.deps.every((dependency) => ["DONE", "SKIPPED"].includes(nodes.get(dependency)?.state ?? ""))) continue;
          if (member.kind === "station" && opened >= definition.maxParallel) continue;
          const inputs = nodeInputs(run, member, nodes, item);
          const alias = definition.as ? { [definition.as]: item ? await this.materialValue(item) : items[index] } : {};
          const job = await this.submit(run, plan, member, inputs, alias);
          if (job) submittedMap.push(job.id);
          if (member.kind === "station") opened += 1;
        }
      }
      const stationIds = families.flatMap((family) => family.filter((member) => member.kind === "station").map((member) => member.id));
      if (stationIds.every((id) => nodes.get(id)?.state === "DONE")) {
        const ports = new Set(stationIds.flatMap((id) => Object.keys(nodes.get(id)?.outputs ?? {})));
        const outputs = Object.fromEntries([...ports].map((port) => [port, stationIds.flatMap((id) => nodes.get(id)?.outputs[port] ?? [])]));
        await this.runs.completeNode(runId, planned.id, outputs);
      }
      submitted.push(...submittedMap);
    }
    nodes = new Map((await this.runs.nodes(runId)).map((node) => [node.nodeId, node]));
    for (const planned of plan.nodes) {
      if (planned.kind !== "until" || !planned.until) continue;
      const node = nodes.get(planned.id);
      if (!node || node.state !== "WAITING") continue;
      const readiness = this.readiness(plan, planned, nodes);
      if (readiness === "waiting") continue;
      if (readiness === "skipped") { await this.runs.skipNode(runId, planned.id); continue; }
      let attempt = 1;
      while (attempt < planned.until.maxIter && nodes.has(untilIteration(planned, attempt + 1).id)) attempt += 1;
      const iteration = untilIteration(planned, attempt);
      let stored = nodes.get(iteration.id);
      if (!stored) {
        await this.runs.prepareInstances(runId, planned.id, [iteration.id]);
        nodes = new Map((await this.runs.nodes(runId)).map((saved) => [saved.nodeId, saved]));
        stored = nodes.get(iteration.id);
      }
      if (!stored || stored.state === "WAITING") {
        const inputs = nodeInputs(run, iteration, nodes);
        const job = await this.submit(run, plan, iteration, inputs);
        if (job) submitted.push(job.id);
        continue;
      }
      if (stored.state !== "DONE") continue;
      const values = Object.fromEntries(await Promise.all(Object.entries(stored.outputs).map(async ([port, ids]) => [
        port, ids.length === 1 ? await this.materialValue(ids[0]!) : await Promise.all(ids.map((id) => this.materialValue(id))),
      ])));
      let holds = false;
      try {
        holds = compileExpr(planned.until.cond, { environment: { gate: record({ attempt: INT }), out: DYN }, expect: BOOL })
          .evaluate({ gate: { attempt }, out: values } as EvalEnvironment) === true;
      } catch (error) {
        throw new FactoryError("RUN_PLAN_INVALID", "异步 until 条件求值失败", { step: planned.step, reason: error instanceof Error ? error.message : String(error) });
      }
      if (holds) await this.runs.completeNode(runId, planned.id, stored.outputs, { attempt });
      else if (attempt >= planned.until.maxIter) await this.runs.failNode(runId, planned.id, { code: "UNTIL_EXHAUSTED", step: planned.step, max_iter: planned.until.maxIter });
      else {
        await this.runs.prepareInstances(runId, planned.id, [untilIteration(planned, attempt + 1).id]);
        nodes = new Map((await this.runs.nodes(runId)).map((saved) => [saved.nodeId, saved]));
      }
    }
    nodes = new Map((await this.runs.nodes(runId)).map((node) => [node.nodeId, node]));
    for (const planned of plan.nodes) {
      const node = nodes.get(planned.id);
      if (!node || node.state !== "WAITING" || planned.mapInstance || planned.kind !== "station" && planned.kind !== "converter") continue;
      const readiness = this.readiness(plan, planned, nodes);
      if (readiness === "waiting") continue;
      if (readiness === "skipped") {
        nodes.set(planned.id, await this.runs.skipNode(runId, planned.id));
        continue;
      }
      const inputs = nodeInputs(run, planned, nodes);
      const job = await this.submit(run, plan, planned, inputs);
      if (job) submitted.push(job.id);
    }
    const current = await this.runs.get(runId);
    const currentNodes = await this.runs.nodes(runId);
    if (current.state === "RUNNING" && currentNodes.every((node) => node.state === "DONE" || node.state === "SKIPPED")) {
      const outputs: PortIds = {};
      for (const [name, [nodeId, port]] of Object.entries(plan.outputs)) outputs[name] = currentNodes.find((node) => node.nodeId === nodeId)?.outputs[port] ?? [];
      await this.runs.transitionFrom(runId, "RUNNING", "SUCCEEDED", "async line completed", outputs);
      return submitted;
    }
    return submitted;
  }

  private readiness(plan: RunPlan, node: PlanNode, nodes: ReadonlyMap<string, RunNode>, dependencies = node.deps): "ready" | "waiting" | "skipped" {
    if (dependencies.some((id) => !["DONE", "SKIPPED"].includes(nodes.get(id)?.state ?? ""))) return "waiting";
    const controlling = dependencies.filter((id) => {
      const definition = plan.nodes.find((candidate) => candidate.id === id)?.switch;
      return definition && switchTargets(definition).includes(node.step);
    });
    if (controlling.length && !controlling.some((id) => nodes.get(id)?.params?.selected === node.step)) return "skipped";
    const data = dependencies.filter((id) => !controlling.includes(id));
    return data.length && data.every((id) => nodes.get(id)?.state === "SKIPPED") && !node.inputs.some(({ source }) => source === "input")
      ? "skipped" : "ready";
  }

  private async submit(run: Run, plan: RunPlan, node: PlanNode, inputs: PortIds, extra: JsonObject = {}): Promise<Job | undefined> {
    const runValue = { id: run.id, line: run.line, epoch: run.epoch,
      ...(run.coordination ? { coordination_id: run.id, context_ref: run.coordination.contextRef, coordination: run.coordination } : {}), budget: {
      cap_usd: run.budgetCapUsd, spent_usd: run.spentUsd, remaining_usd: run.budgetCapUsd - run.spentUsd,
    } };
    let params: JsonObject = { ...node.params };
    try {
      if (node.templated.length) {
        const values = Object.fromEntries(await Promise.all(Object.entries(run.inputs).map(async ([port, ids]) => {
          const materials = await Promise.all(ids.map((id) => this.materialValue(id)));
          return [port, plan.inputs[port]?.startsWith("list<") ? materials : materials[0]];
        })));
        const environment = { run: DYN, inputs: DYN, ...Object.fromEntries(Object.keys(extra).map((key) => [key, DYN])) };
        for (const name of node.templated) {
          try {
            params[name] = compileTemplate(String(params[name]), { environment }).render({ run: runValue, inputs: values, ...extra } as unknown as EvalEnvironment);
          } catch (error) {
            throw new FactoryError("PARAM_INVALID", "产线节点模板渲染失败", { node: node.id, param: name, reason: String(error) });
          }
        }
      }
      const spec = this.execution?.snapshot.spec(node.station);
      if (this.execution) {
        params = paramsValue(this.execution.snapshot, node.station, params);
        const ports = Object.fromEntries(Object.entries(inputs).map(([port, ids]) => [port, spec.inputs?.[port]?.type.startsWith("list<") || ids.length !== 1 ? ids : ids[0]!]));
        await this.execution.checkInputs(node.station, ports, params);
      }
      const material = this.execution?.cache && !/@\d+$/.test(node.id) && cacheableRoles.has(node.role)
        ? this.execution.cache.material(this.execution.snapshot, node.station, inputs, params, { variant: run.variants[node.step] })
        : undefined;
      const cached = material && run.useCache ? await this.execution?.cache?.lookup(material.key()) : undefined;
      return await this.runs.db.transaction(async (db) => {
        await db.query("UPDATE runs SET updated_at=updated_at WHERE id=?").run(run.id);
        const runs = new AsyncRunRepository(db, this.clock, this.ids);
        if ((await runs.get(run.id)).state !== "RUNNING" || (await runs.node(run.id, node.id)).state !== "WAITING") return undefined;
        if (cached) {
          await runs.completeCachedNode(run.id, node.id, params, cached);
          return undefined;
        }
        const proposalOnly = node.role === "sink" && run.sinkMode === "dry-run";
        const proposal = Boolean(spec?.phases?.includes("propose"));
        if (this.execution && proposalOnly && !proposal) throw new FactoryError("CONTRACT_SINK_NO_PROPOSE", "试运行需要两阶段 Sink 工位", { node: node.id });
        const jobs = new AsyncJobRepository(db, this.clock, this.ids);
        const job = await jobs.create({ station: node.station, epoch: run.epoch,
          inputs, params, runValue, phase: proposal ? "propose" : "execute", proposalOnly });
        if (run.trigger.on === "objective") {
          const origin = await db.query<{ objective_id: string; cycle_id: string; task_id: string }>(
            "SELECT objective_id,cycle_id,task_id FROM execution_origins WHERE kind='run' AND execution_id=?",
          ).get(run.id);
          if (!origin) throw new FactoryError("RUN_STATE_INVALID", "目标 Run 缺少任务来源", { runId: run.id });
          await db.query("INSERT INTO execution_origins(kind,execution_id,objective_id,cycle_id,task_id,parent_kind,parent_id) VALUES (?,?,?,?,?,?,?)")
            .run("job", job.id, origin.objective_id, origin.cycle_id, origin.task_id, "run", run.id);
        }
        await runs.submitNode(run.id, node.id, { params, reservedUsd: node.budgetUsd, jobId: job.id });
        if (material) await new AsyncJobCache(db, this.clock, this.ids, jobs).bind(job.id, material);
        if (this.execution) await new AsyncSchedulerRepository(db, this.clock, this.ids).enqueue([{ ...job, line: run.line }]);
        return job;
      });
    } catch (error) {
      if (!(error instanceof FactoryError)) throw error;
      await this.runs.failNode(run.id, node.id, { code: error.code, message: error.message, detail: error.detail });
      return undefined;
    }
  }
}
