import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { ManagedDatabase } from "../backend/src/sqlite";
import { digestBytes } from "../backend/src/legacy/foundation";
import { PerceptionEventService, SyncPerceptionEventStore, type PerceptionEvent } from "../backend/src/perception-events";
import { PerceptionRuntime, type PerceptionRuntimeGrant } from "../backend/src/perception-runtime";
import { PerceptionWakeScheduler } from "../backend/src/perception-wake";
import { drivePerceptionTurns, perceptionScope, perceptionSession, withPerceptionTurn } from "../backend/src/operator-perception";

const tenMinutes = 600_000;
const unit = { id: "fixture", businessSystemId: "sandbox", projectId: "isolated", kind: "operator" as const,
  name: "wake fixture", metadata: {}, status: "running" as const, createdAt: "", updatedAt: "" };
const attempt = { id: "attempt", unitId: unit.id, runId: "fixture-run", attempt: 1,
  inputs: [], outputs: [], status: "running" as const, createdAt: "", updatedAt: "" };
const scope = perceptionScope(unit, attempt)!;
const surfaceId = "controlled-output";
const sessionId = "isolated-harness";
const grant: PerceptionRuntimeGrant = {
  authorityEpoch: 1, taskRevision: 1, sourceGeneration: "fixture-1", controlDomain: "offline",
  isolationDomain: "sandbox", sharingPolicy: "private",
  permissions: { observe: true, continuous: true, persist: true, input: false, execute: false,
    pixels: false, experience: false, annotate: false },
  budget: { maxNewTokensPerDecision: 2048, maxVisualTokensPerMinute: 0, maxImagesPerDecision: 0,
    maxImagesPerMinute: 0, maxCaptureRate: 4, maxInferenceRate: 4, maxGpuMemoryBytes: 0,
    maxRetainedEvidenceBytes: 4096, maxLeaseDurationMs: tenMinutes + 120_000, maxTaskCost: 1 },
};

function check(value: unknown, reason: string): asserts value {
  if (!value) throw new Error(reason);
}
const stamp = () => ({ wallMs: Date.now(), monotonicMs: performance.now() });
type Stamp = ReturnType<typeof stamp>;

/**
 * Run against a fresh on-disk event store and real timers. The controlled
 * source sees a file written by a one-shot timer. It cannot invoke the
 * Harness or scheduler. Only waitForWake can start the second turn.
 */
