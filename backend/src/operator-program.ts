import { idOf, commitSupervisedWrites, replacementWrites, scriptExitWrites } from "./machine-supervision";
import { decideScriptExit, scriptBoundary, scriptEffectUnknown } from "./script-boundary";
import type { ScriptOrigin } from "./operator-skills";
import { operatorFeedback } from "./prompt-feedback";
import { randomUuid } from "./legacy/foundation";
import { createHash } from "node:crypto";
import { FactoryError } from "./legacy/errors";
import { buildInClause, insertIgnore } from "./sql";
import type { StateDatabase, AsyncStateDatabase } from "./state-database";
import type { OperatorSkills, OperatorSkillScope, OperatorScriptBundle } from "./operator-skills";
import type { operatorMachines, operatorTask } from "./operator-machines";
import { frozenProduction, selectFrozen, type FrozenProduction, type FrozenRow } from "./production-delivery";

type Db = StateDatabase | AsyncStateDatabase;
type Row = { attempt: number; revision: number; snapshot: string; status: string; reason?: string };
type Data = Record<string, unknown>;
type Task = Awaited<ReturnType<typeof operatorTask>>;
type State = {
  status: "queued" | "running" | "waiting" | "paused" | "stopped" | "needs_agent" | "completed";
  scriptId: string; requestId: string; versionId: string; entry: string; fingerprint: string;
  codeDigest?: string; originId?: string; failedCode?: string[];
  boundaryRevision?: string;
  disposition?: ReturnType<typeof decideScriptExit>["action"];
  lastFault?: { reason: string; count: number };
  activeMs: number; waitingMs: number; agentStarts: number; reused: boolean; trial: boolean;
  input: unknown; checkpoint?: unknown; progress?: unknown; diagnostics?: unknown; result?: unknown;
  resumeAt?: string; reason?: string; waitCount: number; executions: number; interventions: number;
  startedAt: string; updatedAt: string; history: { at: string; event: string; reason?: string }[];
};
type Options = {
  claim: { owner: string } | { session: string };
  scope: OperatorSkillScope; skills: OperatorSkills; db: Db; now: () => Date;
  verify: () => Promise<void>; event: (type: string, data: Data) => unknown;
  redact: (value: unknown) => unknown;
};
type Execute = (bundle: OperatorScriptBundle, payload: Data, signal: AbortSignal) => Promise<string>;
const limit = 512 * 1024;
const digest = (v: Uint8Array | string) => "sha256:" + createHash("sha256").update(v).digest("hex");
const error = (code = "OPERATOR_SCRIPT_INVALID") => new FactoryError(code, operatorFeedback("program-invalid"));
const transient = new Set(["rate_limit", "timeout", "temporary_unavailable", "dependency_unavailable"]);
const code = (value: unknown) => typeof value === "string" && /^[a-z][a-z0-9_]{0,63}$/.test(value) ? value : "script_failed";
const runnable = (s?: State) => s?.status === "queued" || s?.status === "running" || s?.status === "waiting";
const repairRequired = (s?: Pick<State, "status" | "reason">) => s?.status === "needs_agent" && s.reason === "delivery_incomplete";
const repairError = () => new FactoryError("OPERATOR_SCRIPT_REPAIR_REQUIRED",
  operatorFeedback("repair-required"));

/** The prompt and the mailbox use the same frozen intent and supervisor evidence. */
export function operatorExecution(contract?: FrozenProduction, program?: Pick<State, "status" | "reason">, delivered = false) {
  const intent = contract?.automation;
  const required = contract?.outputs.some(port => port.required);
  const scriptFirst = required && intent?.deterministicInput === true && !intent.agentOnlyReason
    && ["hybrid", "script", "program"].includes(intent.preferredMode);
  const repair = repairRequired(program);
  const deliveryBy = scriptFirst || repair || required && program?.status === "needs_agent" ? "script" : "operator";
  const nextAction = delivered ? "finish" : repair ? "repair_script" : program?.status === "needs_agent" || program?.status === "paused"
    ? "diagnose" : scriptFirst ? "prepare_script" : "choose";
  return { nextAction, deliveryBy } as const;
}
const bounded = (value: unknown, bytes = limit) => {
  if (value !== undefined && Buffer.byteLength(JSON.stringify(value)) > bytes) throw error("OPERATOR_SCRIPT_USE_CHUNKS");
  return value;
};

