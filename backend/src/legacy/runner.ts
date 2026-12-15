import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { PodmanError, type ContainerProvider, type Sandbox } from "../../runtime/podman";
import { Approvals, type Approval } from "./approvals";
import { readReceiptPayload, ReceiptStore, recordSourceProvenance, renderReceiptPayload, sinkKey, verifyReceipt } from "./connectors";
import type { Context } from "./context";
import { compilePlan, exceedsPlanBudget, planCost } from "./dynamic-plan";
import { FactoryError } from "./errors";
import { CtlServer, harvest } from "./factoryctl";
import { Gate } from "./gate";
import { appendJobEvent, JobStore, terminalStates, type Job, type JobPhase } from "./jobs";
import { recordPlanResolutions } from "./plan-resolutions";
import { RunStore } from "./runs";
import type { RunPlan } from "./runplan";
import { ServiceGateway, unavailableServiceOperator } from "./service-gateway";
import { Instances } from "./instances";
import type { Snapshot } from "./snapshot";
import { paramsValue } from "./values";
import type { Bean } from "./warehouse";
import { runStationAttempt, stationAttemptPath, stationHarvestRequest, stationPreflight } from "./station-attempt";

export class Runner {
  readonly jobs: JobStore;
  readonly approvals: Approvals;
  readonly receipts: ReceiptStore;
  readonly instances: Instances;

  constructor(readonly context: Context, readonly snapshot: Snapshot, readonly provider: ContainerProvider,
    readonly options: { onOperatorSignal?: (signal: Record<string, unknown>, resume: () => void) => void | Promise<void>; gateway?: ServiceGateway; instances?: Instances; signal?: AbortSignal } = {}) {
    this.jobs = new JobStore(context.db, context.clock, context.ids);
    this.approvals = new Approvals(context, snapshot, this.jobs);
    this.receipts = new ReceiptStore(context);
    this.instances = options.instances ?? new Instances(context, snapshot, provider, () => this);
  }

  submit(stationRef: string, inputs: Record<string, string | string[]>, params: Record<string, unknown>, runValue?: Record<string, unknown>,
    options: { proposalOnly?: boolean; timeoutMs?: number } = {},
  ): Job {
    const station = this.snapshot.key("Station", stationRef);
    const spec = this.snapshot.spec(station);
    const role = spec.role;
    if (role === "source" && runValue !== undefined) {
      const budget = runValue?.budget;
      if (!runValue || !["id", "epoch", "line"].every((name) => Object.hasOwn(runValue, name))
        || !budget || typeof budget !== "object" || Array.isArray(budget)
        || !["cap_usd", "spent_usd", "remaining_usd"].every((name) => Object.hasOwn(budget, name))) {
        throw new FactoryError("POLICY_VIOLATION", "运行值不完整，拒绝启动", { station, role, reason: "run" });
      }
    }
    if (options.proposalOnly && (role !== "sink" || !spec.phases?.includes("propose"))) {
      throw new FactoryError("CONTRACT_SINK_NO_PROPOSE", "试运行需要两阶段 Sink 工位", { station });
    }
    if (options.timeoutMs !== undefined && (!Number.isFinite(options.timeoutMs) || options.timeoutMs <= 0)) {
      throw new FactoryError("SANDBOX_SPEC_INVALID", "任务超时必须为正有限数", { station });
    }
    const gate = new Gate(this.snapshot, this.context.warehouse, join(this.context.root, "tmp", "gate"), this.provider);
    const checkedInputs = gate.checkInputs(station, inputs, params);
    const effectiveParams = paramsValue(this.snapshot, station, params);
    const ids = Object.fromEntries(Object.entries(checkedInputs).map(([port, value]) => [
      port, (Array.isArray(value) ? value : [value]).map((bean) => bean.id),
    ]));
    return this.jobs.create({
      station, epoch: this.snapshot.epoch, inputs: ids, params: effectiveParams, runValue,
      phase: spec.phases?.includes("propose") ? "propose" : "execute",
      idempotencyKey: role === "sink" && !options.proposalOnly ? sinkKey(this.snapshot, station, checkedInputs, effectiveParams, runValue) : undefined,
      ...options,
    });
  }

