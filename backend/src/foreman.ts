import { externalGrant } from "./a2a-directory";
import { foremanNotice } from "./foreman-resource-reply";
import { renderPrompt } from "./prompt-library";
import { composeForemanTask, foremanContract } from "./prompt-composition";
import { conversationId, conversationProfile, foremanDirectories, runInConversationOrder } from "./foreman-sessions";
import { arbitrationMailbox, type ArbitrationLedger } from "./foreman-arbitration";
import { dispatchRemoteConversation, type RemoteHarnessOptions } from "./remote-harness";
import type { A2AClient } from "./a2a-client";
import type { EventBus } from "./event-bus";
import type { SqliteStore } from "./db";
import { businessSystemHidden, type ForemanEnvelope, type ForemanTurnState, type HarnessProfile } from "./models";
import { ForemanSources } from "./foreman-sources";
import type { BlobProvider } from "./providers";
import { adoptForemanCheckouts, verifyForemanProjectSources, type PrepareProjectSources } from "./project-source-mounts";
import { requirementsOnlySourceReady } from "./project-sources";
import { currentProjectSourceWait } from "./foreman-action-retry";
import { operatorResourceTurn } from "./operator-resource-proof";
import { readFaultRepair } from "./operator-run-rebuild";
import { foremanOperatorInstructions } from "./foreman-operator-instructions";
import { configurationFaultTargets, foremanPermissionSignalQuery, foremanQuestionFromSignal, openForemanMailbox, type ForemanPermissionSignal, type ForemanQuestion, type ForemanResearchGateway } from "./foreman-mailbox";
import { foremanDiagnosticQueries, foremanPermissionMode, foremanTurnDiagnostics, harnessForemanToolReceipt } from "./foreman-tool-diagnostics";
import { foremanTraceCapture, privateA2ATool } from "./foreman-trace-detail";
import type { MachineDevelopment } from "./machine-development";
import type { CaptureProjectSource, CheckoutAuthoredProject, PublishAuthoredProject, RegisterAuthoredProject, RegisterRepository } from "./project-registration";
import { AcpTransport, acpSpawnForRoot, type AcpSpawn } from "./acp";
import { OfficialCliTransport, foremanContainerNetwork, useAcpProcess, harnessControlPlaneRoot, harnessEndpointEnv, harnessFailureReason, harnessEventOfficialFailure, harnessEventTransportFailure, resolveOfficialHarness, type HarnessSessionRequest, type OfficialSpawn } from "./harness";
import { HarnessTurn } from "./harness-turn";
import { ForemanReplyRedactor, foremanCredentialAsync, redactForemanText } from "./foreman-credentials";
import { writePlatformContract } from "./platform-contract";
import { randomUuid } from "./legacy/foundation";
import { getActivePlatformSettings } from "./platform-settings";
import { foremanConstitutionPrompt, promptText } from "./prompt-catalog";
import { constitutionDraftKey } from "./constitution-governance";
import { foremanActionContext } from "./foreman-action-context";
import { foremanFaultEvidence } from "./run-work-log";
import { readBusinessArchitecture, validateBusinessArchitecture } from "./production-architecture";
import { ForemanPlanTurn, foremanNativeModeKey } from "./foreman-plan-turn";
import { foremanResultRun } from "./foreman-cancelled";
import { foremanDecisionContext, foremanPlanScope } from "./foreman-plans";
import { ForemanExperience } from "./foreman-experience";
import type { MachineWebPlatform } from "./machine-web-platform";

function redactForemanValue(value: unknown, credential?: string): unknown {
  if (typeof value === "string") return redactForemanText(value, credential);
  if (Array.isArray(value)) return value.map((item) => redactForemanValue(item, credential));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, redactForemanValue(item, credential)]));
  return value;
}

export interface ForemanCoordinatorOptions extends RemoteHarnessOptions {
  arbitrationLedger?: ArbitrationLedger;
  store: SqliteStore;
  machineDevelopment?: MachineDevelopment;
  machineGateway?: Pick<MachineWebPlatform, "settings" | "configure">;
  events: EventBus;
  cwd?: string;
  spawn?: OfficialSpawn;
  acpSpawn?: AcpSpawn;
  ensureRuntime?: () => Promise<void>;
  prepareHarnessImage?: (profile: HarnessProfile) => Promise<HarnessProfile | undefined>;
  factoryEnv?: Record<string, string>;
  readSecret?: (ref: string) => Promise<string | undefined>;
  fetchBusiness?: (request: Request) => Promise<Response>;
  registerRepository?: RegisterRepository;
  captureProjectSource?: (workspace: string, directory: string, container: boolean, repoUrl?: string) => ReturnType<CaptureProjectSource>;
  checkoutAuthoredProject?: (workspace: string, container: boolean, ...input: Parameters<CheckoutAuthoredProject>) => ReturnType<CheckoutAuthoredProject>;
  registerAuthoredProject?: RegisterAuthoredProject;
  publishAuthoredProject?: PublishAuthoredProject;
  prepareSources?: PrepareProjectSources;
  projectUploadBlob?: Pick<BlobProvider, "get">;
  /** Persistent writable workspaces for trusted container Foreman sessions. */
  foremanWorkspaceRoot?: string;
  /** Business-level runtime state to include when a talk references a run or artifact. */
  runtimeContext?: (businessSystemId: string) => Record<string, unknown>;
  /** Releases a legacy/script Operator waiting for this Foreman action. */
  resumeOperator?: (runId: string, unitRunId: string) => void | Promise<void>;
  research?: ForemanResearchGateway;
  a2a?: A2AClient;
}