/** One durable program per UnitRun attempt. Only the active claim can advance its revision. */
export class OperatorProgram {
  private state?: State;
  private revision = 0;
  private previous?: State;
  private running?: AbortController;
  private wake?: () => void;
  private pending: Promise<unknown> = Promise.resolve();
  private heartbeat = 0;
  private launching = false;
  private contract?: FrozenProduction;
  private delivery?: () => Promise<Task>;
  constructor(private opts: Options) {}

  get ready() { return runnable(this.state); }
  get finished() { return this.state?.status === "completed"; }
  get active() { return !!this.running; }
  get reason() { return this.state?.status === "needs_agent" ? this.state.reason : undefined; }
  get unresolved() {
    const s = this.state;
    if (!s || s.status !== "needs_agent") return;
    return { kind: "blocked", reason: s.reason, summary: operatorFeedback("program-blocked"),
      detail: JSON.stringify({ reason: s.reason, executions: s.executions, interventions: s.interventions,
        hasCheckpoint: s.checkpoint !== undefined }), refs: [s.scriptId, s.versionId] };
  }
  get yielding() { return this.launching; }
  authorJob(signal:AbortSignal) {
    const state=this.state;
    if (state?.status!=="needs_agent" || state.disposition!=="dispatch" || !state.originId) return;
    const {scope,skills,verify,claim}=this.opts;
    return {scope,skills,verify,claim,signal,revision:this.revision,scriptId:state.scriptId,entry:state.entry,
      originId:state.originId,versionId:state.versionId};
  }
  // Two repair turns are enough to distinguish a recurring execution fault from a single exception.
  get escalation() {
    if (this.state?.disposition && this.state.disposition !== "repair") return this.unresolved;
    const fault = this.state?.lastFault;
    if (fault && fault.count >= 3 && (transient.has(fault.reason)
      || ["script_failed", "delivery_incomplete", "retry_exhausted", "machine_call_failed"].includes(fault.reason))) return this.unresolved;
  }

  async restore() {
    const { scope, db, skills } = this.opts;
    this.contract = frozenProduction(await db.query<FrozenRow>(selectFrozen).get(scope.unitRunId));
    const row = await db.query<Row>("SELECT * FROM operator_programs WHERE unit_run_id=? AND attempt<=? ORDER BY attempt DESC LIMIT 1")
      .get(scope.unitRunId, scope.attempt);
    if (!row) return;
    const raw = await skills.blob.get(row.snapshot);
    if (digest(raw) !== row.snapshot) throw error("OPERATOR_SCRIPT_SNAPSHOT_CORRUPT");
    const state = JSON.parse(new TextDecoder().decode(raw)) as State;
    if (repairRequired(state) && !state.codeDigest) state.codeDigest = await skills.priorCodeDigest(scope, state.versionId);
    if (Number(row.attempt) === scope.attempt) {
      this.state = state;
      this.revision = Number(row.revision);
      if (state.status==="needs_agent" && state.disposition==="dispatch" && state.boundaryRevision===scriptBoundary.revision &&
          state.checkpoint===undefined && !this.contract?.outputs.some(port=>port.required)) {
        const work=idOf(["script-exit",scope,state.scriptId,this.revision]);
        const proof=await skills.verifiedRepair(scope,work);
        if (proof && proof.snapshot===row.snapshot && proof.previous===state.versionId && proof.entry===state.entry &&
            !await db.query("SELECT 1 FROM unit_recovery_calls WHERE unit_run_id=?").get(scope.unitRunId) &&
            await db.query("SELECT 1 FROM unit_runs WHERE id=? AND attempt=? AND status='running' AND outputs='[]'").get(scope.unitRunId,scope.attempt)) {
          let versionId=proof.versionId;
          if (proof.owner!==scope.unitId) {
            const previous=await skills.scriptBundle(scope,state.versionId,state.entry);
            const adopted=await skills.mailbox(scope,"operator.skill.adopt",{versionId,key:previous.key},this.opts.verify,s=>s) as {versionId:string};
            versionId=adopted.versionId;
          }
          const origin=await skills.scriptOrigin(scope,versionId,state.entry);
          if (origin && origin.sourceVersion===proof.versionId && origin.codeDigest!==state.codeDigest) {
            await this.persist({...state,status:"queued",scriptId:randomUuid(),requestId:work,versionId,
              originId:origin.originId,codeDigest:origin.codeDigest,disposition:undefined,reason:undefined,trial:false,
              waitCount:0,fingerprint:digest(JSON.stringify([versionId,state.entry,state.input]))},"repair_return",undefined,proof);
          }
        }
      }
    } else this.previous = state;
  }

