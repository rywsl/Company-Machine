import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { compileTemplate } from "../../mrl/template";
import { DYN } from "../../mrl/types";
import type { EvalEnvironment } from "../../mrl/evaluator";
import type { ContainerProvider, Sandbox, SandboxSpec } from "../../runtime/podman";
import type { Approval } from "./approvals";
import { installFactoryctl } from "./context";
import { FactoryError } from "./errors";
import { readProposal, readMailboxJson, type CtlRequest, type CtlResponse, type HarvestRequest, type ProposalPayload, type CtlServer } from "./factoryctl";
import { parseDuration } from "./foundation";
import { Gate } from "./gate";
import type { Job, JobState } from "./jobs";
import { buildInvocation, expandControlVars, parseTranscript, renderBrief } from "./operator";
import { sandboxResources } from "./sandbox";
import { stationNetwork } from "./sandbox-egress";
import type { ServiceGateway } from "./service-gateway";
import { instanceConfig, type InstanceLease } from "./instances";
import { nominalTypeId, type Snapshot } from "./snapshot";
import { inputsValue, recipeEnv } from "./values";
import type { Bean, Warehouse } from "./warehouse";

export type StationInputs = Record<string, Bean | Bean[]>;
type StationWarehouse = ConstructorParameters<typeof Gate>[1];
type JobPatch = Partial<Pick<Job, "error" | "feedback" | "outputs" | "costUsd" | "phase">>;

type StationAttemptOptions = {
  root: string;
  snapshot: Snapshot;
  provider: ContainerProvider;
  warehouse: Pick<Warehouse, "materialize">;
  gateway?: Pick<ServiceGateway, "runRecipe">;
  signal?: AbortSignal;
  retryServiceReads?: boolean;
  loadInputs(job: Job): StationInputs | Promise<StationInputs>;
  getJob(id: string): Job | Promise<Job>;
  transition(id: string, state: JobState, patch?: JobPatch): Job | Promise<Job>;
  listApprovals(job: Job): Approval[] | Promise<Approval[]>;
  closeApprovals(job: Job): unknown;
  openProposal(job: Job, payload: ProposalPayload, inputs: StationInputs, costUsd: number): Job | Promise<Job>;
  failSink(job: Job, cause: Record<string, unknown>, costUsd: number): Job | Promise<Job>;
  mailbox(job: Job, sandbox: Sandbox, inputs: StationInputs, attemptRoot: string, ctlDir: string): CtlServer;
  instances?: {
    acquire(job: Job, station: string, machine: Record<string, unknown>, spec: SandboxSpec): Promise<InstanceLease>;
    release(lease: InstanceLease, destroy: boolean): Promise<void>;
  };
};

export function stationAttemptPath(root: string, job: Job, attempt = job.attempt): string {
  return join(root, "jobs", job.id, String(attempt));
}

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

