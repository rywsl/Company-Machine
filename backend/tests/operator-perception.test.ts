import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { locales } from "../../shared/locales";
import { openAsyncBusinessStore } from "../src/async-db";
import { AsyncOperatorCoordinator } from "../src/async-coordinators";
import { AuthoredMachineRuntime, asyncAuthoredMachineState, syncAuthoredMachineState } from "../src/authored-machine";
import { AttemptBrowserVision } from "../src/browser-vision";
import { SqliteStore } from "../src/db";
import { EventBus } from "../src/event-bus";
import { executionCapabilities } from "../src/execution-capabilities";
import { privateA2ATool } from "../src/foreman-trace-detail";
import { officialHarness, perceptionContextTailMarker, type OfficialSpawn } from "../src/harness";
import { request } from "../src/legacy/factoryctl";
import { OperatorCoordinator } from "../src/operator";
import { operatorMachines } from "../src/operator-machines";
import { drivePerceptionTurns, perceptionScope, perceptionSession, perceptionTools, withPerceptionTurn } from "../src/operator-perception";
import { AsyncPerceptionEventStore, PerceptionEventService, SyncPerceptionEventStore } from "../src/perception-events";
import { PerceptionRuntime, type PerceptionRuntimeControl, type PerceptionRuntimeGrant } from "../src/perception-runtime";
import { PerceptionWakeScheduler } from "../src/perception-wake";
import { PerceptionTraceAdapter } from "../src/perception-trace-adapter";
import { openOperatorMailbox, platformPromptFiles, writePlatformContract } from "../src/platform-contract";
import { closeAsyncStorage, createAsyncStorageProviders } from "../src/storage-factory";
import { createUnitRunOwner } from "../src/unit-run-owner";
import { pendingUnitCalls, unitRecoveryHold, type RecoveryCall } from "../src/unit-recovery";

type Store = SqliteStore | Awaited<ReturnType<typeof openAsyncBusinessStore>>;
type Args = Record<string, unknown>;
function promptTail(prompt: string) {
  const open = `[${perceptionContextTailMarker}]`;
  const close = `[/${perceptionContextTailMarker}]`;
  const start = prompt.lastIndexOf(open);
  const end = prompt.lastIndexOf(close);
  expect(start).toBeGreaterThanOrEqual(0);
  expect(end).toBeGreaterThan(start);
  return JSON.parse(prompt.slice(start + open.length, end).trim()) as Args;
}
const surfaceId = "canvas";
const intent = { surfaceId, mode: "on_demand", purpose: "review" };
const grant: PerceptionRuntimeGrant = {
  sourceGeneration: "test", isolationDomain: "private", controlDomain: "keyboard", sharingPolicy: "private",
  taskRevision: 2, authorityEpoch: 3,
  permissions: { observe: true, execute: true, input: true, persist: true, pixels: false, experience: false, continuous: false, annotate: false },
  budget: {
    maxLeaseDurationMs: 60_000, maxNewTokensPerDecision: 4096, maxVisualTokensPerMinute: 0, maxImagesPerDecision: 0,
    maxImagesPerMinute: 0, maxCaptureRate: 20, maxInferenceRate: 20, maxGpuMemoryBytes: 0, maxRetainedEvidenceBytes: 1024, maxTaskCost: 20,
  },
};

async function fixture(store: Store) {
  const { id: businessSystemId } = await store.createBusinessSystem({ name: "Test" });
  const project = store instanceof SqliteStore
    ? store.createIntake({ business_system_id: businessSystemId, name: "Test", skip_default_units: true })
    : await store.createProject({ businessSystemId, name: "Test" });
  const unit = await store.createBusinessUnit({ businessSystemId, projectId: project.id, id: "tester", name: "Test", kind: "operator", status: "ready", metadata: {} });
  await store.saveHarnessProfile({ runtime: "codex", role: "operator", model: "fixture", baseUrl: "", mode: "session",
    image: "registry.example/fixture@sha256:" + "a".repeat(64) });
  const run = store instanceof SqliteStore ? store.createBusinessRun(businessSystemId)! : await store.createBusinessRun({ businessSystemId });
  const events = store instanceof SqliteStore ? new SyncPerceptionEventStore(store.db) : new AsyncPerceptionEventStore(store.db);
  if (events instanceof AsyncPerceptionEventStore) await events.initialize();
  const createMachines = (perceptionRuntime: PerceptionRuntime) => new AuthoredMachineRuntime({
    state: store instanceof SqliteStore ? syncAuthoredMachineState(store.db) : asyncAuthoredMachineState(store.db),
    provider: () => { throw Error("no container"); }, prepareSources: async () => undefined, perceptionRuntime,
  });
  return { businessSystemId, project, unit, run, events: new PerceptionEventService(events), createMachines };
}

