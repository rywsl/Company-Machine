import type { AttemptBrowserVision } from "./browser-vision";
import type { HarnessCostReceipt, HarnessEvent, HarnessContextImage, HarnessPerceptionStep } from "./harness";
import { FactoryError } from "./legacy/errors";
import type { BusinessUnit, UnitRun } from "./models";
import type { PerceptionHarnessCapabilities } from "./perception-harness";
import type { PerceptionRuntime, PerceptionRuntimeScope, PerceptionRuntimeWake } from "./perception-runtime";
import { systemPlan } from "./capabilities/policy";
import { trackUnitCall } from "./unit-recovery";

const intent = ["mode", "purpose", "focus", "durationMs"];
const execute = ["perception", "plan"];
const operations = {
  "mcu.perception.start": ["start", ...intent],
  "mcu.perception.update": ["update", ...intent],
  "mcu.perception.status": ["status"],
  "mcu.perception.stop": ["stop"],
  "mcu.perception.pause": ["pause"],
  "mcu.perception.resume": ["resume"],
  "mcu.observe": ["observe", "perception", "consistency", "freshness", "timeoutMs", "actionId", "require", "image", "targetId", "includePage", "frameSource"],
  "mcu.correct": ["correct", "frame", "structureRevision", "change"],
  "mcu.watch": ["watch", "watch", "waitForWake"],
  "mcu.events.read": ["events", "after"],
  "mcu.events.ack": ["ack", "through"],
  "mcu.execute": ["execute", ...execute, "async"],
  "mcu.executeAsync": ["executeAsync", ...execute],
  "mcu.execution.status": ["executionStatus", "executionId"],
  "mcu.execution.interrupt": ["interrupt", "executionId"],
  "mcu.recover": ["recover", "recovery"],
  "mcu.experience": ["experience", "experience"],
} as const;

export function perceptionTools(harness?: PerceptionHarnessCapabilities, supportsWake = false) {
  const all = Object.keys(operations);
  const {native,cli} = systemPlan(harness?.transport === "acp" ? "desktop" : "batch", all);
  return { operations: all, native, cli, waitForWake: supportsWake && harness?.resume === true, ...(harness && { harness }) };
}

export function nativePerceptionTools(available: ReturnType<typeof perceptionTools> | undefined) {
  return (available?.native ?? []).map(name => {
    const [, ...fields] = operations[name as keyof typeof operations];
    const properties = Object.fromEntries(["surfaceId","kind","leaseId",...fields].map(field =>
      [field, ["surfaceId","kind","leaseId","executionId"].includes(field) ? {type:"string"} :
        field === "waitForWake" ? { type:"boolean", ...(available?.waitForWake ? {} : {enum:[false]}) } : {}]));
    return { name, inputSchema:{ type:"object",properties,required:["surfaceId","leaseId"],additionalProperties:false } };
  });
}

export type OperatorWake = PerceptionRuntimeWake;
export type PerceptionTurnWake = Readonly<{
  pending: boolean;
  blocked: boolean;
  gap: boolean;
  contextTail?: string;
  contextCurrent?: () => Promise<boolean>;
  contextImages?: () => Promise<readonly HarnessContextImage[] | undefined>;
  confirmDelivery?: () => void;
  perceptionStep?: HarnessPerceptionStep;
}>;

type Resume = { sessionId: string; wake: OperatorWake };
type WaitingTask = { waiting?: boolean; perceptionWake?: OperatorWake | { pending: boolean; blocked: boolean; gap: boolean } };

/** Keep the claim, subscription and mailbox alive while the Harness process
 * is closed. A new call requires a durable wake and the original session. */
