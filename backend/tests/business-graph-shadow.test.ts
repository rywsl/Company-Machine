import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createAsyncApp } from "../src/async-server";
import { createApp } from "../src/server";

function graphRequests(fetch: (request: Request) => Response | Promise<Response>, systemId: string) {
  const base = "http://localhost/api/v1/business-systems/" + systemId + "/graph";
  return async (path: string, body?: object) => {
    const response = await fetch(new Request(base + path, body ? {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    } : undefined));
    return { status: response.status, data: await response.json() as Record<string, any> };
  };
}

async function verifyRelease(
  request: ReturnType<typeof graphRequests>, graph: { nodes: { id: string; type: string }[]; edges: { source: string; target: string }[] },
  runId: string, activeReleaseId: string, fetch: (request: Request) => Response | Promise<Response>, businessId: string,
) {
  const draft = await request("/releases", { graph: { ...graph, edges: [] } });
  expect(draft.status).toBe(201);
  expect(draft.data.shadow).toMatchObject({
    state: "failed", mode: "material_replay", sampleRunIds: [runId],
    issues: [{ runId, unitId: graph.nodes[1].id, reason: "material_inputs_changed" }],
  });
  const rejected = await request("/releases/" + draft.data.id + "/publish", {});
  expect(rejected).toMatchObject({ status: 409, data: { code: "GRAPH_SHADOW_FAILED" } });
  const base="http://localhost/api/v1/releases";
  const release=await (await fetch(new Request(base+"?businessId="+businessId))).json();
  const managed=await fetch(new Request(base+"/"+draft.data.id+"/publish", {
    method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({businessId,requestId:"shadow-rejection",
      expectedRevision:release.baseRevision,expectedResources:release.resourcesDigest}),
  }));
  expect(managed.status).toBe(409);
  expect(await managed.json()).toMatchObject({code:"GRAPH_SHADOW_FAILED",shadow:{issues:draft.data.shadow.issues}});
  const rejectedDirect = await request("", { graph: { ...graph, edges: [] } });
  expect(rejectedDirect).toMatchObject({ status: 409, data: { code: "GRAPH_SHADOW_FAILED" } });
  expect((await request("/releases")).data.activeReleaseId).toBe(activeReleaseId);

  const removed = await request("/releases", { graph: { nodes: [graph.nodes[0]], edges: [] } });
  expect(removed.data.shadow).toMatchObject({ state: "not_performed", reason: "omitted_sample_units", omittedSampleUnitIds: [graph.nodes[1].id] });

  const harmless = await request("/releases", { graph: { ...graph, nodes: graph.nodes.map((node) => ({ ...node, label: "Renamed" })) } });
  expect(harmless.data.shadow).toMatchObject({ state: "passed", replayedUnits: 2, uncoveredUnitIds: [], sampleRunIds: [runId] });
  const published = await request("/releases/" + harmless.data.id + "/publish", {});
  expect(published.status).toBe(200);
  expect(published.data.shadow).toMatchObject({ state: "passed", replayedUnits: 2 });
  expect((await request("/releases")).data.activeReleaseId).toBe(harmless.data.id);
}