async function exercise(store: Store, root: string) {
  const { businessSystemId, project, unit, run, events, createMachines } = await fixture(store);
  const owner = createUnitRunOwner();
  const attempt = store instanceof SqliteStore
    ? store.claimUnitRun(run.id, unit.id, "session", owner)!
    : (await store.claimUnitRun(run.id, unit.id, owner.token))!;
  const active = () => store instanceof SqliteStore
    ? store.ownsRunningUnitRun(attempt.id, owner.token) : store.ownsUnitRunClaim(attempt.id, owner.token);
  let closed = 0, executed = 0, frames = 0;
  let loseClaim = false;
  const tracing = new PerceptionTraceAdapter();
  const runtime = new PerceptionRuntime({
    tracing, events,
    authorize: async () => grant,
    approval: { approve: async () => true },
    host: {
      async open(scope, generation) {
        expect(scope).toEqual({ businessSystemId, projectId: project.id, unitId: unit.id, runId: run.id,
          unitRunId: attempt.id, attempt: attempt.attempt, surfaceId, kind: "desktop" });
        return {
          capabilities: executionCapabilities({ supportedActions: ["observe"], supportedEvidence: [],
            supportsAsync: true, supportsRecovery: false, supportsCheckpoint: false }),
          async observe(_args, control) {
            const n = ++frames;
            if (loseClaim) await store.completeUnitRun(attempt.id, "completed", [], undefined, owner.token);
            return { status: "ok", snapshot: {
              frameId: "f" + n, observationSeq: n, captureSequence: n, structureRevision: 1, sourceGeneration: generation,
              freshness: { structureAgeMs: 1 }, value: {
                page: { frame: n, objects: [] },
                scope: { scopeId: "scope", agentId: scope.unitId, taskId: scope.unitRunId, surfaceId, leaseId: control.leaseId },
                decision: { decisionId: "d" + n, taskRevision: control.taskRevision, authorityEpoch: control.authorityEpoch,
                  surfaceGeneration: generation, topologyRevision: 1, objectDependencies: [], regionDependencies: [],
                  eventCursor: control.eventCursor, createdAt: Date.now() },
              },
            } };
          },
          async execute() { executed++; return { status: "completed" }; },
          async recover() { throw Error("unexpected recovery"); },
          async close() { closed++; },
        };
      },
    },
  });
  const machines = createMachines(runtime);
  const logs: [string, Args][] = [];
  const context = { perception: officialHarness("codex")!.perceptionCapabilities, script: false };
  const dispatch = operatorMachines(machines, store, unit, attempt, owner.token, active, (event, detail) => logs.push([event, detail]),
    undefined, undefined, undefined, context)!;
  const box = openOperatorMailbox(undefined, dispatch);
  const off = operatorMachines(undefined, store, unit, attempt, owner.token, active, () => {}, undefined, undefined, undefined, context)!;
  const vision = new AttemptBrowserVision(join(root, "disabled"));
  let ctl = box.root;
  const call = (op: string, args: Args = {}) => request(op, args, { ctl, pollIntervalMs: 10, timeoutMs: 5000 });
  const value = async (op: string, args: Args = {}) => {
    const result = await call(op, args);
    expect(result).toMatchObject({ ok: true });
    return result.result as Args;
  };
  try {
    await expect(off("mcu.perception.start", intent, "test", vision)).rejects.toMatchObject({ code: "MCU_UNAVAILABLE" });
    expect(await off("operator.task.get", {}, "test", vision)).not.toHaveProperty("mcu");
    const remote = operatorMachines(machines, store, unit, attempt, owner.token, active, () => {}, undefined, undefined, undefined, {})!;
    expect(await remote("operator.task.get", {}, "test")).not.toHaveProperty("mcu");
    await expect(remote("mcu.perception.start", intent, "test")).rejects.toMatchObject({ code: "MCU_UNAVAILABLE" });
    expect((await value("operator.task.get")).mcu).toEqual(perceptionTools(context.perception));
    const invalid = [
      { ...intent, op: "execute" }, { ...intent, ownerToken: owner.token }, { ...intent, permissions: {} },
      { ...intent, budget: { maxTaskCost: 999 } }, { ...intent, attempt: 7 }, { ...intent, agentId: unit.id },
    ];
    for (const response of await Promise.all(invalid.map(a => call("mcu.perception.start", a)))) {
      expect(response.error?.code).toBe("MCU_REQUEST_INVALID");
    }
    const { leaseId } = await value("mcu.perception.start", intent);
    const lease = { surfaceId, leaseId };
    expect((await call("mcu.watch", { ...lease, waitForWake: true, watch: { timeoutMs: 500 } })).error?.code)
      .toBe("MCU_WAKE_UNAVAILABLE");
    const recoveryCalls = () => store.db.query<RecoveryCall>(pendingUnitCalls).all(attempt.id, attempt.attempt);
    const frame = await value("mcu.observe", { ...lease, targetId: "r1", includePage: true });
    expect(frame.page).toMatchObject({ frame: 1 });
    expect(await recoveryCalls()).toEqual([]);
    const plan = {
      planId: "sensitive-plan", basis: frame.decision, scope: frame.scope, preconditions: [], invalidationConditions: [],
      steps: [{ actionId: "a1", kind: "observe", risk: "low", verify: { mode: "guard", conditions: [] } }],
      maxSteps: 1, deadlineMs: 1000, deferredPolicy: { maxDeferredSteps: 1, maxDeferredDurationMs: 1, maxVerificationDistance: 1 },
      onUnexpected: "pause",
    };
    const execute = (overrides: Args) => call("mcu.execute", { ...lease, plan: { ...plan, ...overrides } });
    for (const response of await Promise.all([execute({ steps: [{ taskId: "another" }] }), execute({ evidence: {} }),
      execute({ basis: { authority: "untrusted" } }), execute({ approved: true })])) {
      expect(response.error?.code).toBe("MCU_REQUEST_INVALID");
    }
    expect((await execute({ scope: { ...(frame.scope as Args), agentId: "another" } })).error?.code).toBe("EXECUTION_INVALID");
    expect(executed).toBe(0);
    const receipt = await execute({});
    expect(receipt).toMatchObject({ ok: true, result: { status: "completed" } });
    const report = tracing.report(perceptionScope(unit, attempt)!)!;
    const entry = report.tools.find(item => item.toolCallId === receipt.id);
    expect(entry?.times.T3).toBeDefined();
    expect(entry?.times.T7).toBeDefined();
    expect(report.times).toEqual({});
    expect((await execute({})).error?.code).toBe("EXECUTION_INVALID");
    expect(executed).toBe(1);
    const pending = await recoveryCalls();
    expect(pending.some(row => row.call_id === "mcu:" + receipt.id && row.kind === "native")).toBe(true);
    expect(unitRecoveryHold(unit, pending, new Map(), false)).toBe("UNIT_RESULT_UNKNOWN");
    expect(logs[1][1]).toMatchObject({ status: "unconfirmed", uncertainStep: true });
    expect(logs[3][1]).toMatchObject({ status: "returned", uncertainStep: false });
    expect(logs.map(([event]) => event)).toEqual(Array(3).fill(["operator.mcu.action.started", "operator.mcu.action.finished"]).flat());
    expect(JSON.stringify(logs)).not.toContain("sensitive-plan");
    expect(JSON.stringify(logs)).not.toContain(owner.token);
    context.script = true;
    ctl = await box.handoff();
    expect(closed).toBe(1);
    expect((await value("operator.task.get")).mcu).toEqual(perceptionTools());
    expect((await call("mcu.perception.status", lease)).error?.code).toBe("PERCEPTION_LEASE_DENIED");
    loseClaim = true;
    const late = await call("mcu.observe", { surfaceId, perception: { mode: "on_demand", purpose: "script" } });
    expect(late.ok).toBe(false);
    expect(late.result).toBeNull();
    expect(await active()).toBe(false);
    expect(closed).toBe(2);
  } finally {
    vision.close();
    await box.stop();
    box.remove();
    runtime.close();
  }
}