type ActiveForemanTurn = {
  turn: HarnessTurn;
  claimToken: string;
  cancelled?: boolean;
  paused?: boolean;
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

  dispatch(id: string): Promise<void> {
    const existing = this.active.get(id);
    if (existing) return existing;
    // Anonymous turns retain the legacy profile queue. A named conversation
    // has its own persistent ordering fence and dedicated resume cursor.
    const profile = this.options.store.listHarnessProfiles().find((item) => item.role === "foreman");
    const envelope = this.options.store.getForemanMessage(id);
    const session = envelope && conversationId(this.options.store.talkMessageMetadata(envelope.messageId));
    const serializedProfile = session ? "session:" + session : profile && "profile:" + profile.id;
    const prior = serializedProfile ? this.profileTails.get(serializedProfile) : undefined;
    const work = (prior ?? Promise.resolve()).then(() => session
      ? runInConversationOrder(this.options.store.db, session, id, next => this.run(next)) : this.run(id)).finally(() => {
      this.active.delete(id);
      if (serializedProfile && this.profileTails.get(serializedProfile) === tail) this.profileTails.delete(serializedProfile);
    });
    const tail = work.catch(() => {});
    if (serializedProfile) this.profileTails.set(serializedProfile, tail);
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
    const owner = this.turns.get(id);
    return { id, messageId, status, createdAt, queuedAt, claimedAt, startedAt, lastEventAt, completedAt, elapsedMs, businessStatus, businessReason, error,
      ...(envelope.runtimeBlock && { runtimeBlock: envelope.runtimeBlock }),
      cancellable: status === "queued" || (status === "claimed" && Boolean(owner && this.options.store.ownsForemanClaim(id, owner.claimToken))) };
  }

  stopCancelledTurn(id: string) {
    const owner = this.turns.get(id);
    if (owner) {
      owner.cancelled = true;
      void owner.stopMailbox?.().catch(() => {});
      void owner.turn.close();
    }
    this.replies.delete(id);
  }

  cancel(id: string): { cancelled: boolean; foremanTurn?: ForemanTurnState } {
    const current = this.options.store.getForemanMessage(id);
    const owner = this.turns.get(id);
    if (current?.status === "queued" || current?.status === "paused" || (current?.status === "claimed" && owner)) {
      const committed = this.options.store.cancelForemanTurn(id, current.status, owner?.claimToken, owner?.resume);
      if (committed) {
        this.stopCancelledTurn(id);
        this.options.events.notifyCommitted(committed.event);
        return { cancelled: true, foremanTurn: this.turnState(committed.foremanTurn) };
      }
    }
    const actual = this.options.store.getForemanMessage(id);
    return { cancelled: actual?.status === "cancelled", foremanTurn: actual && this.turnState(actual) };
  }

  pause(id: string): { paused: boolean; foremanTurn?: ForemanTurnState } {
    const current = this.options.store.getForemanMessage(id);
    const owner = this.turns.get(id);
    if (current?.status === "queued" || current?.status === "processing" || (current?.status === "claimed" && owner)) {
      const committed = this.options.store.pauseForemanTurn(id, current.status, owner?.claimToken, owner?.resume);
      if (committed) {
        if (owner) {
          owner.paused = true;
          void owner.stopMailbox?.().catch(() => {});
          void owner.turn.close();
        }
        this.replies.delete(id);
        this.options.events.notifyCommitted(committed.event);
        return { paused: true, foremanTurn: this.turnState(committed.foremanTurn) };
      }
    }
    const actual = this.options.store.getForemanMessage(id);
    return { paused: actual?.status === "paused", foremanTurn: actual && this.turnState(actual) };
  }

  resume(id: string): ForemanTurnState | undefined {
    const resumed = this.options.store.resumeForemanTurn(id);
    if (!resumed) return undefined;
    if (resumed.event) this.options.events.notifyCommitted(resumed.event);
    void this.dispatchRetry(id);
    return this.turnState(resumed.foremanTurn);
  }

  append(id: string, body: string, metadata: Record<string, unknown> = {}, attachmentDigest?: string) {
    const current = this.options.store.getForemanMessage(id);
    if (!current || current.status === "cancelled") return undefined;
    if (current.status === "claimed" && this.turns.has(id)) this.pause(id);
    const appended = this.options.store.appendForemanConversation(id, body, metadata, "user", attachmentDigest);
    if (!appended) return undefined;
    for (const event of appended.events) this.options.events.notifyCommitted(event);
    if (appended.envelope.status === "queued") void this.dispatchRetry(id);
    return appended;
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

  private runtimeBlocked(id: string, reason: string, mode: NonNullable<HarnessProfile["executionMode"]>) {
    if (this.closed) return;
    const event = this.options.store.recordForemanRuntimeBlock(id, reason, mode);
    if (event) this.options.events.notifyCommitted(event);
  }

  private async run(id: string): Promise<void> {
    if (this.closed) return;
    const envelope = this.options.store.getForemanMessage(id);
    if (!envelope || envelope.status !== "queued") return;
    const message = this.options.store.talkMessageMetadata(envelope.messageId);
    const configuredProfile = this.options.store.listHarnessProfiles().find((item) => item.role === "foreman");
    const conversation = conversationId(message);
    const external = conversation?.startsWith("a2a-") ? await externalGrant(this.options.store,message) : undefined;
    if (conversation?.startsWith("a2a-") && !external) {
      const token = randomUuid();
      if (this.options.store.claimForemanMessage(id,token)) {
        const event = this.options.store.failForemanMessage(id,{sessionId:conversation,harness:"foreman",reason:"A2A_PEER_DENIED"},token);
        if (event) this.options.events.notifyCommitted(event);
      }
      return;
    }
    if (conversation && configuredProfile && this.options.hasRemoteHarness && await dispatchRemoteConversation({
      store:this.options.store,events:this.options.events,id,session:conversation,runtime:configuredProfile.runtime,
      model:configuredProfile.model,remoteHarness:this.options.remoteHarness,hasRemoteHarness:this.options.hasRemoteHarness,
      stopped:()=>this.closed,register:(turn,claimToken)=>this.turns.set(id,{turn,claimToken}),unregister:()=>this.turns.delete(id),
    })) return;
    const resultNotification = foremanResultRun(message);
    const projectId = typeof message.project_id === "string" ? message.project_id : undefined;
    const project = projectId ? this.options.store.getProject(projectId) : undefined;
    const sourceWait = message.signal_kind === "resource_request" && message.required_resource === "project-source";
    const handlingResourceRequest = message.signal_kind === "resource_request" && !sourceWait
      && typeof message.signal_id === "string" && typeof message.run_id === "string" && typeof message.unit_run_id === "string"
      && Boolean(this.options.store.db.query(operatorResourceTurn).get(id, message.signal_id, message.run_id, message.unit_run_id));
    if (sourceWait && typeof message.run_id === "string" && typeof message.unit_run_id === "string"
      && typeof message.signal_id === "string" && project?.businessSystemId === message.business_system_id
      && requirementsOnlySourceReady(project)
      && this.options.store.db.query(currentProjectSourceWait).get(id, message.signal_id, message.run_id, message.unit_run_id, message.business_system_id, projectId)) {
      const claimToken = randomUuid();
      if (!this.options.store.claimForemanMessage(id, claimToken)) return;
      const committed = this.options.store.finishForemanTurn(id, {
        reply: { body: foremanNotice("source", getActivePlatformSettings().promptLocale), metadata: { source: "platform" } },
        businessStatus: "applied", projectSourceReady: true, claimToken,
      });
      for (const event of committed) this.options.events.notifyCommitted(event);
      if (committed.length && this.options.store.resumeForemanAction(message.run_id, message.unit_run_id, id)) {
        await this.options.resumeOperator?.(message.run_id, message.unit_run_id);
      }
      return;
    }
    const definition = configuredProfile ? resolveOfficialHarness(configuredProfile.runtime) : undefined;
    if (!configuredProfile || !definition) {
      this.options.events.publish("foreman.session.failed", { inboxId: id, reason: "foreman-harness-not-configured" });
      return;
    }
    if (!this.options.spawn && !this.options.acpSpawn && !(getActivePlatformSettings().acp.enabled[definition.id] ?? definition.id === "codex")) {
      const reason = `${definition.displayName} 尚未启用`;
      this.runtimeBlocked(id, reason, configuredProfile.executionMode ?? "trusted_container");
      return;
    }
    const executionMode = configuredProfile.executionMode ?? (configuredProfile.image ? "trusted_container" : "native_host");
    let profile = configuredProfile;
    if (executionMode === "trusted_container") {
      try {
        const prepared = this.options.prepareHarnessImage ? await this.options.prepareHarnessImage(profile) : profile;
        if (!prepared) return;
        if (!prepared.image) throw new Error("正在准备厂长运行环境");
        profile = prepared;
        await this.options.ensureRuntime?.();
      } catch (error) {
        const reason = error instanceof Error ? error.message : "container-runtime-unavailable";
        this.runtimeBlocked(id, reason, executionMode);
        return;
      }
    }
    if (resultNotification && !this.options.fetchBusiness) {
      const claimToken = randomUuid();
      if (this.options.store.claimForemanMessage(id, claimToken)) {
        this.options.store.completeForemanMessage(id, claimToken);
        const completed = this.options.store.getForemanMessage(id);
        if (completed) this.options.events.publish("foreman.message.done", this.turnState(completed));
      }
      return;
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
    const arbitration = conversation?.startsWith("arb-") ? arbitrationMailbox({ inboxId: id, claimToken, sessionId: conversation },
      this.options.arbitrationLedger, this.options.projectUploadBlob) : undefined;
    const cursor = conversationProfile(profile.id, conversation);
    const sessionId = `${definition.id}:${claimed.messageId}`;
    let turn = new HarnessTurn();
    const owner: ActiveForemanTurn = { turn, claimToken };
    this.turns.set(id, owner);
    const useAcp = useAcpProcess(this.options.spawn, this.options.acpSpawn);
    let mailbox: ReturnType<typeof openForemanMailbox> | undefined;
    const sources = new ForemanSources();
    let persistentProfile = false;
    let officialId: string | undefined;
    const stopped = () => this.closed || owner.cancelled || owner.paused || !this.options.store.ownsForemanClaim(id, claimToken);
    const planning = message.foreman_mode === "plan";
    const executingPlan = typeof message.foreman_plan_source === "string";
    const notify = (event: Parameters<EventBus["notifyCommitted"]>[0]) => this.options.events.notifyCommitted(event);
    const plan = new ForemanPlanTurn(turn, this.options.store.clock, {
      get: () => this.options.store.getForemanPlan(id),
      save: (patch) => this.options.store.saveForemanPlan(id, claimToken, patch, notify),
      saveExecutionEntries: (entries) => this.options.store.setForemanPlanExecutionEntries(id, claimToken, entries, notify),
      acceptReview: (version) => this.options.store.acceptForemanPlanReview(id, claimToken, version),
      ownsClaim: () => this.options.store.ownsForemanClaim(id, claimToken),
    }, (value) => redactForemanText(value, credential?.value), planning, executingPlan);
    const fail = (reason: string, recoverableSessionId = officialId) => {
      const recoverable = Boolean(persistentProfile && definition.supportsResume && recoverableSessionId);
      const event = this.options.store.failForemanMessage(id, { sessionId: recoverableSessionId ?? sessionId, harness: definition.id, reason, recoverable }, claimToken);
      if (event && recoverable) this.options.store.saveForemanSession(cursor, recoverableSessionId!, id);
      if (event) this.options.events.notifyCommitted(event);
    };
    // Cover quiet tools and model calls even at the shortest supported claim timeout (30 s).
    const lease = setInterval(() => {
      if (this.closed || owner.cancelled || owner.paused) return;
      try {
        if (this.options.store.touchForemanClaim(id, claimToken)) return;
      } catch {
        // Stop the local worker if we cannot establish that it still owns this turn.
      }
      clearInterval(lease);
      void turn.close();
    }, 10_000);
    try {
      this.options.events.publish("foreman.message.claim", { ...claimed, cancellable: true });
      if (stopped()) return;
      await plan.recover();
      // A plan can be approved and then paused before the original Harness
      // turn finishes. That turn must resume in ordinary execution mode; the
      // persisted plan state remains useful for reply shaping and progress.
      const planMode = planning && !plan.isExecuting;
      this.options.events.publish("foreman.session.started", { inboxId: id, sessionId, harness: definition.id, transport: useAcp ? "acp" : "official-cli" });
      if (stopped()) return;
      const persistent = definition.supportsResume && !(definition.id === "kimi-code" && Boolean(credential?.value && profile.baseUrl));
      const historical = this.options.store.isPreviousForemanSession(id);
      const followUp = envelope.businessReason === "appended";
      const resumeId = persistent && !historical && !this.activeProfiles.has(cursor)
        ? this.options.store.foremanSession(cursor, followUp ? id : undefined) : undefined;
      if (persistent) {
        persistentProfile = true;
        this.activeProfiles.add(cursor);
      }
      const intake = message.source === "project-intake";
      const prior = historical || followUp ? this.options.store.previousInboxReplies(id) : this.options.store.previousForemanTurns(id);
      const history = prior.map(({ user, foreman }) => ({
        user: redactForemanText(user, credential?.value),
        foreman: foreman === undefined ? undefined : redactForemanText(foreman, credential?.value),
      }));
      const locale = getActivePlatformSettings().promptLocale;
      const referencedSystemId = typeof message.business_system_id === "string" ? message.business_system_id : project?.businessSystemId;
      const sourceTask = await turn.wait(sources.prepare(resultNotification ? undefined : project, message.business_system_id,
        Boolean(profile.image), planMode, this.options.prepareSources, locale, credential?.value))
        + (resultNotification ? "" : await turn.wait(sources.prepareUploads(this.options.store.db, this.options.projectUploadBlob,
          { inboxId: id, systemId: referencedSystemId, projectId }, Boolean(profile.image), locale)));
      const { workspace, home: foremanHome, contract: directory, tmp } = foremanDirectories(this.options.foremanWorkspaceRoot,
        profile.id, project?.id, conversation, Boolean(profile.image), Boolean(this.options.captureProjectSource));
      // Keep the platform role contract outside the project source tree. The
      // container sees it as a read-only mount while project files remain
      // ordinary business input under /workspace or /factory/in.
      const platformContractRoot = directory ? writePlatformContract(directory, "foreman", locale) : undefined;
      const scopedSystem = referencedSystemId ? this.options.store.getBusinessSystem(referencedSystemId) : undefined;
      const fault = await foremanFaultEvidence(this.options.store.db, id, referencedSystemId, projectId, message);
      const systems = external ? this.options.store.listBusinessSystems().filter(row => row.id === external.systemId)
        : scopedSystem ? [scopedSystem] : intake || referencedSystemId ? [] : this.options.store.listBusinessSystems();
      const originalQuestion = typeof message.signal_id === "string" && message.signal_kind === "question"
        ? this.options.store.getPendingOperatorQuestion(id, message.signal_id) : undefined;
      const createQuestionCard = (question: ForemanQuestion) => {
        if (question.input === "project_upload" && (resultNotification || !this.options.projectUploadBlob)) throw new Error("FOREMAN_QUESTION_UPLOAD_UNAVAILABLE");
        if (question.signalId && (!plan.canWrite || resultNotification || question.signalId !== message.signal_id)) {
          throw new Error("OPERATOR_QUESTION_UNAVAILABLE");
        }
        const result = this.options.store.pauseForForemanQuestion(id, claimToken, question, referencedSystemId, projectId, owner.resume);
        for (const event of result.events) this.options.events.notifyCommitted(event);
        return { paused: result.paused, answer: result.answer };
      };
      const closeQuestionTurn = () => {
        owner.paused = true;
        this.replies.delete(id);
        void turn.close();
      };
      if (this.options.fetchBusiness) {
        let permissionSignal: ForemanPermissionSignal | null | undefined;
        if (message.signal_kind === "permission_request") {
          permissionSignal = typeof message.signal_id === "string"
            ? this.options.store.db.query<ForemanPermissionSignal>(foremanPermissionSignalQuery).get(id, message.signal_id) ?? null
            : null;
        }
        mailbox = openForemanMailbox({
          arbitration,
          a2a: this.options.a2a,
          externalPeer: external?.peer,
          externalActive: async () => Boolean(await externalGrant(this.options.store,message)),
          graphOwner: {sessionId:conversation,claimToken},
          promptLocale: locale,
          inboxId: id, foremanProfileId: profile.id, systems: new Set(systems.map(({ id }) => id)), projectId, permissionSignal,
          experience: (!referencedSystemId || scopedSystem) && (!projectId || (project && project.businessSystemId === scopedSystem?.id))
            ? new ForemanExperience(this.options.store.db, { systemId: scopedSystem?.id, projectId }, { inboxId: id, claimToken },
              () => this.options.store.clock.now().toISOString(), value => redactForemanText(value, credential?.value)) : undefined,
          configurationTargetIds: configurationFaultTargets(message),
          operatorInstructions: foremanOperatorInstructions(this.options.store, message),
          faultOperatorId: fault?.unitId,
          readOnly: Boolean(resultNotification),
          resultRunId: resultNotification?.id,
          resultDiagnosisSystemId: resultNotification && scopedSystem?.id,
          handlingResourceRequest,
          handlingExecutionFault: message.execution_fault === true,
          faultRepair: () => readFaultRepair(this.options.store, id),
          handlingRunFault: typeof message.signal_id === "string" && Boolean(this.options.store.db.query(
            "SELECT 1 FROM operator_faults WHERE signal_id=?").get(message.signal_id)),
          onConfigurationChecked: (unitId, readiness) => {
            this.options.events.publish("operator.configuration.checked", { inboxId: id, unitId, readiness });
          },
          onQuestion: createQuestionCard,
          onQuestionAccepted: closeQuestionTurn,
          onFaultRetryAccepted: () => { void turn.close(); },
          onQuestionAnswer: originalQuestion && (async (signalId, value) => {
            if (signalId !== originalQuestion.signalId) throw new Error("OPERATOR_QUESTION_STALE");
            const result = this.options.store.answerOperatorQuestion(id, claimToken, signalId, value);
            for (const event of result.events) this.options.events.notifyCommitted(event);
            if (result.resumed) await this.options.resumeOperator?.(result.runId, result.unitRunId);
            return result.answer;
          }),
          projectSystem: (id) => this.options.store.getProject(id)?.businessSystemId,
          redactText: (text) => redactForemanText(text, credential?.value),
          traceRedact: (text) => credential?.value ? text.replaceAll(credential.value, "[REDACTED]") : text,
          traceNow: () => this.options.store.timestamp(),
          canWrite: () => !resultNotification && plan.canWrite,
          ownsClaim: () => !stopped() && this.options.store.ownsForemanClaim(id, claimToken,
            executingPlan ? String(message.foreman_plan_source) : plan.isExecuting ? id : undefined),
          diagnostics: () => {
            if (stopped()) return;
            const args = [envelope.createdAt, id, id];
            const db = this.options.store.db;
            const queries = foremanDiagnosticQueries(db.dialect);
            return foremanTurnDiagnostics([...db.query(queries.mode).all(...args), ...db.query(queries.failures).all(...args)], id);
          },
          captureProjectSource: workspace && this.options.captureProjectSource
            ? (directory, repoUrl) => this.options.captureProjectSource!(workspace, directory, Boolean(profile.image), repoUrl) : undefined,
          checkoutAuthoredProject: workspace && this.options.checkoutAuthoredProject
            ? this.options.checkoutAuthoredProject.bind(undefined, workspace, Boolean(profile.image)) : undefined,
          registerAuthoredProject: this.options.registerAuthoredProject,
          publishAuthoredProject: this.options.publishAuthoredProject,
          machineDevelopment: this.options.machineDevelopment && { service: this.options.machineDevelopment, subjectId: profile.id,
            active: () => !stopped(), workspace: workspace ? { root: workspace, container: Boolean(profile.image) } : undefined },
          machineGateway: this.options.machineGateway && { service: this.options.machineGateway,
            canConfigureSharedPort: !referencedSystemId && !projectId && !intake },
          research: this.options.research,
          onOperation: (record) => {
            const event = this.options.store.appendEvent("foreman.mailbox.op", record);
            this.options.events.notifyCommitted(event);
          },
        }, this.options.fetchBusiness, intake ? undefined : this.options.registerRepository);
        owner.stopMailbox = mailbox.stop;
      }
      const referencedArtifacts = [...(Array.isArray(message.artifact_refs) ? message.artifact_refs : []), ...(Array.isArray(message.material_refs) ? message.material_refs : [])]
        .filter((item): item is string => typeof item === "string" && item.length > 0);
      const referencedRecords = referencedSystemId && referencedArtifacts.length
        ? this.options.store.resolveBusinessMaterialRefs(referencedSystemId, referencedArtifacts).map(({ ref, record }) => ({
          ref, record: record ? { id: record.id, kind: record.kind, record_type: record.recordType, summary: record.summary, files: record.files, inputs: record.inputs, outputs: record.outputs, lineage: record.lineage, created_at: record.createdAt } : undefined,
        })) : [];
      const referencedRun = typeof message.run_id === "string" ? this.options.store.getBusinessRun(message.run_id) : undefined;
      const runContext = referencedRun && referencedRun.businessSystemId === referencedSystemId ? {
        id: referencedRun.id, business_system_id: referencedRun.businessSystemId, status: referencedRun.status,
        trigger: referencedRun.trigger, metadata: referencedRun.metadata,
        units: this.options.store.listUnitRuns(referencedRun.id)
          .filter(unit => !projectId || this.options.store.getBusinessUnit(unit.unitId)?.projectId === projectId)
          .map((unit) => ({ id: unit.id, unit_id: unit.unitId, status: unit.status, inputs: unit.inputs, outputs: unit.outputs, error: unit.error })),
      } : undefined;
      const runtimeContext = referencedSystemId ? this.options.runtimeContext?.(referencedSystemId) : undefined;
      const explicitRefs = Array.isArray(message.references)
        ? message.references.filter((item): item is Record<string, unknown> => Boolean(item && typeof item === "object" && !Array.isArray(item))).slice(0, 16)
        : [];
      const waits = referencedSystemId ? await foremanActionContext(this.options.store.db, {
        systemId: referencedSystemId, projectId, metadata: message, credential: credential?.value,
      }) : [];
      const decisionRows = this.options.store.listForemanDecisions(foremanPlanScope({ business_system_id: referencedSystemId, project_id: projectId }), conversation);
      const decisionState = foremanDecisionContext(decisionRows);
      const architecture = scopedSystem ? readBusinessArchitecture(scopedSystem) : undefined;
      const architectureValidation = architecture ? validateBusinessArchitecture(architecture, this.options.store.listBusinessUnits(architecture.systemId)) : { errors: [], warnings: [] };
      const executionState = referencedRun ? referencedRun.status : (typeof message.business_status === "string" ? message.business_status : "not_started");
      const decisionPrompt = promptText(locale, "foreman.decisionState", {
        confirmedDecisions: JSON.stringify(decisionState.confirmedDecisions), pendingDecisions: JSON.stringify(decisionState.pendingDecisions),
        architectureWarnings: JSON.stringify([...architectureValidation.warnings, ...(architecture ? [] : ["PRODUCTION_ARCHITECTURE_UNDECLARED"]) ]), executionState,
      });
      const referenceContext = referencedRecords.length || runContext || runtimeContext || explicitRefs.length || waits.length
        ? promptText(locale, "foreman.referenceContext", { context: JSON.stringify({ businessSystemId: referencedSystemId, artifacts: referencedRecords, run: runContext, runtime: runtimeContext, references: explicitRefs, waits, fault }) }) : "";
      const projectContext = project
        ? promptText(locale, "foreman.projectContext", { projectId: project.id, systemId: project.businessSystemId ?? "" })
        : "";
      const summary = systems.map((system) => `- ${system.id} ${system.name} (${system.status}${businessSystemHidden(system) ? ", hidden" : ""})`).join("\n") || renderPrompt("foreman.empty", locale);
      const appendToInboxId = typeof message.append_to_inbox_id === "string" ? message.append_to_inbox_id : undefined;
      const appendedSession = appendToInboxId ? this.options.store.getForemanMessage(appendToInboxId) : undefined;
      const currentMessage = message.constitution_draft === true && mailbox && !planMode && !resultNotification
        ? redactForemanText(foremanConstitutionPrompt(locale, id, claimed.text, this.options.store.getPlatformRecord(constitutionDraftKey)?.value), credential?.value)
        : promptText(locale, "foreman.currentMessage", { message: claimed.text });
      const task = composeForemanTask(locale, {
        history, appended: appendedSession ? redactForemanText(appendedSession.text, credential?.value) : undefined,
        current: currentMessage, project: projectContext, reference: referenceContext, summary: arbitration ? undefined : summary,
        source: sourceTask, decision: arbitration || external ? "" : decisionPrompt, question: originalQuestion,
      });
      const contract = foremanContract(locale, {
        mode: resultNotification ? "result" : planMode ? "plan" : "execute",
        mailbox: !!mailbox, mounted: !!platformContractRoot, container: !!profile.image, intake: intake,
        authored: !!(workspace && this.options.captureProjectSource), development: !!this.options.machineDevelopment,
      });
      const priorMode = resumeId ? this.options.store.getPlatformRecord(foremanNativeModeKey(cursor, profile.runtime, resumeId))?.value.mode : undefined;
      const request = (attemptResumeId?: string): HarnessSessionRequest => ({
        task,
        contract, promptLocale: locale,
        model: profile.model,
        requireModelSelection: Boolean(profile.model),
        thinkingEffort: profile.thinkingEffort,
        contextTokens: profile.contextTokens,
        env: {
          ...(!profile.image && !planMode && !arbitration && !external ? this.options.factoryEnv : undefined), ...harnessEndpointEnv(definition, credential?.baseUrl ?? profile.baseUrl),
          ...(credential ? { [credential.variable]: credential.value } : undefined),
          MAO_FOREMAN_TURN_ID: id,
          ...(tmp ? { TMPDIR: tmp, TEMP: tmp, TMP: tmp } : {}),
          ...(workspace ? { MAO_FOREMAN_WORKSPACE: profile.image ? "/workspace" : workspace } : {}),
        },
        cwd: !profile.image && workspace ? workspace : this.cwd,
        resumeId: attemptResumeId,
        continueTruncatedText: !planning && !resultNotification,
        nativeToolPassthrough: !external,
        externalForeman: Boolean(external),
        containerImage: profile.image,
        network: foremanContainerNetwork(profile.image, profile.network),
        egressBaseUrl: credential?.baseUrl ?? profile.baseUrl,
        foremanMailbox: mailbox?.root,
        trustedForeman: Boolean(profile.image),
        foremanManagement: Boolean(mailbox && !planMode && !resultNotification && !arbitration && !external),
        foremanResearch: planMode && Boolean(profile.image),
        ...(planMode ? { foremanMode: "plan" } : {}),
        foremanWorkspace: !resultNotification && profile.image ? workspace : undefined,
        foremanHome,
        projectSources: sources.mounts,
        platformContractRoot,
        ...(useAcp && (planMode || message.foreman_mode === "default" || executingPlan || typeof priorMode === "string") ? {
          foremanMode: planMode ? "plan" : "default",
          foremanPreviousMode: attemptResumeId === resumeId && typeof priorMode === "string" ? priorMode : undefined,
          onForemanPreviousMode: (mode, sessionId) => { this.options.store.setPlatformRecord(foremanNativeModeKey(cursor, profile.runtime, sessionId), { mode }); },
          onForemanPlanReview: async (body) => {
            const lease = setInterval(() => {
              try {
                const updated = this.options.store.db.query("UPDATE foreman_outbox SET claimed_at=? WHERE id=? AND status='claimed' AND claim_token=?")
                  .run(this.options.store.clock.now().toISOString(), id, claimToken);
                if (!updated.changes) void turn.close();
              } catch {
                void turn.close();
              }
            }, 30_000);
            try {
              return await plan.review(body);
            } finally {
              clearInterval(lease);
            }
          },
        } : {}),
      });
      const safeSessionId = (value?: string) => value && (!credential || !value.includes(credential.value))
        && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,191}$/.test(value) ? value : undefined;
      const executeAttempt = async (attemptResumeId?: string) => {
        const attemptUsesAcp = useAcp;
        const transport = attemptUsesAcp
          ? new AcpTransport(definition, turn.ownProcess(this.options.acpSpawn ?? acpSpawnForRoot(this.options.factoryEnv?.FACTORY_ROOT)))
          : new OfficialCliTransport(definition, turn.ownCliProcess(this.options.spawn), this.options.store.clock);
        let session: Awaited<ReturnType<typeof turn.start>>;
        try {
          session = await turn.start(transport, request(attemptResumeId));
        } catch (error) {
          return { reply: "", failure: error instanceof Error ? redactForemanText(error.message, credential?.value) : "official-harness-failed", officialId: undefined, sideEffect: false };
        }
        let attemptOfficialId = attemptUsesAcp ? safeSessionId(session.id) : safeSessionId(attemptResumeId);
        if (attemptOfficialId && persistentProfile) owner.resume = { profileId: cursor, sessionId: attemptOfficialId };
        let reply = "";
        let failure: string | undefined;
        let receivedDelta = false;
        let sideEffect = false;
        const redactor = new ForemanReplyRedactor(credential?.value);
        const captureTrace = foremanTraceCapture(value => credential?.value ? value.replaceAll(credential.value, "[REDACTED]") : value);
        const privateTool = privateA2ATool();
        const toolNames = new Map<string, string>();
        if (!handlingResourceRequest) this.replies.set(id, "");
        const appendReply = (text: string) => {
          reply += text;
          this.replies.set(id, reply);
        };
        for await (const event of turn.events(session)) {
          if (this.closed || owner.cancelled || owner.paused || !this.options.store.touchForemanClaim(id, claimToken, true)) {
            return { reply, failure, officialId: attemptOfficialId, sideEffect };
          }
          const eventSession = safeSessionId(event.sessionId);
          if (eventSession) {
            attemptOfficialId = eventSession;
            if (persistentProfile) owner.resume = { profileId: cursor, sessionId: eventSession };
          }
          if (event.type === "plan.update" && event.plan) {
            await plan.observeUpdate(event.plan);
            continue;
          }
          const idForEvent = eventSession ?? (attemptUsesAcp ? safeSessionId(session.id) : undefined) ?? sessionId;
          const permissionMode = event.type === "record" && !event.raw ? foremanPermissionMode(event.metadata?.foremanPermissionMode) : undefined;
          if (permissionMode) {
            const recorded = this.options.store.appendEvent("foreman.session.permission.mode", { inboxId: id, permissionMode });
            this.options.events.notifyCommitted(recorded);
            continue;
          }
          const privateEvent = privateTool(event);
          if (event.type === "tool.started" || event.type === "tool.finished") {
            const receipt = harnessForemanToolReceipt(event, toolNames);
            const detail = !privateEvent && receipt.diagnosticSource === "harness_tool" ? captureTrace(event) : undefined;
            const recorded = this.options.store.appendEvent(`foreman.session.${event.type}`, {
              inboxId: id, ...receipt, ...(detail && { detail }),
            });
            this.options.events.notifyCommitted(recorded);
            continue;
          }
          if (event.type === "operator.signal") {
            if (external || arbitration || message.execution_fault === true) continue;
            const metadata = event.metadata ?? {};
            const question = foremanQuestionFromSignal({
              ...metadata,
              ...(typeof metadata.summary !== "string" && typeof event.text === "string" ? { summary: event.text } : {}),
            }, true);
            if (question && createQuestionCard(question).paused) {
              closeQuestionTurn();
              break;
            }
          }
          const isReply = event.type === "text.delta" || (event.type === "session.finished" && !receivedDelta);
          const text = event.text === undefined ? undefined : isReply ? redactor.write(event.text) : redactForemanText(event.text, credential?.value);
          if (event.type === "text.delta" && event.text) receivedDelta = true;
          if (event.type === "secret.request" || (event.type === "record" &&
            (event.raw?.type === "mao.record" || event.raw?.type === "record" ||
              event.raw?.method === "mao.record" || event.raw?.method === "record"))) sideEffect = true;
          const failedEvent = event.type === "session.failed" || harnessEventOfficialFailure(event) || harnessEventTransportFailure(event);
          if (failedEvent) failure = text || redactForemanText(harnessFailureReason(event), credential?.value);
          const source = harnessEventTransportFailure(event) ? "transport" : failedEvent ? "official" : event.metadata?.processExit === true ? "process" : undefined;
          const payload = {
            inboxId: id, sessionId: idForEvent, harness: definition.id, transport: attemptUsesAcp ? "acp" : "official-cli", text,
            ...(failedEvent ? { reason: redactForemanText(harnessFailureReason(event), credential?.value).slice(0, 400) } : {}),
            ...(source ? { source } : {}),
            ...(event.raw && !isReply ? { raw: redactForemanValue(event.raw, credential?.value) } : {}),
          };
          const sessionType = `foreman.session.${event.type}`;
          // The committed resource disposition supplies the only user-facing reply.
          if (isReply && text && !handlingResourceRequest) {
            const committed = this.options.store.db.transaction(() => [
              this.options.store.appendEvent(sessionType, payload),
              this.options.store.appendEvent("foreman.reply.delta", payload),
            ])();
            appendReply(text);
            await plan.observeText(reply);
            for (const update of committed) this.options.events.notifyCommitted(update);
          } else {
            if (isReply && text) reply += text;
            this.options.events.publish(sessionType, privateEvent ? { inboxId: id, sessionId: idForEvent } : payload);
          }
          if (failedEvent || event.type === "session.finished" && reply.trim() || event.type === "raw" && event.metadata?.terminal === true) break;
        }
        const finalDelta = redactor.finish();
        if (finalDelta && !handlingResourceRequest) {
          const event = this.options.store.appendEvent("foreman.reply.delta", {
            inboxId: id, sessionId: attemptOfficialId ?? sessionId, harness: definition.id, transport: useAcp ? "acp" : "official-cli", text: finalDelta,
          });
          appendReply(finalDelta);
          this.options.events.notifyCommitted(event);
        }
        return { reply, failure, officialId: attemptOfficialId, sideEffect };
      };
      if (resumeId) owner.resume = { profileId: cursor, sessionId: resumeId };
      const recoveryAccepted = () => Boolean(mailbox?.faultRetryAccepted || mailbox?.rebuildAccepted);
      let result = await executeAttempt(resumeId).catch(error => {
        if (!recoveryAccepted()) throw error;
        return { reply: "", failure: undefined, officialId: owner.resume?.sessionId, sideEffect: true };
      });
      if (stopped()) return;
      officialId = result.officialId ?? resumeId;
      if (result.failure && !recoveryAccepted()) {
        fail(result.failure);
        return;
      }
      if (mailbox && !recoveryAccepted()) await turn.wait(mailbox.flush()).catch(error => {
        if (!recoveryAccepted()) throw error;
      });
      if (stopped()) return;
      if (!recoveryAccepted()) await mailbox?.recoverRepair();
      if (mailbox?.rebuildAccepted) result.reply = renderPrompt("foreman.feedback-rebuild-accepted", locale);
      else if (mailbox?.faultRetryAccepted) result.reply = renderPrompt("foreman.feedback-retry-accepted", locale);
      await plan.complete(result.reply);
      const latestProject = project && this.options.store.getProject(project.id);
      const factoryRoot = this.options.factoryEnv?.FACTORY_ROOT;
      const adopted = !resultNotification && plan.canWrite && latestProject && workspace && factoryRoot ? adoptForemanCheckouts(latestProject, workspace, factoryRoot) : [];
      for (const source of adopted) this.options.events.publish("foreman.source.adopted", source);
      const projectSourceReady = Boolean(plan.canWrite && sourceWait && latestProject && this.options.prepareSources
        && await verifyForemanProjectSources(latestProject, this.options.prepareSources));
      if (stopped()) return;
      const applied = !resultNotification && plan.canWrite && (sourceWait ? projectSourceReady : Boolean(mailbox?.operationCount || result.sideEffect || adopted.length));
      const replyBody = plan.reply(result.reply).trim();
      const committed = this.options.store.finishForemanTurn(id, {
        promptLocale: locale,
        reply: replyBody ? { body: replyBody, metadata: { turn_id: officialId ?? id, harness: definition.id, ...(planning && { foreman_mode: "plan" }) } } : undefined,
        session: persistent && officialId ? { profileId: cursor, sessionId: officialId } : undefined,
        businessStatus: applied ? "applied" : sourceWait ? "blocked_input" : "no_change",
        businessReason: mailbox?.recoveryReason ?? (applied ? undefined : sourceWait ? "project-source-unavailable" : foremanNotice("noChange", locale)),
        projectSourceReady,
        claimToken,
      });
      if (!committed.length) return;
      for (const event of committed) this.options.events.notifyCommitted(event);
      const signalRunId = typeof message.run_id === "string" ? message.run_id : undefined;
      const signalUnitRunId = typeof message.unit_run_id === "string" ? message.unit_run_id : undefined;
      const signalId = typeof message.signal_id === "string" ? message.signal_id : undefined;
      if (handlingResourceRequest || mailbox?.rebuildAccepted) {
        const disposition = committed.find(event => event.type === "foreman.message.done")?.data as ForemanEnvelope | undefined;
        if (disposition?.businessReason === "operator-resource-queued" && signalRunId && signalUnitRunId) {
          await this.options.resumeOperator?.(signalRunId, signalUnitRunId);
          this.options.events.publish("operator.run.resumed", { runId: signalRunId, signalId, foremanTurnId: id });
        }
        return;
      }
      if (plan.canWrite && signalId && signalRunId && (applied || message.signal_kind === "permission_request")) {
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
      clearInterval(lease);
      this.replies.delete(id);
      try {
        await Promise.allSettled([mailbox?.stop(), turn.close()]);
      } finally {
        try { mailbox?.remove(); }
        finally {
          this.turns.delete(id);
          if (persistentProfile) this.activeProfiles.delete(cursor);
          sources.close();
          if (!this.closed && message.source === "production-stage-review") {
            const origin = this.options.store.setupReviewOriginId(id);
            if (origin && this.options.store.getForemanMessage(origin)?.status === "queued") void this.dispatchRetry(origin);
          }
        }
      }
    }
  }
}
