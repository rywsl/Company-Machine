import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AsyncProviderStateDatabase } from "../src/state-database";
import { BunSqliteStateProvider } from "../src/storage-bun-sql";
import { AsyncSchedulerRepository } from "../src/legacy/async-scheduler";
import { CounterIds, FakeClock } from "../src/legacy/foundation";
import { AsyncRunRepository } from "../src/legacy/async-runs";
import { RunPlan } from "../src/legacy/runplan";

test("Promise-only scheduler repository persists queue, claims, dead letters and dispatch state", async () => {
  const provider = new BunSqliteStateProvider({ dsn: "sqlite://:memory:" });
  const db = AsyncProviderStateDatabase.from(provider);
  const scheduler = await AsyncSchedulerRepository.open(db, new FakeClock(), new CounterIds());
  expect(await scheduler.enqueue([{ id: "job-1", epoch: "epoch-1", station: "Station:note@1.0", line: "Line:note@1.0", state: "PENDING" }])).toEqual(["job-1"]);
  expect(await scheduler.enqueue([{ id: "job-1", epoch: "epoch-1", station: "Station:note@1.0", line: "Line:note@1.0", state: "PENDING" }])).toEqual([]);
  expect(await scheduler.claim({ jobId: "job-1", station: "Station:note@1.0", owner: "worker-1", cpu: 1, memoryMb: 64, gpu: 0, pool: "*" })).toBe(true);
  await scheduler.release("job-1", "worker-1", "completed");
  await scheduler.enqueue([{ id: "job-2", epoch: "epoch-1", station: "Station:note@1.0", state: "PENDING" }]);
  await scheduler.recordDead({ jobId: "job-2", station: "Station:note@1.0", errorCode: "TEST", error: { detail: "failed" }, at: "2026-01-01T00:00:00.000Z" });
  expect((await scheduler.listDead())[0]?.errorCode).toBe("TEST");
  await db.close();
});

test("Promise-only scheduler repository keeps bean and cron trigger cursors idempotent", async () => {
  const provider = new BunSqliteStateProvider({ dsn: "sqlite://:memory:" });
  const db = AsyncProviderStateDatabase.from(provider);
  const scheduler = await AsyncSchedulerRepository.open(db, new FakeClock(), new CounterIds());
  expect(await scheduler.enqueueBean(1, "bean-1")).toBe(true);
  expect(await scheduler.enqueueBean(2, "bean-1")).toBe(false);
  expect(await scheduler.pending()).toEqual([{ seq: 1, beanId: "bean-1" }]);
  await scheduler.advanceCursor("events", 4);
  await scheduler.advanceCursor("events", 2);
  expect(await scheduler.cursor("events")).toEqual({ name: "events", seq: 4 });
  expect(await scheduler.quarantine("bean-1", { by: "scheduler", reason: "repeated failure", source: "auto" })).toBe(true);
  expect(await scheduler.isQuarantined("bean-1")).toBe(true);
  expect(await scheduler.quarantine("bean-1", { by: "scheduler", reason: "duplicate" })).toBe(false);
  expect(await scheduler.releaseQuarantine("bean-1")).toBe(true);
  expect(await scheduler.recordBeanFire("Line:note@1.0", "bean-1", "run-1")).toBe(true);
  expect(await scheduler.recordBeanFire("Line:note@1.0", "bean-1", "run-2")).toBe(false);
  expect(await scheduler.cronDue("Line:note@1.0", 1000)).toBe(true);
  await scheduler.recordCron("Line:note@1.0", "run-3", "2026-01-01T00:00:00.000Z");
  expect(await scheduler.cronDue("Line:note@1.0", 1000, new Date("2026-01-01T00:00:00.500Z"))).toBe(false);
  await db.close();
});

test("independent workers share Registry resource, WIP and Run capacity", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-async-scheduler-admission-"));
  const dsn = "sqlite://" + join(root, "scheduler.db");
  const db = AsyncProviderStateDatabase.from(new BunSqliteStateProvider({ dsn }));
  const otherDb = AsyncProviderStateDatabase.from(new BunSqliteStateProvider({ dsn }));
  const clock = new FakeClock();
  const ids = new CounterIds();
  try {
    const one = await AsyncSchedulerRepository.open(db, clock, ids);
    const two = await AsyncSchedulerRepository.open(otherDb, clock, ids);
    const station = "Station:upper@1";
    const first = { jobId: "job-1", station, owner: "one", cpu: 1, memoryMb: 256, gpu: 0, pool: "workspace" };
    const second = { ...first, jobId: "job-2", owner: "two" };
    const pending = [first, second].map(({ jobId }) => ({ id: jobId, station, epoch: "epoch-1", state: "PENDING" }));
    await one.enqueue(pending);
    const capacity = { pools: { cpu: 1, memory_mb: 256 }, compartment: { cpu: 1 } };
    const race = await Promise.all([one.claim(first, capacity), two.claim(second, capacity)]);
    expect(race.filter(Boolean)).toHaveLength(1);
    const winner = race[0] ? first : second;
    const waiting = race[0] ? second : first;
    const blocked = race[0] ? two : one;
    const wip = { pools: { cpu: 2 }, wip: [{ station: "Station:upper", max: 1 }] };
    expect(await blocked.claim(waiting, wip)).toBe(false);
    await one.release(winner.jobId, winner.owner, "completed");
    expect(await blocked.claim(waiting, wip)).toBe(true);

    const runs = await AsyncRunRepository.open(db, clock, ids);
    const plan = new RunPlan({ line: "Line:fixture@1", epoch: "epoch-1", inputs: {}, inputRequires: {},
      budgetCapUsd: 1, budgetItems: [], outputs: {}, keep: [], nodes: [] });
    const firstRun = await runs.create(plan, { inputs: {} });
    const secondRun = await runs.create(plan, { inputs: {} });
    const admission = await Promise.all([one.admitRun(firstRun.id, 1), two.admitRun(secondRun.id, 1)]);
    expect(admission.filter(Boolean)).toHaveLength(1);
    const running = admission[0] ? firstRun : secondRun;
    const queued = admission[0] ? secondRun : firstRun;
    await runs.transition(running.id, "RUNNING");
    // A Run retains its slot between station claims, including after a worker restart.
    const resumed = await AsyncSchedulerRepository.open(otherDb, clock, ids);
    expect(await resumed.admitRun(running.id, 1)).toBe(true);
    expect(await resumed.admitRun(queued.id, 1)).toBe(false);
    await runs.transition(running.id, "SUCCEEDED");
    expect(await resumed.admitRun(queued.id, 1)).toBe(true);
  } finally {
    await Promise.all([db.close(), otherDb.close()]);
    rmSync(root, { recursive: true, force: true });
  }
});
