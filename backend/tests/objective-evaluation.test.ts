import { expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { AsyncBusinessStore } from "../src/async-db";
import { AsyncBusinessKernel } from "../src/async-kernel";
import { canonicalBytes, canonicalJson, digestBytes, FakeClock } from "../src/legacy/foundation";
import { LocalProvider } from "../src/legacy/sandbox";
import { ObjectiveContractAuthority } from "../src/objective-authority";
import { ObjectiveDiscovery } from "../src/objective-discovery";
import { ObjectiveTaskDispatchStore } from "../src/objective-dispatch";
import { OfflineObjectiveCloseout, type ObjectiveCloseoutRequest } from "../src/objective-closeout";
import { ObjectiveBudgetLedger } from "../src/objective-budget";
import { evaluateObjectiveContract } from "../src/objective-evaluation";
import { ObjectiveGrantStore } from "../src/objective-grants";
import { LocalBlobProvider } from "../src/providers";
import { AsyncProviderStateDatabase } from "../src/state-database";
import { BunSqliteStateProvider } from "../src/storage-bun-sql";

type Fixture = {
  db: AsyncProviderStateDatabase;
  clock: FakeClock;
  runId: string;
  jobId: string;
  cycleId: string;
  objectiveId: string;
  epoch: string;
  prepareCloseout: (selectEvidence: (request: ObjectiveCloseoutRequest) => Promise<unknown>) => Promise<OfflineObjectiveCloseout>;
  snapshot: Awaited<ReturnType<AsyncBusinessKernel["snapshots"]["capture"]>>;
  evaluate: (evidence?: unknown) => ReturnType<typeof evaluateObjectiveContract>;
};

async function withExecutedJob(assertion: string, check: (fixture: Fixture) => Promise<void>, processFails = false) {
  const root = mkdtempSync(join(tmpdir(), "mao-objective-evaluation-"));
  const registry = join(root, "registry");
  const at = "2026-11-25T12:00:00.000Z";
  const clock = new FakeClock(new Date(at));
  const db = AsyncProviderStateDatabase.from(new BunSqliteStateProvider({ dsn: "sqlite://:memory:" }));
  const blob = new LocalBlobProvider(join(root, "cas"));
  const store = new AsyncBusinessStore(db, { clock });
  let kernel: AsyncBusinessKernel | undefined;
  try {
    cpSync("tests/fixtures/registry-m2", registry, { recursive: true });
    mkdirSync(join(registry, "agents"));
    writeFileSync(join(registry, "agents", "text-worker.yaml"), Bun.YAML.stringify({
      apiVersion: "mao/v1", kind: "Agent", metadata: { name: "text-worker", version: 1 },
      spec: { runtime: "fake-agent@1", charter: "Review notes", policy: "tool-default@1", lines: ["note-trigger@1"], budget: {} },
    }));
    const runtimePath = join(registry, "runtimes", "fake-agent.yaml");
    const runtime = Bun.YAML.parse(await Bun.file(runtimePath).text()) as { spec: { invoke: { argv: string[]; resume?: string[] } } };
    runtime.spec.invoke.resume = [...runtime.spec.invoke.argv, "--resume", "{{ session.id }}"];
    writeFileSync(runtimePath, Bun.YAML.stringify(runtime));

    await store.init();
    const provider = new LocalProvider({
      "count-text": [Bun.argv[0], resolve("tests/fakes/tools/count_text.ts")],
      "upper-text": [Bun.argv[0], resolve(processFails ? "tests/fakes/tools/exit_three.ts" : "tests/fakes/tools/upper_text.ts")],
    });
    kernel = await AsyncBusinessKernel.open({ store, root, blob, provider });
    const snapshot = await kernel.snapshots.capture(registry);
    const line = "Line:note-trigger@1";
    await ObjectiveDiscovery.open(root, db, blob, clock);
    await db.exec('CREATE TABLE epoch_pointers (name VARCHAR(64) PRIMARY KEY, "commit" VARCHAR(128) NOT NULL)');
    await db.query('INSERT INTO epoch_pointers (name,"commit") VALUES (?,?)').run("active", snapshot.epoch);
    const authority = await ObjectiveContractAuthority.open(db, clock);
    const contract = await authority.register({
      key: "evaluation/contract", kind: "contract", summary: "Check the text result", scope: { subject: "factory" },
      data: { cases: [{ name: "uppercase", kind: "job", subject: "station:upper@1", tags: ["normal"], uses_target: true, assert: assertion }] },
    }, "human:fixture");
    await authority.authorize(contract.id, snapshot, "human:fixture");
    const objective = await authority.registerObjective({
      key: "evaluation/objective", kind: "objective", summary: "Evaluate text", scope: { subject: "factory" },
      requires: [contract.id], data: { contract: contract.id, intent: "Evaluate text", observation_scope: "Authorized Runs" },
    }, "human:fixture");
    const grants = await ObjectiveGrantStore.open(db, clock);
    const grant = await grants.authorize(objective.id, { agents: ["text-worker"], lines: [line], every_s: 300, max_cycle_s: 3600,
      expires_at: "2026-11-25T13:00:00.000Z", total_usd: 2, daily_usd: 2 }, snapshot, "human:fixture");
    const file = join(root, "source.txt");
    await Bun.write(file, "quiet\n");
    const input = await kernel.warehouse.add({ type: "note.text@1.0", files: { "note.txt": file } });
    await kernel.warehouse.sealMany([[input.id, { chars: 6, lines: 1, has_lower: true }]], null, digestBytes(new TextEncoder().encode("test input")));
    const cycleId = "evaluation-cycle";
    const task = { id: "task-1", candidate: "c1", agent: "text-worker", line, inputs: { note: input.id } };
    const plan = { kind: "objective_plan", data: { cycle_id: cycleId, disposition: "work", tasks: [task], review_after_s: 600 } };
    const planAsset = "asset:" + digestBytes(canonicalBytes(plan));
    await db.query("INSERT INTO asset_records (id,document,by_actor,created_at) VALUES (?,?,?,?)")
      .run(planAsset, canonicalJson(plan), "foreman", at);
    await db.query("INSERT INTO objective_cycles (id,objective_id,number,state,plan_asset,checks,evidence,watermark,context,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)")
      .run(cycleId, grant.id, 1, "executing", planAsset, "[]", "{}", 0, canonicalJson({ epoch: snapshot.epoch }), at);
    await db.query("UPDATE objectives SET active_cycle=? WHERE id=?").run(cycleId, grant.id);
    const dispatch = await ObjectiveTaskDispatchStore.open(db, clock);
    const assignment = await dispatch.stage(db, snapshot, { cycleId, objectiveId: grant.id, planAsset, grant: grant.grant }, task);
    const owner = (await dispatch.claim(snapshot, assignment.message_id, "operator-fixture", 60))!;
    const run = await dispatch.startRun(snapshot, owner, { line, inputs: task.inputs, requestKey: "execute-case" });
    await kernel.dispatchRun(run.id);
    for (let tick = 0; tick < 200; tick++) {
      if (["SUCCEEDED", "FAILED", "CANCELLED"].includes((await kernel.runs.get(run.id)).state)) break;
      await new Promise<void>((finish) => setTimeout(finish, 20));
    }
    expect((await kernel.runs.get(run.id)).state).toBe(processFails ? "FAILED" : "SUCCEEDED");
    const [node] = await kernel.runs.nodes(run.id);
    expect(node).toMatchObject({ state: processFails ? "FAILED" : "DONE", cacheHit: false });
    const jobId = node.jobId!;
    const evidence = { uppercase: { kind: "job", id: jobId } };
    const prepareCloseout: Fixture["prepareCloseout"] = async (selectEvidence) => {
      const budget = await ObjectiveBudgetLedger.open(db, clock);
      await budget.reserve(grant.id, "objective-closeout:" + cycleId, 0);
      await dispatch.settleRuns(4);
      return OfflineObjectiveCloseout.open({ store, selectEvidence: (_snapshot, request) => selectEvidence(request) });
    };
    await check({ db, clock, runId: run.id, jobId, cycleId, objectiveId: grant.id, epoch: snapshot.epoch, snapshot, prepareCloseout,
      evaluate: (input = evidence) => evaluateObjectiveContract(db, authority, snapshot, cycleId, input) });
  } finally {
    await kernel?.close();
    await store.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 60 });
  }
}