  adopt(id: string): Job;
  adopt(station: string, outDir: string, options?: { labels?: Record<string, string>; by?: string; trigger?: Record<string, unknown> }): Promise<Job>;
  adopt(idOrStation: string, outDir?: string, options?: { labels?: Record<string, string>; by?: string; trigger?: Record<string, unknown> }): Job | Promise<Job> {
    if (outDir === undefined) return this.jobs.get(idOrStation);
    return this.adoptOutput(idOrStation, outDir, options);
  }

  private async adoptOutput(stationRef: string, sourceDir: string, options: { labels?: Record<string, string>; by?: string; trigger?: Record<string, unknown> } = {}): Promise<Job> {
    const station = this.snapshot.key("Station", stationRef);
    const spec = this.snapshot.spec(station);
    if (spec.role !== "source") throw new FactoryError("EMIT_INVALID", "只有 source 工位可以接收实例产出", { reason: "role", station });
    if (!existsSync(sourceDir) || !lstatSync(sourceDir).isDirectory()) {
      throw new FactoryError("EMIT_INVALID", "实例产出目录不存在", { reason: "dir", path: sourceDir });
    }
    const job = this.jobs.create({ station, epoch: this.snapshot.epoch, inputs: {}, params: {} });
    const attemptRoot = this.attemptPath(job);
    const outDir = join(attemptRoot, "out");
    mkdirSync(outDir, { recursive: true });
    for (const name of readdirSync(sourceDir)) {
      if (name === "." || name === "..") continue;
      cpSync(join(sourceDir, name), join(outDir, name), { recursive: true, force: true, verbatimSymlinks: true });
    }
    appendJobEvent(this.context.db, this.context.ids, job.id, "job.adopted", {
      job: job.id, station, by: options.by ?? "external", trigger: options.trigger ?? { on: "emit" },
    }, this.context.clock.now().toISOString());
    this.jobs.transition(job.id, "PROVISIONING");
    this.jobs.transition(job.id, "RUNNING");
    this.jobs.transition(job.id, "GATING");
    const gate = new Gate(this.snapshot, this.context.warehouse, join(attemptRoot, "gate"), this.provider, job.timeoutMs);
    const report = await gate.inspect(station, { jobId: job.id, attempt: job.attempt, outDir, inputs: {}, params: {} });
    if (report.data.verdict !== "pass") {
      const failed = this.jobs.transition(job.id, "DEAD", {
        feedback: report.data.feedback,
        error: { code: report.data.verdict === "error" ? "GATE_ERROR" : "GATE_REJECTED" },
      });
      throw new FactoryError("EMIT_INVALID", "实例产出未通过出厂检验", { reason: "gate", job: failed.id, feedback: report.data.feedback });
    }
    const seals = Object.values(report.data.outputs).flat().map((id): [string, Record<string, unknown>] => [id, report.data.facts[id] ?? {}]);
    const sealed = this.context.db.transaction(() => {
      this.context.warehouse.sealMany(seals, job.id, report.digest());
      this.context.warehouse.recordLineage(job.id, {}, report.data.outputs);
      recordSourceProvenance(this.context, job, report.data.outputs);
      return this.jobs.transition(job.id, "SEALED", { outputs: report.data.outputs, external: true });
    }).immediate();
    const labels = options.labels ?? {};
    for (const bean of Object.values(sealed.outputs).flat()) {
      for (const [key, value] of Object.entries(labels)) this.context.warehouse.label(bean, key, value, options.by ?? `instance:${options.by ?? "external"}`);
    }
    return sealed;
  }

