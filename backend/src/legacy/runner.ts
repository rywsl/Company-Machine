import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { compileTemplate } from "../../mrl/template";
import { DYN } from "../../mrl/types";
import type { EvalEnvironment } from "../../mrl/evaluator";
import { PodmanError, type ContainerProvider, type Sandbox } from "../../runtime/podman";
import { Approvals, readProposal, type Approval } from "./approvals";
import { readReceiptPayload, ReceiptStore, recordSourceProvenance, renderReceiptPayload, sinkKey, verifyReceipt } from "./connectors";
import { installFactoryctl, type Context } from "./context";
import { compilePlan, exceedsPlanBudget, planCost } from "./dynamic-plan";
import { FactoryError } from "./errors";
import { CtlServer, harvest, readMailboxJson, type CtlRequest, type CtlResponse, type HarvestRequest } from "./factoryctl";
import { parseDuration } from "./foundation";
import { Gate } from "./gate";
import { appendJobEvent, JobStore, terminalStates, type Job, type JobPhase } from "./jobs";
import { buildInvocation, expandControlVars, parseTranscript, renderBrief } from "./operator";
import { recordPlanResolutions } from "./plan-resolutions";
import { RunStore } from "./runs";
import type { RunPlan } from "./runplan";
import { sandboxResources } from "./sandbox";
import { stationNetwork } from "./sandbox-egress";
import { ServiceGateway } from "./service-gateway";
import { Instances, instanceConfig, type InstanceLease } from "./instances";
import { nominalTypeId, type Snapshot } from "./snapshot";
import { inputsValue, paramsValue, recipeEnv } from "./values";
import type { Bean } from "./warehouse";

const PREFLIGHT_FILE = `
import { constants, openSync, fstatSync, readSync, closeSync } from "node:fs";
const limit = 16 * 1024 * 1024;
const file = openSync(Bun.argv[1], constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
try {
  const stat = fstatSync(file);
  if (!stat.isFile() || stat.size > limit) process.exit(1);
  const bytes = Buffer.allocUnsafe(stat.size);
  let offset = 0;
  while (offset < bytes.length) {
    const read = readSync(file, bytes, offset, bytes.length - offset);
    if (read === 0) break;
    offset += read;
  }
  await Bun.write(Bun.stdout, bytes.subarray(0, offset));
} finally {
  closeSync(file);
}
`;

const SHARE_ATTEMPT_FILES = `
import { constants, openSync, fstatSync, fchmodSync, closeSync, readdirSync } from "node:fs";
function visit(path) {
  let fd;
  try { fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); }
  catch (error) { if (["ELOOP", "ENOENT", "ENXIO"].includes(error.code)) return; throw error; }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() && !stat.isDirectory()) return;
    if (stat.uid === process.getuid()) {
      const mode = stat.mode & 0o777;
      const shared = mode | (stat.isDirectory() ? 0o007 : 0o004);
      if (shared !== mode) fchmodSync(fd, shared);
    }
    if (stat.isDirectory()) {
      const current = "/proc/self/fd/" + fd;
      for (const item of readdirSync(current)) visit(current + "/" + item);
    }
  } finally { closeSync(fd); }
}
for (const path of ["/workspace", "/factory/out"]) visit(path);
`;

function readFailureReason(path: string): string {
  try {
    const body = readMailboxJson(path) as { reason?: unknown } | null;
    if (typeof body?.reason === "string") return body.reason;
  } catch { /* A malformed marker still signals failure. */ }
  return "";
}

export class Runner {
  readonly jobs: JobStore;
  readonly approvals: Approvals;
  readonly receipts: ReceiptStore;
  readonly instances: Instances;

  constructor(readonly context: Context, readonly snapshot: Snapshot, readonly provider: ContainerProvider,
    readonly options: { onOperatorSignal?: (signal: Record<string, unknown>, resume: () => void) => void | Promise<void>; gateway?: ServiceGateway; instances?: Instances } = {}) {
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
    if (station.role === "source") {
      const machine = this.snapshot.key("Machine", station.machine);
      const form = this.snapshot.spec(machine).form;
      if (form === "service" && !this.options.gateway) {
        throw new FactoryError("FORM_UNSUPPORTED", "Source 工位不支持服务型机器", { station: job.station, machine, form });
      }
    }
    if (job.proposalOnly && job.phase !== "propose") {
      throw new FactoryError("JOB_STATE_INVALID", "试运行任务只可执行方案阶段", { jobId: id, state: job.state });
    }
    this.jobs.acquireExecution(id);

    try {
      return await this.runLoop(this.jobs.get(id));
    } finally {
      this.jobs.releaseExecution(id);
    }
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
        if (job.phase === "propose" && job.state === "AWAITING_APPROVAL") return job;
        if (job.state === "GATING") job = await this.finishAttempt(job);
      } catch (error) {
        job = this.jobs.get(job.id);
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
    return join(this.context.root, "jobs", job.id, String(attempt));
  }

