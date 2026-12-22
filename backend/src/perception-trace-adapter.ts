import { perceptionMonotonicMs } from "./perception-clock";
import type { HarnessCostReceipt, HarnessEvent } from "./harness";
import type { PerceptionRuntimeScope } from "./perception-runtime";
import { PerceptionTrace, type TracePoint } from "./perception-trace";
import { recordPerceptionHarnessEvent } from "./perception-harness";
import { canonicalBytes, digestBytes, type Clock } from "./legacy/foundation";

export const MAO_TRACE_CLOCK = "mao-runtime:" + process.pid;
export type MarkAction = (stage: "T3" | "T4" | "T5" | "T6", actionId: string, point: TracePoint) => void;

/** One closure per actual mailbox invocation. A background job can still
 * send independent action evidence after its acknowledgement was returned. */
export function traceTool(trace: PerceptionTrace | undefined, toolCallId: string, clock?: Clock) {
  if (!trace) return;
  const localPoint = () => ({ atMs: perceptionMonotonicMs(clock), clockDomain: MAO_TRACE_CLOCK });
  trace.sample(() => trace.mark("T3", localPoint(), { toolCallId }));
  const markAction: MarkAction = (stage, actionId, point) => {
    trace.sample(() => trace.mark(stage, point, { toolCallId, actionId }));
  };
  const settled = (status: string) => trace.sample(() => trace.settled(toolCallId, localPoint(), status));
  const finish = (status = "returned", accepted = false) => {
    if (accepted) trace.sample(() => trace.accepted(toolCallId, localPoint()));
    else settled(status);
  };
  return { markAction, settled, finish };
}

function taskKey(scope: PerceptionRuntimeScope) {
  const { businessSystemId, projectId, unitId, runId, unitRunId, attempt } = scope;
  return digestBytes(canonicalBytes([businessSystemId, projectId, unitId, runId, unitRunId, attempt]));
}

/** Trusted host only. Multiple leases/surfaces of the same attempt share the
 * recorder. Neither the guest request nor the response carries this object. */
export class PerceptionTraceAdapter {
  private readonly attempts = new Map<string, PerceptionTrace>();

  constructor(private readonly options: {
    startup?: "cold" | "warm";
    capacity?: number;
    clock?: Clock;
  } = {}) {
    if (options.capacity !== undefined && (!Number.isSafeInteger(options.capacity) || options.capacity < 1))
      throw new RangeError("Invalid perception trace capacity");
  }

  recorder(scope: PerceptionRuntimeScope) {
    const id = taskKey(scope);
    const trace = this.attempts.get(id) ?? new PerceptionTrace(id, this.options.startup ?? "unknown");
    this.attempts.delete(id);
    this.attempts.set(id, trace);
    if (this.attempts.size > (this.options.capacity ?? 128))
      this.attempts.delete(this.attempts.keys().next().value!);
    return trace;
  }

  // These are deliberately not inferred from claim/start/close events.
  submitted(scope: PerceptionRuntimeScope, point: TracePoint) { this.recorder(scope).mark("T0", point); }
  delivered(scope: PerceptionRuntimeScope, point: TracePoint) { this.recorder(scope).mark("T8", point); }
  tool(scope: PerceptionRuntimeScope, toolCallId: string) { return traceTool(this.recorder(scope), toolCallId, this.options.clock); }
  harness(scope: PerceptionRuntimeScope, event: HarnessEvent) {
    if (!event.metadata?.perceptionTrace) return;
    const trace = this.recorder(scope);
    trace.sample(() => recordPerceptionHarnessEvent(trace, event));
  }
  sessionCost(scope: PerceptionRuntimeScope, receipt: HarnessCostReceipt) {
    const trace = this.recorder(scope);
    trace.sample(() => trace.sessionCost(receipt));
  }
  cancelPending(scope: PerceptionRuntimeScope) { this.attempts.get(taskKey(scope))?.cancelPending(); }
  report(scope: PerceptionRuntimeScope) { return this.attempts.get(taskKey(scope))?.report(); }
  forget(scope: PerceptionRuntimeScope) { this.attempts.delete(taskKey(scope)); }
}