async function run(asyncMode: boolean, check = exercise) {
  const root = mkdtempSync(join(tmpdir(), "mao-mcu-test-"));
  const path = join(root, "state.db");
  const storage = asyncMode ? createAsyncStorageProviders({
    root, env: { FACTORY_ROOT: root, MAO_STORAGE_MODE: "local", BUSINESS_DB_PATH: path },
  }) : undefined;
  try {
    const store = storage ? await openAsyncBusinessStore(storage) : new SqliteStore(path, path);
    try { await check(store, root); } finally { await store.close(); }
  } finally {
    if (storage) await closeAsyncStorage(storage);
    rmSync(root, { recursive: true, force: true });
  }
}

test("Operator MCU mailbox binds issued plans to a live attempt and rotates on handoff on SQLite",
  { timeout: 20_000 }, () => run(false));
test("Operator MCU mailbox binds issued plans to a live attempt and rotates on handoff on async SQLite",
  { timeout: 20_000 }, () => run(true));

test("Operator coordinators advertise MCU only on the local Harness and release the session after dispatch",
  { timeout: 15_000 }, async () => {
    for (const asyncMode of [false, true]) await run(asyncMode, async store => {
      const { unit, run, events, createMachines } = await fixture(store);
      const row = (await store.listUnitRuns(run.id)).find(attempt => attempt.unitId === unit.id)!;
      let closed = 0;
      const tracing = new PerceptionTraceAdapter();
      const seen: string[] = [];
      tracing.harness = (_scope, event) => { seen.push(event.type); };
      const runtime = new PerceptionRuntime({
        tracing, events, authorize: async () => grant,
        host: { async open() {
          const unused = async () => { throw Error("unexpected host operation"); };
          return { observe: unused, execute: unused, recover: unused, async close() { closed++; } };
        } },
      });
      const authoredMachines = createMachines(runtime);
      const responses: unknown[] = [];
      const spawn: OfficialSpawn = async (_argv, options) => {
        const call = (op: string, args: Args) => request(op, args, { ctl: options.operatorMailbox!, pollIntervalMs: 10, timeoutMs: 3000 });
        responses.push(await call("operator.task.get", {}), await call("mcu.perception.start", intent));
        return { stdout: new ReadableStream<Uint8Array>({ start(stream) {
          stream.enqueue(new TextEncoder().encode(JSON.stringify({ type: "result", result: "done" }) + "\n"));
          stream.close();
        } }), kill() {} };
      };
      const coordinator = store instanceof SqliteStore
        ? new OperatorCoordinator({ store, spawn, events: new EventBus(store), authoredMachines })
        : new AsyncOperatorCoordinator({ store, spawn, authoredMachines });
      try {
        await coordinator.dispatch(run.id, row.id);
        expect(responses).toMatchObject([
          { ok: true, result: { mcu: { operations: perceptionTools().operations, harness: { transport: "official-cli" } } } },
          { ok: true, result: { status: "active" } },
        ]);
        expect(seen.length).toBeGreaterThan(0);
        expect(closed).toBe(1);
      } finally { await coordinator.close(); runtime.close(); }
    });
  });