  describe() {
    const state = this.state ?? this.previous;
    if (!state) return;
    const { scriptId, versionId, entry, status, reason, resumeAt, updatedAt, progress, diagnostics,
      waitCount, executions, interventions } = state;
    return { scriptId, versionId, entry, status, reason, resumeAt, updatedAt, progress, diagnostics,
      waitCount, executions, interventions, previousAttempt: !this.state, hasCheckpoint: state.checkpoint !== undefined };
  }

  private delivered(task: Task) {
    return !!this.contract?.outputs.some(port => port.required) && !task.outstanding && task.receipts.length > 0;
  }

  private async checkOutstanding() {
    if (this.delivery && this.contract?.outputs.some(port => port.required) && this.delivered(await this.delivery())) {
      throw new FactoryError("OPERATOR_SCRIPT_ALREADY_DELIVERED", operatorFeedback("already-delivered"));
    }
  }

  agentTask(task: Task) {
    return { ...task, program: this.describe(),
      execution: operatorExecution(this.contract, this.state ?? this.previous, this.delivered(task)) };
  }

  private async persist(next: State, event: string, exit?: { decision: ReturnType<typeof decideScriptExit>; origin?: ScriptOrigin }, returning?: {owner:string;versionId:string}) {
    const { scope, db, skills, now, verify } = this.opts;
    const at = now().toISOString();
    const prior = this.state;
    const elapsed = prior ? Math.max(0, Date.parse(at) - Date.parse(prior.updatedAt)) : 0;
    const state = { ...next, updatedAt: at,
      activeMs: next.activeMs + (prior?.status === "running" ? elapsed : 0),
      waitingMs: next.waitingMs + (prior?.status === "waiting" ? elapsed : 0),
      history: [...next.history.slice(-31), { at, event, reason: next.reason }] };
    const raw = Buffer.from(JSON.stringify(state));
    const hash = digest(raw);
    if (await skills.blob.put(raw, hash) !== hash) throw error("OPERATOR_SCRIPT_SNAPSHOT_CORRUPT");
    await verify();
    const summary = JSON.stringify({ scriptId: state.scriptId, versionId: state.versionId,
      executions: state.executions, interventions: state.interventions, waitCount: state.waitCount,
      resumeAt: state.resumeAt, hasCheckpoint: state.checkpoint !== undefined,
      activeMs: state.activeMs, waitingMs: state.waitingMs, agentStarts: state.agentStarts, reused: state.reused, trial: state.trial });
    // Fence the write itself as well as the blob upload. A superseded worker can finish an upload
    // but can never publish a newer cursor after the claim has changed hands.
    const { claim } = this.opts;
    const owner = "owner" in claim
      ? "EXISTS (SELECT 1 FROM unit_run_owners o WHERE o.unit_run_id=u.id AND o.token=?)"
      : "u.session_id=?";
    const fence = `EXISTS (SELECT 1 FROM unit_runs u WHERE u.id=? AND u.attempt=? AND u.status='running'
      AND (u.error IS NULL OR u.error<>'project-secret-updated') AND ${owner})`;
    const identity = [scope.unitRunId, scope.attempt, "owner" in claim ? claim.owner : claim.session];
    const update = this.revision
      ? { sql: `UPDATE operator_programs SET revision=revision+1,status=?,reason=?,updated_at=?,snapshot=?,summary=?
          WHERE unit_run_id=? AND attempt=? AND revision=? AND ${fence}`,
        params: [state.status, state.reason ?? null, at, hash, summary, scope.unitRunId, scope.attempt, this.revision, ...identity] }
      : { sql: `INSERT INTO operator_programs(unit_run_id,attempt,revision,status,reason,updated_at,snapshot,summary)
          SELECT ?,?,?,?,?,?,?,? WHERE ${fence}`,
        params: [scope.unitRunId, scope.attempt, 1, state.status, state.reason ?? null, at, hash, summary, ...identity] };
    if (exit) {
      const writes = scriptExitWrites({ scope, ...exit, snapshot: hash, at, reason: state.reason!,
        versionId: state.versionId, scriptId: state.scriptId, entry: state.entry, revision: this.revision + 1 });
      await commitSupervisedWrites(db, "owner" in claim, [update, ...writes]);
    } else if (returning) {
      const guard={sql:update.sql+`
          AND NOT EXISTS (SELECT 1 FROM unit_recovery_calls WHERE unit_run_id=?)
          AND EXISTS (SELECT 1 FROM operator_skill_heads WHERE unit_id=? AND version_id=?)
          AND (?=1 OR EXISTS (SELECT 1 FROM operator_skill_publications WHERE business_system_id=? AND version_id=?))
          AND EXISTS (SELECT 1 FROM supervised_work WHERE id=? AND phase='resolved' AND disposition='dispatch')`,
        params:[...update.params,scope.unitRunId,returning.owner,returning.versionId,
          returning.owner===scope.unitId?1:0,scope.businessSystemId,returning.versionId,state.requestId]};
      await commitSupervisedWrites(db,"owner" in claim,[guard]);
    } else if (prior?.status === "needs_agent" && state.status === "queued" && prior.disposition) {
      const writes = await replacementWrites(db, scope, prior.scriptId, this.revision, state.versionId, state.entry, at);
      await commitSupervisedWrites(db, "owner" in claim, [update, ...writes]);
    } else if (!(await db.query(update.sql).run(...update.params)).changes) throw error("OPERATOR_SCRIPT_REVISION_CONFLICT");
    this.revision++;
    this.state = state;
    await this.opts.event("operator.program." + event, { ...scope, scriptId: state.scriptId, versionId: state.versionId,
      status: state.status, reason: state.reason, resumeAt: state.resumeAt, executions: state.executions,
      interventions: state.interventions, waitCount: state.waitCount, revision: this.revision });
  }

