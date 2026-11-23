import { expect, test } from "bun:test";
import { AsyncProviderStateDatabase } from "../src/state-database";
import { BunSqliteStateProvider } from "../src/storage-bun-sql";
import { AsyncRunRepository } from "../src/legacy/async-runs";
import { CounterIds, FakeClock } from "../src/legacy/foundation";
import { RunPlan } from "../src/legacy/runplan";

function plan(): RunPlan {
  return new RunPlan({
    line: "Line:async@1.0", epoch: "epoch-async", inputs: { source: "text@1.0" }, inputRequires: {},
    budgetCapUsd: 1, budgetItems: [["node", 0]], outputs: {}, keep: [],
    nodes: [{ id: "node", kind: "station", step: "step", station: "Station:async@1.0", role: "worker", params: {}, templated: [], inputs: [], deps: [], budgetUsd: 0, implicit: false, resolution: null }],
  });
}

test("Promise-only Run repository persists plans, nodes, transitions and events", async () => {
  const provider = new BunSqliteStateProvider({ dsn: "sqlite://:memory:" });
  const database = AsyncProviderStateDatabase.from(provider);
  const repository = await AsyncRunRepository.open(database, new FakeClock(), new CounterIds());
  try {
    const run = await repository.create(plan(), { inputs: { source: "material-1" }, budgetCapUsd: 1 });
    expect(run.state).toBe("PENDING");
    expect((await repository.nodes(run.id)).map((node) => node.nodeId)).toEqual(["node"]);
    expect((await repository.plan(run.id)).toJSON()).toEqual(plan().toJSON());
    await repository.transition(run.id, "RUNNING", "start");
    expect((await repository.get(run.id)).state).toBe("RUNNING");
    expect((await repository.events(run.id)).map((event) => event.kind)).toEqual(["run.created", "run.state"]);
    await expect(repository.transition(run.id, "PENDING")).rejects.toMatchObject({ code: "RUN_STATE_INVALID" });
  } finally { await database.close(); }
});

test("Promise-only Run repository serializes concurrent event sequences", async () => {
  const provider = new BunSqliteStateProvider({ dsn: "sqlite://:memory:" });
  const database = AsyncProviderStateDatabase.from(provider);
  const repository = await AsyncRunRepository.open(database, new FakeClock(), new CounterIds());
  try {
    const runs = await Promise.all(Array.from({ length: 8 }, (_, index) => repository.create(plan(), { inputs: { source: `material-${index}` }, budgetCapUsd: 1 })));
    const events = (await Promise.all(runs.map((run) => repository.events(run.id)))).flat();
    expect(new Set(events.map((event) => event.seq)).size).toBe(8);
  } finally { await database.close(); }
});
