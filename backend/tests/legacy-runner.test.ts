import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Context, CounterIds, FakeClock, LocalProvider, Runner, loadSnapshot, Snapshot, terminalStates } from "../src/legacy";
import type { SandboxSpec } from "../runtime/podman";
import { AsyncProviderStateDatabase } from "../src/state-database";
import { BunSqliteStateProvider } from "../src/storage-bun-sql";
import { AsyncApprovalRepository } from "../src/legacy/async-approvals";
import { AsyncReceiptRepository } from "../src/legacy/async-receipts";
import { AsyncJobRepository } from "../src/legacy/async-repositories";
import { AsyncRunner } from "../src/legacy/async-runner";
import { AsyncWarehouse } from "../src/legacy/async-warehouse";
import { canonicalBytes, digestBytes } from "../src/legacy/foundation";
import { stationAttemptPath } from "../src/legacy/station-attempt";

const countText = [Bun.argv[0], join(import.meta.dir, "../../tests/fakes/tools/count_text.ts")];
const scriptCommand = (name: string) => [Bun.argv[0], join(import.meta.dir, "../../tests/fakes", name)];

test("Promise-only Runner gates and seals real output with lineage and fences a lost claim", { timeout: 60_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "async-legacy-runner-"));
  const db = AsyncProviderStateDatabase.from(new BunSqliteStateProvider({ dsn: "sqlite://:memory:" }));
  const clock = new FakeClock();
  const ids = new CounterIds();
  try {
    const snapshot = await loadSnapshot("tests/fixtures/registry-m1");
    const jobs = await AsyncJobRepository.open(db, clock, ids);
    const warehouse = await AsyncWarehouse.open(root, db, clock, ids);
    const approvals = await AsyncApprovalRepository.open(db, clock, ids);
    const receipts = await AsyncReceiptRepository.open(db, clock, ids);
    const provider = new LocalProvider({ "upper-text": scriptCommand("tools/upper_text.ts"), "count-text": countText });
    const runner = new AsyncRunner({ root, jobs, warehouse, approvals, receipts, provider });
    const path = join(root, "note.txt");
    await Bun.write(path, "hello\n");
    const input = await warehouse.add({ type: "note.text@1.0", files: { "note.txt": path } });
    const station = snapshot.key("Station", "upper@1");
    await expect(runner.checkInputs(snapshot, station, { note: input.id })).rejects.toMatchObject({ code: "INTAKE_REJECTED" });
    await warehouse.sealMany([[input.id, { chars: 5 }]], null, `sha256:${"a".repeat(64)}`);
    const job = await jobs.create({ station, epoch: snapshot.epoch, inputs: { note: [input.id] }, params: {} });
    await expect(runner.run(job.id, snapshot, undefined, async () => { throw new Error("owner lost"); })).rejects.toThrow("owner lost");
    expect((await jobs.get(job.id)).state).toBe("PENDING");
    const sealed = await runner.run(job.id, snapshot);
    expect(sealed.state).toBe("SEALED");
    const output = await warehouse.get(sealed.outputs.note[0]);
    expect(output.sealed).toBe(true);
    expect(await Bun.file(await warehouse.ensureLocal(output.payload[0].digest)).text()).toBe("HELLO\n");
    expect((await warehouse.lineage(output.id, "up")).beans).toEqual([input.id]);
  } finally {
    await db.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 75 });
  }
});