test("objective evaluation uses the bound job and its measured facts, and rejects stale, forged or cached evidence", async () => {
  await withExecutedJob('out.state == "ok" && out.inputs.note[0].facts.has_lower && !out.outputs.note[0].facts.has_lower && out.fresh', async (fixture) => {
    const { db, cycleId, epoch, jobId, runId, evaluate } = fixture;
    expect(await evaluate()).toEqual({
      passed: true,
      checks: [{ case: "uppercase", passed: true, reason: "passed" }],
      evidence: { uppercase: { kind: "job", id: jobId } },
    });
    await expect(evaluate({ uppercase: { kind: "job", id: jobId, passed: true } })).rejects.toMatchObject({
      code: "OBJECTIVE_EVIDENCE_INVALID", detail: { reason: "reference-invalid" },
    });
    await expect(evaluate({ uppercase: { kind: "job", id: "different-job" } })).rejects.toMatchObject({
      code: "OBJECTIVE_EVIDENCE_INVALID", detail: { reason: "job-origin-mismatch" },
    });
    await db.query("UPDATE run_nodes SET cache_hit=1 WHERE run_id=?").run(runId);
    await expect(evaluate()).rejects.toMatchObject({ code: "OBJECTIVE_EVIDENCE_INVALID", detail: { reason: "job-not-fresh-terminal" } });
    await db.query("UPDATE run_nodes SET cache_hit=0 WHERE run_id=?").run(runId);
    await db.query("UPDATE objective_cycles SET watermark=(SELECT MAX(seq) FROM events) WHERE id=?").run(cycleId);
    await expect(evaluate()).rejects.toMatchObject({ code: "OBJECTIVE_EVIDENCE_INVALID", detail: { reason: "execution-window" } });
    await db.query("UPDATE objective_cycles SET watermark=0 WHERE id=?").run(cycleId);
    await db.query('UPDATE epoch_pointers SET "commit"=? WHERE name=?').run("different-epoch", "active");
    await expect(evaluate()).rejects.toMatchObject({ code: "ASSET_CONTEXT_STALE" });
    await db.query('UPDATE epoch_pointers SET "commit"=? WHERE name=?').run(epoch, "active");
    await db.query("DELETE FROM seals WHERE job_id=?").run(jobId);
    await expect(evaluate()).rejects.toMatchObject({ code: "OBJECTIVE_EVIDENCE_INVALID", detail: { reason: "output-seal-missing" } });
    expect(await db.query("SELECT state FROM objective_cycles WHERE id=?").get(cycleId)).toEqual({ state: "executing" });
  });
});

