import { dispatchAuthorRepair } from "./author-repair";
import { OperatorProgram } from "./operator-program";
import { runManagedProgram } from "./operator-program-runtime";
import type { ContainerProvider } from "../runtime/podman";
import { operatorSignalForTurn } from "./operator-signal";
import type { EventBus } from "./event-bus";
import type { ArtifactFileGrant, SqliteStore } from "./db";
import type { BusinessUnit, HarnessProfile, OperatorSignalKind, OperatorSignalSeverity, UnitRun } from "./models";
import type { OperatorSignalInput } from "./db";
import { type createMaterialFileStage } from "./material-files";
import { projectSourceFacts } from "./project-sources";
import type { PrepareProjectSources, PreparedProjectSources } from "./project-source-mounts";
import { AcpTransport, acpSpawnForRoot, type AcpSpawn } from "./acp";
import { OfficialCliTransport, useAcpProcess, harnessControlPlaneRoot, harnessCredentialVariable, harnessEndpointEnv, harnessFailurePayload, harnessFailureReason, harnessEventOfficialFailure, harnessEventTerminal, harnessEventTransportFailure, type HarnessEvent, type OfficialSpawn, type OperatorSandboxMount } from "./harness";
import { HarnessTurn } from "./harness-turn";
import { isDeveloperOperator, missingNamedCodexCredential, operatorContainerNetwork } from "./operator-binding";
import { operatorCredentialKey, operatorCredentialSourceMatches, prepareOperatorCredentialDelegation } from "./operator-credential-delegation";
import { operatorStartupPermission } from "./harness-sandbox";
import { createUnitRunOwner, unitRunOwnerExited, unitRunProcessScope } from "./unit-run-owner";
import { SourceToolUnavailableError } from "./source-fetcher";
import { join } from "node:path";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { operatorCapabilityServers, prepareInside, type InsideSession } from "./capabilities/inside";
import { operatorMachines, operatorDispatchTask, type OperatorTaskContext } from "./operator-machines";
import { drivePerceptionTurns, perceptionScope, perceptionSession, perceptionTools, withPerceptionTurn, type OperatorWake } from "./operator-perception";
import { hasWaitingPerception } from "./perception-wake";
import type { AuthoredMachineRuntime } from "./authored-machine";
import { machineWorkspaceEnv, machineWorkspaceTarget, type MachineDevelopment, type MachineWorkspace } from "./machine-development";
import { openOperatorMailbox, platformContractTarget, writePlatformContract, type OperatorMailbox } from "./platform-contract";
import { createOperatorTools } from "./operator-tools";
import { type OperatorSkills } from "./operator-skills";
import { FactoryError } from "./legacy/errors";
import { validateOperatorSandboxGrant, type OperatorSandboxGrant } from "./runtime-revisions";
import { getActivePlatformSettings } from "./platform-settings";
import { composeOperatorTask, effectiveOperatorRequirements, operatorContract } from "./prompt-composition";
import type { OperatorPermissionFeedback } from "./operator-permission-feedback";
import { operatorVisibleText, scriptMachineCall } from "./run-work-log";
import { privateA2ATool } from "./foreman-trace-detail";
import { ForemanReplyRedactor } from "./foreman-credentials";
import { randomUuid } from "./legacy/foundation";
import { businessResourceSignal, isBusinessCredentialName, listBusinessResourceGrants, readBoundBusinessSecrets, type BusinessResourceBinding } from "./business-resource-grants";
import type { ResearchBrowserRuntime } from "./research-browser";
import type { A2AClient } from "./a2a-client";

import { hasTable } from "./legacy/schema";
import { operatorRoute, runRemoteOperator } from "./remote-operator";
import type { RemoteHarnessOptions } from "./remote-harness";

export interface OperatorCoordinatorOptions extends RemoteHarnessOptions {
  applications?:import("./capabilities/application").ApplicationHost;
  store: SqliteStore;
  authoredMachines?: AuthoredMachineRuntime;
  machineDevelopment?: MachineDevelopment;
  events: EventBus;
  cwd?: string;
  spawn?: OfficialSpawn;
  acpSpawn?: AcpSpawn;
  factoryRoot?: string;
  onProgress?: (runId: string, completedUnitRunId?: string) => void;
  ensureRuntime?: () => Promise<void>;
  prepareHarnessImage?: (profile: HarnessProfile) => Promise<HarnessProfile | undefined>;
  readSecret?: (ref: string) => Promise<string | undefined>;
  prepareSources?: PrepareProjectSources;
  materialStage?: (target?: "native") => ReturnType<typeof createMaterialFileStage> | undefined;
  chrome?: { chromeRoot: string; chromeExecutable?: string };
  skills?: OperatorSkills;
  scriptProvider?: () => ContainerProvider;
  onForemanSignal?: (signal: OperatorSignalInput) => void;
  onForemanWait?: (inboxId: string) => void;
  /** Read-only platform role contract directory for container Operators. */
  platformContractRoot?: string;
  /** Optional request/response mailbox for script-compatible Foreman messages. */
  operatorMailbox?: string;
  researchBrowser?: ResearchBrowserRuntime;
  a2a?: A2AClient;
}

type MaterialRecord = ReturnType<SqliteStore["resolveBusinessRunMaterialRefs"]>[number];
type MountedFile = ArtifactFileGrant & { containerPath: string; localPath?: string };

type ScriptOperator = { source: string; language: "javascript" };

async function* scriptLines(stdout: ReadableStream<Uint8Array>) {
  const decoder = new TextDecoder();
  let pending = "";
  for await (const chunk of stdout) {
    const lines = (pending + decoder.decode(chunk, { stream: true })).split("\n");
    pending = lines.pop() ?? "";
    yield* lines;
  }
  pending += decoder.decode();
  if (pending) yield pending;
}

function scriptOperator(unit: BusinessUnit): ScriptOperator | undefined {
  if (unit.metadata.operator_mode !== "script") return undefined;
  const script = unit.metadata.script && typeof unit.metadata.script === "object" && !Array.isArray(unit.metadata.script)
    ? unit.metadata.script as Record<string, unknown> : {};
  return typeof script.source === "string" && script.source.trim()
    ? { source: script.source, language: "javascript" }
    : undefined;
}

export function projectCredentialName(name: unknown): name is string {
  return isBusinessCredentialName(name);
}

function redactCredentialValues(value: unknown, secrets: string[]): unknown {
  if (typeof value === "string") return secrets.reduce((text, secret) => text.replaceAll(secret, "[REDACTED]"), value);
  if (Array.isArray(value)) return value.map((item) => redactCredentialValues(item, secrets));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, redactCredentialValues(item, secrets)]));
  return value;
}

function activeSandboxGrant(store: SqliteStore, unit: BusinessUnit): OperatorSandboxGrant | undefined {
  try {
    const row = store.db.query<{ configuration: string }>(
      "SELECT configuration FROM runtime_revisions WHERE business_system_id=? AND target_kind='operator' AND target_id=? AND status='active' ORDER BY created_at DESC,id DESC LIMIT 1",
    ).get(unit.businessSystemId, unit.id);
    if (!row) return undefined;
    const configuration = JSON.parse(row.configuration || "{}") as Record<string, unknown>;
    const candidate = configuration.sandboxGrant ?? configuration.sandbox_grant;
    return candidate === undefined ? undefined : validateOperatorSandboxGrant(candidate);
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("PERMISSION_REQUEST_INVALID")) throw error;
    return undefined;
  }
}

function sandboxMountsForGrant(
  grant: OperatorSandboxGrant | undefined,
  sources: readonly { id: string }[],
  prepared: PreparedProjectSources | undefined,
): OperatorSandboxMount[] {
  if (!grant?.writableMounts?.length) return [];
  return grant.writableMounts.map((requested) => {
    const numeric = /^source:?([0-9]+)$/.exec(requested.sourceRef)?.[1] ?? (/^[0-9]+$/.test(requested.sourceRef) ? requested.sourceRef : undefined);
    const sourceId = sources.findIndex((source) => source.id === requested.sourceRef);
    const index = numeric ? Number(numeric) : sourceId >= 0 ? sourceId + 1 : Number.NaN;
    const mount = prepared?.mounts.find((item) => item.index === index);
    if (!mount) throw new Error("operator-sandbox-mount-source-unavailable");
    return { source: mount.source, target: requested.target, readonly: false };
  });
}

/** Runs a business-system operator through an external official Harness. */
export class OperatorCoordinator {
  private readonly active = new Map<string, Promise<void>>();
  private readonly turns = new Map<string, HarnessTurn>();
  private readonly programs = new Map<string, AbortController>();
  private readonly scriptProcesses = new Map<string, ReturnType<typeof Bun.spawn>>();
  private readonly awaitingRuntime = new Map<string, string>();
  private readonly cancelledRuns = new Set<string>();
  private closed = false;
  private readonly cwd: string;

