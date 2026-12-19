import { mkdtempSync } from "node:fs";
import { readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ContainerProvider } from "../runtime/podman";
import { selectedContainerProvider } from "../runtime/selected";
import type { AsyncBusinessStore, AsyncUnitRunArtifact } from "./async-db";
import type { AsyncLegacyRuntime } from "./async-coordinators";
import type { AsyncStateDatabase } from "./state-database";
import { businessKernelBinding } from "./business-kernel-bridge";
import type { Artifact, BusinessSystem, UnitRun } from "./models";
import type { BlobProvider } from "./providers";
import { ProviderError } from "./provider-errors";
import { asyncTableColumns } from "./state-database";
import { AsyncApprovalRepository } from "./legacy/async-approvals";
import { AsyncJobCache } from "./legacy/async-cache";
import { AsyncLineRunner } from "./legacy/async-line-runner";
import { AsyncReceiptRepository } from "./legacy/async-receipts";
import { AsyncRegistrySnapshots } from "./legacy/async-registry-snapshots";
import { readConfiguredConstitutionAuthority } from "./constitution-authority";
import { AsyncRegistryTriggers } from "./legacy/async-registry-triggers";
import { AsyncJobRepository } from "./legacy/async-repositories";
import { AsyncRunRepository } from "./legacy/async-runs";
import { AsyncRunner } from "./legacy/async-runner";
import { AsyncSchedulerRepository } from "./legacy/async-scheduler";
import { AsyncWarehouse } from "./legacy/async-warehouse";
import { canaryBucket } from "./legacy/change-rollout";
import { readRegistryRunRoute } from "./registry-run-route";
import { registryRecovery } from "./registry-recovery";
import { compileExpr, type EvalEnvironment } from "../mrl/evaluator";
import { BOOL, DYN } from "../mrl/types";
import { compilePlan, exceedsPlanBudget, planCost } from "./legacy/dynamic-plan";
import { compileDynamicRunPlan } from "./legacy/dynamic-switch";
import { FactoryError } from "./legacy/errors";
import { canonicalJson, RandomIds, randomUuid } from "./legacy/foundation";
import { Gate } from "./legacy/gate";
import type { Job } from "./legacy/jobs";
import { readGovernedRegistry } from "./legacy/registry-config";
import type { RunPlan } from "./legacy/runplan";
import { runTerminalStates, type Run } from "./legacy/runs";
import { nominalTypeId, type Snapshot } from "./legacy/snapshot";
import { assignSchedulerPool, parseSchedulerConfig, stationDemand, type SchedulerConfig } from "./legacy/scheduler-config";
import { beanValue } from "./legacy/values";

type PortInputs = Record<string, string | string[]>;
type PinOptions = {
  inputs?: PortInputs;
  runInputs?: string[];
  line?: string;
  ingressRef?: string;
  ingressPort?: string;
  database?: AsyncStateDatabase;
};
export type KernelArtifact = AsyncUnitRunArtifact;
type Options = {
  store: AsyncBusinessStore;
  blob: BlobProvider;
  root: string;
  provider?: ContainerProvider;
  planResolver?: (id: string) => Promise<RunPlan>;
  onOperatorSignal?: (payload: Record<string, unknown>, resume: () => void, signal?: AbortSignal) => void | Promise<void>;
};
type Link = { unit_run_id: string; legacy_run_id: string; business_run_id: string; claim_session: string | null };

function inputRecord(value: unknown): PortInputs | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const entries = Object.entries(value);
  if (entries.some(([, input]) => typeof input !== "string" && (!Array.isArray(input) || !input.every((item) => typeof item === "string")))) return undefined;
  return Object.fromEntries(entries);
}

async function schedulerConfig(root: string): Promise<SchedulerConfig> {
  try { return parseSchedulerConfig(JSON.parse(await readFile(join(root, "scheduler.json"), "utf8"))); }
  catch (error) {
    if ((error as { code?: string }).code === "ENOENT") return { pools: { cpu: null, memory_mb: null, gpu: null } };
    if (error instanceof SyntaxError) throw new FactoryError("SCHEDULER_CONFIG_INVALID", "scheduler.json 不是有效 JSON");
    throw error;
  }
}

/** Same-provider business binding and durable worker for Registry Runs. */
export class AsyncBusinessKernel {
  private readonly active = new Map<string, { controller: AbortController; work: Promise<Run> }>();
  private provider: ContainerProvider;
  private readonly retiring = new Set<Promise<void>>();

  setProvider(provider: ContainerProvider) {
    if (this.provider === provider) return;
    const previous = this.runner;
    this.provider = provider;
    this.readyUntil = -Infinity;
    this.runtimeCheck = undefined;
    this.runner = undefined;
    if (previous) {
      const done = Promise.allSettled([...this.active.values()].map(item => item.work))
        .then(() => previous.close()).finally(() => this.retiring.delete(done));
      this.retiring.add(done);
      void done.catch(() => { /* A stopped runner is no longer reused. */ });
    }
  }
  readonly legacy: AsyncLegacyRuntime;
  private runner?: AsyncRunner;
  private runtimeCheck?: Promise<boolean>;
  private readyUntil = -Infinity;
  private closed = false;

  private constructor(
    private readonly options: Options,
    readonly snapshots: AsyncRegistrySnapshots,
    readonly runs: AsyncRunRepository,
    readonly jobs: AsyncJobRepository,
    readonly warehouse: AsyncWarehouse,
    readonly scheduler: AsyncSchedulerRepository,
    readonly approvals: AsyncApprovalRepository,
    private readonly receipts: AsyncReceiptRepository,
    private readonly cache: AsyncJobCache,
    private readonly triggers: AsyncRegistryTriggers,
  ) {
    this.provider = options.provider ?? selectedContainerProvider();
    this.legacy = { runs, jobs, warehouse, scheduler, approvals, receipts, cache,
      lineRunner: new AsyncLineRunner(runs, jobs, runs.clock, runs.ids, async (id) => beanValue(await warehouse.get(id)), options.planResolver),
      dispatchRun: (id) => this.dispatchRun(id), close: () => this.close(),
    };
  }

