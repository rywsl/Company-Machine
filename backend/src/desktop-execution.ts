import type { ExecutionAuthority, ExecutionGrant, VerifiedExecutionScope } from "./execution-authority";
import { executionCapabilities, isInput, type ExecutionCapabilities } from "./execution-capabilities";
import { FactoryError } from "./legacy/errors";
import { canonicalJson, randomUuid } from "./legacy/foundation";
import type { PerceptionRuntimeControl, PerceptionRuntimeSession } from "./perception-runtime";

type RecordValue = Record<string, unknown>;
type Job = {
  id: string;
  interrupted: boolean;
  result?: RecordValue;
};
type Options = {
  scope: VerifiedExecutionScope;
  grant: ExecutionGrant & { permissions?: Readonly<{ execute: boolean; input: boolean; persist: boolean }> };
  authority: ExecutionAuthority;
  session: PerceptionRuntimeSession;
  active(): Promise<boolean>;
  waitForObservation(): Promise<void>;
  control(signal: AbortSignal, active: () => Promise<boolean>): PerceptionRuntimeControl;
};

function check(value: unknown): asserts value {
  if (!value) throw new FactoryError("EXECUTION_INVALID", "执行请求缺少有效的观察依据或计划参数");
}

function shape(value: unknown, keys: string[]): asserts value is RecordValue {
  check(value && typeof value === "object" && !Array.isArray(value) && Object.keys(value).every(k => keys.includes(k)));
}

function conditions(value: unknown) {
  check(Array.isArray(value) && value.length <= 64);
  for (const item of value) {
    shape(item, ["kind", "target", "value"]);
    check(typeof item.kind === "string" && typeof item.target === "string" &&
      (item.value === undefined || ["string", "number", "boolean"].includes(typeof item.value)));
  }
}

// MCU also validates its full action grammar and the current local dependencies
// immediately before dispatch. Keep guest authority outside the approval object.
function validatePlan(plan: unknown, caps: Required<ExecutionCapabilities>): asserts plan is RecordValue {
  shape(plan, ["planId", "basis", "scope", "preconditions", "steps", "invalidationConditions", "deadlineMs", "maxSteps", "deferredPolicy", "onUnexpected"]);
  check(typeof plan.planId === "string" && plan.planId.trim() && Array.isArray(plan.steps) &&
    plan.steps.length > 0 && Number.isSafeInteger(plan.maxSteps) && Number(plan.maxSteps) <= caps.maxSteps &&
    plan.steps.length <= Number(plan.maxSteps) && Number.isSafeInteger(plan.deadlineMs) && Number(plan.deadlineMs) > 0 &&
    Number(plan.deadlineMs) <= caps.maxDurationMs &&
    ["pause", "return-to-agent", "abort"].includes(String(plan.onUnexpected)));
  shape(plan.deferredPolicy, ["maxDeferredSteps", "maxDeferredDurationMs", "maxVerificationDistance"]);
  for (const [key, ceiling] of Object.entries(caps.deferredPolicy)) {
    const value = plan.deferredPolicy[key];
    check(Number.isSafeInteger(value) && Number(value) >= 0 && Number(value) <= ceiling);
  }
  conditions(plan.preconditions);
  conditions(plan.invalidationConditions);
  let inputs = 0, waitMs = 0;
  for (const step of plan.steps) {
    shape(step, ["actionId", "kind", "target", "to", "text", "key", "value", "deltaX", "deltaY", "timeoutMs", "risk", "verify", "preconditions"]);
    check(typeof step.actionId === "string" && typeof step.kind === "string" && ["low", "high"].includes(String(step.risk)));
    check(Object.entries(step).every(([key, value]) => key === "verify" || key === "preconditions" || typeof value === "number" || typeof value === "string"));
    shape(step.verify, ["mode", "conditions", "allowDeferredEffect"]);
    check(caps.supportedActions.includes(step.kind));
    const mode = step.verify.mode;
    check(mode === "guard" || mode === "effect" || mode === "checkpoint");
    if (step.risk === "high" || step.kind === "checkpoint") check(mode === "checkpoint");
    if (mode === "checkpoint") check(caps.supportsCheckpoint);
    if (isInput(step.kind)) {
      check(++inputs <= caps.maxInputSteps && caps.supportedEvidence.includes("captured_after_dispatch"));
      if (mode === "effect") check(caps.supportedEvidence.includes("effect_observed"));
      if (step.risk === "high") check(caps.supportedEvidence.includes("source_confirmed"));
    }
    if (step.kind === "wait") {
      check(Number.isSafeInteger(step.timeoutMs) && Number(step.timeoutMs) > 0);
      waitMs += Number(step.timeoutMs);
      check(waitMs <= Number(plan.deadlineMs));
    }
    conditions(step.verify.conditions);
    if (step.preconditions !== undefined) conditions(step.preconditions);
  }
}

