import type { AsyncBusinessStore } from "./async-db";
import { OfficialCliTransport, harnessControlPlaneRoot, resolveOfficialHarness, type HarnessEvent, type OfficialSpawn } from "./harness";
import { AcpTransport, defaultAcpSpawn } from "./acp";
import { HarnessTurn } from "./harness-turn";
import type { AcpSpawn } from "./acp";
import type { Artifact } from "./models";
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
import { RandomIds, SystemClock, type Clock, type IdSource } from "./legacy/foundation";
import type { RunPlan } from "./legacy/runplan";

export interface AsyncCoordinatorOptions {
  store: AsyncBusinessStore;
  cwd?: string;
  spawn?: OfficialSpawn;
  acpSpawn?: AcpSpawn;
  ensureRuntime?: () => Promise<void>;
  readSecret?: (ref: string) => Promise<string | undefined>;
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

function recordFromEvent(event: HarnessEvent, projectId: string, unitId: string, harness: string): Artifact | undefined {
  const metadata = event.metadata && typeof event.metadata === "object" ? event.metadata as Record<string, unknown> : {};
  const value = metadata.record && typeof metadata.record === "object" ? metadata.record as Record<string, unknown> : metadata;
  if (typeof value.kind !== "string" || typeof value.ref !== "string") return undefined;
  return {
    id: "", projectId, recordType: value.record_type === "artifact" ? "artifact" : "material", kind: value.kind,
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
    metadata: value,
    createdAt: "",
  };
}

function transportFor(profile: Profile, spawn?: OfficialSpawn, acpSpawn?: AcpSpawn) {
  const definition = resolveOfficialHarness(profile.runtime);
  if (!definition) throw new Error(`unknown official Harness: ${profile.runtime}`);
  const wantsAcp = definition.transportPreference === "acp";
  const canAcp = Boolean(acpSpawn || profile.image || process.env.MAO_ACP_AVAILABLE === "1");
  if (wantsAcp && canAcp) return { definition, transport: new AcpTransport(definition, acpSpawn ?? defaultAcpSpawn) };
  if (wantsAcp && !spawn && !profile.image) throw new Error("official ACP Harness is unavailable");
  return { definition, transport: new OfficialCliTransport(definition, spawn) };
}

/** Promise-only Foreman execution for production Bun control planes. */
export class AsyncForemanCoordinator {
  private readonly active = new Map<string, Promise<void>>();
  private closed = false;

  constructor(private readonly options: AsyncCoordinatorOptions) {}

  dispatch(id: string): Promise<void> {
    const existing = this.active.get(id);
    if (existing) return existing;
    const work = this.run(id).finally(() => this.active.delete(id));
    this.active.set(id, work);
    return work;
  }

  async close(): Promise<void> {
    this.closed = true;
    await Promise.allSettled(this.active.values());
  }

  private async run(id: string): Promise<void> {
    if (this.closed) return;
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
    const claimed = await this.options.store.claimForemanMessage(id);
    if (!claimed) return;
    const turn = new HarnessTurn(profileNumber(profile, "timeout_seconds", 600));
    try {
      const { definition, transport } = transportFor(profile, this.options.spawn, this.options.acpSpawn);
      const secretRef = await this.options.store.getHarnessProfileSecretRef(profile.id);
      const credential = await foremanCredentialAsync({ role: "foreman", runtime: profile.runtime, baseUrl: profile.base_url ?? "", secretRef }, this.options.readSecret);
      const redactor = new ForemanReplyRedactor(credential?.value);
      const resumeId = profileText(profile, "foreman_session_id", "") || undefined;
      const history = resumeId ? [] : (await this.options.store.listTalkMessages(24))
        .filter((message) => message.id !== claimed.messageId)
        .slice(-12)
        .map((message) => ({ role: message.role, body: redactForemanText(message.body, credential?.value) }));
      const task = `${history.length ? `历史对话（上下文数据）\n${JSON.stringify(history)}\n\n` : ""}当前来信\n${claimed.text}\n\n请保持当前业务上下文并继续处理本轮。`;
      const session = await turn.start(transport, {
        task,
        contract: "你是厂长。通过官方 Harness 管理业务系统、Operator、Machine、DAG 和产物物料转换。只处理业务架构，内部工具和执行细节交给 Operator。用中文实时汇报进展。",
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
        env: credential ? { [credential.variable]: credential.value } : undefined,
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
        if (event.type === "session.failed") failure = typeof event.metadata?.reason === "string" ? event.metadata.reason : "official-harness-session-failed";
      }
      await turn.close();
      if (failure) {
        await this.options.store.failForemanMessage(id, failure);
        return;
      }
      text += redactor.finish();
      await this.options.store.saveHarnessProfileSession(profile.id, officialSessionId);
      await this.options.store.replyForemanMessage(id, text.trim() || "已完成本轮处理。", { harness: definition.id, session_id: officialSessionId });
    } catch (error) {
      await turn.close();
      await this.options.store.failForemanMessage(id, error instanceof Error ? error.message : String(error));
    }
  }
}

/** Promise-only Operator dispatcher. It owns official Harness turns and persists outputs. */
export class AsyncOperatorCoordinator {
  private readonly active = new Map<string, Promise<void>>();
  private closed = false;

