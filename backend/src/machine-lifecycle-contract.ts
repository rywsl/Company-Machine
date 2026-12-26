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

function actorCanOperate(task: ConfigurationTask, actor: LifecycleOwner): boolean {
  return actor.role === task.accountableOwner.role && actor.actor === task.accountableOwner.actor
    && actor.context === task.accountableOwner.context;
}

export function createConfigurationTask(input: {
  id: string;
  machineId: string;
  releaseId?: string;
  mode?: "default" | "custom";
  owner: LifecycleOwner;
  now?: string;
  claimBy: string;
  progressBy: string;
  totalDeadline: string;
  incidentId?: string;
  evidence?: Record<string, unknown>[];
}): ConfigurationTask {
  if (!identifier(input.id) || !identifier(input.machineId) || input.releaseId !== undefined && !identifier(input.releaseId)
    || !owner(input.owner) || input.mode !== undefined && !["default", "custom"].includes(input.mode)
    || !instant(input.claimBy) || !instant(input.progressBy) || !instant(input.totalDeadline)) invalid("task_fields");
  const now = input.now ?? new Date().toISOString();
  if (!instant(now) || Date.parse(input.claimBy) < Date.parse(now)) invalid("claim_deadline");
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

export function configurationTaskRef(task: Pick<ConfigurationTask, "id" | "machineId" | "epoch">): string {
  if (!identifier(task.id) || !identifier(task.machineId) || !Number.isSafeInteger(task.epoch) || task.epoch < 0) invalid("task_ref");
  return digestBytes(canonicalBytes(["mao.machine-configuration-task/1", task.machineId, task.id, task.epoch]));
}

export function transitionConfigurationTask(task: ConfigurationTask, event: ConfigurationTaskEvent): ConfigurationTask {
  if (!statuses.has(task.status) || !owner(task.accountableOwner) || !Number.isSafeInteger(task.epoch) || task.epoch < 0
    || !instant(task.claimBy) || !instant(task.progressBy) || !instant(task.nextWakeAt) || !instant(task.totalDeadline)) invalid("task_state");
  if (!owner(event.actor) || !instant(event.at ?? task.nextWakeAt)) invalid("event_fields");
  if (event.type !== "handoff" && !actorCanOperate(task, event.actor)) invalid("actor_not_accountable");
  if (event.type === "handoff" && !actorCanOperate(task, event.actor)) invalid("handoff_actor_not_accountable");
  const next = event.type === "handoff" ? task.status : transitions[task.status][event.type];
  if (!next) invalid("transition");
  if (Date.parse(event.at ?? task.nextWakeAt) > Date.parse(task.totalDeadline)) invalid("deadline_exceeded");
  const at = event.at ?? task.nextWakeAt;
  const evidence = [...task.evidence, { type: event.type, at, actor: { ...event.actor }, ...(event.type === "fail" && { reason: event.reason }),
    ...(event.type === "reconfigure" && { reason: event.reason }), ...(event.type === "retire" && event.reason && { reason: event.reason }) }];
  if (event.type === "handoff") {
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

