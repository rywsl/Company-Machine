import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type { EventBus } from "./event-bus";
import type { SqliteStore } from "./db";
import { businessSystemHidden, type ForemanTurnState } from "./models";
import { projectSourceFacts } from "./project-sources";
import type { PrepareProjectSources, PreparedProjectSources } from "./project-source-mounts";
import { foremanMailboxContract, openForemanMailbox } from "./foreman-mailbox";
import type { RegisterRepository } from "./project-registration";
import { AcpTransport, defaultAcpSpawn, type AcpSpawn } from "./acp";
import { OfficialCliTransport, foremanContainerNetwork, harnessAcpAvailable, harnessControlPlaneRoot, harnessEndpointEnv, harnessFailureReason, resolveHarnessExecutable, resolveOfficialHarness, type HarnessSessionRequest, type OfficialSpawn } from "./harness";
import { HarnessTurn } from "./harness-turn";
import { ForemanReplyRedactor, foremanCredentialAsync, redactForemanText } from "./foreman-credentials";
import { writePlatformContract } from "./platform-contract";
import { SourceFetcher } from "./source-fetcher";
import { randomUuid } from "./legacy/foundation";
import { FOREMAN_SESSION_RETRY_LIMIT, harnessRetryDelayMs, isTransientHarnessFailure } from "./harness-failure";

export interface ForemanCoordinatorOptions {
  store: SqliteStore;
  events: EventBus;
  cwd?: string;
  spawn?: OfficialSpawn;
  acpSpawn?: AcpSpawn;
  ensureRuntime?: () => Promise<void>;
  factoryEnv?: Record<string, string>;
  readSecret?: (ref: string) => Promise<string | undefined>;
  fetchBusiness?: (request: Request) => Promise<Response>;
  registerRepository?: RegisterRepository;
  prepareSources?: PrepareProjectSources;
  /** Persistent writable workspaces for trusted container Foreman sessions. */
  foremanWorkspaceRoot?: string;
  /** Business-level runtime state to include when a talk references a run or artifact. */
  runtimeContext?: (businessSystemId: string) => Record<string, unknown>;
  /** Releases a legacy/script Operator waiting for this Foreman action. */
  resumeOperator?: (runId: string, unitRunId: string) => void | Promise<void>;
}

const nativeBusinessContract = [
  "在 MAO 仓库根目录用 `bun run backend/src/cli.ts` 执行以下命令。",
  "`business units <system-id>` 列出该业务的 Operator 和 Machine。",
  "`business bind <system-id> <operator-id> --harness <官方 Harness ID> [--model <模型 ID>]` 设置 Operator 绑定。",
  "`business graph <system-id>` 读取现有 DAG。保留仍适用的节点和边，用 `business graph <system-id> --file <path>` 保存更新。",
  "`business artifact <project-id> --file <path>` 保存产物或物料，文件内容通过引用传递。",
  "`business conversion <system-id> --kind <kind> --summary <summary> [--input <ref>] [--output <ref>]` 保存转换。",
  "`business run <system-id>` 派发运行。",
  "`business improvements <system-id>`、`business revisions <system-id>`、`business controls <system-id>` 读取反馈和运行时状态。",
  "对产物反馈使用 `business improvement-plan <system-id> [improvement-id] --decision retry|new_run|patch_machine|patch_operator|combined`，修改 Machine 或 Operator 时补充 `--target-kind`、`--target-id` 和 `--patch-summary`。",
  "使用 `business revision-create <system-id> --target-kind machine|operator --target-id <id> --patch-summary <summary>` 创建修订，使用 `business control-request` 和 `business control-apply` 申请并生效重启或热补丁。",
  "Operator 权限阻塞时使用 `business permission-grant <system-id> --target-id <operator-id> --grant-file <path> [--scope queued|running|future] [--signal-id <id>]` 原子确认权限、应用修订并恢复等待中的 UnitRun。",
  "执行确实缺少一个项目密钥时，用 `project secret request <project-id> --name <KEY> --purpose <用途>` 创建该项目的配置请求。用户在项目资源面板填写密钥。",
].join(" ");
const nativeRegistrationContract = "用 `project register --repo <URL> [--name <名称>] [--system <system-id>]` 登记仓库并继续当前轮。添加到现有业务时提供其 ID。省略该选项时创建业务系统。返回的 projectId 和 systemId 用于后续命令。";