  private async file(op: string, args: Data) {
    const { scope, skills, db } = this.opts;
    if (op === "put") {
      if (typeof args.data !== "string") throw error();
      const raw = Buffer.from(args.data, "base64");
      if (raw.length > limit || raw.toString("base64") !== args.data) throw error();
      const hash = digest(raw);
      if (await skills.blob.put(raw, hash) !== hash) throw error("OPERATOR_SCRIPT_BLOB_CORRUPT");
      await this.opts.verify();
      await db.query(insertIgnore(db.dialect ?? "sqlite", "operator_program_files", ["unit_run_id","digest","size"], ["unit_run_id","digest"]))
        .run(scope.unitRunId, hash, raw.length);
      return { digest: hash, size: raw.length };
    }
    const hash = args.digest;
    if (typeof hash !== "string" || !/^sha256:[a-f0-9]{64}$/.test(hash)) throw error();
    const grant = await db.query<{ size: number }>("SELECT size FROM operator_program_files WHERE unit_run_id=? AND digest=?")
      .get(scope.unitRunId, hash);
    if (!grant) throw error("OPERATOR_SCRIPT_BLOB_UNAVAILABLE");
    const raw = await skills.blob.get(hash);
    if (digest(raw) !== hash || raw.byteLength !== Number(grant.size)) throw error("OPERATOR_SCRIPT_BLOB_CORRUPT");
    return { data: Buffer.from(raw).toString("base64") };
  }