  static async open(options: Options): Promise<AsyncBusinessKernel> {
    const { store, root, blob } = options;
    const { db, clock } = store;
    const ids = new RandomIds();
    const snapshots = new AsyncRegistrySnapshots(db, blob);
    await snapshots.init();
    await db.exec("CREATE TABLE IF NOT EXISTS async_business_registry_runs (unit_run_id VARCHAR(255) PRIMARY KEY, business_run_id VARCHAR(255) NOT NULL, legacy_run_id VARCHAR(255) NOT NULL UNIQUE, claim_session VARCHAR(255))");
    if (!(await asyncTableColumns(db, "async_business_registry_runs")).has("claim_session")) {
      await db.exec("ALTER TABLE async_business_registry_runs ADD COLUMN claim_session VARCHAR(255)");
    }
    const jobs = await AsyncJobRepository.open(db, clock, ids);
    const runs = await AsyncRunRepository.open(db, clock, ids);
    const warehouse = await AsyncWarehouse.open(join(root, "legacy-warehouse"), db, clock, ids, blob);
    const scheduler = await AsyncSchedulerRepository.open(db, clock, ids);
    const approvals = await AsyncApprovalRepository.open(db, clock, ids);
    const receipts = await AsyncReceiptRepository.open(db, clock, ids);
    const cache = await AsyncJobCache.open(db, clock, ids);
    const triggers = new AsyncRegistryTriggers(runs);
    await triggers.init();
    return new AsyncBusinessKernel(options, snapshots, runs, jobs, warehouse, scheduler, approvals, receipts, cache, triggers);
  }

  async pin(system: BusinessSystem, options: PinOptions = {}): Promise<Record<string, unknown> | undefined> {
    const binding = businessKernelBinding(system);
    if (!binding) {
      if (options.line) throw new FactoryError("REGISTRY_NOT_CONFIGURED", "业务系统没有登记 Registry");
      return undefined;
    }
    const line = options.line ?? binding.line;
    const providedInputs = { ...binding.inputs, ...options.inputs };
    const { plan, inputs, route } = await this.selectLine(binding.registryRoot, line, providedInputs, options);
    // A configured Registry can also serve purely as validation context.
    const execute = options.inputs !== undefined || Boolean(options.runInputs?.length) || options.ingressRef !== undefined || binding.inputs !== undefined || Object.keys(plan.inputs).length === 0;
    return {
      registry_root: "registry://configured", epoch: plan.epoch, line: plan.line,
      ...(route ? { registry_route: route } : {}),
      ...(execute ? { execution: "legacy", inputs } : {}),
      ...(binding.variants ? { variants: binding.variants } : {}),
      ...(binding.budgetCapUsd !== undefined ? { budget_cap_usd: binding.budgetCapUsd } : {}),
      ...(binding.useCache !== undefined ? { use_cache: binding.useCache } : {}),
      ...(binding.sinkMode ? { sink_mode: binding.sinkMode } : {}),
    };
  }

  /** Pin the representative Line and validate the imported material before scheduling it. */
  async acceptPortableSystem(system: BusinessSystem, admitInputs: boolean): Promise<{ epoch?: string; admitted: number; kernel?: Record<string, unknown> }> {
    const binding = businessKernelBinding(system);
    if (!binding) return { admitted: 0 };
    const { plan, inputs, route } = await this.selectLine(binding.registryRoot, binding.line, binding.inputs ?? {}, {});
    const kernel = {
      registry_root: "registry://configured", epoch: plan.epoch, line: plan.line, execution: "legacy", inputs,
      ...(route ? { registry_route: route } : {}),
      ...(binding.variants ? { variants: binding.variants } : {}),
      ...(binding.budgetCapUsd === undefined ? {} : { budget_cap_usd: binding.budgetCapUsd }),
      use_cache: false, sink_mode: "dry-run",
    };
    if (!admitInputs) return { epoch: plan.epoch, admitted: 0, kernel };
    const records = await this.options.store.listBusinessSystemArtifacts(system.id);
    return this.snapshots.withSnapshot(plan.epoch, async (snapshot) => {
      const refs = Object.values(inputs).flat();
      if (refs.length) {
        const project = records.find((item) => [item.id, item.ref, `material://${item.id}`, `artifact://${item.id}`, `record://${item.id}`].includes(refs[0]));
        if (!project) throw new FactoryError("RUN_INPUT_INVALID", "未找到买方绑定的准入物料");
        await this.resolveInputs(snapshot, plan, inputs, system.id, project.projectId);
      }
      let admitted = refs.length;
      for (const item of records) {
        if (item.status === "partial") continue;
        if (refs.some((ref) => [item.id, item.ref, `material://${item.id}`, `artifact://${item.id}`, `record://${item.id}`].includes(ref))) continue;
        const type = typeof item.metadata.legacy_type === "string" ? item.metadata.legacy_type : item.kind;
        if (!/^[\w.-]+@\d+\.\d+$/.test(type)) continue;
        if (!Object.hasOwn(snapshot.docs, "Type:" + type)) throw new FactoryError("RUN_INPUT_INVALID", "买方 Registry 缺少导入物料类型");
        await this.admitMaterial(snapshot, item, nominalTypeId(type));
        admitted++;
      }
      return { epoch: plan.epoch, admitted, kernel };
    });
  }