test("objective evaluation returns a failed domain check when the job succeeded but its facts do not satisfy the contract", async () => {
  await withExecutedJob("out.outputs.note[0].facts.has_lower == true", async ({ evaluate }) => {
    expect(await evaluate()).toMatchObject({ passed: false, checks: [{ case: "uppercase", passed: false, reason: "assertion-false" }] });
  });
});

test("offline objective closeout reclaims an expired selector and closes the cycle and reservation together", async () => {
  await withExecutedJob("out.outputs.note[0].facts.has_lower == false", async ({ db, clock, cycleId, jobId, objectiveId, snapshot, prepareCloseout }) => {
    let release!: () => void;
    let started!: () => void;
    const selecting = new Promise<void>((resolve) => { started = resolve; });
    const finish = new Promise<void>((resolve) => { release = resolve; });
    const first = await prepareCloseout(async ({ candidates, cases }) => {
      started();
      expect(candidates).toMatchObject([{ id: jobId, subject: "station:upper@1" }]);
      expect(cases).toMatchObject([{ name: "uppercase" }]);
      await finish;
      return {};
    });
    let secondStarts = 0;
    const second = await prepareCloseout(async () => {
      secondStarts++;
      return { uppercase: { kind: "job", id: jobId } };
    });
    const active = first.tick(snapshot);
    await selecting;
    try {
      expect(await second.hasReady()).toBe(false);
      await second.tick(snapshot);
      expect(secondStarts).toBe(0);
      expect(await db.query("SELECT state FROM objective_cycles WHERE id=?").get(cycleId)).toEqual({ state: "executing" });
      clock.advance(611);
      expect(await second.hasReady()).toBe(true);
      await second.tick(snapshot);
      expect(secondStarts).toBe(1);
    } finally {
      release();
      await active;
      await Promise.all([first.close(), second.close()]);
    }
    const cycle = await db.query<{ state: string; evidence: string; checks: string; plan_asset: string }>(
      "SELECT state,evidence,checks,plan_asset FROM objective_cycles WHERE id=?",
    ).get(cycleId);
    expect(cycle?.state).toBe("completed");
    expect(JSON.parse(cycle!.evidence)).toEqual({ uppercase: { kind: "job", id: jobId } });
    expect(JSON.parse(cycle!.checks)).toEqual([{ case: "uppercase", passed: true, reason: "passed" }]);
    expect(await db.query("SELECT active_cycle,next_due_at FROM objectives WHERE id=?").get(objectiveId))
      .toEqual({ active_cycle: null, next_due_at: "2026-11-25T12:20:11.000Z" });
    expect(await db.query("SELECT kind FROM budget_entries WHERE operation_id=? AND kind='release'").get("objective-closeout:" + cycleId))
      .toEqual({ kind: "release" });
    expect(await db.query("SELECT kind FROM asset_edges WHERE asset_id=? AND ref_id=?").get(cycle?.plan_asset, jobId)).toEqual({ kind: "job" });
  });
});

