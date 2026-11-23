import type { AsyncJobRepository } from "./async-repositories";
import { AsyncRunRepository } from "./async-runs";
import { FactoryError } from "./errors";
import { type Clock, type IdSource } from "./foundation";
import type { Run, RunNode } from "./runs";
import type { RunPlan, PlanNode } from "./runplan";
import { compileExpr, type EvalEnvironment, type MrlValue } from "../../mrl/evaluator";
import { BOOL, DYN, INT, record } from "../../mrl/types";
import { switchTargets } from "./dynamic-switch";
import { mapCount, mapFamily } from "./dynamic-map";
import { restoreSubline } from "./dynamic-subline";
import { untilIteration } from "./dynamic-until";
import type { Job } from "./jobs";

type PortIds = Record<string, string[]>;
type JsonObject = Record<string, unknown>;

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
 * Minimal Promise-only line coordinator.
 *
 * It owns durable RunNode and Job transitions while leaving Harness execution
 * to the caller. Dynamic Map expansion attaches additional nodes through
 * AsyncRunRepository without introducing synchronous SQL.
 */
export class AsyncLineRunner {
  constructor(
    readonly runs: AsyncRunRepository,
    readonly jobs: AsyncJobRepository,
    readonly clock: Clock,
    readonly ids: IdSource,
    readonly materialValue: (id: string) => Promise<unknown> = async (id) => ({ id }),
    readonly planResolver?: (id: string) => Promise<RunPlan>,
  ) {}

  async start(plan: RunPlan, options: { inputs: Record<string, string | readonly string[]>; budgetCapUsd?: number; trigger?: JsonObject; sinkMode?: "execute" | "dry-run" }): Promise<Run> {
    return this.runs.create(plan, options);
  }