  private async selectLine(registry: string, line: string, provided: PortInputs, { runInputs, ingressRef, ingressPort, database }: PinOptions) {
    const db = database ?? this.options.store.db;
    const snapshots = database ? new AsyncRegistrySnapshots(database, this.options.blob) : this.snapshots;
    const pick = (snapshot: Snapshot) => {
      const plan = compileDynamicRunPlan(snapshot, line);
      const inputs = { ...provided };
      if (runInputs?.length) {
        const ports = Object.entries(plan.inputs);
        const [onlyPort] = ports;
        if (ports.length !== 1 || !onlyPort) throw new FactoryError("RUN_INPUT_INVALID", "请通过 kernel_inputs 按名称绑定 Registry 输入端口", { line: plan.line, ports: Object.keys(plan.inputs) });
        const [port, type] = onlyPort;
        if (type.startsWith("list<")) inputs[port] = [...runInputs];
        else if (runInputs.length === 1) inputs[port] = runInputs[0]!;
        else throw new FactoryError("RUN_INPUT_INVALID", "Registry 输入端口只接受一个物料", { line: plan.line, port });
      }
      if (ingressRef) {
        const freePorts = Object.keys(plan.inputs).filter((port) => !Object.hasOwn(inputs, port));
        const port = ingressPort ?? (freePorts.length === 1 ? freePorts[0] : undefined);
        if (port === undefined || !freePorts.includes(port)) throw new FactoryError("RUN_INPUT_INVALID", "入站目标需要已声明且未绑定的输入端口", { line: plan.line, port: ingressPort, ports: freePorts });
        inputs[port] = ingressRef;
      }
      return { plan, inputs };
    };
    const governed = readGovernedRegistry(this.options.root);
    const authority = readConfiguredConstitutionAuthority();
    if (governed?.registry !== registry) return { ...pick(await snapshots.capture(registry, undefined, authority)), route: undefined };
    const route = await readRegistryRunRoute(db);
    const { active, candidate, canaryPercent } = route;
    if (!active) throw new FactoryError("EPOCH_UNSET", "没有已激活的 Registry epoch");
    const activeSnapshot = (authority ? undefined : await snapshots.readFrozen(active)) ?? await snapshots.capture(registry, active, authority);
    const activeRoute={...route,selectedCommit:active};
    if (!candidate || canaryPercent === null) return { ...pick(activeSnapshot), route:activeRoute };
    const lineKey = activeSnapshot.key("Line", line);
    if (Object.hasOwn(activeSnapshot.docs, lineKey)) {
      const selected = pick(activeSnapshot);
      if (canaryBucket(`${lineKey}:${canonicalJson(selected.inputs)}`) >= canaryPercent) return { ...selected, route:activeRoute };
    }
    const candidateSnapshot = (authority ? undefined : await snapshots.readFrozen(candidate)) ?? await snapshots.capture(registry, candidate, authority);
    return Object.hasOwn(candidateSnapshot.docs,lineKey)
      ? {...pick(candidateSnapshot),route:{...route,selectedCommit:candidate}}
      : {...pick(activeSnapshot),route:activeRoute};
  }

  async execute(runId: string, unitRunId: string, signal?: AbortSignal, attemptId?: string): Promise<{ outputs: string[]; artifacts: KernelArtifact[]; legacyRunId: string }> {
    const { store } = this.options;
    const businessRun = await store.getBusinessRun(runId);
    const unitRun = await store.getUnitRun(runId, unitRunId);
    const unit = unitRun && await store.getBusinessUnit(unitRun.unitId);
    if (!businessRun || !unitRun || !unit?.projectId || unit.businessSystemId !== businessRun.businessSystemId) {
      throw new FactoryError("RUN_INPUT_INVALID", "Registry 执行需要同一业务系统内的项目工位", { runId, unitRunId });
    }
    const kernel = businessRun.metadata.kernel as Record<string, unknown> | undefined;
    const references = inputRecord(kernel?.inputs);
    if (kernel?.execution !== "legacy" || typeof kernel.epoch !== "string" || typeof kernel.line !== "string" || !references) {
      throw new FactoryError("RUN_PLAN_INVALID", "业务 Run 没有冻结的 Registry 计划输入", { runId });
    }
    const sessionId = attemptId ?? unitRun.sessionId;
    if (!sessionId) throw new FactoryError("RUN_STATE_INVALID", "业务工位缺少执行认领", { runId, unitRunId });
    signal?.throwIfAborted();
    let link = await this.link(unitRunId);
    if (!link) {
      await this.waitForRuntime(signal);
      const linkedRun = await this.snapshots.withSnapshot(kernel.epoch, async (snapshot) => {
        const plan = compileDynamicRunPlan(snapshot, kernel.line as string);
        const inputs = await this.resolveInputs(snapshot, plan, references, businessRun.businessSystemId, unit.projectId!, signal, runId);
        return store.db.transaction(async (db) => {
          await db.query("UPDATE business_runs SET updated_at=updated_at WHERE id=?").run(runId);
          const parent = await db.query<{ status: string }>("SELECT status FROM business_runs WHERE id=?").get(runId);
          const state = await db.query<{ status: string; session_id: string }>("SELECT status,session_id FROM unit_runs WHERE id=? AND run_id=?").get(unitRunId, runId);
          signal?.throwIfAborted();
          if (parent?.status === "cancelled" || state?.status !== "running" || state.session_id !== sessionId) throw new FactoryError("RUN_STATE_INVALID", "业务工位执行权已结束", { runId, unitRunId });
          const existing = await db.query<Link>("SELECT * FROM async_business_registry_runs WHERE unit_run_id=?").get(unitRunId);
          if (existing) return existing;
          const runs = new AsyncRunRepository(db, this.runs.clock, this.runs.ids);
          const created = await runs.create(plan, {
            inputs, variants: inputRecord(kernel.variants) as Record<string, string> | undefined,
            budgetCapUsd: typeof kernel.budget_cap_usd === "number" ? kernel.budget_cap_usd : undefined,
            useCache: typeof kernel.use_cache === "boolean" ? kernel.use_cache : undefined,
            sinkMode: kernel.sink_mode === "dry-run" ? "dry-run" : "execute",
            trigger: { on: "business", business_run_id: runId, unit_run_id: unitRunId },
          });
          await db.query("INSERT INTO async_business_registry_runs(unit_run_id,business_run_id,legacy_run_id,claim_session) VALUES (?,?,?,?)").run(unitRunId, runId, created.id, sessionId);
          return { unit_run_id: unitRunId, business_run_id: runId, legacy_run_id: created.id, claim_session: sessionId };
        });
      });
      link = linkedRun;
    }
    if (link.claim_session !== sessionId) {
      link = await store.db.transaction(async (db) => {
        await db.query("UPDATE business_runs SET updated_at=updated_at WHERE id=?").run(runId);
        const current = await db.query<Link>("SELECT * FROM async_business_registry_runs WHERE unit_run_id=?").get(unitRunId);
        const claim = await db.query("SELECT id FROM unit_runs WHERE id=? AND run_id=? AND status='running' AND session_id=?").get(unitRunId, runId, sessionId);
        signal?.throwIfAborted();
        if (!claim || !current) throw new FactoryError("RUN_STATE_INVALID", "业务工位执行权已结束", { runId, unitRunId });
        const runs = new AsyncRunRepository(db, this.runs.clock, this.runs.ids);
        const prior = await runs.get(current.legacy_run_id);
        const retryable = prior.state === "FAILED" || prior.state === "CANCELLED";
        const successor = retryable ? await this.rebuild(runs, prior) : prior;
        await db.query("UPDATE async_business_registry_runs SET legacy_run_id=?,claim_session=? WHERE unit_run_id=?").run(successor.id, sessionId, unitRunId);
        return { ...current, legacy_run_id: successor.id, claim_session: sessionId };
      });
    }
    const registryRun = await this.drive(link.legacy_run_id, signal);
    if (registryRun.state !== "SUCCEEDED") throw new FactoryError("RUN_STATE_INVALID", "关联 Registry Run 未完成", { runId: registryRun.id, state: registryRun.state, error: registryRun.error });
    const artifacts = await this.outputArtifacts(registryRun, unitRun, unit.projectId);
    return { outputs: artifacts.map(({ ref }) => ref), artifacts, legacyRunId: registryRun.id };
  }