export async function runPerceptionWakeAcceptance(directory: string, mode: "smoke" | "ten-minute" = "ten-minute") {
  const durationMs = mode === "smoke" ? 1200 : tenMinutes;
  const root = resolve(directory);
  mkdirSync(dirname(root), { recursive: true });
  mkdirSync(root); // Refuse to overwrite earlier evidence or reuse another run's database.
  const sqlite = join(root, "events.sqlite"), artifact = join(root, "fixture-output.txt");
  const timeline = join(root, "timeline.jsonl");
  const mark = (stage: string, detail: object = {}) => {
    const at = stamp();
    appendFileSync(timeline, JSON.stringify({ stage, ...at, ...detail }) + "\n");
    return at;
  };
  const files = ["tools/verify-perception-wake.ts", ...["perception-runtime", "perception-wake", "operator-perception",
    "perception-events", "perception-harness", "perception-watch", "perception-scheduler", "perception-clock", "perception-budget", "perception-trace-adapter"].map(name => "backend/src/" + name + ".ts")];
  const fileDigest = (file: string) => digestBytes(readFileSync(resolve(import.meta.dir, "..", file)));
  const sources = Object.fromEntries(files.map(file => [file, fileDigest(file)]));
  const first = mark("start", { mode, durationMs, bun: Bun.version, pid: process.pid, sources });
  const invocations: Stamp[] = [];
  let registered = false;
  let waitCleared = false;
  let event: PerceptionEvent | undefined;
  let committed: Stamp | undefined;
  const samples: Stamp[] = [];
  let idle: Stamp | undefined, produced: Stamp | undefined, verified: Stamp | undefined, resumed: Stamp | undefined;
  let wakeCount = 0, delivered = 0, acknowledgedThrough = 0;
  let idleHarnessCalls = 0, maxSampleGapMs = 0;
  const db = new ManagedDatabase(sqlite);
  const witness = new ManagedDatabase(sqlite, { readonly: true });
  const events = new PerceptionEventService(new class extends SyncPerceptionEventStore {
    override append(...args: Parameters<SyncPerceptionEventStore["append"]>) {
      const saved = super.append(...args);
      const row = witness.query("SELECT payload_json FROM perception_events WHERE event_id=?").get(saved.eventId);
      check(row, "Wake event is not visible on an independent connection");
      event = JSON.parse(row.payload_json) as PerceptionEvent;
      committed = mark("committed-event", { event });
      return saved;
    }
  }(db));
  const guard = new AbortController();
  const expected = "offline controlled output\n";
  const active = async () => !guard.signal.aborted;
  const runtime = new PerceptionRuntime({
    events, wake: new PerceptionWakeScheduler(db, events), authorize: async () => grant,
    host: { async open() {
      return {
        async observe(_args, control) {
          const frame = samples.length + 1;
          if (frame === 1) {
            const row = witness.query("SELECT binding_json,created_at FROM perception_wake_waits").get();
            const binding = row && JSON.parse(row.binding_json);
            registered = binding?.sessionId === sessionId && binding.leaseId === control.leaseId;
            mark("wait-persisted", { registered, sessionId, leaseId: control.leaseId, createdAt: row?.created_at });
          }
          const completed = existsSync(artifact);
          const artifactVerified = completed && readFileSync(artifact, "utf8") === expected;
          const at = mark("watch-sample", { frame, completed, artifactVerified });
          const last = samples.at(-1) ?? idle;
          if (last) maxSampleGapMs = Math.max(maxSampleGapMs, at.monotonicMs - last.monotonicMs);
          samples.push(at);
          if (artifactVerified) verified = at;
          return { status: "ok", snapshot: {
            frameId: "f" + frame, observationSeq: frame, captureSequence: frame,
            sourceGeneration: grant.sourceGeneration, structureRevision: completed ? 2 : 1,
            freshness: { structureAgeMs: 0 }, value: {
              page: { frame, objects: [] },
              scope: { scopeId: "fixture", surfaceId, agentId: unit.id, taskId: attempt.id, leaseId: control.leaseId },
              decision: { taskRevision: control.taskRevision, authorityEpoch: control.authorityEpoch,
                eventCursor: control.eventCursor, surfaceGeneration: grant.sourceGeneration },
              watch: { completed, artifactVerified, evidenceRefs: completed ? ["fixture-output"] : [] },
            },
          } };
        },
        async execute() { throw new Error("Input forbidden"); },
        async recover() { throw new Error("Recovery forbidden"); },
        async close() {},
      };
    } },
  });
  const call = (op: string, args: Record<string, unknown>) => runtime.invoke(scope, { surfaceId, op, ...args }, active);
  let finish: ReturnType<typeof setTimeout> | undefined;
  let deadline: ReturnType<typeof setTimeout> | undefined;
  let failure: string | undefined;
  try {
    let leaseId: string | undefined;
    const task = {};
    let failTimer!: (error: unknown) => void;
    const timeout = new Promise<never>((_, reject) => {
      failTimer = reject;
      deadline = setTimeout(() => reject(new Error("Wake timed out")), durationMs + 40_000);
    });
    const operator = drivePerceptionTurns(runtime, unit, attempt, task, { signal: guard.signal, active }, async resume => {
      const session = perceptionSession(task, resume?.sessionId);
      const turn = resume ? "resume" : "register";
      await withPerceptionTurn(runtime, unit, attempt, async flags => {
        const at = mark("harness-enter", { turn, sessionId, flags });
        invocations.push(at);
        if (idle && !verified) idleHarnessCalls++;
        session.observe(sessionId);
        if (!resume) {
          check(invocations.length === 1, "Unexpected new session");
          const start = await call("start", { mode: "watch", purpose: "test-export", durationMs: durationMs + 60_000 });
          check(typeof start.leaseId === "string", "Missing watch lease");
          leaseId = start.leaseId;
          const result = await call("watch", { leaseId, waitForWake: true,
            watch: { timeoutMs: durationMs + 30_000, notify: ["VERIFIED", "FAILED", "TIMEOUT"] } });
          check(result.status === "active", "Watch not active");
          mark("watch-registered", { leaseId });
          return;
        }
        resumed = at;
        const pending = flags?.pending;
        const notice = resume.wake;
        check(idle && leaseId && resume.sessionId === sessionId, "Resumed wrong session");
        wakeCount++;
        mark("wake-received", { notice });
        check(notice.leaseId === leaseId && notice.eventTypes.includes("VERIFIED"), "Unexpected wake");
        check(registered && produced && verified, "Missing witness for durable registration or completion");
        check(produced.wallMs - idle.wallMs >= durationMs && produced.monotonicMs - idle.monotonicMs >= durationMs,
          "The fixture finished too early");
        const saved = event;
        check(saved && committed && committed.monotonicMs <= at.monotonicMs, "Missing committed event before resuming");
        check(saved.type === "VERIFIED" && saved.requiresAck && saved.priority === "P2" &&
          saved.evidenceRefs.includes("fixture-output") && saved.sequence === notice.through, "Invalid completion event");
        check(pending, "No pending event on resumed turn");
        const page = await call("events", { leaseId });
        const batch = page.events as PerceptionEvent[];
        check(!page.gap && batch.length === 1 && batch[0].eventId === saved.eventId, "Unexpected event delivery");
        delivered += batch.length;
        const ack = await call("ack", { leaseId, through: saved.sequence });
        check(ack.acknowledgedThrough === saved.sequence && !ack.blocked, "Completion not acknowledged");
        acknowledgedThrough = saved.sequence;
        const sub = witness.query("SELECT acknowledged_through FROM perception_event_subscriptions WHERE subscription_id=?")
          .get(saved.subscriptionId);
        check(sub?.acknowledged_through === saved.sequence, "Event acknowledgement not committed");
        waitCleared = !witness.query("SELECT 1 FROM perception_wake_waits WHERE subscription_id=?").get(saved.subscriptionId);
        check(waitCleared, "Acknowledged wait is still eligible for restart");
        writeFileSync(join(root, "continued.json"), JSON.stringify({ sessionId, eventId: saved.eventId, acknowledgedThrough }),
          { flag: "wx" });
        mark("continued", { eventId: saved.eventId, acknowledgedThrough, waitCleared });
      });
      const exit = mark("harness-exit", { sessionId, turn });
      if (!resume) {
        idle = exit;
        finish = setTimeout(() => {
          try {
            writeFileSync(artifact, expected, { flag: "wx" });
            produced = mark("fixture-complete");
          } catch (error) { failTimer(error); }
        }, durationMs + (mode === "smoke" ? 10 : 1000));
      }
      return { sessionId: session.confirmed() };
    });
    await Promise.race([operator, timeout]);
    check(invocations.length === 2 && !idleHarnessCalls && wakeCount === 1 && delivered === 1,
      "Unexpected idle dispatch, duplicate wake or duplicate delivery");
    check(samples.length > 1 && maxSampleGapMs < 15_000, "Watch was not continuously observing");
    check(idle && resumed && resumed.wallMs - idle.wallMs >= durationMs &&
      resumed.monotonicMs - idle.monotonicMs >= durationMs, "Insufficient real idle time");
  } catch (error) {
    failure = error instanceof Error ? error.message : String(error);
    mark("failed", { failure });
  } finally {
    clearTimeout(finish);
    clearTimeout(deadline);
    guard.abort();
    runtime.close();
    witness.close();
    db.close();
  }
  const last = mark("end");
  const report = {
    schema: "mao.perception-wake-acceptance/1", mode, durationMs, passed: !failure,
    tenMinuteAcceptance: mode === "ten-minute" && !failure, failure: failure ?? null,
    source: "controlled-file", harness: "isolated-stub", storage: "sqlite", registered, waitCleared,
    sources, changedDuringRun: files.filter(file => fileDigest(file) !== sources[file]),
    timing: { first, idle, produced, verified, committed, resumed, last,
      idleWallMs: idle && resumed ? resumed.wallMs - idle.wallMs : null,
      idleMonotonicMs: idle && resumed ? resumed.monotonicMs - idle.monotonicMs : null,
      maxSampleGapMs },
    counts: { samples: samples.length, harnessCalls: invocations.length, idleHarnessCalls,
      resumes: Math.max(0, invocations.length - 1), wakeCount, delivered, acknowledgedThrough },
    invocations, event: event ?? null,
    missing: ["real video export", "native MCU capture", "official Harness", "provider usage and cost", "process restart"],
  };
  writeFileSync(join(root, "report.json"), JSON.stringify(report, null, 2) + "\n", { flag: "wx" });
  return report;
}

if (import.meta.main) {
  check(Bun.argv.length === 3, "Usage: bun --no-env-file tools/verify-perception-wake.ts <new-report-directory>");
  const report = await runPerceptionWakeAcceptance(Bun.argv[2]);
  console.log(JSON.stringify(report));
  if (!report.tenMinuteAcceptance) process.exitCode = 1;
}
