import { FactoryError } from "./legacy/errors";
import { canonicalBytes, digestBytes } from "./legacy/foundation";

export type ConfigurationStatus =
  | "draft" | "configuring" | "testing" | "approved" | "published"
  | "failed" | "reconfigure_required" | "retired";

export type LifecycleOwner = {
  role: "operator" | "foreman";
  actor: string;
  context: string;
};

export type ConfigurationTask = {
  id: string;
  machineId: string;
  releaseId?: string;
  mode: "default" | "custom";
  status: ConfigurationStatus;
  accountableOwner: LifecycleOwner;
  executor?: LifecycleOwner;
  writer?: LifecycleOwner;
  claimBy: string;
  progressBy: string;
  nextWakeAt: string;
  totalDeadline: string;
  epoch: number;
  incidentId?: string;
  revision?: string;
  evidence: Record<string, unknown>[];
};

export type ConfigurationTaskEvent =
  | { type: "start"; actor: LifecycleOwner; at?: string }
  | { type: "begin_testing"; actor: LifecycleOwner; at?: string }
  | { type: "approve"; actor: LifecycleOwner; at?: string; revision: string }
  | { type: "publish"; actor: LifecycleOwner; at?: string; releaseId: string }
  | { type: "fail"; actor: LifecycleOwner; at?: string; reason: string }
  | { type: "reconfigure"; actor: LifecycleOwner; at?: string; reason: string }
  | { type: "retire"; actor: LifecycleOwner; at?: string; reason?: string }
  | { type: "handoff"; actor: LifecycleOwner; target: LifecycleOwner; at?: string; reason: string };

/** Common runtime lifecycle for every Machine-backed capability.  Web,
 * desktop, Inside and application-MCP adapters use the same contract even
 * when their concrete supervisors differ. */
export type MachineCapabilityKind = "web" | "desktop" | "inside" | "application_mcp" | "native_app" | "local";
export type MachineRuntimeStatus = "declared" | "starting" | "ready" | "degraded" | "blocked" | "stopping" | "stopped" | "retired";
export type MachineRuntimeLifecycle = {
  id: string;
  machineId: string;
  kind: MachineCapabilityKind;
  status: MachineRuntimeStatus;
  accountableOwner: LifecycleOwner;
  generation: number;
  configurationRef?: string;
  releaseId?: string;
  incidentId?: string;
  nextWakeAt: string;
  totalDeadline: string;
  evidence: Record<string, unknown>[];
};
export type MachineRuntimeLifecycleEvent =
  | { type: "start"; actor: LifecycleOwner; expectedGeneration: number; at?: string }
  | { type: "ready"; actor: LifecycleOwner; expectedGeneration: number; configurationRef: string; releaseId?: string; at?: string }
  | { type: "degrade"; actor: LifecycleOwner; expectedGeneration: number; reason: string; at?: string }
  | { type: "block"; actor: LifecycleOwner; expectedGeneration: number; incidentId: string; reason: string; at?: string }
  | { type: "stop"; actor: LifecycleOwner; expectedGeneration: number; at?: string }
  | { type: "stopped"; actor: LifecycleOwner; expectedGeneration: number; at?: string }
  | { type: "retire"; actor: LifecycleOwner; expectedGeneration: number; reason?: string; at?: string }
  | { type: "handoff"; actor: LifecycleOwner; expectedGeneration: number; target: LifecycleOwner; reason: string; at?: string };

const statuses = new Set<ConfigurationStatus>([
  "draft", "configuring", "testing", "approved", "published", "failed", "reconfigure_required", "retired",
]);

const transitions: Record<ConfigurationStatus, Partial<Record<ConfigurationTaskEvent["type"], ConfigurationStatus>>> = {
  draft: { start: "configuring", retire: "retired" },
  configuring: { begin_testing: "testing", fail: "failed", reconfigure: "reconfigure_required", retire: "retired" },
  testing: { approve: "approved", fail: "failed", reconfigure: "reconfigure_required", retire: "retired" },
  approved: { publish: "published", reconfigure: "reconfigure_required", retire: "retired" },
  published: { reconfigure: "reconfigure_required", retire: "retired" },
  failed: { start: "configuring", reconfigure: "reconfigure_required", retire: "retired" },
  reconfigure_required: { start: "configuring", retire: "retired" },
  retired: {},
};

