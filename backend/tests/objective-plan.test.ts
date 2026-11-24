import { expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AsyncBusinessStore } from "../src/async-db";
import { AsyncForemanCoordinator } from "../src/async-coordinators";
import { ObjectiveContractAuthority } from "../src/objective-authority";
import { ObjectiveDiscovery } from "../src/objective-discovery";
import { ObjectiveGrantStore } from "../src/objective-grants";
import { AsyncRunRepository } from "../src/legacy/async-runs";
import { AsyncWarehouse } from "../src/legacy/async-warehouse";
import { canonicalBytes, canonicalJson, digestBytes, FakeClock, RandomIds } from "../src/legacy/foundation";
import { loadSnapshot } from "../src/legacy/snapshot";
import { commitObjectivePlan } from "../src/objective-plan-store";
import { validateObjectivePlan, type ObjectivePlanContext } from "../src/objective-plan";
import { LocalBlobProvider } from "../src/providers";
import { AsyncProviderStateDatabase } from "../src/state-database";
import { BunSqliteStateProvider } from "../src/storage-bun-sql";

const registryFixture = "tests/fixtures/registry-m2";
const objective = "asset:sha256:" + "a".repeat(64);
const observation = "asset:sha256:" + "b".repeat(64);
const unavailable = "asset:sha256:" + "c".repeat(64);
const cycleId = "oc-1";
const line = "Line:note-pipeline@1";
const agent = "text-reviewer";

function writeAgent(registry: string, name: string, version: number, lines: string[]) {
  writeFileSync(join(registry, "agents", name + "-" + version + ".yaml"), Bun.YAML.stringify({
    apiVersion: "mao/v1", kind: "Agent", metadata: { name, version },
    spec: { runtime: "script@1", charter: "Review text", policy: "tool-default@1", lines, budget: {} },
  }));
}

function plan(bean: string) {
  return {
    key: "text/plan", kind: "objective_plan", summary: "Review recent text work", scope: { subject: "factory" },
    requires: [observation, objective], beans: [bean],
    data: {
      cycle_id: cycleId,
      observations: [{ asset_id: observation, note: "A scoped Run finished" }],
      candidates: [{ id: "c1", evidence: [observation], reason: "The output is ready for review" }],
      selected: ["c1"], disposition: "work",
      tasks: [{ id: "t1", candidate: "c1", agent, line, inputs: { task: bean } }],
      review_after_s: 300, reason: "Check the measured text facts",
    },
  };
}