  async dispatchRun(runId: string): Promise<string[]> {
    const run = await this.runs.get(runId);
    if (!await this.snapshots.has(run.epoch)) return this.legacy.lineRunner.tick(runId);
    if (this.active.has(runId) || runTerminalStates.has(run.state)) return [];
    if (run.state !== "CANCELLING") {
      const { run_cap } = await schedulerConfig(this.options.root);
      if (!await this.runtimeReady() || (run_cap != null && !await this.scheduler.admitRun(runId, run_cap))) {
        this.driveInBackground(runId);
        return [];
      }
    }
    const ids = await this.snapshots.withSnapshot(run.epoch, (snapshot) => this.lineRunner(snapshot).tick(runId));
    this.driveInBackground(runId);
    return ids;
  }

  async cancel(runId: string): Promise<void> {
    const links = await this.options.store.db.query<Link>("SELECT * FROM async_business_registry_runs WHERE business_run_id=?").all(runId);
    for (const link of links) await this.cancelRegistryRun(link.legacy_run_id);
  }

  async retry(runId: string): Promise<void> {
    const db = this.options.store.db;
    const links = await db.query<Link>("SELECT * FROM async_business_registry_runs WHERE business_run_id=?").all(runId);
    for (const link of links) {
      await db.transaction(async (transaction) => {
        const runs = new AsyncRunRepository(transaction, this.runs.clock, this.runs.ids);
        const prior = await runs.get(link.legacy_run_id);
        if (prior.state !== "FAILED" && prior.state !== "CANCELLED") return;
        const replacement = await this.rebuild(runs, prior);
        const changed = await transaction.query("UPDATE async_business_registry_runs SET legacy_run_id=? WHERE unit_run_id=? AND legacy_run_id=?")
          .run(replacement.id, link.unit_run_id, prior.id);
        if (!changed.changes) throw new FactoryError("RUN_STATE_INVALID", "Registry 重试已被其他进程接管", { runId });
      });
    }
  }

  async decideApproval(id: string, decision: "approve" | "deny", options: { by: string; reviewer?: string; note?: string }) {
    const approval = await this.approvals.get(id);
    const job = await this.jobs.get(approval.jobId);
    const by = approval.route === "review" ? options.reviewer ?? options.by : options.by;
    return this.snapshots.withSnapshot(job.epoch, (snapshot) => this.approvals.decide(id, decision, { by, note: options.note, snapshot }));
  }

  private async rebuild(runs: AsyncRunRepository, prior: Run): Promise<Run> {
    await this.assertSafeToRebuild(runs, prior.id);
    return runs.create(await runs.plan(prior.id), {
      inputs: prior.inputs, variants: prior.variants, budgetCapUsd: prior.budgetCapUsd, trigger: prior.trigger,
      sinkMode: prior.sinkMode, useCache: prior.useCache, rebuiltFrom: prior.id,
    });
  }

  private async assertSafeToRebuild(runs: AsyncRunRepository, runId: string): Promise<void> {
    const jobs = new AsyncJobRepository(runs.db, this.jobs.clock, this.jobs.ids);
    const receipts = new AsyncReceiptRepository(runs.db, this.receipts.clock, this.receipts.ids);
    for (const node of await runs.nodes(runId)) {
      if (typeof node.params?.child_run === "string") await this.assertSafeToRebuild(runs, node.params.child_run);
      if (!node.jobId) continue;
      const job = await jobs.get(node.jobId);
      if (job.state === "SEALED") continue;
      if (await jobs.hasServiceSubmission(job.id)) {
        throw new FactoryError("SERVICE_OUTCOME_UNKNOWN", "重新执行前需要核对外部服务任务", { jobId: job.id, runId });
      }
      if (await receipts.forJob(job.id)) {
        throw new FactoryError("SINK_OUTCOME_UNKNOWN", "重新执行前需要核对 Sink 发布回执", { jobId: job.id, runId });
      }
    }
  }

