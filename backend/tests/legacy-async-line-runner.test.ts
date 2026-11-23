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

test("Promise-only line runner expands a source Map and aggregates station outputs", async () => {
  const provider = new BunSqliteStateProvider({ dsn: "sqlite://:memory:" });
  const database = AsyncProviderStateDatabase.from(provider);
  const clock = new FakeClock();
  const ids = new CounterIds();
  const runs = await AsyncRunRepository.open(database, clock, ids);
  const jobs = await AsyncJobRepository.open(database, clock, ids);
  const family = {
    id: "worker", kind: "station" as const, step: "worker", station: "Station:worker@1.0", role: "worker", params: {}, templated: [],
    inputs: [{ port: "source", source: "item" as const, node: "", outPort: "source" }], deps: [], budgetUsd: 1, implicit: false, resolution: null,
  };
  const plan = new RunPlan({
    line: "Line:async-map@1.0", epoch: "epoch-async", inputs: { source: "list<text@1.0>" }, inputRequires: {},
    budgetCapUsd: 3, budgetItems: [["expand", 3]], outputs: { result: ["expand", "result"] }, keep: [],
    nodes: [{
      id: "expand", kind: "map", step: "expand", station: "Station:worker@1.0", role: "control", params: {}, templated: [], inputs: [], deps: [], budgetUsd: 3, implicit: false, resolution: null,
      map: { over: { source: "input", node: "", port: "source" }, maxItems: 3, maxParallel: 2, overflow: "reject", family: [family] },
    }],
  });
  const run = await new AsyncLineRunner(runs, jobs, clock, ids).start(plan, { inputs: { source: ["a", "b", "c"] }, budgetCapUsd: 3 });
  const runner = new AsyncLineRunner(runs, jobs, clock, ids);
  await runner.tick(run.id);
  let nodes = await runs.nodes(run.id);
  const first = nodes.filter((node) => node.nodeId.startsWith("worker#"));
  expect(first).toHaveLength(3);
  expect(first.filter((node) => node.state === "SUBMITTED")).toHaveLength(2);
  for (const node of first.filter((item) => item.state === "SUBMITTED")) await jobs.transition(node.jobId!, "SEALED", { outputs: { result: [`out-${node.nodeId}`] } });
  await runner.tick(run.id);
  nodes = await runs.nodes(run.id);
  const remaining = nodes.find((node) => node.nodeId === "worker#2")!;
  expect(remaining.state).toBe("SUBMITTED");
  await jobs.transition(remaining.jobId!, "SEALED", { outputs: { result: ["out-c"] } });
  await runner.tick(run.id);
  const finished = await runs.get(run.id);
  expect(finished.state).toBe("SUCCEEDED");
  expect(finished.outputs.result).toEqual(["out-worker#0", "out-worker#1", "out-c"]);
  await database.close();
});

test("Promise-only line runner attaches and settles a frozen Subline", async () => {
  const provider = new BunSqliteStateProvider({ dsn: "sqlite://:memory:" });
  const database = AsyncProviderStateDatabase.from(provider);
  const clock = new FakeClock();
  const ids = new CounterIds();
  const runs = await AsyncRunRepository.open(database, clock, ids);
  const jobs = await AsyncJobRepository.open(database, clock, ids);
  const childPlan = new RunPlan({
    line: "Line:async-child@1.0", epoch: "epoch-async", inputs: { source: "text@1.0" }, inputRequires: {},
    budgetCapUsd: 1, budgetItems: [["child", 1]], outputs: { result: ["child", "result"] }, keep: [],
    nodes: [{ id: "child", kind: "station", step: "child", station: "Station:child@1.0", role: "worker", params: {}, templated: [], inputs: [{ port: "source", source: "input", node: "", outPort: "source" }], deps: [], budgetUsd: 1, implicit: false, resolution: null }],
  });
  const parentPlan = new RunPlan({
    line: "Line:async-parent@1.0", epoch: "epoch-async", inputs: { source: "text@1.0" }, inputRequires: {},
    budgetCapUsd: 1, budgetItems: [["child-line", 1]], outputs: { result: ["child-line", "result"] }, keep: [],
    nodes: [{ id: "child-line", kind: "subline", step: "child-line", station: childPlan.line, role: "subline", params: {}, templated: [], inputs: [{ port: "source", source: "input", node: "", outPort: "source" }], deps: [], budgetUsd: 1, implicit: false, resolution: null,
      subline: { line: childPlan.line, digest: childPlan.digest(), plan: childPlan.toJSON() } }],
  });
  const runner = new AsyncLineRunner(runs, jobs, clock, ids);
  const parent = await runner.start(parentPlan, { inputs: { source: "parent-material" }, budgetCapUsd: 1 });
  const childJobs = await runner.tick(parent.id);
  expect(childJobs).toHaveLength(1);
  const parentNode = (await runs.nodes(parent.id)).find((node) => node.nodeId === "child-line")!;
  expect(parentNode.params?.child_run).toBeString();
  const childId = String(parentNode.params?.child_run);
  const childNode = (await runs.nodes(childId)).find((node) => node.nodeId === "child")!;
  await jobs.transition(childNode.jobId!, "SEALED", { outputs: { result: ["child-output"] } });
  await runner.tick(parent.id);
  expect((await runs.get(parent.id)).state).toBe("SUCCEEDED");
  expect((await runs.get(parent.id)).outputs).toEqual({ result: ["child-output"] });
  await database.close();
});