test("Operator watch waits without model polling and resumes the same official session from a durable event", { timeout: 25_000 }, async () => {
  for (const asyncMode of [false, true]) for (const cancel of [false, true]) await run(asyncMode, async store => {
    const { unit, run, events, createMachines } = await fixture(store);
    const row = (await store.listUnitRuns(run.id)).find(attempt => attempt.unitId === unit.id)!;
    let armed!: () => void;
    const parked = new Promise<void>(resolve => { armed = resolve; });
    const wake = new PerceptionWakeScheduler(store.db, events);
    const wait = wake.waitForWake.bind(wake);
    wake.waitForWake = async (...args) => {
      armed();
      return wait(...args);
    };
    let artifactVerified = false;
    let closed = 0, frame = 0;
    const runtime = new PerceptionRuntime({
      events, wake, authorize: async () => ({ ...grant, permissions: { ...grant.permissions, continuous: true } }),
      host: { async open(scope, generation) {
        const unused = async () => { throw Error("unexpected input"); };
        return {
          async observe(_args, control) {
            const n = ++frame;
            return { status: "ok", snapshot: {
              frameId: "f" + n, observationSeq: n, captureSequence: n, structureRevision: 1, sourceGeneration: generation,
              freshness: { structureAgeMs: 1 }, value: {
                page: { frame: n, objects: [] },
                watch: { completed: artifactVerified, artifactVerified, evidenceRefs: artifactVerified ? ["verified-file"] : [] },
                scope: { scopeId: "scope", agentId: scope.unitId, taskId: scope.unitRunId, surfaceId, leaseId: control.leaseId },
                decision: { decisionId: "d" + n, taskRevision: control.taskRevision, authorityEpoch: control.authorityEpoch,
                  surfaceGeneration: generation, topologyRevision: 1, objectDependencies: [], regionDependencies: [],
                  eventCursor: control.eventCursor, createdAt: Date.now() },
              },
            } };
          },
          execute: unused, recover: unused, async close() { closed++; },
        };
      } },
    });
    const authoredMachines = createMachines(runtime);
    const sessionId = "test-session";
    const prompts: string[][] = [];
    const replies: unknown[] = [];
    let ctl = "", leaseId: unknown, processes = 0;
    const call = (op: string, args: Args = {}) => request(op, args, { ctl, pollIntervalMs: 10, timeoutMs: 3000 });
    const spawn: OfficialSpawn = async (argv, options) => {
      ctl = options.operatorMailbox!;
      prompts.push(argv);
      const round = prompts.length;
      if (round > 2) throw Error("unexpected extra model invocation");
      processes++;
      return { stdout: new ReadableStream<Uint8Array>({ async start(stream) {
        const write = (event: Args) => stream.enqueue(new TextEncoder().encode(JSON.stringify(event) + "\n"));
        write({ type: "thread.started", thread_id: sessionId });
        if (round === 1) {
          const started = await call("mcu.perception.start", intent);
          if (!started.ok) { replies.push(started); throw Error("watch fixture failed to start"); }
          leaseId = (started.result as Args).leaseId;
          replies.push(await call("mcu.watch", { surfaceId, leaseId, waitForWake: true, watch: {
            timeoutMs: 8000, notify: ["VERIFIED"],
          } }));
        } else {
          replies.push(await call("operator.task.get"));
          const page = await call("mcu.events.read", { surfaceId, leaseId });
          replies.push(page, await call("mcu.events.ack", { surfaceId, leaseId, through: (page.result as Args).lastSequence }));
        }
        write({ type: "turn.completed" });
        stream.close();
      } }), kill() { processes--; } };
    };
    const coordinator = store instanceof SqliteStore
      ? new OperatorCoordinator({ store, spawn, events: new EventBus(store), authoredMachines })
      : new AsyncOperatorCoordinator({ store, spawn, authoredMachines });
    try {
      const job = coordinator.dispatch(run.id, row.id);
      await Promise.race([parked, job]);
      if (!replies.length) throw Error("No registration: " + JSON.stringify(await store.getUnitRun(run.id, row.id)));
      expect(replies[0]).toMatchObject({ ok: true });
      expect((await store.getUnitRun(run.id, row.id))?.status).toBe("running");
      expect(processes).toBe(0);
      expect(closed).toBe(0);
      expect((await call("operator.task.get")).error?.code).toBe("MCU_AGENT_WAITING");
      expect(prompts).toHaveLength(1);
      if (cancel) {
        await coordinator.cancelRun(run.id);
        await job;
        expect(prompts).toHaveLength(1);
        expect(closed).toBe(1);
        expect(processes).toBe(0);
        return;
      }
      artifactVerified = true;
      await job;
      expect(prompts).toHaveLength(2);
      expect(prompts[1]).toContain("resume");
      expect(prompts[1]).toContain(sessionId);
      const firstPrompt = prompts[0].at(-1)!;
      const resumedPrompt = prompts[1].at(-1)!;
      const stablePrefix = resumedPrompt.slice(0, resumedPrompt.indexOf(`[${perceptionContextTailMarker}]`));
      const firstStablePrefix = firstPrompt.includes(`[${perceptionContextTailMarker}]`)
        ? firstPrompt.slice(0, firstPrompt.indexOf(`[${perceptionContextTailMarker}]`)) : firstPrompt;
      expect(stablePrefix).toBe(`${firstStablePrefix}\n\n`);
      const resumedTail = promptTail(resumedPrompt);
      expect(resumedTail).toMatchObject({
        events: [{ type: "VERIFIED", sequence: 1, requiresAck: true }],
        delivery: { pending: true, blocked: true, gap: false, contextOverBudget: false },
        wake: { leaseId, surfaceId, kind: "desktop", eventTypes: ["VERIFIED"], through: 1 },
      });
      expect(replies[1]).toMatchObject({ ok: true, result: { mcu: { waitForWake: true }, perceptionWake: { eventTypes: ["VERIFIED"], leaseId, surfaceId } } });
      expect(replies[2]).toMatchObject({ ok: true, result: { events: [{ type: "VERIFIED" }] } });
      expect(replies[3]).toMatchObject({ ok: true, result: { blocked: false } });
      expect((await store.getUnitRun(run.id, row.id))?.status).toBe("completed");
      expect(closed).toBe(1);
      expect(processes).toBe(0);
    } finally { await coordinator.close(); runtime.close(); wake.close(); }
  });
});