  async run(id: string): Promise<Job> {
    const job = this.jobs.get(id);
    if (terminalStates.has(job.state)) return job;
    if (job.epoch !== this.snapshot.epoch) throw new FactoryError("EPOCH_MISMATCH", "Job snapshot does not match", { jobId: id });
    const station = this.snapshot.spec(job.station);
    const machine = this.snapshot.key("Machine", station.machine);
    const form = this.snapshot.spec(machine).form;
    const error = unavailableServiceOperator(this.snapshot, job.station, station, form);
    if (station.role === "source") {
      if (form === "service" && !this.options.gateway && !error) {
        throw new FactoryError("FORM_UNSUPPORTED", "Source 工位不支持服务型机器", { station: job.station, machine, form });
      }
    }
    if (job.proposalOnly && job.phase !== "propose") {
      throw new FactoryError("JOB_STATE_INVALID", "试运行任务只可执行方案阶段", { jobId: id, state: job.state });
    }
    this.jobs.acquireExecution(id);

    try {
      if (this.options.signal?.aborted) return this.cancelJob(job);
      if (error) {
        return this.context.db.transaction(() => {
          const current = this.jobs.get(id);
          if (terminalStates.has(current.state)) return current;
          if (current.state === "AWAITING_APPROVAL" || current.state === "AWAITING_FOREMAN") this.jobs.transition(id, "FAILED", { error });
          return this.jobs.transition(id, "DEAD", { error });
        }).immediate();
      }
      return await this.runLoop(this.jobs.get(id));
    } finally {
      this.jobs.releaseExecution(id);
    }
  }

  private cancelJob(job: Job): Job {
    if (terminalStates.has(job.state)) return job;
    const cause = { code: "RUN_CANCELLED" };
    const error = job.phase === "execute" && this.snapshot.spec(job.station).role === "sink" && this.receipts.forJob(job.id)
      ? { code: "SINK_OUTCOME_UNKNOWN", detail: { job: job.id, cause } } : cause;
    return this.context.db.transaction(() => {
      if (job.state === "AWAITING_APPROVAL" || job.state === "AWAITING_FOREMAN") {
        this.approvals.closePending({ jobId: job.id, attempt: job.attempt }, "产线运行已取消");
        this.jobs.transition(job.id, "FAILED", { error });
      }
      return this.jobs.transition(job.id, "DEAD", { error });
    }).immediate();
  }