test("Promise-only Runner waits for a persisted proposal, verifies the Sink and suppresses repeat publication", { timeout: 60_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "async-legacy-sink-"));
  const db = AsyncProviderStateDatabase.from(new BunSqliteStateProvider({ dsn: "sqlite://:memory:" }));
  const clock = new FakeClock();
  const ids = new CounterIds();
  try {
    const snapshot = await loadSnapshot("tests/fixtures/registry-m2");
    const station = snapshot.key("Station", "publish-staged@1");
    snapshot.docs[station].spec.approval.propose = "foreman";
    const jobs = await AsyncJobRepository.open(db, clock, ids);
    const warehouse = await AsyncWarehouse.open(root, db, clock, ids);
    const approvals = await AsyncApprovalRepository.open(db, clock, ids);
    const receipts = await AsyncReceiptRepository.open(db, clock, ids);
    const provider = new LocalProvider(Object.fromEntries(["write-proposal", "publish-copy", "local-file-check"].map((name) =>
      [name, scriptCommand(`tools/${name.replaceAll("-", "_")}.ts`)])));
    const makeRunner = () => new AsyncRunner({ root, jobs, warehouse, approvals, receipts, provider });
    const source = join(root, "input.txt");
    const target = resolve(root, "published");
    await Bun.write(source, "hello\n");
    const input = await warehouse.add({ type: "note.text@1.0", files: { "note.txt": source } });
    await warehouse.sealMany([[input.id, { chars: 5, lines: 1, has_lower: true }]], null, `sha256:${"a".repeat(64)}`);
    const create = () => jobs.create({ station, epoch: snapshot.epoch, inputs: { note: [input.id] }, params: { dir: target } });
    const job = await create();
    expect((await makeRunner().run(job.id, snapshot)).state).toBe("AWAITING_APPROVAL");
    expect(await receipts.forJob(job.id)).toBeUndefined();
    const [proposal] = await approvals.list({ jobId: job.id, attempt: 1 });
    await approvals.decide(proposal.id, "approve", { by: "operator" });
    expect(await makeRunner().run(job.id, snapshot)).toMatchObject({ state: "SEALED", error: undefined });
    expect((await receipts.forJob(job.id))?.status).toBe("verified");
    expect(await Bun.file(join(target, "note.txt")).text()).toBe("hello\n");
    const duplicate = await create();
    expect((await makeRunner().run(duplicate.id, snapshot)).state).toBe("AWAITING_APPROVAL");
    const [repeat] = await approvals.list({ jobId: duplicate.id, attempt: 1 });
    await approvals.decide(repeat.id, "approve", { by: "operator" });
    expect((await makeRunner().run(duplicate.id, snapshot)).state).toBe("SEALED");
    expect(await receipts.list()).toHaveLength(1);
  } finally {
    await db.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 75 });
  }
});

test("Promise-only Runner persists and resets a pooled instance across work", { timeout: 60_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "async-legacy-pooled-"));
  const db = AsyncProviderStateDatabase.from(new BunSqliteStateProvider({ dsn: "sqlite://:memory:" }));
  const clock = new FakeClock();
  const ids = new CounterIds();
  const jobs = await AsyncJobRepository.open(db, clock, ids);
  const warehouse = await AsyncWarehouse.open(root, db, clock, ids);
  const approvals = await AsyncApprovalRepository.open(db, clock, ids);
  const receipts = await AsyncReceiptRepository.open(db, clock, ids);
  const marker = resolve(root, "resets.txt");
  const provider = new LocalProvider({
    "upper-text": scriptCommand("tools/upper_text.ts"),
    "count-text": countText,
    reset: [Bun.argv[0], "-e", `const path = ${JSON.stringify(marker)}; const previous = await Bun.file(path).text().catch(() => ""); await Bun.write(path, previous + "x");`],
  });
  const runner = new AsyncRunner({ root, jobs, warehouse, approvals, receipts, provider });
  try {
    const base = await loadSnapshot("tests/fixtures/registry-m1");
    const station = base.key("Station", "upper@1");
    const docs = structuredClone(base.docs);
    const machine = docs[base.key("Machine", base.spec(station).machine)].spec;
    machine.runtime.instance = "pooled";
    machine.runtime.reset = ["reset"];
    const snapshot = new Snapshot(base.root, base.epoch, docs, base.result);
    const path = join(root, "input.txt");
    await Bun.write(path, "hello\n");
    const input = await warehouse.add({ type: "note.text@1.0", files: { "note.txt": path } });
    await warehouse.sealMany([[input.id, { chars: 5 }]], null, `sha256:${"a".repeat(64)}`);
    for (const _ of [1, 2]) {
      const job = await jobs.create({ station, epoch: snapshot.epoch, inputs: { note: [input.id] }, params: {} });
      expect(await runner.run(job.id, snapshot)).toMatchObject({ state: "SEALED", error: undefined });
    }
    expect(await Bun.file(marker).text()).toBe("xx");
    expect(await db.query("SELECT mode,state,jobs_served FROM instances").all()).toEqual([{ mode: "pooled", state: "ready", jobs_served: 2 }]);
  } finally {
    await runner.close();
    await db.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 75 });
  }
});