  wrap(calls: ReturnType<typeof operatorMachines>): NonNullable<ReturnType<typeof operatorMachines>> {
    if (calls) this.delivery = async () => await calls("operator.task.get", {}, randomUuid()) as Task;
    return async (op, args, id, vision) => {
      this.heartbeat = this.opts.now().getTime();
      if (op.startsWith("operator.script.")) {
        const work = this.pending.then(() => this.command(op.slice("operator.script.".length), args));
        this.pending = work.catch(() => {});
        return work;
      }
      if (!calls || (this.launching && !this.active)) throw error("OPERATOR_SCRIPT_HANDOFF");
      // Only published primary calls can register the required products. Keep private trials,
      // browser operations, machine inspection and other authorized capabilities available.
      if (!this.active && op === "machine.call" && this.contract && args.machineId === this.contract.primaryMachineId
        && args.revisionId === undefined) {
        const plan = operatorExecution(this.contract, this.state ?? this.previous);
        if (plan.nextAction === "repair_script") throw repairError();
        if (plan.deliveryBy === "script") throw new FactoryError("OPERATOR_SCRIPT_REQUIRED",
          operatorFeedback("script-required"));
      }
      const result = await calls(op, args, id, vision);
      if (op !== "operator.task.get" || !result) return result;
      return this.active ? { ...result, program: this.describe() } : this.agentTask(result as Task);
    };
  }

  private async command(op: string, raw: Data): Promise<unknown> {
    const { skills, scope, verify, now, redact } = this.opts;
    await verify();
    if (op === "put" || op === "get") return this.file(op, raw);
    const args = redact(raw) as Data;
    const state = this.state;
    const prior = state ?? this.previous;
    if (op === "resume" && repairRequired(prior)) throw repairError();
    if (op === "status") {
      const saved = state ?? this.previous;
      return { ...this.describe(), checkpoint: saved?.checkpoint, input: saved?.input };
    }
    if (op === "logs") return { items: (state ?? this.previous)?.history ?? [] };
    if (op === "result") return { ...this.describe(), result: (state ?? this.previous)?.result };
    if (op === "start") {
      if (this.active || typeof args.versionId !== "string" || typeof args.requestId !== "string"
        || !args.requestId.trim() || args.requestId.length > 192 || args.entry !== undefined && typeof args.entry !== "string") throw error();
      if (repairRequired(prior) && prior?.versionId === args.versionId) throw repairError();
      const bundle = await skills.scriptBundle(scope, args.versionId, args.entry as string | undefined);
      const origin = await skills.scriptOrigin(scope, bundle.versionId, bundle.entry);
      if (!origin) throw error("OPERATOR_SCRIPT_ORIGIN_REQUIRED");
      const failedCode = prior?.failedCode ?? [];
      if (failedCode.includes(bundle.codeDigest) || repairRequired(prior) && prior?.codeDigest === bundle.codeDigest) throw repairError();
      const input = bounded(args.input ?? null, 128 * 1024);
      const fingerprint = digest(JSON.stringify([bundle.versionId, bundle.entry, input]));
      if (state?.requestId === args.requestId) {
        if (state.fingerprint !== fingerprint) throw error("OPERATOR_SCRIPT_REQUEST_CONFLICT");
        return { accepted: this.ready, scriptId: state.scriptId, status: state.status, replayed: true };
      }
      if (this.ready || state?.status === "completed" || state?.status === "paused") throw error("OPERATOR_SCRIPT_ALREADY_STARTED");
      await this.checkOutstanding();
      const keep = prior && (args.resumeFrom === prior.scriptId || (prior.fingerprint === fingerprint && args.resumeFrom !== false));
      if (args.resumeFrom && args.resumeFrom !== prior?.scriptId) throw error();
      const at = now().toISOString();
      const next = { scriptId: randomUuid(), versionId: bundle.versionId, entry: bundle.entry, requestId: args.requestId,
        status: "queued" as const, input, fingerprint, checkpoint: keep ? prior.checkpoint : undefined,
        boundaryRevision: scriptBoundary.revision, codeDigest: bundle.codeDigest, originId: origin?.originId, failedCode: repairRequired(prior) && prior?.codeDigest ? [...failedCode, prior.codeDigest] : failedCode,
        executions: state?.executions ?? 0, waitCount: 0, interventions: prior?.interventions ?? 0, lastFault: prior?.lastFault,
        activeMs: state?.activeMs ?? 0, waitingMs: state?.waitingMs ?? 0, agentStarts: (state?.agentStarts ?? 0) + 1,
        reused: bundle.trial || !(await this.opts.db.query("SELECT 1 FROM operator_skill_versions WHERE id=? AND source_unit_run_id=? AND source_attempt=?")
          .get(bundle.versionId, scope.unitRunId, scope.attempt)), trial: bundle.trial,
        startedAt: at, updatedAt: at, history: prior?.history ?? [] };
      await this.persist(next, "queued");
      this.launching = true;
      return { accepted: true, scriptId: next.scriptId, status: next.status };
    }
    if (!state) throw error("OPERATOR_SCRIPT_NOT_STARTED");
    if (op === "progress" || op === "checkpoint") {
      if (!this.active || state.status !== "running") throw error();
      if (op === "progress" ? args.progress === undefined : args.state === undefined) throw error();
      await this.persist({ ...state, ...(op === "progress" ? { progress: bounded(args.progress, 8 * 1024) } : { checkpoint: bounded(args.state) }) }, op);
      return { saved: true, revision: this.revision };
    }
    if (op === "resume" && !this.active && ["paused","needs_agent"].includes(state.status)) {
      await this.checkOutstanding();
      await this.persist({ ...state, status: "queued", reason: undefined, waitCount: 0, agentStarts: state.agentStarts + 1, resumeAt: undefined }, "resumed");
      this.launching = true;
      return { accepted: true, scriptId: state.scriptId, status: "queued" };
    }
    if ((op === "pause" || op === "stop") && (this.ready || state.status === "paused")) {
      const status = op === "pause" ? "paused" : "stopped";
      await this.persist({ ...state, status }, status);
      this.wake?.();
      this.running?.abort();
      this.launching = false;
      return { accepted: true, status };
    }
    throw error();
  }

