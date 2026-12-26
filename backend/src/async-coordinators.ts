import { dispatchAuthorRepair } from "./author-repair";
import { externalGrant } from "./a2a-directory";
import { foremanNotice } from "./foreman-resource-reply";
import { composeOperatorTask, effectiveOperatorRequirements, operatorContract } from "./prompt-composition";
import { OperatorProgram } from "./operator-program";
import { runManagedProgram } from "./operator-program-runtime";
import { composeForemanTask, foremanContract } from "./prompt-composition";
import { operatorSignalForTurn } from "./operator-signal";
import { readFaultRepair } from "./operator-run-rebuild";
import { operatorHarnessWaitReasons, type AsyncBusinessStore, type AsyncHarnessProfile } from "./async-db";
import { OfficialCliTransport, foremanContainerNetwork, useAcpProcess, harnessControlPlaneRoot, harnessCredentialVariable, harnessEndpointEnv, harnessFailurePayload, harnessFailureReason, harnessEventOfficialFailure, harnessEventTerminal, harnessEventTransportFailure, resolveOfficialHarness, type HarnessEvent, type OfficialSpawn, type OperatorSandboxMount } from "./harness";
import { AcpTransport, acpSpawnForRoot } from "./acp";
import { HarnessTurn } from "./harness-turn";
import { operatorCapabilityServers, prepareInside, type InsideSession } from "./capabilities/inside";
import { operatorMachines, operatorDispatchTask, type OperatorTaskContext } from "./operator-machines";
import { drivePerceptionTurns, perceptionSession, perceptionTools, withPerceptionTurn, type OperatorWake } from "./operator-perception";
import type { AuthoredMachineRuntime } from "./authored-machine";
import { machineWorkspaceTarget, type MachineDevelopment } from "./machine-development";
import { openOperatorMailbox, operatorMailboxEnv, operatorMailboxTarget, platformContractEnv, platformContractTarget, writePlatformContract, type OperatorMailbox } from "./platform-contract";
import { createOperatorTools } from "./operator-tools";
import { type OperatorSkills } from "./operator-skills";
import { FactoryError } from "./legacy/errors";
import { operatorStartupPermission } from "./harness-sandbox";
import type { AcpSpawn } from "./acp";
import type { BusinessUnit, TalkMessage, UnitRun } from "./models";
import { projectCredentialName } from "./operator";
import { isDeveloperOperator, missingNamedCodexCredential, operatorContainerNetwork, operatorModelSelection } from "./operator-binding";
import { operatorCredentialKey, operatorCredentialSourceMatches, prepareOperatorCredentialDelegation } from "./operator-credential-delegation";
import { projectSourceFacts } from "./project-sources";
import { ForemanSources } from "./foreman-sources";
import { authoredProjectSourceFormat } from "./authored-project-source";
import { materialInputRoot, type createMaterialFileStage } from "./material-files";
import { operatorScriptInputPath, runOperatorScript } from "./script-operator-container";
import type { ContainerProvider, Mount } from "../runtime/podman";
import { foremanOperatorInstructions } from "./foreman-operator-instructions";
import { configurationFaultTargets, foremanQuestionFromSignal, openForemanMailbox, foremanPermissionSignalQuery, type ForemanMailboxMutation, type ForemanPermissionSignal, type ForemanQuestion, type ForemanResearchGateway } from "./foreman-mailbox";
import { foremanDiagnosticQueries, foremanPermissionMode, foremanTurnDiagnostics, harnessForemanToolReceipt } from "./foreman-tool-diagnostics";
import { foremanTraceCapture, privateA2ATool } from "./foreman-trace-detail";
import { isLocalObjectiveProfile, isOfflineObjectiveProfile } from "./objective-discovery";
import { getActivePlatformSettings } from "./platform-settings";
import { renderPrompt } from "./prompt-library";
import { foremanConstitutionPrompt, promptText } from "./prompt-catalog";
import { constitutionDraftKey } from "./constitution-governance";
import { foremanActionContext } from "./foreman-action-context";
import { ForemanPlanTurn, foremanNativeModeKey } from "./foreman-plan-turn";
import { conversationId, conversationProfile, foremanDirectories, runInConversationOrder } from "./foreman-sessions";
import { operatorRoute, runRemoteOperator } from "./remote-operator";
import { dispatchRemoteConversation, type RemoteHarnessOptions } from "./remote-harness";
import { arbitrationMailbox, type ArbitrationLedger } from "./foreman-arbitration";
import type { CaptureProjectSource, CheckoutAuthoredProject, PublishAuthoredProject, RegisterAuthoredProject, RegisterRepositoryAsync } from "./project-registration";
import { adoptForemanCheckouts, projectSourceRoot, verifyForemanProjectSources, type PrepareProjectSources, type PreparedProjectSources } from "./project-source-mounts";
import { requirementsOnlySourceReady } from "./project-sources";
import { currentProjectSourceWait } from "./foreman-action-retry";
import { operatorResourceTurn } from "./operator-resource-proof";
import type { ObjectiveWorkerMcp } from "./objective-worker-mcp";
import { foremanCredentialAsync, ForemanReplyRedactor, redactForemanText } from "./foreman-credentials";
import { ForemanExperience } from "./foreman-experience";
import { foremanDecisionContext, foremanPlanScope } from "./foreman-plans";
import { readBusinessArchitecture, validateBusinessArchitecture } from "./production-architecture";
import type { MachineWebPlatform } from "./machine-web-platform";
import { join } from "node:path";
import { chmodSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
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
import { canonicalBytes, digestBytes, RandomIds, SystemClock, randomUuid, type Clock, type IdSource } from "./legacy/foundation";
import type { RunPlan } from "./legacy/runplan";
import { DeepSeekCheckpointHandoffRun, type DeepSeekHandoffStorage } from "./deepseek-checkpoint-handoff";
import { validateOperatorSandboxGrant, type OperatorSandboxGrant } from "./runtime-revisions";
import { businessResourceSignal, listBusinessResourceGrants, readBoundBusinessSecrets } from "./business-resource-grants";
import { foremanFaultEvidence, operatorTerminalDelta, operatorVisibleText, scriptMachineCall } from "./run-work-log";
import type { ResearchBrowserRuntime } from "./research-browser";
import type { A2AClient } from "./a2a-client";

export interface AsyncCoordinatorOptions extends RemoteHarnessOptions {
  applications?:import("./capabilities/application").ApplicationHost;
  authoredMachines?: AuthoredMachineRuntime;
  machineDevelopment?: MachineDevelopment;
  machineGateway?: Pick<MachineWebPlatform, "settings" | "configure">;
  store: AsyncBusinessStore;
  cwd?: string;
  deepSeekCheckpointRoot?: string;
  deepSeekHandoff?: DeepSeekHandoffStorage;
  spawn?: OfficialSpawn;
  acpSpawn?: AcpSpawn;
  ensureRuntime?: () => Promise<void>;
  prepareHarnessImage?: (profile: AsyncHarnessProfile, options?: { frozen?: boolean }) => Promise<AsyncHarnessProfile | undefined>;
  readSecret?: (ref: string) => Promise<string | undefined>;
  machine?: (runId: string, unitRunId: string, store: AsyncBusinessStore, claimId: string, signal: AbortSignal) => Promise<void> | void;
  scriptProvider?: () => ContainerProvider;
  materialStage?: () => ReturnType<typeof createMaterialFileStage>;
  chrome?: { chromeRoot: string; chromeExecutable?: string };
  skills?: OperatorSkills;
  foremanFetch?: (request: Request) => Promise<Response>;
  arbitrationLedger?: ArbitrationLedger;
  foremanMutation?: (inboxId: string, claimToken: string, ...args: Parameters<ForemanMailboxMutation>) => ReturnType<ForemanMailboxMutation>;
  objectivePlanningEnabled?: () => Promise<boolean>;
  objectiveWorkEnabled?: () => boolean;
  commitObjectivePlan?: (claim: { inboxId: string; cycleId: string; claimToken: string }, input: unknown, foremanProfileDigest: string) => Promise<{ state: string; plan_asset: string | null }>;
  registerRepository?: RegisterRepositoryAsync;
  captureProjectSource?: (workspace: string, directory: string, container: boolean, repoUrl?: string) => ReturnType<CaptureProjectSource>;
  checkoutAuthoredProject?: (workspace: string, container: boolean, ...input: Parameters<CheckoutAuthoredProject>) => ReturnType<CheckoutAuthoredProject>;
  registerAuthoredProject?: RegisterAuthoredProject;
  publishAuthoredProject?: PublishAuthoredProject;
  prepareSources?: PrepareProjectSources;
  projectUploadBlob?: Pick<BlobProvider, "get">;
  foremanWorkspaceRoot?: string;
  factoryRoot?: string;
  research?: ForemanResearchGateway;
  researchBrowser?: ResearchBrowserRuntime;
  a2a?: A2AClient;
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

type Profile = AsyncHarnessProfile;
type UnitExecution = NonNullable<Awaited<ReturnType<AsyncBusinessStore["getUnitExecution"]>>>;

function profileNumber(profile: Profile, name: string, fallback: number): number {
  const value = profile[name] ?? (profile.settings as Record<string, unknown> | undefined)?.[name];
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function profileText(profile: Profile, name: string, fallback: string): string {
  const value = profile[name] ?? (profile.settings as Record<string, unknown> | undefined)?.[name];
  return typeof value === "string" && value ? value : fallback;
}

function sandboxGrantFromRevision(revision: UnitExecution["revision"]): OperatorSandboxGrant | undefined {
  const candidate = revision?.configuration?.sandboxGrant ?? revision?.configuration?.sandbox_grant;
  return candidate === undefined ? undefined : validateOperatorSandboxGrant(candidate);
}

function sandboxMountsForGrant(
  grant: OperatorSandboxGrant | undefined,
  sources: readonly { id: string }[],
  prepared: PreparedProjectSources | undefined,
): OperatorSandboxMount[] {
  if (!grant?.writableMounts?.length) return [];
  return grant.writableMounts.map((requested) => {
    const index = /^source:?([0-9]+)$/.exec(requested.sourceRef)?.[1] ?? (/^[0-9]+$/.test(requested.sourceRef) ? requested.sourceRef : undefined);
    const sourceId = sources.findIndex((source) => source.id === requested.sourceRef);
    const sourceIndex = index ? Number(index) : sourceId >= 0 ? sourceId + 1 : Number.NaN;
    const mount = prepared?.mounts.find((item) => item.index === sourceIndex);
    if (!mount) throw new Error("operator-sandbox-mount-source-unavailable");
    return { source: mount.source, target: requested.target, readonly: false };
  });
}

function eventText(event: HarnessEvent): string {
  return typeof event.text === "string" ? event.text : "";
}

/** Executes the ordinary async Machine boundary by sealing the project's
 * declared source facts as a portable material. The legacy MachineExecutor
 * performs the same source activation before downstream Operators consume it.
 */
export async function executeAsyncMachine(runId: string, unitRunId: string, store: AsyncBusinessStore, claimId: string, prepareSources?: PrepareProjectSources, signal?: AbortSignal): Promise<string | undefined> {
  const unitRun = await store.getUnitRun(runId, unitRunId);
  const binding = unitRun ? await store.getUnitExecution(unitRun.id) : undefined;
  const unit = binding?.unit ?? (unitRun ? await store.getBusinessUnit(unitRun.unitId) : undefined);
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
  let prepared: PreparedProjectSources | undefined;
  let sourceFailure = "project-source-unavailable";
  try {
    prepared = await prepareSources?.({ ...project, sources }, { strict: true, cloneRepositories: false });
  } catch (error) {
    if (!(error instanceof Error) || !["project-source-unavailable", "project-repository-invalid"].includes(error.message)) throw error;
    sourceFailure = error.message;
  }
  if (sources.length && !prepared) {
    signal?.throwIfAborted();
    const foreman = (await store.listHarnessProfiles()).find(({ role }) => role === "foreman");
    if ((foreman?.execution_mode === "native_host" || foreman?.execution_mode === "trusted_container" && foreman.image) && sources.some(({ kind }) => kind === "repo_url")) {
      signal?.throwIfAborted();
      const pending = await store.recordOperatorSignalAndWake({
        runId, unitRunId, unitId: unit.id, businessSystemId: unit.businessSystemId, projectId: project.id,
        kind: "resource_request", severity: "blocking", summary: "Machine 等待 Foreman 准备项目来源",
        detail: sourceFailure, requiredResource: "project-source", requestedAction: "在可信 Foreman 工作区准备并激活项目来源",
        refs: [`project://${project.id}`], source: "platform", requiresAction: true,
        dedupeKey: `${unitRunId}:project-source:${claimId}`,
      }, claimId, "waiting-foreman-action");
      return pending.duplicate ? undefined : pending.envelope?.id;
    } else {
      await store.completeUnitRun(unitRun.id, "failed", [], sourceFailure, claimId);
    }
    return;
  }
  const facts = prepared?.facts ?? [];
  prepared?.close();
  signal?.throwIfAborted();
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
    producer: { machine: unit.id, runId, unitRunId: unitRun.id, attempt: unitRun.attempt, callId: `machine:${unitRun.id}:${unitRun.attempt}` },
    metadata: { schema: "mao.business-record/1", run_id: runId, unit_run_id: unitRun.id, sources: facts, revision: binding?.revision },
  };
  await store.completeUnitRun(unitRun.id, "completed", [], undefined, claimId, [artifact]);
}

function transportFor(profile: Profile, spawn?: OfficialSpawn, acpSpawn?: AcpSpawn, turn?: HarnessTurn, factoryRoot?: string) {
  const definition = resolveOfficialHarness(profile.runtime);
  if (!definition) throw new Error(`unknown official Harness: ${profile.runtime}`);
  if (!spawn && !acpSpawn && !(getActivePlatformSettings().acp.enabled[definition.id] ?? definition.id === "codex")) {
    throw new Error(`${definition.displayName} 尚未启用`);
  }
  if (useAcpProcess(spawn, acpSpawn)) {
    const start = acpSpawn ?? acpSpawnForRoot(factoryRoot);
    return { definition, transport: new AcpTransport(definition, turn ? turn.ownProcess(start) : start) };
  }
  return { definition, transport: new OfficialCliTransport(definition, turn ? turn.ownCliProcess(spawn) : spawn) };
}

function turnFor(profile: Profile): HarnessTurn {
  return new HarnessTurn();
}

function foremanTurn(): HarnessTurn {
  return new HarnessTurn();
}

export function offlineObjectiveProfileDigest(profile: Profile): string {
  const binding = isLocalObjectiveProfile(profile)
    ? { execution_mode: "native_host", id: profile.id, base_url: profile.base_url ?? "", network: profile.network ?? null }
    : { image: profile.image, network: profile.network };
  return digestBytes(canonicalBytes({ runtime: profile.runtime, model: profile.model ?? "", ...binding }));
}

export async function runOfflineObjectiveHarness(
  turn: HarnessTurn, profile: Profile, task: string, contract: string,
  options: Pick<AsyncCoordinatorOptions, "cwd" | "spawn" | "acpSpawn" | "factoryRoot">,
  objectiveWorkerMcp?: ObjectiveWorkerMcp,
): Promise<unknown> {
  const local = isLocalObjectiveProfile(profile);
  const root = local ? mkdtempSync(join(tmpdir(), "mao-objective-")) : undefined;
  try {
    return await runObjectiveSession(turn, profile, task, contract, options, root, objectiveWorkerMcp);
  } finally {
    if (root) {
      await turn.close();
      rmSync(root, { recursive: true, force: true, maxRetries: 3 });
    }
  }
}

async function runObjectiveSession(
  turn: HarnessTurn, profile: Profile, task: string, contract: string,
  options: Pick<AsyncCoordinatorOptions, "cwd" | "spawn" | "acpSpawn" | "factoryRoot">, workspace?: string,
  objectiveWorkerMcp?: ObjectiveWorkerMcp,
) {
  const { transport } = transportFor(profile, options.spawn, options.acpSpawn, turn, options.factoryRoot);
  const session = await turn.start(transport, {
    task, contract, promptLocale: getActivePlatformSettings().promptLocale,
    model: profileText(profile, "model", ""), containerImage: profile.image,
    cwd: workspace ?? options.cwd ?? harnessControlPlaneRoot, network: "none", ...(workspace ? {} : { pullPolicy: "never" as const }), env: {},
    ...(objectiveWorkerMcp && { objectiveWorkerMcp }),
  });
  let output = "";
  let complete = false;
  for await (const event of turn.events(session)) {
    if (event.type === "session.failed" || harnessEventOfficialFailure(event) || harnessEventTransportFailure(event)) throw new Error(harnessFailureReason(event));
    if (harnessEventTerminal(event)) complete = true;
    if (event.type !== "text.delta" || !event.text) continue;
    output += event.text;
    if (Buffer.byteLength(output) > 64 * 1024) throw new Error("objective-harness-response-too-large");
  }
  if (!complete) throw new Error("objective-harness-did-not-finish");
  return objectiveWorkerMcp ? undefined : JSON.parse(output);
}

/** Promise-only Foreman execution for production Bun control planes. */
export class AsyncForemanCoordinator {
  private readonly active = new Map<string, Promise<void>>();
  private readonly turns = new Map<string, HarnessTurn>();
  private readonly scopeTails = new Map<string, Promise<void>>();
  private scheduling: Promise<void> = Promise.resolve();
  private closed = false;

  constructor(private readonly options: AsyncCoordinatorOptions, private readonly onProgress?: (runId: string) => Promise<void>) {}

  dispatch(id: string): Promise<void> {
    const existing = this.active.get(id);
    if (existing) return existing;
    // Resolve each durable scope in dispatch order without waiting for a different scope to finish.
    const scheduled = this.scheduling.then(async () => {
      if (this.closed) return;
      const { store } = this.options;
      const envelope = await store.getForemanMessage(id);
      if (envelope?.status !== "queued") return;
      const message = await store.getTalkMessage(envelope.messageId);
      const metadata = message?.metadata;
      const projectId = typeof metadata?.project_id === "string" ? metadata.project_id : undefined;
      const systemId = typeof metadata?.business_system_id === "string" ? metadata.business_system_id
        : projectId ? (await store.getProject(projectId))?.businessSystemId : undefined;
      const session = conversationId(metadata);
      const scope = session ?? JSON.stringify([systemId, projectId]);
      const run = (this.scopeTails.get(scope) ?? Promise.resolve()).then(() => session
        ? runInConversationOrder(store.db, session, id, async next => {
          const current = await store.getForemanMessage(next);
          const source = current && await store.getTalkMessage(current.messageId);
          if (source && conversationId(source.metadata) === session) await this.run(next, source, systemId, projectId);
        }) : this.run(id, message, systemId, projectId));
      const tail = run.catch(() => undefined).finally(() => {
        if (this.scopeTails.get(scope) === tail) this.scopeTails.delete(scope);
      });
      this.scopeTails.set(scope, tail);
      return { run };
    });
    this.scheduling = scheduled.then(() => undefined, () => undefined);
    const work = scheduled.then((assignment) => assignment?.run).finally(() => this.active.delete(id));
    this.active.set(id, work);
    return work;
  }

  async dispatchRetry(id: string): Promise<void> {
    const existing = this.active.get(id);
    if (existing) await existing.catch(() => undefined);
    await this.dispatch(id);
  }

  async append(id: string, body: string, metadata: Record<string, unknown> = {}, attachmentDigest?: string) {
    const current = await this.options.store.getForemanMessage(id);
    if (!current || current.status === "cancelled") return undefined;
    if (["claimed", "processing"].includes(current.status)) {
      await this.options.store.pauseForemanMessage(id);
      await this.turns.get(id)?.close();
    }
    const appended = await this.options.store.appendForemanConversation(id, body, metadata, "user", attachmentDigest);
    if (!appended) return undefined;
    if (appended.envelope.status === "queued") void this.dispatchRetry(id);
    return appended;
  }

  async close(): Promise<void> {
    this.closed = true;
    await Promise.allSettled([...this.turns.values()].map((turn) => turn.close()));
    await Promise.allSettled(this.active.values());
  }

  async cancel(id: string): Promise<void> { await this.turns.get(id)?.close(); }

  private async run(id: string, message: TalkMessage | undefined, systemId: string | undefined, projectId: string | undefined): Promise<void> {
    if (this.closed) return;
    const { store } = this.options;
    await store.recoverStaleForemanClaims(new Date(store.clock.now().getTime() - 15 * 60_000).toISOString());
    const envelope = await store.getForemanMessage(id);
    if (!envelope || envelope.status !== "queued") return;
    const metadata = message?.metadata ?? {};
    const remoteSession = conversationId(metadata);
    const external = remoteSession?.startsWith("a2a-") ? await externalGrant(store,metadata) : undefined;
    if (remoteSession?.startsWith("a2a-") && !external) {
      const token = randomUuid();
      if (await store.claimForemanMessage(id,token)) await store.failForemanMessage(id,"A2A_PEER_DENIED",token);
      return;
    }
    const pinned = await store.getForemanExecution(id);
    if (store.harnessHost && pinned && pinned.origin?.hostId !== store.harnessHost.id) return;
    if (remoteSession?.startsWith("fs-") && this.options.hasRemoteHarness && !(store.harnessHost && pinned)) {
      const configured = (await store.listHarnessProfiles()).find(item=>item.role==="foreman");
      if (configured && await dispatchRemoteConversation({
        store,id,session:remoteSession,runtime:configured.runtime,model:profileText(configured,"model",""),
        remoteHarness:this.options.remoteHarness,hasRemoteHarness:this.options.hasRemoteHarness,stopped:()=>this.closed,
        register:turn=>this.turns.set(id,turn),unregister:()=>this.turns.delete(id),
      })) return;
    }
    const planning = message?.role === "user" && metadata.foreman_mode === "plan";
    const executingPlan = message?.role === "user" && typeof metadata.foreman_plan_source === "string";
    const sourceWait = metadata.signal_kind === "resource_request" && metadata.required_resource === "project-source";
    const handlingResourceRequest = metadata.signal_kind === "resource_request" && !sourceWait
      && typeof metadata.signal_id === "string" && typeof metadata.run_id === "string" && typeof metadata.unit_run_id === "string"
      && Boolean(await store.db.query(operatorResourceTurn).get(id, metadata.signal_id, metadata.run_id, metadata.unit_run_id));
    if (sourceWait && projectId && typeof metadata.run_id === "string" && typeof metadata.unit_run_id === "string"
      && typeof metadata.signal_id === "string") {
      const project = await store.getProject(projectId);
      if (project && project.businessSystemId === metadata.business_system_id
        && requirementsOnlySourceReady({ ...project, sources: await store.listProjectSources(projectId) })
        && await store.db.query(currentProjectSourceWait).get(id, metadata.signal_id, metadata.run_id, metadata.unit_run_id, metadata.business_system_id, projectId)) {
        const claimToken = randomUuid();
        if (!await store.claimForemanMessage(id, claimToken)) return;
        const reply = await store.replyForemanMessage(id, foremanNotice("source", getActivePlatformSettings().promptLocale),
          { source: "platform" }, claimToken, "applied", undefined, true);
        if (reply && await store.resumeForemanAction(metadata.run_id, metadata.unit_run_id, id)) {
          void this.onProgress?.(metadata.run_id).catch(() => undefined);
        }
        return;
      }
    }
    const selectedProfile = pinned?.profile ?? (await store.listHarnessProfiles()).find((item) => item.role === "foreman");
    if (this.options.commitObjectivePlan) {
      const objective = await store.getObjectiveCycleInbox(id);
      if (objective) return this.runObjectivePlan(id, objective, selectedProfile);
    }
    if (!selectedProfile) {
      // Keep the durable inbox queued so a later profile configuration can
      // wake and resume the exact same user turn.
      await store.appendEvent("foreman.dispatch.waiting", { inboxId: id, reason: "foreman-harness-not-configured" });
      return;
    }
    const profile = this.options.prepareHarnessImage
      ? await this.options.prepareHarnessImage(selectedProfile, { frozen: Boolean(pinned) })
      : selectedProfile;
    if (!profile || this.closed || (pinned && profile.image !== pinned.profile.image)) return;
    if (profile.execution_mode === "trusted_container" && !profile.image && !this.options.spawn && !this.options.acpSpawn) return;
    const readOnlyResult = await store.isForemanRunResult(id);
    if (readOnlyResult && !this.options.foremanFetch) {
      const token = randomUuid();
      if (await store.claimForemanMessage(id, token)) await store.completeForemanMessage(id, token);
      return;
    }
    if (profile.image && this.options.ensureRuntime) await this.options.ensureRuntime();
    const secretRef = pinned ? pinned.credentialRef : await store.getHarnessProfileSecretRef(profile.id);
    const claimToken = randomUuid();
    const claim = await store.claimForemanExecution(id, claimToken, { projectId, systemId }, profile, secretRef,
      this.options.prepareHarnessImage ? Boolean(pinned) : undefined);
    if (!claim) return;
    const { execution, envelope: claimed } = claim;
    let turn = foremanTurn();
    this.turns.set(id, turn);
    const lease = setInterval(() => {
      void store.touchForemanClaim(id, claimToken).then((owned) => { if (!owned) return turn.close(); })
        .catch(() => turn.close());
    }, 30_000);
    let mailbox: ReturnType<typeof openForemanMailbox> | undefined;
    const sources = new ForemanSources();
    let credential: Awaited<ReturnType<typeof foremanCredentialAsync>>;
    let persistentSession = false;
    let resumeId: string | undefined;
    let officialSessionId: string | undefined;
    try {
      if (this.closed) return;
      const projects = await store.listProjects();
      const projectSystem = new Map(projects.map((project) => [project.id, project.businessSystemId]));
      const profile = execution.profile;
      const { definition, transport } = transportFor(profile, this.options.spawn, this.options.acpSpawn, turn, this.options.factoryRoot);
      const useAcp = transport instanceof AcpTransport;
      if (!execution.origin?.login) {
        const readSecret = store.harnessHost ? async (ref: string) => {
          const key = await this.options.readSecret?.(ref);
          if (!key?.trim()) throw new Error("foreman-profile-credential-unavailable");
          return key;
        } : this.options.readSecret;
        credential = await foremanCredentialAsync({ role: "foreman", runtime: profile.runtime, baseUrl: profile.base_url ?? "", executionMode: profile.execution_mode === "native_host" ? "native_host" : undefined, secretRef: execution.credentialRef }, readSecret);
        if (store.harnessHost && !credential?.value) throw new Error("foreman-profile-credential-unavailable");
      }
      const redactor = new ForemanReplyRedactor(credential?.value);
      const plan = new ForemanPlanTurn(turn, store.clock, {
        get: () => store.getForemanPlan(id),
        save: (patch) => store.saveForemanPlan(id, claimToken, patch),
        saveExecutionEntries: (entries) => store.setForemanPlanExecutionEntries(id, claimToken, entries),
        acceptReview: (version) => store.acceptForemanPlanReview(id, claimToken, version),
        ownsClaim: () => store.ownsForemanClaim(id, claimToken),
      }, (value) => redactForemanText(value, credential?.value), planning, executingPlan);
      await plan.recover();
      // Approval may be persisted immediately before pause, process
      // shutdown, or a transport interruption. Continue an approved plan in
      // ordinary execution mode instead of reopening a stale plan review.
      const planMode = planning && !plan.isExecuting;
      const sourceProject = !readOnlyResult && projectId ? projects.find(project => project.id === projectId) : undefined;
      const locale = getActivePlatformSettings().promptLocale;
      const sourceTask = await turn.wait(sources.prepare(
        sourceProject && { ...sourceProject, sources: await store.listForemanSources(sourceProject.id) }, systemId,
        Boolean(profile.image), planMode, this.options.prepareSources, locale, credential?.value))
        + (readOnlyResult ? "" : await turn.wait(sources.prepareUploads(store.db, this.options.projectUploadBlob,
          { inboxId: id, systemId, projectId }, Boolean(profile.image), locale)));
      const conversation = conversationId(metadata);
      const arbitration = conversation?.startsWith("arb-") ? arbitrationMailbox({ inboxId: id, claimToken, sessionId: conversation },
        this.options.arbitrationLedger, this.options.projectUploadBlob) : undefined;
      const cursor = conversationProfile(profile.id, conversation);
      const { workspace, home: foremanHome, contract: directory, tmp } = foremanDirectories(this.options.foremanWorkspaceRoot,
        profile.id, projectId, conversation, Boolean(profile.image), Boolean(this.options.captureProjectSource));
      const fault = await foremanFaultEvidence(store.db, id, systemId, projectId, metadata);
      const originalQuestion = typeof metadata.signal_id === "string" && metadata.signal_kind === "question"
        ? await store.getPendingOperatorQuestion(id, metadata.signal_id) : undefined;
      const createQuestionCard = async (question: ForemanQuestion) => {
        if (question.input === "project_upload" && (readOnlyResult || !this.options.projectUploadBlob)) throw new Error("FOREMAN_QUESTION_UPLOAD_UNAVAILABLE");
        if (question.signalId && (!plan.canWrite || readOnlyResult || question.signalId !== metadata.signal_id)) {
          throw new Error("OPERATOR_QUESTION_UNAVAILABLE");
        }
        const result = await store.pauseForForemanQuestion(id, claimToken, question, systemId, projectId);
        return { paused: result.paused, answer: result.answer };
      };
      const closeQuestionTurn = () => {
        void turn.close();
      };
      if (this.options.foremanFetch) {
        const systems = new Set(external ? (external.systemId ? [external.systemId] : []) : systemId ? [systemId] : projectId ? [] : (await this.options.store.listBusinessSystems()).map(({ id }) => id));
        const register = this.options.registerRepository;
        let permissionSignal: ForemanPermissionSignal | null | undefined;
        if (metadata.signal_kind === "permission_request") {
          permissionSignal = typeof metadata.signal_id === "string"
            ? await store.db.query<ForemanPermissionSignal>(foremanPermissionSignalQuery).get(id, metadata.signal_id) ?? null
            : null;
        }
        mailbox = openForemanMailbox(
          {
            arbitration,
            a2a: this.options.a2a,
            externalPeer: external?.peer,
            externalActive: async () => Boolean(await externalGrant(store,metadata)),
            graphOwner: {sessionId:conversation,claimToken},
            promptLocale: locale, inboxId: id, foremanProfileId: profile.id, systems, projectId, permissionSignal, projectSystem: (id) => projectSystem.get(id),
            experience: (!systemId || await store.getBusinessSystem(systemId)) && (!projectId || (systemId && projectSystem.get(projectId) === systemId))
              ? new ForemanExperience(store.db, { systemId, projectId }, { inboxId: id, claimToken },
                () => store.clock.now().toISOString(), value => redactForemanText(value, credential?.value)) : undefined,
            configurationTargetIds: configurationFaultTargets(metadata),
            operatorInstructions: foremanOperatorInstructions(store, metadata),
            faultOperatorId: fault?.unitId,
            handlingResourceRequest,
            handlingExecutionFault: metadata.execution_fault === true,
            faultRepair: () => readFaultRepair(store, id),
            handlingRunFault: typeof metadata.signal_id === "string" && Boolean(await store.db.query(
              "SELECT 1 FROM operator_faults WHERE signal_id=?").get(metadata.signal_id)),
            onConfigurationChecked: async (unitId, readiness) => { await store.appendEvent("operator.configuration.checked", { inboxId: id, unitId, readiness }); },
            onQuestion: createQuestionCard,
            onQuestionAccepted: closeQuestionTurn,
            onFaultRetryAccepted: () => { void turn.close(); },
            onQuestionAnswer: originalQuestion && (async (signalId, value) => {
              if (signalId !== originalQuestion.signalId) throw new Error("OPERATOR_QUESTION_STALE");
              const result = await store.answerOperatorQuestion(id, claimToken, signalId, value);
              if (result.resumed) void this.onProgress?.(result.runId).catch(() => undefined);
              return result.answer;
            }),
            redactText: (text) => redactForemanText(text, credential?.value),
            traceRedact: (text) => credential?.value ? text.replaceAll(credential.value, "[REDACTED]") : text,
            traceNow: () => store.timestamp(),
            captureProjectSource: workspace && this.options.captureProjectSource
              ? (directory, repoUrl) => this.options.captureProjectSource!(workspace, directory, Boolean(profile.image), repoUrl) : undefined,
            checkoutAuthoredProject: workspace && this.options.checkoutAuthoredProject
              ? this.options.checkoutAuthoredProject.bind(undefined, workspace, Boolean(profile.image)) : undefined,
            registerAuthoredProject: this.options.registerAuthoredProject,
            publishAuthoredProject: this.options.publishAuthoredProject,
            machineDevelopment: this.options.machineDevelopment && { service: this.options.machineDevelopment, subjectId: profile.id,
              active: async () => !this.closed && await store.ownsForemanClaim(id, claimToken),
              workspace: workspace ? { root: workspace, container: Boolean(profile.image) } : undefined },
            machineGateway: this.options.machineGateway && { service: this.options.machineGateway,
              canConfigureSharedPort: !systemId && !projectId && metadata.source !== "project-intake" },
            research: this.options.research,
            mutate: this.options.foremanMutation?.bind(undefined, id, claimToken),
            canWrite: () => plan.canWrite,
            ownsClaim: () => store.ownsForemanClaim(id, claimToken,
              executingPlan ? String(metadata.foreman_plan_source) : plan.isExecuting ? id : undefined),
            onOperation: async record => { await store.appendEvent("foreman.mailbox.op", record); },
            diagnostics: async () => {
              if (!await store.ownsForemanClaim(id, claimToken)) return;
              const queries = foremanDiagnosticQueries(store.db.dialect);
              const args = [envelope.createdAt, id, id];
              const mode = await store.db.query(queries.mode).all(...args);
              const failures = await store.db.query(queries.failures).all(...args);
              if (await store.ownsForemanClaim(id, claimToken)) return foremanTurnDiagnostics([...mode, ...failures], id);
            },
            readOnly: readOnlyResult,
            resultRunId: readOnlyResult && typeof message?.metadata.run_id === "string" ? message.metadata.run_id : undefined,
          },
          this.options.foremanFetch,
          !projectId && register ? async (input) => {
            const registered = await register(input);
            if (registered) projectSystem.set(registered.projectId, registered.systemId);
            return registered;
          } : undefined,
        );
      }
      const providerBase = credential?.baseUrl ?? profile.base_url ?? "";
      const ephemeralKimiSession = definition.id === "kimi-code" && Boolean(credential?.value && providerBase);
      persistentSession = !ephemeralKimiSession && definition.supportsResume;
      resumeId = persistentSession ? execution.resumeId : undefined;
      const platformContractRoot = directory ? writePlatformContract(directory, "foreman", locale) : undefined;
      const recovering = envelope.businessReason === "worker-stale-recovered";
      const history = resumeId && recovering ? [] : (await store.listForemanTalkHistory({
        projectId, systemId, conversationId: conversation, excludeMessageId: claimed.messageId, inboxId: id, followUp: envelope.businessReason === "appended",
      }))
        .map(({ role, body }) => ({ role, body: redactForemanText(body, credential?.value) }));
      const system = systemId ? await store.getBusinessSystem(systemId) : undefined;
      const decisionRows = await store.listForemanDecisions(foremanPlanScope({ business_system_id: systemId, project_id: projectId }), conversation);
      const decisionState = foremanDecisionContext(decisionRows);
      const architecture = system ? readBusinessArchitecture(system) : undefined;
      const architectureValidation = architecture ? validateBusinessArchitecture(architecture, await store.listBusinessUnits(architecture.systemId)) : { errors: [], warnings: [] };
      const executionState = typeof metadata.run_id === "string" ? metadata.run_id : "not_started";
      const decisionPrompt = promptText(locale, "foreman.decisionState", {
        confirmedDecisions: JSON.stringify(decisionState.confirmedDecisions), pendingDecisions: JSON.stringify(decisionState.pendingDecisions),
        architectureWarnings: JSON.stringify([...architectureValidation.warnings, ...(architecture ? [] : ["PRODUCTION_ARCHITECTURE_UNDECLARED"]) ]), executionState,
      });
      const waits = systemId && !readOnlyResult ? await foremanActionContext(store.db, {
        systemId, projectId, metadata, credential: credential?.value,
      }) : [];
      const references = Array.isArray(metadata.references) ? metadata.references.slice(0, 16) : [];
      const context = systemId || projectId || references.length ? promptText(locale, "foreman.referenceContext", {
        context: redactForemanText(JSON.stringify({ businessSystemId: systemId, projectId, references, runId: metadata.run_id, unitRunId: metadata.unit_run_id, waits, fault }), credential?.value),
      }) : "";
      const appendToInboxId = typeof metadata.append_to_inbox_id === "string" ? metadata.append_to_inbox_id : undefined;
      const appendedSession = appendToInboxId ? await store.getForemanMessage(appendToInboxId) : undefined;
      const currentMessage = metadata.constitution_draft === true && mailbox && !planMode && !readOnlyResult
        ? redactForemanText(foremanConstitutionPrompt(locale, id, claimed.text, (await store.getPlatformRecord(constitutionDraftKey))?.value), credential?.value)
        : promptText(locale, "foreman.currentMessage", { message: redactForemanText(claimed.text, credential?.value) });
      const task = composeForemanTask(locale, {
        history, appended: appendedSession ? redactForemanText(appendedSession.text, credential?.value) : undefined,
        current: currentMessage, reference: context, summary: external?.systemId, source: sourceTask, decision: arbitration || external ? "" : decisionPrompt, question: originalQuestion,
      });
      const contract = foremanContract(locale, {
        mode: readOnlyResult ? "result" : planMode ? "plan" : "execute",
        mailbox: !!mailbox, mounted: !!platformContractRoot, container: !!profile.image, intake: metadata.source === "project-intake",
        authored: !!(workspace && this.options.captureProjectSource), development: !!this.options.machineDevelopment,
      });
      if (!await store.ownsForemanClaim(id, claimToken)) return;
      const recordOfficialSession = async (sessionId: string) => {
        if (recovering && resumeId && sessionId !== resumeId) throw new Error("foreman-session-resume-mismatch");
        if (persistentSession && !await store.saveForemanExecutionSession(id, claimToken, sessionId)) throw new Error("foreman-execution-claim-lost");
        officialSessionId = sessionId;
      };
      const priorMode = resumeId ? (await store.getPlatformRecord(foremanNativeModeKey(cursor, profile.runtime, resumeId)))?.value.mode : undefined;
      if (!await store.ownsForemanClaim(id, claimToken)) return;
      const requestSession = (attemptResumeId?: string, requireResume = false) => turn.start(transport, {
        task,
        contract, promptLocale: locale,
        model: profileText(profile, "model", ""),
        requireModelSelection: Boolean(profile.model),
        thinkingEffort: typeof profile.thinking_effort === "string" ? profile.thinking_effort : undefined,
        contextTokens: profileNumber(profile, "context_tokens", 500000),
        cwd: !profile.image && workspace ? workspace : this.options.cwd ?? harnessControlPlaneRoot,
        containerImage: typeof profile.image === "string" ? profile.image : undefined,
        network: foremanContainerNetwork(profile.image, profile.network),
        egressBaseUrl: typeof profile.base_url === "string" ? profile.base_url : undefined,
        trustedForeman: Boolean(profile.image),
        foremanManagement: Boolean(mailbox && !planMode && !readOnlyResult && !arbitration && !external),
        foremanResearch: planMode && Boolean(profile.image),
        ...(planMode ? { foremanMode: "plan" } : {}),
        foremanWorkspace: !readOnlyResult && profile.image ? workspace : undefined,
        projectSources: sources.mounts,
        foremanHome,
        env: { ...(credential ? { [credential.variable]: credential.value } : {}), ...harnessEndpointEnv(definition, providerBase),
          ...(tmp ? { TMPDIR: tmp, TEMP: tmp, TMP: tmp } : {}),
          ...(workspace ? { MAO_FOREMAN_WORKSPACE: profile.image ? "/workspace" : workspace } : {}) },
        foremanMailbox: mailbox?.root,
        platformContractRoot,
        nativeToolPassthrough: !external,
        externalForeman: Boolean(external),
        resumeId: attemptResumeId,
        requireSessionResume: requireResume || Boolean(recovering && attemptResumeId),
        continueTruncatedText: !planning && !readOnlyResult,
        ...(persistentSession ? { onOfficialSession: recordOfficialSession } : {}),
        ...(useAcp && (planMode || metadata.foreman_mode === "default" || executingPlan || typeof priorMode === "string") ? {
          foremanMode: planMode ? "plan" : "default",
          foremanPreviousMode: typeof priorMode === "string" ? priorMode : undefined,
          onForemanPreviousMode: async (mode: string, sessionId: string) => {
            await store.setPlatformRecord(foremanNativeModeKey(cursor, profile.runtime, sessionId), { mode });
          },
          onForemanPlanReview: (body: string) => plan.review(body),
        } as const : {}),
      });
      let text = "";
      let failure: string | undefined;
      const consumeSession = async (session: Awaited<ReturnType<typeof turn.start>>) => {
        if (session.officialSessionId && session.officialSessionId !== officialSessionId) await recordOfficialSession(session.officialSessionId);
        let currentFailure: string | undefined;
        const captureTrace = foremanTraceCapture(value => credential?.value ? value.replaceAll(credential.value, "[REDACTED]") : value);
        const privateTool = privateA2ATool();
        const toolNames = new Map<string, string>();
        for await (const event of turn.events(session)) {
          if (!await store.ownsForemanClaim(id, claimToken)) return "foreman-claim-lost";
          if (event.sessionId && event.sessionId !== officialSessionId) await recordOfficialSession(event.sessionId);
          const permissionMode = event.type === "record" && !event.raw ? foremanPermissionMode(event.metadata?.foremanPermissionMode) : undefined;
          if (permissionMode) {
            await store.appendEvent("foreman.session.permission.mode", { inboxId: id, permissionMode });
            continue;
          }
          if (event.type === "tool.started" || event.type === "tool.finished") {
            const receipt = harnessForemanToolReceipt(event, toolNames);
            const detail = !privateTool(event) && receipt.diagnosticSource === "harness_tool" ? captureTrace(event) : undefined;
            await store.appendEvent(`foreman.session.${event.type}`, { inboxId: id, ...receipt, ...(detail && { detail }) });
            continue;
          }
          if (event.type === "operator.signal") {
            if (external || arbitration || message?.metadata.execution_fault === true) continue;
            const metadata = event.metadata ?? {};
            const question = foremanQuestionFromSignal({
              ...metadata,
              ...(typeof metadata.summary !== "string" && typeof event.text === "string" ? { summary: event.text } : {}),
            }, true);
            if (question && (await createQuestionCard(question)).paused) {
              await turn.close();
              return "foreman-question";
            }
          }
          if (event.type === "plan.update" && event.plan) {
            await plan.observeUpdate(event.plan);
          }
          if (event.type === "text.delta") {
            const delta = redactor.write(eventText(event));
            if (delta) {
              text += delta;
              await plan.observeText(text);
              // Persist Harness prose for diagnostics. Only settlement can publish a resource outcome.
              await store.appendEvent(handlingResourceRequest ? "foreman.session.text.delta" : "foreman.reply.delta",
                { inboxId: id, sessionId: session.id, businessSystemId: systemId, projectId, text: delta });
            }
          }
          if (event.type === "session.failed" || harnessEventOfficialFailure(event) || harnessEventTransportFailure(event)) {
            currentFailure = redactForemanText(harnessFailureReason(event), credential?.value);
            break;
          }
          if (!useAcp && definition.id === "codex" && event.metadata?.type === "turn.completed") break;
        }
        if (mailbox?.questionPending) return "foreman-question";
        return currentFailure;
      };
      let session: Awaited<ReturnType<typeof turn.start>> | undefined;
      try {
        session = await requestSession(resumeId);
        failure = await consumeSession(session);
      } catch (error) {
        failure = redactForemanText(error instanceof Error ? error.message : String(error), credential?.value);
      }
      if (failure === "foreman-question") return;
      if (mailbox?.faultRetryAccepted || mailbox?.rebuildAccepted) failure = undefined;
      if (session?.reportedCost && !await store.recordHarnessCostReceipt("foreman", id, claimToken, session.reportedCost)) return;
      await turn.close();
      if (failure) {
        await this.options.store.failForemanMessage(id, failure, claimToken, Boolean(persistentSession && definition.supportsResume && (officialSessionId ?? resumeId)));
        return;
      }
      if (!mailbox?.faultRetryAccepted && !mailbox?.rebuildAccepted) await mailbox?.flush();
      if (!mailbox?.faultRetryAccepted && !mailbox?.rebuildAccepted) await mailbox?.recoverRepair();
      if (mailbox?.rebuildAccepted) text = renderPrompt("foreman.feedback-rebuild-accepted", locale);
      else if (mailbox?.faultRetryAccepted) text = renderPrompt("foreman.feedback-retry-accepted", locale);
      else text += redactor.finish();
      await plan.complete(text);
      let projectSourceReady = false;
      if (plan.canWrite && sourceWait && projectId && this.options.prepareSources) {
        const project = await store.getProject(projectId);
        if (project && project.businessSystemId === systemId) {
          const declared = { ...project, sources: await store.listProjectSources(project.id) };
          if (workspace && this.options.factoryRoot) {
            for (const source of adoptForemanCheckouts(declared, workspace, this.options.factoryRoot)) {
              await store.appendEvent("foreman.source.adopted", source);
            }
          }
          projectSourceReady = await verifyForemanProjectSources(declared, this.options.prepareSources);
        }
      }
      const applied = plan.canWrite && (sourceWait ? projectSourceReady : Boolean(mailbox?.operationCount));
      const reply = await store.replyForemanMessage(id, plan.reply(text).trim() || foremanNotice("done", locale), {
        harness: definition.id, session_id: officialSessionId, ...(planning && { foreman_mode: "plan" }),
      }, claimToken,
        applied ? "applied" : sourceWait ? "blocked_input" : "no_change", persistentSession ? officialSessionId : undefined, projectSourceReady, mailbox?.recoveryReason, locale);
      const runId = message?.metadata.run_id;
      const unitRunId = message?.metadata.unit_run_id;
      if (handlingResourceRequest || mailbox?.rebuildAccepted) {
        if (reply?.envelope.businessReason === "operator-resource-queued" && typeof runId === "string") {
          void this.onProgress?.(runId).catch(() => undefined);
        }
        return;
      }
      if (plan.canWrite && reply && (applied || message?.metadata.signal_kind === "permission_request")
        && message?.metadata.signal_id && typeof runId === "string" && typeof unitRunId === "string") {
        const resumed = await this.options.store.resumeForemanAction(runId, unitRunId, id);
        if (resumed) void this.onProgress?.(runId).catch(() => undefined);
      }
    } catch (error) {
      await turn.close();
      if (!this.closed) {
        const reason = redactForemanText(error instanceof Error ? error.message : String(error), credential?.value);
        await this.options.store.failForemanMessage(id, reason, claimToken, Boolean(persistentSession && (officialSessionId ?? resumeId)));
      }
    } finally {
      clearInterval(lease);
      this.turns.delete(id);
      await Promise.allSettled([turn.close(), mailbox?.stop()]);
      try { mailbox?.remove(); } finally { sources.close(); }
      if (!this.closed && message?.metadata.source === "production-stage-review") {
        const origin = await this.options.store.setupReviewOriginId(id);
        if (origin && (await this.options.store.getForemanMessage(origin))?.status === "queued") void this.dispatchRetry(origin);
      }
    }
  }

  private async runObjectivePlan(id: string, objective: NonNullable<Awaited<ReturnType<AsyncBusinessStore["getObjectiveCycleInbox"]>>>, profile?: AsyncHarnessProfile) {
    const { store, commitObjectivePlan } = this.options;
    const locale = getActivePlatformSettings().promptLocale;
    const claimToken = randomUuid();
    if (!objective.active) {
      if (objective.committedPlan) {
        if (await store.claimForemanMessage(id, claimToken)) {
          await store.replyForemanMessage(id, foremanNotice("plan", locale, objective.state), { plan_asset: objective.committedPlan }, claimToken, "applied");
        }
      } else await store.cancelForemanMessage(id);
      return;
    }
    if (!commitObjectivePlan || !profile || !(isOfflineObjectiveProfile(profile) || isLocalObjectiveProfile(profile)) || !await this.options.objectivePlanningEnabled?.()) return;
    if (this.options.prepareHarnessImage && !await this.options.prepareHarnessImage(profile, { frozen: true })) return;
    if (store.harnessHost && isLocalObjectiveProfile(profile)) {
      if (!await store.claimForemanExecution(id,claimToken,{systemId:objective.objectiveId},profile,
        await store.getHarnessProfileSecretRef(profile.id),undefined,true)) return;
    } else if (!await store.claimForemanMessage(id, claimToken)) return;
    const turn = turnFor(profile);
    this.turns.set(id, turn);
    const lease = setInterval(() => {
      void store.touchForemanClaim(id, claimToken).then((owned) => { if (!owned) return turn.close(); }).catch(() => turn.close());
    }, 30_000);
    try {
      await this.options.ensureRuntime?.();
      if (!await store.ownsForemanClaim(id, claimToken) || !(await store.getObjectiveCycleInbox(id))?.active) return;
      const contract = renderPrompt("foreman.objective-plan", locale, {
        objectiveId: objective.objectiveId, cycleId: objective.cycleId,
        environment: isLocalObjectiveProfile(profile) ? "local" : "offline",
        workEnabled: String(this.options.objectiveWorkEnabled?.() === true),
      });
      const plan = await runOfflineObjectiveHarness(turn, profile, objective.context, contract, this.options);
      const result = await commitObjectivePlan({ inboxId: id, cycleId: objective.cycleId, claimToken }, plan, offlineObjectiveProfileDigest(profile));
      await store.replyForemanMessage(id, foremanNotice("plan", locale, result.state), { plan_asset: result.plan_asset }, claimToken, "applied");
    } catch {
      await store.failForemanMessage(id, "objective-planner-failed", claimToken);
    } finally {
      clearInterval(lease);
      this.turns.delete(id);
      await turn.close();
    }
  }
}

/** Promise-only Operator dispatcher. It owns each claimed execution until it settles. */
export class AsyncOperatorCoordinator {
  private readonly active = new Map<string, Promise<void>>();
  private readonly pending = new Set<string>();
  private readonly claims = new Map<string, Map<string, { unitRunId: string; controller: AbortController; done: Promise<void> }>>();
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
    const claims = [...this.claims.get(runId)?.values() ?? []];
    for (const claim of claims) claim.controller.abort();
    await Promise.all(claims.map(claim => claim.done));
  }

  async cancelUnitRun({ runId, unitRunId, sessionId }: { runId: string; unitRunId: string; sessionId: string }): Promise<void> {
    const claim = this.claims.get(runId)?.get(sessionId);
    if (claim?.unitRunId !== unitRunId) return;
    claim.controller.abort();
    await claim.done;
  }

  async close(): Promise<void> {
    this.closed = true;
    await Promise.all([...this.claims.keys()].map(runId => this.cancelRun(runId)));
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
    if (!run || run.status === "cancelled" || run.status === "completed" || run.status === "paused" || this.closed) return false;
    const { edges, dispatchAllowed } = await store.getBusinessRunPlan(runId);
    if (!dispatchAllowed) return false;
    await store.resumeHarnessRuns({ runId });
    const runs = await store.listUnitRuns(runId);
    const units = new Map(runs.map((unitRun) => [unitRun.unitId, unitRun]));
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
      const execution = await store.prepareUnitExecution(queued).catch(async error=>{
        if(!(error instanceof FactoryError) || !error.code.startsWith("PRODUCTION_RELEASE_"))throw error;
        progressed=Boolean(await store.completeUnitRun(queued.id,"blocked",[],error.code,undefined,[],queued.attempt))||progressed;
        return null;
      });
      if(execution===null)continue;
      const unit = execution?.unit;
      if (!unit || unit.status === "archived" || (unit.kind === "operator" && !unit.projectId && !isDeveloperOperator(unit))) {
        const claim = waitingForHarness ? await store.claimUnitRun(runId, queued.unitId, randomUuid()) : undefined;
        progressed = Boolean(await store.completeUnitRun(queued.id, "blocked", [], "business-unit-unavailable", claim?.sessionId)) || progressed;
        continue;
      }
      const profile = execution.profile;
      const pendingReason = unit.kind === "machine" && !this.options.machine ? "machine-dispatcher-not-configured"
        : unit.kind === "operator" && unit.metadata.operator_mode !== "script" && !profile
          ? execution.bindingFailure ?? "operator-harness-not-configured"
          : undefined;
      if (pendingReason) {
        if (queued.status === "queued") {
          if (execution.bindingEvidence) await store.appendEvent("operator.binding.evaluated", { runId,
            unitRunId: queued.id, attempt: queued.attempt, ...execution.bindingEvidence });
          const waiting = await store.completeUnitRun(queued.id, "waiting_resources", [], pendingReason, undefined, [], queued.attempt);
          if (waiting && typeof pendingReason === "object" && this.foreman) {
            const inboxId = await store.operatorFaultInbox(waiting.id, waiting.attempt);
            if (inboxId) void this.foreman.dispatch(inboxId).catch(() => undefined);
          }
        }
        continue;
      }
      // A paused run keeps its official Harness session in the execution snapshot.
      // Treat that persisted cursor as resumable work and require the Harness to
      // restore it instead of silently starting a fresh session.
      const recovering = queued.error === "worker-stale-recovered" || Boolean(execution.resumeId);
      const remote = profile && await operatorRoute(this.options,unit);
      const prepared = !remote && profile && this.options.prepareHarnessImage
        ? await this.options.prepareHarnessImage(profile, { frozen: recovering || Boolean(execution.resumeId || execution.checkpointEngine) })
        : profile;
      if ((profile && !prepared) || this.closed) continue;
      if (!remote && prepared?.execution_mode === "trusted_container" && !prepared.image && !this.options.spawn && !this.options.acpSpawn) continue;
      const claimId = randomUuid();
      const claimed = await store.claimUnitRun(runId, queued.unitId, claimId, predecessors.flatMap(({ outputs }) => outputs),
        profile && prepared && this.options.prepareHarnessImage ? { expected: execution, prepared, expectedError: queued.error } : undefined, queued.attempt,
        {remote:!!remote,checkpointHandoff:!!(this.options.deepSeekHandoff&&this.options.deepSeekCheckpointRoot)})
        .catch(async error=>{
          if(!(error instanceof FactoryError) || !error.code.startsWith("PRODUCTION_RELEASE_"))throw error;
          progressed=Boolean(await store.completeUnitRun(queued.id,"blocked",[],error.code,undefined,[],queued.attempt))||progressed;
          return undefined;
        });
      if (claimed) {
        if (execution.bindingEvidence) await store.appendEvent("operator.binding.evaluated", { runId,
          unitRunId: claimed.id, attempt: claimed.attempt, ...execution.bindingEvidence });
        progressed = true;
        workers.push(this.execute(claimed, claimId, recovering,remote));
      }
    }
    const results = await Promise.allSettled(workers);
    const failed = results.find((entry): entry is PromiseRejectedResult => entry.status === "rejected");
    if (failed) throw failed.reason;
    return progressed;
  }

  private async execute(claimed: UnitRun, claimId: string, recovering: boolean,remote:Awaited<ReturnType<typeof operatorRoute>>): Promise<void> {
    const store = this.options.store;
    const controller = new AbortController();
    const active = this.claims.get(claimed.runId) ?? new Map();
    this.claims.set(claimed.runId, active);
    let finish!: () => void;
    const done = new Promise<void>((resolve) => { finish = resolve; });
    active.set(claimId, { unitRunId: claimed.id, controller, done });
    if (this.options.authoredMachines?.perceptionRuntime) {
      controller.signal.addEventListener("abort", () => this.options.authoredMachines?.perceptionRuntime?.release({
        runId: claimed.runId, unitRunId: claimed.id, attempt: claimed.attempt,
      }), { once: true });
    }
    if (this.closed) controller.abort();
    const verifyOwnership = async () => {
      controller.signal.throwIfAborted();
      if (!await store.ownsUnitRunClaim(claimed.id, claimId)) {
        controller.abort(new Error("unit-run-claim-lost"));
      }
      controller.signal.throwIfAborted();
    };
    let polling = false;
    let lastHeartbeat = store.clock.now().getTime();
    const timer = setInterval(() => {
      if (polling || controller.signal.aborted) return;
      polling = true;
      void verifyOwnership().then(async () => {
        const now = store.clock.now().getTime();
        if (now - lastHeartbeat < 30_000) return;
        await store.touchUnitRunClaim(claimed.id, claimId);
        lastHeartbeat = now;
      }).catch(() => undefined).finally(() => { polling = false; });
    }, 1_000);
    try {
      controller.signal.throwIfAborted();
      const execution = await store.getUnitExecution(claimed.id);
      if (!execution) throw new Error("unit-execution-plan-unavailable");
      await verifyOwnership();
      const { unit, profile } = execution;
      if (unit.kind === "machine" && this.options.machine) {
        await this.options.machine(claimed.runId, claimed.id, store, claimId, controller.signal);
        await store.completeUnitRun(claimed.id, "failed", [], "machine-dispatcher-produced-no-outcome", claimId);
      } else if (unit.kind === "operator" && unit.metadata.operator_mode === "script") {
        await this.executeScript(claimed, unit, claimId, controller.signal, verifyOwnership, execution.revision);
      } else if (profile && remote) {
        if (unit.metadata.capabilityPlan !== undefined) throw new Error("CAPABILITY_REMOTE_UNAVAILABLE");
        if (execution.resumeId || execution.checkpointEngine) throw new Error("operator-native-session-host-bound");
        const {model}=operatorModelSelection(unit,profile);
        if (!model) throw new Error("operator-model-invalid");
        const definition=resolveOfficialHarness(profile.runtime);
        if (!definition || (!this.options.spawn && !this.options.acpSpawn &&
          !(getActivePlatformSettings().acp.enabled[definition.id] ?? definition.id==="codex"))) throw new Error("harness-disabled");
        const outputs=await runRemoteOperator({store,unit,claimed,route:remote,runtime:profile.runtime,model,claim:claimId,a2a:this.options.a2a,
          signal:controller.signal,maxTurns:profile.max_turns??profile.maxTurns,machines:this.options.authoredMachines,log:(name,data)=>store.appendEvent(name,data),
          report:(data,refs)=>this.reportSignal(unit,claimed,data,"harness",claimId,refs)});
        if (outputs) {
          await verifyOwnership();
          await store.completeUnitRun(claimed.id,"completed",outputs,undefined,claimId);
        }
      } else if (profile) {
        let restore = recovering;
        while (await this.executeOperator(claimed, execution, claimId, profile, controller.signal, restore, verifyOwnership) === "repair") {
          await verifyOwnership();
          restore = false;
          execution.resumeId = undefined;
        }
      }
    } catch (error) {
      if (!controller.signal.aborted) await store.completeUnitRun(claimed.id, "failed", [], error instanceof Error ? error.message : "worker-failed", claimId);
    } finally {
      clearInterval(timer);
      try {
        await store.requeueAfterSecretUpdate(claimed.id, claimId);
      } finally {
        try {
          await store.db.query("DELETE FROM business_recycle_claims WHERE run_id=? AND session_id=?").run(claimed.runId, claimId);
        } finally {
          active.delete(claimId);
          if (!active.size) this.claims.delete(claimed.runId);
          finish();
        }
      }
    }
  }

  private async reportSignal(unit: BusinessUnit, claimed: UnitRun, data: Record<string, unknown>,
    source: "harness" | "script", claimId: string, outputs: Set<string>): Promise<boolean> {
    const prior = await this.options.store.getOperatorQuestionAnswers(claimed.id, claimed.attempt);
    const input = operatorSignalForTurn(unit, claimed, source, data, prior.length,
      (await this.options.store.db.query<{ reason: string }>("SELECT reason FROM operator_programs WHERE unit_run_id=? AND attempt=? AND status='needs_agent'").get(claimed.id, claimed.attempt))?.reason);
    const outcome = await this.options.store.recordOperatorSignalAndWake({ ...input }, claimId,
      input.requiresAction ? "waiting-foreman-action" : undefined, [...outputs]);
    if (!outcome.signal.id) throw new Error("operator-signal-claim-lost");
    if (!input.requiresAction) return false;
    if (outcome.duplicate) {
      if (outcome.envelope?.status === "cancelled" || outcome.signal.status === "cancelled") throw new Error("foreman-action-cancelled");
      if (outcome.signal.status === "denied" || outcome.signal.status === "resolved") {
        throw new Error(input.kind === "permission_request" ? "permission-request-already-answered" : "operator-signal-already-answered");
      }
    }
    if (!outcome.envelope) throw new Error("operator-signal-missing-inbox");
    if (!outcome.duplicate && this.foreman && outcome.envelope.status === "queued") void this.foreman.dispatch(outcome.envelope.id).catch(() => undefined);
    return true;
  }

  private async executeScript(claimed: UnitRun, unit: BusinessUnit, claimId: string, signal: AbortSignal, verifyOwnership: () => Promise<void>, revision?: UnitExecution["revision"]) {
    const { store } = this.options;
    const script = unit.metadata.script as { source?: unknown } | undefined;
    if (typeof script?.source !== "string" || !script.source.trim()) throw new Error("operator-script-not-configured");
    const provider = this.options.scriptProvider?.();
    if (!provider) throw new Error("operator-script-runtime-unavailable");
    const local = provider.name === "local";
    try { await this.options.ensureRuntime?.(); }
    catch { throw new Error("operator-script-runtime-unavailable"); }
    const { runId, id: unitRunId } = claimed;
    const { projectId, businessSystemId, id: unitId } = unit;
    const project = projectId ? await store.getProject(projectId) : undefined;
    if (projectId && project?.businessSystemId !== businessSystemId) throw new Error("operator-project-unavailable");
    const sources = projectId ? await store.listProjectSources(projectId) : [];
    const materials = await store.resolveBusinessRunMaterialRefs(businessSystemId, runId, claimed.inputs);
    const grants = [
      ...await store.artifactFileGrants(materials.flatMap(({ record, upstream }) => record && !upstream ? [record.id] : []), businessSystemId),
      ...materials.flatMap(({ upstreamFiles }) => upstreamFiles ?? []),
    ];
    const upstreamRefs = materials.flatMap(({ ref, record, upstream }) => upstream && record ? [ref] : []);
    const developer = isDeveloperOperator(unit);
    const stage = this.options.materialStage?.();
    let prepared: PreparedProjectSources | undefined;
    let mailbox: OperatorMailbox | undefined;
    let inside: InsideSession | undefined;
    let machineWorkspace: string | undefined;
    const tools = createOperatorTools({
      clock: store.clock, ...this.options.chrome, container: !local, managedImage: !local,
      outputDirectory: () => undefined, verify: verifyOwnership,
      printed: (receipt) => store.appendEvent("operator.tool.html.printed", { runId, unitRunId, ...receipt }),
    });
    const stop = () => tools.close();
    signal.addEventListener("abort", stop, { once: true });
    try {
      if (project && sources.length) {
        prepared = await this.options.prepareSources?.({ ...project, sources }, { strict: true, cloneRepositories: false, native: local });
        if (!prepared) throw new Error("project-source-unavailable");
      }
      if (grants.length && !stage) throw new Error("operator-material-stage-unavailable");
      const mounted = await stage?.prepareInputs(grants, { native: local });
      const positions = new Map(mounted?.files.map(({ artifactId, position, containerPath, localPath }) => [artifactId + ":" + position, local ? localPath : containerPath]));
      const machines = (await Promise.all((await store.listUnitRuns(runId)).map(async ({ unitId, id }) => {
        const machine = await store.getBusinessUnit(unitId);
        return projectId && machine?.kind === "machine" && machine.projectId === projectId
          ? { id: machine.id, name: machine.name, unitRunId: id } : undefined;
      }))).filter(machine => machine !== undefined);
      const machineIds = new Set(machines.map(({ id }) => id));
      if (developer && this.options.machineDevelopment) {
        machineWorkspace = mkdtempSync(join(tmpdir(), "mao-machine-workspace-"));
        if (!local) chmodSync(machineWorkspace, 0o777);
      }
      const machineOutputs = new Set(claimed.outputs);
      const taskContext: OperatorTaskContext = { files: mounted?.files, script:true };
      const assignment = await operatorDispatchTask(this.options.authoredMachines, store, unit, claimed, taskContext);
      inside = taskContext.inside = await prepareInside({ applications:this.options.applications, synchronous:false, root:this.options.factoryRoot,store,operator:unit,
        attempt:claimed,primaryMachineId:assignment.primaryMachineId,native:false,script:true,
        ...(this.options.machineDevelopment && assignment.primaryMachineId && { runtime: { machineId: assignment.primaryMachineId,
          transition: (type, details) => this.options.machineDevelopment!.transitionRuntimeLifecycle(assignment.primaryMachineId!, type, details),
          acquire: (machineId, kind, releaseId, configurationRef) => this.options.machineDevelopment!.acquireCapabilityRuntime(machineId, kind, releaseId, configurationRef) } }),
        active: async () => !signal.aborted && await store.ownsUnitRunClaim(claimed.id,claimId)});
      const calls = operatorMachines(this.options.authoredMachines, store, unit, claimed, claimId,
        async () => !signal.aborted && await store.ownsUnitRunClaim(unitRunId, claimId),
        (event, data) => store.appendEvent(event, data), this.options.machineDevelopment ? {
          service: this.options.machineDevelopment,
          ...(machineWorkspace && { workspace: { root: machineWorkspace, container: !local, target: local ? undefined : machineWorkspaceTarget } }),
        } : undefined,
        async ({ machine, caller, result, products }) => {
          const refs = await store.recordMachineOutputs({ machineId: machine.id, operatorId: caller.unitId, runId: caller.runId,
            unitRunId: caller.unitRunId, attempt: claimed.attempt, callId: result.callId, revisionId: result.revisionId, ownershipDigest: result.ownershipDigest, configurationTaskRef: result.configurationTaskRef, products });
          refs.forEach((ref) => machineOutputs.add(ref));
        }, this.options.researchBrowser, taskContext, this.options.a2a);
      mailbox = openOperatorMailbox(async (args) => {
        await verifyOwnership();
        await this.reportSignal(unit, claimed, args, "script", claimId, machineOutputs);
      }, calls, tools);
      const contractRoot = writePlatformContract(join(mailbox.root, "platform"), "script");
      const mounts: Mount[] = [
        { source: join(mailbox.root, "requests"), target: operatorMailboxTarget + "/requests", readonly: false },
        { source: join(mailbox.root, "responses"), target: operatorMailboxTarget + "/responses", readonly: true },
        { source: contractRoot, target: platformContractTarget, readonly: true },
      ];
      for (const { source, index } of prepared?.mounts ?? []) mounts.push({ source, target: projectSourceRoot + "/" + index, readonly: true });
      for (const { source, index } of mounted?.mounts ?? []) mounts.push({ source, target: materialInputRoot + "/" + index, readonly: true });
      if (machineWorkspace) mounts.push({ source: machineWorkspace, target: machineWorkspaceTarget, readonly: false });
      const permissionFeedback = await store.getOperatorPermissionFeedback(unitRunId);
      const questionAnswers = await store.getOperatorQuestionAnswers(claimed.id, claimed.attempt);
      const input = {
        version: 1, runId, unit: { id: unitId, name: unit.name, projectId, businessSystemId },
        ...(project ? { project: { id: project.id, name: project.name, requirements: effectiveOperatorRequirements(project.metadata.requirements, revision),
          sources: prepared?.facts ?? projectSourceFacts({ ...project, sources }, false) } } : { requirements: unit.metadata.requirements }),
        productionTask: { ...assignment, ...(inside && {capabilities:inside.summary()}) },
        inputs: claimed.inputs, machines, ...(permissionFeedback.length ? { permissionFeedback } : {}),
          ...(questionAnswers.length ? { questionAnswers, previousOutputs: claimed.outputs } : {}),
        materials: materials.map(({ ref, record }) => ({ ref, record: record && {
          id: record.id, kind: record.kind, record_type: record.recordType, title: record.title,
          description: record.description, summary: record.summary, purpose: record.purpose,
          files: record.files?.map(({ ref, path, mediaType, digest }, index) => ({
            ref, path, mediaType, digest, [local ? "localPath" : "containerPath"]: positions.get(record.id + ":" + index),
          })),
        } })),
      };
      await verifyOwnership();
      const output = await runOperatorScript(provider, script.source, input, {
        MAO_OPERATOR_MODE: "script", MAO_BUSINESS_SYSTEM_ID: businessSystemId,
        MAO_SCRIPT_INPUT_FILE: operatorScriptInputPath,
        [operatorMailboxEnv]: local ? mailbox.root : operatorMailboxTarget, [platformContractEnv]: local ? contractRoot : platformContractTarget,
        ...(projectId ? { MAO_PROJECT_ID: projectId } : {}),
        ...(machineWorkspace ? { MAO_MACHINE_WORKSPACE: machineWorkspaceTarget } : {}),
      }, mounts, signal);
      await verifyOwnership();
      await mailbox.stop();
      for (const line of output.split(/\r?\n/u)) {
        let value: Record<string, unknown>;
        try { value = JSON.parse(line); } catch { continue; }
        if (!value || typeof value !== "object" || Array.isArray(value)) continue;
        if (value.type === "mao.machine_call") {
          const call = scriptMachineCall(value, machineIds);
          if (call) {
            const { phase, ...detail } = call;
            await verifyOwnership();
            await store.appendEvent(`operator.script.call.${phase}`, {
              ...detail, runId, unitRunId, unitId, businessSystemId, projectId, sessionId: claimId, attempt: claimed.attempt,
            });
          }
          continue;
        }
        if (value.type === "mao.signal" || value.type === "mao.operator_signal" || value.type === "operator.signal") {
          if (await this.reportSignal(unit, claimed, value, "script", claimId, machineOutputs)) return;
          continue;
        }
        if (value.type === "mao.record") throw new Error("operator-direct-product-forbidden");
        if (value.type !== undefined) continue;
      }
      await verifyOwnership();
      await store.completeUnitRun(unitRunId, "completed", [...machineOutputs], undefined, claimId);
    } finally {
      signal.removeEventListener("abort", stop);
      tools.close();
      try { await mailbox?.stop(); } finally {
        await inside?.close();
        mailbox?.remove();
        if (machineWorkspace) rmSync(machineWorkspace, { recursive: true, force: true, maxRetries: 3 });
        try { stage?.close(); } finally { prepared?.close(); }
      }
    }
  }

  private async executeOperator(claimed: UnitRun, execution: UnitExecution, claimId: string, profile: Profile, signal: AbortSignal, recovering: boolean, verifyOwnership: () => Promise<void>): Promise<void | "repair"> {
    const store = this.options.store;
    const { unit, credentialRef: configuredRef, revision } = execution;
    const projectId = unit.projectId;
    const developer = isDeveloperOperator(unit);
    const credentials: Record<string, string> = Object.create(null);
    const requested = new Map<string, string | undefined>();
    let signalWaiting = false;
    const waitForResources = async () => {
      const request = businessResourceSignal(unit, claimed, requested);
      const pending = await store.recordOperatorSignalAndWake({ ...request, dedupeKey: `${claimed.id}:resource:${claimId}` }, claimId, "waiting-foreman-action");
      if (!pending.duplicate && pending.envelope && this.foreman) void this.foreman.dispatch(pending.envelope.id).catch(() => undefined);
    };
    const turn = turnFor(profile);
    const stop = () => { tools.close(); void turn.close(); };
    let inside: InsideSession | undefined;
    let mailbox: OperatorMailbox | undefined;
    let machineWorkspace: string | undefined;
    let stage: ReturnType<typeof createMaterialFileStage> | undefined;
    const tools = createOperatorTools({
      clock: store.clock,
      ...this.options.chrome,
      container: Boolean(profile.image),
      managedImage: profile.image_origin === "managed",
      outputDirectory: () => undefined,
      projectSources: () => sourceMounts,
      verify: async () => {
        if (signal.aborted || !await store.ownsUnitRunClaim(claimed.id, claimId)) {
          throw new FactoryError("OPERATOR_TOOL_CLAIM_LOST", "本次执行已结束，无法调用工具");
        }
      },
      printed: (receipt) => store.appendEvent("operator.tool.html.printed", { runId: claimed.runId, unitRunId: claimed.id, ...receipt }),
    });
    signal.addEventListener("abort", stop, { once: true });
    let nativeInputStage: ReturnType<typeof createMaterialFileStage> | undefined;
    let sourceMounts: PreparedProjectSources | undefined;
    let delegation: Awaited<ReturnType<typeof prepareOperatorCredentialDelegation>>;
    const skills = this.options.skills;
    const skillScope = { runId: claimed.runId, unitRunId: claimed.id, attempt: claimed.attempt, unitId: unit.id, businessSystemId: unit.businessSystemId };
    try {
      if (profile.image && this.options.ensureRuntime) {
        try { await turn.wait(this.options.ensureRuntime()); }
        catch {
          await store.completeUnitRun(claimed.id, "waiting_resources", [], "operator-runtime-unavailable", claimId);
          return;
        }
      }
      const project = projectId ? await store.getProject(projectId) : undefined;
      if (!developer && project?.businessSystemId !== unit.businessSystemId) throw new Error("operator-project-unavailable");
      const materials = await store.resolveBusinessRunMaterialRefs(unit.businessSystemId, claimed.runId, claimed.inputs);
      if (materials.some(({ ref, record }) => !record && /^(?:artifact|record|material):\/\//.test(ref))) throw new Error("business-run-input-ref-unavailable");
      const upstreamRefs = materials.flatMap(({ ref, record, upstream }) => upstream && record ? [ref] : []);
      const program = skills && new OperatorProgram({ scope: skillScope, claim: { session: claimId }, skills, db: store.db, now: () => store.clock.now(),
        verify: verifyOwnership, event: (type, data) => store.appendEvent(type, data),
        redact: value => redactCredentialValues(value, Object.values(credentials)),
      });
      await program?.restore();
      const machineOutputs = new Set(claimed.outputs);
      const offerAuthorRepair=async (signal:AbortSignal)=>{
        const job=program?.authorJob(signal);
        if (!job || await dispatchAuthorRepair(this.options,job)!=="waiting") return false;
        await store.completeUnitRun(claimed.id,"waiting_resources",[...machineOutputs],"waiting-script-repair",claimId);
        return true;
      };
      if (program?.escalation) {
        if (await offerAuthorRepair(signal)) return;
        signalWaiting = await this.reportSignal(unit, claimed, program.escalation, "script", claimId, machineOutputs);
        return;
      }
      const resourceBindings = await listBusinessResourceGrants(store.db, unit.id);
      const configured = resolveOfficialHarness(profile.runtime);
      const credentialName = configured && harnessCredentialVariable(configured);
      const { model, explicitModel } = operatorModelSelection(unit, profile);
      if (!model) throw new Error("operator-model-invalid");
      if (!program?.ready && !program?.finished) {
        delegation = await prepareOperatorCredentialDelegation(profile.id, model, profile.base_url ?? "", Boolean(profile.image), {
          observe: async state => { await store.appendEvent("operator.credential.checked", { runId: claimed.runId, unitRunId: claimed.id,
            attempt: claimed.attempt, selectedProfileId: profile.id, credentialGrant: state }); },
          record: async (id) => (await store.getPlatformRecord(operatorCredentialKey(id)))?.value,
          unit: () => store.getBusinessUnit(unit.id), profiles: () => store.listHarnessProfiles(),
          secret: async (grant) => {
            const source = await store.getHarnessProfileCredentialBinding(grant.sourceProfileId);
            return source?.secret_ref && operatorCredentialSourceMatches(grant, source) ? this.options.readSecret?.(source.secret_ref) : undefined;
          },
          ownsClaim: async () => !signal.aborted && await store.ownsUnitRunClaim(claimed.id, claimId),
        });
        if (delegation && !credentialName) throw new Error("operator-credential-delegation-runtime-unsupported");
        const resources = projectId ? await store.unitSecretRequests(claimed.id, projectId) : [];
        const requests = delegation ? resources.filter(({ name }) => name !== credentialName) : resources;
        if (!delegation && projectId && credentialName && !requests.some(({ name }) => name === credentialName)) {
          const available = await store.requestUnitSecret(claimed, projectId, credentialName, {}, false);
          if (available) requests.push(available);
        }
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
        for (const { name, secret } of await readBoundBusinessSecrets(store, claimed.id, claimId, resourceBindings)) {
          if (!projectCredentialName(name) || (delegation && name === credentialName) || Object.hasOwn(credentials, name)) continue;
          const value = secret?.status === "available" && await this.options.readSecret?.(secret.vaultRef);
          if (value) credentials[name] = value;
          else requested.set(name, typeof secret?.metadata.purpose === "string" ? secret.metadata.purpose : undefined);
        }
        if (requested.size) {
          await waitForResources();
          return;
        }

        if (credentialName && delegation) credentials[credentialName] = delegation.token;
        else if (credentialName && !credentials[credentialName]) {
          if (configuredRef) {
            const value = await this.options.readSecret?.(configuredRef);
            if (value) credentials[credentialName] = value;
            else if (!missingNamedCodexCredential(profile, profile.base_url, credentials)) throw new Error("operator-profile-credential-unavailable");
          }
        }
        if (missingNamedCodexCredential(profile, profile.base_url, credentials)) {
          await store.completeUnitRun(claimed.id, "waiting_resources", [], "operator-codex-credential-required", claimId);
          return;
        }
      }
      const sources = projectId ? await store.listProjectSources(projectId) : [];
      if (project && sources.length && this.options.prepareSources) {
        sourceMounts = await this.options.prepareSources?.({ ...project, sources }, { strict: Boolean(profile.image), cloneRepositories: false, native: !profile.image });
        if (!sourceMounts) throw new Error("project-source-unavailable");
      }
      const sandboxGrant = sandboxGrantFromRevision(revision);
      if (sandboxGrant && !profile.image) {
        const waiting = await store.completeUnitRun(claimed.id, "waiting_resources", [], "SANDBOX_GRANT_UNSUPPORTED", claimId);
        if (!waiting) return;
        await store.prepareCapabilityResolution({ sessionId: claimed.sessionId, businessSystemId: unit.businessSystemId, targetId: unit.id, unitRunId: claimed.id, projectId, profileId: profile.id, grant: sandboxGrant });
        return;
      }
      const sandboxMounts = sandboxMountsForGrant(sandboxGrant, sources, sourceMounts);
      stage = profile.image || !developer ? this.options.materialStage?.() : undefined;
      const localArtifactIds = materials.flatMap(({ record, upstream }) => record && stage && !upstream ? [record.id] : []);
      const grants = [
        ...await store.artifactFileGrants(localArtifactIds, unit.businessSystemId),
        ...materials.flatMap(({ upstreamFiles }) => upstreamFiles ?? []),
      ];
      if (!profile.image && grants.length && !stage) nativeInputStage = this.options.materialStage?.();
      const mounted = await (stage ?? nativeInputStage)?.prepareInputs(grants, { native: !profile.image });
      const positions = new Map(mounted?.files.map((file) => [file.artifactId + ":" + file.position, file]));
      const context = materials.map(({ ref, record }) => record ? {
        ref, kind: record.kind, record_type: record.recordType, summary: record.summary ?? record.title ?? record.description,
        files: record.files?.map(({ ref: fileRef, path, mediaType }, position) => {
          const staged = positions.get(record.id + ":" + position);
          return { ref: fileRef, path, mediaType, ...(staged?.localPath ? { localPath: staged.localPath } : { containerPath: staged?.containerPath }) };
        }),
      } : { ref });
      const environment = Object.values(credentials);
      const { definition, transport } = transportFor(profile, this.options.spawn, this.options.acpSpawn, turn, this.options.factoryRoot);
      const providerBase = delegation?.baseUrl ?? profile.base_url ?? "";
      const continuingProgram = Boolean(program?.describe() && !program.describe()?.previousAttempt);
      const receipt = continuingProgram ? undefined : await store.getUnitCheckpointReceipt(claimed.id);
      const checkpointRoot = this.options.deepSeekCheckpointRoot;
      const shared = !continuingProgram && definition.id === "deepseek-harness" && profile.image && checkpointRoot ? this.options.deepSeekHandoff : undefined;
      const drained = !receipt && shared && checkpointRoot ? await store.getDrainedUnitCheckpoint(claimed.id) : undefined;
      const handoff = shared && profile.image
        ? new DeepSeekCheckpointHandoffRun(store, shared, claimed.id, claimId, profile.image, receipt,
          drained && checkpointRoot ? { root: checkpointRoot, source: drained } : undefined)
        : undefined;
      const checkpoint = receipt?.source ?? drained;
      if (checkpoint && (!handoff || checkpoint.scope.sessionId !== execution.resumeId)) throw new Error("operator-session-handoff-receipt-unavailable");
      if (handoff && recovering && !checkpoint) throw new Error("operator-session-handoff-checkpoint-unavailable");
      const resuming = !continuingProgram && (recovering || Boolean(checkpoint));
      if (resuming && (!definition.supportsResume || !execution.resumeId)) throw new Error("operator-session-checkpoint-unavailable");
      await verifyOwnership();
      const permissionFeedback = await store.getOperatorPermissionFeedback(claimed.id);
      const questionAnswers = await store.getOperatorQuestionAnswers(claimed.id, claimed.attempt);
      const network = profile.image ? operatorContainerNetwork(profile.network) : "none";
      if (developer && this.options.machineDevelopment) {
        machineWorkspace = mkdtempSync(join(tmpdir(), "mao-machine-workspace-"));
        if (profile.image) chmodSync(machineWorkspace, 0o777);
      }
      const perception = this.options.authoredMachines?.perceptionRuntime;
      const taskContext: OperatorTaskContext = { files: mounted?.files, ...(perception && {
        perception: { ...definition.perceptionCapabilities, transport: transport instanceof AcpTransport ? "acp" : "official-cli" },
      }) };
      {
        const calls = operatorMachines(this.options.authoredMachines, store, unit, claimed, claimId,
          async () => !signal.aborted && await store.ownsUnitRunClaim(claimed.id, claimId),
          (event, data) => store.appendEvent(event, data), this.options.machineDevelopment ? {
            service: this.options.machineDevelopment,
            ...(machineWorkspace && { workspace: { root: machineWorkspace, container: Boolean(profile.image), target: profile.image ? machineWorkspaceTarget : undefined } }),
          } : undefined,
          async ({ machine, caller, result, products }) => {
            const refs = await store.recordMachineOutputs({ machineId: machine.id, operatorId: caller.unitId, runId: caller.runId,
            unitRunId: caller.unitRunId, attempt: claimed.attempt, callId: result.callId, revisionId: result.revisionId, ownershipDigest: result.ownershipDigest, configurationTaskRef: result.configurationTaskRef, products });
            refs.forEach((ref) => machineOutputs.add(ref));
          }, this.options.researchBrowser, taskContext, this.options.a2a);
        mailbox = openOperatorMailbox(async (args) => {
          await verifyOwnership();
          const safe = redactCredentialValues(args, environment) as Record<string, unknown>;
          signalWaiting = await this.reportSignal(unit, claimed, safe, program?.active ? "script" : "harness", claimId, machineOutputs);
        }, program ? program.wrap(calls) : calls, tools, skills && ((op, args) => skills.mailbox(skillScope, op, args, verifyOwnership,
          (value) => redactCredentialValues(value, environment) as string)),
          () => { if (signalWaiting || program?.yielding) void turn.close(); }, undefined, () => !taskContext.waiting);
      }
      const requirements = developer ? unit.metadata.requirements : project?.metadata.requirements;
      const operatorLocale = getActivePlatformSettings().promptLocale;
      const platformContractRoot = mailbox && writePlatformContract(join(mailbox.root, "platform"), "operator", operatorLocale);
      const selectedSkills = await skills?.select(skillScope, Boolean(profile.image)) ?? [];
      if (skills && selectedSkills.length && platformContractRoot) {
        await skills.stage(platformContractRoot, selectedSkills, Boolean(profile.image));
      }
      const assigned = await operatorDispatchTask(this.options.authoredMachines, store, unit, claimed, taskContext);
      inside = taskContext.inside = await prepareInside({ applications:this.options.applications, synchronous: false, root: this.options.factoryRoot, store, operator: unit, attempt: claimed,
        primaryMachineId: assigned.primaryMachineId, native: transport instanceof AcpTransport && !!platformContractRoot,
        ...(this.options.machineDevelopment && assigned.primaryMachineId && { runtime: { machineId: assigned.primaryMachineId,
          transition: (type, details) => this.options.machineDevelopment!.transitionRuntimeLifecycle(assigned.primaryMachineId!, type, details),
          acquire: (machineId, kind, releaseId, configurationRef) => this.options.machineDevelopment!.acquireCapabilityRuntime(machineId, kind, releaseId, configurationRef) } }),
        active: async () => !signal.aborted && await store.ownsUnitRunClaim(claimed.id, claimId) });
      const assignment = { ...assigned, ...(inside && { capabilities: inside.summary() }) };
      const productionTask = program?.agentTask(assignment) ?? { ...assignment, program: undefined, execution: undefined };
      for (const receipt of productionTask.receipts) machineOutputs.add(receipt.ref);
      let wakeRound = 0;
      const driveAgent = (resume?: { sessionId: string; wake: OperatorWake }) => withPerceptionTurn(perception, unit, claimed, async (wake, traceEvent, traceCost) => {
        if (perception) await verifyOwnership();
        if (resume && execution.resumeId !== resume.sessionId) throw new Error("operator-session-resume-mismatch");
        if (resume) wakeRound++;
        const cursor = perceptionSession(taskContext, resume?.sessionId);
        if(store.harnessHost) {
          await verifyOwnership();
          const hasCredential = !!(credentialName && credentials[credentialName]?.trim());
          if(!execution.origin || !!execution.origin.login === hasCredential)
            throw new Error("operator-profile-credential-unavailable");
        }
        const session = await turn.start(transport, {
          task: composeOperatorTask(operatorLocale, {
            developer, runId: claimed.runId, operator: unit.name, projectId: projectId ?? "", requirements,
            kernel: (await store.getBusinessRun(claimed.runId))?.metadata.kernel, context: {
            projectSources: sourceMounts?.facts ?? (project ? projectSourceFacts({ ...project, sources }, !profile.image) : []),
            materials: context,
            productionTask,
            runtimeRevision: revision,
            ...(permissionFeedback.length ? { permissionFeedback } : {}),
            ...(questionAnswers.length ? { questionAnswers, previousOutputs: claimed.outputs } : {}),
            ...(resourceBindings.length ? { resourceBindings } : {}),
          } }),
          ...(wake?.contextTail && { contextTail: wake.contextTail, contextCurrent: wake.contextCurrent }),
          ...(wake?.contextImages && { contextImages: wake.contextImages }),
          ...(wake?.perceptionStep && { perceptionStep: wake.perceptionStep }),
          promptLocale: operatorLocale,
          contract: operatorContract(operatorLocale, {
            mode: developer ? "developer" : "production", mailbox: !!mailbox, machines: !!this.options.authoredMachines,
            skills: !!skills, pinned: selectedSkills.length > 0, trial: selectedSkills.some(skill => skill.trial),
            feedback: permissionFeedback.length > 0, resuming, execution: productionTask.execution,
          }),
          model,
          resumeId: resume?.sessionId ?? (definition.supportsResume && !continuingProgram ? execution.resumeId : undefined),
          requireSessionResume: resuming || !!resume,
          continueTruncatedText: true,
          requireModelSelection: explicitModel,
          thinkingEffort: typeof profile.thinking_effort === "string" ? profile.thinking_effort : undefined,
          contextTokens: profileNumber(profile, "context_tokens", 256000),
          cwd: !profile.image && mailbox ? machineWorkspace ?? mailbox.root : this.options.cwd ?? harnessControlPlaneRoot,
          containerImage: typeof profile.image === "string" ? profile.image : undefined,
          network,
          allowOperatorBridge: network === "bridge",
          egressBaseUrl: providerBase,
          delegatedModelPort: delegation?.containerPort,
          operatorWritableWorkspace: profile.harness_access === "full_container" || Boolean(profile.image && stage),
          operatorHarnessAccess: profile.harness_access === "full_container" ? "full_container" : "standard",
          operatorMailbox: mailbox?.root,
          ...((inside || assignment.mcu?.native.length) && platformContractRoot && mailbox && {
            mcpServers: operatorCapabilityServers(platformContractRoot, mailbox.root, !!profile.image, inside, assignment.mcu),
          }),
          machineWorkspace,
          platformContractRoot,
          env: { ...credentials, ...harnessEndpointEnv(definition, providerBase),
          },
          projectSources: profile.image ? sourceMounts?.mounts : undefined,
          operatorSandboxGrant: sandboxGrant,
          operatorPermissionActive: async () => !signal.aborted && await store.ownsUnitRunClaim(claimed.id, claimId),
          operatorSandboxMounts: sandboxMounts,
          materialFiles: profile.image && stage ? { inputs: mounted?.mounts ?? [] } : undefined,
          ...(definition.id === "deepseek-harness" && profile.image && this.options.deepSeekCheckpointRoot ? {
            deepSeekOperatorCheckpoint: {
              root: this.options.deepSeekCheckpointRoot,
              unitRunId: claimed.id,
              claimId,
              binding: [profile.id, profile.image, model, revision?.id ?? ""],
              required: recovering || !!resume,
              engineId: execution.checkpointEngine,
              bindEngine: (engineId) => store.bindUnitCheckpointEngine(claimed.id, claimId, engineId),
              verifyClaim: verifyOwnership,
              handoff,
            },
          } : {}),
        }).catch(async (error) => {
          const permission = operatorStartupPermission(error, {
            image: profile.image, network, baseUrl: profile.base_url, grant: sandboxGrant,
          });
          if (!permission) throw error;
          if (signal.aborted) return;
          const outcome = await store.recordOperatorSignalAndWake({
            ...permission, runId: claimed.runId, unitRunId: claimed.id, unitId: unit.id,
            businessSystemId: unit.businessSystemId, projectId, source: "platform",
            dedupeKey: `operator-startup-network:${claimed.id}:${claimId}`,
          }, claimId, "waiting-foreman-action");
          if (!outcome.duplicate && outcome.envelope && this.foreman) void this.foreman.dispatch(outcome.envelope.id).catch(() => undefined);
        });
        if (!session || signalWaiting) return;
        wake?.confirmDelivery?.();
        cursor.observe(session.officialSessionId);
        if (session.officialSessionId) await store.appendEvent("operator.harness.opened", { runId: claimed.runId,
          unitRunId: claimed.id, attempt: claimed.attempt, transport: transport instanceof AcpTransport ? "acp" : "official-cli", officialSessionId: session.officialSessionId });
        if (definition.supportsResume && session.officialSessionId) {
          await store.saveUnitOfficialSession(claimed.id, claimId, session.officialSessionId);
          execution.resumeId = session.officialSessionId;
        }
        const redactors = environment.map((credential) => new ForemanReplyRedactor(credential));
        const activity = { runId: claimed.runId, businessSystemId: unit.businessSystemId, projectId,
          unitRunId: claimed.id, unitId: unit.id, sessionId: session.id, attempt: claimed.attempt };
        let finished = false;
        const privateTool = privateA2ATool();
        let failure: string | undefined;
        try {
          for await (const emitted of turn.events(session)) {
            await verifyOwnership();
            cursor.observe(emitted.sessionId);
            if (definition.supportsResume && emitted.sessionId && emitted.sessionId !== execution.resumeId) {
              await store.saveUnitOfficialSession(claimed.id, claimId, emitted.sessionId);
              execution.resumeId = emitted.sessionId;
            }
            const event = redactCredentialValues(emitted, environment) as HarnessEvent;
            traceEvent?.(event);
            if (skills && selectedSkills.length && platformContractRoot) {
              await skills.observe(skillScope, selectedSkills, event, profile.image ? platformContractTarget : platformContractRoot);
            }
            if (event.type === "tool.started" || event.type === "tool.finished" || operatorTerminalDelta(event)) {
              await store.appendEvent(event.type === "raw" ? "operator.session.tool.delta" : `operator.session.${event.type}`,
                privateTool(event) ? activity : { ...activity, metadata: event.metadata, text: event.text });
            }
            const visible = emitted.type === "text.delta" && operatorVisibleText(emitted);
            if (visible) {
              const safe = redactForemanText(redactors.reduce((text, redactor) => redactor.write(text), visible));
              if (safe) await store.appendEvent("operator.message.delta", { ...activity, text: safe });
            }
            if (event.type === "record") {
              failure = "operator-direct-product-forbidden";
              break;
            }
            if (event.type === "secret.request") {
              if (!projectId) { failure = "developer-operator-secret-requires-project"; break; }
              const metadata = event.metadata ?? {};
              const name = metadata.name;
              if (!projectCredentialName(name) || Object.hasOwn(credentials, name)) failure = "official-harness-secret-request-invalid";
              else if (requested.size < 32) requested.set(name, typeof metadata.purpose === "string" ? metadata.purpose : undefined);
            }
            if (event.type === "operator.signal"
              && await this.reportSignal(unit, claimed, { text: event.text, ...event.metadata }, "harness", claimId, machineOutputs)) {
              await turn.close();
              return;
            }
            if (event.type === "session.failed" || harnessEventOfficialFailure(event) || harnessEventTransportFailure(event)) {
              failure = harnessFailurePayload(event);
              await store.appendEvent("operator.session.failed", { ...activity, text: failure });
              break;
            }
            if (harnessEventTerminal(event) && !harnessEventTransportFailure(event)) finished = true;
          }
        } catch (cause) {
          if (!program?.yielding) throw cause;
        }
        await verifyOwnership();
        if (session.reportedCost) traceCost?.(session.reportedCost);
        if (session.reportedCost && !await store.recordHarnessCostReceipt("operator", claimed.id, claimId,
          session.reportedCost, productionTask.program?.interventions, wakeRound)) return;
        const tail = redactors.reduce((text, redactor) => redactor.write(text) + redactor.finish(), "");
        if (tail) await store.appendEvent("operator.message.delta", { ...activity, text: tail });
        if (program?.yielding) return;
        const drainedSessionId = requested.size && finished && !failure ? execution.resumeId : undefined;
        if (handoff && drainedSessionId) await handoff.markDrained(drainedSessionId);
        if (perception && !requested.size && finished && !failure) await turn.wait(session.close());
        else await turn.close();
        signal.throwIfAborted();
        if (requested.size) {
          if (handoff && drainedSessionId) await handoff.publish(drainedSessionId);
          await waitForResources();
          return;
        }
        if (program?.unresolved && (!finished || failure)) {
          signalWaiting = await this.reportSignal(unit, claimed, program.unresolved, "harness", claimId, machineOutputs);
          return;
        }
        if (!finished || failure) {
          await store.completeUnitRun(claimed.id, "failed", [...machineOutputs], failure ?? "official-harness-did-not-finish", claimId);
          return;
        }
        return { sessionId: cursor.confirmed(), complete: async () => {
          signal.throwIfAborted();
          if (program?.unresolved && (!machineOutputs.size || productionTask.outstanding && machineOutputs.size === productionTask.receipts.length)) {
            signalWaiting = await this.reportSignal(unit, claimed, program.unresolved, "harness", claimId, machineOutputs);
            return;
          }
          await store.completeUnitRun(claimed.id, "completed", [...machineOutputs], undefined, claimId);
        } };
      }, resume?.wake);
      if (!program?.ready && !program?.finished) {
        try {
          await drivePerceptionTurns(perception, unit, claimed, taskContext, {
            signal, active: async () => !signal.aborted && await store.ownsUnitRunClaim(claimed.id, claimId),
          }, driveAgent);
        }
        catch (cause) {
          if (!program?.yielding) {
            if (!program?.unresolved || signalWaiting || signal.aborted) throw cause;
            signalWaiting = await this.reportSignal(unit, claimed, program.unresolved, "harness", claimId, machineOutputs);
            return;
          }
        }
        if (!program?.yielding) return;
      }
      if (signalWaiting) return;
      await verifyOwnership();
      if (!program || !mailbox || !platformContractRoot) throw new Error("operator-program-runtime-unavailable");
      await turn.closeForRestart();
      delegation?.close();
      delegation = undefined;
      if (!program.finished) {
        taskContext.script = true;
        const status = await runManagedProgram(program, signal, {
          container: Boolean(profile.image), provider: this.options.scriptProvider, mailbox: await mailbox.handoff(),
          contract: platformContractRoot, sources: sourceMounts?.mounts, materials: mounted?.mounts,
          projectId, task: { ...assignment, ...(assignment.mcu && { mcu: perceptionTools() }),
            projectSources: sourceMounts?.facts, permissionFeedback, questionAnswers },
        });
        if (program.escalation) {
          if (await offerAuthorRepair(signal)) return;
          signalWaiting = await this.reportSignal(unit, claimed, program.escalation, "script", claimId, machineOutputs);
          return;
        }
        if (status !== "completed") return "repair";
      }
      await verifyOwnership();
      await store.completeUnitRun(claimed.id, "completed", [...machineOutputs], undefined, claimId);
    } catch (error) {
      if (!signal.aborted) {
        const reason = redactCredentialValues(error instanceof Error ? error.message : "official-harness-failed", Object.values(credentials)) as string;
        await store.completeUnitRun(claimed.id, "failed", [], reason, claimId);
      }
    } finally {
      signal.removeEventListener("abort", stop);
      if (mailbox) this.options.authoredMachines?.perceptionRuntime?.release({
        runId: claimed.runId, unitRunId: claimed.id, attempt: claimed.attempt,
      });
      await skills?.finish(skillScope).catch(() => undefined);
      delegation?.close();
      if (signalWaiting) await turn.closeForRestart();
      try { await mailbox?.stop(); } finally {
        await inside?.close();
        mailbox?.remove();
        if (machineWorkspace) rmSync(machineWorkspace, { recursive: true, force: true, maxRetries: 3 });
      }
      try {
        await turn.close();
        if (await store.unitSecretRestartPending(claimed.id, claimId)) await turn.closeForRestart();
      } finally {
        try { (stage ?? nativeInputStage)?.close(); } finally { sourceMounts?.close(); }
      }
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
    retryForeman: (id: string) => foreman.dispatchRetry(id),
    appendForeman: (id: string, body: string, metadata: Record<string, unknown>, _store: AsyncBusinessStore, digest?: string) => foreman.append(id, body, metadata, digest),
    cancelForeman: (id: string) => foreman.cancel(id),
    operator: (runId: string) => operator.dispatch(runId),
    cancelRun: (runId: string) => operator.cancelRun(runId),
    cancelUnitRun: (claim: Parameters<AsyncOperatorCoordinator["cancelUnitRun"]>[0]) => operator.cancelUnitRun(claim),
    ...(options.machine ? { machine: options.machine } : {}),
    close: async () => { await Promise.all([foreman.close(), operator.close()]); },
  };
}