test("Operator restart restores a durable watch with a fresh lease before resuming the bound session", { timeout: 15_000 }, async () => {
  for (const asyncMode of [false, true]) await run(asyncMode, async store => {
    const { unit, run, events, createMachines } = await fixture(store);
    const sessionId = "restored-session";
    const owner = { ...createUnitRunOwner(), pid: 2147483647 };
    const attempt = store instanceof SqliteStore ? store.claimUnitRun(run.id, unit.id, sessionId, owner)!
      : (await store.claimUnitRun(run.id, unit.id, owner.token))!;
    if (!(store instanceof SqliteStore)) await store.saveUnitOfficialSession(attempt.id, owner.token, sessionId);
    const scope = perceptionScope(unit, attempt)!;
    const old = new PerceptionWakeScheduler(store.db, events);
    const authorize = async () => ({ ...grant, permissions: { ...grant.permissions, continuous: true } });
    const first = new PerceptionRuntime({ events, wake: old, authorize, host: { async open() {
      const unused = async () => { throw Error("unexpected action"); };
      return { observe: unused, execute: unused, recover: unused, async close() {} };
    } } });
    const { leaseId: oldLease } = await first.invoke(scope, { ...intent, op: "start" }, () => true);
    await first.invoke(scope, { op: "watch", surfaceId, leaseId: oldLease, waitForWake: true, watch: { timeoutMs: 5000 } }, () => true);
    const subscription = await store.db.query<{ subscription_id: string }>("SELECT subscription_id FROM perception_wake_waits").get();
    await events.append(subscription!.subscription_id, { type: "FAILED", priority: "P1", requiresAck: true, evidenceRefs: [],
      sourceGeneration: grant.sourceGeneration, observedAt: Date.now() });
    // Crash after the durable event and before the resumed Agent can acknowledge it.
    const delivered = await first.waitForWake(scope, { sessionId, signal: new AbortController().signal, active: () => true });
    expect(delivered?.eventTypes).toContain("FAILED");
    first.close();
    const wake = new PerceptionWakeScheduler(store.db, events);
    let opened: string | undefined, closed = 0;
    const runtime = new PerceptionRuntime({
      events, wake, authorize,
      host: { async open(_scope, _generation, binding) {
        opened = binding.leaseId;
        const unused = async () => { throw Error("unexpected action"); };
        return { observe: unused, execute: unused, recover: unused, async close() { closed++; } };
      } },
    });
    const authoredMachines = createMachines(runtime);
    const calls: string[][] = [];
    const spawn: OfficialSpawn = async argv => {
      calls.push(argv);
      return { stdout: new ReadableStream<Uint8Array>({ start(controller) {
        controller.enqueue(new TextEncoder().encode(JSON.stringify({ type: "thread.started", thread_id: sessionId }) +
          "\n" + JSON.stringify({ type: "turn.completed" }) + "\n"));
        controller.close();
      } }), kill() {} };
    };
    const coordinator = store instanceof SqliteStore
      ? new OperatorCoordinator({ store, spawn, events: new EventBus(store), authoredMachines })
      : new AsyncOperatorCoordinator({ store, spawn, authoredMachines });
    try {
      if (coordinator instanceof OperatorCoordinator) coordinator.reconcileInterruptedRuns();
      else if (!(store instanceof SqliteStore)) await store.recoverStaleUnitRuns(new Date(Date.now() + 30_000).toISOString());
      expect((await store.getUnitRun(run.id, attempt.id))?.status).toBe("queued");
      await coordinator.dispatch(run.id, attempt.id);
      expect(calls).toHaveLength(1);
      expect(calls[0]).toContain("resume");
      expect(calls[0]).toContain(sessionId);
      expect(opened).toBeDefined();
      expect(opened).not.toBe(oldLease);
      const resumedTail = promptTail(calls[0].at(-1)!);
      expect(resumedTail).toMatchObject({
        events: [{ type: "FAILED", sequence: 1, requiresAck: true }],
        wake: { leaseId: opened!, surfaceId, kind: "desktop", eventTypes: ["FAILED"], through: 1 },
      });
      expect(closed).toBe(1);
    } finally { await coordinator.close(); runtime.close(); wake.close(); }
  });
});