  async recover(): Promise<void> {
    if (this.closed || (await registryRecovery(this.options.store.db)).pending) return;
    const cutoff = new Date(this.runs.clock.now().getTime() - 15 * 60_000).toISOString();
    for (const claim of await this.scheduler.expired(cutoff)) {
      await this.options.store.db.transaction(async (db) => {
        const scheduler = new AsyncSchedulerRepository(db, this.runs.clock, this.runs.ids);
        if (!await scheduler.assertOwner(db, claim.jobId, claim.owner, claim.claimedAt)) return;
        const jobs = new AsyncJobRepository(db, this.runs.clock, this.runs.ids);
        const job = await jobs.get(claim.jobId);
        const terminal = job.state === "SEALED" ? "completed" : job.state === "DEAD" ? "failed" : "queued";
        await scheduler.release(job.id, claim.owner, terminal);
      });
    }
    const governed = readGovernedRegistry(this.options.root);
    const db = this.options.store.db;
    if (governed && (await asyncTableColumns(db, "epoch_pointers")).size) {
      const pointer = await db.query<{ commit: string }>('SELECT "commit" FROM epoch_pointers WHERE name=?').get("active");
      if (pointer?.commit) {
        const snapshot = await this.snapshots.capture(governed.registry, pointer.commit, readConfiguredConstitutionAuthority());
        await this.triggers.tick(snapshot, await schedulerConfig(this.options.root));
        if (await this.runtimeReady()) await this.snapshots.withSnapshot(snapshot.epoch, (frozen) => this.stationRunner().reconcileInstances(frozen));
      }
    }
    const standalone = await this.options.store.db.query<{ id: string }>(`
      SELECT runs.id FROM runs JOIN async_registry_files AS snapshots ON snapshots.epoch=runs.epoch
      WHERE runs.state IN ('PENDING','RUNNING','FAILING','CANCELLING') AND NOT EXISTS (
        SELECT 1 FROM async_business_registry_runs AS binding WHERE binding.legacy_run_id=runs.id
      ) ORDER BY runs.id
    `).all();
    for (const { id } of standalone) {
      const run = await this.runs.get(id);
      if (run.trigger.on === "subline" || run.trigger.on === "business") continue;
      this.driveInBackground(id);
    }
  }

  async close(): Promise<void> {
    this.closed = true;
    for (const { controller } of this.active.values()) controller.abort(new Error("Registry worker closed"));
    await Promise.allSettled([...this.active.values()].map(({ work }) => work));
    await this.runner?.close();
    await Promise.allSettled(this.retiring);
  }

  private lineRunner(snapshot: Snapshot): AsyncLineRunner {
    const runner = this.stationRunner();
    return new AsyncLineRunner(this.runs, this.jobs, this.runs.clock, this.runs.ids,
      async (id) => beanValue(await this.warehouse.get(id)), undefined,
      { snapshot, cache: this.cache, checkInputs: async (station, inputs, params) => { await runner.checkInputs(snapshot, station, inputs, params); } });
  }

  private stationRunner(): AsyncRunner {
    return this.runner ??= new AsyncRunner({
      root: this.options.root, jobs: this.jobs, warehouse: this.warehouse, approvals: this.approvals, receipts: this.receipts,
      provider: this.provider,
      onOperatorSignal: this.options.onOperatorSignal && (async (payload, resume, signal) => {
        if (typeof payload.job_id !== "string") { resume(); return; }
        const owner = await this.options.store.db.query<{ run_id: string }>("SELECT run_id FROM run_nodes WHERE job_id=? AND state='SUBMITTED'").get(payload.job_id);
        if (!owner) { resume(); return; }
        let root = await this.runs.get(owner.run_id);
        while (root.trigger.on === "subline" && typeof root.trigger.parent === "string") root = await this.runs.get(root.trigger.parent);
        const context = { ...payload, legacy_run_id: owner.run_id, legacy_root_run_id: root.id };
        const runId = root.trigger.business_run_id;
        const unitRunId = root.trigger.unit_run_id;
        if (typeof runId !== "string" || typeof unitRunId !== "string") {
          await this.options.onOperatorSignal!(context, resume, signal);
          return;
        }
        const unitRun = await this.options.store.getUnitRun(runId, unitRunId);
        const unit = unitRun && await this.options.store.getBusinessUnit(unitRun.unitId);
        if (!unit || !unitRun) { resume(); return; }
        const link = await this.link(unitRunId);
        if (!link || link.legacy_run_id !== root.id) { resume(); return; }
        await this.options.onOperatorSignal!({ ...context, runId, unitRunId, unitId: unit.id, projectId: unit.projectId,
          businessSystemId: unit.businessSystemId, claimId: link.claim_session }, resume, signal);
      }),
      onPlan: async (snapshot, job, report) => {
        const runId = job.runValue?.id;
        const [beanId, ...other] = report.data.outputs.plan ?? [];
        if (typeof runId !== "string" || !beanId || other.length) throw new FactoryError("PLAN_INVALID", "Planner 必须产出单个 Plan Bean");
        const bean = await this.warehouse.get(beanId);
        const file = bean.payload.find(({ path }) => path === "plan.json");
        if (!file) throw new FactoryError("PLAN_INVALID", "Plan Bean 缺少 plan.json");
        let document: unknown;
        try { document = JSON.parse(await Bun.file(await this.warehouse.ensureLocal(file.digest)).text()); }
        catch (error) {
          if (!(error instanceof SyntaxError)) throw error;
          throw new FactoryError("PLAN_INVALID", "plan.json 不是有效的 JSON");
        }
        const run = await this.runs.get(runId);
        const node = (await this.runs.nodes(runId)).find(({ jobId }) => jobId === job.id);
        if (!node) throw new FactoryError("PLAN_INVALID", "Planner Job 缺少父 Run 节点");
        const checked = compilePlan(snapshot, document, { plannerKey: job.station, run, deferRunBudget: true });
        if (!checked.plan) throw new FactoryError("PLAN_INVALID", checked.feedback, { diagnostics: checked.diagnostics });
        const plan = checked.plan;
        const remaining = run.budgetCapUsd - run.spentUsd - run.reservedUsd + node.reservedUsd - job.costUsd;
        if (exceedsPlanBudget(planCost(plan), remaining)) throw new FactoryError("PLAN_BUDGET", "Planner 计划超出父 Run 预算", { remaining });
        return async (db, sealed) => { await new AsyncRunRepository(db, this.runs.clock, this.runs.ids).attachPlannerOutput(runId, node.nodeId, sealed, beanId, plan); };
      },
    });
  }