test("Promise-only Runner preserves service operations through read failures, Gate retries and claim loss", { timeout: 60_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "async-legacy-service-"));
  const db = AsyncProviderStateDatabase.from(new BunSqliteStateProvider({ dsn: "sqlite://:memory:" }));
  const clock = new FakeClock();
  const ids = new CounterIds();
  const submissions: unknown[] = [];
  let polls = 0;
  let downloads = 0;
  let unavailable = false;
  let rejectDownload = false;
  const http = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: async (request) => {
    const path = new URL(request.url).pathname;
    if (path === "/openapi.json") return Response.json({ openapi: "3.0.3", paths: {} });
    if (path === "/submit") { submissions.push(await request.json()); return Response.json({ id: "task-1" }); }
    if (path === "/tasks/task-1") {
      if (++polls === 1 || unavailable) return new Response("temporarily unavailable", { status: 503 });
      return Response.json({ done: true, url: new URL("/artifact.txt", http.url).href });
    }
    if (path === "/artifact.txt") {
      if (++downloads === 1) return new Response("temporarily unavailable", { status: 503 });
      if (rejectDownload) {
        rejectDownload = false;
        return new Response("");
      }
      return new Response("hello\n");
    }
    return new Response("missing", { status: 404 });
  } });
  try {
    const base = await loadSnapshot("tests/fixtures/registry-m2");
    const station = base.key("Station", "service-source@1");
    const docs = structuredClone(base.docs);
    const machine = docs[base.key("Machine", base.spec(station).machine)].spec;
    machine.runtime.service = { name: "127.0.0.1", port: http.port };
    machine.operate = { long_task: { submit: "POST /submit", poll: "GET /tasks/{task_id}", task_id: "/id",
      done: "response.done == true", fetch: "[response.url]", poll_every: "1s" } };
    machine.recipes.pull.call = {};
    const snapshot = new Snapshot(base.root, base.epoch, docs, base.result);
    const jobs = await AsyncJobRepository.open(db, clock, ids);
    const warehouse = await AsyncWarehouse.open(root, db, clock, ids);
    const approvals = await AsyncApprovalRepository.open(db, clock, ids);
    const receipts = await AsyncReceiptRepository.open(db, clock, ids);
    const provider = new LocalProvider({ "count-text": countText });
    const runner = new AsyncRunner({ root, jobs, warehouse, approvals, receipts, provider });
    const job = await jobs.create({ station, epoch: snapshot.epoch, inputs: {}, params: {} });
    await jobs.transition(job.id, "PROVISIONING");
    await jobs.transition(job.id, "RUNNING");
    await jobs.appendEvent(job.id, "service.submit.started", { attempt: job.attempt });
    await fetch(new URL("/submit", http.url), { method: "POST", body: "{}" });
    await jobs.appendEvent(job.id, "service.submit", { attempt: job.attempt, task_id: "task-1" });
    expect(await runner.run(job.id, snapshot)).toMatchObject({ state: "SEALED", error: undefined });
    expect(submissions).toHaveLength(1);
    expect(polls).toBe(2);
    expect(downloads).toBe(2);
    unavailable = true;
    const second = await jobs.create({ station, epoch: snapshot.epoch, inputs: {}, params: {} });
    expect(await runner.run(second.id, snapshot)).toMatchObject({ state: "DEAD", error: { code: "SERVICE_FAILED" } });
    expect(submissions).toHaveLength(2);
    expect(polls).toBe(5);

    unavailable = false;
    rejectDownload = true;
    docs[station].spec.limits.retries.rejected = 1;
    const third = await jobs.create({ station, epoch: snapshot.epoch, inputs: {}, params: {} });
    expect(await runner.run(third.id, snapshot)).toMatchObject({ state: "SEALED", attempt: 2 });
    expect(await jobs.countTransitions(third.id, "REJECTED")).toBe(1);
    expect(submissions).toHaveLength(3);
    const journal = await db.query<{ request_digest: string; provider_digest: string; idempotency_key: string; outputs: string }>(
      "SELECT * FROM service_operations WHERE job_id=?",
    ).get(third.id);
    const { request_digest: requestDigest, provider_digest: providerDigest, outputs } = journal!;
    expect(journal).toMatchObject({
      operation_key: "execute", state: "completed", task_id: "task-1",
      idempotency_key: digestBytes(canonicalBytes([third.id, "execute"])),
    });
    expect(requestDigest).toMatch(/^sha256:[a-f0-9]{64}$/);
    expect(providerDigest).toMatch(/^sha256:[a-f0-9]{64}$/);
    expect(JSON.parse(outputs)).toEqual([{ path: "note/note.txt", digest: digestBytes(new TextEncoder().encode("hello\n")) }]);

    const interrupted = await jobs.create({ station, epoch: snapshot.epoch, inputs: {}, params: {} });
    await expect(runner.run(interrupted.id, snapshot, undefined, async () => {
      if (submissions.length > 3) throw new Error("owner lost after submit");
    })).rejects.toThrow("owner lost after submit");
    expect(await jobs.serviceOperationState(interrupted.id)).toBe("submitting");
    expect(await runner.run(interrupted.id, snapshot)).toMatchObject({ state: "DEAD", error: { code: "SERVICE_OUTCOME_UNKNOWN" } });
    expect(await db.query("SELECT state, task_id FROM service_operations WHERE job_id=?").get(interrupted.id))
      .toEqual({ state: "outcome_unknown", task_id: null });
    expect(submissions).toHaveLength(4);

    const legacy = await jobs.create({ station, epoch: snapshot.epoch, inputs: {}, params: {} });
    await jobs.transition(legacy.id, "PROVISIONING");
    await jobs.transition(legacy.id, "RUNNING");
    await jobs.appendEvent(legacy.id, "service.submit.started", { attempt: 1 });
    await jobs.transition(legacy.id, "FAILED");
    await jobs.transition(legacy.id, "PENDING");
    expect(await runner.run(legacy.id, snapshot)).toMatchObject({ state: "DEAD", error: { code: "SERVICE_OUTCOME_UNKNOWN" } });
    expect(submissions).toHaveLength(4);

    const changed = await jobs.create({ station, epoch: snapshot.epoch, inputs: {}, params: {} });
    await jobs.transition(changed.id, "PROVISIONING");
    await jobs.transition(changed.id, "RUNNING");
    await db.transaction((tx) => new AsyncJobRepository(tx, clock, ids).prepareServiceOperation(changed.id, requestDigest, providerDigest));
    machine.recipes.pull.call = { changed: true };
    expect(await runner.run(changed.id, snapshot)).toMatchObject({ state: "DEAD", error: { code: "SERVICE_OPERATION_CONFLICT" } });
    expect(submissions).toHaveLength(4);

    machine.recipes.pull.call = {};
    const gated = await jobs.create({ station, epoch: snapshot.epoch, inputs: {}, params: {} });
    await expect(runner.run(gated.id, snapshot, undefined, async (tx) => {
      if ((await new AsyncJobRepository(tx, clock, ids).get(gated.id)).state === "GATING") throw new Error("owner lost before seal");
    })).rejects.toThrow("owner lost before seal");
    expect(await jobs.get(gated.id)).toMatchObject({ state: "GATING", attempt: 1 });
    const out = join(stationAttemptPath(root, gated), "out");
    rmSync(out, { recursive: true, force: true });
    expect(await runner.run(gated.id, snapshot)).toMatchObject({ state: "SEALED", attempt: 1 });
    expect(await Bun.file(join(out, "note", "note.txt")).text()).toBe("hello\n");
    expect(submissions).toHaveLength(5);
  } finally {
    http.stop();
    await db.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 75 });
  }
});

