import type { AsyncJobRepository } from "./async-repositories";
import { AsyncRunRepository } from "./async-runs";
import { FactoryError } from "./errors";
import { type Clock, type IdSource } from "./foundation";
import type { Run, RunNode } from "./runs";
import type { RunPlan, PlanNode } from "./runplan";

type PortIds = Record<string, string[]>;
type JsonObject = Record<string, unknown>;

function nodeInputs(run: Run, node: PlanNode, nodes: ReadonlyMap<string, RunNode>): Record<string, string | string[]> {
  const result: Record<string, string | string[]> = {};
  for (const binding of node.inputs) {
    const values = binding.source === "input" ? run.inputs[binding.outPort] : nodes.get(binding.node)?.outputs[binding.outPort];
    if (!values?.length) throw new FactoryError("INPUT_MISSING", "异步产线节点没有可用输入", { node: node.id, port: binding.port });
    result[binding.port] = values.length === 1 ? values[0] : values;
  }
  return result;
}

/**
 * Minimal Promise-only line coordinator.
 *
 * It owns durable RunNode and Job transitions while leaving Harness execution
 * to the caller. Dynamic planner and subline expansion can attach additional
 * nodes through AsyncRunRepository without introducing synchronous SQL.
 */
export class AsyncLineRunner {
  constructor(readonly runs: AsyncRunRepository, readonly jobs: AsyncJobRepository, readonly clock: Clock, readonly ids: IdSource) {}

  async start(plan: RunPlan, options: { inputs: Record<string, string | readonly string[]>; budgetCapUsd?: number; trigger?: JsonObject; sinkMode?: "execute" | "dry-run" }): Promise<Run> {
    return this.runs.create(plan, options);
  }

  async tick(runId: string): Promise<string[]> {
    let run = await this.runs.get(runId);
    const plan = await this.runs.plan(runId);
    if (run.state === "PENDING") run = await this.runs.transition(runId, "RUNNING");
    if (["SUCCEEDED", "FAILED", "CANCELLED"].includes(run.state)) return [];
    let nodes = new Map((await this.runs.nodes(runId)).map((node) => [node.nodeId, node]));
    for (const node of nodes.values()) {
      if (node.state !== "SUBMITTED" || !node.jobId) continue;
      const job = await this.jobs.get(node.jobId);
      if (job.state === "SEALED" || job.state === "DEAD") nodes.set(node.nodeId, await this.runs.settleNode(runId, node.nodeId, job));
    }
    nodes = new Map((await this.runs.nodes(runId)).map((node) => [node.nodeId, node]));
    const submitted: string[] = [];
    for (const planned of plan.nodes) {
      const node = nodes.get(planned.id);
      if (!node || node.state !== "WAITING" || planned.kind !== "station" && planned.kind !== "converter") continue;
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
    return submitted;
  }
}
