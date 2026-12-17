import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/server";
import { createAsyncApp } from "../src/async-server";
import { openAsyncBusinessStore } from "../src/async-db";
import { factoryRunDispatchEvent } from "../src/factory-run";
import { closeAsyncStorage, createAsyncStorageProviders } from "../src/storage-factory";
import type { Artifact } from "../src/models";

function launch(app: { fetch(request: Request): Response | Promise<Response> }, systemId: string, body: object) {
  return app.fetch(new Request(`http://localhost/api/v1/business-systems/${systemId}/runs`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ dispatch: false, ...body }),
  }));
}

async function eventually<T>(read: () => T | Promise<T>, match: (value: T) => boolean): Promise<T> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const value = await read();
    if (match(value)) return value;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("Timed out waiting for factory line dispatch");
}

for (const provider of ["sync", "async"] as const) {
  test(`${provider} factory run input candidates follow authorized direct links and pin only the selected records`, async () => {
    const root = mkdtempSync(join(tmpdir(), "mao-factory-inputs-"));
    const sync = provider === "sync" ? createApp({ dbPath: ":memory:", legacyPath: ":memory:", storageRoot: root, dispatchWork: false }) : undefined;
    const app = sync ?? createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", MAO_SQLITE_DSN: "sqlite://:memory:" }, dispatchers: {} });
    const store = await app.store;
    const previousScopes = process.env.MAO_AUTH_SCOPES_JSON;
    const previousCsrf = process.env.MAO_CSRF_TOKEN;
    try {
      const create = async (name: string, hidden = false) => {
        const system = await store.createBusinessSystem({ name, metadata: { hidden } });
        const project = "createProject" in store
          ? await store.createProject({ businessSystemId: system.id, name }) : store.createIntake({ business_system_id: system.id, name });
        const id = `${project.id}:operator`;
        if ("createProject" in store) await store.createBusinessUnit({ id, businessSystemId: system.id, projectId: project.id, kind: "operator", name, status: "ready", metadata: {} });
        return { system: system.id, project: project.id, unit: id };
      };
      const source = await create("upstream");
      const target = await create("destination");
      const distant = await create("indirect");
      const hidden = await create("hidden", true);
      const link = { sourceSystemId: source.system, targetSystemId: target.system };
      await store.mutateFactoryLink(link, true);
      await store.mutateFactoryLink({ sourceSystemId: distant.system, targetSystemId: source.system }, true);
      await store.mutateFactoryLink({ sourceSystemId: hidden.system, targetSystemId: target.system }, true);
      const record = async (project: string, name: string, changes: Partial<Artifact> = {}) => {
        const value = { projectId: project, kind: "fixture.record", recordType: "material" as const, ref: `cas://${name}`, status: "sealed", title: name, metadata: {}, ...changes };
        return "addArtifact" in store ? store.addArtifact(value) : await store.createArtifact(value);
      };
      const completed = await record(source.project, "evidence-from-real-output");
      const provenance = await record(source.project, "historical-material", { producer: { operator: source.unit } });
      const artifact = await record(source.project, "historical-artifact", { recordType: "artifact" });
      const raw = await record(target.project, "local-raw-input");
      const laterOutput = await record(target.project, "local-later-output");
      await record(source.project, "raw-from-upstream");
      await record(source.project, "platform-source", { kind: "project.source", producer: { machine: source.unit } });
      await record(source.project, "activated-source", { kind: "source.activation", producer: { machine: source.unit } });
      await record(distant.project, "transitive-product", { recordType: "artifact" });
      await record(hidden.project, "hidden-product", { recordType: "artifact" });

      const markProduced = async (systemId: string, artifact: Artifact) => {
        const run = "addArtifact" in store ? store.createBusinessRun(systemId)! : await store.createBusinessRun({ businessSystemId: systemId, dispatch: false });
        const [unit] = await store.listUnitRuns(run.id);
        expect(await store.completeUnitRun(unit.id, "completed", [artifact.ref])).toBeDefined();
      };
      await markProduced(source.system, completed);
      const candidatePath = `/api/v1/business-systems/${target.system}/run-input-candidates`;
      const runPath = `/api/v1/business-systems/${target.system}/runs`;
      process.env.MAO_AUTH_SCOPES_JSON = JSON.stringify({
        owner: { role: "admin" },
        targetOnly: { role: "operator", business_systems: [target.system] },
        upstreamProject: { role: "operator", business_systems: [target.system], projects: [source.project] },
      });
      process.env.MAO_CSRF_TOKEN = "factory-input-fixture";
      const request = (token: string, path: string, input?: object) => app.fetch(new Request(`http://remote.example${path}`, {
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json", "x-mao-csrf": "factory-input-fixture" },
        ...(input ? { method: "POST", body: JSON.stringify({ dispatch: false, mode: "debug", ...input }) } : {}),
      }));
      const selected = `material://${completed.id}`;
      const candidate = await (await request("upstreamProject", candidatePath)).json() as {
        items: Array<{ ref: string; asset: { id: string; project_id: string } }>; raw_inputs: Array<{ id: string }>;
      };
      expect(candidate.items.map(({ ref }) => ref).sort()).toEqual([selected, `material://${provenance.id}`, `artifact://${artifact.id}`].sort());
      expect(candidate.items.find(({ ref }) => ref === selected)?.asset).toMatchObject({ id: completed.id, project_id: source.project });
      expect(candidate.raw_inputs.map(({ id }) => id).sort()).toEqual([raw.id, laterOutput.id].sort());
      expect(await (await request("targetOnly", candidatePath)).json()).toMatchObject({ items: [] });
      expect((await request("targetOnly", runPath, { upstream_inputs: [selected] })).status).toBe(409);
      expect((await request("upstreamProject", runPath, { inputs: [selected] })).status).toBe(400);
      await markProduced(target.system, laterOutput);
      const staleRaw = await request("owner", runPath, { raw_inputs: [`material://${laterOutput.id}`] });
      expect(staleRaw.status).toBe(409);
      expect(await staleRaw.json()).toMatchObject({ code: "RAW_INPUT_UNAVAILABLE" });
      const runResponse = await request("upstreamProject", runPath, { raw_inputs: [`material://${raw.id}`], upstream_inputs: [selected], inputs: ["unbound=retained"] });
      expect(runResponse.status).toBe(provider === "sync" ? 201 : 202);
      const run = await runResponse.json() as { id: string };
      expect((await store.listUnitRuns(run.id))[0].inputs).toEqual(["unbound=retained", `material://${raw.id}`, selected]);
      expect(await store.resolveBusinessRunMaterialRefs(target.system, run.id, [selected])).toMatchObject([{ ref: selected, upstream: true, record: { id: completed.id } }]);
      expect(await store.resolveBusinessRunMaterialRefs(target.system, "unrelated-run", [selected])).toEqual([{ ref: selected, record: undefined }]);
      await store.updateBusinessSystemControl(source.system, { status: "disabled" });
      const disabled = await (await request("owner", candidatePath)).json() as typeof candidate;
      expect(disabled.items.find(({ ref }) => ref === selected)).toEqual(candidate.items.find(({ ref }) => ref === selected));
      await store.mutateFactoryLink(link, false);
      expect(await (await request("owner", candidatePath)).json()).toMatchObject({ items: [] });
      const stale = await request("owner", runPath, { upstream_inputs: [selected] });
      expect(stale.status).toBe(409);
      expect(await stale.json()).toMatchObject({ code: "UPSTREAM_INPUT_UNAVAILABLE" });
    } finally {
      if (previousScopes === undefined) delete process.env.MAO_AUTH_SCOPES_JSON; else process.env.MAO_AUTH_SCOPES_JSON = previousScopes;
      if (previousCsrf === undefined) delete process.env.MAO_CSRF_TOKEN; else process.env.MAO_CSRF_TOKEN = previousCsrf;
      await app.shutdown();
      rmSync(root, { recursive: true, force: true });
    }
  });
}