  async tick(runId: string): Promise<string[]> {
    let run = await this.runs.get(runId);
    let plan = await this.runs.executionPlan(runId);
    if (run.state === "PENDING") run = await this.runs.transition(runId, "RUNNING");
    if (["SUCCEEDED", "FAILED", "CANCELLED"].includes(run.state)) return [];
    let nodes = new Map((await this.runs.nodes(runId)).map((node) => [node.nodeId, node]));
    for (const node of nodes.values()) {
      if (node.state !== "SUBMITTED" || !node.jobId) continue;
      const job = await this.jobs.get(node.jobId);
      if (job.state === "SEALED" || job.state === "DEAD") nodes.set(node.nodeId, await this.runs.settleNode(runId, node.nodeId, job));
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
      if (!planned.deps.every((dependency) => nodes.get(dependency)?.state === "DONE")) continue;
      const childPlan = restoreSubline(planned.subline, run.epoch, planned.step);
      const childInputs = nodeInputs(run, planned, nodes);
      const child = await this.runs.create(childPlan, {
        inputs: childInputs,
        budgetCapUsd: childPlan.budgetCapUsd ?? undefined,
        useCache: run.useCache,
        sinkMode: run.sinkMode,
        trigger: { on: "subline", parent: runId, step: planned.id },
      });
      await this.runs.attachSubline(runId, planned.id, child);
      submitted.push(...await this.tick(child.id));
    }
    nodes = new Map((await this.runs.nodes(runId)).map((node) => [node.nodeId, node]));
    for (const planned of plan.nodes) {
      if (planned.kind !== "switch") continue;
      const node = nodes.get(planned.id);
      if (!node || node.state !== "WAITING" || !planned.switch) continue;
      const definition = planned.switch;
      if (!switchDepsReady(planned, nodes)) continue;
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
      for (const target of switchTargets(definition)) {
        if (target === selected) continue;
        const targetNode = nodes.get(target);
        if (targetNode?.state === "WAITING") await this.runs.skipNode(runId, target, { skippedBy: planned.id });
      }
    }
    nodes = new Map((await this.runs.nodes(runId)).map((node) => [node.nodeId, node]));
    for (const planned of plan.nodes) {
      if (planned.kind !== "map") continue;
      const node = nodes.get(planned.id);
      if (!node || node.state !== "WAITING" || !planned.map) continue;
      if (!planned.deps.every((dependency) => ["DONE", "SKIPPED"].includes(nodes.get(dependency)?.state ?? ""))) continue;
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
      let opened = 0;
      const submittedMap: string[] = [];
      for (const [index, family] of families.entries()) {
        const item = "items" in over ? undefined : String(items[index]);
        for (const member of family) {
          const stored = nodes.get(member.id);
          if (!stored || stored.state !== "WAITING" || !member.deps.every((dependency) => ["DONE", "SKIPPED"].includes(nodes.get(dependency)?.state ?? ""))) continue;
          if (member.kind === "station" && opened >= definition.maxParallel) continue;
          const inputs = nodeInputs(run, member, nodes, item);
          const job = await this.jobs.create({ station: member.station, epoch: plan.epoch, inputs, params: member.params });
          try {
            await this.runs.submitNode(runId, member.id, { params: member.params as JsonObject, reservedUsd: member.budgetUsd, jobId: job.id });
            submittedMap.push(job.id);
          } catch (error) {
            await this.jobs.transition(job.id, "DEAD", { error: { code: error instanceof FactoryError ? error.code : "RUN_SUBMIT_FAILED" } });
            throw error;
          }
          if (member.kind === "station") opened += 1;
        }
      }
      const stationIds = families.flatMap((family) => family.filter((member) => member.kind === "station").map((member) => member.id));
      if (stationIds.length && stationIds.every((id) => nodes.get(id)?.state === "DONE")) {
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
      if (!node || node.state !== "WAITING" || !planned.deps.every((dependency) => nodes.get(dependency)?.state === "DONE")) continue;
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
        const job = await this.jobs.create({ station: iteration.station, epoch: plan.epoch, inputs, params: iteration.params });
        try {
          await this.runs.submitNode(runId, iteration.id, { params: iteration.params as JsonObject, reservedUsd: iteration.budgetUsd, jobId: job.id });
          submitted.push(job.id);
        } catch (error) {
          await this.jobs.transition(job.id, "DEAD", { error: { code: error instanceof FactoryError ? error.code : "RUN_SUBMIT_FAILED" } });
          throw error;
        }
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
      if (!planned.deps.every((dependency) => nodes.get(dependency)?.state === "DONE")) continue;
      const inputs = nodeInputs(run, planned, nodes);
      const job = await this.jobs.create({ station: planned.station, epoch: plan.epoch, inputs, params: planned.params });
      try {
        await this.runs.submitNode(runId, planned.id, { params: planned.params as JsonObject, reservedUsd: planned.budgetUsd, jobId: job.id });
        submitted.push(job.id);
      } catch (error) {
        await this.jobs.transition(job.id, "DEAD", { error: { code: error instanceof FactoryError ? error.code : "RUN_SUBMIT_FAILED" } });
        throw error;
      }
    }
    const current = await this.runs.get(runId);
    const currentNodes = await this.runs.nodes(runId);
    if (current.state === "RUNNING" && currentNodes.every((node) => node.state === "DONE" || node.state === "SKIPPED")) {
      const outputs: PortIds = {};
      for (const [name, [nodeId, port]] of Object.entries(plan.outputs)) outputs[name] = currentNodes.find((node) => node.nodeId === nodeId)?.outputs[port] ?? [];
      await this.runs.transition(runId, "SUCCEEDED", "async line completed", outputs);
      return submitted;
    }
    if (current.state === "RUNNING" && currentNodes.some((node) => node.state === "FAILED")) await this.runs.transition(runId, "FAILING", "async node failed");
    else if (current.state === "FAILING" && currentNodes.every((node) => ["DONE", "FAILED", "SKIPPED"].includes(node.state))) await this.runs.transition(runId, "FAILED", "async node failed");
    return submitted;
  }
}

function switchDepsReady(node: PlanNode, nodes: ReadonlyMap<string, RunNode>): boolean {
  return node.deps.every((dependency) => nodes.get(dependency)?.state === "DONE");
}