const runtimeTransitions: Record<MachineRuntimeStatus, Partial<Record<MachineRuntimeLifecycleEvent["type"], MachineRuntimeStatus>>> = {
  declared: { start: "starting", retire: "retired" },
  starting: { ready: "ready", degrade: "degraded", block: "blocked", stop: "stopping", handoff: "starting", retire: "retired" },
  ready: { degrade: "degraded", block: "blocked", stop: "stopping", handoff: "ready", retire: "retired" },
  degraded: { start: "starting", block: "blocked", stop: "stopping", handoff: "degraded", retire: "retired" },
  blocked: { start: "starting", stop: "stopping", handoff: "blocked", retire: "retired" },
  stopping: { stopped: "stopped", block: "blocked" },
  stopped: { start: "starting", retire: "retired" },
  retired: {},
};

function invalid(reason: string): never {
  throw new FactoryError("MACHINE_CONFIGURATION_INVALID", "Machine 配置生命周期无效", { reason });
}

function identifier(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9_.:@/-]{0,191}$/.test(value);
}

function owner(value: unknown): value is LifecycleOwner {
  return !!value && typeof value === "object" && !Array.isArray(value)
    && (value as LifecycleOwner).role !== undefined
    && ["operator", "foreman"].includes((value as LifecycleOwner).role)
    && identifier((value as LifecycleOwner).actor)
    && identifier((value as LifecycleOwner).context);
}

function instant(value: unknown): value is string {
  return typeof value === "string" && Number.isFinite(Date.parse(value));
}

function checkDeadline(claimBy: string, progressBy: string, totalDeadline: string): void {
  const claim = Date.parse(claimBy), progress = Date.parse(progressBy), total = Date.parse(totalDeadline);
  if (!(claim <= progress && progress <= total)) invalid("deadline_order");
}

function actorCanOperate(task: Pick<ConfigurationTask, "accountableOwner">, actor: LifecycleOwner): boolean {
  return actor.role === task.accountableOwner.role && actor.actor === task.accountableOwner.actor
    && actor.context === task.accountableOwner.context;
}

export function createConfigurationTask(input: {
  id: string;
  machineId: string;
  releaseId?: string;
  mode?: "default" | "custom";
  owner: LifecycleOwner;
  now: string;
  claimBy: string;
  progressBy: string;
  totalDeadline: string;
  incidentId?: string;
  evidence?: Record<string, unknown>[];
}): ConfigurationTask {
  if (!identifier(input.id) || !identifier(input.machineId) || input.releaseId !== undefined && !identifier(input.releaseId)
    || !owner(input.owner) || input.mode !== undefined && !["default", "custom"].includes(input.mode)
    || !instant(input.claimBy) || !instant(input.progressBy) || !instant(input.totalDeadline)) invalid("task_fields");
  if (!instant(input.now) || Date.parse(input.claimBy) < Date.parse(input.now)) invalid("claim_deadline");
  checkDeadline(input.claimBy, input.progressBy, input.totalDeadline);
  if (input.incidentId !== undefined && !identifier(input.incidentId)) invalid("incident_id");
  if (input.evidence !== undefined && (!Array.isArray(input.evidence) || input.evidence.length > 128
    || input.evidence.some(item => !item || typeof item !== "object" || Array.isArray(item)))) invalid("evidence");
  return {
    id: input.id,
    machineId: input.machineId,
    ...(input.releaseId !== undefined && { releaseId: input.releaseId }),
    mode: input.mode ?? "default",
    status: "draft",
    accountableOwner: { ...input.owner },
    claimBy: input.claimBy,
    progressBy: input.progressBy,
    nextWakeAt: input.claimBy,
    totalDeadline: input.totalDeadline,
    epoch: 0,
    ...(input.incidentId !== undefined && { incidentId: input.incidentId }),
    evidence: input.evidence ? input.evidence.map(item => ({ ...item })) : [],
  };
}

export function configurationTaskRef(task: Pick<ConfigurationTask, "id" | "machineId">): string {
  if (!identifier(task.id) || !identifier(task.machineId)) invalid("task_ref");
  return digestBytes(canonicalBytes(["mao.machine-configuration-task/1", task.machineId, task.id]));
}