test("sync factory start recovers the original chain and dispatches each source-target pair once", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-sync-factory-run-"));
  const config = { dbPath: join(root, "business.sqlite"), legacyPath: ":memory:", storageRoot: root };
  let app = createApp({ ...config, dispatchWork: false });
  try {
    const create = (name: string, metadata = {}) => {
      const system = app.store.createBusinessSystem({ name, metadata });
      app.store.createBusinessUnit({ id: name + "-operator", businessSystemId: system.id, kind: "operator", name, status: "ready", metadata: {} });
      return system.id;
    };
    const [source, next, added] = ["source", "next", "added"].map((name) => create(name));
    const unaccepted = create("unaccepted", { portability: { state: "needs_acceptance" } });
    const denied = await launch(app, unaccepted, { mode: "start" });
    expect(denied.status).toBe(409);
    expect(await denied.json()).toMatchObject({ code: "BUSINESS_ACCEPTANCE_REQUIRED" });
    const link = { sourceSystemId: source, targetSystemId: next };
    app.store.mutateFactoryLink(link, true);
    app.store.mutateFactoryLink({ sourceSystemId: source, targetSystemId: unaccepted }, true);
    for (const input of [{ mode: "debug", metadata: { factoryMode: "start" } }, { metadata: { factoryMode: "start" } }]) {
      const response = await launch(app, source, input);
      expect(response.status).toBe(201);
      const run = await response.json() as { id: string; metadata: Record<string, unknown> };
      expect(run.metadata.factoryMode).toBe("mode" in input ? "debug" : undefined);
      expect(app.store.completeUnitRun(app.store.listUnitRuns(run.id)[0].id, "completed")).toBeDefined();
      expect(app.store.listPendingFactoryRunContinuations(run.id)).toEqual([]);
    }
    const failed = await (await launch(app, source, { mode: "start" })).json() as { id: string };
    expect(app.store.completeUnitRun(app.store.listUnitRuns(failed.id)[0].id, "failed")).toBeDefined();
    expect(app.store.listPendingFactoryRunContinuations(failed.id)).toEqual([]);
    const response = await launch(app, source, { mode: "start" });
    expect(response.status).toBe(201);
    const started = await response.json() as { id: string };
    expect(app.store.listPendingFactoryRunContinuations(started.id)).toEqual([]);
    app.store.mutateFactoryLink(link, false);
    app.store.mutateFactoryLink({ sourceSystemId: source, targetSystemId: added }, true);
    expect(app.store.completeUnitRun(app.store.listUnitRuns(started.id)[0].id, "completed", ["material://source-output"])).toBeDefined();
    await app.shutdown();

    app = createApp(config);
    app.recoverQueuedWork();
    const [child] = await eventually(() => app.store.listBusinessRuns(next), (runs) => runs.length === 1);
    app.recoverQueuedWork();
    expect(app.store.listBusinessRuns(next)).toHaveLength(1);
    expect(app.store.listBusinessRuns(added)).toEqual([]);
    expect(child).toMatchObject({ trigger: "factory-line", metadata: { factoryMode: "start" } });
    expect(app.store.listUnitRuns(child.id)[0].inputs).toEqual([]);
    const outcomes = app.store.eventsAfter(0).filter(({ type }) => type === factoryRunDispatchEvent)
      .map(({ data }) => data as { targetSystemId: string });
    expect(outcomes.find(({ targetSystemId }) => targetSystemId === next))
      .toMatchObject({ sourceRunId: started.id, childRunId: child.id, status: "started" });
    expect(outcomes.find(({ targetSystemId }) => targetSystemId === unaccepted))
      .toMatchObject({ sourceRunId: started.id, status: "failed", reason: "BUSINESS_ACCEPTANCE_REQUIRED" });
  } finally {
    await app.shutdown();
    rmSync(root, { recursive: true, force: true });
  }
});