function publicResult(output: {status:string}): RecordValue {
  const keys = ["status", "planId", "stepIndex", "verifiedSteps", "checkpoint", "reason", "segmentId"];
  return Object.fromEntries(Object.entries(output).filter(([key, value]) =>
    keys.includes(key) && (typeof value === "string" || typeof value === "number")));
}

/** One in-flight job per lease. The authority fences competing leases on the same device. */
export class DesktopExecution {
  private current?: Job;
  private revision = 0;
  private readonly jobs = new Map<string, Job>();
  private readonly issued = new Set<string>();
  readonly capabilities: Required<ExecutionCapabilities>;
  constructor(private readonly options: Options) {
    const { permissions } = options.grant;
    const offered = executionCapabilities(options.session.capabilities);
    this.capabilities = permissions && !(permissions.execute && permissions.input && permissions.persist)
      ? executionCapabilities({ ...offered, maxSteps: 0, maxDurationMs: 0, supportsRecovery: false, supportsCheckpoint: false })
      : offered;
  }
  get running() { return !!this.current; }
  get decisionRevision() { return this.revision; }

  publish(scope: object, basis: object) {
    const key = canonicalJson({ scope, basis });
    this.issued.delete(key);
    this.issued.add(key);
    if (this.issued.size > this.capabilities.maxIssuedObservations) this.issued.delete(this.issued.values().next().value!);
  }

  latest() {
    const value = [...this.issued].at(-1);
    return value ? JSON.parse(value) as {scope: object; basis: object} : undefined;
  }

  invalidate() {
    this.revision++;
    this.issued.clear();
    if (this.current) this.interrupt(this.current.id);
  }

  status(id: string) {
    const job = this.jobs.get(id);
    check(job);
    return { executionId: id, ...(job.result ?? { status: job.interrupted ? "interrupting" : "running" }) };
  }

  interrupt(id: string) {
    const job = this.jobs.get(id);
    check(job);
    if (job === this.current) {
      job.interrupted = true;
      this.options.authority.interrupt(this.options.scope);
    }
    return this.status(id);
  }

  async run(request: unknown, recovery: boolean, background: boolean, markAction?: PerceptionRuntimeControl["markAction"],
    onSettled?: (status: string) => void): Promise<RecordValue> {
    if (this.current) throw new FactoryError("EXECUTION_CONTROL_BUSY", "当前执行段尚未结束");
    check(!background || this.capabilities.supportsAsync);
    // Keep the validated request private while waiting for an in-flight observation.
    request = JSON.parse(canonicalJson(request));
    let basis: string | undefined;
    if (recovery) {
      check(this.capabilities.supportsRecovery);
      shape(request, ["segmentId"]);
      check(typeof request.segmentId === "string" && request.segmentId.trim() && request.segmentId.length <= 256);
    } else {
      validatePlan(request, this.capabilities);
      basis = canonicalJson({ scope: request.scope, basis: request.basis });
      check(this.issued.has(basis));
    }
    const job: Job = { id: randomUuid(), interrupted: false };
    this.current = job;
    this.jobs.set(job.id, job);
    if (this.jobs.size > 32) this.jobs.delete(this.jobs.keys().next().value!);
    const { session, scope, grant, authority, control } = this.options;
    const active = async () => !job.interrupted && await this.options.active() && !job.interrupted;
    const work = async () => {
      try {
        await this.options.waitForObservation();
        check(!job.interrupted && (!basis || this.issued.has(basis)));
        const permit = recovery
          ? await authority.reserveRecovery(scope, request, grant, active)
          : await authority.reserve(scope, request, grant, active);
        try {
          check(await permit.active());
          if (basis) check(this.issued.has(basis));
          this.revision++;
          this.issued.clear();
          const context = { ...control(permit.signal, permit.active), markAction };
          if (recovery) delete context.checkpoint;
          const result = "plan" in permit
            ? await session.execute(permit.plan, context)
            : await session.recover(permit.recovery as {segmentId:string}, context);
          job.result = await permit.active() ? publicResult(result) :
            { status: "unknown", reason: "authority_or_evidence_lost" };
        } finally { permit.release(); }
      } catch (error) {
        job.result = { status: "unknown", reason: error instanceof FactoryError ? error.code : "EXECUTION_FAILED" };
        if (!background) throw error;
      } finally {
        this.current = undefined;
        if (background && onSettled) {
          const status = job.result?.reason === "authority_or_evidence_lost"
            ? job.result.reason : String(job.result?.status ?? "unknown");
          try { onSettled(status); } catch { /* Diagnostics cannot change the terminal result. */ }
        }
      }
      return this.status(job.id);
    };
    if (!background) return work();
    void work();
    return this.status(job.id);
  }
}