describe("Bun M1 Runner boundary", () => {
  test("treats only SEALED and DEAD jobs as terminal", () => {
    expect(terminalStates).toEqual(new Set(["SEALED", "DEAD"]));
    expect(terminalStates.has("FAILED")).toBe(false);
    expect(terminalStates.has("REJECTED")).toBe(false);
  });

  test("rejects unsealed input before creating a job", async () => {
    const context = Context.open(join("tmp", `runner-unsealed-${randomUUID()}`));
    try {
      const snapshot = await loadSnapshot("tests/fixtures/registry-m1");
      const input = join(context.root, "note.txt");
      await Bun.write(input, "hello\n");
      const bean = await context.warehouse.add({ type: "note.text@1.0", files: { "note.txt": input } });
      const runner = new Runner(context, snapshot, new LocalProvider());
      try {
        runner.submit("upper@1", { note: bean.id }, {});
        throw new Error("Expected INTAKE_REJECTED");
      } catch (error) {
        expect(error).toMatchObject({ code: "INTAKE_REJECTED" });
      }
      expect(context.db.query("SELECT id FROM jobs").all()).toEqual([]);
    } finally { context.close(); rmSync(context.root, { recursive: true, force: true }); }
  });

  test("submits a checked job and seals a scripted output", { timeout: 60_000 }, async () => {
    const root = join("tmp", `legacy-runner-${Date.now()}`); mkdirSync(root, { recursive: true }); const context = Context.open(root, { clock: new FakeClock(), ids: new CounterIds() }); const snapshot = await loadSnapshot("tests/fixtures/registry-m1");
    try {
      const input = join(root, "input.txt"); await Bun.write(input, "hello\n"); const bean = await context.warehouse.add({ type: "note.text@1.0", meta: {}, files: { "note.txt": input } }); context.warehouse.sealMany([[bean.id, { chars: 5 }]], null, "sha256:" + "a".repeat(64));
      const provider = new LocalProvider({ "upper-text": [Bun.argv[0], join(import.meta.dir, "../../tests/fakes/tools/upper_text.ts")], "count-text": countText }); const runner = new Runner(context, snapshot, provider); const job = runner.submit("upper@1", { note: bean.id }, {}); const result = await runner.run(job.id);
      expect(result.state).toBe("SEALED"); expect(runner.adopt(job.id).state).toBe("SEALED"); expect((await runner.run(job.id)).state).toBe("SEALED"); expect(Object.keys(result.outputs)).toEqual(["note"]); expect(context.warehouse.list({ sealedOnly: true })).toHaveLength(2);
    } finally { context.close(); rmSync(root, { recursive: true, force: true }); }
  });

  test("resumes a script Operator after its capability signal and surfaces a broken mailbox promptly", { timeout: 15_000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), "legacy-runner-foreman-"));
    const context = Context.open(root, { clock: new FakeClock(), ids: new CounterIds() });
    let signaled = false;
    try {
      const snapshot = await loadSnapshot("tests/fixtures/registry-m1");
      const taskPath = join(root, "signal-task.json");
      await Bun.write(taskPath, JSON.stringify({ default: [
        { do: "ctl", args: ["ask", "--summary", "需要 Foreman 准备工具", "--kind", "resource_request"] },
        { do: "write", path: "/workspace/drafts/note.txt", text: "第一行\n第二行\n" },
        { do: "ctl", args: ["check", "note", "/workspace/drafts/note.txt"] },
      ] }));
      const input = await context.warehouse.add({ type: "agent.task@1.0", files: { "task.json": taskPath } });
      context.warehouse.sealMany([[input.id, { steps: 3 }]], null, "sha256:" + "a".repeat(64));
      const provider = new LocalProvider({
        "/opt/operator/bin/fake-agent": [Bun.argv[0], join(import.meta.dir, "../../tests/fakes/fake_agent.ts")],
        "count-text": countText,
      });
      const runner = new Runner(context, snapshot, provider, {
        onOperatorSignal: (_signal, resume) => {
          signaled = true;
          setTimeout(resume, 20);
        },
      });
      const finished = await runner.run(runner.submit("writer@1", { task: input.id }, { topic: "恢复" }).id);
      expect(signaled).toBe(true);
      expect(finished.state).toBe("SEALED");

      class BrokenMailboxProvider extends LocalProvider {
        async open(spec: SandboxSpec) {
          const ctl = spec.mounts.find(({ target }) => target === "/factory/ctl");
          if (ctl) {
            const responses = join(ctl.source, "responses");
            renameSync(responses, join(ctl.source, "responses-disabled"));
            await Bun.write(responses, "not a directory");
          }
          return super.open(spec);
        }
      }
      const broken = new Runner(context, snapshot, new BrokenMailboxProvider({
        "/opt/operator/bin/fake-agent": [Bun.argv[0], "-e", "await Bun.sleep(120_000)", "--"],
        "count-text": countText,
      }));
      const waiting = broken.submit("writer@1", { task: input.id }, { topic: "邮箱失败" });
      expect(await broken.run(waiting.id)).toMatchObject({ state: "DEAD", error: { code: "CTL_UNAVAILABLE" } });
    } finally {
      context.close();
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("materializes a single-element list under its indexed directory and executes once", { timeout: 60_000 }, async () => {
    const root = join("tmp", `legacy-runner-list-${Date.now()}`);
    const base = await loadSnapshot("tests/fixtures/registry-m1");
    const docs = structuredClone(base.docs);
    docs["Station:upper@1"].spec.inputs.note.type = "list<note.text@1>";
    const snapshot = new Snapshot(base.root, base.epoch, docs, base.result);
    const context = Context.open(root, { clock: new FakeClock(), ids: new CounterIds() });
    try {
      const input = join(root, "input.txt");
      await Bun.write(input, "hello");
      const bean = await context.warehouse.add({ type: "note.text@1.0", files: { "note.txt": input } });
      context.warehouse.sealMany([[bean.id, { chars: 5 }]], null, "sha256:" + "a".repeat(64));
      let executions = 0;
      class RecordingProvider extends LocalProvider {
        async open(spec: SandboxSpec) {
          if (spec.mounts.some((mount) => mount.target === "/bean")) return super.open(spec);
          expect(spec.command).toBeUndefined();
          const inputMount = spec.mounts.find((mount) => mount.target === "/factory/in")!;
          const outputMount = spec.mounts.find((mount) => mount.target === "/factory/out")!;
          return {
            name: spec.name,
            exec: async (_argv: string[], options: { env?: Record<string, string> }) => {
              executions += 1;
              expect(options.env?.FACTORY_IN).toBeUndefined();
              expect(await Bun.file(join(inputMount.source, "note", "0", "note.txt")).text()).toBe("hello");
              mkdirSync(join(outputMount.source, "note"), { recursive: true });
              await Bun.write(join(outputMount.source, "note", "note.txt"), "HELLO");
              return { exitCode: 0, timedOut: false, durationMs: 1 };
            },
            async close() {},
          };
        }
      }
      const runner = new Runner(context, snapshot, new RecordingProvider({ "count-text": countText }));
      const job = runner.submit("upper@1", { note: [bean.id] }, {});
      expect((await runner.run(job.id)).state).toBe("SEALED");
      expect(executions).toBe(1);
    } finally {
      context.close();
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("retries operation failures to the configured limit and retains both attempt logs", { timeout: 60_000 }, async () => {
    const root = join("tmp", `runner-failure-${randomUUID()}`);
    const context = Context.open(root, { clock: new FakeClock(), ids: new CounterIds() });
    try {
      const snapshot = await loadSnapshot("tests/fixtures/registry-m1");
      const path = join(root, "input.txt");
      await Bun.write(path, "#fail\n");
      const input = await context.warehouse.add({ type: "note.text@1.0", files: { "note.txt": path } });
      context.warehouse.sealMany([[input.id, { chars: 5, lines: 1, has_lower: true }]], null, "sha256:" + "a".repeat(64));
      const runner = new Runner(context, snapshot, new LocalProvider({ "upper-text": scriptCommand("tools/upper_text.ts") }));
      const finished = await runner.run(runner.submit("upper@1", { note: input.id }, {}).id);
      expect(finished).toMatchObject({ state: "DEAD", attempt: 2, outputs: {}, error: { code: "OPERATOR_FAILED" } });
      expect(runner.jobs.countTransitions(finished.id, "FAILED")).toBe(2);
      const terminal = context.db.query<{ destination: string }>("SELECT json_extract(data,'$.to') AS destination FROM job_events WHERE job_id=? AND kind='job.state' ORDER BY rowid DESC LIMIT 1").get(finished.id);
      expect(terminal?.destination).toBe("DEAD");
      for (const attempt of ["1", "2"]) expect(existsSync(join(root, "jobs", finished.id, attempt, "logs", "stderr"))).toBe(true);
    } finally {
      context.close();
      rmSync(root, { recursive: true, force: true, maxRetries: 3 });
    }
  });

  test("records gate rejection feedback and reaches DEAD without sealing any outputs", { timeout: 60_000 }, async () => {
    const context = Context.open(join("tmp", `runner-reject-${randomUUID()}`), { clock: new FakeClock(), ids: new CounterIds() });
    try {
      const snapshot = await loadSnapshot("tests/fixtures/registry-m1");
      const path = join(context.root, "note.txt");
      await Bun.write(path, "#keep-lower\nquiet\n");
      const input = await context.warehouse.add({ type: "note.text@1.0", files: { "note.txt": path } });
      context.warehouse.sealMany([[input.id, { chars: 16, lines: 2, has_lower: true }]], null, "sha256:" + "a".repeat(64));
      const runner = new Runner(context, snapshot, new LocalProvider({ "upper-text": scriptCommand("tools/upper_text.ts"), "count-text": countText }));
      const job = await runner.run(runner.submit("upper@1", { note: input.id }, {}).id);
      expect(job).toMatchObject({ state: "DEAD", attempt: 1, error: { code: "GATE_REJECTED" }, outputs: {} });
      expect(job.feedback).toContain("shouting");
      expect(runner.jobs.countTransitions(job.id, "REJECTED")).toBeGreaterThan(0);
    } finally { context.close(); rmSync(context.root, { recursive: true, force: true }); }
  });

  test("harvests official-shaped Harness outputs and stops over-budget jobs before sealing", { timeout: 90_000 }, async () => {
    const root = join("tmp", `runner-harvest-${randomUUID()}`);
    const context = Context.open(root, { clock: new FakeClock(), ids: new CounterIds() });
    try {
      const snapshot = await loadSnapshot("tests/fixtures/registry-m1");
      const runner = new Runner(context, snapshot, new LocalProvider({
        "/opt/operator/bin/fake-agent": scriptCommand("fake_agent.ts"), "count-text": countText,
      }));
      const path = join(root, "task.json");
      const runWithCost = async (cost: number) => {
        await Bun.write(path, JSON.stringify({ cost_usd: cost, default: [
          { do: "ctl", args: ["inputs", "--json"] },
          { do: "ctl", args: ["log", "running with the mounted client"] },
          { do: "ctl", args: ["approval", "request", "--kind", "cost", "--summary", "buy fixture", "--cost-usd", "0.1"] },
          { do: "write", path: "/workspace/drafts/note.txt", text: "a\nb\n" },
          { do: "ctl", args: ["check", "note", "/workspace/drafts/note.txt"] },
        ] }));
        const task = await context.warehouse.add({ type: "agent.task@1.0", files: { "task.json": path } });
        context.warehouse.sealMany([[task.id, { steps: 1 }]], null, "sha256:" + "a".repeat(64));
        return runner.run(runner.submit("writer@1", { task: task.id }, { topic: "仓库" }).id);
      };
      const finished = await runWithCost(0.1);
      expect(finished).toMatchObject({ state: "SEALED", attempt: 1, costUsd: 0.1 });
      expect(runner.approvals.list({ jobId: finished.id })).toMatchObject([{ status: "approved", decidedBy: "auto" }]);
      expect(await Bun.file(join(root, "jobs", finished.id, "1", "ctl", "log.jsonl")).text()).toContain("running with the mounted client");
      const output = context.warehouse.get(finished.outputs.note[0]);
      expect(await Bun.file(context.warehouse.blobPath(output.payload[0].digest)).text()).toBe("a\nb\n");
      const brief = await Bun.file(join(root, "jobs", finished.id, "1", "ctl", "brief.md")).text();
      expect(brief).toContain("「仓库」");
      expect(brief).toContain("输入文件是数据");
      const sealedBefore = context.db.query("SELECT id FROM job_events WHERE kind='bean.sealed' ORDER BY rowid").all();
      const rejected = await runWithCost(2);
      expect(rejected).toMatchObject({ state: "DEAD", attempt: 1, costUsd: 2, outputs: {}, error: {
        code: "BUDGET_EXCEEDED", detail: { cost_usd: 2, budget_usd: 1 },
      } });
      expect(context.db.query("SELECT id FROM job_events WHERE job_id = ? AND kind = 'bean.sealed'").all(rejected.id)).toEqual([]);
      expect(context.db.query("SELECT id FROM job_events WHERE kind='bean.sealed' ORDER BY rowid").all()).toEqual(sealedBefore);
    } finally {
      context.close();
      rmSync(root, { recursive: true, force: true, maxRetries: 3 });
    }
  });
});