  private async runLoop(initial: Job): Promise<Job> {
    let job = initial;
    const station = this.snapshot.spec(job.station);
    const role = station.role;
    const initialPhase: JobPhase = station.phases?.includes("propose") ? "propose" : "execute";
    if (terminalStates.has(job.state)) return job;
    if (role === "planner" && job.state === "PENDING") {
      const runId = job.runValue?.id;
      const runs = new RunStore(this.context.db, this.context.clock, this.context.ids);
      if (typeof runId !== "string" || !runs.plannerNode(runId, job.id)) {
        return this.jobs.transition(job.id, "DEAD", {
          error: { code: "RUN_PLAN_INVALID", message: "Planner 工位需要归属到一条产线运行", detail: { reason: "planner-outside-run" } },
        });
      }
    }
    if (job.state === "PENDING" && !["transform", "converter", "source", "sink", "planner"].includes(role)) {
      return this.jobs.transition(job.id, "DEAD", {
        error: { code: "ROLE_UNSUPPORTED", message: "工位角色需要专用执行路径", detail: { role, station: job.station } },
      });
    }
    if (job.state === "GATING") await this.provider.reap(job.id, job.attempt);
    if (role === "sink" && job.phase === "execute" && (job.state === "RUNNING" || job.state === "AWAITING_APPROVAL")) {
      await this.provider.reap(job.id, job.attempt);
      this.approvals.closePending({ jobId: job.id, attempt: job.attempt }, "工位执行进程已中断");
      return this.failSink(job, { code: "OPERATOR_INTERRUPTED" });
    }
    while (!terminalStates.has(job.state)) {
      if (this.options.signal?.aborted) return this.cancelJob(job);
      if (job.state === "FAILED" || job.state === "REJECTED") {
        const limit = station.limits?.retries?.[job.state.toLowerCase()] ?? 0;
        const retry = this.jobs.countTransitions(job.id, job.state) <= limit;
        const patch = retry && initialPhase === "propose" ? { phase: initialPhase, costUsd: 0 } : {};
        job = this.jobs.transition(job.id, retry ? "PENDING" : "DEAD", patch);
        continue;
      }
      if (job.state === "PENDING") {
        job = this.jobs.transition(job.id, "PROVISIONING", { phase: initialPhase });
      }
      if (job.phase === "propose" && (job.state === "RUNNING" || job.state === "AWAITING_APPROVAL")) {
        this.approvals.expireDue({ jobId: job.id, attempt: job.attempt });
        const proposal = this.approvals.proposal(job.id, job.attempt);
        if (proposal) {
          job = this.continueProposal(job, proposal);
          if (job.state === "AWAITING_APPROVAL") return job;
          continue;
        }
      }
      if (job.state === "AWAITING_APPROVAL") {
        await this.provider.reap(job.id, job.attempt);
        this.approvals.closePending({ jobId: job.id, attempt: job.attempt }, "工位执行进程已中断");
        job = this.jobs.transition(job.id, "FAILED", { error: { code: "OPERATOR_INTERRUPTED" } });
        continue;
      }
      if (job.state !== "PROVISIONING" && job.state !== "RUNNING" && job.state !== "GATING") {
        throw new FactoryError("JOB_STATE_INVALID", "当前状态不能执行工位", { jobId: job.id, state: job.state });
      }
      try {
        if (initialPhase === "propose" && job.phase === "execute" && job.state !== "GATING" &&
            this.approvals.proposal(job.id, job.attempt)?.status !== "approved") {
          throw new FactoryError("PROPOSAL_MISSING", "本次尝试需要已批准的方案", { jobId: job.id, attempt: job.attempt });
        }
        if (role === "sink" && job.state === "PROVISIONING" && job.phase === "execute") {
          job = this.claimSink(job, station.verify_receipt);
          if (terminalStates.has(job.state)) return job;
        }
        if (job.state !== "GATING") job = await this.runAttempt(job);
        if (this.options.signal?.aborted) return this.cancelJob(this.jobs.get(job.id));
        if (job.phase === "propose" && job.state === "AWAITING_APPROVAL") return job;
        if (job.state === "GATING") job = await this.finishAttempt(job);
      } catch (error) {
        job = this.jobs.get(job.id);
        if (this.options.signal?.aborted) return this.cancelJob(job);
        if (terminalStates.has(job.state) || job.state === "FAILED" || job.state === "REJECTED") throw error;
        const factoryError = error instanceof FactoryError || error instanceof PodmanError;
        const failure = {
          code: factoryError ? error.code : "OPERATOR_FAILED",
          message: error instanceof Error ? error.message : String(error),
          ...(factoryError && error.detail ? { detail: error.detail } : {}),
        };
        const failedState = job.state === "RUNNING" || job.state === "AWAITING_APPROVAL" || job.state === "GATING";
        if (role === "sink" && job.phase === "execute") {
          if (job.state === "RUNNING" || job.state === "AWAITING_APPROVAL") return this.failSink(job, failure);
          if (job.state === "GATING") return this.jobs.transition(job.id, "DEAD", { error: failure });
          job = this.jobs.transition(job.id, "FAILED", { error: failure });
          continue;
        }
        if (!failedState && job.phase !== "propose") return this.jobs.transition(job.id, "DEAD", { error: failure });
        job = this.jobs.transition(job.id, "FAILED", { error: failure });
      }
    }
    return job;
  }

  private claimSink(job: Job, verifyMethod: string): Job {
    if (this.receipts.forJob(job.id)) return job;
    try {
      const key = job.idempotencyKey ?? sinkKey(this.snapshot, job.station, this.loadInputs(job), job.params, job.runValue);
      const claimed = this.receipts.claim({ station: job.station, key, jobId: job.id,
        runId: typeof job.runValue?.id === "string" ? job.runValue.id : undefined, inputs: job.inputs, verifyMethod });
      return claimed.kind === "duplicate" ? this.jobs.transition(job.id, "SEALED") : job;
    } catch (error) {
      if (!(error instanceof FactoryError)) throw error;
      return this.jobs.transition(job.id, "DEAD", { error: { code: error.code, message: error.message, detail: error.detail } });
    }
  }

  private continueProposal(job: Job, proposal: Approval, costUsd = job.costUsd): Job {
    if (proposal.status === "pending") {
      return job.state === "AWAITING_APPROVAL" ? job : this.jobs.transition(job.id, "AWAITING_APPROVAL", { costUsd });
    }
    if (proposal.status === "approved") {
      if (job.proposalOnly) return this.jobs.transition(job.id, "SEALED", { costUsd });
      return this.jobs.transition(job.id, "PROVISIONING", { phase: "execute", costUsd });
    }
    return this.jobs.transition(job.id, "FAILED", {
      costUsd, error: { code: this.approvals.ctlResult(proposal)?.code ?? "APPROVAL_DENIED", detail: { approval: proposal.id } },
    });
  }

