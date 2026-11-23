import { expect, test } from "bun:test";
import { AsyncProviderStateDatabase } from "../src/state-database";
import { BunSqliteStateProvider } from "../src/storage-bun-sql";
import { AsyncJobCache } from "../src/legacy/async-cache";
import { KeyMaterial } from "../src/legacy/cache";
import { CounterIds, FakeClock } from "../src/legacy/foundation";

test("Promise-only async cache binds, looks up and invalidates sealed jobs", async () => {
  const provider = new BunSqliteStateProvider({ dsn: "sqlite://:memory:" });
  const database = AsyncProviderStateDatabase.from(provider);
  const cache = await AsyncJobCache.open(database, new FakeClock(), new CounterIds());
  await database.exec("CREATE TABLE beans (id TEXT PRIMARY KEY, sealed INTEGER NOT NULL, expired_at TEXT)");
  await database.query("INSERT INTO beans(id,sealed,expired_at) VALUES (?,?,NULL)").run("sha256:cache-output", 1);
  const job = await cache.jobs.create({ station: "Station:cache@1.0", epoch: "epoch", inputs: {}, params: {} });
  await cache.jobs.transition(job.id, "SEALED", { outputs: { result: ["sha256:cache-output"] } });
  const material = new KeyMaterial({ v: 1, station: "Station:cache@1.0", station_digest: "sha256:a", machine: "Machine:cache@1.0", machine_digest: "sha256:b", image: "", recipe: "", runtime: "OperatorRuntime:cache@1.0", runtime_digest: "sha256:c", model: "", policy: "Policy:cache@1.0", policy_digest: "sha256:d", inputs: {}, params: {}, variant: "" });
  await cache.bind(job.id, material);
  expect((await cache.lookup(material.key()))?.id).toBe(job.id);
  await cache.invalidate("bean", "sha256:cache-output", { reason: "test", by: "harness" });
  expect(await cache.lookup(material.key())).toBeNull();
  await database.close();
});