test("Promise-only line runner resumes Until iterations and completes on a later condition", async () => {
  const provider = new BunSqliteStateProvider({ dsn: "sqlite://:memory:" });
  const database = AsyncProviderStateDatabase.from(provider);
  const clock = new FakeClock();
  const ids = new CounterIds();
  const runs = await AsyncRunRepository.open(database, clock, ids);
  const jobs = await AsyncJobRepository.open(database, clock, ids);
  const plan = new RunPlan({
    line: "Line:async-until@1.0", epoch: "epoch-async", inputs: { source: "text@1.0" }, inputRequires: {},
    budgetCapUsd: 2, budgetItems: [["repeat", 2]], outputs: { result: ["repeat", "result"] }, keep: [],
    nodes: [{
      id: "repeat", kind: "until", step: "repeat", station: "Station:repeat@1.0", role: "worker", params: {}, templated: [],
      inputs: [{ port: "source", source: "input", node: "", outPort: "source" }], deps: [], budgetUsd: 1, implicit: false, resolution: null,
      until: { cond: 'out.result == "done"', maxIter: 2 },
    }],
  });
  const runner = new AsyncLineRunner(runs, jobs, clock, ids, async (id) => id);
  const run = await runner.start(plan, { inputs: { source: "seed" }, budgetCapUsd: 2 });
  await runner.tick(run.id);
  let nodes = await runs.nodes(run.id);
  const first = nodes.find((node) => node.nodeId === "repeat@1")!;
  expect(first.state).toBe("SUBMITTED");
  await jobs.transition(first.jobId!, "SEALED", { outputs: { result: ["pending"] } });
  await runner.tick(run.id);
  nodes = await runs.nodes(run.id);
  expect(nodes.find((node) => node.nodeId === "repeat@2")?.state).toBe("WAITING");
  await runner.tick(run.id);
  nodes = await runs.nodes(run.id);
  const second = nodes.find((node) => node.nodeId === "repeat@2")!;
  expect(second.state).toBe("SUBMITTED");
  await jobs.transition(second.jobId!, "SEALED", { outputs: { result: ["done"] } });
  await runner.tick(run.id);
  const finished = await runs.get(run.id);
  expect(finished.state).toBe("SUCCEEDED");
  expect(finished.outputs).toEqual({ result: ["done"] });
  expect((await runs.nodes(run.id)).find((node) => node.nodeId === "repeat")?.params).toEqual({ attempt: 2 });
  await database.close();
});

test("Promise-only line runner attaches and resumes a compiled Planner plan", async () => {
  const provider = new BunSqliteStateProvider({ dsn: "sqlite://:memory:" });
  const database = AsyncProviderStateDatabase.from(provider);
  const clock = new FakeClock();
  const ids = new CounterIds();
  const runs = await AsyncRunRepository.open(database, clock, ids);
  const jobs = await AsyncJobRepository.open(database, clock, ids);
  const generated = new RunPlan({
    line: "Line:async-planner@1.0", epoch: "epoch-async", inputs: { source: "text@1.0" }, inputRequires: {},
    budgetCapUsd: 1, budgetItems: [["generated", 1]], outputs: { result: ["generated", "result"] }, keep: [],
    nodes: [{ id: "generated", kind: "station", step: "generated", station: "Station:generated@1.0", role: "worker", params: {}, templated: [], inputs: [{ port: "source", source: "input", node: "", outPort: "source" }], deps: [], budgetUsd: 1, implicit: false, resolution: null }],
  });
  const plan = new RunPlan({
    line: generated.line, epoch: generated.epoch, inputs: generated.inputs, inputRequires: {}, budgetCapUsd: 2,
    budgetItems: [["planner", 1]], outputs: { result: ["planner/generated", "result"] }, keep: [],
    nodes: [{ id: "planner", kind: "station", step: "planner", station: "Station:planner@1.0", role: "planner", params: {}, templated: [], inputs: [{ port: "source", source: "input", node: "", outPort: "source" }], deps: [], budgetUsd: 1, implicit: false, resolution: null }],
  });
  const resolver = async (id: string): Promise<RunPlan> => id === "plan-bean" ? generated : (() => { throw new Error("unknown plan material"); })();
  const runner = new AsyncLineRunner(runs, jobs, clock, ids, async (id) => ({ id }), resolver);
  const run = await runner.start(plan, { inputs: { source: "seed" }, budgetCapUsd: 2 });
  const plannerJobs = await runner.tick(run.id);
  expect(plannerJobs).toHaveLength(1);
  const plannerNode = (await runs.nodes(run.id)).find((node) => node.nodeId === "planner")!;
  await jobs.transition(plannerNode.jobId!, "SEALED", { outputs: { plan: ["plan-bean"] } });
  const generatedJobs = await runner.tick(run.id);
  expect(generatedJobs).toHaveLength(1);
  expect((await runs.executionPlan(run.id)).nodes.map((node) => node.id)).toContain("planner/generated");
  const resumed = new AsyncLineRunner(runs, jobs, clock, ids, async (id) => ({ id }), resolver);
  const generatedNode = (await runs.nodes(run.id)).find((node) => node.nodeId === "planner/generated")!;
  expect(generatedNode.state).toBe("SUBMITTED");
  expect(await resumed.tick(run.id)).toEqual([]);
  await jobs.transition(generatedNode.jobId!, "SEALED", { outputs: { result: ["final"] } });
  await resumed.tick(run.id);
  expect((await runs.get(run.id)).state).toBe("SUCCEEDED");
  await database.close();
});