  private drive(runId: string, signal?: AbortSignal): Promise<Run> {
    const running = this.active.get(runId);
    if (running) return running.work;
    const controller = new AbortController();
    const combined = signal ? AbortSignal.any([controller.signal, signal]) : controller.signal;
    const work = this.runs.get(runId).then((run) => this.snapshots.withSnapshot(run.epoch, (snapshot) => this.drain(runId, snapshot, combined)))
      .finally(() => this.active.delete(runId));
    this.active.set(runId, { controller, work });
    return work;
  }

  private driveInBackground(runId: string): void {
    void this.drive(runId).catch((error) => {
      if (!this.closed) {
        const code = error instanceof FactoryError || error instanceof ProviderError ? error.code : "REGISTRY_DISPATCH_FAILED";
        console.error("Async Registry dispatch failed", code);
      }
    });
  }

  private runtimeReady(): Promise<boolean> {
    if (this.runs.clock.monotonic() < this.readyUntil) return Promise.resolve(true);
    const provider = this.provider;
    return this.runtimeCheck ??= provider.ensureReady().then(({ available }) => {
      if (this.provider !== provider) return false;
      if (available) this.readyUntil = this.runs.clock.monotonic() + 1;
      return available;
    }).finally(() => { if (this.provider === provider) this.runtimeCheck = undefined; });
  }

  private async waitForRuntime(signal?: AbortSignal): Promise<void> {
    while (!this.closed) {
      signal?.throwIfAborted();
      if (await this.runtimeReady()) return;
      await new Promise<void>((resolve) => setTimeout(resolve, 500));
    }
    throw new FactoryError("RUN_STATE_INVALID", "Registry worker 已关闭");
  }

  private async drain(runId: string, snapshot: Snapshot, signal: AbortSignal): Promise<Run> {
    const line = this.lineRunner(snapshot);
    const runner = this.stationRunner();
    let admitted = false;
    for (;;) {
      signal.throwIfAborted();
      const beforeTick = await this.runs.get(runId);
      if (runTerminalStates.has(beforeTick.state)) return beforeTick;
      if (beforeTick.state !== "CANCELLING" && !await this.runtimeReady()) {
        await new Promise<void>((resolve) => setTimeout(resolve, 500));
        continue;
      }
      const config = beforeTick.state === "CANCELLING" ? undefined : await schedulerConfig(this.options.root);
      if (!admitted && config?.run_cap != null) {
        admitted = await this.scheduler.admitRun(runId, config.run_cap);
        if (!admitted) {
          await new Promise<void>((resolve) => setTimeout(resolve, 100));
          continue;
        }
      }
      try { await line.tick(runId); }
      catch (error) {
        if (!(error instanceof FactoryError) || (await this.runs.get(runId)).state !== "RUNNING") throw error;
        await this.runs.transitionFrom(runId, "RUNNING", "FAILING", error.code, undefined, { code: error.code, detail: error.detail });
      }
      const run = await this.runs.get(runId);
      if (runTerminalStates.has(run.state)) return run;
      const submitted = await this.submitted(runId);
      if (!submitted.length) {
        await new Promise<void>((resolve) => setTimeout(resolve, 25));
        continue;
      }
      let progressed = false;
      for (const jobId of submitted) {
        signal.throwIfAborted();
        const job = await this.jobs.get(jobId);
        if (job.state === "SEALED" || job.state === "DEAD") { progressed = true; continue; }
        const owner = randomUuid();
        await this.scheduler.enqueue([{ ...job, line: run.line }]);
        const cancelling = run.state === "CANCELLING";
        let need = { cpu: 0, memoryMb: 0, gpu: 0, pool: "*" };
        if (!cancelling && config) {
          try { need = assignSchedulerPool(config, job.station, stationDemand(job.station, snapshot), run.line); }
          catch (error) {
            if (!(error instanceof FactoryError) || error.code !== "SCHEDULER_CAPACITY_UNSET") throw error;
            continue;
          }
        }
        const limits = cancelling || !config ? undefined : {
          pools: config.pools,
          compartment: config.compartments?.find(({ name }) => name === need.pool)?.pools,
          wip: config.wip?.map(({ station, max }) => ({ station: snapshot.key("Station", station), max }))
            .filter(({ station }) => station === job.station || station === job.station.split("@", 1)[0]),
        };
        if (!await this.scheduler.claim({ jobId, station: job.station, owner, ...need }, limits)) continue;
        const heartbeat = setInterval(() => { void this.scheduler.heartbeat(jobId, owner).catch(() => undefined); }, 30_000);
        try {
          const result = cancelling
            ? await this.options.store.db.transaction((db) => this.cancelJob(db, jobId, owner))
            : await runner.run(jobId, snapshot, signal, async (db) => {
              const current = await this.runs.getForUpdate(db, runId);
              if (current.state === "CANCELLING" || runTerminalStates.has(current.state)) {
                throw new FactoryError("RUN_CANCELLED", "Registry Run 已失去执行权", { runId, jobId });
              }
              await this.scheduler.assertOwner(db, jobId, owner);
            });
          const terminal = result.state === "SEALED" || result.state === "DEAD";
          await this.scheduler.release(jobId, owner, terminal ? (result.state === "SEALED" ? "completed" : "failed") : "queued");
          progressed ||= terminal;
        } catch (error) {
          if (signal.aborted) {
            await this.scheduler.release(jobId, owner);
            throw error;
          }
          await this.options.store.db.transaction(async (db) => {
            const current = await this.runs.getForUpdate(db, runId);
            if (current.state === "CANCELLING" || current.state === "CANCELLED") await this.cancelJob(db, jobId, owner);
            else {
              await this.scheduler.assertOwner(db, jobId, owner);
              await this.failJob(new AsyncJobRepository(db, this.runs.clock, this.runs.ids), jobId, error instanceof FactoryError ? error.code : "JOB_FAILED");
            }
            await new AsyncSchedulerRepository(db, this.runs.clock, this.runs.ids).release(jobId, owner, "failed");
          });
          progressed = true;
        } finally { clearInterval(heartbeat); }
      }
      if (!progressed) await new Promise<void>((resolve) => setTimeout(resolve, 100));
    }
  }