test("async factory start wakes successors after commit and records target admission failures", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-async-factory-run-"));
  const dispatched: string[] = [];
  const app = createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", MAO_SQLITE_DSN: "sqlite://:memory:" },
    dispatchers: { operator: (runId) => { dispatched.push(runId); } } });
  try {
    const store = await app.store;
    const make = async (name: string, options: { status?: "disabled" | "archived"; needsAcceptance?: boolean } = {}) => {
      const system = await store.createBusinessSystem({ name, status: options.status,
        metadata: options.needsAcceptance ? { portability: { state: "needs_acceptance" } } : {} });
      await store.createBusinessUnit({ id: name + "-operator", businessSystemId: system.id, kind: "operator", name, status: "ready", metadata: {} });
      return system.id;
    };
    const source = await make("source");
    const next = await make("next");
    const last = await make("last");
    const added = await make("added");
    const disabled = await make("disabled");
    const archived = await make("archived");
    const unaccepted = await make("unaccepted", { needsAcceptance: true });
    for (const targetSystemId of [next, disabled, archived, unaccepted]) {
      await store.mutateFactoryLink({ sourceSystemId: source, targetSystemId }, true);
    }
    await store.mutateFactoryLink({ sourceSystemId: next, targetSystemId: last }, true);
    await store.db.query("UPDATE business_systems SET status='disabled' WHERE id=?").run(disabled);
    await store.db.query("UPDATE business_systems SET status='archived' WHERE id=?").run(archived);
    for (const input of [{ mode: "debug" }, { metadata: { factoryMode: "start" } }]) {
      const result = await launch(app, source, input);
      expect(result.status).toBe(202);
      const run = await result.json() as { id: string; metadata: Record<string, unknown> };
      expect(run.metadata.factoryMode).toBe("mode" in input ? "debug" : undefined);
      expect(await store.completeUnitRun((await store.listUnitRuns(run.id))[0].id, "completed")).toBeDefined();
      expect(await store.listPendingFactoryRunContinuations(run.id)).toEqual([]);
    }
    const result = await launch(app, source, { mode: "start" });
    expect(result.status).toBe(202);
    const started = await result.json() as { id: string };
    expect(await store.listPendingFactoryRunContinuations(started.id)).toEqual([]);
    expect(await store.completeUnitRun((await store.listUnitRuns(started.id))[0].id, "completed")).toBeDefined();
    const outcomes = await eventually(async () => (await store.eventsAfter()).filter(({ type }) => type === factoryRunDispatchEvent),
      (events) => events.length === 4);
    await app.recoverQueuedWork();
    const [child] = await store.listBusinessRuns(next);
    expect(await store.listBusinessRuns(next)).toHaveLength(1);
    expect(dispatched).toContain(child.id);
    const byTarget = new Map(outcomes.map(({ data }) => {
      const result = data as { targetSystemId: string };
      return [result.targetSystemId, result];
    }));
    expect(byTarget.get(next)).toMatchObject({ status: "started", childRunId: child.id });
    expect(byTarget.get(disabled)).toMatchObject({ status: "failed", reason: "BUSINESS_SYSTEM_DISABLED" });
    expect(byTarget.get(archived)).toMatchObject({ status: "failed", reason: "BUSINESS_SYSTEM_ARCHIVED" });
    expect(byTarget.get(unaccepted)).toMatchObject({ status: "failed", reason: "BUSINESS_ACCEPTANCE_REQUIRED" });
    await store.mutateFactoryLink({ sourceSystemId: next, targetSystemId: last }, false);
    await store.mutateFactoryLink({ sourceSystemId: next, targetSystemId: added }, true);
    await store.mutateFactoryLink({ sourceSystemId: source, targetSystemId: next }, false);
    await store.mutateFactoryLink({ sourceSystemId: next, targetSystemId: source }, true);
    expect(await store.completeUnitRun((await store.listUnitRuns(child.id))[0].id, "completed")).toBeDefined();
    const [tail] = await eventually(() => store.listBusinessRuns(last), (runs) => runs.length === 1);
    expect(tail.trigger).toBe("factory-line");
    expect(await store.listBusinessRuns(added)).toEqual([]);
    expect(await store.listBusinessRuns(source)).toHaveLength(3);
  } finally {
    await app.shutdown();
    rmSync(root, { recursive: true, force: true });
  }
});