  private attemptPath(job: Job, attempt = job.attempt): string {
    return stationAttemptPath(this.context.root, job, attempt);
  }

  private loadInputs(job: Job): Record<string, Bean | Bean[]> {
    const inputs = this.snapshot.spec(job.station).inputs;
    return Object.fromEntries(Object.entries(job.inputs).map(([port, ids]) => {
      const beans = ids.map((id) => this.context.warehouse.get(id));
      return [port, String(inputs[port].type).startsWith("list<") ? beans : beans[0]];
    }));
  }

  private async runAttempt(job: Job): Promise<Job> {
    return runStationAttempt(job, {
      root: this.context.root, snapshot: this.snapshot, provider: this.provider,
      warehouse: this.context.warehouse, instances: this.instances, gateway: this.options.gateway,
      signal: this.options.signal,
      loadInputs: (current) => this.loadInputs(current), getJob: (id) => this.jobs.get(id),
      transition: (id, state, patch) => this.jobs.transition(id, state, patch),
      listApprovals: (current) => this.approvals.list({ jobId: current.id, attempt: current.attempt }),
      closeApprovals: (current) => this.approvals.closePending({ jobId: current.id, attempt: current.attempt }, "工位执行已结束"),
      openProposal: (current, payload, inputs, costUsd) => this.context.db.transaction(() => {
        const proposal = this.approvals.openProposal({ jobId: current.id, attempt: current.attempt, payload, inputs, params: current.params });
        return this.continueProposal(this.jobs.get(current.id), proposal, costUsd);
      }).immediate(),
      failSink: (current, cause, costUsd) => this.failSink(current, cause, costUsd),
      mailbox: (current, sandbox, inputs, root, ctl) => this.mailbox(current, sandbox, inputs, root, ctl),
    });
  }

  private mailbox(job: Job, sandbox: Sandbox, inputs: Record<string, Bean | Bean[]>, root: string, ctlDir = join(root, "ctl")): CtlServer {
    const pendingResponses = new Set<string>();
    return new CtlServer(ctlDir, {
      handle: async ({ id, op, args }) => {
        if (op === "check") return stationPreflight(this.snapshot, this.context.warehouse, this.provider, job, sandbox, inputs, { id, op, args }, root);
        if (op === "operator.signal") {
          if (typeof args.summary !== "string" || !args.summary.trim() || args.summary.length > 4000
            || (args.kind !== undefined && (typeof args.kind !== "string" || !/^[a-z][a-z0-9_.-]{0,63}$/.test(args.kind)))
            || (args.detail !== undefined && typeof args.detail !== "string")) {
            return { id, ok: false, result: null, error: { code: "CTL_REQUEST_INVALID", message: "消息参数不合法" } };
          }
          const requiresAction = args.requires_action !== false;
          let release!: () => void;
          const resumed = new Promise<void>((resolve) => { release = resolve; });
          const signal = {
            id, job_id: job.id, attempt: job.attempt, station: job.station,
            kind: args.kind ?? "question", summary: args.summary.trim(), detail: args.detail,
            source: "script", requires_action: requiresAction, at: this.context.clock.now().toISOString(),
          };
          if (this.options.onOperatorSignal) await this.options.onOperatorSignal(signal, release);
          else release();
          if (requiresAction) {
            if (this.jobs.get(job.id).state === "RUNNING") this.jobs.transition(job.id, "AWAITING_FOREMAN", { error: { code: "WAITING_FOREMAN", message: args.summary.trim() } });
            await resumed;
            if (this.jobs.get(job.id).state === "AWAITING_FOREMAN") this.jobs.transition(job.id, "RUNNING");
          }
          return { id, ok: true, result: { accepted: true, signal_id: id }, error: null };
        }
        if (op !== "approval" || typeof args.kind !== "string" || typeof args.summary !== "string"
          || (args.cost_usd !== undefined && (typeof args.cost_usd !== "number" || !Number.isFinite(args.cost_usd) || args.cost_usd < 0))) {
          return { id, ok: false, result: null, error: { code: "CTL_REQUEST_INVALID", message: "请求参数不合法" } };
        }
        const request = this.approvals.openRequest({
          jobId: job.id, attempt: job.attempt, requestId: id,
          payload: { kind: args.kind, summary: args.summary, cost_usd: args.cost_usd as number | undefined }, inputs, params: job.params,
        });
        this.approvals.expireDue({ jobId: job.id, attempt: job.attempt });
        const current = this.approvals.get(request.id);
        const resolved = this.approvals.ctlResult(current);
        if (!resolved) {
          pendingResponses.add(id);
          if (this.jobs.get(job.id).state === "RUNNING") this.jobs.transition(job.id, "AWAITING_APPROVAL");
          return undefined;
        }
        const result = { ...resolved, by: current.decidedBy };
        const ok = resolved.decision === "approve";
        return { id, ok, result, error: ok ? null : { code: resolved.code, message: resolved.note || resolved.code } };
      },
    }, {
      afterResponse: (request) => {
        if (pendingResponses.delete(request.id) && !pendingResponses.size && this.jobs.get(job.id).state === "AWAITING_APPROVAL") {
          this.jobs.transition(job.id, "RUNNING");
        }
      },
    });
  }