  private loadInputs(job: Job): Record<string, Bean | Bean[]> {
    const inputs = this.snapshot.spec(job.station).inputs;
    return Object.fromEntries(Object.entries(job.inputs).map(([port, ids]) => {
      const beans = ids.map((id) => this.context.warehouse.get(id));
      return [port, String(inputs[port].type).startsWith("list<") ? beans : beans[0]];
    }));
  }

  private async runAttempt(job: Job): Promise<Job> {
    const base = this.attemptPath(job);
    const proposing = job.phase === "propose";
    const attemptRoot = proposing ? join(base, "propose") : base;
    const inDir = join(attemptRoot, "in");
    const outDir = join(attemptRoot, "out");
    const ctlDir = join(attemptRoot, "ctl");
    const workspace = join(base, "workspace");
    const logs = join(attemptRoot, "logs");
    if (existsSync(attemptRoot)) {
      if (job.state === "RUNNING") await this.provider.reap(job.id, job.attempt);
      for (const dir of [inDir, outDir, ctlDir, logs]) rmSync(dir, { recursive: true, force: true });
    }
    mkdirSync(attemptRoot, { recursive: true, mode: 0o700 });
    const station = this.snapshot.spec(job.station);
    const network = stationNetwork(this.context.root, this.snapshot, job.station);
    if (!existsSync(workspace) && job.attempt > 1 && station.limits?.retries?.mode === "resume") {
      const previous = join(this.attemptPath(job, job.attempt - 1), "workspace");
      if (existsSync(previous)) cpSync(previous, workspace, { recursive: true, verbatimSymlinks: true });
    }
    for (const dir of [inDir, outDir, ctlDir, workspace, logs, join(attemptRoot, "tmp")]) {
      mkdirSync(dir, { recursive: true });
    }
    const requests = join(ctlDir, "requests");
    mkdirSync(requests);
    mkdirSync(join(ctlDir, "responses"), { mode: 0o755 });
    if (process.platform === "linux" && this.provider.name !== "local") {
      // The sandbox runs as UID 10001, which needs write access to these bind
      // mounts. The enclosing attempt directory limits host-side access.
      chmodSync(attemptRoot, 0o700);
      for (const dir of [outDir, workspace]) chmodSync(dir, 0o777);
      for (const dir of [ctlDir, requests]) chmodSync(dir, 0o1777);
      chmodSync(inDir, 0o755);
    }

    const machine = this.snapshot.spec(this.snapshot.key("Machine", station.machine));
    const recipe = machine.recipes[station.recipe];
    const runtime = this.snapshot.spec(this.snapshot.key("OperatorRuntime", station.operator.runtime));
    const loaded = this.loadInputs(job);
    for (const [port, value] of Object.entries(loaded)) {
      if (Array.isArray(value)) {
        for (const [index, bean] of value.entries()) {
          await this.context.warehouse.materialize(bean.id, join(inDir, port, String(index)), "port");
        }
      } else {
        await this.context.warehouse.materialize(value.id, join(inDir, port), "port");
      }
    }
    const budgetUsd = Number(station.limits?.budget_usd ?? 0);
    const brief = renderBrief(this.snapshot, job.station, { inputs: loaded, params: job.params, phase: job.phase, attempt: job.attempt, feedback: job.feedback, budgetUsd });
    const control = { FACTORY_JOB_ID: job.id, FACTORY_ATTEMPT: String(job.attempt), FACTORY_PHASE: job.phase };
    const invocation = expandControlVars(
      buildInvocation(this.snapshot, job.station, brief, { inputs: loaded, params: job.params, phase: job.phase }), control,
    );
    await Bun.write(join(ctlDir, "job.json"), JSON.stringify({
      job_id: job.id, attempt: job.attempt, phase: job.phase, inputs: inputsValue(loaded), budget_usd: budgetUsd,
    }));
    await Bun.write(join(ctlDir, "brief.md"), brief.markdown);
    const timeout = station.approval?.timeout;
    await Bun.write(join(ctlDir, "contract.json"), JSON.stringify({
      station: job.station, outputs: station.outputs ?? {}, budget_usd: budgetUsd,
      approval: { timeout_s: timeout === undefined ? 600 : parseDuration(timeout) },
    }));

    if (!machine.runtime?.image && this.provider.name !== "local") {
      throw new FactoryError("COMPOSE_UNSUPPORTED", "Station requires a pinned machine image", { station: job.station });
    }
    const inject = this.provider.name === "local" ? undefined : runtime.inject;
    const volume = `mao-${job.id}-${job.attempt}-operator`;
    const factoryctl = await installFactoryctl(this.context.root);
    if (inject) await this.provider.prepareInjectVolume(inject.volume, volume);
    const sandboxSpec = {
      name: `mao-${job.id}-${job.attempt}`,
      image: machine.runtime?.image ?? "local",
      command: Array.isArray(machine.runtime?.command) ? machine.runtime.command.filter((value: unknown): value is string => typeof value === "string") : undefined,
      env: machine.form === "service" && machine.runtime?.service
        ? { FACTORY_SERVICE_BASE_URL: `http://${machine.runtime.service.name}:${machine.runtime.service.port}` }
        : undefined,
      mounts: [
        { source: inDir, target: "/factory/in", readonly: true },
        { source: outDir, target: "/factory/out", readonly: false },
        { source: ctlDir, target: "/factory/ctl", readonly: false },
        { source: workspace, target: "/workspace", readonly: false },
        { source: factoryctl, target: "/opt/factory/bin/factoryctl", readonly: true },
        ...(inject ? [{ source: `volume:${volume}`, target: inject.mount as string, readonly: true }] : []),
      ],
      workdir: "/workspace",
      ...network,
      ...sandboxResources(machine.runtime?.resources),
    };
    const mode = instanceConfig(machine).mode;
    let lease: InstanceLease | undefined;
    let sandbox: Sandbox;
    try {
      if (mode === "once") sandbox = await this.provider.open(sandboxSpec);
      else {
        lease = await this.instances.acquire(job, job.station, machine, sandboxSpec);
        lease.stageIn(attemptRoot);
        sandbox = lease.sandbox;
      }
    } catch (error) {
      if (inject) await this.provider.removeVolume(volume).catch(() => {});
      throw error;
    }
    const executionCtlDir = lease?.ctlDir ?? ctlDir;
    const executionOutDir = lease?.outDir ?? outDir;
    const stdout = join(logs, "stdout");
    const mailbox = this.mailbox(job, sandbox, loaded, attemptRoot, executionCtlDir);
    let destroyInstance = false;
    try {
      if (machine.form === "service") {
        if (!this.options.gateway) throw new FactoryError("FORM_UNSUPPORTED", "当前调用方未安装 ServiceGateway", { station: job.station, machine: this.snapshot.key("Machine", station.machine), form: "service" });
        if (job.state === "PROVISIONING") this.jobs.transition(job.id, "RUNNING");
        await this.options.gateway.runRecipe({
          stationKey: job.station, jobId: job.id, attempt: job.attempt, sandbox,
          inputs: loaded, params: job.params, timeoutS: parseDuration(station.limits?.timeout ?? "0s"),
          attemptRoot, outDir: executionOutDir, ctlDir: executionCtlDir,
        });
        lease?.stageOut(attemptRoot);
        return this.jobs.transition(job.id, "GATING");
      }
      if (job.state === "PROVISIONING") this.jobs.transition(job.id, "RUNNING");
      mailbox.start();
      const timeoutMs = Math.min(invocation.timeoutS * 1000, job.timeoutMs ?? Infinity);
      let result: Awaited<ReturnType<Sandbox["exec"]>>;
      try {
        result = await sandbox.exec(invocation.argv, {
          timeoutMs,
          stdout,
          stderr: join(logs, "stderr"),
          env: { ...invocation.env, ...control },
        });
      } finally {
        await mailbox.stop();
      }
      destroyInstance = result.timedOut;
      lease?.stageOut(attemptRoot);
      if (!result.timedOut && process.platform === "linux" && process.getuid?.() !== 0 && this.provider.name !== "local") {
        const sharing = await sandbox.exec(["bun", "-e", SHARE_ATTEMPT_FILES], {
          timeoutMs: 30_000, stdout: join(logs, "permissions.stdout"), stderr: join(logs, "permissions.stderr"),
        });
        if (sharing.exitCode !== 0) console.warn(`工位 ${job.id} 的部分文件未共享给宿主`);
      }
      const summary = invocation.transcript && existsSync(stdout) ? parseTranscript(stdout, invocation.transcript) : undefined;
      const accrued = !proposing && station.phases?.includes("propose") ? job.costUsd : 0;
      const costUsd = Number((accrued + (summary?.costUsd ?? 0)).toFixed(6));
      if (costUsd > budgetUsd && this.jobs.get(job.id).state === "RUNNING") {
        if (!proposing && station.role === "sink") return this.failSink(job, { code: "BUDGET_EXCEEDED", cost_usd: costUsd, budget_usd: budgetUsd }, costUsd);
        return this.jobs.transition(job.id, "DEAD", {
          costUsd,
          error: { code: "BUDGET_EXCEEDED", message: "成本超过工位预算", detail: { cost_usd: costUsd, budget_usd: budgetUsd } },
        });
      }
      const failPath = join(ctlDir, "fail.json");
      const declaredFailure = existsSync(failPath) && lstatSync(failPath).isFile();
      const approvals = this.approvals.list({ jobId: job.id, attempt: job.attempt });
      const expired = approvals.some((item) => item.decidedBy === "timeout");
      const code = expired ? "APPROVAL_TIMEOUT"
        : result.timedOut ? "OPERATOR_TIMEOUT"
        : this.jobs.get(job.id).state === "AWAITING_APPROVAL" ? "OPERATOR_FAILED"
        : declaredFailure ? "OPERATOR_FAILED"
        : invocation.transcript && !summary?.hasResult ? "AGENT_ERROR"
        : result.exitCode !== 0 ? "OPERATOR_FAILED" : undefined;
      if (code) {
        if (!proposing && station.role === "sink") {
          const cause: Record<string, unknown> = { code, exit_code: result.exitCode };
          if (result.timedOut) cause.timeout_s = timeoutMs / 1000;
          else if (declaredFailure) cause.reason = readFailureReason(failPath);
          else if (summary?.isError) cause.result = summary.result ?? "";
          return this.failSink(job, cause, costUsd);
        }
        return this.jobs.transition(job.id, "FAILED", { costUsd, error: { code, detail: { exit_code: result.exitCode } } });
      }
      if (proposing) {
        const payload = readProposal(ctlDir, job.id);
        return this.context.db.transaction(() => {
          const proposal = this.approvals.openProposal({ jobId: job.id, attempt: job.attempt, payload, inputs: loaded, params: job.params });
          return this.continueProposal(this.jobs.get(job.id), proposal, costUsd);
        }).immediate();
      }
      return this.jobs.transition(job.id, "GATING", { costUsd });
    } finally {
      try {
        if (lease) {
          lease.stageOut(attemptRoot);
          await this.instances.release(lease, destroyInstance);
        }
        else await sandbox.close();
        if (inject) {
          await this.provider.removeVolume(volume).catch((error: unknown) => {
            console.warn(`无法回收工位 ${job.id} 的操作工注入卷`, error instanceof Error ? error.message : String(error));
          });
        }
      } finally {
        this.approvals.closePending({ jobId: job.id, attempt: job.attempt }, "工位执行已结束");
      }
    }
  }