export function transitionConfigurationTask(task: ConfigurationTask, event: ConfigurationTaskEvent): ConfigurationTask {
  if (!statuses.has(task.status) || !owner(task.accountableOwner) || !Number.isSafeInteger(task.epoch) || task.epoch < 0
    || !instant(task.claimBy) || !instant(task.progressBy) || !instant(task.nextWakeAt) || !instant(task.totalDeadline)) invalid("task_state");
  if (!owner(event.actor) || !instant(event.at ?? task.nextWakeAt)) invalid("event_fields");
  if (event.type !== "handoff" && !actorCanOperate(task, event.actor)) invalid("actor_not_accountable");
  if (event.type === "handoff" && !actorCanOperate(task, event.actor)) invalid("handoff_actor_not_accountable");
  const next = event.type === "handoff" ? task.status : transitions[task.status][event.type];
  if (!next) invalid("transition");
  const at = event.at ?? task.nextWakeAt;
  if (Date.parse(at) < Date.parse(task.nextWakeAt)) invalid("event_before_next_wake");
  if (Date.parse(at) > Date.parse(task.totalDeadline)) invalid("deadline_exceeded");
  const evidence = [...task.evidence, { type: event.type, at, actor: { ...event.actor }, ...(event.type === "fail" && { reason: event.reason }),
    ...(event.type === "reconfigure" && { reason: event.reason }), ...(event.type === "retire" && event.reason && { reason: event.reason }) }];
  if (event.type === "handoff") {
    // Published and retired tasks are terminal from the configuration
    // supervisor's perspective. Allowing a handoff here would mutate the
    // accountable owner and epoch after publication, leaving a supposedly
    // frozen release with a new unresolved responsibility chain.
    if (task.status === "published" || task.status === "retired") invalid("transition");
    if (!owner(event.target) || event.target.role !== "foreman" || !event.reason) invalid("handoff_target");
    return { ...task, accountableOwner: { ...event.target }, executor: undefined, writer: undefined,
      nextWakeAt: task.progressBy, epoch: task.epoch + 1, evidence: [...evidence, { type: "handoff_reason", reason: event.reason }] };
  }
  if (event.type === "approve" && !identifier(event.revision)) invalid("revision");
  if (event.type === "publish" && !identifier(event.releaseId)) invalid("release_id");
  return { ...task, status: next, nextWakeAt: task.progressBy,
    ...(event.type === "approve" && { revision: event.revision }),
    ...(event.type === "publish" && { releaseId: event.releaseId }),
    ...(event.type === "start" && { executor: { ...event.actor } }),
    ...(event.type === "begin_testing" && { executor: { ...event.actor } }),
    evidence };
}

export function lifecycleReadyForProduction(task: ConfigurationTask): boolean {
  return task.status === "published" && !!task.releaseId && !!task.revision;
}

export function machineRuntimeLifecycleRef(record: Pick<MachineRuntimeLifecycle, "id" | "machineId" | "kind">): string {
  if (!identifier(record.id) || !identifier(record.machineId) || !["web", "desktop", "inside", "application_mcp", "native_app", "local"].includes(record.kind)) {
    invalid("runtime_lifecycle_ref");
  }
  return digestBytes(canonicalBytes(["mao.machine-runtime-lifecycle/1", record.machineId, record.kind, record.id]));
}

export function createMachineRuntimeLifecycle(input: {
  id: string;
  machineId: string;
  kind: MachineCapabilityKind;
  owner: LifecycleOwner;
  now: string;
  totalDeadline: string;
  configurationRef?: string;
  releaseId?: string;
  evidence?: Record<string, unknown>[];
}): MachineRuntimeLifecycle {
  if (!identifier(input.id) || !identifier(input.machineId) || !owner(input.owner)
    || !["web", "desktop", "inside", "application_mcp", "native_app", "local"].includes(input.kind)
    || !instant(input.now) || !instant(input.totalDeadline) || Date.parse(input.totalDeadline) < Date.parse(input.now)
    || input.configurationRef !== undefined && !/^sha256:[0-9a-f]{64}$/.test(input.configurationRef)
    || input.releaseId !== undefined && !identifier(input.releaseId)) invalid("runtime_lifecycle_fields");
  return {
    id: input.id, machineId: input.machineId, kind: input.kind, status: "declared", accountableOwner: { ...input.owner },
    generation: 0, nextWakeAt: input.now, totalDeadline: input.totalDeadline,
    ...(input.configurationRef && { configurationRef: input.configurationRef }), ...(input.releaseId && { releaseId: input.releaseId }),
    evidence: input.evidence ? input.evidence.map(item => ({ ...item })) : [],
  };
}

