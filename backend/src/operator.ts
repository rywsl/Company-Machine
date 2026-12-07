import { operatorOutputGate, verifyOutputRecord, verifyPrintedDocument } from "./operator-output-gate";
import type { EventBus } from "./event-bus";
import type { ArtifactFileGrant, SqliteStore } from "./db";
import type { Artifact, BusinessUnit, Event, HarnessProfile, OperatorSignalKind, OperatorSignalSeverity, UnitRun } from "./models";
import type { OperatorSignalInput } from "./db";
import { materialOutputRoot, type CollectedMaterialFile, type createMaterialFileStage, type StagedMaterialFile } from "./material-files";
import { projectSourceFacts } from "./project-sources";
import type { PrepareProjectSources, PreparedProjectSources } from "./project-source-mounts";
import { AcpTransport, defaultAcpSpawn, type AcpSpawn } from "./acp";
import { OfficialCliTransport, useAcpProcess, harnessControlPlaneRoot, harnessCredentialVariable, harnessEndpointEnv, harnessFailurePayload, harnessFailureReason, harnessEventOfficialFailure, harnessEventTerminal, harnessEventTransportFailure, type HarnessEvent, type OfficialSpawn, type OperatorSandboxMount } from "./harness";
import { HarnessTurn } from "./harness-turn";
import { isDeveloperOperator, operatorContainerNetwork } from "./operator-binding";
import { operatorCredentialKey, operatorCredentialSourceMatches, prepareOperatorCredentialDelegation } from "./operator-credential-delegation";
import { operatorStartupPermission } from "./harness-sandbox";
import { createUnitRunOwner, unitRunOwnerExited, unitRunProcessScope } from "./unit-run-owner";
import { SourceToolUnavailableError } from "./source-fetcher";
import { join } from "node:path";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { operatorMachines } from "./operator-machines";
import type { AuthoredMachineRuntime } from "./authored-machine";
import { machineWorkspaceEnv, machineWorkspaceTarget, type MachineDevelopment, type MachineWorkspace } from "./machine-development";
import { openOperatorMailbox, operatorMachineContract, platformContractTarget, writePlatformContract, type OperatorMailbox } from "./platform-contract";
import { createOperatorTools, operatorOutputDirectoryEnv, operatorToolsContract } from "./operator-tools";
import { operatorSkillManifest, type OperatorSkills } from "./operator-skills";
import { FactoryError } from "./legacy/errors";
import { validateOperatorSandboxGrant, type OperatorSandboxGrant } from "./runtime-revisions";
import { getActivePlatformSettings } from "./platform-settings";
import { promptText } from "./prompt-catalog";
import type { OperatorPermissionFeedback } from "./operator-permission-feedback";
import { scriptMachineCall } from "./run-work-log";
import { randomUuid } from "./legacy/foundation";
import { businessResourceSignal, isBusinessCredentialName, listBusinessResourceGrants, readBoundBusinessSecrets, type BusinessResourceBinding } from "./business-resource-grants";
import type { ResearchBrowserRuntime } from "./research-browser";

export interface OperatorCoordinatorOptions {
  store: SqliteStore;
  authoredMachines?: AuthoredMachineRuntime;
  machineDevelopment?: MachineDevelopment;
  events: EventBus;
  cwd?: string;
  spawn?: OfficialSpawn;
  acpSpawn?: AcpSpawn;
  onProgress?: (runId: string, completedUnitRunId?: string) => void;
  ensureRuntime?: () => Promise<void>;
  prepareHarnessImage?: (profile: HarnessProfile) => Promise<HarnessProfile | undefined>;
  readSecret?: (ref: string) => Promise<string | undefined>;
  prepareSources?: PrepareProjectSources;
  materialStage?: (target?: "native") => ReturnType<typeof createMaterialFileStage> | undefined;
  chrome?: { chromeRoot: string; chromeExecutable?: string };
  skills?: OperatorSkills;
  onForemanSignal?: (signal: OperatorSignalInput) => void;
  onForemanWait?: (inboxId: string) => void;
  /** Read-only platform role contract directory for container Operators. */
  platformContractRoot?: string;
  /** Optional request/response mailbox for script-compatible Foreman messages. */
  operatorMailbox?: string;
  researchBrowser?: ResearchBrowserRuntime;
}

type ArtifactDraft = Omit<Artifact, "id" | "createdAt">;
type PendingFiles = { draft: ArtifactDraft; staged: Array<{ position: number; file: StagedMaterialFile }> };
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

export function operatorRecordType(value: unknown): "artifact" | "material" | undefined {
  if (value === undefined) return "material";
  return value === "artifact" || value === "material" ? value : undefined;
}

function scriptOperator(unit: BusinessUnit): ScriptOperator | undefined {
  if (unit.metadata.operator_mode !== "script") return undefined;
  const script = unit.metadata.script && typeof unit.metadata.script === "object" && !Array.isArray(unit.metadata.script)
    ? unit.metadata.script as Record<string, unknown> : {};
  return typeof script.source === "string" && script.source.trim()
    ? { source: script.source, language: "javascript" }
    : undefined;
}