  private mailbox(job: Job, sandbox: Sandbox, inputs: Record<string, Bean | Bean[]>, root: string, ctlDir = join(root, "ctl")): CtlServer {
    const pendingResponses = new Set<string>();
    return new CtlServer(ctlDir, {
      handle: async ({ id, op, args }) => {
        if (op === "check") return this.preflight(job, sandbox, inputs, { id, op, args }, root);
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

  private async preflight(job: Job, sandbox: Sandbox, inputs: Record<string, Bean | Bean[]>, request: CtlRequest, attemptRoot: string): Promise<CtlResponse> {
    const { id, args } = request;
    const { port, path } = args;
    const outputs = this.snapshot.spec(job.station).outputs ?? {};
    const parts = typeof path === "string" ? path.split("/") : [];
    const validPath = typeof path === "string" && /^\/(workspace\/|factory\/out\/)/.test(path)
      && !/[\\\x00-\x1f]/.test(path) && parts.slice(1).every((part) => part && part !== "." && part !== "..");
    if (typeof port !== "string" || !Object.hasOwn(outputs, port) || !validPath) {
      return { id, ok: false, result: null, error: { code: "CTL_REQUEST_INVALID", message: "预检需要已声明的输出端口和产物路径" } };
    }
    const root = mkdtempSync(join(attemptRoot, "tmp", "check-"));
    const candidate = join(root, "candidate", port);
    mkdirSync(candidate, { recursive: true });
    try {
      // Read in the sandbox so a workspace path cannot redirect the host to files outside its mounts.
      const result = await sandbox.exec(["bun", "-e", PREFLIGHT_FILE, "--", path], {
        timeoutMs: 10_000, stdout: join(candidate, parts.at(-1)!), stderr: join(root, "read.stderr"),
      });
      if (result.exitCode !== 0 || result.timedOut) {
        return { id, ok: true, result: { verdict: "reject", feedback: "无法读取预检文件" }, error: null };
      }
      const gate = new Gate(this.snapshot, this.context.warehouse, join(root, "gate"), this.provider, job.timeoutMs);
      const { data } = await gate.inspect(job.station, { jobId: job.id, attempt: job.attempt, outDir: join(root, "candidate"), inputs, params: job.params, port });
      return { id, ok: true, result: { verdict: data.verdict, feedback: data.feedback }, error: null };
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }

  private async finishAttempt(job: Job): Promise<Job> {
    const attemptRoot = this.attemptPath(job);
    const outDir = join(attemptRoot, "out");
    const station = this.snapshot.spec(job.station);
    const machine = this.snapshot.spec(this.snapshot.key("Machine", station.machine));
    const recipe = machine.recipes[station.recipe];
    const inputs = this.loadInputs(job);
    if (station.role === "sink") {
      return this.finishSink(job, recipe, inputs, join(attemptRoot, "ctl"));
    }
    const request = this.harvestRequest(recipe.outputs ?? {}, inputs, job.params);
    if (Object.keys(request.outputs).length) {
      const result = await harvest({
        request, ctl: join(attemptRoot, "ctl"), workspace: join(attemptRoot, "workspace"), out: outDir, in: join(attemptRoot, "in"),
      });
      if (!result.ok) {
        return this.jobs.transition(job.id, "FAILED", { error: { code: "HARVEST_FAILED", detail: result } });
      }
    }
    const gate = new Gate(this.snapshot, this.context.warehouse, join(attemptRoot, "gate"), this.provider, job.timeoutMs);
    const report = await gate.inspect(job.station, {
      jobId: job.id, attempt: job.attempt, outDir, inputs, params: job.params,
    });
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
        if (!payload) throw new FactoryError("RECEIPT_MISSING", "发布工位没有留下回执", { job: job.id });
        receipt = this.receipts.publish(receipt.id, payload);
      } catch (error) {
        if (error instanceof FactoryError && error.code === "RECEIPT_INVALID") this.receipts.noteFormatError(receipt.id, error.detail.problems ?? "receipt.json");
        throw error;
      }
    }
    if (receipt.status === "verified") return this.jobs.transition(job.id, "SEALED");
    const result = await verifyReceipt(this.context, this.snapshot, this.provider, receipt);
    const receiptId = receipt.id;
    return this.context.db.transaction(() => {
      this.receipts.settle(receiptId, result);
      return result.ok ? this.jobs.transition(job.id, "SEALED") : this.jobs.transition(job.id, "DEAD", {
        error: { code: "RECEIPT_UNVERIFIED", detail: { job: job.id, receipt: receiptId, detail: result.detail } },
      });
    }).immediate();
  }

  private harvestRequest(
    outputs: Record<string, { type: string; harvest?: string; optional?: boolean }>,
    inputs: Record<string, Bean | Bean[]>,
    params: Record<string, unknown>,
  ): HarvestRequest {
    return {
      outputs: Object.fromEntries(Object.entries(outputs).flatMap(([port, declaration]) => {
        if (!declaration.harvest) return [];
        const list = declaration.type.startsWith("list<");
        const type = list ? declaration.type.slice(5, -1) : declaration.type;
        const payload: Array<{ path: string; required?: boolean }> = this.snapshot.spec(this.snapshot.typeKey(nominalTypeId(type))).payload ?? [];
        const required = payload.filter((rule) => rule.required !== false && !rule.path.includes("*"));
        const pattern = declaration.harvest.includes("{{")
          ? compileTemplate(declaration.harvest, { environment: { inputs: DYN, params: DYN } })
            .render(recipeEnv(inputs, params) as EvalEnvironment)
          : declaration.harvest;
        return [[port, {
          harvest: pattern, place_as: required.length === 1 ? required[0].path.split("/").at(-1) : "file",
          optional: declaration.optional ?? false, list,
        }]];
      })),
    };
  }
}
