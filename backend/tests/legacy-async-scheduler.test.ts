import { expect, test } from "bun:test";
import { AsyncProviderStateDatabase } from "../src/state-database";
import { BunSqliteStateProvider } from "../src/storage-bun-sql";
import { AsyncSchedulerRepository } from "../src/legacy/async-scheduler";
import { CounterIds, FakeClock } from "../src/legacy/foundation";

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