test("objective plans keep scope, Registry versions and sealed Warehouse inputs consistent", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-objective-plan-"));
  const registry = join(root, "registry");
  const db = AsyncProviderStateDatabase.from(new BunSqliteStateProvider({ dsn: "sqlite://:memory:" }));
  try {
    cpSync(registryFixture, registry, { recursive: true });
    mkdirSync(join(registry, "agents"));
    writeAgent(registry, agent, 1, ["note-pipeline@1"]);
    writeAgent(registry, "other-worker", 1, []);
    const snapshot = await loadSnapshot(registry);
    const clock = new FakeClock(new Date("2026-11-25T12:00:00.000Z"));
    const warehouse = await AsyncWarehouse.open(root, db, clock);
    const task = await warehouse.add({ type: "agent.task@1.0", files: { "task.json": join(registry, "fixtures", "task", "ok.json") } });
    const note = await warehouse.add({ type: "note.text@1.0", files: { "note.txt": join(registry, "fixtures", "note", "ok.txt") } });
    const context: ObjectivePlanContext = {
      cycleId, objectiveAssetId: objective, epoch: snapshot.epoch, snapshot,
      grant: { agents: [agent, "other-worker"], lines: [line], every_s: 300 },
      canReference: async ({ kind, id }) => kind === "asset" && [objective, observation].includes(id),
      readInputBean: async ({ id }) => warehouse.get(id),
    };
    const valid = plan(task.id);
    await expect(validateObjectivePlan(valid, context)).rejects.toMatchObject({
      code: "OBJECTIVE_INVALID", detail: { reason: "input-unavailable" },
    });
    await warehouse.sealMany([[task.id, { steps: 1 }], [note.id, {}]], null, task.id);
    const accepted = await validateObjectivePlan(valid, context);
    expect(accepted.id).toMatch(/^asset:sha256:[a-f0-9]{64}$/);
    expect(accepted.document.requires).toEqual([objective, observation]);
    expect(await validateObjectivePlan({ ...valid, requires: [objective, observation, objective] }, context)).toEqual(accepted);

    const taskInput = valid.data.tasks[0]!;
    const withTask = (patch: Record<string, unknown>) => ({ ...valid, data: { ...valid.data, tasks: [{ ...taskInput, ...patch }] } });
    await expect(validateObjectivePlan(withTask({ agent: "other-worker" }), context)).rejects.toMatchObject({ code: "OBJECTIVE_FORBIDDEN" });
    await expect(validateObjectivePlan(withTask({ inputs: { extra: task.id } }), context))
      .rejects.toMatchObject({ detail: { reason: "extra-input-port" } });
    await expect(validateObjectivePlan(plan(note.id), context)).rejects.toMatchObject({ detail: { reason: "input-type-mismatch" } });
    await expect(validateObjectivePlan(valid, { ...context, readInputBean: async () => undefined }))
      .rejects.toMatchObject({ detail: { reason: "input-unavailable" } });

    writeAgent(registry, agent, 2, []);
    const changed = await loadSnapshot(registry);
    await expect(validateObjectivePlan(valid, { ...context, snapshot: changed })).rejects.toMatchObject({ code: "ASSET_CONTEXT_STALE" });
    await expect(validateObjectivePlan(valid, { ...context, epoch: changed.epoch, snapshot: changed }))
      .rejects.toMatchObject({ code: "OBJECTIVE_FORBIDDEN" });
  } finally {
    await db.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("objective plans reject caller assertions and require consistent dispositions and references", async () => {
  const snapshot = await loadSnapshot(registryFixture);
  const context: ObjectivePlanContext = {
    cycleId, objectiveAssetId: objective, epoch: snapshot.epoch, snapshot,
    grant: { agents: [agent], lines: [line], every_s: 300 },
    canReference: async ({ kind, id }) => kind === "asset" && [objective, observation].includes(id),
    readInputBean: async () => undefined,
  };
  const work = plan("sha256:" + "d".repeat(64));
  const idle = { ...work, beans: [], data: { ...work.data, disposition: "idle", candidates: [], selected: [], tasks: [] } };
  expect((await validateObjectivePlan(idle, context)).document.data.tasks).toEqual([]);
  expect((await validateObjectivePlan({ ...idle, data: { ...idle.data, disposition: "blocked" } }, context)).document.data.disposition).toBe("blocked");
  await expect(validateObjectivePlan({ ...idle, requires: [objective] }, context)).rejects.toMatchObject({
    detail: { reason: "missing-asset-reference" },
  });
  await expect(validateObjectivePlan({ ...idle, requires: [objective, unavailable],
    data: { ...idle.data, observations: [{ asset_id: unavailable, note: "Released or outside scope" }] } }, context))
    .rejects.toMatchObject({ detail: { reason: "asset-unavailable" } });
  await expect(validateObjectivePlan({ ...idle, evidence: [{ kind: "run", id: "run-1", passed: true }] }, context))
    .rejects.toMatchObject({ detail: { reason: "unknown-field" } });
  await expect(validateObjectivePlan({ ...idle, evidence: [{ kind: "run", id: "run-1" }] }, context))
    .rejects.toMatchObject({ detail: { reason: "execution-unavailable" } });
  await expect(validateObjectivePlan({ ...idle, data: { ...idle.data, review_after_s: 299 } }, context))
    .rejects.toMatchObject({ detail: { reason: "review-interval" } });
  await expect(validateObjectivePlan({ ...idle, data: { ...idle.data, disposition: "work" } }, context))
    .rejects.toMatchObject({ detail: { reason: "invalid-disposition-content" } });
  await expect(validateObjectivePlan({ ...work, data: { ...work.data, disposition: "blocked" } }, context))
    .rejects.toMatchObject({ detail: { reason: "invalid-disposition-content" } });
  await expect(validateObjectivePlan({ ...work, data: { ...work.data, tasks: [...work.data.tasks, ...work.data.tasks] } }, context))
    .rejects.toMatchObject({ detail: { reason: "duplicate-id" } });
  await expect(validateObjectivePlan({ ...work, data: { ...work.data, selected: ["unlisted"] } }, context))
    .rejects.toMatchObject({ detail: { reason: "unknown-candidate" } });
  await expect(validateObjectivePlan({ ...work, beans: [] }, context)).rejects.toMatchObject({
    detail: { reason: "input-reference-mismatch" },
  });
});

test("objective plan commit fences the Foreman claim and atomically schedules a blocked objective", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-objective-plan-commit-"));
  const registry = join(root, "registry");
  const db = AsyncProviderStateDatabase.from(new BunSqliteStateProvider({ dsn: "sqlite://:memory:" }));
  try {
    cpSync(registryFixture, registry, { recursive: true });
    mkdirSync(join(registry, "agents"));
    writeAgent(registry, agent, 1, ["note-pipeline@1"]);
    const snapshot = await loadSnapshot(registry);
    const at = "2026-11-25T12:00:00.000Z";
    const clock = new FakeClock(new Date(at));
    const store = new AsyncBusinessStore(db, { clock });
    await store.init();
    await ObjectiveDiscovery.open(root, db, new LocalBlobProvider(join(root, "cas")), clock);
    await db.exec('CREATE TABLE epoch_pointers (name VARCHAR(64) PRIMARY KEY, "commit" VARCHAR(128) NOT NULL)');
    await db.query('INSERT INTO epoch_pointers (name,"commit") VALUES (?,?)').run("active", snapshot.epoch);
    const assets = await ObjectiveContractAuthority.open(db, clock);
    const contract = await assets.register({
      key: "review/text", kind: "contract", summary: "Check the text result", scope: { subject: "factory" },
      data: { cases: [{ name: "text", kind: "job", subject: "station:upper@1", tags: ["normal"], uses_target: true,
        assert: "out.outputs.note[0].facts.has_lower == false" }] },
    }, "human:fixture");
    await assets.authorize(contract.id, snapshot, "human:fixture");
    const objectiveAsset = await assets.registerObjective({
      key: "review/objective", kind: "objective", summary: "Review text", scope: { subject: "factory" },
      requires: [contract.id], data: { contract: contract.id, intent: "Review text", observation_scope: "Authorized text Runs" },
    }, "human:fixture");
    const grants = await ObjectiveGrantStore.open(db, clock);
    const grant = await grants.authorize(objectiveAsset.id, {
      agents: [agent], lines: [line], every_s: 300, max_cycle_s: 3600, expires_at: "2026-12-01T00:00:00.000Z", total_usd: 1, daily_usd: 1,
    }, snapshot, "human:fixture");
    await AsyncRunRepository.open(db, clock, new RandomIds());
    const warehouse = await AsyncWarehouse.open(root, db, clock);
    const bean = await warehouse.add({ type: "agent.task@1.0", files: { "task.json": join(registry, "fixtures", "task", "ok.json") } });
    await warehouse.sealMany([[bean.id, { steps: 1 }]], null, bean.id);
    const sample = { id: "run-1", line, epoch: snapshot.epoch, state: "SUCCEEDED" };
    await db.query("INSERT INTO runs (id,line,epoch,state,plan,plan_digest,inputs,outputs,budget_cap_usd,trigger,created_at,updated_at,sink_mode) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .run(sample.id, line, sample.epoch, sample.state, "{}", bean.id, "{}", canonicalJson({ task: [bean.id] }), 1, "{}", at, at, "execute");
    const observed = {
      key: "objective/" + cycleId + "/observation", kind: "evidence", summary: "Recent terminal Runs", scope: { subject: "factory" },
      beans: [], requires: [objectiveAsset.id], evidence: [{ kind: "run", id: sample.id }],
      data: { objective_id: grant.id, cycle_id: cycleId, watermark: 0, epoch: snapshot.epoch, recent_runs: [sample] },
    };
    const observationAsset = "asset:" + digestBytes(canonicalBytes(observed));
    await db.query("INSERT INTO asset_records (id,document,by_actor,created_at) VALUES (?,?,?,?)")
      .run(observationAsset, canonicalJson(observed), "system:objective-discovery", at);
    await db.query("INSERT INTO asset_edges (asset_id,kind,ref_id) VALUES (?,?,?)")
      .run(observationAsset, "requires", objectiveAsset.id);
    await db.query("INSERT INTO asset_edges (asset_id,kind,ref_id) VALUES (?,?,?)")
      .run(observationAsset, "run", sample.id);
    await db.query("INSERT INTO objective_cycles (id,objective_id,number,state,checks,evidence,watermark,context,created_at) VALUES (?,?,?,?,?,?,?,?,?)")
      .run(cycleId, grant.id, 1, "discovering", "[]", "{}", 0, canonicalJson({ epoch: snapshot.epoch, observation_asset: observationAsset }), at);
    await db.query("UPDATE objectives SET active_cycle=? WHERE id=?").run(cycleId, grant.id);
    const { envelope } = await store.enqueueForemanTalk({ body: "Plan", role: "system", metadata: {} });
    const { envelope: unrelated } = await store.enqueueForemanTalk({ body: "Ordinary request", role: "user", metadata: { cycle_id: cycleId } });
    await db.query("INSERT INTO objective_cycle_inboxes (cycle_id,inbox_id,objective_id,prepared_at) VALUES (?,?,?,?)")
      .run(cycleId, envelope.id, grant.id, at);
    const claim = { cycleId, inboxId: envelope.id, claimToken: "fixture-foreman-claim" };
    await store.claimForemanMessage(envelope.id, claim.claimToken);
    await store.claimForemanMessage(unrelated.id, claim.claimToken);
    const template = plan("");
    const input = { ...template, beans: [], requires: [objectiveAsset.id, observationAsset],
      data: { ...template.data, disposition: "blocked", selected: [], tasks: [], candidates: [],
        observations: [{ asset_id: observationAsset, note: "Wait for observed Runs" }] } };
    const work = plan(bean.id);
    const workInput = { ...work, requires: input.requires, data: {
      ...work.data, observations: input.data.observations,
      candidates: [{ ...work.data.candidates[0]!, evidence: [observationAsset] }],
    } };

    await expect(commitObjectivePlan(store, snapshot, claim, workInput, null)).rejects.toMatchObject({
      code: "OBJECTIVE_FORBIDDEN", detail: { reason: "objective-dispatch-unavailable" },
    });
    expect(await grants.get(grant.id)).toMatchObject({ active_cycle: cycleId, spent_usd: 0, reserved_usd: 0 });
    await expect(commitObjectivePlan(store, snapshot, { ...claim, inboxId: unrelated.id }, input, 0)).rejects.toMatchObject({
      code: "OBJECTIVE_FORBIDDEN", detail: { reason: "foreman-cycle-mismatch" },
    });
    await expect(commitObjectivePlan(store, snapshot, { ...claim, claimToken: "stale-claim" }, input, 0)).rejects.toMatchObject({
      code: "OBJECTIVE_FORBIDDEN", detail: { reason: "foreman-claim-lost" },
    });
    await expect(commitObjectivePlan(store, snapshot, claim, { ...input, data: { ...input.data,
      observations: [{ asset_id: objectiveAsset.id, note: "Wrong asset type" }] } }, 0)).rejects.toMatchObject({
      code: "OBJECTIVE_EVIDENCE_INVALID", detail: { reason: "observation-scope-mismatch" },
    });
    const saved = await commitObjectivePlan(store, snapshot, claim, input, null);
    expect(saved).toMatchObject({ state: "blocked", next_due_at: "2026-11-25T12:05:00.000Z" });
    expect(await grants.get(grant.id)).toMatchObject({ active_cycle: null, next_due_at: saved.next_due_at });
    expect(await commitObjectivePlan(store, snapshot, claim, input, null)).toEqual(saved);
    await expect(commitObjectivePlan(store, snapshot, claim, { ...input, summary: "Different plan" }, 0)).rejects.toMatchObject({
      code: "OBJECTIVE_STATE_INVALID",
    });
    expect(await db.query("SELECT kind,ref_id FROM asset_edges WHERE asset_id=? ORDER BY ref_id").all(saved.plan_asset))
      .toEqual([observationAsset, objectiveAsset.id].sort().map((ref_id) => ({ kind: "requires", ref_id })));
    expect(await db.query("SELECT type FROM business_events WHERE type LIKE 'objective.%' ORDER BY seq").all())
      .toEqual([{ type: "objective.plan.committed" }, { type: "objective.cycle.blocked" }]);

    clock.advance(300);
    const nextCycle = "oc-2";
    const nextObservation = { ...observed, key: "objective/" + nextCycle + "/observation", data: { ...observed.data, cycle_id: nextCycle } };
    const nextObservationId = "asset:" + digestBytes(canonicalBytes(nextObservation));
    const now = clock.now().toISOString();
    await db.query("INSERT INTO asset_records (id,document,by_actor,created_at) VALUES (?,?,?,?)")
      .run(nextObservationId, canonicalJson(nextObservation), "system:objective-discovery", now);
    await db.query("INSERT INTO asset_edges (asset_id,kind,ref_id) VALUES (?,?,?),(?,?,?)")
      .run(nextObservationId, "requires", objectiveAsset.id, nextObservationId, "run", sample.id);
    await db.query("INSERT INTO objective_cycles (id,objective_id,number,state,checks,evidence,watermark,context,created_at) VALUES (?,?,?,?,?,?,?,?,?)")
      .run(nextCycle, grant.id, 2, "discovering", "[]", "{}", 0, canonicalJson({ epoch: snapshot.epoch, observation_asset: nextObservationId }), now);
    await db.query("UPDATE objectives SET active_cycle=? WHERE id=?").run(nextCycle, grant.id);
    await store.saveHarnessProfile({ role: "foreman", runtime: "claude-code", model: "fixture", image: "local/planner@sha256:" + "a".repeat(64), network: "none" });
    await store.deliverObjectiveCycleInboxes();
    await store.deliverObjectiveCycleInboxes();
    const nextInbox = await db.query<{ inbox_id: string }>("SELECT inbox_id FROM objective_cycle_inboxes WHERE cycle_id=?").get(nextCycle);
    const nextPlan = { ...input, requires: [objectiveAsset.id, nextObservationId], data: { ...input.data, cycle_id: nextCycle,
      disposition: "idle", observations: [{ asset_id: nextObservationId, note: "No further work needed" }] } };
    let launches = 0;
    const coordinator = new AsyncForemanCoordinator({ store,
      objectivePlanningEnabled: async () => true,
      commitObjectivePlan: (lease, draft) => commitObjectivePlan(store, snapshot, lease, draft, null),
      spawn: (_, options) => {
        launches++;
        expect(options.network).toBe("none");
        expect(options.pullPolicy).toBe("never");
        expect(options.env).toEqual({});
        expect(options.foremanMailbox).toBeUndefined();
        const payload = JSON.stringify({ role: "assistant", content: JSON.stringify(nextPlan) }) + "\n" + JSON.stringify({ type: "result" }) + "\n";
        return { stdout: new Response(payload).body!, exited: Promise.resolve(0), kill() {} };
      },
    });
    try {
      await coordinator.dispatch(nextInbox!.inbox_id);
      await store.recoverStaleForemanClaims(clock.now().toISOString());
      await coordinator.dispatch(envelope.id);
    }
    finally { await coordinator.close(); }
    expect(launches).toBe(1);
    expect(await store.getForemanMessage(nextInbox!.inbox_id)).toMatchObject({ status: "done" });
    expect(await store.getForemanMessage(envelope.id)).toMatchObject({ status: "done" });
    expect(await db.query("SELECT state FROM objective_cycles WHERE id=?").get(nextCycle)).toEqual({ state: "idle" });
    expect(await grants.get(grant.id)).toMatchObject({ active_cycle: null, next_due_at: "2026-11-25T12:10:00.000Z", spent_usd: 0 });
  } finally {
    await db.close();
    rmSync(root, { recursive: true, force: true });
  }
});