export function transitionMachineRuntimeLifecycle(record: MachineRuntimeLifecycle, event: MachineRuntimeLifecycleEvent): MachineRuntimeLifecycle {
  if (!identifier(record.id) || !identifier(record.machineId) || !owner(record.accountableOwner)
    || !Number.isSafeInteger(record.generation) || record.generation < 0 || !runtimeTransitions[record.status]
    || !instant(record.nextWakeAt) || !instant(record.totalDeadline)) invalid("runtime_lifecycle_state");
  if (!owner(event.actor) || !Number.isSafeInteger(event.expectedGeneration) || event.expectedGeneration !== record.generation
    || !instant(event.at ?? record.nextWakeAt)) invalid("runtime_lifecycle_event");
  if (!actorCanOperate(record, event.actor)) invalid("runtime_actor_not_accountable");
  const next = runtimeTransitions[record.status][event.type];
  if (!next) invalid("runtime_transition");
  const at = event.at ?? record.nextWakeAt;
  if (Date.parse(at) < Date.parse(record.nextWakeAt)) invalid("runtime_event_before_next_wake");
  if (Date.parse(at) > Date.parse(record.totalDeadline)) invalid("runtime_deadline_exceeded");
  if (event.type === "ready" && !/^sha256:[0-9a-f]{64}$/.test(event.configurationRef)) invalid("runtime_configuration_ref");
  if (event.type === "ready" && record.configurationRef && event.configurationRef !== record.configurationRef) invalid("runtime_configuration_mismatch");
  if (event.type === "block" && (!identifier(event.incidentId) || !event.reason)) invalid("runtime_block_evidence");
  if ((event.type === "degrade" || event.type === "block" || event.type === "handoff") && !event.reason) invalid("runtime_reason");
  const evidence = [...record.evidence, { type: event.type, at, actor: { ...event.actor }, ...(event.type === "block" && { incidentId: event.incidentId }), ...("reason" in event && event.reason && { reason: event.reason }) }];
  if (event.type === "handoff") {
    if (!owner(event.target) || event.target.role !== "foreman") invalid("runtime_handoff_target");
    // A handoff creates a new authority epoch. Keeping the same generation
    // would allow an already-issued supervisor event to race with the new
    // Foreman owner after accountability changed.
    return { ...record, accountableOwner: { ...event.target }, generation: record.generation + 1, nextWakeAt: at, evidence };
  }
  const generation = event.type === "start" && ["stopped", "degraded", "blocked"].includes(record.status) ? record.generation + 1 : record.generation;
  if (event.type === "ready" && event.expectedGeneration !== generation) invalid("runtime_generation");
  return {
    ...record, status: next, generation, nextWakeAt: at, evidence,
    ...(event.type === "ready" && { configurationRef: event.configurationRef, ...(event.releaseId && { releaseId: event.releaseId }) }),
    ...(event.type === "block" && { incidentId: event.incidentId }),
  };
}

export function machineRuntimeReadyForUse(record: MachineRuntimeLifecycle): boolean {
  return record.status === "ready" && !!record.configurationRef && Number.isSafeInteger(record.generation);
}

/**
 * Return whether a lifecycle record has crossed a persisted supervision
 * boundary.  This is deliberately pure so both control planes can run the
 * same check without starting a Machine or calling an external provider.
 * Terminal configuration and runtime records are excluded.  A due wake or a
 * total deadline is enough to require a durable Foreman supervision task.
 */
export function lifecycleNeedsSupervision(record: Pick<ConfigurationTask, "status" | "nextWakeAt" | "totalDeadline"> | Pick<MachineRuntimeLifecycle, "status" | "nextWakeAt" | "totalDeadline">, now: string): boolean {
  if (!instant(now) || !instant(record.nextWakeAt) || !instant(record.totalDeadline)) return false;
  if (record.status === "retired" || record.status === "published" || record.status === "stopped") return false;
  const at = Date.parse(now);
  return Date.parse(record.nextWakeAt) <= at || Date.parse(record.totalDeadline) <= at;
}

