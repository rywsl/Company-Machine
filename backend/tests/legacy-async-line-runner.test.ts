import { expect, test } from "bun:test";
import { AsyncJobRepository } from "../src/legacy/async-repositories";
import { AsyncLineRunner } from "../src/legacy/async-line-runner";
import { AsyncRunRepository } from "../src/legacy/async-runs";
import { CounterIds, FakeClock } from "../src/legacy/foundation";
import { RunPlan } from "../src/legacy/runplan";
import { AsyncProviderStateDatabase } from "../src/state-database";
import { BunSqliteStateProvider } from "../src/storage-bun-sql";

test("Promise-only line runner submits and settles a dependency chain", async () => {
  const provider = new BunSqliteStateProvider({ dsn: "sqlite://:memory:" });
  const database = AsyncProviderStateDatabase.from(provider);
  const clock = new FakeClock();
  const ids = new CounterIds();
  const runs = await AsyncRunRepository.open(database, clock, ids);
  const jobs = await AsyncJobRepository.open(database, clock, ids);
  const runner = new AsyncLineRunner(runs, jobs, clock, ids);
  const plan = new RunPlan({
    line: "Line:async@1.0", epoch: "epoch-async", inputs: { source: "text@1.0" }, inputRequires: {},
    budgetCapUsd: 2, budgetItems: [["one", 1], ["two", 1]], outputs: { result: ["two", "result"] }, keep: [],
    nodes: [
      { id: "one", kind: "station", step: "one", station: "Station:one@1.0", role: "worker", params: {}, templated: [], inputs: [{ port: "source", source: "input", node: "", outPort: "source" }], deps: [], budgetUsd: 1, implicit: false, resolution: null },
      { id: "two", kind: "station", step: "two", station: "Station:two@1.0", role: "worker", params: {}, templated: [], inputs: [{ port: "source", source: "node", node: "one", outPort: "out" }], deps: ["one"], budgetUsd: 1, implicit: false, resolution: null },
    ],
  });
  const run = await runner.start(plan, { inputs: { source: "bean-0" }, budgetCapUsd: 2 });
  await runner.tick(run.id);
  let nodes = await runs.nodes(run.id);
  expect(nodes.find((node) => node.nodeId === "one")?.state).toBe("SUBMITTED");
  const firstJob = await jobs.get(nodes.find((node) => node.nodeId === "one")!.jobId!);
  await jobs.transition(firstJob.id, "SEALED", { outputs: { out: ["bean-1"] } });
  await runner.tick(run.id);
  nodes = await runs.nodes(run.id);
  expect(nodes.find((node) => node.nodeId === "one")?.state).toBe("DONE");
  expect(nodes.find((node) => node.nodeId === "two")?.state).toBe("SUBMITTED");
  const secondJob = await jobs.get(nodes.find((node) => node.nodeId === "two")!.jobId!);
  await jobs.transition(secondJob.id, "SEALED", { outputs: { result: ["bean-2"] } });
  await runner.tick(run.id);
  const finished = await runs.get(run.id);
  expect(finished.state).toBe("SUCCEEDED");
  expect(finished.outputs).toEqual({ result: ["bean-2"] });
  await database.close();
});

test("Promise-only line runner selects and skips switch branches", async () => {
  const provider = new BunSqliteStateProvider({ dsn: "sqlite://:memory:" });
  const database = AsyncProviderStateDatabase.from(provider);
  const clock = new FakeClock();
  const ids = new CounterIds();
  const runs = await AsyncRunRepository.open(database, clock, ids);
  const jobs = await AsyncJobRepository.open(database, clock, ids);
  const runner = new AsyncLineRunner(runs, jobs, clock, ids, async (id) => ({ meta: { title: id } }));
  const plan = new RunPlan({
    line: "Line:async-switch@1.0", epoch: "epoch-async", inputs: { source: "text@1.0" }, inputRequires: {},
    budgetCapUsd: 2, budgetItems: [["loud", 1], ["calm", 1]], outputs: { result: ["loud", "result"] }, keep: [],
    nodes: [
      { id: "choose", kind: "switch", step: "choose", station: "", role: "control", params: {}, templated: [], inputs: [], deps: [], budgetUsd: 0, implicit: false, resolution: null, switch: { on: { source: "input", node: "", port: "source" }, cases: [{ when: 'bean.meta.title == "loud"', goto: "loud" }], default: "calm" } },
      { id: "calm", kind: "station", step: "calm", station: "Station:calm@1.0", role: "worker", params: {}, templated: [], inputs: [{ port: "source", source: "input", node: "", outPort: "source" }], deps: ["choose"], budgetUsd: 1, implicit: false, resolution: null },
      { id: "loud", kind: "station", step: "loud", station: "Station:loud@1.0", role: "worker", params: {}, templated: [], inputs: [{ port: "source", source: "input", node: "", outPort: "source" }], deps: ["choose"], budgetUsd: 1, implicit: false, resolution: null },
    ],
  });
  const run = await runner.start(plan, { inputs: { source: "loud" }, budgetCapUsd: 2 });
  await runner.tick(run.id);
  const nodes = await runs.nodes(run.id);
  expect(nodes.find((node) => node.nodeId === "choose")).toMatchObject({ state: "DONE", params: { selected: "loud" } });
  expect(nodes.find((node) => node.nodeId === "calm")?.state).toBe("SKIPPED");
  const loud = nodes.find((node) => node.nodeId === "loud")!;
  expect(loud.state).toBe("SUBMITTED");
  await jobs.transition(loud.jobId!, "SEALED", { outputs: { result: ["output"] } });
  await runner.tick(run.id);
  expect((await runs.get(run.id)).state).toBe("SUCCEEDED");
  await database.close();
});