test("sync factory joins freeze per target, record failed sources and resume missing inputs only once", () => checkJoins("sync"));
test("async factory joins freeze per target, record failed sources and resume missing inputs only once", () => checkJoins("async"));

test("factory history keeps authorized input waits reachable beyond the first 200 rows", async () => {
  for (const mode of ["sync", "async"]) {
    const root = mkdtempSync(join(tmpdir(), "mao-wait-window-"));
    const app = mode === "sync"
      ? createApp({ storageRoot: root, dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false })
      : createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", MAO_SQLITE_DSN: "sqlite://:memory:" }, dispatchers: {} });
    try {
      const store = await app.store;
      const { id: destination } = await store.createBusinessSystem({ name: "Destination" });
      const { id: visible } = await store.createBusinessSystem({ name: "Visible" });
      const { id: hidden } = await store.createBusinessSystem({ name: "Hidden" });
      const run = store.db.query("INSERT INTO business_runs(id,business_system_id,status,trigger,created_at,updated_at) VALUES (?,?,'completed','test',?,?)");
      const plan = store.db.query("INSERT INTO factory_run_plans(root_run_id,edges) VALUES (?,?)");
      const continuation = store.db.query("INSERT INTO factory_run_continuations(source_run_id,target_system_id,root_run_id,status) VALUES (?,?,?,?)");
      const time = new Date().toISOString();
      for (let i = 0; i <= 201; i++) {
        const id = "input-" + String(i).padStart(3, "0");
        const source = i < 2 ? visible : hidden;
        await run.run(id, source, time, time);
        await plan.run(id, JSON.stringify([{ source_system_id: source, target_system_id: destination }]));
        await continuation.run(id, destination, id, i === 0 ? "failed" : "waiting_inputs");
      }
      const mine = await store.factoryContinuations(destination, id => id !== hidden);
      expect(mine.map(row => row.sourceRunId)).toEqual(["input-001", "input-000"]);
      const all = await store.factoryContinuations(destination, () => true);
      expect(all.filter(row => row.status === "waiting_inputs")).toHaveLength(201);
    } finally {
      await app.shutdown();
      rmSync(root, { recursive: true, force: true });
    }
  }
});