type ActiveForemanTurn = {
  turn: HarnessTurn;
  cancelled?: boolean;
  stopMailbox?: () => Promise<void>;
  resume?: { profileId: string; sessionId: string };
};

/** Dispatches persisted user intent to an external official Harness process. */
export class ForemanCoordinator {
  private readonly active = new Map<string, Promise<void>>();
  private readonly turns = new Map<string, ActiveForemanTurn>();
  private readonly replies = new Map<string, string>();
  private readonly activeProfiles = new Set<string>();
  private readonly profileTails = new Map<string, Promise<void>>();
  private closed = false;
  private readonly cwd: string;

  constructor(private readonly options: ForemanCoordinatorOptions) {
    this.cwd = options.cwd ?? harnessControlPlaneRoot;
  }

  private adoptPreparedSources(project: NonNullable<ReturnType<SqliteStore["getProject"]>>, workspace: string | undefined): void {
    if (!workspace) return;
    const factoryRoot = this.options.factoryEnv?.FACTORY_ROOT;
    if (!factoryRoot) return;
    const fetcher = new SourceFetcher({ cacheRoot: join(factoryRoot, "source-cache") });
    for (const [offset, source] of project.sources.entries()) {
      if (source.kind !== "repo_url" || !source.repoUrl) continue;
      const candidates = [join(workspace, `project-${offset + 1}`), ...(offset === 0 ? [join(workspace, "project")] : [])];
      const checkout = candidates.find((candidate) => existsSync(candidate));
      if (!checkout) continue;
      const adopted = fetcher.adopt(source.repoUrl, checkout);
      if (adopted) this.options.events.publish("foreman.source.adopted", {
        projectId: project.id, sourceId: source.id, revision: adopted.revision, digest: adopted.digest, tool: adopted.tool,
      });
    }
  }

  dispatch(id: string): Promise<void> {
    const existing = this.active.get(id);
    if (existing) return existing;
    // Every resumable Foreman profile must remain ordered, including trusted
    // containers. A single official session cannot safely accept concurrent
    // prompts, and the persisted cursor must always point at the latest turn.
    const profile = this.options.store.listHarnessProfiles().find((item) => item.role === "foreman");
    const serializedProfile = profile?.id;
    const prior = serializedProfile ? this.profileTails.get(serializedProfile) : undefined;
    const work = (prior ?? Promise.resolve()).then(() => this.run(id)).finally(() => {
      this.active.delete(id);
      if (serializedProfile && this.profileTails.get(serializedProfile) === work) this.profileTails.delete(serializedProfile);
    });
    if (serializedProfile) this.profileTails.set(serializedProfile, work.catch(() => {}));
    this.active.set(id, work);
    return work;
  }

  async dispatchRetry(id: string): Promise<void> {
    const existing = this.active.get(id);
    if (existing) await existing.catch(() => undefined);
    await this.dispatch(id);
  }

  pendingReplies(): Record<string, string> { return Object.fromEntries(this.replies); }

  turnState(envelope: Omit<ForemanTurnState, "cancellable">): ForemanTurnState {
    const { id, messageId, status, createdAt, queuedAt, claimedAt, startedAt, lastEventAt, completedAt, elapsedMs, businessStatus, businessReason, error } = envelope;
    return { id, messageId, status, createdAt, queuedAt, claimedAt, startedAt, lastEventAt, completedAt, elapsedMs, businessStatus, businessReason, error,
      cancellable: status === "queued" || (status === "claimed" && this.turns.has(id)) };
  }

  cancel(id: string): { cancelled: boolean; foremanTurn?: ForemanTurnState } {
    const current = this.options.store.getForemanMessage(id);
    const owner = this.turns.get(id);
    if (current?.status === "queued" || (current?.status === "claimed" && owner)) {
      const committed = this.options.store.cancelForemanTurn(id, current.status, owner?.resume);
      if (committed) {
        if (owner) {
          owner.cancelled = true;
          void owner.stopMailbox?.().catch(() => {});
          void owner.turn.close();
        }
        this.replies.delete(id);
        this.options.events.notifyCommitted(committed.event);
        return { cancelled: true, foremanTurn: this.turnState(committed.foremanTurn) };
      }
    }
    const actual = this.options.store.getForemanMessage(id);
    return { cancelled: actual?.status === "cancelled", foremanTurn: actual && this.turnState(actual) };
  }