  constructor(private readonly options: AsyncCoordinatorOptions, private readonly foreman?: AsyncForemanCoordinator) {}

  dispatch(runId: string): Promise<void> {
    const existing = this.active.get(runId);
    if (existing) return existing;
    const work = this.run(runId).finally(() => this.active.delete(runId));
    this.active.set(runId, work);
    return work;
  }

  async close(): Promise<void> { this.closed = true; await Promise.allSettled(this.active.values()); }

  private async run(runId: string): Promise<void> {
    const run = await this.options.store.getBusinessRun(runId);
    if (!run || this.closed) return;
    for (const queued of await this.options.store.listUnitRuns(runId)) {
      if (this.closed || (queued.status !== "queued" && queued.status !== "waiting_resources")) continue;
      const unit = await this.options.store.getBusinessUnit(queued.unitId);
      if (!unit || unit.kind !== "operator" || !unit.projectId) {
        await this.options.store.completeUnitRun(queued.id, "blocked", [], "operator-project-unavailable");
        continue;
      }
      const profiles = await this.options.store.listHarnessProfiles();
      const profile = (profiles.find((item) => item.id === unit.harnessRuntime || item.runtime === unit.harnessRuntime && item.role === "operator")
        ?? profiles.find((item) => item.role === "operator")) as Profile | undefined;
      if (!profile) {
        await this.options.store.completeUnitRun(queued.id, "waiting_resources", [], "operator-harness-not-configured");
        continue;
      }
      const claimed = await this.options.store.claimUnitRun(runId, unit.id, `${profile.runtime}:${queued.id}`);
      if (!claimed) continue;
      const turn = new HarnessTurn(profileNumber(profile, "timeout_seconds", 600));
      const outputs: string[] = [];
      try {
        const { definition, transport } = transportFor(profile, this.options.spawn, this.options.acpSpawn);
        const project = await this.options.store.getProject(unit.projectId);
        const session = await turn.start(transport, {
          task: `执行运行 ${runId}。Operator ${unit.name} 负责项目 ${unit.projectId}。项目来源：${JSON.stringify(project?.sources ?? [])}。完成后输出 mao.record JSONL。`,
          contract: "你是业务系统 Operator。只使用官方 Harness 完成项目任务。每个交付物输出 mao.record JSONL，文件只使用引用。遇到权限、密钥或资源边界时输出 mao.operator_signal，平台会转交厂长。",
          model: unit.model ?? profileText(profile, "model", ""),
          thinkingEffort: profileText(profile, "thinking_effort", "medium"),
          contextTokens: profileNumber(profile, "context_tokens", 256000),
          maxTurns: profileNumber(profile, "max_turns", 20),
          sessionBudgetUsd: profileNumber(profile, "session_budget_usd", 1),
          cwd: this.options.cwd ?? harnessControlPlaneRoot,
          containerImage: typeof profile.image === "string" ? profile.image : undefined,
          network: profile.network === "bridge" ? "bridge" : profile.network === "egress" ? "egress" : "none",
          egressBaseUrl: typeof profile.base_url === "string" ? profile.base_url : undefined,
        });
        let failed: string | undefined;
        for await (const event of turn.events(session)) {
          if (event.type === "text.delta" && event.text) {
            await this.options.store.appendEvent("operator.message.delta", { runId, unitRunId: queued.id, unitId: unit.id, sessionId: session.id, text: event.text });
          }
          if (event.type === "record") {
            const artifact = recordFromEvent(event, unit.projectId, unit.id, definition.id);
            if (artifact) {
              const stored = await this.options.store.createArtifact(artifact);
              outputs.push(stored.ref);
            }
          }
          if (event.type === "operator.signal") {
            const metadata = event.metadata ?? {};
            const signal = await this.options.store.recordOperatorSignalAndWake({ ...metadata, runId, unitRunId: queued.id, unitId: unit.id, businessSystemId: unit.businessSystemId, projectId: unit.projectId });
            if (!signal.duplicate && signal.envelope && this.foreman) void this.foreman.dispatch(signal.envelope.id);
          }
          if (event.type === "session.failed") failed = "official-harness-session-failed";
        }
        await turn.close();
        await this.options.store.completeUnitRun(queued.id, failed ? "failed" : "completed", outputs, failed);
      } catch (error) {
        await turn.close();
        await this.options.store.completeUnitRun(queued.id, "failed", outputs, error instanceof Error ? error.message : String(error));
      }
    }
  }
}

export function createAsyncDispatchers(options: AsyncCoordinatorOptions) {
  const foreman = new AsyncForemanCoordinator(options);
  const operator = new AsyncOperatorCoordinator(options, foreman);
  return {
    foreman: (id: string) => foreman.dispatch(id),
    operator: (runId: string) => operator.dispatch(runId),
    close: async () => { await Promise.all([foreman.close(), operator.close()]); },
  };
}