async function checkJoins(provider: "sync" | "async") {
  const root = mkdtempSync(join(tmpdir(), "mao-factory-joins-"));
  const sync = provider === "sync" ? createApp({ dbPath: ":memory:", legacyPath: ":memory:", storageRoot: root, dispatchWork: false }) : undefined;
  const app = sync ?? createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", MAO_SQLITE_DSN: "sqlite://:memory:" }, dispatchers: { operator() {} } });
  const store = await app.store;
  try {
    const make = async (name: string) => {
      const system = await store.createBusinessSystem({ name });
      await store.createBusinessUnit({ id: name, name, businessSystemId: system.id, kind: "operator", status: "ready", metadata: {} });
      return system.id;
    };
    const start = async (source: string, policy?: string) => {
      const response = await launch(app, source, { mode: "start", factory_join: policy });
      expect(response.status).toBe(sync ? 201 : 202);
      return (await response.json() as { id: string }).id;
    };
    const finish = async (runId: string, status: "completed" | "failed" = "completed") => {
      const [unit] = await store.listUnitRuns(runId);
      expect((await store.completeUnitRun(unit.id, status))?.status).toBe(status);
      // Simulate the recovery loop competing with a committed-event notification.
      for (const row of await store.listPendingFactoryRunContinuations(runId)) {
        await store.resolveFactoryRunContinuation(runId, row.targetSystemId, { metadata: {} });
      }
    };
    const a = await make("first"), b = await make("left"), c = await make("right"), d = await make("destination");
    for (const [sourceSystemId, targetSystemId] of [[a, b], [a, c], [b, d], [c, d]]) {
      await store.mutateFactoryLink({ sourceSystemId, targetSystemId }, true);
    }
    const setJoin = (factory_join: string) => app.fetch(new Request("http://localhost/api/v1/business-systems/" + d, {
      method: "PATCH", body: JSON.stringify({ factory_join }), headers: { "content-type": "application/json" },
    }));
    const history = async () => {
      const response = await app.fetch(new Request("http://localhost/api/v1/business-systems/" + d + "/continuations"));
      expect(response.status).toBe(200);
      return await response.json() as { factory_join: string; items: { rootRunId: string; sourceRunId: string; sourceSystemName: string; status: string; policy: string; sourceRunIds: string[] }[] };
    };
    expect((await setJoin("invalid")).status).toBe(400);
    expect((await history()).factory_join).toBe("per_source");
    expect((await setJoin("all_success")).status).toBe(200);
    const all = await start(a);
    expect((await setJoin("any_success")).status).toBe(200);
    await finish(all);
    const [left] = await store.listBusinessRuns(b), [right] = await store.listBusinessRuns(c);
    await finish(left.id);
    expect(await store.listBusinessRuns(d)).toHaveLength(0);
    expect((await history()).items.find(row => row.sourceRunId === left.id)).toMatchObject({ status: "waiting_join", policy: "all_success" });
    await finish(right.id, "failed");
    expect((await history()).items.find(row => row.sourceRunId === right.id)).toMatchObject({ status: "failed", reason: "FACTORY_SOURCE_FAILED" });
    expect(await store.listBusinessRuns(d)).toHaveLength(0);
    await store.retryBusinessRun(right.id);
    await finish(right.id);
    expect(await store.listBusinessRuns(d)).toHaveLength(1);
    const joined = (await history()).items.find(row => row.status === "started")!;
    expect(joined.policy).toBe("all_success");
    expect(joined.sourceRunIds.sort()).toEqual([left.id, right.id].sort());
    expect(await store.factoryContinuations(d, systemId => systemId !== b)).toEqual([]);

    const branches = async (rootRunId: string) => {
      await finish(rootRunId);
      const rows = (await history()).items.filter(row => row.rootRunId === rootRunId);
      expect(rows).toHaveLength(2);
      return rows.map(row => row.sourceRunId);
    };
    const [x, y] = await branches(await start(a));
    await finish(x);
    expect(await store.listBusinessRuns(d)).toHaveLength(2);
    await finish(y);
    expect(await store.listBusinessRuns(d)).toHaveLength(2);
    const [v, w] = await branches(await start(a, "per_source"));
    await finish(v);
    await finish(w);
    expect(await store.listBusinessRuns(d)).toHaveLength(4);

    await store.updateBusinessSystemMetadata(d, { graph: { nodes: [{ id: "destination" }],
      inputSchema: { properties: { count: { type: "integer", minimum: 1 } }, required: ["count"] } } });
    const waiting = await start(a);
    const [first, second] = await branches(waiting);
    await finish(first);
    await finish(second);
    const blocked = (await history()).items.filter(row => row.rootRunId === waiting && row.status === "waiting_inputs");
    expect(blocked).toHaveLength(1);
    expect(blocked[0]).toMatchObject({ sourceRunId: first, policy: "any_success", reason: "FACTORY_INPUT_REQUIRED" });
    expect(blocked[0].sourceSystemName).toMatch(/^(left|right)$/);
    expect(await store.listPendingFactoryRunContinuations(first)).toEqual([]);
    const recycleSource = async (source: string, during: () => Promise<void>) => {
      const owner = (await store.getBusinessRun(source))!.businessSystemId;
      const name = (await store.getBusinessSystem(owner))!.name;
      const endpoint = "http://localhost/api/v1/business-systems/" + owner;
      expect((await app.fetch(new Request(endpoint, { method: "DELETE", headers: { "content-type": "application/json" },
        body: JSON.stringify({ scope: "unit_and_projects", confirmation: "Confirm delete " + name }) }))).status).toBe(200);
      await during();
      expect((await app.fetch(new Request(endpoint + "/restore", { method: "POST" }))).status).toBe(200);
    };
    await recycleSource(first, async () => {
      expect((await history()).items.some(row => row.sourceRunId === first)).toBe(false);
    });
    expect((await history()).items.find(row => row.sourceRunId === first)?.status).toBe("waiting_inputs");
    const resume = (count?: number) => launch(app, d, { mode: "start", continuation: { sourceRunId: first },
      parameters: count === undefined ? undefined : { count } });
    expect((await resume()).status).toBe(400);
    expect((await resume(0)).status).toBe(400);
    const resumed = await Promise.all([resume(2), resume(3)]);
    expect(resumed.map(result => result.status).sort()).toEqual([sync ? 201 : 202, 409]);
    const child = await resumed.find(result => result.ok)!.json() as { id: string };
    expect((await store.listUnitRuns(child.id))[0].inputs).toEqual([resumed[0].ok ? "count=2" : "count=3"]);
    expect((await history()).items.find(row => row.sourceRunId === first)).toMatchObject({ childRunId: child.id, status: "started" });
    expect(await store.listBusinessRuns(d)).toHaveLength(5);
    await store.updateBusinessSystemMetadata(d, { graph: { nodes: [{ id: "destination" }], edges: [] } });
    const interrupted = await start(a, "all_success");
    const [early, later] = await branches(interrupted);
    await finish(early);
    await recycleSource(early, async () => {
      await finish(later);
      expect((await history()).items.find(row => row.sourceRunId === later)?.status).toBe("waiting_join");
      expect(await store.listBusinessRuns(d)).toHaveLength(5);
    });
    // The synchronous fixture disables automatic dispatch. Its committed work must survive for recovery.
    if (sync) expect((await store.listPendingFactoryRunContinuations(early)).map(row => row.targetSystemId)).toEqual([d]);
    for (const row of await store.listPendingFactoryRunContinuations(early)) {
      await store.resolveFactoryRunContinuation(early, row.targetSystemId, { metadata: {} });
    }
    const restored = (await history()).items.filter(row => row.rootRunId === interrupted);
    expect(restored.map(row => row.status).sort()).toEqual(["skipped", "started"]);
    expect(restored.find(row => row.status === "started")?.sourceRunIds.sort()).toEqual([early, later].sort());
    expect(await store.listBusinessRuns(d)).toHaveLength(6);

    await store.updateBusinessSystemMetadata(d, { graph: { nodes: [{ id: "destination" }],
      inputSchema: { properties: { count: { type: "integer" } }, required: ["count"] } } });
    const held = await start(a, "all_success");
    const [contributor, claimant] = await branches(held);
    await finish(contributor);
    await finish(claimant);
    const completeJoin = () => launch(app, d, { mode: "start", continuation: { sourceRunId: claimant }, parameters: { count: 4 } });
    const waitingRow = () => history().then(data => data.items.find(row => row.rootRunId === held && row.status === "waiting_inputs"));
    expect((await waitingRow())?.sourceRunIds.sort()).toEqual([claimant, contributor].sort());
    await recycleSource(contributor, async () => {
      expect((await completeJoin()).status).toBe(409);
      expect((await history()).items.some(row => row.sourceRunIds.includes(contributor))).toBe(false);
      expect(await store.listBusinessRuns(d)).toHaveLength(6);
    });
    expect((await waitingRow())?.sourceRunIds.sort()).toEqual([claimant, contributor].sort());
    expect((await completeJoin()).status).toBe(sync ? 201 : 202);
    expect((await completeJoin()).status).toBe(409);
    expect(await store.listBusinessRuns(d)).toHaveLength(7);
  } finally {
    await app.shutdown();
    rmSync(root, { recursive: true, force: true });
  }
}