export async function drivePerceptionTurns(
  runtime: PerceptionRuntime | undefined, unit: BusinessUnit, attempt: UnitRun, task: WaitingTask,
  control: { signal: AbortSignal; active: () => boolean | Promise<boolean> },
  drive: (resume?: Resume) => Promise<{ sessionId?: string; complete?: () => Promise<void> } | void>,
) {
  const scope = perceptionScope(unit, attempt);
  if (!runtime || !scope) {
    const result = await drive();
    if (result) await result.complete?.();
    return;
  }
  const check = async () => {
    control.signal.throwIfAborted();
    if (!await control.active()) throw new FactoryError("AUTHORED_MACHINE_CALL_ENDED", "Operator 工位已结束或已重新启动");
    control.signal.throwIfAborted();
  };
  task.waiting = true;
  try {
    await check();
    const throughByLease = new Map<string, number>();
    const restored = await runtime.restoreWait(scope, control);
    let resume: Resume | undefined;
    if (restored) {
      const { sessionId, surfaceId, leaseId, kind, eventTypes, through } = restored;
      if (!sessionId) throw new FactoryError("PERCEPTION_SESSION_UNAVAILABLE", "无法确认原会话");
      resume = { sessionId, wake: { surfaceId, leaseId, kind, eventTypes, through } };
    }
    for (;;) {
      await check();
      if (resume) {
        const { leaseId, through } = resume.wake;
        if (!Number.isSafeInteger(through) || through <= (throughByLease.get(leaseId) ?? 0)) {
          throw new FactoryError("PERCEPTION_WAKE_DUPLICATE", "感知事件未推进，请核对事件记录");
        }
        throughByLease.set(leaseId, through);
      }
      task.perceptionWake = resume?.wake;
      // A resumed transport must confirm the session before regaining access.
      task.waiting = !!resume;
      const result = await drive(resume);
      if (!result) {
        delete task.waiting;
        return;
      }
      task.waiting = true;
      await check();
      const wake = await runtime.waitForWake(scope, { ...control, sessionId: result.sessionId });
      await check();
      if (!wake) {
        await result.complete?.();
        return;
      }
      if (!result.sessionId) throw new FactoryError("PERCEPTION_SESSION_UNAVAILABLE", "无法确认原会话");
      const { surfaceId, leaseId, kind, eventTypes, through } = wake;
      resume = { sessionId: result.sessionId, wake: { surfaceId, leaseId, kind, eventTypes, through } };
    }
  } finally {
    delete task.perceptionWake;
  }
}

/** Only official transport IDs can resume a watch. The local process label
 * and the UnitRun claim are never session cursors. */
export function perceptionSession(task: WaitingTask, expected?: string) {
  let observed: string | undefined;
  let conflict = false;
  return {
    observe(id?: string) {
      if (!id?.trim()) return;
      if (expected && id !== expected) throw new FactoryError("PERCEPTION_SESSION_MISMATCH", "恢复的会话与原会话不一致");
      if (observed && observed !== id) conflict = true;
      observed = id;
      if (expected) task.waiting = false;
    },
    confirmed() {
      if (expected && observed !== expected) throw new FactoryError("PERCEPTION_SESSION_UNAVAILABLE", "无法确认原会话");
      return conflict ? undefined : observed;
    },
  };
}

export function perceptionScope(unit: BusinessUnit, attempt: UnitRun): PerceptionRuntimeScope | undefined {
  if (unit.kind !== "operator" || !unit.projectId || unit.id !== attempt.unitId || attempt.status !== "running") return;
  return Object.freeze({
    businessSystemId: unit.businessSystemId, projectId: unit.projectId, unitId: unit.id,
    runId: attempt.runId, unitRunId: attempt.id, attempt: attempt.attempt,
  });
}

// These values are issued by the host. A plan may reference a decision basis,
// but cannot supply its own permissions, grant, limits or evidence of success.
const reserved = new Set([
  "permissions", "budget", "grant", "approval", "approved", "authority", "ownerToken", "actor",
  "businessSystemId", "businessId", "projectId", "agentId", "unitId", "taskId", "unitRunId", "runId",
  "attempt", "attemptId", "evidence", "evidenceRefs", "capturedAfterDispatch", "sourceConfirmed",
  "effectObserved", "businessVerified", "__proto__", "constructor", "prototype",
]);

function invalid(): never {
  throw new FactoryError("MCU_REQUEST_INVALID", "请核对当前任务的感知请求参数");
}