function scriptRecord(value: unknown, projectId: string, unit: BusinessUnit): ArtifactDraft | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const item = value as Record<string, unknown>;
  if (item.type !== undefined && item.type !== "mao.record") return undefined;
  const recordType = operatorRecordType(item.record_type);
  if (!recordType) return undefined;
  if (typeof item.kind !== "string" || typeof item.ref !== "string" || typeof item.summary !== "string" || !item.summary.trim()) return undefined;
  if (item.files !== undefined && (!Array.isArray(item.files) || item.files.some((file) => !file || typeof file !== "object" || Array.isArray(file) || typeof (file as Record<string, unknown>).ref !== "string"))) return undefined;
  return {
    projectId,
    recordType,
    kind: item.kind,
    ref: item.ref,
    title: typeof item.title === "string" ? item.title : undefined,
    description: typeof item.description === "string" ? item.description : undefined,
    summary: item.summary,
    purpose: typeof item.purpose === "string" ? item.purpose : undefined,
    status: typeof item.status === "string" ? item.status : "produced",
    producer: { operator: unit.id, machine: unit.machineRef, harness: "bun-script" },
    files: Array.isArray(item.files) ? item.files as Artifact["files"] : undefined,
    inputs: Array.isArray(item.inputs) ? item.inputs.filter((entry): entry is string => typeof entry === "string") : undefined,
    outputs: Array.isArray(item.outputs) ? item.outputs.filter((entry): entry is string => typeof entry === "string") : undefined,
    lineage: Array.isArray(item.lineage) ? item.lineage.filter((entry): entry is string => typeof entry === "string") : undefined,
    metadata: item,
  };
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
  private readonly awaitingRuntime = new Map<string, string>();
  private readonly cancelledRuns = new Set<string>();
  private closed = false;
  private readonly cwd: string;

  constructor(private readonly options: OperatorCoordinatorOptions) {
    this.cwd = options.cwd ?? harnessControlPlaneRoot;
  }

  private signal(unit: BusinessUnit, unitRun: UnitRun, kind: OperatorSignalKind, severity: OperatorSignalSeverity, summary: string, options: Partial<Pick<OperatorSignalInput, "detail" | "requiredResource" | "requestedAction" | "permissionRequest" | "refs" | "requiresAction" | "source">> = {}, execution?: { ownerToken: string; outputs: string[] }): void {
    try {
      if (!execution && (kind === "blocked" || kind === "failed")) {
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
      if (kind === "permission_request" && input.requiresAction && execution) {
        input.dedupeKey += ":" + JSON.stringify([input.permissionRequest, input.summary, input.detail, input.requestedAction]);
        const queued = this.options.store.waitForOperatorPermission(input, execution.outputs, execution.ownerToken);
        if (!queued) return;
        for (const event of queued.events) this.options.events.notifyCommitted(event);
        const requestCancelled = queued.envelope.status === "cancelled" || queued.signal.status === "cancelled";
        if (queued.duplicate && (requestCancelled || queued.signal.status === "denied" || queued.signal.status === "resolved")) {
          const failed = this.options.store.completeUnitRun(unitRun.id, "failed", execution.outputs,
            requestCancelled ? "foreman-action-cancelled" : "permission-request-already-answered", execution.ownerToken);
          if (failed) this.options.events.publish("operator.run.failed", failed);
        } else if (!queued.duplicate) {
          this.options.onForemanWait?.(queued.envelope.id);
        }
        return;
      }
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

  private signalFromEvent(unit: BusinessUnit, unitRun: UnitRun, event: HarnessEvent, execution: { ownerToken: string; outputs: string[] }): boolean {
    const metadata = event.metadata ?? {};
    const kind = metadata.kind;
    const severity = metadata.severity;
    const summary = metadata.summary ?? metadata.message ?? event.text;
    if (!this.isSignalKind(kind) || !this.isSignalSeverity(severity) || typeof summary !== "string" || !summary.trim()) return false;
    const refs = Array.isArray(metadata.refs) ? metadata.refs.filter((item): item is string => typeof item === "string") : [];
    const requiresAction = typeof metadata.requires_action === "boolean" ? metadata.requires_action
      : typeof metadata.requiresAction === "boolean" ? metadata.requiresAction : severity === "blocking" || severity === "error";
    this.signal(unit, unitRun, kind, severity, summary.trim(), {
      detail: typeof metadata.detail === "string" ? metadata.detail : undefined,
      requiredResource: typeof metadata.required_resource === "string" ? metadata.required_resource
        : typeof metadata.requiredResource === "string" ? metadata.requiredResource : undefined,
      requestedAction: typeof metadata.requested_action === "string" ? metadata.requested_action
        : typeof metadata.requestedAction === "string" ? metadata.requestedAction : undefined,
      permissionRequest: metadata.permission_request === undefined && metadata.permissionRequest === undefined
        ? undefined : validateOperatorSandboxGrant(metadata.permission_request ?? metadata.permissionRequest),
      refs,
      requiresAction,
      source: "harness",
    }, execution);
    return requiresAction;
  }

  private isSignalKind(value: unknown): value is OperatorSignalKind {
    return value === "permission_request" || value === "secret_request" || value === "resource_request"
      || value === "blocked" || value === "failed" || value === "artifact_produced" || value === "completed" || value === "question";
  }

  private isSignalSeverity(value: unknown): value is OperatorSignalSeverity {
    return value === "info" || value === "warning" || value === "blocking" || value === "error";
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
    for (const turn of this.turns.values()) void turn.close();
  }

  async cancelRun(runId: string): Promise<void> {
    this.cancelledRuns.add(runId);
    const unitRuns = this.options.store.listUnitRuns(runId);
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
        if (owner) this.options.store.interruptUnitRun(unitRun.id, owner.token);
        await this.turns.get(unitRun.id)?.close();
        await this.active.get(unitRun.id);
        if (!this.closed && unitRun.status === "running") this.options.onProgress?.(run.id, unitRun.id);
      }
    }
  }

  async stopUnitsForSecretUpdate(claims: ReadonlyArray<{ id: string; ownerToken: string }>): Promise<void> {
    const stopping = claims.filter(({ id, ownerToken }) => this.turns.has(id) && this.options.store.unitSecretRestartPending(id, ownerToken));
    const work = stopping.map(({ id }) => this.active.get(id));
    await Promise.all(stopping.map(({ id }) => this.turns.get(id)?.closeForRestart()));
    await Promise.allSettled(work);
  }

  async close(): Promise<void> {
    this.stop();
    await Promise.allSettled([...this.turns.values()].map((turn) => turn.close()));
    await Promise.allSettled(this.active.values());
  }

  private machineCalls(unit: BusinessUnit, attempt: UnitRun, ownerToken: string, workspace?: MachineWorkspace) {
    const store = this.options.store;
    const active = () => !this.closed && !this.cancelledRuns.has(attempt.runId) && store.getUnitRunOwnerToken(attempt.id) === ownerToken
      && store.getUnitRun(attempt.runId, attempt.id)?.status === "running" && !store.unitSecretRestartPending(attempt.id, ownerToken);
    const development = this.options.machineDevelopment && workspace ? { service: this.options.machineDevelopment, workspace } : undefined;
    return operatorMachines(this.options.authoredMachines, store, unit, attempt, ownerToken, active, (event, data) => this.options.events.publish(event, data), development, this.options.researchBrowser);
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
    const root = mkdtempSync(join(tmpdir(), "mao-business-script-"));
    const scriptPath = join(root, "operator.mjs");
    const inputPath = join(root, "input.json");
    let child: ReturnType<typeof Bun.spawn> | undefined;
    let mailbox: OperatorMailbox | undefined;
    let inputStage: ReturnType<typeof createMaterialFileStage> | undefined;
    try {
      const upstreamIds = resolvedMaterials.flatMap(({ record, upstream }) => upstream && record ? [record.id] : []);
      const grants = this.options.store.artifactFileGrants(null, upstreamIds);
      inputStage = grants.length ? this.options.materialStage?.("native") : undefined;
      const staged = await inputStage?.prepareInputs(grants, { native: true });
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
        project: project ? { id: project.id, name: project.name, requirements: project.metadata.requirements, sources: project.sources } : undefined,
        ...(projectId ? {} : { requirements: unit.metadata.requirements }),
        inputs: claimed.inputs,
        materials,
        machines,
        ...(permissionFeedback.length ? { permissionFeedback } : {}),
      });
      writeFileSync(scriptPath, script.source, { encoding: "utf8", mode: 0o600 });
      writeFileSync(inputPath, input, { encoding: "utf8", mode: 0o600 });
      const workspace = isDeveloperOperator(unit) && this.options.machineDevelopment ? join(root, "machine-workspace") : undefined;
      if (workspace) mkdirSync(workspace);
      const calls = this.machineCalls(unit, claimed, owner.token, workspace ? { root: workspace, container: false } : undefined);
      if (calls) mailbox = openOperatorMailbox(undefined, calls);
      child = Bun.spawn([process.execPath, scriptPath], {
        cwd: this.cwd,
        env: {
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
              ...detail, runId, unitRunId: unitRun.id, unitId: unit.id,
              businessSystemId: unit.businessSystemId, projectId, sessionId: logSessionId,
            });
          }
        } else scriptOutput.push(record);
      }
      const exitCode = await child.exited;
      if (exitCode !== 0) throw new Error(`脚本退出码 ${exitCode}`);
      const records: ArtifactDraft[] = [];
      let waitingForForeman = false;
      for (const value of scriptOutput) {
        if (value.type === "mao.signal") {
          const signal = value;
          const summary = typeof signal.summary === "string" ? signal.summary.trim() : "";
          if (!summary) continue;
          const kind = this.isSignalKind(signal.kind) ? signal.kind : "question";
          const severity = this.isSignalSeverity(signal.severity) ? signal.severity : "blocking";
          const requiresAction = signal.requires_action !== false;
          this.signal(unit, unitRun, kind, severity, summary, {
            detail: typeof signal.detail === "string" ? signal.detail : undefined,
            requiredResource: typeof signal.required_resource === "string" ? signal.required_resource : undefined,
            requestedAction: typeof signal.requested_action === "string" ? signal.requested_action : undefined,
            permissionRequest: kind === "permission_request" && (signal.permission_request !== undefined || signal.permissionRequest !== undefined)
              ? validateOperatorSandboxGrant(signal.permission_request ?? signal.permissionRequest) : undefined,
            requiresAction,
            source: "script",
          }, { ownerToken: owner.token, outputs: [] });
          if (requiresAction && kind === "permission_request") return;
          waitingForForeman ||= requiresAction;
          continue;
        }
        if (!projectId && value.type === "mao.record") throw new Error("developer-operator-record-requires-project");
        const record = projectId ? scriptRecord(value, projectId, unit) : undefined;
        if (record) records.push(record);
      }
      if (waitingForForeman) {
        const waiting = this.options.store.completeUnitRun(unitRun.id, "waiting_resources", [], "waiting-foreman-action", owner.token);
        if (waiting) this.options.events.publish("operator.run.waiting_foreman", waiting);
        return null;
      }
      if (projectId && !records.length) throw new Error("脚本没有输出 mao.record 记录");
      const saved = this.options.store.db.transaction(() => {
        const outputs: string[] = [];
        const events: Event[] = [];
        for (const draft of records) {
          if (upstreamRefs.length) draft.lineage = [...new Set([...(draft.lineage ?? []), ...upstreamRefs])];
          const invalidRefs = this.options.store.invalidBusinessRunInputRefs(unit.businessSystemId, runId, [...(draft.inputs ?? []), ...(draft.lineage ?? [])]);
          if (invalidRefs.length) throw new Error(`脚本引用了当前生产单元之外的物料: ${invalidRefs.join(", ")}`);
          const artifact = this.options.store.addArtifact(draft);
          outputs.push(`${artifact.recordType}://${artifact.id}`);
          events.push(this.options.store.appendEvent("artifact.created", artifact));
        }
        const completed = this.options.store.completeUnitRun(unitRun.id, "completed", outputs, undefined, owner.token);
        return { completed, events };
      }).immediate();
      for (const event of saved.events) this.options.events.notifyCommitted(event);
      if (saved.completed) {
        this.options.events.publish("operator.run.completed", saved.completed);
        this.signal(unit, unitRun, "completed", "info", "脚本 Operator 已完成本轮工作", { refs: saved.completed.outputs, requiresAction: false, source: "script" });
        return saved.completed.id;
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
      try { child?.kill(); } catch { /* process already exited */ }
      try { await mailbox?.stop(); } finally { mailbox?.remove(); }
      try { inputStage?.close(); } finally { rmSync(root, { recursive: true, force: true }); }
    }
  }

  private async run(runId: string, unitRunId: string, restart: { ready: boolean }): Promise<string | null | undefined> {
    if (this.closed || this.cancelledRuns.has(runId)) return;
    this.awaitingRuntime.delete(unitRunId);
    const unitRun = this.options.store.getUnitRun(runId, unitRunId);
    if (!unitRun || unitRun.status !== "queued") return;
    const unit = this.options.store.getBusinessUnit(unitRun.unitId);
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
    if (configuredProfile.executionMode === "trusted_container" && !configuredProfile.image
      && !this.options.prepareHarnessImage && !this.options.spawn && !this.options.acpSpawn) return null;
    const sessionId = `${definition.id}:${unitRun.id}`;
    const useAcp = useAcpProcess(this.options.spawn, this.options.acpSpawn);
    const owner = createUnitRunOwner();
    const turn = new HarnessTurn();
    this.turns.set(unitRun.id, turn);
    const secretRestartPending = () => this.options.store.unitSecretRestartPending(unitRun.id, owner.token);
    let secretRestartTimer: ReturnType<typeof setInterval> | undefined;
    const cli = new OfficialCliTransport(definition, turn.ownCliProcess(this.options.spawn), this.options.store.clock);
    const acpSpawn: AcpSpawn = this.options.acpSpawn ?? this.options.spawn ?? defaultAcpSpawn;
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
    let machineWorkspace: string | undefined;
    let platformContractRoot: string | undefined;
    const skillScope = { runId, unitRunId, attempt: unitRun.attempt, unitId: unit.id, businessSystemId: unit.businessSystemId };
    const skills = this.options.platformContractRoot || this.options.operatorMailbox ? undefined : this.options.skills;
    let foremanActionRequested = false;
    const pendingFiles: PendingFiles[] = [];
    let finishing = false;
    let claimed: UnitRun | undefined;
    let delegation: Awaited<ReturnType<typeof prepareOperatorCredentialDelegation>>;
    let startup: (Parameters<typeof operatorStartupPermission>[1] & { network: ReturnType<typeof operatorContainerNetwork> }) | undefined;
    try {
      let preparedProfile = configuredProfile;
      const prepareImage = configuredProfile.executionMode === "trusted_container" ? this.options.prepareHarnessImage : undefined;
      if (configuredProfile.image || prepareImage) {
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
        outputDirectory: () => materialStage?.outputDirectory,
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
        if (secretRestartPending()) void turn.closeForRestart();
      }, 1_000);
      this.options.events.publish("operator.run.claimed", { runId, unitRunId, unitId: unit.id, sessionId, harness: definition.id, transport: useAcp ? "acp" : "official-cli", model });
      const project = unit.projectId ? this.options.store.getProject(unit.projectId) : undefined;
      const ownProject = project?.businessSystemId === unit.businessSystemId ? project : undefined;
      // A trusted container Operator owns repository preparation. The control
      // plane only resolves local folders and uploaded bytes for mounts in this
      // path. Repository cloning is explicitly deferred to the container.
      const needsHostMounts = ownProject?.sources.some((source) => source.kind !== "repo_url") === true;
      if (ownProject && this.options.prepareSources && (!profile.image || needsHostMounts)) {
        const sourceOptions = profile.image ? { cloneRepositories: false } : { native: true };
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
      if (!this.options.operatorMailbox) {
        operatorMailbox = openOperatorMailbox(async (args) => {
          const visible = redactCredentialValues(args, Object.values(credentials)) as Record<string, unknown>;
          const summary = typeof visible.summary === "string" ? visible.summary.trim() : "";
          if (!summary) return;
          const requestedKind = typeof visible.kind === "string" ? visible.kind : "question";
          const kind: OperatorSignalKind = requestedKind === "permission_request" || requestedKind === "secret_request"
            || requestedKind === "resource_request" || requestedKind === "blocked" || requestedKind === "failed"
            || requestedKind === "artifact_produced" || requestedKind === "completed" || requestedKind === "question"
            ? requestedKind : "question";
          const requestedSeverity = visible.severity;
          const severity: OperatorSignalSeverity = requestedSeverity === "info" || requestedSeverity === "warning"
            || requestedSeverity === "blocking" || requestedSeverity === "error"
            ? requestedSeverity : visible.requires_action === false ? "info" : "blocking";
          this.signal(unit, unitRun, kind, severity, summary, {
            detail: typeof visible.detail === "string" ? visible.detail : undefined,
            requestedAction: typeof visible.requested_action === "string" ? visible.requested_action : undefined,
            requiredResource: typeof visible.required_resource === "string" ? visible.required_resource : undefined,
            permissionRequest: visible.permission_request === undefined && visible.permissionRequest === undefined
              ? undefined : validateOperatorSandboxGrant(visible.permission_request ?? visible.permissionRequest),
            requiresAction: visible.requires_action !== false,
            source: "script",
          }, { ownerToken: owner.token, outputs: [...outputIds] });
          if (visible.requires_action !== false) {
            foremanActionRequested = true;
            void turn.close();
          }
        }, this.machineCalls(unit, claimed, owner.token, machineWorkspace ? {
          root: machineWorkspace, container: Boolean(profile.image), target: profile.image ? machineWorkspaceTarget : undefined,
         } : undefined), tools, skills && ((op, args) => skills.mailbox(skillScope, op, args, async () => {
           if (!this.options.store.ownsRunningUnitRun(unitRun.id, owner.token)) throw new Error("OPERATOR_SKILL_CLAIM_LOST");
         }, (value) => redactCredentialValues(value, Object.values(credentials)) as string)));
      }
      if (!this.options.platformContractRoot && operatorMailbox) {
        platformContractRoot = writePlatformContract(join(operatorMailbox.root, "platform"), "operator", getActivePlatformSettings().promptLocale);
      }
      const materials = this.options.store.resolveBusinessRunMaterialRefs(unit.businessSystemId, runId, claimed.inputs);
      const upstreamRefs = materials.flatMap(({ ref, record, upstream }) => upstream && record ? [ref] : []);
      materialStage = profile.image && (ownProject || developer) ? this.options.materialStage?.()
        : ownProject && !developer ? this.options.materialStage?.("native") : undefined;
      const artifactIds = materials.flatMap(({ record, upstream }) => record && (materialStage || upstream) ? [record.id] : []);
      const grants = this.options.store.artifactFileGrants(null, artifactIds);
      if (!profile.image && grants.length && !materialStage) nativeInputStage = this.options.materialStage?.("native");
      const inputStage = materialStage ?? nativeInputStage;
      const materialInputs = inputStage ? await turn.wait(inputStage.prepareInputs(grants, { native: !profile.image })) : undefined;
      const outputDirectory = materialStage ? profile.image ? materialOutputRoot : materialStage.outputDirectory : undefined;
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
      const resourceBindings = await listBusinessResourceGrants(this.options.store.db, unit.id);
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
      const sandboxGrant = activeSandboxGrant(this.options.store, unit);
      if (sandboxGrant && !profile.image) {
        const waiting = this.options.store.completeUnitRun(unitRun.id, "waiting_resources", [], "SANDBOX_GRANT_UNSUPPORTED", owner.token);
        if (!waiting) return null;
        this.options.store.prepareCapabilityResolution({ businessSystemId: unit.businessSystemId, targetId: unit.id, unitRunId: claimed.id, projectId: unit.projectId, profileId: profile.id, grant: sandboxGrant });
        return null;
      }
      const sandboxMounts = sandboxMountsForGrant(sandboxGrant, ownProject?.sources ?? [], sourceMounts);
      const providerBase = delegation?.baseUrl ?? profile.baseUrl;
      startup = { image: profile.image, network: profile.image ? operatorContainerNetwork(profile.network) : "none", baseUrl: providerBase, grant: sandboxGrant };
      if (secretRestartPending()) return;
      const outputGate = developer ? undefined : operatorOutputGate(unit.metadata.output_gate);
      const selectedSkills = await skills?.select(skillScope, Boolean(profile.image)) ?? [];
      if (skills && selectedSkills.length && platformContractRoot) {
        await skills.stage(platformContractRoot, selectedSkills, Boolean(profile.image));
      }
      const permissionFeedback = this.options.store.getOperatorPermissionFeedback(unitRun.id);
      const session = await turn.start(transport, {
        task: this.taskFor(unit, runId, sources, materials, materialInputs?.files ?? [], permissionFeedback, developer ? unit.metadata.requirements : ownProject?.metadata.requirements, resourceBindings),
        contract: promptText(getActivePlatformSettings().promptLocale, developer ? "operator.developerContract" : "operator.contract")
          + (outputGate ? " " + promptText(getActivePlatformSettings().promptLocale, "operator.outputGate") + "\n" + JSON.stringify(outputGate) : "")
          + (operatorMailbox && this.options.authoredMachines ? " " + operatorMachineContract : "")
          + (operatorMailbox ? " " + operatorToolsContract : "")
          + (skills ? " " + promptText(getActivePlatformSettings().promptLocale, "operator.experience") : "")
          + (selectedSkills.length ? ` Read the pinned versions in ${operatorSkillManifest}.` : "")
          + (selectedSkills.some(skill => skill.trial) ? " " + promptText(getActivePlatformSettings().promptLocale, "operator.skillTrial") : "")
          + (permissionFeedback.length ? ` ${promptText(getActivePlatformSettings().promptLocale, "operator.permissionFeedback")}` : "")
          + (!developer && outputDirectory ? `${promptText(getActivePlatformSettings().promptLocale, "operator.stage", { path: outputDirectory })} 每项使用单层文件名，例如 {\"staged\":\"preview.mp4\",\"path\":\"preview.mp4\"}。成功后平台保存文件并生成内容引用。` : ""),
        model,
        thinkingEffort: profile.thinkingEffort,
        contextTokens: profile.contextTokens,
        requireModelSelection: explicitModel,
        env: { ...credentials, ...harnessEndpointEnv(definition, providerBase),
          ...(outputDirectory ? { [operatorOutputDirectoryEnv]: outputDirectory } : {}) },
        cwd: this.cwd,
        containerImage: profile.image,
        network: startup.network,
        allowOperatorBridge: startup.network === "bridge",
        egressBaseUrl: providerBase,
        delegatedModelPort: delegation?.containerPort,
        operatorWritableWorkspace: profile.harnessAccess === "full_container" || Boolean(profile.image && materialStage),
        operatorHarnessAccess: profile.harnessAccess === "full_container" ? "full_container" : "standard",
        projectSources: profile.image ? sourceMounts?.mounts : undefined,
        operatorSandboxGrant: sandboxGrant,
        operatorSandboxMounts: sandboxMounts,
        platformContractRoot: this.options.platformContractRoot ?? platformContractRoot,
        operatorMailbox: this.options.operatorMailbox ?? operatorMailbox?.root,
        machineWorkspace,
        materialFiles: profile.image && materialStage ? { outputDirectory: materialStage.outputDirectory, inputs: materialInputs?.mounts ?? [] } : undefined,
      });
      startup = undefined;
      if (this.closed || this.cancelledRuns.has(runId)) return;
      if (useAcp) {
        this.options.events.publish("operator.harness.opened", { runId, unitRunId, attempt: unitRun.attempt ?? 1,
          transport: "acp", officialSessionId: session.officialSessionId ?? session.id });
        this.options.store.noteUnitSession(unitRun.id, session.id, owner.token);
        recordedSessionId = session.id;
      }
      const secretValues = Object.values(credentials);
      let failed = false;
      let failureReason: string | undefined;
      let finished = false;
      let recordsProduced = false;
      for await (const emitted of turn.events(session)) {
        if (this.closed || secretRestartPending()) return;
        const event = redactCredentialValues(emitted, secretValues) as HarnessEvent;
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
          const draft = unit.projectId ? this.recordFromEvent(event, unit.projectId, unit, definition.id) : undefined;
          if (!draft) {
            failed = true;
            failureReason = developer ? "developer-operator-record-requires-project" : "official-harness-produced-invalid-record";
          } else {
            if (outputGate) verifyOutputRecord(draft, outputGate);
            recordsProduced = true;
            if (upstreamRefs.length) draft.lineage = [...new Set([...(draft.lineage ?? []), ...upstreamRefs])];
            const invalidRefs = this.options.store.invalidBusinessRunInputRefs(unit.businessSystemId, runId, [
              ...(draft.inputs ?? []), ...(draft.lineage ?? []),
            ]);
            if (invalidRefs.length) {
              failed = true;
              continue;
            }
            const staged = (draft.files ?? []).flatMap((file, position) => file && typeof file === "object" && Object.hasOwn(file, "staged")
              ? [{ position, file: file as unknown as StagedMaterialFile }] : []);
            if (staged.length) {
              if (!materialStage) throw new Error("当前 Operator 容器不支持暂存产物");
              pendingFiles.push({ draft, staged });
            } else {
              const artifact = this.options.store.addArtifact(draft);
              outputIds.add(artifact.ref);
              this.options.events.publish("artifact.created", artifact);
              this.signal(unit, unitRun, "artifact_produced", "info", `Operator 生成了 ${artifact.kind}`, {
                refs: [artifact.ref],
                detail: artifact.summary ?? artifact.title,
                requiresAction: false,
              });
              if (artifact.inputs?.length || artifact.lineage?.length) {
                const conversion = this.options.store.createBusinessConversion({
                  businessSystemId: unit.businessSystemId,
                  kind: "record-production",
                  summary: artifact.summary ?? artifact.title ?? `生成 ${artifact.kind}`,
                  status: "completed",
                  inputs: [...new Set([...(artifact.inputs ?? []), ...(artifact.lineage ?? [])])],
                  outputs: [artifact.ref],
                  producer: artifact.producer ? { operator: artifact.producer.operator, harness: artifact.producer.harness } : undefined,
                  metadata: { artifact_id: artifact.id, schema: "mao.business-record/1" },
                }, runId);
                this.options.events.publish("business-conversion.created", conversion);
              }
            }
          }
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
        if (event.type === "operator.signal" && this.signalFromEvent(unit, unitRun, event, { ownerToken: owner.token, outputs: [...outputIds] })) {
          foremanActionRequested = true;
          await turn.wait(session.close());
          break;
        }
        const source = harnessEventTransportFailure(event) ? "transport" : event.type === "session.failed" || harnessEventOfficialFailure(event) ? "official" : event.metadata?.processExit === true ? "process" : undefined;
        const payload = { runId, unitRunId, unitId: unit.id, sessionId: event.sessionId ?? session.id, harness: definition.id, text: event.text, metadata: event.metadata, ...(source ? { source } : {}), ...(event.raw ? { raw: event.raw } : {}) };
        this.options.events.publish(`operator.session.${event.type}`, payload);
        if (event.type === "session.failed" || harnessEventOfficialFailure(event) || harnessEventTransportFailure(event)) {
          failed = true;
          failureReason = harnessFailurePayload(event);
        }
        if (harnessEventTerminal(event) && !harnessEventTransportFailure(event)) finished = true;
      }
      if (this.closed || this.cancelledRuns.has(runId)) return;
      if (foremanActionRequested) {
        const waiting = this.options.store.completeUnitRun(unitRun.id, "waiting_resources", [...outputIds], "waiting-foreman-action", owner.token);
        if (waiting) {
          this.options.events.publish("operator.run.waiting_foreman", waiting);
        }
        return;
      }
      if (requested.size) {
        waitForResources();
        return;
      }
      if (!failed && (developer ? !finished : !recordsProduced)) {
        failed = true;
        if (developer) failureReason = "official-harness-did-not-finish";
      }
      let completed: UnitRun | undefined;
      if (!failed && materialStage && pendingFiles.length) {
        if (!finished) throw new Error("官方 Harness 没有完成本轮，无法收取产物");
        await turn.wait(session.close());
        const settled: Array<{ draft: ArtifactDraft; byPosition: Map<number, CollectedMaterialFile> }> = [];
        for (const { draft, staged } of pendingFiles) {
          const files = await turn.wait(materialStage.collect(staged.map(({ file }) => file), secretValues));
          verifyPrintedDocument(outputGate, claimed.inputs, tools.printReceipts, files);
          const byPosition = new Map(staged.map(({ position }, index) => [position, files[index]]));
          settled.push({ draft: { ...draft, files: draft.files?.map((file, index) => byPosition.get(index) ?? file) }, byPosition });
        }
        const store = this.options.store;
        const saved = store.db.transaction(() => {
          if (!store.ownsRunningUnitRun(unitRun.id, owner.token)) throw new Error("Operator 已结束，无法登记产物");
          const outputs = [...outputIds];
          const events = settled.map(({ draft, byPosition }) => {
            const artifact = store.addArtifact(draft);
            store.registerArtifactFiles(artifact.id, [...byPosition].map(([position, { digest, size }]) => ({ position, digest, size })));
            outputs.push(`${artifact.recordType}://${artifact.id}`);
            const artifactEvent = store.appendEvent("artifact.created", artifact);
            if (artifact.inputs?.length || artifact.lineage?.length) {
              const conversion = store.createBusinessConversion({
                businessSystemId: unit.businessSystemId,
                kind: "record-production",
                summary: artifact.summary ?? artifact.title ?? `生成 ${artifact.kind}`,
                status: "completed",
                inputs: [...new Set([...(artifact.inputs ?? []), ...(artifact.lineage ?? [])])],
                outputs: [artifact.ref],
                producer: artifact.producer ? { operator: artifact.producer.operator, harness: artifact.producer.harness } : undefined,
                metadata: { artifact_id: artifact.id, schema: "mao.business-record/1" },
              }, runId);
              return [artifactEvent, store.appendEvent("business-conversion.created", conversion)];
            }
            return [artifactEvent];
          }).flat();
          return { events, completed: store.completeUnitRun(unitRun.id, "completed", [...new Set(outputs)], undefined, owner.token) };
        }).immediate();
        for (const event of saved.events) this.options.events.notifyCommitted(event);
        completed = saved.completed;
      } else {
        const error = failed ? failureReason ?? (recordsProduced ? "official-harness-failed" : "official-harness-produced-no-record") : undefined;
        completed = this.options.store.completeUnitRun(unitRun.id, failed ? "failed" : "completed", [...outputIds], error, owner.token);
      }
      if (completed) {
        this.options.events.publish("operator.run.completed", completed);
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
      if (this.closed || this.cancelledRuns.has(runId)) return;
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
      finishing = true;
      await skills?.finish(skillScope).catch(() => undefined);
      delegation?.close();
      try { await turn.close(); }
      finally {
        if (secretRestartTimer !== undefined) clearInterval(secretRestartTimer);
        this.turns.delete(unitRun.id);
        try { await operatorMailbox?.stop(); }
        finally {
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

  private taskFor(unit: BusinessUnit, runId: string, sources: ReturnType<typeof projectSourceFacts>, materials: MaterialRecord[], mounted: MountedFile[], permissionFeedback: OperatorPermissionFeedback[], requirements?: unknown, resourceBindings: BusinessResourceBinding[] = []): string {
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
    let revision: { id: string; patch_summary: string; capabilities: string; configuration: string } | undefined;
    try {
      revision = this.options.store.db.query<{ id: string; patch_summary: string; capabilities: string; configuration: string }>(
        "SELECT id,patch_summary,capabilities,configuration FROM runtime_revisions WHERE business_system_id=? AND target_kind='operator' AND target_id=? AND status='active' ORDER BY created_at DESC,id DESC LIMIT 1",
      ).get(unit.businessSystemId, unit.id) ?? undefined;
    } catch { /* Older standalone Operator stores do not have runtime revision tables. */ }
    let machineRevision: { id: string; patch_summary: string; capabilities: string; configuration: string } | undefined;
    if (unit.projectId) try {
      machineRevision = this.options.store.db.query<{ id: string; patch_summary: string; capabilities: string; configuration: string }>(
        "SELECT revision.id,revision.patch_summary,revision.capabilities,revision.configuration FROM runtime_revisions AS revision JOIN business_units AS machine ON machine.id=revision.target_id WHERE revision.business_system_id=? AND revision.target_kind='machine' AND machine.project_id=? AND machine.kind='machine' AND revision.status='active' ORDER BY revision.created_at DESC,revision.id DESC LIMIT 1",
      ).get(unit.businessSystemId, unit.projectId) ?? undefined;
    } catch { /* Older standalone Operator stores do not have runtime revision tables. */ }
    const runtimeRevision = revision ? {
      id: revision.id,
      summary: revision.patch_summary,
      capabilities: JSON.parse(revision.capabilities || "{}"),
      configuration: JSON.parse(revision.configuration || "{}"),
    } : undefined;
    const activeMachineRevision = machineRevision ? {
      id: machineRevision.id,
      summary: machineRevision.patch_summary,
      capabilities: JSON.parse(machineRevision.capabilities || "{}"),
      configuration: JSON.parse(machineRevision.configuration || "{}"),
    } : undefined;
    const locale = getActivePlatformSettings().promptLocale;
    return [
      promptText(locale, isDeveloperOperator(unit) ? "operator.developerTask" : "operator.task", { runId, operator: unit.name, projectId: unit.projectId ?? "" }),
      ...(typeof projectRequirements === "string" && projectRequirements.trim() ? [promptText(locale, "operator.requirements", { requirements: projectRequirements.trim() })] : []),
      (() => {
        const kernel = this.options.store.getBusinessRun(runId)?.metadata.kernel;
        return kernel && typeof kernel === "object" ? promptText(locale, "operator.kernelBound", { kernel: JSON.stringify(kernel) }) : promptText(locale, "operator.kernelUnbound");
      })(),
      promptText(locale, "operator.inputs"),
      JSON.stringify({ projectSources: sources, materials: inputs, runtimeRevision, machineRevision: activeMachineRevision,
        ...(resourceBindings.length ? { resourceBindings } : {}),
        ...(permissionFeedback.length ? { permissionFeedback } : {}) }),
      promptText(locale, "operator.complete"),
    ].join("\n");
  }

  private recordFromEvent(event: HarnessEvent, projectId: string, unit: { id: string; machineRef?: string }, harness: string): ArtifactDraft | undefined {
    const metadata = event.metadata && typeof event.metadata === "object" ? event.metadata as Record<string, unknown> : {};
    const value = metadata.record && typeof metadata.record === "object" ? metadata.record as Record<string, unknown> : metadata;
    const recordType = operatorRecordType(value.record_type);
    if (!recordType) return undefined;
    if (typeof value.kind !== "string" || typeof value.ref !== "string"
      || (typeof value.title !== "string" && typeof value.description !== "string" && typeof value.summary !== "string")) return undefined;
    if (value.schema !== undefined && value.schema !== "mao.business-record/1") return undefined;
    if (Array.isArray(value.files) && value.files.some((file) => {
      if (!file || typeof file !== "object") return true;
      const item = file as Record<string, unknown>;
      return typeof item.ref !== "string" && typeof item.staged !== "string";
    })) return undefined;
    return {
      projectId,
      recordType,
      kind: value.kind,
      ref: value.ref,
      title: typeof value.title === "string" ? value.title : undefined,
      description: typeof value.description === "string" ? value.description : undefined,
      summary: typeof value.summary === "string" ? value.summary : undefined,
      purpose: typeof value.purpose === "string" ? value.purpose : undefined,
      status: typeof value.status === "string" ? value.status : "produced",
      producer: { operator: unit.id, machine: unit.machineRef, harness },
      files: Array.isArray(value.files) ? value.files as never : undefined,
      inputs: Array.isArray(value.inputs) ? value.inputs.filter((item): item is string => typeof item === "string") : undefined,
      outputs: Array.isArray(value.outputs) ? value.outputs.filter((item): item is string => typeof item === "string") : undefined,
      lineage: Array.isArray(value.lineage) ? value.lineage.filter((item): item is string => typeof item === "string") : undefined,
      metadata: value,
    };
  }
}