  private async cancelJob(db: AsyncStateDatabase, jobId: string, owner: string): Promise<Job> {
    await this.scheduler.assertOwner(db, jobId, owner);
    const jobs = new AsyncJobRepository(db, this.jobs.clock, this.jobs.ids);
    const job = await jobs.get(jobId);
    if (job.state === "SEALED" || job.state === "DEAD") return job;
    const approvals = new AsyncApprovalRepository(db, this.approvals.clock, this.approvals.ids);
    await approvals.cancelPending(jobId, job.attempt, "Registry Run 已取消");
    const receipts = new AsyncReceiptRepository(db, this.receipts.clock, this.receipts.ids);
    const serviceSubmitted = await jobs.hasServiceSubmission(jobId);
    if (serviceSubmitted) await jobs.markServiceOutcomeUnknown(jobId);
    const code = serviceSubmitted ? "SERVICE_OUTCOME_UNKNOWN" : await receipts.forJob(jobId) ? "SINK_OUTCOME_UNKNOWN" : "RUN_CANCELLED";
    return this.failJob(jobs, jobId, code);
  }

  private async failJob(jobs: AsyncJobRepository, jobId: string, code: string): Promise<Job> {
    let job = await jobs.get(jobId);
    if (job.state === "SEALED" || job.state === "DEAD") return job;
    if (job.state === "AWAITING_APPROVAL" || job.state === "AWAITING_FOREMAN") job = await jobs.transition(job.id, "FAILED", { error: { code } });
    return jobs.transition(job.id, "DEAD", { error: { code } });
  }

  private async submitted(runId: string): Promise<string[]> {
    const pending: string[] = [];
    for (const node of await this.runs.nodes(runId)) {
      if (node.state === "SUBMITTED" && node.jobId) pending.push(node.jobId);
      if (node.state === "WAITING" && typeof node.params?.child_run === "string") pending.push(...await this.submitted(node.params.child_run));
    }
    return pending;
  }

  private async cancelRegistryRun(id: string): Promise<void> {
    const state = await this.options.store.db.transaction(async (db) => {
      const runs = new AsyncRunRepository(db, this.runs.clock, this.runs.ids);
      const run = await runs.getForUpdate(db, id);
      if (runTerminalStates.has(run.state) || run.state === "CANCELLING") return run.state;
      return (await runs.transition(id, "CANCELLING")).state;
    });
    if (runTerminalStates.has(state)) return;
    const active = this.active.get(id);
    active?.controller.abort(new Error("Registry run cancelled"));
    if (active) await Promise.allSettled([active.work]);
    await this.drive(id);
  }

  private link(unitRunId: string): Promise<Link | null> {
    return this.options.store.db.query<Link>("SELECT * FROM async_business_registry_runs WHERE unit_run_id=?").get(unitRunId);
  }

  private async resolveInputs(snapshot: Snapshot, plan: RunPlan, references: PortInputs, businessSystemId: string, projectId: string, signal?: AbortSignal, runId?: string): Promise<Record<string, string[]>> {
    const records = (await this.options.store.listBusinessSystemArtifacts(businessSystemId)).filter((record) => record.projectId === projectId);
    const upstream = runId
      ? (await this.options.store.resolveBusinessRunMaterialRefs(businessSystemId, runId, Object.values(references).flat()))
        .flatMap(({ ref, record, upstream, upstreamFiles }) => upstream && record ? [[ref, { record, files: upstreamFiles ?? [] }] as const] : [])
      : [];
    const upstreamByRef = new Map(upstream);
    const inputs: Record<string, string[]> = {};
    for (const [port, refs] of Object.entries(references)) {
      const expected = plan.inputs[port]?.replace(/^list<(.+)>$/, "$1");
      if (!expected) throw new FactoryError("RUN_INPUT_INVALID", "Registry 没有声明此输入端口", { port });
      inputs[port] = [];
      for (const ref of Array.isArray(refs) ? refs : [refs]) {
        signal?.throwIfAborted();
        const upstreamInput = upstreamByRef.get(ref);
        const material = upstreamInput?.record
          ?? records.find((item) => item.ref === ref || [item.id, `material://${item.id}`, `artifact://${item.id}`, `record://${item.id}`].includes(ref));
        if (!material) throw new FactoryError("RUN_INPUT_INVALID", "业务物料没有当前项目授权", { port });
        const bean = await this.admitMaterial(snapshot, material, expected, upstreamInput?.files);
        for (const name of plan.inputRequires[port] ?? []) {
          const expression = snapshot.properties(nominalTypeId(bean.type))[name];
          if (typeof expression !== "string" || compileExpr(expression, { environment: { bean: DYN }, expect: BOOL })
            .evaluate({ bean: beanValue(bean) } as EvalEnvironment) !== true) {
            throw new FactoryError("RUN_INPUT_INVALID", "业务物料不满足 Registry 端口属性", { port, property: name });
          }
        }
        inputs[port]!.push(bean.id);
      }
    }
    return inputs;
  }