function checkPayload(value: unknown, depth = 0, path = ""): void {
  if (!value || typeof value !== "object") return;
  if (depth > 32) invalid();
  for (const [key, item] of Object.entries(value)) {
    // Execution checks this exact echo against the scope and basis it issued.
    const scopeRef = depth === 2 && path === ".plan.scope" && (key === "agentId" || key === "taskId");
    if (reserved.has(key) && !scopeRef) invalid();
    checkPayload(item, depth + 1, depth < 2 ? path + "." + key : "");
  }
}

export async function invokePerception(
  runtime: PerceptionRuntime | undefined, scope: PerceptionRuntimeScope | undefined,
  db: Parameters<typeof trackUnitCall>[0],
  vision: AttemptBrowserVision | undefined, active: () => boolean | Promise<boolean>,
  log: (event: string, data: Record<string, unknown>) => unknown,
  tool: string, args: Record<string, unknown>, callId: string,
) {
  if (!runtime || !scope || !vision?.active) throw new FactoryError("MCU_UNAVAILABLE", "当前工位未启用受控感知");
  if (!Object.hasOwn(operations, tool)) invalid();
  const [op, ...fields] = operations[tool as keyof typeof operations];
  const allowed = new Set<string>(["surfaceId", "kind", ...fields]);
  if (op !== "start") allowed.add("leaseId");
  if (Object.keys(args).some(key => !allowed.has(key))) invalid();
  checkPayload(args);
  vision.bindPerception(handoff => runtime.release(scope, { retainBudget: handoff }));
  const live = async () => vision.active && await active() && vision.active;
  const verify = async () => {
    if (await live()) return;
    if (vision.active) runtime.release(scope);
    throw new FactoryError("AUTHORED_MACHINE_CALL_ENDED", "Operator 工位已结束或已重新启动");
  };
  const effect = op === "execute" || op === "executeAsync" || op === "recover";
  const detail = { ...scope, tool, callId };
  if (effect) {
    await verify();
    // A process crash can lose the reply after desktop input. The local
    // recovery coordinator must hold that attempt for reconciliation.
    await trackUnitCall(db, scope, "mcu:" + callId, "native", scope.attempt);
    await log("operator.mcu.action.started", detail);
  }
  let result: Record<string, unknown>;
  try {
    await verify();
    result = await runtime.invoke(scope, { ...args, op }, live, callId);
    await verify();
  } catch (error) {
    if (effect) await log("operator.mcu.action.finished", { ...detail, status: "unconfirmed", uncertainStep: true });
    throw error;
  }
  // A returned request may still be in progress or require reconciliation.
  if (effect) {
    await log("operator.mcu.action.finished", { ...detail, status: "returned", uncertainStep: result.status !== "completed" });
    await verify();
  }
  return result;
}

/** Only an actual local Harness dispatch can consume a wake boundary. */
export async function withPerceptionTurn<T>(
  runtime: PerceptionRuntime | undefined, unit: BusinessUnit, attempt: UnitRun,
  drive: (wake?: PerceptionTurnWake, traceEvent?: (event: HarnessEvent) => void,
    traceCost?: (receipt: HarnessCostReceipt) => void) => Promise<T>,
  wake?: OperatorWake,
) {
  const scope = perceptionScope(unit, attempt);
  if (!runtime || !scope) return drive();
  const batches = await runtime.beforeTurn(scope);
  const end = runtime.beginTurn(scope);
  try {
    const tracing = runtime.tracing;
    const traceEvent = tracing && ((event: HarnessEvent) => {
      tracing.harness(scope, event);
      // Only a transport-confirmed cancelled turn identifies discarded work.
      // Closing a local session also happens on success and during handoff.
      if (event.type === "raw" && event.metadata?.terminal === true && event.metadata.outcome === "interrupted"
          && event.metadata.stopReason === "cancelled" && !event.metadata.transportError) {
        tracing.cancelPending(scope);
      }
    });
    const context = await runtime.contextTail(scope, batches, wake);
    const step = runtime.injectsSteps ? { perceptionStep: () => runtime.stepContext(scope) } : undefined;
    return await drive(batches.length || wake || step ? { ...context, ...step } : undefined,
      traceEvent, tracing && (receipt => tracing.sessionCost(scope, receipt)));
  } finally {
    end();
  }
}