  constructor(private readonly options: OperatorCoordinatorOptions) {
    this.cwd = options.cwd ?? harnessControlPlaneRoot;
  }

  private signal(unit: BusinessUnit, unitRun: UnitRun, kind: OperatorSignalKind, severity: OperatorSignalSeverity, summary: string, options: Partial<Pick<OperatorSignalInput, "detail" | "requiredResource" | "requestedAction" | "permissionRequest" | "refs" | "requiresAction" | "source">> = {}): void {
    try {
      if (kind === "blocked" || kind === "failed") {
        const faultInbox = this.options.store.pendingUnitFaultInbox(unitRun.id, unitRun.attempt);
        if (faultInbox) {
          this.options.onForemanWait?.(faultInbox);
          return;
        }
      }
      const input: OperatorSignalInput = {
        runId: unitRun.runId, unitRunId: unitRun.id, unitId: unit.id, businessSystemId: unit.businessSystemId,
        projectId: unit.projectId, kind, severity, summary, detail: options.detail, requiredResource: options.requiredResource,
        requestedAction: options.requestedAction, permissionRequest: options.permissionRequest, refs: options.refs ?? [], source: options.source ?? "platform",
        requiresAction: options.requiresAction ?? (severity === "blocking" || severity === "error"),
        dedupeKey: `${unitRun.id}:${kind}:${options.requiredResource ?? options.refs?.join(",") ?? summary}`,
      };
      if (this.options.onForemanSignal) this.options.onForemanSignal(input);
      else {
        const queued = this.options.store.enqueueOperatorSignal(input);
        for (const event of queued.events) this.options.events.notifyCommitted(event);
      }
    } catch (error) {
      this.options.events.publish("operator.signal.failed", {
        runId: unitRun.runId, unitRunId: unitRun.id, reason: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private reportSignal(unit: BusinessUnit, claimed: UnitRun, data: Record<string, unknown>,
    source: "harness" | "script", token: string, outputs: Set<string>): boolean {
    const prior = this.options.store.getOperatorQuestionAnswers(claimed.id, claimed.attempt);
    const input = operatorSignalForTurn(unit, claimed, source, data, prior.length,
      this.options.store.db.query<{ reason: string }>("SELECT reason FROM operator_programs WHERE unit_run_id=? AND attempt=? AND status='needs_agent'").get(claimed.id, claimed.attempt)?.reason);
    const queued = input.requiresAction
      ? this.options.store.waitForOperatorPermission(input, [...outputs], token)
      : this.options.store.ownsRunningUnitRun(claimed.id, token) && this.options.store.enqueueOperatorSignal(input);
    if (!queued) throw new Error("operator-signal-claim-lost");
    if (queued.duplicate && input.requiresAction) {
      if (queued.envelope.status === "cancelled" || queued.signal.status === "cancelled") throw new Error("foreman-action-cancelled");
      if (queued.signal.status === "denied" || queued.signal.status === "resolved") {
        throw new Error(input.kind === "permission_request" ? "permission-request-already-answered" : "operator-signal-already-answered");
      }
    }
    for (const event of queued.events) this.options.events.notifyCommitted(event);
    if (input.requiresAction && !queued.duplicate && queued.envelope.status === "queued") this.options.onForemanWait?.(queued.envelope.id);
    return input.requiresAction;
  }

  dispatch(runId: string, unitRunId?: string): Promise<void> {
    const unitRun = unitRunId
      ? this.options.store.getUnitRun(runId, unitRunId)
      : this.options.store.nextQueuedUnitRun(runId);
    if (!unitRun) return Promise.resolve();
    const existing = this.active.get(unitRun.id);
    if (existing) return existing;
    const runState = this.options.store.getBusinessRun(runId)?.status;
    if (runState === "queued" || (runState === "running" && unitRun.status === "queued")) this.cancelledRuns.delete(runId);
    const restart = { ready: false };
    const advance = (completedUnitRunId?: string | null) => {
      this.active.delete(unitRun.id);
      if (!this.closed && (restart.ready || completedUnitRunId !== null)) {
        this.options.onProgress?.(runId, unitRunId && !restart.ready ? completedUnitRunId ?? undefined : undefined);
      }
    };
    const work = this.run(runId, unitRun.id, restart).then(advance, (error) => {
      if(error instanceof FactoryError && error.code.startsWith("PRODUCTION_RELEASE_")) {
        const blocked=this.options.store.completeUnitRun(unitRun.id,"blocked",[],error.code);
        if(blocked)this.options.events.publish("operator.run.blocked",{runId,unitRunId:unitRun.id,reason:error.code});
        return advance(null);
      }
      advance();
      throw error;
    });
    this.active.set(unitRun.id, work);
    return work;
  }

  reconcileInterruptedRuns(): void {
    if (this.closed) return;
    const { store, events } = this.options;
    const owners = unitRunProcessScope ? store.runningUnitRunOwners(unitRunProcessScope) : store.runningUnitRunOwners();
    for (const owner of owners) {
      // Linux uses the PID namespace scope to avoid PID reuse across boots.
      // Other supported hosts have no equivalent namespace, so inspect the
      // persisted PID directly and only recover owners whose process exited.
      if (unitRunProcessScope && !unitRunOwnerExited(owner, unitRunProcessScope)) continue;
      if (!unitRunProcessScope && (owner.scope !== null || !unitRunOwnerExited(owner, null))) continue;
      const held = store.holdInterruptedUnit(owner.unitRunId, owner.token);
      if (held) { events.notifyCommitted(held); continue; }
      const resumed = store.db.transaction(() => {
        if (store.getUnitRunOwnerToken(owner.unitRunId) !== owner.token) return;
        if (this.options.authoredMachines?.perceptionRuntime?.supportsWake && !this.options.operatorMailbox) {
          const row = store.db.query<{ run_id: string }>("SELECT run_id FROM unit_runs WHERE id=? AND status='running'").get(owner.unitRunId);
          const attempt = row && store.getUnitRun(row.run_id, owner.unitRunId);
          const unit = attempt && store.getBusinessUnit(attempt.unitId);
          const scope = unit && attempt && perceptionScope(unit, attempt);
          if (scope && hasWaitingPerception(store.db, scope)) return store.requeueUnitRun(owner.unitRunId);
        }
        if (store.db.query(`SELECT 1 FROM operator_programs p JOIN unit_runs r ON r.id=p.unit_run_id AND r.attempt=p.attempt
          WHERE r.id=? AND p.status IN ('queued','waiting','running','completed','needs_agent')`).get(owner.unitRunId)) {
          return store.requeueUnitRun(owner.unitRunId);
        }
      }).immediate();
      if (resumed) { this.options.onProgress?.(resumed.runId); continue; }
      const failed = store.interruptUnitRun(owner.unitRunId, owner.token);
      if (failed) events.notifyCommitted(failed);
    }
  }

  async takeRuntimeDeferredRuns(): Promise<string[]> {
    const deferred = [...this.awaitingRuntime];
    this.awaitingRuntime.clear();
    await Promise.allSettled(deferred.map(([id]) => this.active.get(id)));
    return [...new Set(deferred.map(([, runId]) => runId))];
  }

  stop(): void {
    this.closed = true;
    this.awaitingRuntime.clear();
    for (const program of this.programs.values()) program.abort();
    for (const turn of this.turns.values()) void turn.close();
    for (const child of this.scriptProcesses.values()) {
      try { child.kill("SIGKILL"); } catch { /* process already exited */ }
    }
  }

  async cancelRun(runId: string): Promise<void> {
    this.cancelledRuns.add(runId);
    this.options.authoredMachines?.perceptionRuntime?.release({ runId });
    const unitRuns = this.options.store.listUnitRuns(runId);
    for (const unitRun of unitRuns) {
      this.programs.get(unitRun.id)?.abort();
      try { this.scriptProcesses.get(unitRun.id)?.kill("SIGKILL"); } catch { /* process already exited */ }
    }
    await Promise.all(unitRuns.map((unitRun) => this.turns.get(unitRun.id)?.close()));
    await Promise.allSettled(unitRuns.map((unitRun) => this.active.get(unitRun.id)).filter((work): work is Promise<void> => Boolean(work)));
  }

  /** Stops a single business Operator unit so the caller can re-dispatch its run. */
  async restartUnit(unitId: string): Promise<void> {
    const unit = this.options.store.getBusinessUnit(unitId);
    if (!unit) return;
    const owners = unitRunProcessScope ? this.options.store.runningUnitRunOwners(unitRunProcessScope) : this.options.store.runningUnitRunOwners();
    for (const run of this.options.store.listBusinessRuns(unit.businessSystemId)) {
      for (const unitRun of this.options.store.listUnitRuns(run.id).filter((item) => item.unitId === unitId)) {
        const owner = owners.find((item) => item.unitRunId === unitRun.id);
        if (owner) this.options.authoredMachines?.perceptionRuntime?.release({ unitRunId: unitRun.id, attempt: unitRun.attempt });
        this.programs.get(unitRun.id)?.abort();
        if (owner) this.options.store.interruptUnitRun(unitRun.id, owner.token);
        await this.turns.get(unitRun.id)?.close();
        await this.active.get(unitRun.id);
        if (!this.closed && unitRun.status === "running") this.options.onProgress?.(run.id, unitRun.id);
      }
    }
  }

  async stopUnitsForSecretUpdate(claims: ReadonlyArray<{ id: string; ownerToken: string }>): Promise<void> {
    const stopping = claims.filter(({ id, ownerToken }) => this.turns.has(id) && this.options.store.unitSecretRestartPending(id, ownerToken));
    for (const { id } of stopping) {
      this.options.authoredMachines?.perceptionRuntime?.release({ unitRunId: id });
      this.programs.get(id)?.abort();
    }
    const work = stopping.map(({ id }) => this.active.get(id));
    await Promise.all(stopping.map(({ id }) => this.turns.get(id)?.closeForRestart()));
    await Promise.allSettled(work);
  }

  async close(): Promise<void> {
    this.stop();
    await Promise.allSettled([...this.turns.values()].map((turn) => turn.close()));
    await Promise.allSettled(this.active.values());
  }

  private machineCalls(unit: BusinessUnit, attempt: UnitRun, ownerToken: string, task: OperatorTaskContext, workspace?: MachineWorkspace, onProducts?: (refs: readonly string[]) => void) {
    const store = this.options.store;
    const active = () => !this.closed && !this.cancelledRuns.has(attempt.runId) && store.getUnitRunOwnerToken(attempt.id) === ownerToken
      && store.getUnitRun(attempt.runId, attempt.id)?.status === "running" && !store.unitSecretRestartPending(attempt.id, ownerToken);
    const development = this.options.machineDevelopment ? { service: this.options.machineDevelopment, ...(workspace && { workspace }) } : undefined;
    return operatorMachines(this.options.authoredMachines, store, unit, attempt, ownerToken, active, (event, data) => this.options.events.publish(event, data), development,
      async ({ machine, caller, result, products }) => {
        const refs = store.recordMachineOutputs({
          machineId: machine.id, operatorId: caller.unitId, runId: caller.runId, unitRunId: caller.unitRunId,
          attempt: attempt.attempt, callId: result.callId, revisionId: result.revisionId, ownershipDigest: result.ownershipDigest,
          configurationTaskRef: result.configurationTaskRef,
          products,
        });
        onProducts?.(refs);
      }, this.options.researchBrowser, task, this.options.a2a);
  }

  private async runScript(runId: string, unitRun: UnitRun, unit: BusinessUnit, script: ScriptOperator): Promise<string | null | undefined> {
    const projectId = unit.projectId;
    const sessionId = `bun-script:${unitRun.id}`;
    const owner = createUnitRunOwner();
    const claimed = this.options.store.claimUnitRun(runId, unit.id, sessionId, owner);
    if (!claimed) return;
    const project = projectId ? this.options.store.getProject(projectId) : undefined;
    if (projectId && project?.businessSystemId !== unit.businessSystemId) throw new Error("operator-project-unavailable");
    const resolvedMaterials = this.options.store.resolveBusinessRunMaterialRefs(unit.businessSystemId, runId, claimed.inputs);
    const upstreamRefs = resolvedMaterials.flatMap(({ ref, record, upstream }) => upstream && record ? [ref] : []);
    const outputIds = new Set(unitRun.outputs);
    const root = mkdtempSync(join(tmpdir(), "mao-business-script-"));
    const scriptPath = join(root, "operator.mjs");
    const inputPath = join(root, "input.json");
    let child: ReturnType<typeof Bun.spawn> | undefined;
    let mailbox: OperatorMailbox | undefined;
    let inside: InsideSession | undefined;
    let inputStage: ReturnType<typeof createMaterialFileStage> | undefined;
    try {
      if (resolvedMaterials.some(({ ref, record }) => !record && /^(?:artifact|record|material):\/\//.test(ref))) throw new Error("business-run-input-ref-unavailable");
      const grants = [
        ...this.options.store.artifactFileGrants(unit.businessSystemId, resolvedMaterials.flatMap(({ record, upstream }) => record && !upstream ? [record.id] : [])),
        ...resolvedMaterials.flatMap(({ upstreamFiles }) => upstreamFiles ?? []),
      ];
      inputStage = grants.length ? this.options.materialStage?.("native") : undefined;
      if (grants.length && !inputStage) throw new Error("operator-material-stage-unavailable");
      const staged = await inputStage?.prepareInputs(grants, { native: true });
      const taskContext: OperatorTaskContext = { files: staged?.files, script: true };
      const assignment = await operatorDispatchTask(this.options.authoredMachines, this.options.store, unit, claimed, taskContext);
      inside = taskContext.inside = await prepareInside({ applications:this.options.applications, synchronous:true, root:this.options.factoryRoot,store:this.options.store,operator:unit,
        attempt:claimed,primaryMachineId:assignment.primaryMachineId,native:false,script:true,
        ...(this.options.machineDevelopment && assignment.primaryMachineId && { runtime: { machineId: assignment.primaryMachineId,
          transition: (type, details) => this.options.machineDevelopment!.transitionRuntimeLifecycle(assignment.primaryMachineId!, type, details),
          acquire: (machineId, kind, releaseId, configurationRef) => this.options.machineDevelopment!.acquireCapabilityRuntime(machineId, kind, releaseId, configurationRef) } }),
        active:()=>!this.closed && !this.cancelledRuns.has(runId) && this.options.store.ownsRunningUnitRun(unitRun.id,owner.token)});
      if (this.closed || this.cancelledRuns.has(runId)) return;
      const paths = new Map(staged?.files.map(({ artifactId, position, localPath }) => [`${artifactId}:${position}`, localPath]));
      const materials = resolvedMaterials.map(({ ref, record }) => ({
        ref,
        record: record ? {
          id: record.id, kind: record.kind, record_type: record.recordType, title: record.title,
          description: record.description, summary: record.summary, purpose: record.purpose,
          files: record.files?.map((file, index) => ({ ...file, localPath: paths.get(`${record.id}:${index}`) })),
        } : undefined,
      }));
      const permissionFeedback = this.options.store.getOperatorPermissionFeedback(unitRun.id);
      const questionAnswers = this.options.store.getOperatorQuestionAnswers(claimed.id, claimed.attempt);
      const machines = this.options.store.listUnitRuns(runId).flatMap((attempt) => {
        const machine = this.options.store.getBusinessUnit(attempt.unitId);
        return machine?.kind === "machine" && projectId && machine.projectId === projectId
          ? [{ id: machine.id, name: machine.name, unitRunId: attempt.id }]
          : [];
      });
      const machineIds = new Set(machines.map(({ id }) => id));
      const input = JSON.stringify({
        version: 1,
        runId,
        unit: { id: unit.id, name: unit.name, projectId: unit.projectId, businessSystemId: unit.businessSystemId },
        project: project ? { id: project.id, name: project.name,
          requirements: effectiveOperatorRequirements(project.metadata.requirements, this.operatorRevision(unit)), sources: project.sources } : undefined,
        ...(projectId ? {} : { requirements: unit.metadata.requirements }),
        inputs: claimed.inputs,
        productionTask: { ...assignment, ...(inside && {capabilities:inside.summary()}) },
        materials,
        machines,
        ...(permissionFeedback.length ? { permissionFeedback } : {}),
        ...(questionAnswers.length ? { questionAnswers, previousOutputs: claimed.outputs } : {}),
      });
      writeFileSync(scriptPath, script.source, { encoding: "utf8", mode: 0o600 });
      writeFileSync(inputPath, input, { encoding: "utf8", mode: 0o600 });
      const workspace = isDeveloperOperator(unit) && this.options.machineDevelopment ? join(root, "machine-workspace") : undefined;
      if (workspace) mkdirSync(workspace);
      const calls = this.machineCalls(unit, claimed, owner.token, taskContext, workspace ? { root: workspace, container: false } : undefined,
        (refs) => refs.forEach((ref) => outputIds.add(ref)));
      let waitingForForeman = false;
      mailbox = openOperatorMailbox((value) => {
        waitingForForeman = this.reportSignal(unit, claimed, value, "script", owner.token, outputIds);
      }, calls);
      child = Bun.spawn([process.execPath, "--no-env-file", scriptPath], {
        cwd: root,
        env: {
          HOME: root, USERPROFILE: root, TEMP: root, TMP: root, TMPDIR: root,
          MAO_OPERATOR_MODE: "script",
          MAO_BUSINESS_SYSTEM_ID: unit.businessSystemId,
          ...(projectId ? { MAO_PROJECT_ID: projectId } : {}),
          MAO_SCRIPT_INPUT_FILE: inputPath,
          ...(workspace ? { [machineWorkspaceEnv]: workspace } : {}),
          ...(mailbox ? { MAO_OPERATOR_MAILBOX: mailbox.root, MAO_PLATFORM_CONTRACT_ROOT: writePlatformContract(join(root, "platform"), "script") } : {}),
        },
        stdout: "pipe",
        stderr: "ignore",
      });
      this.scriptProcesses.set(unitRun.id, child);
      const scriptOutput: Array<Record<string, unknown>> = [];
      const logSessionId = randomUuid();
      for await (const line of scriptLines(child.stdout)) {
        let value: unknown;
        try { value = JSON.parse(line.replace(/^\uFEFF/, "")); } catch { continue; }
        if (!value || typeof value !== "object" || Array.isArray(value)) continue;
        const record = value as Record<string, unknown>;
        if (record.type === "mao.machine_call") {
          const call = scriptMachineCall(record, machineIds);
          if (call && !this.closed && !this.cancelledRuns.has(runId)) {
            const { phase, ...detail } = call;
            this.options.events.publish(`operator.script.call.${phase}`, {
              ...detail, runId, unitRunId: unitRun.id, unitId: unit.id, attempt: claimed.attempt,
              businessSystemId: unit.businessSystemId, projectId, sessionId: logSessionId,
            });
          }
        } else scriptOutput.push(record);
      }
      const exitCode = await child.exited;
      if (this.closed || this.cancelledRuns.has(runId)) return;
      if (waitingForForeman) return null;
      if (exitCode !== 0) throw new Error(`脚本退出码 ${exitCode}`);
      for (const value of scriptOutput) {
        if (value.type === "mao.signal" || value.type === "mao.operator_signal" || value.type === "operator.signal") {
          if (this.reportSignal(unit, claimed, value, "script", owner.token, outputIds)) return null;
          continue;
        }
        if (value.type === "mao.record") throw new Error("operator-direct-product-forbidden");
      }
      const completed = this.options.store.completeUnitRun(unitRun.id, "completed", [...outputIds], undefined, owner.token);
      if (completed) {
        if (completed.status !== "completed") {
          this.options.events.publish("operator.run.failed", completed);
          this.signal(unit, unitRun, "failed", "error", "脚本 Operator 未通过交付验收", { detail: completed.error, source: "script" });
          return;
        }
        this.options.events.publish("operator.run.completed", completed);
        this.signal(unit, unitRun, "completed", "info", "脚本 Operator 已完成本轮工作", { refs: completed.outputs, requiresAction: false, source: "script" });
        return completed.id;
      }
      return null;
    } catch (error) {
      const message = error instanceof Error ? error.message : "脚本 Operator 执行失败";
      const completed = this.options.store.completeUnitRun(unitRun.id, "failed", [], message, owner.token);
      if (completed) {
        this.options.events.publish("operator.run.failed", completed);
        this.signal(unit, unitRun, "failed", "error", "脚本 Operator 执行失败", { detail: message, requiresAction: true, source: "script" });
      }
      return null;
    } finally {
      this.scriptProcesses.delete(unitRun.id);
      try { child?.kill(); } catch { /* process already exited */ }
      try { await mailbox?.stop(); } finally { await inside?.close(); mailbox?.remove(); }
      try { inputStage?.close(); } finally { rmSync(root, { recursive: true, force: true }); }
    }
  }

  private async run(runId: string, unitRunId: string, restart: { ready: boolean }): Promise<string | null | undefined> {
    if (this.closed || this.cancelledRuns.has(runId)) return;
    this.awaitingRuntime.delete(unitRunId);
    const unitRun = this.options.store.getUnitRun(runId, unitRunId);
    if (!unitRun || unitRun.status !== "queued") return;
    const live = this.options.store.getBusinessUnit(unitRun.unitId);
    const unit = live && this.options.store.publishedExecutionUnit(runId,live);
    if (!unit || unit.kind !== "operator" || (!unit.projectId && !isDeveloperOperator(unit))) {
      this.options.store.completeUnitRun(unitRun.id, "blocked", [], "operator-project-unavailable");
      if (unit) this.signal(unit, unitRun, "blocked", "blocking", "Operator 缺少可用项目", { detail: "operator-project-unavailable", requiresAction: true });
      return;
    }
    const developer = isDeveloperOperator(unit);
    if (unit.metadata.operator_mode === "script") {
      const script = scriptOperator(unit);
      if (!script) {
        this.options.store.completeUnitRun(unitRun.id, "blocked", [], "script-source-missing");
        this.options.events.publish("operator.run.blocked", { runId, unitRunId, reason: "script-source-missing" });
        this.signal(unit, unitRun, "blocked", "blocking", "脚本 Operator 没有可执行代码", { detail: "script-source-missing", requiresAction: true, source: "script" });
        return;
      }
      return this.runScript(runId, unitRun, unit, script);
    }
    const preparedBinding = this.options.store.prepareOperatorBinding(unitRun, unit);
    if (!preparedBinding) return;
    const { binding, event } = preparedBinding;
    if (event) this.options.events.notifyCommitted(event);
    if ("reason" in binding) {
      const fault = this.options.store.blockOperatorBinding(unitRun, unit, binding);
      if (fault) {
        for (const event of fault.events) this.options.events.notifyCommitted(event);
        if (!fault.duplicate) this.options.onForemanWait?.(fault.envelope.id);
      }
      return;
    }
    const { definition, profile: configuredProfile, model, explicitModel } = binding;
    if (!this.options.spawn && !this.options.acpSpawn && !(getActivePlatformSettings().acp.enabled[definition.id] ?? definition.id === "codex")) {
      const reason = `${definition.displayName} 尚未启用`;
      this.options.store.completeUnitRun(unitRun.id, "blocked", [], reason);
      this.options.events.publish("operator.run.blocked", { runId, unitRunId, reason: "harness-disabled" });
      this.signal(unit, unitRun, "blocked", "blocking", "Operator Harness 尚未启用", { detail: reason, requiresAction: true });
      return;
    }
    // Ordinary local turns do not need a second database connection. Check
    // for a durable binding even after the deployment returns to local mode:
    // an offline or revoked delegation must still prevent native fallback.
    const db = this.options.store.db;
    const loginId = "harness:operator:" + unit.id;
    const delegated = this.options.operatorPlane && hasTable(db,"execution_bindings") &&
      db.query("SELECT 1 FROM execution_bindings WHERE resource_id=?").get(loginId);
    const remote = delegated ? await operatorRoute(this.options,unit) : undefined;
    if (delegated && !remote) throw new FactoryError("EXECUTION_FENCED","工位授权已变化，请重新核对");
    if (!remote && configuredProfile.executionMode === "trusted_container" && !configuredProfile.image
      && !this.options.prepareHarnessImage && !this.options.spawn && !this.options.acpSpawn) return null;
    const sessionId = `${definition.id}:${unitRun.id}`;
    const useAcp = useAcpProcess(this.options.spawn, this.options.acpSpawn);
    const owner = createUnitRunOwner();
    const turn = new HarnessTurn();
    this.turns.set(unitRun.id, turn);
    const secretRestartPending = () => this.options.store.unitSecretRestartPending(unitRun.id, owner.token);
    let secretRestartTimer: ReturnType<typeof setInterval> | undefined;
    const cli = new OfficialCliTransport(definition, turn.ownCliProcess(this.options.spawn), this.options.store.clock);
    const acpSpawn: AcpSpawn = this.options.acpSpawn ?? this.options.spawn ?? acpSpawnForRoot(this.options.factoryRoot);
    const acp = useAcp ? new AcpTransport(definition, turn.ownProcess(acpSpawn)) : undefined;
    const transport = acp ?? cli;
    const outputIds = new Set(unitRun.outputs);
    const credentials: Record<string, string> = Object.create(null);
    const requested = new Map<string, string | undefined>();
    const waitForResources = () => {
      const input = businessResourceSignal(unit, unitRun, requested);
      const pending = this.options.store.waitForOperatorPermission({ ...input, dedupeKey: `${unitRun.id}:resource:${randomUuid()}` }, [], owner.token);
      if (!pending) return;
      for (const event of pending.events) this.options.events.notifyCommitted(event);
      if (!pending.duplicate) this.options.onForemanWait?.(pending.envelope.id);
    };
    let recordedSessionId = sessionId;
    let sourceMounts: PreparedProjectSources | undefined;
    let materialStage: ReturnType<typeof createMaterialFileStage> | undefined;
    let nativeInputStage: ReturnType<typeof createMaterialFileStage> | undefined;
    let operatorMailbox: OperatorMailbox | undefined;
    let inside: InsideSession | undefined;
    let machineWorkspace: string | undefined;
    let platformContractRoot: string | undefined;
    const skillScope = { runId, unitRunId, attempt: unitRun.attempt, unitId: unit.id, businessSystemId: unit.businessSystemId };
    const skills = this.options.platformContractRoot || this.options.operatorMailbox ? undefined : this.options.skills;
    let foremanActionRequested = false;
    let finishing = false;
    let claimed: UnitRun | undefined;
    let delegation: Awaited<ReturnType<typeof prepareOperatorCredentialDelegation>>;
    let startup: (Parameters<typeof operatorStartupPermission>[1] & { network: ReturnType<typeof operatorContainerNetwork> }) | undefined;
    try {
      let preparedProfile = configuredProfile;
      const prepareImage = configuredProfile.executionMode === "trusted_container" ? this.options.prepareHarnessImage : undefined;
      if (!remote && (configuredProfile.image || prepareImage)) {
        try {
          const prepared = prepareImage ? await turn.wait(prepareImage(configuredProfile)) : configuredProfile;
          if (!prepared || (prepareImage && !prepared.image)) return null;
          preparedProfile = prepared;
          if (prepared.image && this.options.ensureRuntime) await turn.wait(this.options.ensureRuntime());
        } catch (error) {
          if (!this.closed) this.awaitingRuntime.set(unitRunId, runId);
          if (prepareImage && !this.closed && !this.cancelledRuns.has(runId)) this.options.events.publish("operator.runtime.blocked", {
            runId, unitRunId, runtime: definition.id, reason: error instanceof Error ? error.message : "container-runtime-unavailable",
          });
          if (!this.closed && !this.cancelledRuns.has(runId)) {
            const inboxId = this.options.store.recordOperatorImageWait(unitRun, unit);
            if (inboxId) this.options.onForemanWait?.(inboxId);
          }
          return null;
        }
      }
      const profile = preparedProfile;
      const tools = createOperatorTools({
        clock: this.options.store.clock,
        ...this.options.chrome,
        container: Boolean(profile.image),
        managedImage: profile.imageOrigin === "managed",
        outputDirectory: () => undefined,
        projectSources: () => sourceMounts,
        verify: () => {
          if (!this.options.store.ownsRunningUnitRun(unitRun.id, owner.token)) {
            throw new FactoryError("OPERATOR_TOOL_CLAIM_LOST", "本次执行已结束，无法调用工具");
          }
        },
        printed: (receipt) => this.options.events.publish("operator.tool.html.printed", { runId, unitRunId, ...receipt }),
      });
      if (this.closed || this.cancelledRuns.has(runId)) return null;
      claimed = this.options.store.claimUnitRun(runId, unit.id, sessionId, owner, unitRun.attempt);
      if (!claimed) return;
      secretRestartTimer = setInterval(() => {
        if (secretRestartPending() || !this.options.store.ownsRunningUnitRun(unitRun.id, owner.token)) {
          this.programs.get(unitRun.id)?.abort();
          void turn.closeForRestart();
        }
      }, 1_000);
      this.options.events.publish("operator.run.claimed", { runId, unitRunId, unitId: unit.id, sessionId, harness: definition.id, transport: remote ? "remote" : useAcp ? "acp" : "official-cli", model });
      if (remote) {
        if (unit.metadata.capabilityPlan !== undefined) throw new Error("CAPABILITY_REMOTE_UNAVAILABLE");
        const outputs = await runRemoteOperator({store:this.options.store,unit,claimed,route:remote,model,a2a:this.options.a2a,
          runtime:definition.id,claim:owner.token,maxTurns:configuredProfile.maxTurns,signal:turn.signal,machines:this.options.authoredMachines,
          log:(name,data)=>this.options.events.publish(name,data),
          report:(data,refs)=>foremanActionRequested=this.reportSignal(unit,claimed!,data,"harness",owner.token,refs)});
        if (!outputs || this.closed || this.cancelledRuns.has(runId) || turn.signal.aborted) return;
        const completed=this.options.store.completeUnitRun(unitRun.id,"completed",outputs,undefined,owner.token);
        if (completed) {
          const success=completed.status==="completed";
          this.options.events.publish(success?"operator.run.completed":"operator.run.failed",completed);
          this.signal(unit,unitRun,success?"completed":"failed",success?"info":"error",
            success?"Operator 已完成本轮工作":"Operator 本轮工作失败",
            {detail:completed.error,refs:completed.outputs,requiresAction:!success});
          if(success) return completed.id;
        }
        return;
      }
      const project = unit.projectId ? this.options.store.getProject(unit.projectId) : undefined;
      const ownProject = project?.businessSystemId === unit.businessSystemId ? project : undefined;
      // A trusted container Operator owns repository preparation. The control
      // plane only resolves local folders and uploaded bytes for mounts in this
      // path. Repository cloning is explicitly deferred to the container.
      const needsHostMounts = ownProject?.sources.some((source) => source.kind !== "repo_url") === true;
      if (ownProject && this.options.prepareSources && (!profile.image || needsHostMounts)) {
        const sourceOptions = { cloneRepositories: false, native: !profile.image };
        await turn.wait(this.options.prepareSources(ownProject, sourceOptions).then((result) => {
          if (finishing) result?.close();
          else sourceMounts = result;
        }));
      }
      const sources = sourceMounts?.facts ?? (ownProject ? projectSourceFacts(ownProject, !profile.image) : []);
      if (developer && this.options.machineDevelopment && !this.options.operatorMailbox) {
        machineWorkspace = mkdtempSync(join(tmpdir(), "mao-machine-workspace-"));
        if (profile.image) chmodSync(machineWorkspace, 0o777);
      }
      const perception = !this.options.operatorMailbox ? this.options.authoredMachines?.perceptionRuntime : undefined;
      const taskContext: OperatorTaskContext = perception ? {
        perception: { ...definition.perceptionCapabilities, transport: useAcp ? "acp" : "official-cli" },
      } : {};
      const program = skills && new OperatorProgram({ scope: skillScope, claim: { owner: owner.token }, skills, db: this.options.store.db,
        now: () => this.options.store.clock.now(),
        verify: async () => {
          if (this.closed || this.cancelledRuns.has(runId) || !this.options.store.ownsRunningUnitRun(unitRun.id, owner.token) || secretRestartPending()) {
            throw new FactoryError("OPERATOR_SCRIPT_CLAIM_LOST", "本次脚本执行已结束");
          }
        },
        event: (type, data) => this.options.events.publish(type, data),
        redact: value => redactCredentialValues(value, Object.values(credentials)),
      });
      await program?.restore();
      const offerAuthorRepair=async (signal:AbortSignal)=>{
        const job=program?.authorJob(signal);
        if (!job || await dispatchAuthorRepair(this.options,job)!=="waiting") return false;
        this.options.store.completeUnitRun(unitRunId,"waiting_resources",[...outputIds],"waiting-script-repair",owner.token);
        return true;
      };
      if (program?.escalation) {
        if (await offerAuthorRepair(turn.signal)) return;
        foremanActionRequested = this.reportSignal(unit, claimed, program.escalation, "script", owner.token, outputIds);
        return null;
      }
      if (!this.options.operatorMailbox) {
        const calls = this.machineCalls(unit, claimed, owner.token, taskContext, machineWorkspace ? {
          root: machineWorkspace, container: Boolean(profile.image), target: profile.image ? machineWorkspaceTarget : undefined,
        } : undefined, (refs) => refs.forEach((ref) => outputIds.add(ref)));
        operatorMailbox = openOperatorMailbox(async (args) => {
          const visible = redactCredentialValues(args, Object.values(credentials)) as Record<string, unknown>;
          foremanActionRequested = this.reportSignal(unit, claimed!, visible, program?.active ? "script" : "harness", owner.token, outputIds);
        }, program ? program.wrap(calls) : calls, tools, skills && ((op, args) => skills.mailbox(skillScope, op, args, async () => {
           if (!this.options.store.ownsRunningUnitRun(unitRun.id, owner.token)) throw new Error("OPERATOR_SKILL_CLAIM_LOST");
         }, (value) => redactCredentialValues(value, Object.values(credentials)) as string)),
          () => { if (foremanActionRequested || program?.yielding) void turn.close(); if (foremanActionRequested) this.programs.get(unitRun.id)?.abort(); },
          undefined, () => !taskContext.waiting);
      }
      const operatorLocale = getActivePlatformSettings().promptLocale;
      if (!this.options.platformContractRoot && operatorMailbox) {
        platformContractRoot = writePlatformContract(join(operatorMailbox.root, "platform"), "operator", operatorLocale);
      }
      const materials = this.options.store.resolveBusinessRunMaterialRefs(unit.businessSystemId, runId, claimed.inputs);
      if (materials.some(({ ref, record }) => !record && /^(?:artifact|record|material):\/\//.test(ref))) throw new Error("business-run-input-ref-unavailable");
      const upstreamRefs = materials.flatMap(({ ref, record, upstream }) => upstream && record ? [ref] : []);
      materialStage = profile.image && (ownProject || developer) ? this.options.materialStage?.()
        : ownProject && !developer ? this.options.materialStage?.("native") : undefined;
      const localArtifactIds = materials.flatMap(({ record, upstream }) => record && materialStage && !upstream ? [record.id] : []);
      const grants = [
        ...this.options.store.artifactFileGrants(unit.businessSystemId, localArtifactIds),
        ...materials.flatMap(({ upstreamFiles }) => upstreamFiles ?? []),
      ];
      if (!profile.image && grants.length && !materialStage) nativeInputStage = this.options.materialStage?.("native");
      const inputStage = materialStage ?? nativeInputStage;
      const materialInputs = inputStage ? await turn.wait(inputStage.prepareInputs(grants, { native: !profile.image })) : undefined;
      taskContext.files = materialInputs?.files;
      const assigned = await operatorDispatchTask(this.options.authoredMachines, this.options.store, unit, claimed, taskContext);
      inside = taskContext.inside = await prepareInside({ applications:this.options.applications, synchronous: true, root: this.options.factoryRoot, store: this.options.store, operator: unit,
        attempt: claimed, primaryMachineId: assigned.primaryMachineId, native: !!(useAcp && !remote && operatorMailbox && platformContractRoot),
        ...(this.options.machineDevelopment && assigned.primaryMachineId && { runtime: { machineId: assigned.primaryMachineId,
          transition: (type, details) => this.options.machineDevelopment!.transitionRuntimeLifecycle(assigned.primaryMachineId!, type, details),
          acquire: (machineId, kind, releaseId, configurationRef) => this.options.machineDevelopment!.acquireCapabilityRuntime(machineId, kind, releaseId, configurationRef) } }),
        active: () => !this.closed && !this.cancelledRuns.has(runId) && this.options.store.ownsRunningUnitRun(unitRun.id, owner.token) });
      const assignment = { ...assigned, ...(inside && { capabilities: inside.summary() }) };
      const productionTask = program?.agentTask(assignment) ?? { ...assignment, program: undefined, execution: undefined };
      for (const receipt of productionTask.receipts) outputIds.add(receipt.ref);
      const resourceBindings = await listBusinessResourceGrants(this.options.store.db, unit.id);
      if (!program?.ready && !program?.finished) {
        const resources = ownProject ? this.options.store.unitSecretRequests(unitRun.id) : [];
        const credentialName = harnessCredentialVariable(definition);
        delegation = await prepareOperatorCredentialDelegation(profile.id, model, profile.baseUrl, Boolean(profile.image), {
          observe: state => { this.options.events.publish("operator.credential.checked", { runId, unitRunId,
            attempt: unitRun.attempt, selectedProfileId: profile.id, credentialGrant: state }); },
          record: async (id) => this.options.store.getPlatformRecord(operatorCredentialKey(id))?.value,
          unit: async () => this.options.store.getBusinessUnit(unit.id), profiles: async () => this.options.store.listHarnessProfiles(),
          secret: async (grant) => {
            const ref = this.options.store.listHarnessProfiles().find((source) => operatorCredentialSourceMatches(grant, source))?.secretRef;
            return ref ? this.options.readSecret?.(ref) : undefined;
          },
          ownsClaim: async () => this.options.store.ownsRunningUnitRun(unitRun.id, owner.token),
        });
        if (delegation && !credentialName) throw new Error("operator-credential-delegation-runtime-unsupported");
        const requiredResources = delegation ? resources.filter(({ name }) => name !== credentialName) : resources;
        if (!delegation && credentialName && !requiredResources.some(({ name }) => name === credentialName)) {
          const deploymentResource = ownProject?.secretRequests.find(({ name, status }) => name === credentialName && status === "available")
            ?? ownProject?.secretRequests.find(({ name, status }) => name === credentialName && status === "requested");
          if (deploymentResource) {
            this.options.store.linkUnitSecret(unitRun.id, deploymentResource.id);
            requiredResources.push(deploymentResource);
          }
        }
        if (requiredResources.some(({ status }) => status === "requested")) {
          this.options.store.completeUnitRun(unitRun.id, "waiting_resources", [], "waiting-project-secrets", owner.token);
          return null;
        }
        for (const resource of requiredResources) {
          if (resource.projectId !== unit.projectId || resource.status !== "available" || !projectCredentialName(resource.name)) continue;
          const value = await this.options.readSecret?.(resource.vaultRef);
          if (!value) throw new Error("project-credential-vault-entry-missing");
          credentials[resource.name] = value;
        }
        for (const { name, secret } of await readBoundBusinessSecrets(this.options.store, unitRun.id, owner.token, resourceBindings)) {
          if (!projectCredentialName(name) || (delegation && name === credentialName) || Object.hasOwn(credentials, name)) continue;
          const value = secret?.status === "available" && await this.options.readSecret?.(secret.vaultRef);
          if (value) credentials[name] = value;
          else requested.set(name, typeof secret?.metadata.purpose === "string" ? secret.metadata.purpose : undefined);
        }
        if (requested.size) {
          waitForResources();
          return;
        }
        // A project can use the automatically provisioned Foreman profile when
        // no separate Operator profile exists. Reuse that profile's stored
        // Harness credential so the Operator receives the same configured
        // provider without requiring a second manual secret setup.
        if (credentialName && delegation) credentials[credentialName] = delegation.token;
        else if (credentialName && !credentials[credentialName] && profile.secretRef && this.options.readSecret) {
          const value = await this.options.readSecret(profile.secretRef);
          if (value) credentials[credentialName] = value;
        }
        if (missingNamedCodexCredential(profile, profile.baseUrl, credentials)) {
          this.options.store.completeUnitRun(unitRun.id, "waiting_resources", [], "operator-codex-credential-required", owner.token);
          return null;
        }
      }
      const sandboxGrant = activeSandboxGrant(this.options.store, unit);
      if (sandboxGrant && !profile.image) {
        const waiting = this.options.store.completeUnitRun(unitRun.id, "waiting_resources", [], "SANDBOX_GRANT_UNSUPPORTED", owner.token);
        if (!waiting) return null;
        this.options.store.prepareCapabilityResolution({ sessionId: claimed.sessionId, businessSystemId: unit.businessSystemId, targetId: unit.id, unitRunId: claimed.id, projectId: unit.projectId, profileId: profile.id, grant: sandboxGrant });
        return null;
      }
      const sandboxMounts = sandboxMountsForGrant(sandboxGrant, ownProject?.sources ?? [], sourceMounts);
      const providerBase = delegation?.baseUrl ?? profile.baseUrl;
      const network = profile.image ? operatorContainerNetwork(profile.network) : "none";
      startup = { image: profile.image, network, baseUrl: providerBase, grant: sandboxGrant };
      if (secretRestartPending()) return;
      const selectedSkills = await skills?.select(skillScope, Boolean(profile.image)) ?? [];
      if (skills && selectedSkills.length && platformContractRoot) {
        await skills.stage(platformContractRoot, selectedSkills, Boolean(profile.image));
      }
      const permissionFeedback = this.options.store.getOperatorPermissionFeedback(unitRun.id);
      const questionAnswers = this.options.store.getOperatorQuestionAnswers(claimed.id, claimed.attempt);
      let failed = false;
      let failureReason: string | undefined;
      let terminal = false;
      const driveAgent = (resume?: { sessionId: string; wake: OperatorWake }) => withPerceptionTurn(perception, unit, claimed!, async (wake, traceEvent, traceCost) => {
        if (perception && (this.closed || this.cancelledRuns.has(runId) || !this.options.store.ownsRunningUnitRun(unitRun.id, owner.token))) return;
        terminal = false;
        const cursor = perceptionSession(taskContext, resume?.sessionId);
        const session = await turn.start(transport, {
          task: this.taskFor(operatorLocale, unit, runId, productionTask, sources, materials, materialInputs?.files ?? [], permissionFeedback, questionAnswers, claimed!.outputs, developer ? unit.metadata.requirements : ownProject?.metadata.requirements, resourceBindings),
          ...(wake?.contextTail && { contextTail: wake.contextTail, contextCurrent: wake.contextCurrent }),
          ...(wake?.contextImages && { contextImages: wake.contextImages }),
          ...(wake?.perceptionStep && { perceptionStep: wake.perceptionStep }),
          ...(resume && { resumeId: resume.sessionId, requireSessionResume: true }),
          promptLocale: operatorLocale,
          contract: operatorContract(operatorLocale, {
            mode: developer ? "developer" : "production", mailbox: !!operatorMailbox, machines: !!this.options.authoredMachines,
            skills: !!skills, pinned: selectedSkills.length > 0, trial: selectedSkills.some(skill => skill.trial),
            feedback: permissionFeedback.length > 0, resuming: false, execution: productionTask.execution,
          }),
          model,
          thinkingEffort: profile.thinkingEffort,
          contextTokens: profile.contextTokens,
          requireModelSelection: explicitModel,
          continueTruncatedText: true,
          env: { ...credentials, ...harnessEndpointEnv(definition, providerBase) },
          cwd: !profile.image && operatorMailbox ? machineWorkspace ?? operatorMailbox.root : this.cwd,
          containerImage: profile.image,
          network,
          allowOperatorBridge: network === "bridge",
          egressBaseUrl: providerBase,
          delegatedModelPort: delegation?.containerPort,
          operatorWritableWorkspace: profile.harnessAccess === "full_container" || Boolean(profile.image && materialStage),
          operatorHarnessAccess: profile.harnessAccess === "full_container" ? "full_container" : "standard",
          projectSources: profile.image ? sourceMounts?.mounts : undefined,
          operatorSandboxGrant: sandboxGrant,
          operatorPermissionActive: () => this.options.store.ownsRunningUnitRun(unitRun.id, owner.token),
          operatorSandboxMounts: sandboxMounts,
          platformContractRoot: this.options.platformContractRoot ?? platformContractRoot,
          operatorMailbox: this.options.operatorMailbox ?? operatorMailbox?.root,
          ...((inside || assignment.mcu?.native.length) && platformContractRoot && operatorMailbox && {
            mcpServers: operatorCapabilityServers(platformContractRoot, operatorMailbox.root, !!profile.image, inside, assignment.mcu),
          }),
          machineWorkspace,
          materialFiles: profile.image && materialStage ? { inputs: materialInputs?.mounts ?? [] } : undefined,
        });
        wake?.confirmDelivery?.();
        startup = undefined;
        cursor.observe(session.officialSessionId);
        if (foremanActionRequested || program?.yielding || this.closed || this.cancelledRuns.has(runId)) return;
        if (useAcp) {
          this.options.events.publish("operator.harness.opened", { runId, unitRunId, attempt: unitRun.attempt ?? 1,
            transport: "acp", officialSessionId: session.officialSessionId ?? session.id });
          this.options.store.noteUnitSession(unitRun.id, session.id, owner.token);
          recordedSessionId = session.id;
        }
        const secretValues = Object.values(credentials);
        const redactors = secretValues.map(value => new ForemanReplyRedactor(value));
        let finished = false;
        let recordsProduced = false;
        const privateTool = privateA2ATool();
        for await (const emitted of turn.events(session)) {
          if (this.closed || secretRestartPending()) return;
          cursor.observe(emitted.sessionId);
          const event = redactCredentialValues(emitted, secretValues) as HarnessEvent;
          traceEvent?.(event);
          if (skills && selectedSkills.length && platformContractRoot) {
            await skills.observe(skillScope, selectedSkills, event, profile.image ? platformContractTarget : platformContractRoot);
          }
          if (event.sessionId && event.sessionId !== recordedSessionId) {
            if (!useAcp && recordedSessionId === sessionId) this.options.events.publish("operator.harness.opened", {
              runId, unitRunId, attempt: unitRun.attempt ?? 1, transport: "official-cli", officialSessionId: event.sessionId });
            this.options.store.noteUnitSession(unitRun.id, event.sessionId, owner.token);
            recordedSessionId = event.sessionId;
          }
          if (event.type === "record") {
            failed = true;
            failureReason = "operator-direct-product-forbidden";
          }
          if (event.type === "secret.request") {
            const metadata = event.metadata && typeof event.metadata === "object" ? event.metadata as Record<string, unknown> : {};
            const name = metadata.name;
            if (unit.projectId && projectCredentialName(name) && !Object.hasOwn(credentials, name)) {
              if (requested.size < 32) requested.set(name, typeof metadata.purpose === "string" ? metadata.purpose : undefined);
            } else {
              failed = true;
              if (developer) failureReason = "developer-operator-secret-requires-project";
            }
          }
          if (event.type === "operator.signal" && this.reportSignal(unit, claimed!, { text: event.text, ...event.metadata }, "harness", owner.token, outputIds)) {
            foremanActionRequested = true;
            await turn.wait(session.close());
            break;
          }
          const source = harnessEventTransportFailure(event) ? "transport" : event.type === "session.failed" || harnessEventOfficialFailure(event) ? "official" : event.metadata?.processExit === true ? "process" : undefined;
          const identity = { runId, unitRunId, unitId: unit.id, attempt: claimed!.attempt, sessionId: event.sessionId ?? session.id, harness: definition.id };
          if (event.type === "text.delta") {
            const visible = operatorVisibleText(emitted);
            const text = visible && redactors.reduce((value, redactor) => redactor.write(value), visible);
            if (text) this.options.events.publish("operator.session.text.delta", { ...identity, text });
          } else {
            const payload = privateTool(event) ? identity :
              { ...identity, text: event.text, metadata: event.metadata, ...(source ? { source } : {}), ...(event.raw ? { raw: event.raw } : {}) };
            this.options.events.publish(`operator.session.${event.type}`, payload);
          }
          if (event.type === "session.failed" || harnessEventOfficialFailure(event) || harnessEventTransportFailure(event)) {
            failed = true;
            failureReason = harnessFailurePayload(event);
          }
          if (harnessEventTerminal(event) && !harnessEventTransportFailure(event)) finished = true;
        }
        if (session.reportedCost) traceCost?.(session.reportedCost);
        const tail = redactors.reduce((value, redactor) => redactor.write(value) + redactor.finish(), "");
        if (tail) this.options.events.publish("operator.session.text.delta",
          { runId, unitRunId, unitId: unit.id, attempt: claimed!.attempt, sessionId: recordedSessionId ?? session.id, harness: definition.id, text: tail });
        if (this.closed || this.cancelledRuns.has(runId)) return;
        if (foremanActionRequested || program?.yielding) return;
        if (requested.size) {
          waitForResources();
          return;
        }
        if (!failed && !finished) {
          failed = true;
          failureReason = "official-harness-did-not-finish";
        }
        terminal = true;
        if (perception && !failed) {
          await turn.wait(session.close());
          return { sessionId: cursor.confirmed() };
        }
      }, resume?.wake);
      if (!program?.ready && !program?.finished) {
        try {
          await drivePerceptionTurns(perception, unit, claimed, taskContext, {
            signal: turn.signal, active: () => !this.closed && !this.cancelledRuns.has(runId) && !secretRestartPending()
              && this.options.store.ownsRunningUnitRun(unitRun.id, owner.token),
          }, driveAgent);
        }
        catch (cause) {
          if (!program?.yielding) {
            if (!program?.unresolved || this.closed || this.cancelledRuns.has(runId)) throw cause;
            foremanActionRequested = this.reportSignal(unit, claimed, program.unresolved, "harness", owner.token, outputIds);
            return null;
          }
        }
        if (terminal && program?.unresolved && (failed || !outputIds.size || productionTask.outstanding && outputIds.size === productionTask.receipts.length)) {
          foremanActionRequested = this.reportSignal(unit, claimed, program.unresolved, "harness", owner.token, outputIds);
          return null;
        }
      }
      if (this.closed || this.cancelledRuns.has(runId) || secretRestartPending() || foremanActionRequested) return;
      if (program?.ready && operatorMailbox && platformContractRoot) {
        const control = new AbortController();
        this.programs.set(unitRunId, control);
        await turn.closeForRestart();
        delegation?.close();
        delegation = undefined;
        taskContext.script = true;
        const status = await runManagedProgram(program, control.signal, {
          container: Boolean(profile.image), provider: this.options.scriptProvider, mailbox: await operatorMailbox.handoff(),
          contract: platformContractRoot, sources: sourceMounts?.mounts, materials: materialInputs?.mounts,
          projectId: unit.projectId, task: { ...assignment, ...(assignment.mcu && { mcu: perceptionTools() }),
            projectSources: sources, permissionFeedback, questionAnswers },
        });
        if (status !== "completed") {
          if (program.escalation) {
            if (await offerAuthorRepair(control.signal)) return;
            foremanActionRequested = this.reportSignal(unit, claimed, program.escalation, "script", owner.token, outputIds);
            return null;
          }
          restart.ready = Boolean(this.options.store.db.transaction(() => {
            if (this.options.store.ownsRunningUnitRun(unitRunId, owner.token)) return this.options.store.requeueUnitRun(unitRunId);
          }).immediate());
          return;
        }
        failed = false;
        terminal = true;
      } else if (program?.finished) terminal = true;
      if (!terminal) return;
      const error = failed ? failureReason ?? "official-harness-failed" : undefined;
      const completed = this.options.store.completeUnitRun(unitRun.id, failed ? "failed" : "completed", [...outputIds], error, owner.token);
      if (completed) {
        this.options.events.publish(completed.status === "completed" ? "operator.run.completed" : "operator.run.failed", completed);
        this.signal(unit, unitRun, completed.status === "completed" ? "completed" : "failed",
          completed.status === "completed" ? "info" : "error",
          completed.status === "completed" ? "Operator 已完成本轮工作" : "Operator 本轮工作失败", {
            detail: completed.error,
            refs: completed.outputs,
            requiresAction: completed.status !== "completed",
          });
      }
      if (completed?.status === "completed") return completed.id;
    } catch (error) {
      if (this.closed || this.cancelledRuns.has(runId) || foremanActionRequested) return;
      if (!claimed) throw error;
      const permission = startup && operatorStartupPermission(error, startup);
      if (permission) {
        const queued = this.options.store.waitForOperatorPermission({
          ...permission,
          runId, unitRunId, unitId: unit.id, businessSystemId: unit.businessSystemId, projectId: unit.projectId,
          source: "platform", refs: [],
          dedupeKey: `${unitRunId}:${permission.kind}:${permission.requiredResource}:${owner.token}`,
        }, [...outputIds], owner.token);
        if (queued) {
          for (const event of queued.events) this.options.events.notifyCommitted(event);
          this.options.onForemanWait?.(queued.envelope.id);
        }
        return;
      }
      if (error instanceof SourceToolUnavailableError && unit.projectId) {
        const request = this.options.store.createSourceToolRequest({
          unitRunId: unitRun.id,
          projectId: unit.projectId,
          tool: error.tool,
          source: error.source,
        });
        const waiting = this.options.store.completeUnitRun(unitRun.id, "waiting_resources", [...outputIds], undefined, owner.token);
        if (waiting) {
          this.options.events.publish("source.tool.requested", {
            id: request.id,
            projectId: request.projectId,
            unitRunId: unitRun.id,
            tool: request.metadata.tool,
            source: request.metadata.source,
            status: request.status,
          });
          this.options.events.publish("operator.run.waiting_resources", waiting);
          this.signal(unit, unitRun, "resource_request", "blocking", `Operator 需要工具 ${error.tool} 才能继续`, {
            detail: error.message,
            requiredResource: error.tool,
            requestedAction: "准备项目来源工具并恢复运行",
            refs: [request.id],
            requiresAction: true,
          });
        }
        return;
      }
      const message = redactCredentialValues(error instanceof Error ? error.message : "official-harness-failed", Object.values(credentials)) as string;
      const completed = this.options.store.completeUnitRun(unitRun.id, "failed", [...outputIds], message, owner.token);
      if (completed) {
        this.options.events.publish("operator.run.failed", completed);
        this.signal(unit, unitRun, "failed", "error", "Operator 执行失败", { detail: message, requiresAction: true });
      }
    } finally {
      const managed = this.programs.delete(unitRunId);
      if (claimed && operatorMailbox) this.options.authoredMachines?.perceptionRuntime?.release({
        runId, unitRunId, attempt: claimed.attempt,
      });
      if (managed && this.closed && this.options.store.ownsRunningUnitRun(unitRunId, owner.token)) this.options.store.requeueUnitRun(unitRunId);
      finishing = true;
      await skills?.finish(skillScope).catch(() => undefined);
      delegation?.close();
      try { await (foremanActionRequested ? turn.closeForRestart() : turn.close()); }
      finally {
        if (secretRestartTimer !== undefined) clearInterval(secretRestartTimer);
        this.turns.delete(unitRun.id);
        try { await operatorMailbox?.stop(); }
        finally {
          await inside?.close();
          operatorMailbox?.remove();
          if (machineWorkspace) rmSync(machineWorkspace, { recursive: true, force: true, maxRetries: 3 });
          try { sourceMounts?.close(); }
          finally {
            try { materialStage?.close(); } finally { nativeInputStage?.close(); }
            if (claimed && secretRestartPending()) {
              await turn.closeForRestart();
              restart.ready = Boolean(this.options.store.requeueUnitRun(unitRun.id, owner.token));
            }
          }
        }
      }
    }
  }

  private operatorRevision(unit: BusinessUnit) {
    let row: { id: string; patch_summary: string; capabilities: string; configuration: string } | undefined;
    try {
      row = this.options.store.db.query<NonNullable<typeof row>>(
        "SELECT id,patch_summary,capabilities,configuration FROM runtime_revisions WHERE business_system_id=? AND target_kind='operator' AND target_id=? AND status='active' ORDER BY activated_at DESC,id DESC LIMIT 1",
      ).get(unit.businessSystemId, unit.id) ?? undefined;
    } catch { /* Older standalone Operator stores do not have runtime revision tables. */ }
    return row && { id: row.id, summary: row.patch_summary, capabilities: JSON.parse(row.capabilities || "{}"),
      configuration: JSON.parse(row.configuration || "{}") };
  }

  private taskFor(locale: import("./platform-settings").PlatformLocale, unit: BusinessUnit, runId: string, productionTask: Awaited<ReturnType<typeof operatorDispatchTask>>, sources: ReturnType<typeof projectSourceFacts>, materials: MaterialRecord[], mounted: MountedFile[], permissionFeedback: OperatorPermissionFeedback[], questionAnswers: import("./operator-question").QuestionAnswer[], previousOutputs: string[], requirements?: unknown, resourceBindings: BusinessResourceBinding[] = []): string {
    const project = unit.projectId ? this.options.store.getProject(unit.projectId) : undefined;
    const projectRequirements = requirements ?? (typeof project?.metadata.requirements === "string" ? project.metadata.requirements.trim() : "");
    const positions = new Map(mounted.map((file) => [`${file.artifactId}:${file.position}`, file]));
    const inputs = materials.map(({ ref, record }) => {
      if (!record) return { ref };
      return {
        ref, record_type: record.recordType, kind: record.kind, title: record.title,
        description: record.description, summary: record.summary, purpose: record.purpose,
        files: record.files?.map(({ ref, path, mediaType, digest }, index) => {
          const staged = positions.get(`${record.id}:${index}`);
          return { ref, path, mediaType, digest, ...(staged?.localPath ? { localPath: staged.localPath } : { containerPath: staged?.containerPath }) };
        }),
      };
    });
    const runtimeRevision = this.operatorRevision(unit);
    let machineRevision: { id: string; patch_summary: string; capabilities: string; configuration: string } | undefined;
    if (unit.projectId) try {
      machineRevision = this.options.store.db.query<{ id: string; patch_summary: string; capabilities: string; configuration: string }>(
        "SELECT revision.id,revision.patch_summary,revision.capabilities,revision.configuration FROM runtime_revisions AS revision JOIN business_units AS machine ON machine.id=revision.target_id WHERE revision.business_system_id=? AND revision.target_kind='machine' AND machine.project_id=? AND machine.kind='machine' AND revision.status='active' AND (?='' OR machine.id=?) ORDER BY revision.created_at DESC,revision.id DESC LIMIT 1",
      ).get(unit.businessSystemId, unit.projectId, productionTask.primaryMachineId ?? "", productionTask.primaryMachineId ?? "") ?? undefined;
    } catch { /* Older standalone Operator stores do not have runtime revision tables. */ }
    const activeMachineRevision = machineRevision ? {
      id: machineRevision.id,
      summary: machineRevision.patch_summary,
      capabilities: JSON.parse(machineRevision.capabilities || "{}"),
      configuration: JSON.parse(machineRevision.configuration || "{}"),
    } : undefined;
    return composeOperatorTask(locale, {
      developer: isDeveloperOperator(unit), runId, operator: unit.name, projectId: unit.projectId ?? "",
      requirements: projectRequirements, kernel: this.options.store.getBusinessRun(runId)?.metadata.kernel,
      context: { projectSources: sources, materials: inputs, productionTask, runtimeRevision, machineRevision: activeMachineRevision,
        ...(resourceBindings.length ? { resourceBindings } : {}),
        ...(permissionFeedback.length ? { permissionFeedback } : {}),
        ...(questionAnswers.length ? { questionAnswers, previousOutputs } : {}) },
    });
  }

}
