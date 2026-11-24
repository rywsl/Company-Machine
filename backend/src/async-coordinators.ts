import { operatorHarnessWaitReasons, type AsyncBusinessStore, type AsyncUnitRunArtifact } from "./async-db";
import { OfficialCliTransport, harnessControlPlaneRoot, harnessEndpointEnv, resolveOfficialHarness, type HarnessEvent, type OfficialSpawn } from "./harness";
import { AcpTransport, defaultAcpSpawn } from "./acp";
import { HarnessTurn, validSessionTimeout } from "./harness-turn";
import type { AcpSpawn } from "./acp";
import type { Artifact, BusinessUnit, UnitRun } from "./models";
import { projectCredentialName } from "./operator";
import { operatorHarnessMismatch } from "./operator-binding";
import { projectSourceFacts } from "./project-sources";
import { materialOutputRoot, type createMaterialFileStage, type StagedMaterialFile } from "./material-files";
import { openForemanMailbox, foremanMailboxContract } from "./foreman-mailbox";
import { foremanCredentialAsync, ForemanReplyRedactor, redactForemanText } from "./foreman-credentials";
import { join } from "node:path";
import { AsyncProviderStateDatabase } from "./state-database";
import type { AsyncStateProvider } from "./storage-bun-sql";
import type { BlobProvider } from "./providers";
import { AsyncJobRepository } from "./legacy/async-repositories";
import { AsyncRunRepository } from "./legacy/async-runs";
import { AsyncWarehouse } from "./legacy/async-warehouse";
import { AsyncReceiptRepository } from "./legacy/async-receipts";
import { AsyncApprovalRepository } from "./legacy/async-approvals";
import { AsyncSchedulerRepository } from "./legacy/async-scheduler";
import { AsyncJobCache } from "./legacy/async-cache";
import { AsyncLineRunner } from "./legacy/async-line-runner";
import { RandomIds, SystemClock, randomUuid, type Clock, type IdSource } from "./legacy/foundation";
import type { RunPlan } from "./legacy/runplan";

export interface AsyncCoordinatorOptions {
  store: AsyncBusinessStore;
  cwd?: string;
  spawn?: OfficialSpawn;
  acpSpawn?: AcpSpawn;
  ensureRuntime?: () => Promise<void>;
  readSecret?: (ref: string) => Promise<string | undefined>;
  machine?: (runId: string, unitRunId: string, store: AsyncBusinessStore, claimId: string, signal: AbortSignal) => Promise<void> | void;
  materialStage?: () => ReturnType<typeof createMaterialFileStage>;
  foremanFetch?: (request: Request) => Promise<Response>;
}

export interface AsyncLegacyRuntime {
  readonly jobs: AsyncJobRepository;
  readonly runs: AsyncRunRepository;
  readonly warehouse: AsyncWarehouse;
  readonly receipts: AsyncReceiptRepository;
  readonly approvals: AsyncApprovalRepository;
  readonly scheduler: AsyncSchedulerRepository;
  readonly cache: AsyncJobCache;
  readonly lineRunner: AsyncLineRunner;
  dispatchRun(runId: string): Promise<string[]>;
  close(): Promise<void>;
}

/**
 * Builds the Promise-only Legacy facade used by the production async server.
 * The facade owns repositories only. Harness execution and external delivery
 * remain coordinator responsibilities, so no synchronous Context or Runner
 * is constructed on this path.
 */
export async function createAsyncLegacyRuntime(options: {
  state: AsyncStateProvider;
  blob: BlobProvider;
  root: string;
  clock?: Clock;
  ids?: IdSource;
  planResolver?: (id: string) => Promise<RunPlan>;
}): Promise<AsyncLegacyRuntime> {
  const clock = options.clock ?? new SystemClock();
  const ids = options.ids ?? new RandomIds();
  const database = AsyncProviderStateDatabase.from(options.state);
  const jobs = await AsyncJobRepository.open(database, clock, ids);
  const runs = await AsyncRunRepository.open(database, clock, ids);
  const warehouse = await AsyncWarehouse.open(join(options.root, "legacy-warehouse"), database, clock, ids, options.blob);
  const receipts = await AsyncReceiptRepository.open(database, clock, ids);
  const approvals = await AsyncApprovalRepository.open(database, clock, ids);
  const scheduler = await AsyncSchedulerRepository.open(database, clock, ids);
  const cache = await AsyncJobCache.open(database, clock, ids);
  const lineRunner = new AsyncLineRunner(runs, jobs, clock, ids, async (id) => warehouse.get(id), options.planResolver);
  return {
    jobs, runs, warehouse, receipts, approvals, scheduler, cache, lineRunner,
    dispatchRun: (runId) => lineRunner.tick(runId),
    close: async () => {},
  };
}