test("Operator wake rejects missing and mismatched session confirmations and repeated delivery", async () => {
  const task = { waiting: true };
  const check = perceptionSession(task, "original");
  const ambiguous = perceptionSession({});
  ambiguous.observe("one");
  ambiguous.observe("two");
  expect(ambiguous.confirmed()).toBeUndefined();
  expect(() => check.confirmed()).toThrow();
  expect(() => check.observe("different")).toThrow();
  expect(task.waiting).toBe(true);
  check.observe("original");
  expect(task.waiting).toBe(false);
  const unit = { id: "u", name: "test", businessSystemId: "b", kind: "operator" as const, status: "running" as const,
    metadata: {}, projectId: "project", createdAt: "", updatedAt: "" };
  const attempt = { id: "task", unitId: "u", runId: "r", status: "running" as const, attempt: 1,
    inputs: [], outputs: [], createdAt: "", updatedAt: "" };
  const runtime = new PerceptionRuntime();
  const restored = { sessionId: "original", leaseId: "lease", surfaceId, kind: "desktop" as const, eventTypes: ["VERIFIED"], through: 7 };
  runtime.restoreWait = async () => restored;
  runtime.waitForWake = async () => restored;
  const attempts: unknown[] = [];
  await expect(drivePerceptionTurns(runtime, unit, attempt, task, { signal: new AbortController().signal, active: () => true },
    async resume => {
      attempts.push(resume?.sessionId);
      return { sessionId: "original" };
    })).rejects.toMatchObject({ code: "PERCEPTION_WAKE_DUPLICATE" });
  expect(attempts).toEqual(["original"]);
  runtime.close();
});

