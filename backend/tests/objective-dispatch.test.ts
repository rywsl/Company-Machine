import { expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AsyncBusinessStore } from "../src/async-db";
import { AsyncLineRunner } from "../src/legacy/async-line-runner";
import { AsyncJobRepository } from "../src/legacy/async-repositories";
import { AsyncRunRepository } from "../src/legacy/async-runs";
import { AsyncWarehouse } from "../src/legacy/async-warehouse";
import { canonicalBytes, canonicalJson, digestBytes, FakeClock, RandomIds } from "../src/legacy/foundation";
import { loadSnapshot } from "../src/legacy/snapshot";
import { ObjectiveContractAuthority } from "../src/objective-authority";
import { ObjectiveBudgetLedger } from "../src/objective-budget";
import { ObjectiveDiscovery } from "../src/objective-discovery";
import { ObjectiveTaskDispatchStore } from "../src/objective-dispatch";
import { ObjectiveGrantStore } from "../src/objective-grants";
import { LocalBlobProvider } from "../src/providers";
import { AsyncProviderStateDatabase } from "../src/state-database";
import { BunSqliteStateProvider } from "../src/storage-bun-sql";

test("objective task assignment pins the Registry Agent and fences two independent claimants", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-objective-dispatch-"));
  const registry = join(root, "registry");
  const dsn = "sqlite://" + join(root, "state.db");
  const db = AsyncProviderStateDatabase.from(new BunSqliteStateProvider({ dsn }));
  const replica = AsyncProviderStateDatabase.from(new BunSqliteStateProvider({ dsn }));
  const at = "2026-11-25T12:00:00.000Z";
  const clock = new FakeClock(new Date(at));
  const line = "Line:objective-upper@1";
  try {
    cpSync("tests/fixtures/registry-m2", registry, { recursive: true });
    mkdirSync(join(registry, "agents"));
    writeFileSync(join(registry, "lines", "objective-upper.yaml"), Bun.YAML.stringify({
      apiVersion: "mao/v1", kind: "Line", metadata: { name: "objective-upper", version: 1 },
      spec: { interface: { inputs: { note: { type: "note.text@1", requires: ["non_empty"] } } },
        budget: { cap_usd: 0.25 }, steps: { upper: { station: "upper@1", in: { note: "$inputs.note" } } }, keep: ["upper.note"] },
    }));
    for (const [name, runtime, lines] of [
      ["text-worker", "fake-agent@1", ["objective-upper@1"]],
      ["script-worker", "script@1", ["objective-upper@1"]],
      ["other-worker", "fake-agent@1", []],
    ] as const) {
      writeFileSync(join(registry, "agents", name + ".yaml"), Bun.YAML.stringify({
        apiVersion: "mao/v1", kind: "Agent", metadata: { name, version: 1 },
        spec: { runtime, charter: "Review notes", policy: "tool-default@1", lines, budget: {} },
      }));
    }
    const runtimePath = join(registry, "runtimes", "fake-agent.yaml");
    const runtime = Bun.YAML.parse(await Bun.file(runtimePath).text()) as { spec: { invoke: { argv: string[]; resume?: string[] } } };
    runtime.spec.invoke.resume = [...runtime.spec.invoke.argv, "--resume", "{{ session.id }}"];
    writeFileSync(runtimePath, Bun.YAML.stringify(runtime));
    const snapshot = await loadSnapshot(registry);
    const store = new AsyncBusinessStore(db, { clock });
    await store.init();
    writeFileSync(join(root, "factory.json"), JSON.stringify({ continuity: { enabled: true }, assets: { environment: { domain: "text" } },
      foreman: { mode: "resident" } }));
    const discovery = await ObjectiveDiscovery.open(root, db, new LocalBlobProvider(join(root, "cas")), clock);
    await db.exec('CREATE TABLE epoch_pointers (name VARCHAR(64) PRIMARY KEY, "commit" VARCHAR(128) NOT NULL)');
    await db.query('INSERT INTO epoch_pointers (name,"commit") VALUES (?,?)').run("active", snapshot.epoch);
    const authority = await ObjectiveContractAuthority.open(db, clock);
    const contract = await authority.register({
      key: "review/text", kind: "contract", summary: "Check the text result", scope: { subject: "factory" },
      data: { cases: [{ name: "text", kind: "job", subject: "station:upper@1", tags: ["normal"], uses_target: true,
        assert: "out.outputs.note[0].facts.has_lower == false" }] },
    }, "human:fixture");
    await authority.authorize(contract.id, snapshot, "human:fixture");
    const objective = await authority.registerObjective({
      key: "review/objective", kind: "objective", summary: "Review text", scope: { subject: "factory" },
      requires: [contract.id], data: { contract: contract.id, intent: "Review text", observation_scope: "Authorized Runs" },
    }, "human:fixture");
    const grants = await ObjectiveGrantStore.open(db, clock);
    const grant = await grants.authorize(objective.id, {
      agents: ["text-worker", "script-worker", "other-worker"], lines: [line], every_s: 300, max_cycle_s: 3600,
      expires_at: "2026-11-25T13:00:00.000Z", total_usd: 1, daily_usd: 1,
    }, snapshot, "human:fixture");
    const warehouse = await AsyncWarehouse.open(root, db, clock);
    const bean = await warehouse.add({ type: "note.text@1.0", files: { "note.txt": join(registry, "fixtures", "note", "ok.txt") } });
    await warehouse.sealMany([[bean.id, { chars: 12 }]], null, bean.id);
    const cycleId = "cycle-1";
    const task = { id: "task-1", candidate: "c1", agent: "text-worker", line, inputs: { note: bean.id } };
    // Freeze the admitted plan as a fixture. This test starts at the dispatch boundary.
    const plan = { kind: "objective_plan", data: { cycle_id: cycleId, disposition: "work", review_after_s: 600, tasks: [task,
      { ...task, id: "pending-task" }, { ...task, id: "cancel-task" },
      { ...task, id: "tool-only", agent: "script-worker" }, { ...task, id: "no-line", agent: "other-worker" }] } };
    const planAsset = "asset:" + digestBytes(canonicalBytes(plan));
    await db.query("INSERT INTO asset_records (id,document,by_actor,created_at) VALUES (?,?,?,?)").run(planAsset, canonicalJson(plan), "foreman", at);
    await db.query("INSERT INTO objective_cycles (id,objective_id,number,state,plan_asset,checks,evidence,watermark,context,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)")
      .run(cycleId, grant.id, 1, "executing", planAsset, "[]", "{}", 0, canonicalJson({ epoch: snapshot.epoch }), at);
    await db.query("UPDATE objectives SET active_cycle=? WHERE id=?").run(cycleId, grant.id);
    const { envelope } = await store.enqueueForemanTalk({ body: "Dispatch", role: "system", metadata: {} });
    await db.query("INSERT INTO objective_cycle_inboxes (cycle_id,inbox_id,objective_id,prepared_at) VALUES (?,?,?,?)").run(cycleId, envelope.id, grant.id, at);
    const foreman = { cycleId, inboxId: envelope.id, claimToken: "fixture-claim" };
    await store.claimForemanMessage(envelope.id, foreman.claimToken);
    const dispatches = await ObjectiveTaskDispatchStore.open(db, clock);
    const second = await ObjectiveTaskDispatchStore.open(replica, clock);
    const budget = await ObjectiveBudgetLedger.open(db, clock);
    await budget.reserve(grant.id, "objective-closeout:" + cycleId, 0);
    const ids = new RandomIds();
    const runs = await AsyncRunRepository.open(db, clock, ids);
    const jobs = await AsyncJobRepository.open(db, clock, ids);
    await expect(dispatches.dispatch(snapshot, { ...foreman, claimToken: "stale" }, task.id))
      .rejects.toMatchObject({ detail: { reason: "foreman-claim-lost" } });
    await expect(dispatches.dispatch(snapshot, foreman, "tool-only"))
      .rejects.toMatchObject({ detail: { reason: "worker-runtime-unavailable" } });
    await expect(dispatches.dispatch(snapshot, foreman, "no-line"))
      .rejects.toMatchObject({ detail: { reason: "worker-line-not-authorized" } });
    const [assigned, replay] = await Promise.all([
      dispatches.dispatch(snapshot, foreman, task.id),
      second.dispatch(snapshot, foreman, task.id),
    ]);
    expect(assigned).toMatchObject({ cycle_id: cycleId, task_id: task.id, plan_asset: planAsset, task,
      worker: { agent_key: "Agent:text-worker@1", runtime_key: "OperatorRuntime:fake-agent@1" } });
    expect(replay).toEqual(assigned);
    expect(await second.listReady(10)).toEqual([assigned.message_id]);
    await db.exec("CREATE TABLE objective_restore_state(singleton INTEGER PRIMARY KEY,restore_generation INTEGER,accepted_at TEXT,accepted_by TEXT)");
    await db.query("INSERT INTO objective_restore_state VALUES(1,4,NULL,NULL)").run();
    expect(await second.listReady(10)).toEqual([]);
    await expect(second.claim(snapshot, assigned.message_id, "before-acceptance", 60)).rejects.toMatchObject({
      code: "OBJECTIVE_STATE_INVALID", detail: { reason: "restore_needs_acceptance", restore_generation: 4 },
    });
    await grants.acceptRestore(4, "human:fixture");
    expect(await second.listReady(10)).toEqual([assigned.message_id]);
    const contenders = await Promise.all([
      dispatches.claim(snapshot, assigned.message_id, "first", 60),
      second.claim(snapshot, assigned.message_id, "second", 60),
    ]);
    const claims = contenders.filter((claim) => claim !== undefined);
    expect(claims).toHaveLength(1);
    const claimant = claims[0]!;
    expect(claimant.generation).toBe(1);
    expect(await second.claim(snapshot, assigned.message_id, "second", 60)).toBeUndefined();
    clock.advance(60);
    const replacement = (await second.claim(snapshot, assigned.message_id, "replacement", 60))!;
    expect(replacement.generation).toBe(2);
    await expect(dispatches.withClaim(snapshot, claimant, async () => "stale")).rejects.toMatchObject({ code: "LEASE_LOST" });
    expect(await second.withClaim(snapshot, replacement, async (_db, assignment) => assignment)).toEqual(assigned);
    const request = { line, inputs: task.inputs, requestKey: "worker-request" };
    await expect(second.startRun(snapshot, replacement, { ...request, inputs: { note: "different" } }))
      .rejects.toMatchObject({ detail: { reason: "run-request-input-mismatch" } });
    expect(await grants.get(grant.id)).toMatchObject({ reserved_usd: 0 });
    await db.query("UPDATE beans SET expired_at=? WHERE id=?").run(at, bean.id);
    await expect(second.startRun(snapshot, replacement, request)).rejects.toMatchObject({ detail: { reason: "offline-run-input-unavailable" } });
    await db.query("UPDATE beans SET expired_at=NULL WHERE id=?").run(bean.id);
    const run = await second.startRun(snapshot, replacement, request);
    expect(run).toMatchObject({ state: "PENDING", epoch: snapshot.epoch, trigger: { on: "objective" }, useCache: false, budgetCapUsd: 0.25 });
    expect(await second.startRun(snapshot, replacement, { ...request, requestKey: "other-key", inputs: { note: [task.inputs.note] } })).toEqual(run);
    expect(await grants.get(grant.id)).toMatchObject({ reserved_usd: 0.25 });
    expect(await second.listReady(10)).toEqual([]);
    expect(await second.fail(snapshot, replacement)).toBe(false);
    const lineRunner = new AsyncLineRunner(runs, jobs, clock, ids);
    const submitted = await lineRunner.tick(run.id);
    expect(submitted).toHaveLength(1);
    expect(await db.query("SELECT objective_id,cycle_id,task_id,parent_kind,parent_id FROM execution_origins WHERE kind='job' AND execution_id=?").get(submitted[0]))
      .toEqual({ objective_id: grant.id, cycle_id: cycleId, task_id: task.id, parent_kind: "run", parent_id: run.id });
    await jobs.transition(submitted[0]!, "DEAD", { costUsd: 0 });
    await lineRunner.tick(run.id);
    expect((await runs.get(run.id)).state).toBe("FAILED");
    const event = await db.query<{ id: string; seq: number }>(
      "SELECT id,seq FROM events WHERE run_id=? AND kind='run.state' ORDER BY seq DESC LIMIT 1",
    ).get(run.id);
    await db.exec(`CREATE TRIGGER reject_task_result BEFORE INSERT ON objective_task_results
      BEGIN SELECT RAISE(ABORT, 'fixture rejection'); END`);
    await expect(dispatches.settleRuns(10)).rejects.toThrow();
    expect(await grants.get(grant.id)).toMatchObject({ reserved_usd: 0.25 });
    expect(await db.query("SELECT state FROM objective_dispatches WHERE message_id=?").get(assigned.message_id)).toEqual({ state: "claimed" });
    expect(await db.query("SELECT run_id FROM objective_task_results").all()).toEqual([]);
    await db.exec("DROP TRIGGER reject_task_result");
    await Promise.all([dispatches.settleRuns(10), second.settleRuns(10)]);
    expect(await grants.get(grant.id)).toMatchObject({ reserved_usd: 0, spent_usd: 0 });
    expect(await db.query("SELECT state FROM objective_dispatches WHERE message_id=?").get(assigned.message_id)).toEqual({ state: "done" });
    const taskResults = () => db.query(
      "SELECT objective_id,cycle_id,task_id,run_id,state,epoch,event_id,event_seq FROM objective_task_results",
    ).all();
    const receipt = { objective_id: grant.id, cycle_id: cycleId, task_id: task.id, run_id: run.id,
      state: "FAILED", epoch: snapshot.epoch, event_id: event?.id, event_seq: event?.seq };
    expect(await taskResults()).toEqual([receipt]);
    // A task settled by the older runtime can recover the same receipt.
    await db.query("DELETE FROM objective_task_results WHERE run_id=?").run(run.id);
    await Promise.all([second.settleRuns(10), dispatches.settleRuns(10)]);
    expect(await taskResults()).toEqual([receipt]);
    expect(await db.query("SELECT kind FROM budget_entries WHERE operation_id=? AND kind='settle'").all("objective-run:" + assigned.message_id))
      .toEqual([{ kind: "settle" }]);
    const cancellation = await dispatches.dispatch(snapshot, foreman, "cancel-task");
    const cancellationClaim = (await second.claim(snapshot, cancellation.message_id, "cancel-worker", 60))!;
    const cancelled = await second.startRun(snapshot, cancellationClaim, { ...request, requestKey: "cancel-request" });
    await runs.transition(cancelled.id, "CANCELLING");
    await runs.transition(cancelled.id, "CANCELLED");
    await Promise.all([second.settleRuns(10), dispatches.settleRuns(10)]);
    const cancelledReceipt = await db.query(
      "SELECT result.state,result.task_id,event.data FROM objective_task_results AS result JOIN events AS event ON event.id=result.event_id AND event.seq=result.event_seq WHERE result.run_id=?",
    ).get(cancelled.id);
    expect(cancelledReceipt).toMatchObject({ state: "CANCELLED", task_id: "cancel-task" });
    expect(JSON.parse(cancelledReceipt.data)).toMatchObject({ to: "CANCELLED" });
    expect(await taskResults()).toHaveLength(2);
    await db.query("UPDATE objective_cycles SET state='completed' WHERE id=?").run(cycleId);
    await expect(second.withClaim(snapshot, replacement, async () => "closed")).rejects.toMatchObject({ code: "OBJECTIVE_FORBIDDEN" });
    await db.query("UPDATE objective_cycles SET state='executing' WHERE id=?").run(cycleId);
    const pending = await dispatches.dispatch(snapshot, foreman, "pending-task");
    await grants.change(grant.id, "revoke", "human:fixture", "stop");
    await expect(second.claim(snapshot, assigned.message_id, "another", 60)).rejects.toMatchObject({ code: "OBJECTIVE_FORBIDDEN" });
    await discovery.collect();
    expect(await db.query("SELECT state FROM objective_dispatches WHERE message_id=?").get(pending.message_id)).toEqual({ state: "failed" });
    expect(await db.query("SELECT state,checks FROM objective_cycles WHERE id=?").get(cycleId))
      .toEqual({ state: "failed", checks: '[{"reason":"authorization_stopped"}]' });
    expect(await db.query("SELECT kind FROM budget_entries WHERE operation_id=? ORDER BY kind").all("objective-closeout:" + cycleId))
      .toEqual([{ kind: "release" }, { kind: "reserve" }]);
    expect(await grants.get(grant.id)).toMatchObject({ active_cycle: null, state: "revoked", next_due_at: "2026-11-25T12:11:00.000Z" });
  } finally {
    await Promise.all([db.close(), replica.close()]);
    rmSync(root, { recursive: true, force: true });
  }
});
