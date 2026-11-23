import { expect, test } from "bun:test";
import { AsyncProviderStateDatabase } from "../src/state-database";
import { BunSqliteStateProvider } from "../src/storage-bun-sql";
import { AsyncApprovalRepository } from "../src/legacy/async-approvals";
import { CounterIds, FakeClock } from "../src/legacy/foundation";

test("Promise-only approvals preserve idempotency, decision and timeout semantics", async () => {
  const provider = new BunSqliteStateProvider({ dsn: "sqlite://:memory:" });
  const database = AsyncProviderStateDatabase.from(provider);
  const clock = new FakeClock();
  const approvals = await AsyncApprovalRepository.open(database, clock, new CounterIds());
  const pending = await approvals.open({ jobId: "job-1", attempt: 1, requestId: "request-1", phase: "in_run", route: "foreman", kind: "expense", summary: "Draft", costUsd: 1, payload: { summary: "Draft", token: "secret" }, deadline: "2026-01-01T00:00:10.000Z" });
  expect(pending.payload).toMatchObject({ token: "[REDACTED]" });
  expect(await approvals.open({ jobId: "job-1", attempt: 1, requestId: "request-1", phase: "in_run", route: "foreman", kind: "expense", summary: "Draft", costUsd: 1, payload: { summary: "Draft", token: "secret" }, deadline: pending.deadline })).toEqual(pending);
  expect((await approvals.decide(pending.id, "approve", { by: "operator" })).status).toBe("approved");
  const timed = await approvals.open({ jobId: "job-2", attempt: 1, phase: "propose", route: "human", kind: "propose", summary: "Later", costUsd: 2, payload: { summary: "Later" }, deadline: "2026-01-01T00:00:01.000Z" });
  clock.advance(2);
  expect(await approvals.expireDue()).toEqual([timed.id]);
  expect(await approvals.list({ status: "denied" })).toHaveLength(1);
  await database.close();
});