  /** Waiting releases the process. Only a cancellable deadline and the existing UnitRun lease remain. */
  async run(execute: Execute, signal: AbortSignal) {
    const { scope, verify, skills, now, redact } = this.opts;
    this.launching = false;
    while (this.ready) {
      signal.throwIfAborted();
      await verify();
      const saved = this.state!;
      if (saved.status === "waiting" && saved.resumeAt) {
        const ms = Date.parse(saved.resumeAt) - now().getTime();
        if (ms > 0) {
          await new Promise<void>((resolve, reject) => {
            const cleanup = () => { clearTimeout(timer); signal.removeEventListener("abort", abort); this.wake = undefined; };
            const abort = () => { cleanup(); reject(signal.reason); };
            this.wake = () => { cleanup(); resolve(); };
            const timer = setTimeout(this.wake, Math.min(ms, 2_147_000_000));
            signal.addEventListener("abort", abort, { once: true });
            if (signal.aborted) abort();
          });
          continue;
        }
      }
      const bundle = await skills.scriptBundle(scope, saved.versionId, saved.entry);
      const origin = await skills.scriptOrigin(scope, saved.versionId, saved.entry);
      const changed = saved.boundaryRevision && saved.boundaryRevision !== scriptBoundary.revision;
      const unavailable = !origin || saved.originId && saved.originId !== origin.originId;
      if (changed || unavailable || await scriptEffectUnknown(this.opts.db, scope)) {
        const trusted = unavailable ? undefined : origin;
        const decision = decideScriptExit(scope, trusted, "unknown", saved.waitCount, saved.interventions);
        await this.persist({ ...saved, status: "needs_agent", disposition: decision.action,
          reason: changed ? "policy_changed" : unavailable ? "origin_missing" : "effect_unknown",
          interventions: saved.interventions + 1 }, "needs_agent", { decision, origin: trusted });
        return "needs_agent";
      }
      await this.persist({ ...saved, status: "running", resumeAt: undefined, reason: undefined,
        executions: saved.executions + 1 }, saved.status === "queued" ? "started" : "resumed");
      const controller = this.running = new AbortController();
      const abort = () => controller.abort(signal.reason);
      signal.addEventListener("abort", abort, { once: true });
      if (signal.aborted) abort();
      this.heartbeat = this.opts.now().getTime();
      const watch = setInterval(() => {
        if (this.opts.now().getTime() - this.heartbeat > 5 * 60_000) controller.abort(new Error("operator-script-idle"));
      }, 15_000);
      let output: Data;
      try {
        const raw = await execute(bundle, { ...scope, scriptId: saved.scriptId, input: saved.input, checkpoint: saved.checkpoint }, controller.signal);
        const line = raw.trim().split(/\r?\n/).at(-1);
        const parsed = line && JSON.parse(line);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw error();
        output = redact(parsed) as Data;
        bounded(output.checkpoint);
        bounded(output.result, 128 * 1024);
        bounded(output.diagnostics, 16 * 1024);
      } catch (cause) {
        const message = cause instanceof Error ? cause.message : "";
        output = { status: "needs_agent", reason: "script_failed", diagnostics: {
          error: controller.signal.aborted ? "idle_timeout" : /^operator-script-[a-z-]+$/.test(message) ? message : "invalid_execution_or_result",
        } };
      } finally {
        clearInterval(watch);
        signal.removeEventListener("abort", abort);
        this.running = undefined;
      }
      await this.pending;
      signal.throwIfAborted();
      await verify();
      if (!this.ready) return this.state!.status;
      if (output.status === "completed" && this.delivery) {
        const missing = (await this.delivery()).outstanding;
        if (missing) output = { ...output, status: "needs_agent", reason: "delivery_incomplete",
          diagnostics: { outstanding: String(missing).slice(0, 3000) } };
      }
      const state = this.state!;
      const next = { ...state, checkpoint: output.checkpoint === undefined ? state.checkpoint : output.checkpoint,
        diagnostics: output.diagnostics };
      const unknown = await scriptEffectUnknown(this.opts.db, scope);
      if (!unknown && output.status === "completed") {
        await skills.recordScriptUse(scope, saved.versionId, saved.entry, true);
        await this.persist({ ...next, status: "completed", result: output.result }, "completed");
        return "completed";
      }
      const reason = code(output.reason);
      const wait = reason !== "delivery_incomplete" && (output.status === "waiting" || output.status === "retrying"
        || (output.status === "failed" && transient.has(reason)));
      const hint = typeof output.resumeAt === "string" ? Date.parse(output.resumeAt) : NaN;
      const time = wait ? now().getTime() : 0;
      // Never shorten a caller's requested delay to fit the recovery window.
      const boundedWait = wait && transient.has(reason) && !(hint > time + 15 * 60_000);
      const decision = decideScriptExit(scope, origin, unknown ? "unknown" : boundedWait ? "transient" : "fault",
        state.waitCount, state.interventions);
      if (decision.action === "retry") {
        const backoff = (reason === "rate_limit" ? 60_000 : 1_000) * 2 ** state.waitCount;
        const wake = hint > time ? hint : time + backoff;
        await this.persist({ ...next, status: "waiting", reason, waitCount: state.waitCount + 1,
          resumeAt: new Date(wake).toISOString() }, "waiting");
        continue;
      }
      await skills.recordScriptUse(scope, saved.versionId, saved.entry, false, reason === "delivery_incomplete");
      const fault = unknown ? "effect_unknown" : reason;
      const lastFault = { reason: fault, count: state.lastFault?.reason === fault ? state.lastFault.count + 1 : 1 };
      await this.persist({ ...next, status: "needs_agent", reason: fault, lastFault, disposition: decision.action,
        interventions: state.interventions + 1 }, "needs_agent", { decision, origin });
      return "needs_agent";
    }
    return this.state?.status;
  }
}


/** Only bounded operational counters are exposed through run diagnostics. */
export async function readOperatorPrograms(db: Db, unitRunIds: string[]) {
  const byUnit = new Map<string, Data[]>();
  if (!unitRunIds.length) return byUnit;
  const { sql, params } = buildInClause(unitRunIds);
  const rows = await db.query<{ unit_run_id: string; attempt: number; revision: number; status: string; reason?: string;
    summary: string; updated_at: string }>(`SELECT unit_run_id,attempt,revision,status,reason,summary,updated_at
    FROM operator_programs WHERE unit_run_id IN (${sql}) ORDER BY attempt`).all(...params);
  for (const row of rows) {
    const list = byUnit.get(row.unit_run_id) ?? [];
    list.push({ ...JSON.parse(row.summary || "{}"), attempt: Number(row.attempt), revision: Number(row.revision),
      status: row.status, reason: row.reason ?? undefined, updatedAt: row.updated_at });
    byUnit.set(row.unit_run_id, list);
  }
  return byUnit;
}