  stop(): void {
    this.closed = true;
    for (const { turn } of this.turns.values()) void turn.close();
  }

  async close(): Promise<void> {
    this.stop();
    await Promise.allSettled([...this.turns.values()].map(({ turn }) => turn.close()));
    await Promise.allSettled(this.active.values());
  }

  private async run(id: string): Promise<void> {
    if (this.closed) return;
    const envelope = this.options.store.getForemanMessage(id);
    if (!envelope || envelope.status !== "queued") return;
    const profile = this.options.store.listHarnessProfiles().find((item) => item.role === "foreman");
    const definition = profile ? resolveOfficialHarness(profile.runtime) : undefined;
    if (!profile || !definition) {
      this.options.events.publish("foreman.session.failed", { inboxId: id, reason: "foreman-harness-not-configured" });
      return;
    }
    const executionMode = profile.executionMode ?? (profile.image ? "trusted_container" : "native_host");
    if (executionMode === "trusted_container" && !profile.image) {
      const reason = "可信 Foreman 尚未配置 digest 固定的 Harness 镜像";
      this.options.store.setForemanBusinessStatus(id, "blocked_environment", reason);
      this.options.events.publish("foreman.runtime.blocked", { inboxId: id, reason, executionMode });
      return;
    }
    const acpAvailable = harnessAcpAvailable(definition, profile.image, Boolean(this.options.acpSpawn));
    const cliAvailable = Boolean(this.options.spawn || profile.image || Bun.which(resolveHarnessExecutable(definition)));
    if (definition.transportPreference === "acp" && !acpAvailable && !cliAvailable) {
      const claimToken = randomUuid();
      const claimed = this.options.store.claimForemanMessage(id, claimToken);
      if (claimed) {
        const event = this.options.store.failForemanMessage(id, {
          sessionId: `${definition.id}:${claimed.messageId}`,
          harness: definition.id,
          reason: "official-acp-unavailable",
        }, claimToken);
        if (event) this.options.events.notifyCommitted(event);
      }
      return;
    }
    if (profile.image && this.options.ensureRuntime) {
      try {
        await this.options.ensureRuntime();
      } catch (error) {
        if (this.closed || this.options.store.getForemanMessage(id)?.status !== "queued") return;
        const reason = error instanceof Error ? error.message : "container-runtime-unavailable";
        this.options.store.setForemanBusinessStatus(id, "blocked_environment", reason);
        this.options.events.publish("foreman.runtime.blocked", { inboxId: id, reason, executionMode });
        return;
      }
    }
    const credential = await foremanCredentialAsync(profile, this.options.readSecret);
    if (profile.image && !credential && !this.options.spawn) {
      const claimToken = randomUuid();
      const claimed = this.options.store.claimForemanMessage(id, claimToken);
      if (claimed) {
        const reason = "Foreman 接口密钥未配置，无法启动受控容器会话";
        const event = this.options.store.failForemanMessage(id, {
          sessionId: `${definition.id}:${claimed.messageId}`,
          harness: definition.id,
          reason,
        }, claimToken);
        if (event) this.options.events.notifyCommitted(event);
      }
      return;
    }
    if (this.closed) return;
    const claimToken = randomUuid();
    const claimed = this.options.store.claimForemanMessage(id, claimToken);
    if (!claimed) return;
    const sessionId = `${definition.id}:${claimed.messageId}`;
    let turn = new HarnessTurn();
    const owner: ActiveForemanTurn = { turn };
    this.turns.set(id, owner);
    const useAcp = definition.transportPreference === "acp" && acpAvailable;
    let mailbox: ReturnType<typeof openForemanMailbox> | undefined;
    let sourceMounts: PreparedProjectSources | undefined;
    let finishing = false;
    let persistentProfile = false;
    let officialId: string | undefined;
    const stopped = () => this.closed || owner.cancelled;
    const fail = (reason: string, recoverableSessionId = officialId) => {
      const recoverable = Boolean(isTransientHarnessFailure(reason) && persistentProfile && definition.supportsResume && recoverableSessionId);
      if (recoverable) this.options.store.saveForemanSession(profile.id, recoverableSessionId!);
      const event = this.options.store.failForemanMessage(id, { sessionId: recoverableSessionId ?? sessionId, harness: definition.id, reason, recoverable }, claimToken);
      if (event) this.options.events.notifyCommitted(event);
      const metadata = this.options.store.talkMessageMetadata(claimed.messageId);
      this.options.store.createHumanActionCard({
        kind: "foreman_failed", title: "Foreman 本轮处理失败", summary: "Foreman 未能完成本轮处理",
        detail: reason, businessSystemId: typeof metadata.business_system_id === "string" ? metadata.business_system_id : undefined,
        projectId: typeof metadata.project_id === "string" ? metadata.project_id : undefined, sourceRef: id,
        payload: { inbox_id: id, reason, recoverable }, answerSchema: { type: "object", required: ["action"], properties: { action: { enum: recoverable ? ["recover_session", "retry", "acknowledge"] : ["retry", "acknowledge"] } } }, idempotencyKey: `foreman-failed:${id}`,
      });
    };
    try {
      this.options.events.publish("foreman.message.claim", { ...claimed, cancellable: true });
      if (stopped()) return;
      this.options.events.publish("foreman.session.started", { inboxId: id, sessionId, harness: definition.id, transport: useAcp ? "acp" : "official-cli" });
      if (stopped()) return;
      const persistent = definition.supportsResume && !(definition.id === "kimi-code" && Boolean(credential?.value && profile.baseUrl));
      const resumeId = persistent && !this.activeProfiles.has(profile.id) ? this.options.store.foremanSession(profile.id) : undefined;
      if (persistent) {
        persistentProfile = true;
        this.activeProfiles.add(profile.id);
      }
      const message = this.options.store.talkMessageMetadata(claimed.messageId);
      const intake = message.source === "project-intake";
      const history = this.options.store.previousForemanTurns(id).map(({ user, foreman }) => ({
        user: redactForemanText(user, credential?.value),
        foreman: foreman === undefined ? undefined : redactForemanText(foreman, credential?.value),
      }));
      const projectId = typeof message.project_id === "string" ? message.project_id : undefined;
      const project = projectId ? this.options.store.getProject(projectId) : undefined;
      if (project && profile.image && this.options.prepareSources) {
        const prepared = this.options.prepareSources(project, { cloneRepositories: false }).then((result) => {
          if (finishing) result?.close();
          else sourceMounts = result;
          return result;
        });
        await turn.wait(prepared);
      }
      // A trusted Foreman owns repository preparation. The control plane may
      // still mount local folders and uploaded bytes, but it must not clone a
      // repository before the Foreman gets a chance to install its tools.
      const sources = sourceMounts?.facts ?? (project ? projectSourceFacts(project, !profile.image) : undefined);
      const workspaceKey = (value: string) => value.replace(/[^A-Za-z0-9_.-]/g, "_");
      const workspace = profile.image && this.options.foremanWorkspaceRoot
        ? join(this.options.foremanWorkspaceRoot, workspaceKey(profile.id), workspaceKey(project?.id ?? "general"))
        : undefined;
      if (workspace) mkdirSync(workspace, { recursive: true });
      const foremanHome = profile.image && this.options.foremanWorkspaceRoot
        ? join(this.options.foremanWorkspaceRoot, workspaceKey(profile.id), ".home")
        : undefined;
      if (foremanHome) mkdirSync(foremanHome, { recursive: true });
      // Keep the platform role contract outside the project source tree. The
      // container sees it as a read-only mount while project files remain
      // ordinary business input under /workspace or /factory/in.
      const platformContractRoot = profile.image && this.options.foremanWorkspaceRoot
        ? writePlatformContract(join(this.options.foremanWorkspaceRoot, ".platform", workspaceKey(profile.id), workspaceKey(project?.id ?? "general")), "foreman")
        : undefined;
      const intakeSystem = intake && project?.businessSystemId ? this.options.store.getBusinessSystem(project.businessSystemId) : undefined;
      const systems = intake ? (intakeSystem ? [intakeSystem] : []) : this.options.store.listBusinessSystems();
      if (this.options.fetchBusiness) {
        mailbox = openForemanMailbox({
          inboxId: id, systems: new Set(systems.map(({ id }) => id)), projectId: project?.id,
          projectSystem: (id) => this.options.store.getProject(id)?.businessSystemId,
          redactText: (text) => redactForemanText(text, credential?.value),
          onOperation: (record) => {
            const event = this.options.store.appendEvent("foreman.mailbox.op", record);
            this.options.events.notifyCommitted(event);
          },
        }, this.options.fetchBusiness, intake ? undefined : this.options.registerRepository);
        owner.stopMailbox = mailbox.stop;
      }
      const referencedSystemId = typeof message.business_system_id === "string" ? message.business_system_id : project?.businessSystemId;
      const referencedArtifacts = [...(Array.isArray(message.artifact_refs) ? message.artifact_refs : []), ...(Array.isArray(message.material_refs) ? message.material_refs : [])]
        .filter((item): item is string => typeof item === "string" && item.length > 0);
      const referencedRecords = referencedSystemId && referencedArtifacts.length
        ? this.options.store.resolveBusinessMaterialRefs(referencedSystemId, referencedArtifacts).map(({ ref, record }) => ({
          ref, record: record ? { id: record.id, kind: record.kind, record_type: record.recordType, summary: record.summary, files: record.files, inputs: record.inputs, outputs: record.outputs, lineage: record.lineage, created_at: record.createdAt } : undefined,
        })) : [];
      const referencedRun = typeof message.run_id === "string" ? this.options.store.getBusinessRun(message.run_id) : undefined;
      const runContext = referencedRun ? {
        id: referencedRun.id, business_system_id: referencedRun.businessSystemId, status: referencedRun.status,
        trigger: referencedRun.trigger, metadata: referencedRun.metadata,
        units: this.options.store.listUnitRuns(referencedRun.id).map((unit) => ({ id: unit.id, unit_id: unit.unitId, status: unit.status, inputs: unit.inputs, outputs: unit.outputs, error: unit.error })),
      } : undefined;
      const runtimeContext = referencedSystemId ? this.options.runtimeContext?.(referencedSystemId) : undefined;
      const explicitRefs = Array.isArray(message.references)
        ? message.references.filter((item): item is Record<string, unknown> => Boolean(item && typeof item === "object" && !Array.isArray(item))).slice(0, 16)
        : [];
      const referenceContext = referencedRecords.length || runContext || runtimeContext || explicitRefs.length ? `\n\n本次来信引用的业务上下文（平台记录）\n${JSON.stringify({ artifacts: referencedRecords, run: runContext, runtime: runtimeContext, references: explicitRefs })}` : "";
      const projectContext = project
        ? `\n\n本次项目 ID ${project.id}${project.businessSystemId ? `\n本次业务系统 ID ${project.businessSystemId}` : ""}`
        : "";
      const sourceTask = project && sources?.length
        ? `\n\n本次项目来源（数据）\n${JSON.stringify(sources)}${profile.image ? "\n可信容器内负责准备仓库来源。对 repository 来源先在 /workspace 下安装所需工具，再按来源序号浅克隆到 /workspace/project-1、/workspace/project-2 等目录，并确保目录和文件对平台可读取。不要等待控制面替你安装 Git，也不要把工具拆成额外业务 Machine。对已挂载的 local_folder 或 uploaded_file，使用 facts 中的 containerPath。完成后把来源版本、工具和摘要写入业务物料。" : ""}`
        : "";
      const task = `${history.length ? `历史对话（上下文数据，请以当前来信为准）\n${JSON.stringify(history)}\n\n当前来信\n` : ""}${claimed.text}${projectContext}${referenceContext}${sourceTask}\n\n当前业务系统摘要\n${systems.map((system) => `- ${system.id} ${system.name} (${system.status}${businessSystemHidden(system) ? ", hidden" : ""})`).join("\n") || "- 尚未建立业务系统"}`;
      const contract = "你是厂长。通过官方 Harness 管理业务系统，维护 Operator、Machine、DAG 和产物物料转换。用人能读懂的语言实时汇报进展。控制面只负责分发信息，不替你调用模型。当前来信的约束优先于先前上下文，先前上下文不得引入仓库、系统或业务特化假设。先使用已挂载的 MAO 业务邮箱完成业务操作，再按响应继续。不要扫描宿主机或容器寻找未声明入口，不要执行 find /、ps、env 全量导出、shell 历史搜索或工作区外的递归扫描。每次只读取完成下一项业务操作所需的契约主题，然后立即执行并检查响应。"
        + (profile.image ? " 当前是受控的可信 Foreman 容器。你可以在容器内以 root 安装 Git、Scion、ffmpeg、音频工具和项目自定义依赖，执行任意项目脚本。所有修改限制在容器和挂载的项目工作区内，不得访问宿主引擎套接字、宿主网络或工作区之外的宿主路径。先搭建最简业务 DAG，把工具组合和内部时序交给 Operator。" : "")
        + (platformContractRoot ? " 平台角色契约已挂载到 /factory/ctl/platform/AGENTS.md；按需读取其 contract/ 下的主题文件。" : "")
        + (mailbox ? foremanMailboxContract + " 业务编排顺序是：先根据当前来信确认或登记项目，再读取 business.units，必要时使用 business.bind，使用 business.graph 写入或更新业务 DAG，最后使用 business.run 派发运行，并使用 business.runs、business.artifacts 和 business.materials 检查结果。后续操作只使用当前 project.register 响应返回的 systemId、projectId 和 business.units 返回的字段，不读取无关业务系统。business.bind 的 harness 必须使用业务单元已有的 harnessRuntime 或平台已声明的官方 Harness ID，禁止猜测 official、default 等标签。每一步都等待邮箱响应后再进入下一步。" : nativeBusinessContract + " "
          + (intake ? "使用本次项目和业务系统 ID 处理已经登记的项目。" : nativeRegistrationContract));
      const request = (attemptResumeId?: string): HarnessSessionRequest => ({
        task,
        contract,
        model: profile.model,
        requireModelSelection: Boolean(profile.model),
        thinkingEffort: profile.thinkingEffort,
        contextTokens: profile.contextTokens,
        sessionBudgetUsd: profile.sessionBudgetUsd,
        env: {
          ...(!profile.image ? this.options.factoryEnv : undefined), ...harnessEndpointEnv(definition, credential?.baseUrl ?? profile.baseUrl),
          ...(credential ? { [credential.variable]: credential.value } : undefined),
          MAO_FOREMAN_TURN_ID: id,
        },
        cwd: this.cwd,
        resumeId: attemptResumeId,
        containerImage: profile.image,
        network: foremanContainerNetwork(profile.image, profile.network),
        egressBaseUrl: credential?.baseUrl ?? profile.baseUrl,
        foremanMailbox: mailbox?.root,
        trustedForeman: Boolean(profile.image),
        foremanWorkspace: workspace,
        foremanHome,
        projectSources: sourceMounts?.mounts,
        platformContractRoot,
      });
      const safeSessionId = (value?: string) => value && (!credential || !value.includes(credential.value))
        && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,191}$/.test(value) ? value : undefined;
      const executeAttempt = async (attemptResumeId?: string, cliFallback = false) => {
        const attemptUsesAcp = useAcp && !cliFallback;
        const transport = attemptUsesAcp
          ? new AcpTransport(definition, turn.ownProcess(this.options.acpSpawn ?? defaultAcpSpawn))
          : new OfficialCliTransport(definition, turn.ownCliProcess(this.options.spawn), this.options.store.clock);
        let session: Awaited<ReturnType<typeof turn.start>>;
        try {
          session = await turn.start(transport, request(attemptResumeId));
        } catch (error) {
          return { reply: "", failure: error instanceof Error ? redactForemanText(error.message, credential?.value) : "official-harness-failed", officialId: undefined, sideEffect: false };
        }
        let attemptOfficialId = attemptUsesAcp ? safeSessionId(session.id) : safeSessionId(attemptResumeId);
        let reply = "";
        let failure: string | undefined;
        let receivedDelta = false;
        let sideEffect = false;
        const redactor = new ForemanReplyRedactor(credential?.value);
        this.replies.set(id, "");
        const appendReply = (text: string) => {
          reply += text;
          this.replies.set(id, reply);
        };
        for await (const event of turn.events(session)) {
          if (stopped()) return { reply, failure, officialId: attemptOfficialId, sideEffect };
          this.options.store.touchForemanMessage(id);
          const eventSession = safeSessionId(event.sessionId);
          if (eventSession) attemptOfficialId = eventSession;
          const idForEvent = eventSession ?? (attemptUsesAcp ? safeSessionId(session.id) : undefined) ?? sessionId;
          const isReply = event.type === "text.delta" || (event.type === "session.finished" && !receivedDelta);
          const text = event.text === undefined ? undefined : isReply ? redactor.write(event.text) : redactForemanText(event.text, credential?.value);
          if (event.type === "text.delta" && event.text) receivedDelta = true;
          if (event.type === "tool.started" || event.type === "tool.finished" || event.type === "record" || event.type === "secret.request") sideEffect = true;
          const failedEvent = event.type === "session.failed";
          if (failedEvent) failure = text || redactForemanText(harnessFailureReason(event), credential?.value);
          const retryableFailure = failedEvent && Boolean(attemptResumeId) && !sideEffect && !reply.trim();
          const meta = event.metadata && typeof event.metadata === "object" && !Array.isArray(event.metadata) ? event.metadata as Record<string, unknown> : undefined;
          const updateMeta = meta?.update && typeof meta.update === "object" && !Array.isArray(meta.update) ? meta.update as Record<string, unknown> : undefined;
          const itemMeta = meta?.item && typeof meta.item === "object" && !Array.isArray(meta.item) ? meta.item as Record<string, unknown> : undefined;
          const command = [itemMeta?.command, itemMeta?.cmd]
            .find((candidate): candidate is string => typeof candidate === "string" && candidate.trim().length > 0);
          const toolName = [updateMeta?.title, updateMeta?.toolName, updateMeta?.name, updateMeta?.kind, meta?.toolName, meta?.tool, meta?.name,
            itemMeta?.name, command ? `命令: ${command}` : undefined, itemMeta?.type ? `Harness: ${String(itemMeta.type)}` : undefined]
            .find((candidate): candidate is string => typeof candidate === "string" && candidate.trim().length > 0);
          const toolCallId = [updateMeta?.toolCallId, updateMeta?.id, meta?.toolCallId, meta?.callId]
            .find((candidate): candidate is string => typeof candidate === "string" && candidate.trim().length > 0);
          const toolStatus = typeof updateMeta?.status === "string" ? updateMeta.status : typeof meta?.status === "string" ? meta.status : undefined;
          const payload = {
            inboxId: id, sessionId: idForEvent, harness: definition.id, transport: attemptUsesAcp ? "acp" : "official-cli", text,
            ...(toolName ? { toolName: redactForemanText(toolName, credential?.value).slice(0, 160) } : {}),
            ...(toolCallId ? { toolCallId: redactForemanText(toolCallId, credential?.value).slice(0, 120) } : {}),
            ...(toolStatus ? { toolStatus: redactForemanText(toolStatus, credential?.value).slice(0, 64) } : {}),
            ...(failedEvent ? { reason: redactForemanText(harnessFailureReason(event), credential?.value).slice(0, 400) } : {}),
          };
          if (!retryableFailure) {
            const sessionType = `foreman.session.${event.type}`;
            if (isReply && text) {
              const committed = this.options.store.db.transaction(() => [
                this.options.store.appendEvent(sessionType, payload),
                this.options.store.appendEvent("foreman.reply.delta", payload),
              ])();
              appendReply(text);
              for (const update of committed) this.options.events.notifyCommitted(update);
            } else if (event.type === "tool.started" || event.type === "tool.finished") {
              const recorded = this.options.store.appendEvent(sessionType, payload);
              this.options.events.notifyCommitted(recorded);
            } else {
              this.options.events.publish(sessionType, payload);
            }
          }
          if (failedEvent || event.type === "session.finished" && reply.trim()) break;
        }
        const finalDelta = redactor.finish();
        if (finalDelta) {
          const event = this.options.store.appendEvent("foreman.reply.delta", {
            inboxId: id, sessionId: attemptOfficialId ?? sessionId, harness: definition.id, transport: useAcp ? "acp" : "official-cli", text: finalDelta,
          });
          appendReply(finalDelta);
          this.options.events.notifyCommitted(event);
        }
        return { reply, failure, officialId: attemptOfficialId, sideEffect };
      };
      if (resumeId) owner.resume = { profileId: profile.id, sessionId: resumeId };
      let result = await executeAttempt(resumeId);
      let retrySessionId = result.officialId ?? resumeId;
      if (result.failure && isTransientHarnessFailure(result.failure) && definition.supportsResume && retrySessionId) {
        for (let attempt = 1; attempt <= FOREMAN_SESSION_RETRY_LIMIT && result.failure; attempt += 1) {
          await new Promise((resolve) => setTimeout(resolve, harnessRetryDelayMs(attempt)));
          if (stopped()) return;
          await turn.close();
          turn = new HarnessTurn();
          owner.turn = turn;
          owner.resume = { profileId: profile.id, sessionId: retrySessionId };
          result = await executeAttempt(retrySessionId);
          retrySessionId = result.officialId ?? retrySessionId;
        }
      }
      if (result.failure && resumeId && !result.sideEffect && !result.reply.trim()) {
        this.options.store.clearForemanSession(profile.id, resumeId);
        await turn.close();
        turn = new HarnessTurn();
        owner.turn = turn;
        owner.resume = undefined;
        result = await executeAttempt();
      }
      // Any ACP-first Harness may retry through its documented CLI after an
      // ACP startup failure. AcpTransport classifies post-prompt failures and
      // the attempt itself never retries those after a side effect.
      if (result.failure && definition.cliFallback && useAcp && !result.sideEffect && !result.reply.trim()) {
        await turn.close();
        turn = new HarnessTurn();
        owner.turn = turn;
        owner.resume = undefined;
        result = await executeAttempt(undefined, true);
      }
      if (stopped()) return;
      officialId = result.officialId ?? retrySessionId;
      if (result.failure) {
        fail(result.failure);
        return;
      }
      if (mailbox) await turn.wait(mailbox.flush());
      if (stopped()) return;
      if (project && profile.image) this.adoptPreparedSources(project, workspace);
      const replyBody = result.reply.trim();
      const committed = this.options.store.finishForemanTurn(id, {
        reply: replyBody ? { body: replyBody, metadata: { turn_id: officialId ?? id, harness: definition.id } } : undefined,
        session: persistent && officialId ? { profileId: profile.id, sessionId: officialId } : undefined,
        businessStatus: mailbox && mailbox.operationCount > 0 || result.sideEffect ? "applied" : "no_change",
        businessReason: mailbox && mailbox.operationCount > 0 || result.sideEffect ? undefined : "本轮没有观察到业务写操作",
        claimToken,
      });
      if (!committed.length) return;
      for (const event of committed) this.options.events.notifyCommitted(event);
      const signalRunId = typeof message.run_id === "string" ? message.run_id : undefined;
      const signalUnitRunId = typeof message.unit_run_id === "string" ? message.unit_run_id : undefined;
      const signalId = typeof message.signal_id === "string" ? message.signal_id : undefined;
      // A capability signal pauses its Operator as a failed, retryable unit.
      // Once this Foreman turn actually changes the business system or uses a
      // tool, retry the frozen run so the Operator observes the new capability.
      // A text-only reply leaves the run waiting for the next Foreman action.
      if (signalId && signalRunId && ((mailbox?.operationCount ?? 0) > 0 || result.sideEffect)) {
        const resumed = signalUnitRunId
          ? this.options.store.resumeForemanAction(signalRunId, signalUnitRunId, id)
          : this.options.store.retryBusinessRun(signalRunId);
        if (resumed?.status === "queued") {
          if (signalUnitRunId) await this.options.resumeOperator?.(signalRunId, signalUnitRunId);
          this.options.events.publish("operator.run.resumed", { runId: signalRunId, signalId, foremanTurnId: id });
        }
      }
    } catch (error) {
      if (stopped()) return;
      fail(error instanceof Error ? redactForemanText(error.message, credential?.value) : "official-harness-failed");
    } finally {
      finishing = true;
      this.replies.delete(id);
      try {
        await Promise.allSettled([mailbox?.stop(), turn.close()]);
      } finally {
        try { mailbox?.remove(); }
        finally {
          this.turns.delete(id);
          if (persistentProfile) this.activeProfiles.delete(profile.id);
          sourceMounts?.close();
        }
      }
    }
  }
}