  private async admitMaterial(snapshot: Snapshot, material: Artifact, expected: string,
    upstreamFiles?: readonly { position: number; digest: string; size: number }[]) {
    if (material.status === "partial") throw new FactoryError("RUN_INPUT_INVALID", "归档物料只保留部分文件，需要完整物料才能运行");
    const bindings = upstreamFiles ?? await this.options.store.artifactFileGrants([material.id]);
    const type = typeof material.metadata.legacy_type === "string" ? material.metadata.legacy_type : material.kind;
    const declared = /^[\w.-]+@\d+\.\d+$/.test(type) ? type : snapshot.docs[snapshot.typeKey(expected)]?.metadata?.version;
    const version = typeof declared === "string" && /^\d+\.\d+$/.test(declared) ? `${expected.split("@")[0]}@${declared}` : declared;
    if (typeof version !== "string" || !/^[\w.-]+@\d+\.\d+$/.test(version)) throw new FactoryError("RUN_INPUT_INVALID", "业务物料缺少 Registry Type 版本");
    if (expected !== "any" && nominalTypeId(version) !== expected && !snapshot.isSubtype(nominalTypeId(version), expected)) throw new FactoryError("RUN_INPUT_INVALID", "业务物料类型与 Registry 端口不兼容");
    const stage = mkdtempSync(join(tmpdir(), "mao-registry-input-"));
    try {
      const files: Record<string, string> = {};
      const required = (snapshot.spec(snapshot.typeKey(nominalTypeId(version))).payload ?? []).filter((entry: { path?: unknown; required?: boolean }) => entry.required !== false && typeof entry.path === "string" && !entry.path.includes("*"));
      for (const [position, file] of (material.files ?? []).entries()) {
        const grant = bindings.find((value) => value.position === position);
        if (!grant || (file.digest && file.digest !== grant.digest)) throw new FactoryError("RUN_INPUT_INVALID", "业务物料缺少有效文件授权");
        const destination = join(stage, String(position));
        await this.options.blob.getFile(grant.digest, destination);
        if (Bun.file(destination).size !== grant.size) throw new FactoryError("RUN_INPUT_INVALID", "业务物料文件大小与授权不符");
        const path = file.path ?? (required.length === 1 && material.files?.length === 1 ? required[0].path : undefined);
        if (!path || Object.hasOwn(files, path)) throw new FactoryError("RUN_INPUT_INVALID", "业务物料需要唯一的 payload 路径");
        files[path] = destination;
      }
      if (!Object.keys(files).length && material.metadata.ingress_request_id && Object.hasOwn(material.metadata, "payload") && required.length === 1) {
        const destination = join(stage, "ingress.json");
        await Bun.write(destination, JSON.stringify(material.metadata.payload));
        files[required[0].path] = destination;
      }
      const meta = material.metadata.legacy_meta;
      const gate = new Gate(snapshot, this.warehouse, stage, this.provider);
      const { report, bean } = await gate.admitExternal(version, files, meta && typeof meta === "object" && !Array.isArray(meta) ? meta as Record<string, unknown> : {});
      if (!bean) throw new FactoryError("INTAKE_REJECTED", "业务物料未通过 Registry 来料检验", { feedback: report.data.feedback });
      await this.warehouse.sealMany([[bean.id, report.data.facts[bean.id] ?? {}]], null, report.digest());
      return this.warehouse.get(bean.id);
    } finally { await rm(stage, { recursive: true, force: true, maxRetries: 4, retryDelay: 80 }); }
  }

  private async outputArtifacts(run: Run, unitRun: UnitRun, projectId: string): Promise<KernelArtifact[]> {
    const artifacts: KernelArtifact[] = [];
    const businessRun = await this.options.store.getBusinessRun(unitRun.runId);
    const upstreamRefs = businessRun
      ? (await this.options.store.resolveBusinessRunMaterialRefs(businessRun.businessSystemId, businessRun.id, unitRun.inputs))
        .flatMap(({ ref, record, upstream }) => upstream && record ? [ref] : [])
      : [];
    for (const id of new Set(Object.values(run.outputs).flat())) {
      const bean = await this.warehouse.get(id);
      if (!bean.sealed || bean.expiredAt) throw new FactoryError("RUN_STATE_INVALID", "Registry 产物未封存或已过期", { runId: run.id });
      const lineage = [...new Set([...upstreamRefs,
        ...(await this.warehouse.lineage(id, "up")).beans.map((beanId) => `legacy://bean/${beanId}`),
      ])];
      artifacts.push({ projectId, ref: `material://legacy/${bean.id}`, recordType: "material", kind: bean.type, status: "sealed",
        inputs: unitRun.inputs, lineage, files: bean.payload.map((file) => ({ ...file, ref: `cas://${file.digest}` })),
        fileGrants: bean.payload.map(({ digest, size }, position) => ({ position, digest, size })),
        conversion: { kind: "legacy-run-output", summary: `Registry Run 产出 ${bean.type}`,
          inputs: [...new Set([...unitRun.inputs, ...lineage])], producer: { machine: unitRun.unitId, runId: unitRun.runId, unitRunId: unitRun.id, attempt: unitRun.attempt, callId: `legacy:${run.id}:${bean.id}` },
          metadata: { registry_run_id: run.id, legacy_bean_id: bean.id },
        },
        metadata: { schema: "mao.business-record/1", legacy_bean_id: bean.id, legacy_type: bean.type, legacy_meta: bean.meta,
          legacy_facts: bean.facts, validation_epoch: run.epoch, registry_run_id: run.id },
        producer: { machine: unitRun.unitId, runId: unitRun.runId, unitRunId: unitRun.id, attempt: unitRun.attempt, callId: `legacy:${run.id}:${bean.id}` },
      });
    }
    return artifacts;
  }
}