export async function runStationAttempt(job: Job, options: StationAttemptOptions): Promise<Job> {
  options.signal?.throwIfAborted();
  const base = stationAttemptPath(options.root, job);
  const proposing = job.phase === "propose";
  const attemptRoot = proposing ? join(base, "propose") : base;
  const inDir = join(attemptRoot, "in");
  const outDir = join(attemptRoot, "out");
  const ctlDir = join(attemptRoot, "ctl");
  const workspace = join(base, "workspace");
  const logs = join(attemptRoot, "logs");
  if (existsSync(attemptRoot)) {
    if (job.state === "RUNNING") await options.provider.reap(job.id, job.attempt);
    for (const dir of [inDir, outDir, ctlDir, logs]) rmSync(dir, { recursive: true, force: true });
  }
  mkdirSync(attemptRoot, { recursive: true, mode: 0o700 });
  const station = options.snapshot.spec(job.station);
  const network = stationNetwork(options.root, options.snapshot, job.station);
  if (!existsSync(workspace) && job.attempt > 1 && station.limits?.retries?.mode === "resume") {
    const previous = join(stationAttemptPath(options.root, job, job.attempt - 1), "workspace");
    if (existsSync(previous)) cpSync(previous, workspace, { recursive: true, verbatimSymlinks: true });
  }
  for (const dir of [inDir, outDir, ctlDir, workspace, logs, join(attemptRoot, "tmp")]) {
    mkdirSync(dir, { recursive: true });
  }
  const requests = join(ctlDir, "requests");
  mkdirSync(requests);
  mkdirSync(join(ctlDir, "responses"), { mode: 0o755 });
  if (process.platform === "linux" && options.provider.name !== "local") {
    // The sandbox runs as UID 10001, which needs write access to these bind
    // mounts. The enclosing attempt directory limits host-side access.
    chmodSync(attemptRoot, 0o700);
    for (const dir of [outDir, workspace]) chmodSync(dir, 0o777);
    for (const dir of [ctlDir, requests]) chmodSync(dir, 0o1777);
    chmodSync(inDir, 0o755);
  }

  const machine = options.snapshot.spec(options.snapshot.key("Machine", station.machine));
  const recipe = machine.recipes[station.recipe];
  const runtime = options.snapshot.spec(options.snapshot.key("OperatorRuntime", station.operator.runtime));
  const loaded = await options.loadInputs(job);
  for (const [port, value] of Object.entries(loaded)) {
    if (Array.isArray(value)) {
      for (const [index, bean] of value.entries()) {
        await options.warehouse.materialize(bean.id, join(inDir, port, String(index)), "port");
      }
    } else {
      await options.warehouse.materialize(value.id, join(inDir, port), "port");
    }
  }
  const budgetUsd = Number(station.limits?.budget_usd ?? 0);
  const brief = renderBrief(options.snapshot, job.station, { inputs: loaded, params: job.params, phase: job.phase, attempt: job.attempt, feedback: job.feedback, budgetUsd });
  const control = { FACTORY_JOB_ID: job.id, FACTORY_ATTEMPT: String(job.attempt), FACTORY_PHASE: job.phase };
  const invocation = expandControlVars(
    buildInvocation(options.snapshot, job.station, brief, { inputs: loaded, params: job.params, phase: job.phase }), control,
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

  if (!machine.runtime?.image && options.provider.name !== "local") {
    throw new FactoryError("COMPOSE_UNSUPPORTED", "Station requires a pinned machine image", { station: job.station });
  }
  const inject = options.provider.name === "local" ? undefined : runtime.inject;
  const volume = `mao-${job.id}-${job.attempt}-operator`;
  const factoryctl = await installFactoryctl(options.root);
  if (inject) await options.provider.prepareInjectVolume(inject.volume, volume);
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
    if (mode === "once") sandbox = await options.provider.open(sandboxSpec);
    else {
      if (!options.instances) throw new FactoryError("INSTANCE_RUNTIME_UNAVAILABLE", "工位缺少实例运行服务");
      lease = await options.instances.acquire(job, job.station, machine, sandboxSpec);
      lease.stageIn(attemptRoot);
      sandbox = lease.sandbox;
    }
  } catch (error) {
    if (inject) await options.provider.removeVolume(volume).catch(() => {});
    throw error;
  }
  const executionCtlDir = lease?.ctlDir ?? ctlDir;
  const executionOutDir = lease?.outDir ?? outDir;
  const stdout = join(logs, "stdout");
  const mailbox = options.mailbox(job, sandbox, loaded, attemptRoot, executionCtlDir);
  let destroyInstance = false;
  let abortClose: Promise<void> | undefined;
  const cancel = () => {
    destroyInstance = true;
    abortClose = sandbox.close();
    void abortClose.catch(() => {});
  };
  options.signal?.addEventListener("abort", cancel, { once: true });
  try {
    if (options.signal?.aborted) cancel();
    options.signal?.throwIfAborted();
    if (machine.form === "service") {
      if (!options.gateway) throw new FactoryError("FORM_UNSUPPORTED", "当前调用方未安装 ServiceGateway", { station: job.station, machine: options.snapshot.key("Machine", station.machine), form: "service" });
      if (job.state === "PROVISIONING") await options.transition(job.id, "RUNNING");
      await options.gateway.runRecipe({
        stationKey: job.station, jobId: job.id, attempt: job.attempt, sandbox,
        inputs: loaded, params: job.params, timeoutS: parseDuration(station.limits?.timeout ?? "0s"),
        attemptRoot, outDir: executionOutDir, ctlDir: executionCtlDir, signal: options.signal,
        retryReads: options.retryServiceReads,
      });
      lease?.stageOut(attemptRoot);
      return job.state === "GATING" ? job : options.transition(job.id, "GATING");
    }
    if (job.state === "PROVISIONING") await options.transition(job.id, "RUNNING");
    const timeoutMs = Math.min(invocation.timeoutS * 1000, job.timeoutMs ?? Infinity);
    let result: Awaited<ReturnType<Sandbox["exec"]>>;
    try {
      const polling = mailbox.start().catch((error: unknown) => {
        destroyInstance = true;
        throw error;
      });
      const execution = sandbox.exec(invocation.argv, {
        timeoutMs,
        stdout,
        stderr: join(logs, "stderr"),
        env: { ...invocation.env, ...control },
      });
      const settled = await Promise.race([execution, polling]);
      if (!settled) throw new FactoryError("CTL_UNAVAILABLE", "工位邮箱已停止");
      result = settled;
    } finally {
      await mailbox.stop();
    }
    options.signal?.throwIfAborted();
    destroyInstance = result.timedOut;
    lease?.stageOut(attemptRoot);
    if (!result.timedOut && process.platform === "linux" && process.getuid?.() !== 0 && options.provider.name !== "local") {
      const sharing = await sandbox.exec(["bun", "-e", SHARE_ATTEMPT_FILES], {
        timeoutMs: 30_000, stdout: join(logs, "permissions.stdout"), stderr: join(logs, "permissions.stderr"),
      });
      if (sharing.exitCode !== 0) console.warn(`工位 ${job.id} 的部分文件未共享给宿主`);
    }
    const summary = invocation.transcript && existsSync(stdout) ? parseTranscript(stdout, invocation.transcript) : undefined;
    const accrued = !proposing && station.phases?.includes("propose") ? job.costUsd : 0;
    const costUsd = Number((accrued + (summary?.costUsd ?? 0)).toFixed(6));
    if (costUsd > budgetUsd && (await options.getJob(job.id)).state === "RUNNING") {
      if (!proposing && station.role === "sink") return options.failSink(job, { code: "BUDGET_EXCEEDED", cost_usd: costUsd, budget_usd: budgetUsd }, costUsd);
      return options.transition(job.id, "DEAD", {
        costUsd,
        error: { code: "BUDGET_EXCEEDED", message: "成本超过工位预算", detail: { cost_usd: costUsd, budget_usd: budgetUsd } },
      });
    }
    const failPath = join(ctlDir, "fail.json");
    const declaredFailure = existsSync(failPath) && lstatSync(failPath).isFile();
    const approvals = await options.listApprovals(job);
    const expired = approvals.some((item) => item.decidedBy === "timeout");
    const code = expired ? "APPROVAL_TIMEOUT"
      : result.timedOut ? "OPERATOR_TIMEOUT"
      : (await options.getJob(job.id)).state === "AWAITING_APPROVAL" ? "OPERATOR_FAILED"
      : declaredFailure ? "OPERATOR_FAILED"
      : invocation.transcript && !summary?.hasResult ? "AGENT_ERROR"
      : result.exitCode !== 0 ? "OPERATOR_FAILED" : undefined;
    if (code) {
      if (!proposing && station.role === "sink") {
        const cause: Record<string, unknown> = { code, exit_code: result.exitCode };
        if (result.timedOut) cause.timeout_s = timeoutMs / 1000;
        else if (declaredFailure) cause.reason = readFailureReason(failPath);
        else if (summary?.isError) cause.result = summary.result ?? "";
        return options.failSink(job, cause, costUsd);
      }
      return options.transition(job.id, "FAILED", { costUsd, error: { code, detail: { exit_code: result.exitCode } } });
    }
    if (proposing) {
      const payload = readProposal(ctlDir, job.id);
      return options.openProposal(job, payload, loaded, costUsd);
    }
    return options.transition(job.id, "GATING", { costUsd });
  } finally {
    options.signal?.removeEventListener("abort", cancel);
    try {
      if (abortClose) await abortClose;
      if (lease) {
        lease.stageOut(attemptRoot);
        await options.instances!.release(lease, destroyInstance);
      }
      else if (!abortClose) await sandbox.close();
      if (inject) {
        await options.provider.removeVolume(volume).catch((error: unknown) => {
          console.warn(`无法回收工位 ${job.id} 的操作工注入卷`, error instanceof Error ? error.message : String(error));
        });
      }
    } finally {
      await options.closeApprovals(job);
    }
  }
}