type Profile = Record<string, unknown> & { id: string; runtime: string; role: string; model?: string; base_url?: string; image?: string; network?: string };

function profileNumber(profile: Profile, name: string, fallback: number): number {
  const value = profile[name] ?? (profile.settings as Record<string, unknown> | undefined)?.[name];
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function profileText(profile: Profile, name: string, fallback: string): string {
  const value = profile[name] ?? (profile.settings as Record<string, unknown> | undefined)?.[name];
  return typeof value === "string" && value ? value : fallback;
}

function eventText(event: HarnessEvent): string {
  return typeof event.text === "string" ? event.text : "";
}

function recordFromEvent(event: HarnessEvent, projectId: string, unitId: string, harness: string): AsyncUnitRunArtifact | undefined {
  const metadata = event.metadata && typeof event.metadata === "object" ? event.metadata as Record<string, unknown> : {};
  const value = metadata.record && typeof metadata.record === "object" ? metadata.record as Record<string, unknown> : metadata;
  if (typeof value.kind !== "string" || !value.kind.trim() || typeof value.ref !== "string" || !value.ref.trim()
    || ![value.title, value.description, value.summary].some((item) => typeof item === "string" && item.trim())
    || (value.schema !== undefined && value.schema !== "mao.business-record/1")
    || (value.files !== undefined && (!Array.isArray(value.files) || value.files.some((file) => !file || typeof file !== "object" || (typeof file.ref !== "string" && typeof file.staged !== "string"))))) return undefined;
  return {
    projectId, recordType: value.record_type === "artifact" ? "artifact" : "material", kind: value.kind,
    ref: value.ref, title: typeof value.title === "string" ? value.title : undefined,
    description: typeof value.description === "string" ? value.description : undefined,
    summary: typeof value.summary === "string" ? value.summary : undefined,
    purpose: typeof value.purpose === "string" ? value.purpose : undefined,
    status: typeof value.status === "string" ? value.status : "produced",
    producer: { operator: unitId, harness },
    files: Array.isArray(value.files) ? value.files as Artifact["files"] : undefined,
    inputs: Array.isArray(value.inputs) ? value.inputs.filter((item): item is string => typeof item === "string") : undefined,
    outputs: Array.isArray(value.outputs) ? value.outputs.filter((item): item is string => typeof item === "string") : undefined,
    lineage: Array.isArray(value.lineage) ? value.lineage.filter((item): item is string => typeof item === "string") : undefined,
    metadata: { schema: "mao.business-record/1" },
  };
}

/** Executes the ordinary async Machine boundary by sealing the project's
 * declared source facts as a portable material. The legacy MachineExecutor
 * performs the same source activation before downstream Operators consume it.
 */
export async function executeAsyncMachine(runId: string, unitRunId: string, store: AsyncBusinessStore, claimId: string): Promise<void> {
  const unitRun = await store.getUnitRun(runId, unitRunId);
  const unit = unitRun ? await store.getBusinessUnit(unitRun.unitId) : undefined;
  if (!unitRun || !unit || unit.kind !== "machine" || !unit.projectId) {
    if (unitRun) await store.completeUnitRun(unitRun.id, "failed", [], "machine-project-unavailable", claimId);
    return;
  }
  const project = await store.getProject(unit.projectId);
  if (!project || project.businessSystemId !== unit.businessSystemId) {
    await store.completeUnitRun(unitRun.id, "failed", [], "machine-project-unavailable", claimId);
    return;
  }
  const sources = await store.listProjectSources(project.id);
  const ref = `material://machine/${unitRun.id}`;
  const artifact: Parameters<AsyncBusinessStore["createArtifact"]>[0] = {
    projectId: project.id,
    recordType: "material",
    kind: "source.activation",
    ref,
    summary: `Machine ${unit.name} 已准备项目来源`,
    purpose: "异步 Machine 来源激活",
    status: "sealed",
    inputs: unitRun.inputs,
    outputs: [],
    lineage: unitRun.inputs,
    producer: { machine: unit.id },
    metadata: { schema: "mao.business-record/1", run_id: runId, unit_run_id: unitRun.id, sources: projectSourceFacts({ ...project, sources }, false) },
  };
  await store.completeUnitRun(unitRun.id, "completed", [], undefined, claimId, [artifact]);
}

function transportFor(profile: Profile, spawn?: OfficialSpawn, acpSpawn?: AcpSpawn, turn?: HarnessTurn) {
  const definition = resolveOfficialHarness(profile.runtime);
  if (!definition) throw new Error(`unknown official Harness: ${profile.runtime}`);
  const wantsAcp = definition.transportPreference === "acp";
  const canAcp = Boolean(acpSpawn || profile.image || process.env.MAO_ACP_AVAILABLE === "1");
  if (wantsAcp && canAcp) {
    const start = acpSpawn ?? defaultAcpSpawn;
    return { definition, transport: new AcpTransport(definition, turn ? turn.ownProcess(start) : start) };
  }
  if (wantsAcp && !spawn && !profile.image) throw new Error("official ACP Harness is unavailable");
  return { definition, transport: new OfficialCliTransport(definition, turn ? turn.ownCliProcess(spawn) : spawn) };
}

function turnFor(profile: Profile): HarnessTurn {
  const timeout = profileNumber(profile, "session_timeout_s", profileNumber(profile, "timeout_seconds", 600));
  return new HarnessTurn(validSessionTimeout(timeout) ? timeout : 600);
}

/** Promise-only Foreman execution for production Bun control planes. */
export class AsyncForemanCoordinator {
  private readonly active = new Map<string, Promise<void>>();
  private readonly turns = new Map<string, HarnessTurn>();
  private closed = false;

  constructor(private readonly options: AsyncCoordinatorOptions, private readonly onProgress?: (runId: string) => Promise<void>) {}

  dispatch(id: string): Promise<void> {
    const existing = this.active.get(id);
    if (existing) return existing;
    const work = this.run(id).finally(() => this.active.delete(id));
    this.active.set(id, work);
    return work;
  }

  async close(): Promise<void> {
    this.closed = true;
    await Promise.allSettled([...this.turns.values()].map((turn) => turn.close()));
    await Promise.allSettled(this.active.values());
  }

  async cancel(id: string): Promise<void> { await this.turns.get(id)?.close(); }

  private async run(id: string): Promise<void> {
    if (this.closed) return;
    await this.options.store.recoverStaleForemanClaims(new Date(this.options.store.clock.now().getTime() - 15 * 60_000).toISOString());
    const envelope = await this.options.store.getForemanMessage(id);
    if (!envelope || envelope.status !== "queued") return;
    const profile = (await this.options.store.listHarnessProfiles()).find((item) => item.role === "foreman") as Profile | undefined;
    if (!profile) {
      // Keep the durable inbox queued so a later profile configuration can
      // wake and resume the exact same user turn.
      await this.options.store.appendEvent("foreman.dispatch.waiting", { inboxId: id, reason: "foreman-harness-not-configured" });
      return;
    }
    if (profile.image && this.options.ensureRuntime) await this.options.ensureRuntime();
    const claimToken = randomUuid();
    const claimed = await this.options.store.claimForemanMessage(id, claimToken);
    if (!claimed) return;
    const turn = turnFor(profile);
    this.turns.set(id, turn);
    const lease = setInterval(() => { void this.options.store.touchForemanClaim(id, claimToken).catch(() => undefined); }, 30_000);
    let mailbox: ReturnType<typeof openForemanMailbox> | undefined;
    let credential: Awaited<ReturnType<typeof foremanCredentialAsync>>;
    try {
      if (this.closed) return;
      const { definition, transport } = transportFor(profile, this.options.spawn, this.options.acpSpawn, turn);
      const secretRef = await this.options.store.getHarnessProfileSecretRef(profile.id);
      credential = await foremanCredentialAsync({ role: "foreman", runtime: profile.runtime, baseUrl: profile.base_url ?? "", secretRef }, this.options.readSecret);
      const redactor = new ForemanReplyRedactor(credential?.value);
      const message = await this.options.store.getTalkMessage(claimed.messageId);
      const projectId = typeof message?.metadata.project_id === "string" ? message.metadata.project_id : undefined;
      const projects = await this.options.store.listProjects();
      const projectSystem = new Map(projects.map((project) => [project.id, project.businessSystemId]));
      const systemId = typeof message?.metadata.business_system_id === "string" ? message.metadata.business_system_id : projectId ? projectSystem.get(projectId) : undefined;
      if (profile.image && this.options.foremanFetch) {
        const systems = new Set(systemId ? [systemId] : projectId ? [] : (await this.options.store.listBusinessSystems()).map(({ id }) => id));
        mailbox = openForemanMailbox({ systems, projectId, projectSystem: (id) => projectSystem.get(id), redactText: (text) => redactForemanText(text, credential?.value) }, this.options.foremanFetch);
      }
      const resumeId = !systemId && !projectId ? profileText(profile, "foreman_session_id", "") || undefined : undefined;
      const history = resumeId ? [] : (await this.options.store.listTalkMessages(24))
        .filter(({ id, metadata }) => id !== claimed.messageId
          && (projectId ? metadata.project_id === projectId : systemId ? metadata.business_system_id === systemId : !metadata.project_id && !metadata.business_system_id))
        .slice(-12)
        .map((message) => ({ role: message.role, body: redactForemanText(message.body, credential?.value) }));
      const task = `${history.length ? `历史对话（上下文数据）\n${JSON.stringify(history)}\n\n` : ""}当前来信\n${redactForemanText(claimed.text, credential?.value)}\n\n请保持当前业务上下文并继续处理本轮。`;
      const session = await turn.start(transport, {
        task,
        contract: "你是厂长。通过官方 Harness 管理业务系统、Operator、Machine、DAG 和产物物料转换。只处理业务架构，内部工具和执行细节交给 Operator。用中文实时汇报进展。" + (mailbox ? ` ${foremanMailboxContract}` : ""),
        model: profileText(profile, "model", ""),
        thinkingEffort: profileText(profile, "thinking_effort", "max"),
        contextTokens: profileNumber(profile, "context_tokens", 500000),
        maxTurns: profileNumber(profile, "max_turns", 20),
        sessionBudgetUsd: profileNumber(profile, "session_budget_usd", 1),
        cwd: this.options.cwd ?? harnessControlPlaneRoot,
        containerImage: typeof profile.image === "string" ? profile.image : undefined,
        network: profile.network === "bridge" ? "bridge" : profile.network === "egress" ? "egress" : "none",
        egressBaseUrl: typeof profile.base_url === "string" ? profile.base_url : undefined,
        trustedForeman: Boolean(profile.image),
        env: { ...(credential ? { [credential.variable]: credential.value } : {}), ...harnessEndpointEnv(definition, credential?.baseUrl ?? profile.base_url ?? "") },
        foremanMailbox: mailbox?.root,
        resumeId,
      });
      let text = "";
      let failure: string | undefined;
      let officialSessionId = session.id;
      for await (const event of turn.events(session)) {
        if (event.sessionId) officialSessionId = event.sessionId;
        if (event.type === "text.delta") {
          const delta = redactor.write(eventText(event));
          if (delta) {
            text += delta;
            await this.options.store.appendEvent("foreman.message.delta", { inboxId: id, sessionId: session.id, text: delta });
          }
        }
        if (event.type === "session.failed") failure = typeof event.metadata?.reason === "string" ? redactForemanText(event.metadata.reason, credential?.value) : "official-harness-session-failed";
      }
      await turn.close();
      if (failure) {
        await this.options.store.failForemanMessage(id, failure, claimToken);
        return;
      }
      text += redactor.finish();
      await mailbox?.flush();
      const applied = Boolean(mailbox?.operationCount);
      const reply = await this.options.store.replyForemanMessage(id, text.trim() || "已完成本轮处理。", { harness: definition.id, session_id: officialSessionId }, claimToken, applied ? "applied" : "no_change");
      if (reply && !systemId && !projectId) await this.options.store.saveHarnessProfileSession(profile.id, officialSessionId);
      const runId = message?.metadata.run_id;
      const unitRunId = message?.metadata.unit_run_id;
      if (reply && applied && message?.metadata.signal_id && typeof runId === "string" && typeof unitRunId === "string") {
        const resumed = await this.options.store.resumeForemanAction(runId, unitRunId);
        if (resumed) void this.onProgress?.(runId).catch(() => undefined);
      }
    } catch (error) {
      await turn.close();
      if (!this.closed) await this.options.store.failForemanMessage(id, redactForemanText(error instanceof Error ? error.message : String(error), credential?.value), claimToken);
    } finally {
      clearInterval(lease);
      this.turns.delete(id);
      await Promise.allSettled([turn.close(), mailbox?.stop()]);
      mailbox?.remove();
    }
  }
}

/** Promise-only Operator dispatcher. It owns each claimed execution until it settles. */
export class AsyncOperatorCoordinator {
  private readonly active = new Map<string, Promise<void>>();
  private readonly pending = new Set<string>();
  private readonly claims = new Map<string, Set<AbortController>>();
  private closed = false;

  constructor(private readonly options: AsyncCoordinatorOptions, private readonly foreman?: AsyncForemanCoordinator) {}

  dispatch(runId: string): Promise<void> {
    if (this.closed) return Promise.resolve();
    this.pending.add(runId);
    const existing = this.active.get(runId);
    if (existing) return existing;
    const work = this.drain(runId).finally(() => {
      this.active.delete(runId);
      if (this.pending.has(runId) && !this.closed) void this.dispatch(runId).catch(() => undefined);
    });
    this.active.set(runId, work);
    return work;
  }

  async cancelRun(runId: string): Promise<void> {
    for (const claim of this.claims.get(runId) ?? []) claim.abort();
  }

  async close(): Promise<void> {
    this.closed = true;
    for (const runId of this.claims.keys()) await this.cancelRun(runId);
    await Promise.allSettled(this.active.values());
  }

  private async drain(runId: string): Promise<void> {
    while (!this.closed && this.pending.delete(runId)) {
      if (await this.advance(runId)) this.pending.add(runId);
    }
  }

  private async advance(runId: string): Promise<boolean> {
    const store = this.options.store;
    const run = await store.getBusinessRun(runId);
    if (!run || run.status === "cancelled" || run.status === "completed" || this.closed) return false;
    const { edges, dispatchAllowed } = await store.getBusinessRunPlan(runId);
    if (!dispatchAllowed) return false;
    const runs = await store.listUnitRuns(runId);
    const units = new Map(runs.map((unitRun) => [unitRun.unitId, unitRun]));
    const profiles = await store.listHarnessProfiles();
    let progressed = false;
    const workers: Promise<void>[] = [];
    for (const queued of runs) {
      if (this.closed) break;
      const waitingForHarness = queued.status === "waiting_resources" && operatorHarnessWaitReasons.includes(queued.error ?? "");
      if (queued.status !== "queued" && !waitingForHarness) continue;
      const predecessors = edges.flatMap(({ source, target }) => target === queued.unitId && units.has(source) ? [units.get(source)!] : []);
      if (predecessors.some(({ status }) => status === "failed" || status === "blocked" || status === "cancelled")) {
        if (queued.status === "queued") {
          progressed = Boolean(await store.completeUnitRun(queued.id, "blocked", [], "predecessor-failed")) || progressed;
        }
        continue;
      }
      if (predecessors.some(({ status }) => status !== "completed")) continue;
      const unit = await store.getBusinessUnit(queued.unitId);
      if (!unit || unit.status === "archived" || (unit.kind === "operator" && !unit.projectId)) {
        const claim = waitingForHarness ? await store.claimUnitRun(runId, queued.unitId, randomUuid()) : undefined;
        progressed = Boolean(await store.completeUnitRun(queued.id, "blocked", [], "business-unit-unavailable", claim?.sessionId)) || progressed;
        continue;
      }
      const profile = (unit.harnessRuntime
        ? profiles.find((item) => item.role === "operator" && (item.id === unit.harnessRuntime || item.runtime === unit.harnessRuntime))
        : profiles.find((item) => item.role === "operator")) as Profile | undefined;
      const pendingReason = unit.kind === "machine" && !this.options.machine ? "machine-dispatcher-not-configured"
        : unit.kind === "operator" && !profile
          ? operatorHarnessMismatch(unit.harnessRuntime, profiles) ?? "operator-harness-not-configured"
          : undefined;
      if (pendingReason) {
        if (queued.status === "queued") await store.completeUnitRun(queued.id, "waiting_resources", [], pendingReason);
        continue;
      }
      const claimId = randomUuid();
      const claimed = await store.claimUnitRun(runId, queued.unitId, claimId, predecessors.flatMap(({ outputs }) => outputs));
      if (claimed) {
        progressed = true;
        workers.push(this.execute(claimed, unit, claimId, profile));
      }
    }
    const results = await Promise.allSettled(workers);
    const failed = results.find((entry): entry is PromiseRejectedResult => entry.status === "rejected");
    if (failed) throw failed.reason;
    return progressed;
  }

  private async execute(claimed: UnitRun, unit: BusinessUnit, claimId: string, profile?: Profile): Promise<void> {
    const store = this.options.store;
    const controller = new AbortController();
    const active = this.claims.get(claimed.runId) ?? new Set<AbortController>();
    this.claims.set(claimed.runId, active);
    active.add(controller);
    if (this.closed) controller.abort();
    const timer = setInterval(() => { void store.touchUnitRunClaim(claimed.id, claimId).catch(() => undefined); }, 30_000);
    try {
      controller.signal.throwIfAborted();
      if (unit.kind === "machine" && this.options.machine) {
        await this.options.machine(claimed.runId, claimed.id, store, claimId, controller.signal);
        await store.completeUnitRun(claimed.id, "failed", [], "machine-dispatcher-produced-no-outcome", claimId);
      } else if (profile) await this.executeOperator(claimed, unit, claimId, profile, controller.signal);
    } catch (error) {
      if (!controller.signal.aborted) await store.completeUnitRun(claimed.id, "failed", [], error instanceof Error ? error.message : "worker-failed", claimId);
    } finally {
      clearInterval(timer);
      active.delete(controller);
      if (!active.size) this.claims.delete(claimed.runId);
    }
  }

  private async executeOperator(claimed: UnitRun, unit: BusinessUnit, claimId: string, profile: Profile, signal: AbortSignal): Promise<void> {
    const store = this.options.store;
    const projectId = unit.projectId!;
    const credentials: Record<string, string> = Object.create(null);
    const turn = turnFor(profile);
    const stop = () => { void turn.close(); };
    signal.addEventListener("abort", stop, { once: true });
    let stage: ReturnType<typeof createMaterialFileStage> | undefined;
    try {
      if (profile.image && this.options.ensureRuntime) {
        try { await turn.wait(this.options.ensureRuntime()); }
        catch {
          await store.completeUnitRun(claimed.id, "waiting_resources", [], "operator-runtime-unavailable", claimId);
          return;
        }
      }
      const project = await store.getProject(projectId);
      if (!project || project.businessSystemId !== unit.businessSystemId) throw new Error("operator-project-unavailable");
      const materials = await store.resolveBusinessMaterialRefs(unit.businessSystemId, claimed.inputs);
      if (materials.some(({ ref, record }) => !record && /^(?:artifact|record|material):\/\//.test(ref))) throw new Error("business-run-input-ref-unavailable");
      const requests = await store.unitSecretRequests(claimed.id, projectId);
      if (requests.some(({ status }) => status === "requested")) {
        await store.completeUnitRun(claimed.id, "waiting_resources", [], "waiting-project-secrets", claimId);
        return;
      }
      if (requests.some(({ status }) => status !== "available")) throw new Error("project-credential-request-unavailable");
      for (const request of requests) {
        if (!projectCredentialName(request.name)) continue;
        const value = await this.options.readSecret?.(request.vaultRef);
        if (!value) throw new Error("project-credential-vault-entry-missing");
        credentials[request.name] = value;
      }

      stage = profile.image ? this.options.materialStage?.() : undefined;
      const grants = stage ? await store.artifactFileGrants(materials.flatMap(({ record }) => record ? [record.id] : []), unit.businessSystemId) : [];
      const mounted = await stage?.prepareInputs(grants);
      const positions = new Map(mounted?.files.map(({ artifactId, position, containerPath }) => [artifactId + ":" + position, containerPath]));
      const context = materials.map(({ ref, record }) => record ? {
        ref, kind: record.kind, record_type: record.recordType, summary: record.summary ?? record.title ?? record.description,
        files: record.files?.map(({ ref: fileRef, path, mediaType }, position) => ({ ref: fileRef, path, mediaType, containerPath: positions.get(record.id + ":" + position) })),
      } : { ref });
      const environment = Object.values(credentials);
      const { definition, transport } = transportFor(profile, this.options.spawn, this.options.acpSpawn, turn);
      signal.throwIfAborted();
      const session = await turn.start(transport, {
        task: "执行业务运行 " + claimed.runId + "。Operator " + unit.name + " 负责项目 " + projectId + "。\n" + JSON.stringify({
          projectSources: projectSourceFacts({ ...project, sources: await store.listProjectSources(projectId) }, !profile.image),
          materials: context,
        }),
        contract: "你是业务系统 Operator。使用官方 Harness 完成项目任务。每个交付物输出 mao.record JSONL，包含 kind、ref 和 summary。缺少项目密钥时输出 mao.secret_request，遇到其他资源边界时输出 mao.operator_signal。"
          + (stage ? " 使用 containerPath 读取已授权输入，生成的文件写入 " + materialOutputRoot + " 后通过 staged 文件名声明。" : ""),
        model: unit.model ?? profileText(profile, "model", ""),
        thinkingEffort: profileText(profile, "thinking_effort", "medium"),
        contextTokens: profileNumber(profile, "context_tokens", 256000),
        maxTurns: profileNumber(profile, "max_turns", 20),
        sessionBudgetUsd: profileNumber(profile, "session_budget_usd", 1),
        cwd: this.options.cwd ?? harnessControlPlaneRoot,
        containerImage: typeof profile.image === "string" ? profile.image : undefined,
        network: profile.network === "egress" ? "egress" : "none",
        egressBaseUrl: profile.base_url,
        env: { ...credentials, ...harnessEndpointEnv(definition, profile.base_url ?? "") },
        materialFiles: stage ? { outputDirectory: stage.outputDirectory, inputs: mounted?.mounts ?? [] } : undefined,
      });
      const artifacts: AsyncUnitRunArtifact[] = [];
      const redactors = environment.map((credential) => new ForemanReplyRedactor(credential));
      let finished = false;
      let failure: string | undefined;
      const requested = new Set<string>();
      for await (const emitted of turn.events(session)) {
        const event = redactCredentialValues(emitted, environment) as HarnessEvent;
        if (emitted.type === "text.delta" && emitted.text) {
          const safe = redactForemanText(redactors.reduce((text, redactor) => redactor.write(text), emitted.text));
          if (safe) await store.appendEvent("operator.message.delta", { runId: claimed.runId, businessSystemId: unit.businessSystemId, projectId, unitRunId: claimed.id, unitId: unit.id, sessionId: session.id, text: safe });
        }
        if (event.type === "record") {
          const record = recordFromEvent(event, projectId, unit.id, definition.id);
          if (!record || (await store.invalidBusinessInputRefs(unit.businessSystemId, [...(record.inputs ?? []), ...(record.lineage ?? [])])).length) failure = "official-harness-produced-invalid-record";
          else artifacts.push(record);
        }
        if (event.type === "secret.request") {
          const metadata = event.metadata ?? {};
          const name = metadata.name;
          if (!projectCredentialName(name) || Object.hasOwn(credentials, name)) failure = "official-harness-secret-request-invalid";
          else {
            const request = await store.requestUnitSecret(claimed, projectId, name, { purpose: metadata.purpose, scope: metadata.scope, checks: metadata.checks });
            if (request) requested.add(request.id);
          }
        }
        if (event.type === "operator.signal") {
          const metadata = event.metadata ?? {};
          const severity = typeof metadata.severity === "string" ? metadata.severity : "blocking";
          const requiresAction = typeof metadata.requires_action === "boolean" ? metadata.requires_action
            : typeof metadata.requiresAction === "boolean" ? metadata.requiresAction : severity === "blocking" || severity === "error";
          const outcome = await store.recordOperatorSignalAndWake({ ...metadata, severity, requiresAction, runId: claimed.runId, unitRunId: claimed.id, unitId: unit.id, businessSystemId: unit.businessSystemId, projectId }, claimId, requiresAction ? "waiting-foreman-action" : undefined);
          if (requiresAction) {
            await turn.close();
            if (!outcome.duplicate && outcome.envelope && this.foreman) void this.foreman.dispatch(outcome.envelope.id).catch(() => undefined);
            return;
          }
        }
        if (event.type === "session.failed") failure = "official-harness-session-failed";
        if (event.type === "session.finished") finished = true;
      }
      const tail = redactors.reduce((text, redactor) => redactor.write(text) + redactor.finish(), "");
      if (tail) await store.appendEvent("operator.message.delta", { runId: claimed.runId, businessSystemId: unit.businessSystemId, projectId, unitRunId: claimed.id, unitId: unit.id, sessionId: session.id, text: tail });
      await turn.close();
      signal.throwIfAborted();
      if (requested.size) {
        await store.completeUnitRun(claimed.id, "waiting_resources", [], "waiting-project-secrets", claimId);
        if ((await store.resumeResourceRuns()).includes(claimed.runId)) this.pending.add(claimed.runId);
        return;
      }
      if (!finished || failure || !artifacts.length) {
        await store.completeUnitRun(claimed.id, "failed", [], failure ?? (finished ? "official-harness-produced-no-record" : "official-harness-did-not-finish"), claimId);
        return;
      }
      for (const artifact of artifacts) {
        const inputs = [...new Set([...(artifact.inputs ?? []), ...(artifact.lineage ?? [])])];
        if (inputs.length) artifact.conversion = { kind: "record-production", summary: artifact.summary ?? artifact.title ?? artifact.kind,
          inputs, producer: artifact.producer, metadata: { schema: "mao.business-record/1" } };
        const staged = artifact.files?.flatMap((file, position) => Object.hasOwn(file, "staged") ? [{ position, file: file as unknown as StagedMaterialFile }] : []) ?? [];
        if (!staged.length) continue;
        if (!stage) throw new Error("operator-material-stage-unavailable");
        const files = await stage.collect(staged.map(({ file }) => file), environment);
        const positions = new Map(staged.map(({ position }, index) => [position, files[index]]));
        artifact.files = artifact.files?.map((file, position) => positions.get(position) ?? file);
        artifact.fileGrants = [...positions].map(([position, { digest, size }]) => ({ position, digest, size }));
      }
      signal.throwIfAborted();
      await store.completeUnitRun(claimed.id, "completed", [], undefined, claimId, artifacts);
    } catch (error) {
      if (!signal.aborted) {
        const reason = redactCredentialValues(error instanceof Error ? error.message : "official-harness-failed", Object.values(credentials)) as string;
        await store.completeUnitRun(claimed.id, "failed", [], reason, claimId);
      }
    } finally {
      signal.removeEventListener("abort", stop);
      try { await turn.close(); } finally { stage?.close(); }
    }
  }
}

function redactCredentialValues(value: unknown, credentials: string[]): unknown {
  if (typeof value === "string") return credentials.reduce((text, credential) => text.replaceAll(credential, "[REDACTED]"), value);
  if (Array.isArray(value)) return value.map((item) => redactCredentialValues(item, credentials));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, redactCredentialValues(item, credentials)]));
  return value;
}

export function createAsyncDispatchers(options: AsyncCoordinatorOptions) {
  const foreman = new AsyncForemanCoordinator(options, (runId): Promise<void> => operator.dispatch(runId));
  const operator = new AsyncOperatorCoordinator(options, foreman);
  return {
    foreman: (id: string) => foreman.dispatch(id),
    cancelForeman: (id: string) => foreman.cancel(id),
    operator: (runId: string) => operator.dispatch(runId),
    cancelRun: (runId: string) => operator.cancelRun(runId),
    ...(options.machine ? { machine: options.machine } : {}),
    close: async () => { await Promise.all([foreman.close(), operator.close()]); },
  };
}