  private async finishAttempt(job: Job): Promise<Job> {
    this.options.signal?.throwIfAborted();
    const attemptRoot = this.attemptPath(job);
    const outDir = join(attemptRoot, "out");
    const station = this.snapshot.spec(job.station);
    const machine = this.snapshot.spec(this.snapshot.key("Machine", station.machine));
    const recipe = machine.recipes[station.recipe];
    const inputs = this.loadInputs(job);
    if (station.role === "sink") {
      return this.finishSink(job, recipe, inputs, join(attemptRoot, "ctl"));
    }
    const request = stationHarvestRequest(this.snapshot, recipe.outputs ?? {}, inputs, job.params);
    if (Object.keys(request.outputs).length) {
      const result = await harvest({
        request, ctl: join(attemptRoot, "ctl"), workspace: join(attemptRoot, "workspace"), out: outDir, in: join(attemptRoot, "in"),
      });
      if (!result.ok) {
        return this.jobs.transition(job.id, "FAILED", { error: { code: "HARVEST_FAILED", detail: result } });
      }
    }
    const gate = new Gate(this.snapshot, this.context.warehouse, join(attemptRoot, "gate"), this.provider, job.timeoutMs, this.options.signal);
    const report = await gate.inspect(job.station, {
      jobId: job.id, attempt: job.attempt, outDir, inputs, params: job.params,
    });
    this.options.signal?.throwIfAborted();
    if (report.data.verdict !== "pass") {
      const error = report.data.verdict === "error";
      return this.jobs.transition(job.id, error ? "FAILED" : "REJECTED", {
        feedback: report.data.feedback, error: { code: error ? "GATE_ERROR" : "GATE_REJECTED" },
      });
    }
    const seals = Object.values(report.data.outputs).flat()
      .map((id): [string, Record<string, unknown>] => [id, report.data.facts[id] ?? {}]);
    let proposal: { bean: string; plan: RunPlan; runs: RunStore; runId: string } | undefined;
    if (station.role === "planner") {
      const [bean, ...other] = report.data.outputs.plan ?? [];
      const payload = bean && this.context.warehouse.get(bean).payload.find(({ path }) => path === "plan.json");
      const runId = job.runValue?.id;
      if (!payload || other.length || typeof runId !== "string") {
        return this.jobs.transition(job.id, "REJECTED", {
          feedback: "- PLAN_INVALID: planner 必须产出一个包含 plan.json 的 Plan Bean",
          error: { code: "PLAN_INVALID" },
        });
      }
      const file = Bun.file(await this.context.warehouse.ensureLocal(payload.digest));
      let document: unknown;
      try { document = JSON.parse(await file.text()); } catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
        return this.jobs.transition(job.id, "REJECTED", { feedback: "- E-SCHEMA: plan.json 不是有效的 JSON", error: { code: "PLAN_INVALID" } });
      }
      this.options.signal?.throwIfAborted();
      const runs = new RunStore(this.context.db, this.context.clock, this.context.ids);
      const checked = compilePlan(this.snapshot, document, { plannerKey: job.station, run: runs.get(runId), deferRunBudget: true });
      const missing = recordPlanResolutions(this.context, this.snapshot, checked.resolutions);
      if (!checked.plan) {
        const onlyMissing = missing.length && checked.diagnostics.length && checked.diagnostics.every(({ code }) => code === "E-NO-CONVERTER");
        const detail = { diagnostics: checked.diagnostics, ...(onlyMissing ? { blocked_conversions: missing } : {}) };
        return this.jobs.transition(job.id, "REJECTED", { feedback: checked.feedback, error: { code: "PLAN_INVALID", detail } });
      }
      proposal = { bean, plan: checked.plan, runs, runId };
    }
    return this.context.db.transaction(() => {
      let attach: ((sealed: Job) => void) | undefined;
      if (proposal) {
        const { bean, plan, runs, runId } = proposal;
        const run = runs.get(runId);
        const owner = runs.plannerNode(runId, job.id);
        if (run.state !== "RUNNING" || !owner) {
          return this.jobs.transition(job.id, "DEAD", {
            error: { code: "RUN_PLAN_INVALID", message: "Planner 的父 Run 已停止推进", detail: { run: runId } },
          });
        }
        const remainingUsd = run.budgetCapUsd - run.spentUsd - run.reservedUsd + owner.reservedUsd - job.costUsd;
        const need = planCost(plan);
        if (exceedsPlanBudget(need, remainingUsd)) {
          return this.jobs.transition(job.id, "REJECTED", {
            feedback: `- PLAN_BUDGET: 计划需要 ${need} USD，超过 Run 剩余预算 ${remainingUsd} USD`,
            error: { code: "PLAN_BUDGET", detail: { need, remaining: remainingUsd } },
          });
        }
        attach = (sealed) => runs.attachPlannerOutput(run, owner, sealed, bean, plan);
      }
      this.context.warehouse.sealMany(seals, job.id, report.digest());
      this.context.warehouse.recordLineage(job.id, job.inputs, report.data.outputs);
      const external = station.role === "source";
      if (external) recordSourceProvenance(this.context, job, report.data.outputs);
      const sealed = this.jobs.transition(job.id, "SEALED", { outputs: report.data.outputs, external });
      attach?.(sealed);
      return sealed;
    }).immediate();
  }

  private failSink(job: Job, cause: Record<string, unknown>, costUsd = job.costUsd): Job {
    return this.context.db.transaction(() => {
      const latest = this.jobs.get(job.id);
      const error = { code: "SINK_OUTCOME_UNKNOWN", detail: { job: job.id, cause } };
      if (latest.state === "AWAITING_APPROVAL") this.jobs.transition(job.id, "FAILED", { error, costUsd });
      return this.jobs.transition(job.id, "DEAD", { error, costUsd });
    }).immediate();
  }

  private async finishSink(job: Job, recipe: { receipt?: Parameters<typeof renderReceiptPayload>[0] }, inputs: Record<string, Bean | Bean[]>, ctl: string): Promise<Job> {
    let receipt = this.receipts.forJob(job.id);
    if (!receipt) throw new FactoryError("RECEIPT_NOT_FOUND", "找不到工位的发布回执", { job: job.id });
    if (receipt.status === "claimed") {
      try {
        const payload = await readReceiptPayload(ctl, job.id) ?? renderReceiptPayload(recipe.receipt, inputs, job.params);
        this.options.signal?.throwIfAborted();
        if (!payload) throw new FactoryError("RECEIPT_MISSING", "发布工位没有留下回执", { job: job.id });
        receipt = this.receipts.publish(receipt.id, payload);
      } catch (error) {
        if (error instanceof FactoryError && error.code === "RECEIPT_INVALID") this.receipts.noteFormatError(receipt.id, error.detail.problems ?? "receipt.json");
        throw error;
      }
    }
    if (receipt.status === "verified") return this.jobs.transition(job.id, "SEALED");
    const result = await verifyReceipt(this.context, this.snapshot, this.provider, receipt, this.options.signal);
    this.options.signal?.throwIfAborted();
    const receiptId = receipt.id;
    return this.context.db.transaction(() => {
      this.receipts.settle(receiptId, result);
      return result.ok ? this.jobs.transition(job.id, "SEALED") : this.jobs.transition(job.id, "DEAD", {
        error: { code: "RECEIPT_UNVERIFIED", detail: { job: job.id, receipt: receiptId, detail: result.detail } },
      });
    }).immediate();
  }
}
