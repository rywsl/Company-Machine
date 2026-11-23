import { describe, expect, test } from "bun:test";
import { AsyncProviderStateDatabase } from "../src/state-database";
import { BunSqliteStateProvider } from "../src/storage-bun-sql";
import { AsyncJobRepository } from "../src/legacy/async-repositories";
import { CounterIds, FakeClock } from "../src/legacy/foundation";

describe("Promise-only legacy repositories", () => {
  test("creates and transitions jobs without a synchronous database surface", async () => {
    const provider = new BunSqliteStateProvider({ dsn: "sqlite://:memory:" });
    const database = AsyncProviderStateDatabase.from(provider);
    const repository = await AsyncJobRepository.open(database, new FakeClock(), new CounterIds());
    const job = await repository.create({ station: "Station:async@1.0", epoch: "epoch", inputs: {}, params: {} });
    expect((await repository.get(job.id)).state).toBe("PENDING");
    expect((await repository.transition(job.id, "PROVISIONING")).state).toBe("PROVISIONING");
    expect((await repository.transition(job.id, "RUNNING")).state).toBe("RUNNING");
    await expect(repository.transition(job.id, "SEALED")).rejects.toMatchObject({ code: "JOB_STATE_INVALID" });
    await database.close();
  });

  test("keeps event sequence allocation unique under concurrent creates", async () => {
    const provider = new BunSqliteStateProvider({ dsn: "sqlite://:memory:" });
    const database = AsyncProviderStateDatabase.from(provider);
    const repository = await AsyncJobRepository.open(database, new FakeClock(), new CounterIds());
    await Promise.all(Array.from({ length: 8 }, (_, index) => repository.create({ station: `Station:async-${index}@1.0`, epoch: "epoch", inputs: {}, params: {} })));
    const events = await database.query<{ seq: number }>("SELECT seq FROM job_events ORDER BY seq").all();
    expect(new Set(events.map((row) => Number(row.seq))).size).toBe(8);
    await database.close();
  });
});