test("factory input waits survive recovery and resume after restart with the original plan", { timeout: 30_000 }, async () => {
  for (const mode of ["sync", "async"] as const) {
    const root = mkdtempSync(join(tmpdir(), "mao-factory-input-restart-"));
    const dbPath = join(root, "factory.db");
    const open = () => mode === "sync"
      ? createApp({ dbPath, legacyPath: ":memory:", storageRoot: root })
      : createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", MAO_SQLITE_DSN: "sqlite://" + dbPath }, dispatchers: { operator() {} } });
    let app = open();
    try {
      const store = await app.store;
      const a = await store.createBusinessSystem({ name: "A" });
      const b = await store.createBusinessSystem({ name: "B" });
      const c = await store.createBusinessSystem({ name: "C" });
      for (const unit of [a, b, c]) {
        await store.createBusinessUnit({ id: unit.name, name: unit.name, kind: "operator", businessSystemId: unit.id, status: "ready", metadata: {} });
      }
      await store.createBusinessUnit({ id: "machineB", name: "machineB", kind: "machine", businessSystemId: b.id, status: "ready", metadata: {} });
      const inputs = [{ portId: "source", materialKind: "text", schema: { type: "string" } }];
      const outputs = [{ portId: "report", artifactKind: "report", phaseKey: "report", schema: {}, acceptance: { required: true } }];
      await store.updateBusinessSystemMetadata(b.id, { productionArchitecture: {
        schemaVersion: "mao.business-architecture/1", systemId: b.id, revisionId: "v1", systemInputs: inputs, systemOutputs: outputs, conversions: [],
        units: [{ systemId: b.id, unitId: "report", stageKey: "report", name: "B", purpose: "report", primaryOperatorId: "B",
          primaryMachineId: "machineB", inputs, outputs, retryBoundary: "unit", archivePolicy: "retain",
          automation: { preferredMode: "script", replacementMode: "script", replaceable: true, deterministicInput: true } }],
      } });
      await store.mutateFactoryLink({ sourceSystemId: a.id, targetSystemId: b.id }, true);
      const tail = { sourceSystemId: b.id, targetSystemId: c.id };
      await store.mutateFactoryLink(tail, true);
      const source = await (await launch(app, a.id, { mode: "start", factory_join: "all_success" })).json() as { id: string };
      await store.completeUnitRun((await store.listUnitRuns(source.id))[0].id, "completed");
      await app.recoverQueuedWork();
      await eventually(() => store.factoryContinuations(b.id, () => true), rows => rows[0]?.status === "waiting_inputs");
      await store.mutateFactoryLink(tail, false);
      await app.shutdown();
      app = open();
      const reopened = await app.store;
      for (let iteration = 0; iteration < 3; iteration++) await app.recoverQueuedWork();
      expect(await reopened.listPendingFactoryRunContinuations(source.id)).toHaveLength(0);
      expect(await reopened.listBusinessRuns(b.id)).toHaveLength(0);
      const receipts = (await reopened.eventsAfter(0)).filter(event => event.type === factoryRunDispatchEvent);
      expect(receipts).toHaveLength(1);
      expect(receipts[0].data).toMatchObject({ sourceRunId: source.id, status: "waiting_inputs" });
      const response = await launch(app, b.id, { mode: "start", continuation: { sourceRunId: source.id }, parameters: { source: "sample" } });
      expect(response.status).toBe(mode === "sync" ? 201 : 202);
      const child = await response.json() as { id: string };
      expect((await reopened.listUnitRuns(child.id))[0].inputs).toEqual(["source=sample"]);
      expect((await reopened.factoryContinuations(c.id, () => true))[0]).toMatchObject({
        rootRunId: source.id, sourceRunId: child.id, policy: "all_success",
      });
    } finally {
      await app.shutdown();
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test("async recovery persists the successor and receipt across repeated control-plane startups", { timeout: 30_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-async-factory-restart-"));
  const env = { MAO_STORAGE_MODE: "local", MAO_SQLITE_DSN: `sqlite://${join(root, "factory.db")}` };
  try {
    const storage = createAsyncStorageProviders({ root, env });
    let sourceRunId: string;
    let targetSystemId: string;
    try {
      const store = await openAsyncBusinessStore(storage);
      const create = async (name: string) => {
        const system = await store.createBusinessSystem({ name });
        await store.createBusinessUnit({ id: name + "-operator", businessSystemId: system.id, kind: "operator", name, status: "ready", metadata: {} });
        return system.id;
      };
      const sourceSystemId = await create("source");
      targetSystemId = await create("target");
      await store.mutateFactoryLink({ sourceSystemId, targetSystemId }, true);
      const source = await store.createBusinessRun({ businessSystemId: sourceSystemId, factory: { mode: "start" }, dispatch: false });
      sourceRunId = source.id;
      expect(await store.completeUnitRun((await store.listUnitRuns(source.id))[0].id, "completed")).toBeDefined();
      expect(await store.listPendingFactoryRunContinuations(sourceRunId)).toHaveLength(1);
    } finally {
      await closeAsyncStorage(storage);
    }
    for (let startup = 0; startup < 2; startup += 1) {
      const app = createAsyncApp({ root, env, dispatchers: { operator() {} } });
      try {
        await app.recoverQueuedWork();
        const store = await app.store;
        const children = await store.listBusinessRuns(targetSystemId);
        expect(children).toHaveLength(1);
        const receipts = (await store.eventsAfter()).filter(({ type }) => type === factoryRunDispatchEvent);
        expect(receipts).toHaveLength(1);
        expect(receipts[0].data).toMatchObject({ sourceRunId, childRunId: children[0].id, status: "started" });
      } finally {
        await app.shutdown();
      }
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