test("local graph publishing replays committed material and blocks a disconnected dependency", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-local-graph-shadow-"));
  const app = createApp({ storageRoot: root, dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false });
  try {
    const system = app.store.createBusinessSystem({ name: "Sample" });
    const project = app.store.createIntake({ name: "Sample", business_system_id: system.id });
    const source = project.id + ":machine";
    const target = project.id + ":operator";
    const graph = { nodes: [{ id: source, type: "machine" }, { id: target, type: "operator" }], edges: [{ source, target }] };
    const request = graphRequests(app.fetch, system.id);
    const initial = await request("", { graph });
    expect(initial.status).toBe(200);
    const activeReleaseId = initial.data.metadata.graphReleaseId as string;
    const baseline = ((await request("/releases")).data.items as Array<{ id: string; shadow?: unknown }>).find(({ id }) => id === activeReleaseId);
    expect(baseline?.shadow).toMatchObject({ state: "not_performed", reason: "no_completed_runs" });
    const bytes = new TextEncoder().encode("accepted material");
    const digest = await app.storage.blob.put(bytes);
    const record = app.store.addArtifact({ projectId: project.id, kind: "source.activation", ref: "material://sample", recordType: "material", status: "sealed",
      files: [{ ref: "cas://" + digest, digest }], metadata: {} });
    app.store.registerArtifactFiles(record.id, [{ position: 0, digest, size: bytes.length }]);
    const run = app.store.createBusinessRun(system.id)!;
    const machine = app.store.claimUnitRun(run.id, source, "sample-machine")!;
    app.store.completeUnitRun(machine.id, "completed", [record.ref]);
    const [operator] = app.store.listReadyUnitRuns(run.id, machine.id);
    expect(operator.inputs).toEqual([record.ref]);
    app.store.claimUnitRun(run.id, target, "sample-operator");
    app.store.completeUnitRun(operator.id, "completed", [record.ref]);
    expect(app.store.getBusinessRun(run.id)?.status).toBe("completed");
    await verifyRelease(request, graph, run.id, activeReleaseId, app.fetch, system.id);
    expect(app.store.listBusinessRunsWithUnits(system.id)).toHaveLength(1);
    expect(app.store.listBusinessSystemArtifacts(system.id)).toHaveLength(1);
  } finally {
    app.stop();
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("async graph publishing records coverage and keeps replay out of the production queue", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-async-graph-shadow-"));
  const app = createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", MAO_SQLITE_DSN: "sqlite://:memory:" }, dispatchers: {} });
  try {
    const store = await app.store;
    const system = await store.createBusinessSystem({ name: "Sample" });
    const project = await store.createProject({ businessSystemId: system.id, name: "Sample" });
    const source = "machine-sample";
    const target = "operator-sample";
    await store.createBusinessUnit({ id: source, kind: "machine", name: "Machine", status: "ready", businessSystemId: system.id, projectId: project.id, metadata: {} });
    await store.createBusinessUnit({ id: target, kind: "operator", name: "Operator", status: "ready", businessSystemId: system.id, projectId: project.id, metadata: {} });
    const graph = { nodes: [{ id: source, type: "machine" }, { id: target, type: "operator" }], edges: [{ source, target }] };
    const request = graphRequests(app.fetch, system.id);
    const initial = await request("", { graph });
    expect(initial.status).toBe(200);
    const bytes = new TextEncoder().encode("accepted material");
    const digest = await app.storage.blob.put(bytes);
    const record = await store.createArtifact({ projectId: project.id, kind: "source.activation", ref: "material://sample", recordType: "material", status: "sealed",
      files: [{ ref: "cas://" + digest, digest }], metadata: {} });
    await store.registerArtifactFiles(record.id, [{ position: 0, digest, size: bytes.length }]);
    const run = await store.createBusinessRun({ businessSystemId: system.id });
    const machine = (await store.claimUnitRun(run.id, source, "sample-machine"))!;
    await store.completeUnitRun(machine.id, "completed", [record.ref], undefined, "sample-machine");
    const operator = (await store.claimUnitRun(run.id, target, "sample-operator", [record.ref]))!;
    await store.completeUnitRun(operator.id, "completed", [record.ref], undefined, "sample-operator");
    expect((await store.getBusinessRun(run.id))?.status).toBe("completed");
    await verifyRelease(request, graph, run.id, initial.data.metadata.graphReleaseId as string, app.fetch, system.id);
    const extra = { id: "unsampled-machine", type: "machine" as const };
    await store.createBusinessUnit({ id: extra.id, kind: extra.type, name: "Extra machine", status: "ready", businessSystemId: system.id, projectId: project.id, metadata: {} });
    const uncovered = await request("/releases", { graph: { ...graph, nodes: [...graph.nodes, extra] } });
    expect(uncovered.data.shadow).toMatchObject({ state: "not_performed", reason: "incomplete_coverage", uncoveredUnitIds: [extra.id] });
    const changed = await request("/releases", { graph: { ...graph, edges: [] } });
    const publishPath = "/releases/" + changed.data.id + "/publish";
    const [issue] = changed.data.shadow.issues;
    const declared = { runId: issue.runId, unitId: issue.unitId, inputDigests: issue.inputDigests };
    const incorrect = await request(publishPath, { expectedInputChanges: [{ ...declared, inputDigests: [digest] }] });
    expect(incorrect).toMatchObject({ status: 409, data: { code: "GRAPH_SHADOW_FAILED" } });
    const accepted = await request(publishPath, { expectedInputChanges: [declared] });
    expect(accepted).toMatchObject({ status: 200, data: { shadow: {
      state: "not_performed", reason: "accepted_input_changes", acceptedInputChanges: [declared], uncoveredUnitIds: [target],
    } } });
    expect(await store.listBusinessRuns(system.id)).toHaveLength(1);
    expect(await store.listBusinessSystemArtifacts(system.id)).toHaveLength(1);
  } finally {
    await app.shutdown();
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