export async function stationPreflight(snapshot: Snapshot, warehouse: StationWarehouse, provider: ContainerProvider,
job: Job, sandbox: Sandbox, inputs: StationInputs, request: CtlRequest, attemptRoot: string): Promise<CtlResponse> {
  const { id, args } = request;
  const { port, path } = args;
  const outputs = snapshot.spec(job.station).outputs ?? {};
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
    const gate = new Gate(snapshot, warehouse, join(root, "gate"), provider, job.timeoutMs);
    const { data } = await gate.inspect(job.station, { jobId: job.id, attempt: job.attempt, outDir: join(root, "candidate"), inputs, params: job.params, port });
    return { id, ok: true, result: { verdict: data.verdict, feedback: data.feedback }, error: null };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

export function stationHarvestRequest(
  snapshot: Snapshot,
  outputs: Record<string, { type: string; harvest?: string; optional?: boolean }>,
  inputs: Record<string, Bean | Bean[]>,
  params: Record<string, unknown>,
): HarvestRequest {
  return {
    outputs: Object.fromEntries(Object.entries(outputs).flatMap(([port, declaration]) => {
      if (!declaration.harvest) return [];
      const list = declaration.type.startsWith("list<");
      const type = list ? declaration.type.slice(5, -1) : declaration.type;
      const payload: Array<{ path: string; required?: boolean }> = snapshot.spec(snapshot.typeKey(nominalTypeId(type))).payload ?? [];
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