test("offline closeout fails deterministically before starting a selector when a finished task failed", async () => {
  await withExecutedJob("out.outputs.note[0].facts.has_lower == false", async ({ db, cycleId, snapshot, prepareCloseout }) => {
    let calls = 0;
    const closeout = await prepareCloseout(async () => { calls++; });
    try {
      await db.query("UPDATE objective_dispatches SET state='failed' WHERE cycle_id=?").run(cycleId);
      expect(await closeout.hasReady()).toBe(true);
      await closeout.tick(snapshot);
      expect(calls).toBe(0);
      const row = await db.query<{ state: string; checks: string }>("SELECT state,checks FROM objective_cycles WHERE id=?").get(cycleId);
      expect(row?.state).toBe("failed");
      expect(JSON.parse(row!.checks)).toEqual([{ passed: false, reason: "objective-evidence-unavailable" }]);
    } finally { await closeout.close(); }
  });
});

test("offline objective closeout evaluates a real terminal script failure using only the final attempt", async () => {
  const assertion = 'out.state == "failed" && out.error.code == "OPERATOR_FAILED" && out.error.exit_code == 3 && out.attempt == 2 && out.inputs.note[0].facts.has_lower';
  await withExecutedJob(assertion, async ({ db, cycleId, jobId, snapshot, prepareCloseout, evaluate }) => {
    const evaluation = await evaluate();
    expect(evaluation).toMatchObject({ passed: true, checks: [{ case: "uppercase", reason: "passed" }] });
    const events = await db.query<{ id: string; data: string }>("SELECT id,data FROM job_events WHERE job_id=? AND kind='job.state'").all(jobId);
    const running = events.filter(({ data }) => JSON.parse(data).to === "RUNNING");
    const finalAttempt = running.find(({ data }) => JSON.parse(data).attempt === 2);
    expect(running.map(({ data }) => JSON.parse(data).attempt).sort()).toEqual([1, 2]);
    await db.query("UPDATE job_events SET kind=? WHERE id=?").run("fixture.hidden", finalAttempt?.id);
    await expect(evaluate()).rejects.toMatchObject({ code: "OBJECTIVE_EVIDENCE_INVALID", detail: { reason: "execution-window" } });
    await db.query("UPDATE job_events SET kind=? WHERE id=?").run("job.state", finalAttempt?.id);
    await expect(evaluate({ uppercase: { kind: "job", id: jobId, facts: {} } })).rejects.toMatchObject({ code: "OBJECTIVE_EVIDENCE_INVALID" });
    const closeout = await prepareCloseout(async ({ candidates }) => {
      expect(candidates).toMatchObject([{ id: jobId, state: "DEAD", subject: "station:upper@1" }]);
      return { uppercase: { kind: "job", id: jobId } };
    });
    try {
      await closeout.tick(snapshot);
      const cycle = await db.query<{ state: string; evidence: string }>("SELECT state,evidence FROM objective_cycles WHERE id=?").get(cycleId);
      expect(cycle?.state).toBe("completed");
      expect(JSON.parse(cycle!.evidence)).toEqual({ uppercase: { kind: "job", id: jobId } });
    } finally { await closeout.close(); }
  }, true);
});

test("invalid Foreman evidence preserves the executing cycle and has a bounded retry window", async () => {
  await withExecutedJob("out.state == \"ok\"", async ({ db, clock, cycleId, snapshot, prepareCloseout }) => {
    let starts = 0;
    const closeout = await prepareCloseout(async () => {
      starts++;
      return { uppercase: { kind: "job", id: "unrelated" } };
    });
    try {
      for (let attempt = 1; attempt <= 3; attempt++) {
        expect(await closeout.hasReady()).toBe(true);
        await closeout.tick(snapshot);
        expect(starts).toBe(attempt);
        expect(await closeout.hasReady()).toBe(false);
        expect(await db.query("SELECT state,checks,evidence,finished_at FROM objective_cycles WHERE id=?").get(cycleId))
          .toEqual({ state: "executing", checks: "[]", evidence: "{}", finished_at: null });
        clock.advance(611);
      }
      expect(await closeout.hasReady()).toBe(false);
      expect(await db.query("SELECT kind FROM budget_entries WHERE operation_id=? AND kind='release'").get("objective-closeout:" + cycleId)).toBeNull();
    } finally { await closeout.close(); }
  });
});