test("Operator MCU corrections require desktop annotation rights and a current observation in the same mailbox",
  { timeout: 30_000 }, async () => {
    for (const asyncMode of [false, true]) await run(asyncMode, async store => {
      const { unit, run, events, createMachines } = await fixture(store);
      const owner = createUnitRunOwner();
      const attempt = store instanceof SqliteStore
        ? store.claimUnitRun(run.id, unit.id, "session", owner)!
        : (await store.claimUnitRun(run.id, unit.id, owner.token))!;
      const active = () => store instanceof SqliteStore
        ? store.ownsRunningUnitRun(attempt.id, owner.token) : store.ownsUnitRunClaim(attempt.id, owner.token);
      let annotate = false;
      const applied: unknown[] = [];
      const runtime = new PerceptionRuntime({
        events, authorize: async () => ({ ...grant,
          budget: { ...grant.budget, maxNewTokensPerDecision: 32_768 },
          permissions: { ...grant.permissions, annotate, input: false, execute: false, persist: false },
        }),
        host: { async open(scope, generation) {
          let revision = 0, n = 0;
          const revisions = new Set<number>();
          const unused = async () => { throw Error("correction must never dispatch an input"); };
          return {
            async observe(_args, control) {
              const frame = ++n, ref = "r_6_" + frame + "_" + revision + "_0_1";
              return { status: "ok", snapshot: {
                frameId: "f" + frame, observationSeq: frame, captureSequence: frame, structureRevision: revision,
                sourceGeneration: generation, freshness: { structureAgeMs: 1 },
                value: {
                  page: { frame, revision, width: 100, height: 100, active: [...revisions], suspended: [],
                    objects: [{ ref, box: [1, 2, 20, 30], role: "button", source: "vision", can_act: false }] },
                  scope: { scopeId: "scope", agentId: scope.unitId, taskId: scope.unitRunId, surfaceId, leaseId: control.leaseId },
                  decision: { decisionId: "d" + frame, taskRevision: control.taskRevision, authorityEpoch: control.authorityEpoch,
                    surfaceGeneration: generation, topologyRevision: revision, objectDependencies: [], regionDependencies: [],
                    eventCursor: control.eventCursor, createdAt: Date.now() },
                },
              } };
            },
            async correct(request: { frame: number; structureRevision: number; change: unknown }, control: PerceptionRuntimeControl) {
              expect(await control.active()).toBe(true);
              expect(request.frame).toBe(n);
              expect(request.structureRevision).toBe(revision);
              const change = request.change as Args;
              applied.push(change);
              revision++;
              if (change.op === "revoke") revisions.delete(Number(change.revision));
              else revisions.add(revision);
              return { status: "ok" as const, structureRevision: revision };
            },
            execute: unused, recover: unused, async close() {},
          };
        } },
      });
      const logs: unknown[] = [];
      const dispatch = operatorMachines(createMachines(runtime), store, unit, attempt, owner.token, active,
        (_event, detail) => logs.push(detail), undefined, undefined, undefined,
        { perception: officialHarness("codex")!.perceptionCapabilities });
      const box = openOperatorMailbox(undefined, dispatch);
      const call = (op: string, args: Args) => request(op, args, { ctl: box.root, pollIntervalMs: 10, timeoutMs: 5000 });
      const value = async (op: string, args: Args) => {
        const reply = await call(op, args);
        if (!reply.ok) throw Error(op + " failed: " + JSON.stringify(reply.error));
        return reply.result as Args;
      };
      const observe = async (leaseId: unknown) => {
        const observation = await value("mcu.observe", { surfaceId, leaseId, consistency: "fresh", includePage: true });
        const page = observation.page as { frame: number; objects: { ref: string }[] };
        return { basis: { kind: "desktop", surfaceId, leaseId, frame: page.frame, structureRevision: observation.structureRevision },
          target: page.objects[0].ref };
      };
      const add = { op: "add", box: [3, 4, 21, 30], name: "private-label" };
      try {
        const denied = await value("mcu.perception.start", intent);
        const readOnly = await observe(denied.leaseId);
        expect((await call("mcu.correct", { ...readOnly.basis, change: add })).error?.code).toBe("PERCEPTION_LEASE_DENIED");
        await value("mcu.perception.stop", { surfaceId, leaseId: denied.leaseId });
        annotate = true;
        const { leaseId } = await value("mcu.perception.start", intent);
        const first = await observe(leaseId);
        expect((await call("mcu.observe", { surfaceId, leaseId, frameSource: "continuous" })).error?.code)
          .toBe("PERCEPTION_BACKGROUND_UNAVAILABLE");
        const bad = await Promise.all([
          call("desktop.annotate", { ...first.basis, change: add }),
          call("mcu.correct", { ...readOnly.basis, change: add }),
          call("mcu.correct", { ...first.basis, change: { ...add, permissions: { input: true } } }),
          call("mcu.correct", { ...first.basis, change: add, kind: "browser" }),
          call("mcu.correct", { ...first.basis, change: add, frame: first.basis.frame + 1 }),
          call("mcu.correct", { ...first.basis, change: add, structureRevision: 100 }),
          call("mcu.correct", { ...first.basis, change: { op: "revoke", revision: 42 } }),
          call("mcu.correct", { ...first.basis, change: { op: "anchor", box: add.box } }),
          call("mcu.correct", { ...first.basis, change: { op: "update", target: first.target } }),
          call("mcu.correct", { ...first.basis, change: add, evidence: { effectObserved: true } }),
        ]);
        expect(bad.map(response => response.ok)).toEqual(bad.map(() => false));
        expect(bad[0].error?.code).toBe("DESKTOP_PERCEPTION_DENIED");
        expect(bad[1].error?.code).toBe("PERCEPTION_LEASE_DENIED");
        expect(bad[2].error?.code).toBe("MCU_REQUEST_INVALID");
        expect(bad[4].error?.code).toBe("PERCEPTION_CORRECTION_STALE");
        expect(bad[5].error?.code).toBe("PERCEPTION_CORRECTION_STALE");
        expect(bad[7].error?.code).toBe("PERCEPTION_INVALID");
        expect(bad[8].error?.code).toBe("PERCEPTION_INVALID");
        expect(bad[9].error?.code).toBe("MCU_REQUEST_INVALID");
        expect(applied).toEqual([]);
        const correct = async (basis: Args, change: Args, structureRevision: number) => {
          expect(await value("mcu.correct", { ...basis, change })).toMatchObject({ status: "ok", structureRevision });
        };
        await correct(first.basis, add, 1);
        expect((await call("mcu.correct", { ...first.basis, change: add })).error?.code).toBe("PERCEPTION_CORRECTION_STALE");
        const second = await observe(leaseId);
        expect((await call("mcu.correct", { ...second.basis, change: { op: "update", target: first.target, kind: "button" } })).ok).toBe(false);
        const update = { op: "update", target: second.target, kind: "checkbox" };
        await correct(second.basis, update, 2);
        const third = await observe(leaseId);
        const hallucination = { op: "hallucination", target: third.target };
        await correct(third.basis, hallucination, 3);
        const fourth = await observe(leaseId);
        const revoke = { op: "revoke", revision: 3 };
        await correct(fourth.basis, revoke, 4);
        const fifth = await observe(leaseId);
        annotate = false;
        expect((await call("mcu.correct", { ...fifth.basis, change: add })).ok).toBe(false);
        expect(applied).toEqual([add, update, hallucination, revoke]);
        expect(JSON.stringify(logs)).not.toContain("private-label");
      } finally {
        await box.stop();
        box.remove();
        runtime.close();
      }
    });
  });

