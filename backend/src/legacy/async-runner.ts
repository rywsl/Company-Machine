import { cpSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { PodmanError, type ContainerProvider, type Sandbox } from "../../runtime/podman";
import type { AsyncStateDatabase } from "../state-database";
import { approvalCtlResult, approvalPayload, approvalReviewQuorum, resolveApprovalRoute, type Approval } from "./approvals";
import { AsyncApprovalRepository } from "./async-approvals";
import { AsyncInstanceStorage } from "./async-instances";
import { AsyncReceiptRepository } from "./async-receipts";
import { AsyncJobRepository } from "./async-repositories";
import { AsyncWarehouse } from "./async-warehouse";
import { readReceiptPayload, renderReceiptPayload, sinkKey, verifyStationReceipt } from "./connectors";
import { FactoryError } from "./errors";
import { CtlServer, harvest, type CtlResponse, type ProposalPayload } from "./factoryctl";
import { digestFile, parseDuration, utcIso } from "./foundation";
import { Gate, type GateReport } from "./gate";
import { terminalStates, type Job, type JobState } from "./jobs";
import { Instances, instanceConfig } from "./instances";
import { ServiceGateway, unavailableServiceOperator } from "./service-gateway";
import type { Snapshot } from "./snapshot";
import { runStationAttempt, stationAttemptPath, stationHarvestRequest, stationPreflight, type StationInputs } from "./station-attempt";
import { paramsValue } from "./values";

type Ownership = (database: AsyncStateDatabase) => Promise<void>;
type TransitionPatch = Parameters<AsyncJobRepository["transition"]>[2];
type PlanCommit = (db: AsyncStateDatabase, sealed: Job) => Promise<void>;

export type AsyncRunnerOptions = {
  root: string;
  jobs: AsyncJobRepository;
  warehouse: AsyncWarehouse;
  approvals: AsyncApprovalRepository;
  receipts: AsyncReceiptRepository;
  provider: ContainerProvider;
  instances?: Parameters<typeof runStationAttempt>[1]["instances"];
  onOperatorSignal?: (payload: Record<string, unknown>, resume: () => void, signal?: AbortSignal) => void | Promise<void>;
  onPlan?: (snapshot: Snapshot, job: Job, report: GateReport, warehouse: AsyncWarehouse) => Promise<PlanCommit | undefined>;
};

export class AsyncRunner {
  private instanceManager?: Promise<Instances>;
  private activeInstanceSnapshot?: Snapshot;
  constructor(private readonly options: AsyncRunnerOptions) {}

  async checkInputs(snapshot: Snapshot, stationRef: string, inputs: Record<string, string | string[]>, params: Record<string, unknown> = {}) {
    return new Gate(snapshot, this.options.warehouse, join(this.options.root, "tmp", "gate"), this.options.provider)
      .checkInputsAsync(stationRef, inputs, params);
  }

  async run(jobId: string, snapshot: Snapshot, signal?: AbortSignal, ownership?: Ownership): Promise<Job> {
    signal?.throwIfAborted();
    const job = await this.options.jobs.get(jobId);
    if (terminalStates.has(job.state)) return job;
    if (job.epoch !== snapshot.epoch) throw new FactoryError("EPOCH_MISMATCH", "任务快照不匹配", { jobId });
    const station = snapshot.spec(job.station);
    const machine = snapshot.spec(snapshot.key("Machine", station.machine));
    const error = unavailableServiceOperator(snapshot, job.station, station, machine.form);
    if (error) {
      return this.options.jobs.db.transaction(async (db) => {
        await ownership?.(db);
        signal?.throwIfAborted();
        const jobs = new AsyncJobRepository(db, this.options.jobs.clock, this.options.jobs.ids);
        const current = await jobs.get(jobId);
        if (terminalStates.has(current.state)) return current;
        if (current.state === "AWAITING_APPROVAL" || current.state === "AWAITING_FOREMAN") await jobs.transition(jobId, "FAILED", { error });
        return jobs.transition(jobId, "DEAD", { error });
      });
    }
    if (ownership) await this.options.jobs.db.transaction(ownership);
    let instances = this.options.instances;
    if (!instances && instanceConfig(machine).mode !== "once") {
      instances = await this.getInstances(this.activeInstanceSnapshot ?? snapshot);
      if (instanceConfig(machine).mode === "resident" && !this.activeInstanceSnapshot) await this.reconcileInstances(snapshot);
    }
    return new AsyncJobExecution({ ...this.options, instances }, snapshot, signal, ownership).run(jobId);
  }

  async reconcileInstances(snapshot: Snapshot): Promise<void> {
    this.activeInstanceSnapshot = snapshot;
    if (this.options.instances) return;
    if (!this.instanceManager && !snapshot.keys("Machine").some((key) => snapshot.spec(key).runtime?.instance === "resident")) return;
    await (await this.getInstances(snapshot)).reconcile(snapshot);
  }

  async close(): Promise<void> {
    const instances = await this.instanceManager;
    await instances?.close();
  }

  private getInstances(snapshot: Snapshot): Promise<Instances> {
    this.instanceManager ??= (async () => {
      const { root, jobs, provider } = this.options;
      const storage = new AsyncInstanceStorage(root, jobs.db, jobs.clock, jobs.ids);
      await storage.init();
      return new Instances(storage, snapshot, provider, () => {
        const active = this.activeInstanceSnapshot ?? snapshot;
        return {
          snapshot: active,
          adopt: (station, directory, options) => new AsyncJobExecution(this.options, active).adopt(station, directory, options),
        };
      });
    })().catch((error) => { this.instanceManager = undefined; throw error; });
    return this.instanceManager;
  }
}

class AsyncJobExecution {
  constructor(
    private readonly options: AsyncRunnerOptions, private readonly snapshot: Snapshot,
    private readonly signal?: AbortSignal, private readonly ownership?: Ownership,
  ) {}

  private get jobs() { return this.options.jobs; }
  private get provider() { return this.options.provider; }
  private get warehouse() { return this.options.warehouse; }
  private get approvals() { return this.options.approvals; }
  private get receipts() { return this.options.receipts; }
  private get root() { return this.options.root; }

  private async transaction<T>(work: (db: AsyncStateDatabase, jobs: AsyncJobRepository) => Promise<T>): Promise<T> {
    this.signal?.throwIfAborted();
    return this.jobs.db.transaction(async (db) => {
      await this.ownership?.(db);
      this.signal?.throwIfAborted();
      return work(db, new AsyncJobRepository(db, this.jobs.clock, this.jobs.ids));
    });
  }

  private transition(id: string, state: JobState, patch?: TransitionPatch): Promise<Job> {
    return this.transaction((_db, jobs) => jobs.transition(id, state, patch));
  }

  private async loadInputs(job: Job): Promise<StationInputs> {
    const station = this.snapshot.spec(job.station);
    const inputs: StationInputs = {};
    for (const [port, ids] of Object.entries(job.inputs)) {
      const beans = await Promise.all(ids.map((id) => this.warehouse.get(id)));
      inputs[port] = String(station.inputs[port].type).startsWith("list<") ? beans : beans[0];
    }
    return inputs;
  }

  async adopt(station: string, directory: string, options: { labels?: Record<string, string>; by: string; trigger: Record<string, unknown> }): Promise<Job> {
    if (this.snapshot.spec(station).role !== "source") throw new FactoryError("EMIT_INVALID", "只有 Source 工位可以接收实例产出");
    const job = await this.jobs.create({ station, epoch: this.snapshot.epoch, inputs: {}, params: {} });
    const root = stationAttemptPath(this.root, job);
    const outDir = join(root, "out");
    mkdirSync(root, { recursive: true, mode: 0o700 });
    cpSync(directory, outDir, { recursive: true, verbatimSymlinks: true });
    await this.jobs.appendEvent(job.id, "job.adopted", { job: job.id, station, by: options.by, trigger: options.trigger });
    await this.transition(job.id, "PROVISIONING");
    await this.transition(job.id, "RUNNING");
    await this.transition(job.id, "GATING");
    const report = await this.gate(join(root, "gate"), job).inspect(station, { jobId: job.id, attempt: job.attempt, outDir, inputs: {}, params: {} });
    if (report.data.verdict !== "pass") return this.transition(job.id, "DEAD", {
      feedback: report.data.feedback, error: { code: report.data.verdict === "error" ? "GATE_ERROR" : "GATE_REJECTED" },
    });
    return this.seal(job, report, true, undefined, options.labels, options.by);
  }

  async run(id: string): Promise<Job> {
    this.signal?.throwIfAborted();
    let job = await this.jobs.get(id);
    if (terminalStates.has(job.state)) return job;
    if (job.epoch !== this.snapshot.epoch) throw new FactoryError("EPOCH_MISMATCH", "任务快照不匹配", { jobId: id });
    const station = this.snapshot.spec(job.station);
    const role = station.role;
    const service = this.snapshot.spec(this.snapshot.key("Machine", station.machine)).form === "service";
    const phase = station.phases?.includes("propose") ? "propose" : "execute";
    if (!["transform", "converter", "source", "sink", "planner"].includes(role)) {
      return this.transition(id, "DEAD", { error: { code: "ROLE_UNSUPPORTED" } });
    }
    if (role === "planner" && (!this.options.onPlan || typeof job.runValue?.id !== "string")) {
      return this.transition(id, "DEAD", { error: { code: "RUN_PLAN_INVALID", detail: { reason: "planner-outside-run" } } });
    }
    if (job.state === "GATING") await this.provider.reap(id, job.attempt);
    if (job.phase === "execute" && ["RUNNING", "AWAITING_APPROVAL", "AWAITING_FOREMAN"].includes(job.state)) {
      if (role === "sink") {
        await this.provider.reap(id, job.attempt);
        return this.failSink(job, { code: "OPERATOR_INTERRUPTED" });
      }
    }
    while (!terminalStates.has(job.state)) {
      this.signal?.throwIfAborted();
      if (job.state === "FAILED" || job.state === "REJECTED") {
        const limit = station.limits?.retries?.[job.state.toLowerCase()] ?? 0;
        const retry = (await this.jobs.countTransitions(id, job.state)) <= limit;
        job = await this.transition(id, retry ? "PENDING" : "DEAD", retry && phase === "propose" ? { phase, costUsd: 0 } : {});
        continue;
      }
      if (job.state === "PENDING") {
        try {
          const inputs: Record<string, string | string[]> = {};
          for (const [port, ids] of Object.entries(job.inputs)) {
            const list = String(station.inputs?.[port]?.type).startsWith("list<");
            inputs[port] = list || ids.length !== 1 ? ids : ids[0];
          }
          await this.gate(join(this.root, "tmp", "gate"), job).checkInputsAsync(job.station, inputs, job.params);
          paramsValue(this.snapshot, job.station, job.params);
        } catch (error) {
          return this.transition(id, "DEAD", { error: this.failure(error) });
        }
        job = await this.transition(id, "PROVISIONING", { phase });
      }
      if (job.phase === "propose" && ["RUNNING", "AWAITING_APPROVAL"].includes(job.state)) {
        await this.approvals.expireDue({ jobId: id, attempt: job.attempt });
        const proposal = (await this.approvals.list({ jobId: id, attempt: job.attempt })).find((item) => item.phase === "propose");
        if (proposal) {
          if (proposal.status === "pending" && job.state === "AWAITING_APPROVAL") return job;
          job = await this.transaction((_db, jobs) => this.continueProposal(jobs, job, proposal, job.costUsd));
          if (job.state === "AWAITING_APPROVAL") return job;
          continue;
        }
      }
      if (job.state === "AWAITING_APPROVAL" || job.state === "AWAITING_FOREMAN") {
        await this.provider.reap(id, job.attempt);
        await this.approvals.closePending(id, job.attempt, "工位执行进程已中断");
        job = await this.transition(id, "FAILED", { error: { code: "OPERATOR_INTERRUPTED" } });
        continue;
      }
      try {
        if (role === "sink" && job.phase === "execute" && job.state === "PROVISIONING") {
          job = await this.claimSink(job, station.verify_receipt);
          if (terminalStates.has(job.state)) return job;
        }
        if (job.state !== "GATING" || service && await this.serviceOutputsNeedRecovery(job)) job = await this.attempt(job);
        if (job.state === "AWAITING_APPROVAL") return job;
        if (job.state === "GATING") job = await this.finish(job);
      } catch (error) {
        this.signal?.throwIfAborted();
        job = await this.jobs.get(id);
        if (terminalStates.has(job.state) || job.state === "FAILED" || job.state === "REJECTED") throw error;
        const failure = this.failure(error);
        if (role === "sink" && job.phase === "execute" && job.state !== "PROVISIONING") {
          return job.state === "GATING" ? this.transition(id, "DEAD", { error: failure }) : this.failSink(job, failure);
        }
        if (service && job.state === "RUNNING") {
          job = await this.transaction(async (_db, jobs) => {
            const state = await jobs.serviceOperationState(id);
            if (state === "submitting" || state === "outcome_unknown") {
              await jobs.markServiceOutcomeUnknown(id);
              return jobs.transition(id, "DEAD", { error: { code: "SERVICE_OUTCOME_UNKNOWN", detail: { cause: failure } } });
            }
            if (failure.code === "SERVICE_OPERATION_CONFLICT") return jobs.transition(id, "DEAD", { error: failure });
            return jobs.transition(id, "FAILED", { error: failure });
          });
          continue;
        }
        job = await this.transition(id, job.state === "PROVISIONING" && job.phase !== "propose" ? "DEAD" : "FAILED", { error: failure });
      }
    }
    return job;
  }

  private failure(error: unknown): Record<string, unknown> {
    return error instanceof FactoryError || error instanceof PodmanError
      ? { code: error.code, message: error.message, ...(error.detail ? { detail: error.detail } : {}) }
      : { code: "OPERATOR_FAILED", message: error instanceof Error ? error.message : String(error) };
  }

  private gate(root: string, job: Job): Gate {
    return new Gate(this.snapshot, this.warehouse, root, this.provider, job.timeoutMs, this.signal);
  }

  private async serviceOutputsNeedRecovery(job: Job): Promise<boolean> {
    const checkpoint = await this.jobs.serviceOutputCheckpoint(job.id);
    if (!checkpoint) return false;
    if (!checkpoint.complete || !checkpoint.outputs.length) return true;
    const out = join(stationAttemptPath(this.root, job), "out");
    for (const file of checkpoint.outputs) {
      if (await digestFile(join(out, file.path)).catch(() => undefined) !== file.digest) return true;
    }
    return false;
  }

  private attempt(job: Job): Promise<Job> {
    const recoveringGate = job.state === "GATING";
    const operation = <T>(work: (jobs: AsyncJobRepository) => Promise<T>) => this.transaction(async (_db, jobs) => {
      await jobs.assertServiceAttempt(job.id, job.attempt, recoveringGate ? "GATING" : "RUNNING");
      return work(jobs);
    });
    const gateway = new ServiceGateway({
      clock: this.jobs.clock,
      event: (id, kind, data) => this.transaction((_db, jobs) => jobs.appendEvent(id, kind, data)),
      operation: {
        prepare: (request, provider) => operation((jobs) => jobs.prepareServiceOperation(job.id, request, provider)),
        begin: () => recoveringGate ? Promise.resolve(false) : operation((jobs) => jobs.beginServiceSubmission(job.id, job.attempt)),
        submitted: (taskId, endpoint) => operation((jobs) => jobs.recordServiceTask(job.id, job.attempt, taskId, endpoint)),
        progress: (taskId, state, outputs) => operation((jobs) => jobs.recordServiceProgress(job.id, taskId, state, outputs)),
      },
    }, this.snapshot);
    return runStationAttempt(job, {
      root: this.root, snapshot: this.snapshot, warehouse: this.warehouse, provider: this.provider,
      gateway, signal: this.signal, retryServiceReads: true, instances: this.options.instances,
      loadInputs: (current) => this.loadInputs(current), getJob: (id) => this.jobs.get(id),
      transition: (id, status, patch) => this.transition(id, status, patch),
      listApprovals: (current) => this.approvals.list({ jobId: current.id, attempt: current.attempt }),
      closeApprovals: (current) => {
        if (!this.signal?.aborted) return this.approvals.closePending(current.id, current.attempt, "工位执行已结束");
      },
      openProposal: (current, payload, inputs, cost) => this.openProposal(current, payload, inputs, cost),
      failSink: (current, cause, cost) => this.failSink(current, cause, cost),
      mailbox: (current, sandbox, inputs, root, ctl) => this.mailbox(current, sandbox, inputs, root, ctl),
    });
  }

  private async openProposal(job: Job, payload: ProposalPayload, inputs: StationInputs, costUsd: number): Promise<Job> {
    const settings = this.snapshot.spec(job.station).approval;
    if (!settings?.propose) throw new FactoryError("APPROVAL_RULE_MISSING", "工位缺少方案审批规则", { station: job.station });
    const { route, note } = resolveApprovalRoute(this.snapshot, job.station, "propose", settings.propose, payload, { jobId: job.id, attempt: job.attempt, inputs, params: job.params });
    if (route === "review" && !approvalReviewQuorum(this.snapshot)) throw new FactoryError("REVIEW_QUORUM_UNSET", "复核法定人数没有设置", { station: job.station });
    return this.transaction(async (db, jobs) => {
      const approvals = new AsyncApprovalRepository(db, this.approvals.clock, this.approvals.ids);
      const deadline = settings.timeout == null ? null : utcIso(new Date(this.jobs.clock.now().getTime() + parseDuration(settings.timeout) * 1000));
      const proposal = await approvals.open({
        jobId: job.id, attempt: job.attempt, requestId: `proposal:${job.id}:${job.attempt}`,
        phase: "propose", route, kind: "propose", summary: payload.summary, costUsd: payload.cost_estimate_usd,
        payload: { ...payload }, deadline, note, automaticDecision: route === "auto" ? "approve" : undefined,
      });
      await jobs.appendEvent(job.id, "approval.requested", { id: proposal.id, job: job.id, phase: "propose", route, deadline });
      return this.continueProposal(jobs, await jobs.get(job.id), proposal, costUsd);
    });
  }

  private continueProposal(jobs: AsyncJobRepository, job: Job, proposal: Approval, costUsd: number): Promise<Job> {
    if (proposal.status === "pending") return jobs.transition(job.id, "AWAITING_APPROVAL", { costUsd });
    if (proposal.status === "approved") return job.proposalOnly
      ? jobs.transition(job.id, "SEALED", { costUsd })
      : jobs.transition(job.id, "PROVISIONING", { phase: "execute", costUsd });
    return jobs.transition(job.id, "FAILED", { costUsd, error: { code: approvalCtlResult(proposal)?.code ?? "APPROVAL_DENIED", detail: { approval: proposal.id } } });
  }

  private mailbox(job: Job, sandbox: Sandbox, inputs: StationInputs, root: string, ctl: string): CtlServer {
    const waiting = new Set<string>();
    return new CtlServer(ctl, {
      handle: async ({ id, op, args }) => {
        if (op === "check") return stationPreflight(this.snapshot, this.warehouse, this.provider, job, sandbox, inputs, { id, op, args }, root);
        if (op === "operator.signal") return this.operatorSignal(job, id, args);
        if (op !== "approval" || typeof args.kind !== "string" || typeof args.summary !== "string"
          || (args.cost_usd !== undefined && (typeof args.cost_usd !== "number" || !Number.isFinite(args.cost_usd) || args.cost_usd < 0))) {
          return { id, ok: false, result: null, error: { code: "CTL_REQUEST_INVALID", message: "请求参数不合法" } };
        }
        const payload = approvalPayload({ kind: args.kind, summary: args.summary, cost_usd: args.cost_usd as number | undefined });
        const settings = this.snapshot.spec(job.station).approval;
        const { route, note } = resolveApprovalRoute(this.snapshot, job.station, "in_run", settings?.in_run, payload, { jobId: job.id, attempt: job.attempt, inputs, params: job.params });
        const missingQuorum = route === "review" && !approvalReviewQuorum(this.snapshot);
        const request = await this.transaction(async (db, jobs) => {
          const approvals = new AsyncApprovalRepository(db, this.approvals.clock, this.approvals.ids);
          const timeout = settings?.timeout === undefined ? 600 : parseDuration(settings.timeout);
          const deadline = utcIso(new Date(this.jobs.clock.now().getTime() + timeout * 1000));
          const key = `mailbox:${job.id}:${job.attempt}:${id}`;
          const approval = await approvals.open({
            jobId: job.id, attempt: job.attempt, requestId: key, phase: "in_run", route,
            kind: payload.kind, summary: payload.summary, costUsd: payload.cost_usd, payload, deadline,
            note: missingQuorum ? "REVIEW_QUORUM_UNSET" : note,
            automaticDecision: route === "auto" ? "approve" : route === "missing" || missingQuorum ? "deny" : undefined,
          });
          if (approval.status === "pending" && !waiting.has(id)) {
            if ((await jobs.get(job.id)).state === "RUNNING") await jobs.transition(job.id, "AWAITING_APPROVAL");
            await jobs.appendEvent(job.id, "approval.requested", { id: approval.id, job: job.id, phase: "in_run", route, deadline });
          }
          return approval;
        });
        await this.approvals.expireDue({ jobId: job.id, attempt: job.attempt });
        const current = await this.approvals.get(request.id);
        const result = approvalCtlResult(current);
        if (!result) { waiting.add(id); return undefined; }
        const ok = result.decision === "approve";
        return { id, ok, result: { ...result, by: current.decidedBy }, error: ok ? null : { code: result.code, message: result.note || result.code } };
      },
    }, {
      afterResponse: async (request) => {
        if (waiting.delete(request.id) && !waiting.size && (await this.jobs.get(job.id)).state === "AWAITING_APPROVAL") {
          await this.transition(job.id, "RUNNING");
        }
      },
    });
  }

  private async operatorSignal(job: Job, id: string, args: Record<string, unknown>): Promise<CtlResponse> {
    if (typeof args.summary !== "string" || !args.summary.trim() || args.summary.length > 4000
      || (args.kind !== undefined && (typeof args.kind !== "string" || !/^[a-z][a-z0-9_.-]{0,63}$/.test(args.kind)))
      || (args.detail !== undefined && typeof args.detail !== "string")) {
      return { id, ok: false, result: null, error: { code: "CTL_REQUEST_INVALID", message: "消息参数不合法" } };
    }
    const requiresAction = args.requires_action !== false;
    const summary = args.summary.trim();
    const notification = { id, job_id: job.id, attempt: job.attempt, station: job.station, kind: args.kind ?? "question", summary,
      ...(args.detail === undefined ? {} : { detail: args.detail }), source: "script", requires_action: requiresAction, at: this.jobs.clock.now().toISOString() };
    if (this.options.onOperatorSignal) {
      let resolve!: () => void;
      const promise = new Promise<void>((complete) => { resolve = complete; });
      this.signal?.addEventListener("abort", resolve, { once: true });
      try {
        if (requiresAction) await this.transition(job.id, "AWAITING_FOREMAN", { error: { code: "WAITING_FOREMAN", message: summary } });
        await this.options.onOperatorSignal(notification, resolve, this.signal);
        if (requiresAction) {
          if (!this.signal?.aborted) await promise;
          this.signal?.throwIfAborted();
          await this.transition(job.id, "RUNNING");
        }
      } finally { this.signal?.removeEventListener("abort", resolve); }
    } else {
      await this.transaction((_db, jobs) => jobs.appendEvent(job.id, "operator.signal", notification));
      if (requiresAction) return { id, ok: false, result: null, error: { code: "WAITING_FOREMAN", message: "工位没有配置厂长信号处理" } };
    }
    return { id, ok: true, result: { accepted: true, signal_id: id }, error: null };
  }

  private claimSink(job: Job, verifyMethod: string): Promise<Job> {
    return this.transaction(async (db, jobs) => {
      const receipts = new AsyncReceiptRepository(db, this.receipts.clock, this.receipts.ids);
      if (await receipts.forJob(job.id)) return job;
      const key = job.idempotencyKey ?? sinkKey(this.snapshot, job.station, await this.loadInputs(job), job.params, job.runValue);
      const claimed = await receipts.claim({ station: job.station, key, jobId: job.id,
        runId: typeof job.runValue?.id === "string" ? job.runValue.id : undefined, inputs: job.inputs, verifyMethod });
      await jobs.appendEvent(job.id, claimed.kind === "duplicate" ? "sink.duplicate" : "sink.claimed", {
        job: job.id, station: job.station, receipt: claimed.receipt.id,
      });
      return claimed.kind === "duplicate" ? jobs.transition(job.id, "SEALED") : job;
    });
  }

  private failSink(job: Job, cause: Record<string, unknown>, costUsd = job.costUsd): Promise<Job> {
    return this.transaction(async (_db, jobs) => {
      const error = { code: "SINK_OUTCOME_UNKNOWN", detail: { job: job.id, cause } };
      const latest = await jobs.get(job.id);
      if (latest.state === "AWAITING_APPROVAL" || latest.state === "AWAITING_FOREMAN") await jobs.transition(job.id, "FAILED", { error, costUsd });
      return jobs.transition(job.id, "DEAD", { error, costUsd });
    });
  }

  private async finish(job: Job): Promise<Job> {
    const root = stationAttemptPath(this.root, job);
    const out = join(root, "out");
    const ctl = join(root, "ctl");
    const station = this.snapshot.spec(job.station);
    const machine = this.snapshot.spec(this.snapshot.key("Machine", station.machine));
    const recipe = machine.recipes[station.recipe];
    const inputs = await this.loadInputs(job);
    if (station.role === "sink") return this.finishSink(job, recipe, inputs, ctl);
    const request = stationHarvestRequest(this.snapshot, recipe.outputs ?? {}, inputs, job.params);
    if (Object.keys(request.outputs).length) {
      const result = await harvest({ request, ctl, workspace: join(root, "workspace"), out, in: join(root, "in") });
      if (!result.ok) return this.transition(job.id, "FAILED", { error: { code: "HARVEST_FAILED", detail: result } });
    }
    const report = await this.gate(join(root, "gate"), job).inspect(job.station, { jobId: job.id, attempt: job.attempt, outDir: out, inputs, params: job.params });
    if (report.data.verdict !== "pass") {
      const failed = report.data.verdict === "error";
      return this.transition(job.id, failed ? "FAILED" : "REJECTED", { feedback: report.data.feedback, error: { code: failed ? "GATE_ERROR" : "GATE_REJECTED" } });
    }
    try {
      const commitPlan = station.role === "planner" ? await this.options.onPlan?.(this.snapshot, job, report, this.warehouse) : undefined;
      if (station.role === "planner" && !commitPlan) throw new FactoryError("PLAN_INVALID", "计划通过检验后未绑定到产线");
      return await this.seal(job, report, station.role === "source", commitPlan);
    } catch (error) {
      if (!(error instanceof FactoryError) || (error.code !== "PLAN_INVALID" && error.code !== "PLAN_BUDGET")) throw error;
      return this.transition(job.id, "REJECTED", { feedback: error.message, error: this.failure(error) });
    }
  }

  private seal(job: Job, report: GateReport, external: boolean, commitPlan?: PlanCommit, labels?: Record<string, string>, by?: string): Promise<Job> {
    const seals = Object.values(report.data.outputs).flat().map((id): [string, Record<string, unknown>] => [id, report.data.facts[id] ?? {}]);
    return this.transaction(async (db, jobs) => {
      const latest = await jobs.get(job.id);
      if (latest.attempt !== job.attempt || latest.state !== "GATING") throw new FactoryError("JOB_STATE_INVALID", "工位尝试已结束");
      const warehouse = new AsyncWarehouse(this.warehouse.root, db, this.warehouse.clock, this.warehouse.ids, this.warehouse.blob);
      await warehouse.sealMany(seals, job.id, report.digest());
      await warehouse.recordLineage(job.id, job.inputs, report.data.outputs);
      for (const [id] of seals) for (const [key, value] of Object.entries(labels ?? {})) await warehouse.label(id, key, value, by ?? "external");
      if (external) await jobs.appendEvent(job.id, "source.ingested", { job: job.id, station: job.station, external, params: job.params, outputs: report.data.outputs });
      const sealed = await jobs.transition(job.id, "SEALED", { outputs: report.data.outputs, external });
      await commitPlan?.(db, sealed);
      return sealed;
    });
  }

  private async finishSink(job: Job, recipe: { receipt?: Parameters<typeof renderReceiptPayload>[0] }, inputs: StationInputs, ctl: string): Promise<Job> {
    let receipt = await this.receipts.forJob(job.id);
    if (!receipt) throw new FactoryError("RECEIPT_NOT_FOUND", "找不到工位的发布回执", { job: job.id });
    const receiptId = receipt.id;
    if (receipt.status === "claimed") {
      try {
        const payload = await readReceiptPayload(ctl, job.id) ?? renderReceiptPayload(recipe.receipt, inputs, job.params);
        if (!payload) throw new FactoryError("RECEIPT_MISSING", "发布工位没有留下回执", { job: job.id });
        receipt = await this.transaction(async (db, jobs) => {
          const published = await new AsyncReceiptRepository(db, this.receipts.clock, this.receipts.ids).publish(receiptId, payload);
          await jobs.appendEvent(job.id, "sink.published", { job: job.id, receipt: receiptId });
          return published;
        });
      } catch (error) {
        if (error instanceof FactoryError && error.code === "RECEIPT_INVALID") {
          await this.transaction((db) => new AsyncReceiptRepository(db, this.receipts.clock, this.receipts.ids)
            .noteFormatError(receiptId, error.detail.problems ?? "receipt.json"));
        }
        throw error;
      }
    }
    if (receipt.status === "verified") return this.transition(job.id, "SEALED");
    const result = await verifyStationReceipt(this.root, this.warehouse, (id) => this.jobs.get(id), this.snapshot, this.provider, receipt, this.signal);
    return this.transaction(async (db, jobs) => {
      await new AsyncReceiptRepository(db, this.receipts.clock, this.receipts.ids).settle(receiptId, result);
      await jobs.appendEvent(job.id, result.ok ? "sink.verified" : "sink.unverified", { job: job.id, receipt: receiptId });
      return result.ok ? jobs.transition(job.id, "SEALED") : jobs.transition(job.id, "DEAD", {
        error: { code: "RECEIPT_UNVERIFIED", detail: { job: job.id, receipt: receiptId, detail: result.detail } },
      });
    });
  }
}