test("Operator MCU SDK exposes the declared methods and keeps interrupt reachable", { timeout: 15_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-mcu-sdk-"));
  let release!: () => void;
  const interrupted = new Promise<void>(resolve => { release = resolve; });
  const calls: string[] = [];
  const box = openOperatorMailbox(undefined, async (op, args) => {
    calls.push(op);
    if (op === "mcu.execute") {
      await Bun.write(join(root, "started"), "ready");
      await interrupted;
    }
    if (op === "mcu.execution.interrupt") release();
    return { op, surfaceId: args.surfaceId };
  });
  let child: ReturnType<typeof Bun.spawn> | undefined;
  const timer = setTimeout(() => child?.kill(), 10_000);
  try {
    const path = join(writePlatformContract(root, "script"), "guest.mjs");
    const ops = perceptionTools().operations;
    await Bun.write(path, `
      import { mcu } from "./machine.mjs";
      import { existsSync } from "node:fs";
      const names = ${JSON.stringify(ops)};
      const invoke = name => name.split(".").slice(1).reduce((object, key) => object[key], mcu)({ surfaceId: "canvas" });
      const execution = invoke("mcu.execute");
      while (!existsSync(new URL("./started", import.meta.url))) await new Promise(resolve => setTimeout(resolve, 20));
      const rest = await Promise.all(names.filter(op => op !== "mcu.execute").map(invoke));
      console.log(JSON.stringify([await execution, ...rest]));
    `);
    child = Bun.spawn([process.execPath, "--no-env-file", path], {
      env: { ...process.env, MAO_OPERATOR_MAILBOX: box.root }, stdout: "pipe", stderr: "pipe",
    });
    const [exit, out, err] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
    if (exit) throw Error("MCU script failed: " + err);
    expect(calls[0]).toBe("mcu.execute");
    expect(calls.sort()).toEqual([...ops].sort());
    expect(JSON.parse(out)).toEqual(["mcu.execute", ...ops.filter(op => op !== "mcu.execute")].map(op => ({ op, surfaceId })));
  } finally {
    clearTimeout(timer);
    if (child?.exitCode === null) child.kill();
    release();
    await box.stop();
    box.remove();
    rmSync(root, { recursive: true, force: true });
  }
});

test("Operator MCU turn boundaries deliver an explicit wake boundary and unwind on failure", async () => {
  const tracing = new PerceptionTraceAdapter();
  const runtime = new PerceptionRuntime({ tracing });
  const unit = { id: "u", name: "test", businessSystemId: "b", kind: "operator" as const, status: "running" as const,
    metadata: {}, projectId: "project", createdAt: "", updatedAt: "" };
  const attempt = { id: "task", unitId: "u", runId: "r", status: "running" as const, attempt: 1,
    inputs: [], outputs: [], createdAt: "", updatedAt: "" };
  const sequence: string[] = [];
  tracing.harness = (scope, event) => {
    expect(scope).toEqual(perceptionScope(unit, attempt)!);
    sequence.push(event.type);
  };
  tracing.cancelPending = () => { sequence.push("cancel"); };
  const receipt = { source: "claude-cli-result" as const, sessionId: "cli", amountMicrousd: 1234 };
  tracing.sessionCost = (scope, cost) => {
    expect(scope).toEqual(perceptionScope(unit, attempt)!);
    expect(cost).toEqual(receipt);
    sequence.push("cost");
  };
    runtime.beforeTurn = async () => {
    sequence.push("read");
    return [{ events: [], nextTurnWake: true, inputBlocked: true, eventGap: { code: "EVENT_GAP", from: 1, to: 9 } }];
  };
  runtime.beginTurn = () => {
    sequence.push("begin");
    return () => { sequence.push("end"); };
  };
  await expect(withPerceptionTurn(runtime, unit, attempt, async (wake, traceEvent, traceCost) => {
    expect(wake).toMatchObject({ pending: true, blocked: true, gap: true });
    expect(JSON.parse(wake!.contextTail!)).toEqual({
      delivery: { pending: true, blocked: true, gap: true, contextOverBudget: false },
    });
    sequence.push("drive");
    traceEvent!({ type: "tool.started", metadata: { command: "mcu.execution.interrupt" } });
    traceEvent!({ type: "raw", metadata: { terminal: true, outcome: "interrupted", stopReason: "cancelled" } });
    traceCost!(receipt);
    throw Error("dispatch failed");
  })).rejects.toThrow("dispatch failed");
  expect(sequence).toEqual(["read", "begin", "drive", "tool.started", "raw", "cancel", "cost", "end"]);
  expect(await withPerceptionTurn(undefined, unit, attempt, async wake => wake)).toBeUndefined();
  runtime.close();
});

test("Operator MCU tool arguments and result deltas stay out of public logs", () => {
  const hide = privateA2ATool();
  expect(hide({ type: "tool.started", metadata: { callId: "ctl", command: "machine.mjs mcu.executeAsync" } })).toBe(true);
  expect(hide({ type: "raw", metadata: { callId: "ctl", output: "private delta" } })).toBe(true);
  expect(hide({ type: "tool.finished", metadata: { callId: "ctl", output: "private result" } })).toBe(true);
  expect(hide({ type: "tool.started", metadata: { callId: "edit", command: "machine.mjs mcu.correct" } })).toBe(true);
  expect(hide({ type: "raw", metadata: { callId: "edit", output: "private label" } })).toBe(true);
  expect(hide({ type: "tool.started", metadata: { callId: "another", command: "echo ok" } })).toBe(false);
});

test("Operator MCU contracts explain lease and execution boundaries in every locale", () => {
  for (const role of ["operator", "script"] as const) {
    for (const locale of locales) {
      const text = platformPromptFiles(role, locale)["contract/machines.md"];
      for (const token of ["mcu.operations", "mcu.perception.start", "mcu.observe", "includePage:true", "mcu.execute",
        "plan.scope", "plan.basis", "mcu.events.read", "mcu.events.ack", "mcu.perception.stop",
        "mcu.watch", "mcu.waitForWake", "waitForWake:true", "perceptionWake", "mcu.correct", "structureRevision",
        "annotate", "hallucination", "revoke", 'mode:"continuous"', 'frameSource:"continuous"',
        "MAO_PERCEPTION_CONTEXT_V1", "observation.objects"]) expect(text).toContain(token);
    }
  }
});
