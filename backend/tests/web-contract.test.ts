import { expect, test } from "bun:test";
import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { createApp } from "../src/server";
import { createAsyncApp } from "../src/async-server";
import { foremanDiagnosticQueries, foremanTurnDiagnostics } from "../src/foreman-tool-diagnostics";

test("Foreman question answers can append to a completed session", async () => {
  const app = createApp({ dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false });
  try {
    const system = app.store.createBusinessSystem({ name: "Question continuation" });
    const originalTask = app.store.enqueueForemanTalk({ body: "请确认配置", metadata: { business_system_id: system.id } });
    const original = originalTask.envelope;
    expect(app.store.claimForemanMessage(original.id)).toBeDefined();
    app.store.finishForemanTurn(original.id, { reply: { body: "请选择一个方案", metadata: { inbox_id: original.id } } });
    const response = await app.fetch(new Request("http://localhost/api/web/talk", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: "请确认配置\n方案 A", business_system_id: system.id, append_to_inbox_id: original.id }),
    }));
    expect(response.status).toBe(202);
    const result = await response.json();
    expect(result.message.metadata.append_to_inbox_id).toBe(original.id);
    expect(result.foremanTurn.id).toBe(original.id);
    expect(app.store.listForemanTurns([originalTask.message.id])).toHaveLength(1);
  } finally { app.stop(); }
});

test("scoped Foreman history recovers old replies and pages past the global log window", async () => {
  const app = createApp({ dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false });
  try {
    const system = app.store.createBusinessSystem({ name: "Foreman history" });
    const other = app.store.createBusinessSystem({ name: "Other history" });
    const enqueue = (systemId: string) => app.store.enqueueForemanTalk({ body: "Start", metadata: { business_system_id: systemId } }).envelope;
    const turn = enqueue(system.id);
    const unrelated = enqueue(other.id);
    const reply = app.store.addTalkMessage({ role: "foreman", body: "Saved reply", metadata: { inbox_id: turn.id } });
    const project = app.store.createIntake({ name: "Scoped project", business_system_id: system.id });
    const newTurn = app.store.enqueueForemanTalk({
      body: "Project request", metadata: { business_system_id: system.id, project_id: project.id },
    }).envelope;
    expect(app.store.claimForemanMessage(newTurn.id)).toBeDefined();
    app.store.finishForemanTurn(newTurn.id, {
      reply: { body: "Scoped reply", metadata: { business_system_id: other.id } },
    });
    for (let index = 0; index < 205; index++) {
      app.store.appendEvent("foreman.reply.delta", { inboxId: turn.id, text: String(index), raw: "private trace" });
    }
    app.store.appendEvent("foreman.session.tool.started", { inboxId: turn.id, toolName: "First tool" });
    app.store.appendEvent("foreman.session.tool.finished", { inboxId: unrelated.id, toolName: "Unrelated tool" });
    for (let index = 0; index < 55; index++) app.store.appendEvent("operator.progress", { index });

    const talk = await app.fetch(new Request(`http://localhost/api/web/talk?business_system_id=${system.id}`));
    const messages = await talk.json();
    expect(messages).toContainEqual(reply);
    expect(messages.find((item: { body: string }) => item.body === "Scoped reply")?.metadata).toEqual({
      inbox_id: newTurn.id, business_system_id: system.id, project_id: project.id,
    });
    const timeline = `http://localhost/api/web/foreman/timeline?business_system_id=${system.id}&inboxId=${turn.id}&inboxId=${unrelated.id}`;
    const first = await (await app.fetch(new Request(timeline))).json();
    expect(first.items).toHaveLength(200);
    expect(first.items[0].data).toEqual({ inboxId: turn.id, text: "0" });
    expect(first.hasMore).toBe(true);
    const second = await (await app.fetch(new Request(`${timeline}&after=${first.cursor}`))).json();
    expect(second.items).toHaveLength(6);
    expect(second.items.at(-1).data).toMatchObject({ toolName: "Harness Tool", diagnosticSource: "harness_tool" });
    expect(second.hasMore).toBe(false);
    app.store.appendEvent("foreman.session.permission.mode", { inboxId: turn.id, permissionMode: "read-only" });
    const rejected = app.store.appendEvent("foreman.session.tool.finished", {
      inboxId: turn.id, toolCallId: "guardian_assessment:fixture", toolStatus: "failed",
      toolName: "private title", text: "private response", raw: { command: "private args" },
    });
    for (let index = 0; index < 105; index++) {
      app.store.appendEvent("foreman.session.tool.finished", { inboxId: turn.id, toolStatus: "completed" });
    }
    app.store.appendEvent("foreman.session.tool.finished", { inboxId: unrelated.id, toolStatus: "failed", text: "unrelated" });
    const queries = foremanDiagnosticQueries();
    const args = [turn.createdAt, turn.id, turn.id];
    const diagnostic = foremanTurnDiagnostics([...app.store.db.query(queries.mode).all(...args), ...app.store.db.query(queries.failures).all(...args)], turn.id);
    expect(diagnostic).toEqual({ permissionMode: "read-only", failures: [
      { seq: rejected.seq, at: rejected.createdAt, source: "codex_guardian", status: "failed" },
    ] });
    const stream = await app.fetch(new Request(`http://localhost/api/v1/events?cursor=${rejected.seq - 1}&business_system_id=${system.id}`));
    const reader = stream.body!.getReader();
    try {
      await reader.read();
      const payload = new TextDecoder().decode((await reader.read()).value);
      expect(payload).toContain('"diagnosticSource":"codex_guardian"');
      expect(payload).not.toContain("private");
    } finally { await reader.cancel(); }
  } finally { app.stop(); }
});

test("web graph validates scope, workarea and edge kinds", async () => {
  const app = createApp({ dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false });
  try {
    const system = app.store.createBusinessSystem({ name: "Graph contract" });
    expect((await app.fetch(new Request("http://localhost/api/web/graph?scope=unknown"))).status).toBe(400);
    expect((await app.fetch(new Request("http://localhost/api/web/graph?scope=workarea"))).status).toBe(400);
    expect((await app.fetch(new Request("http://localhost/api/web/graph?scope=workarea&workarea=missing"))).status).toBe(404);
    const project = app.store.createIntake({ business_system_id: system.id, name: "Project", repo_url: "https://example.test/project.git" });
    const secondProject = app.store.createIntake({ business_system_id: system.id, name: "Second project" });
    const projected = await app.fetch(new Request(`http://localhost/api/web/graph?scope=workarea&workarea=${system.id}`));
    const { nodes } = await projected.json() as { nodes: Array<{ group: string; position: { x: number; y: number } }> };
    expect(new Set(nodes.map(({ group }) => group))).toEqual(new Set([project.id, secondProject.id]));
    expect(nodes).toHaveLength(4);
    expect(new Set(nodes.map(({ position }) => JSON.stringify(position))).size).toBe(4);
    const dangling = await app.fetch(new Request(`http://localhost/api/v1/business-systems/${system.id}/graph`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ graph: { nodes: [{ id: `${project.id}:operator` }, { id: "ghost" }], edges: [{ source: "ghost", target: `${project.id}:operator` }] } }),
    }));
    expect(dangling.status).toBe(400);
    const result = await app.fetch(new Request(`http://localhost/api/v1/business-systems/${system.id}/graph`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ graph: { nodes: [{ id: `${project.id}:operator` }], edges: [{ source: `${project.id}:operator`, target: `${project.id}:operator`, kind: "invalid" }] } }),
    }));
    expect(result.status).toBe(400);
  } finally { app.stop(); }
});

test("factory details select the latest visible run and completed artifact independently on both stores", async () => {
  const oldScopes = process.env.MAO_AUTH_SCOPES_JSON;
  for (const asynchronous of [false, true]) {
    const root = mkdtempSync(join(tmpdir(), "mao-factory-details-"));
    const app = asynchronous ? createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", MAO_SQLITE_DSN: "sqlite://:memory:" } })
      : createApp({ dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false });
    try {
      const store = await app.store;
      const { db } = store;
      const system = await store.createBusinessSystem({ name: "Visible results" });
      const project = async (name: string) => {
        const record = "createProject" in store ? await store.createProject({ businessSystemId: system.id, name })
          : store.createIntake({ business_system_id: system.id, name, skip_default_units: true });
        await store.createBusinessUnit({ id: name, businessSystemId: system.id, kind: "operator", projectId: record.id,
          name, status: "ready", metadata: {} });
        return record.id;
      };
      const own = await project("own");
      const other = await project("sibling");
      process.env.MAO_AUTH_SCOPES_JSON = JSON.stringify({
        whole: { role: "viewer", business_systems: [system.id] }, viewer: { role: "viewer", projects: [own] },
      });
      const metadata = async (token: string, path = "/api/web/graph?scope=factory") => {
        const response = await app.fetch(new Request("http://localhost" + path, { headers: { authorization: "Bearer " + token } }));
        expect(response.status).toBe(200);
        const result = await response.json();
        return (result.graph?.factory ?? result).nodes[0].metadata;
      };
      const at = (day: number) => `2026-01-${String(day).padStart(2, "0")}T00:00:00.000Z`;
      const run = async (id: string, day: number, status: string) => {
        await db.query("INSERT INTO business_runs(id,business_system_id,status,trigger,created_at,updated_at) VALUES (?,?,?,'web',?,?)")
          .run(id, system.id, status, at(day), at(20-day));
      };
      const unit = async (runId: string, unitId: string, status: string, outputs: string[] = []) => {
        await db.query("INSERT INTO unit_runs(id,run_id,unit_id,status,outputs,created_at,updated_at) VALUES (?,?,?,?,?,?,?)")
          .run(runId + ":" + unitId, runId, unitId, status, JSON.stringify(outputs), at(1), at(1));
      };
      const artifact = async (id: string, projectId: string, day: number, fields: Record<string, unknown>) => {
        await db.query("INSERT INTO artifacts(id,project_id,kind,ref,metadata,created_at) VALUES (?,?,'report',?,?,?)")
          .run(id, projectId, "private://" + id, JSON.stringify(fields), at(day));
        return "artifact://" + id;
      };
      expect(await metadata("whole")).not.toHaveProperty("recent_status");
      expect(await metadata("viewer")).not.toHaveProperty("latest");
      await run("first", 1, "completed");
      await unit("first", "own", "completed", [
        await artifact("old", own, 1, { title: "Older" }),
        await artifact("report", own, 2, { record_type: "artifact", title: 4, summary: "Results token=private-token" }),
        await artifact("draft", own, 4, { status: "draft", title: "Draft" }),
        await artifact("input", own, 5, { recordType: "material", title: "Input" }),
      ]);
      await artifact("unclaimed", own, 7, { title: "Unclaimed" });
      await unit("first", "sibling", "completed", [
        await artifact("other", other, 3, { recordType: "artifact", title: "Sibling", summary: "Hidden summary" }),
      ]);
      const completed = await metadata("viewer", "/api/web/bootstrap");
      expect(completed).toMatchObject({ recent_status: "completed", latest: "Results token=[REDACTED]" });
      expect(JSON.stringify(completed)).not.toContain("private");
      expect(await metadata("whole")).toMatchObject({ recent_status: "completed", latest: "Sibling" });
      await run("waiting", 2, "running");
      await unit("waiting", "own", "waiting_resources");
      await unit("waiting", "sibling", "running");
      expect(await metadata("whole")).toMatchObject({ recent_status: "running", latest: "Sibling" });
      expect(await metadata("viewer")).toMatchObject({ recent_status: "waiting_resources", latest: completed.latest });
      await db.query("UPDATE unit_runs SET status='waiting_resources' WHERE run_id=?").run("waiting");
      expect(await metadata("whole", "/api/web/bootstrap")).toMatchObject({ recent_status: "waiting_resources" });
      await run("failure", 3, "failed");
      await unit("failure", "sibling", "failed", [await artifact("rejected", other, 9, { title: "Rejected" })]);
      expect(await metadata("whole")).toMatchObject({ recent_status: "failed", latest: "Sibling" });
      expect(await metadata("whole", "/api/web/bootstrap?project_id=" + own)).toMatchObject({
        recent_status: "waiting_resources", latest: completed.latest,
      });
      expect(await metadata("viewer")).toMatchObject({ recent_status: "waiting_resources", latest: completed.latest });
      await run("structured", 4, "completed");
      await unit("structured", "own", "completed", [await artifact("receipt", own, 10, { title: {}, summary: false })]);
      await db.query("UPDATE unit_runs SET production_contract='{}',production_receipt=? WHERE id='structured:own'")
        .run(JSON.stringify({ attempt: 1, accepted: [{ ref: "artifact://receipt" }] }));
      expect(await metadata("viewer")).toMatchObject({ recent_status: "completed", latest: completed.latest });
      await db.query("INSERT INTO unit_machine_products(unit_run_id,attempt,artifact_id,producer,reused) VALUES ('structured:own',1,'receipt','{}',0)").run();
      expect(await metadata("viewer")).toMatchObject({ recent_status: "completed", latest: "report" });
    } finally {
      if (oldScopes === undefined) delete process.env.MAO_AUTH_SCOPES_JSON;
      else process.env.MAO_AUTH_SCOPES_JSON = oldScopes;
      await app.shutdown();
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test("factory counts distinct running workstations and applies project-only permissions", async () => {
  const oldScopes = process.env.MAO_AUTH_SCOPES_JSON;
  const app = createApp({ dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false });
  try {
    const system = app.store.createBusinessSystem({ name: "Production unit" });
    const owned = app.store.createIntake({ business_system_id: system.id, name: "Visible project" });
    const sibling = app.store.createIntake({ business_system_id: system.id, name: "Sibling project" });
    const unassigned = app.store.createBusinessUnit({ id: "unassigned", businessSystemId: system.id, kind: "operator", name: "Unassigned", status: "ready", metadata: {} });
    process.env.MAO_AUTH_SCOPES_JSON = JSON.stringify({
      whole: { role: "viewer", business_systems: [system.id] },
      viewer: { role: "viewer", projects: [owned.id] },
    });
    const request = (token: string, path: string) => app.fetch(new Request("http://localhost" + path, { headers: { authorization: "Bearer " + token } }));
    const counts = async (token: string, path = "/api/web/graph?scope=factory") => {
      const response = await request(token, path);
      expect(response.status).toBe(200);
      const value = await response.json();
      if (path.startsWith("/api/web/bootstrap")) {
        const running = value.graph.factory.nodes.reduce((total: number, node: { metadata: { active: number } }) => total + node.metadata.active, 0);
        expect(value.dashboard.running).toBe(running);
        expect(value.dashboard.routes.running).toEqual({ page: "compose", filter: "running" });
      }
      return (value.graph?.factory ?? value).nodes.map(({ id, metadata }: { id: string; metadata: unknown }) => ({ id, metadata }));
    };
    await expect(counts("whole")).resolves.toMatchObject([{ id: system.id, metadata: { active: 0, project_count: 2 } }]);
    const first = app.store.createBusinessRun(system.id)!;
    const second = app.store.createBusinessRun(system.id)!;
    await expect(counts("whole", "/api/web/bootstrap")).resolves.toMatchObject([{ id: system.id, metadata: { active: 0, project_count: 2 } }]);
    const ownFirst = app.store.claimUnitRun(first.id, owned.id + ":operator", "first")!;
    const ownSecond = app.store.claimUnitRun(second.id, owned.id + ":operator", "second")!;
    app.store.claimUnitRun(first.id, sibling.id + ":operator", "sibling");
    app.store.claimUnitRun(first.id, unassigned.id, "unassigned");
    await expect(counts("whole")).resolves.toMatchObject([{ id: system.id, metadata: { active: 3, project_count: 2 } }]);
    await expect(counts("viewer")).resolves.toMatchObject([{ id: system.id, metadata: { active: 1, project_count: 1 } }]);
    await expect(counts("viewer", "/api/web/bootstrap")).resolves.toMatchObject([{ id: system.id, metadata: { active: 1, project_count: 1 } }]);
    await expect(counts("whole", "/api/web/bootstrap?project_id=" + owned.id)).resolves.toMatchObject([{ id: system.id, metadata: { active: 1, project_count: 1 } }]);
    app.store.completeUnitRun(ownFirst.id, "waiting_resources");
    await expect(counts("viewer")).resolves.toMatchObject([{ id: system.id, metadata: { active: 1, project_count: 1 } }]);
    app.store.completeUnitRun(ownSecond.id, "completed");
    await expect(counts("viewer")).resolves.toMatchObject([{ id: system.id, metadata: { active: 0, project_count: 1 } }]);
    const stream = await request("viewer", "/api/v1/events?event_type=business-unit.activity.changed");
    const reader = stream.body!.getReader();
    try {
      const decoder = new TextDecoder();
      expect(decoder.decode((await reader.read()).value)).toBe(": connected\n\n");
      for (let index = 0; index < 4; index++) {
        const chunk = decoder.decode((await reader.read()).value);
        expect(chunk).toContain(JSON.stringify(owned.id));
        expect(chunk).not.toContain(JSON.stringify(sibling.id));
      }
    } finally {
      await reader.cancel();
    }
  } finally {
    if (oldScopes === undefined) delete process.env.MAO_AUTH_SCOPES_JSON;
    else process.env.MAO_AUTH_SCOPES_JSON = oldScopes;
    await app.shutdown();
  }
});

test("workareas can be disabled and hidden without deleting their audit scope", async () => {
  const app = createApp({ dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false });
  try {
    const system = app.store.createBusinessSystem({ name: "Debug workarea" });
    app.store.createIntake({ business_system_id: system.id, name: "Debug project" });
    const control = (body: object) => app.fetch(new Request(`http://localhost/api/v1/business-systems/${system.id}`, {
      method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    }));
    expect((await control({ hidden: true })).status).toBe(200);
    const factory = await (await app.fetch(new Request("http://localhost/api/web/graph?scope=factory"))).json() as { nodes: Array<{ id: string }> };
    expect(factory.nodes.some(({ id }) => id === system.id)).toBe(false);
    const bootstrap = await (await app.fetch(new Request("http://localhost/api/web/bootstrap?assetLimit=10"))).json() as { hidden_workareas: Array<{ id: string; hidden: boolean }> };
    expect(bootstrap.hidden_workareas).toContainEqual({ id: system.id, name: "Debug workarea", status: "active", hidden: true });
    expect((await control({ status: "disabled", hidden: false })).status).toBe(200);
    const run = await app.fetch(new Request(`http://localhost/api/v1/business-systems/${system.id}/runs`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({}),
    }));
    expect(run.status).toBe(409);
    expect((await control({ status: "active" })).status).toBe(200);
    const visible = await (await app.fetch(new Request("http://localhost/api/web/graph?scope=factory"))).json() as { nodes: Array<{ id: string }> };
    expect(visible.nodes.some(({ id }) => id === system.id)).toBe(true);
  } finally { app.stop(); }
});

test("script Operators are readable in the workarea and writable only through the Foreman script route", async () => {
  const app = createApp({ dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false });
  try {
    const system = app.store.createBusinessSystem({ name: "Script settings" });
    const project = app.store.createIntake({ business_system_id: system.id, name: "Script project", skip_default_units: true });
    const unit = app.store.createBusinessUnit({ id: `${project.id}:operator`, businessSystemId: system.id, projectId: project.id, kind: "operator", name: "Script Operator", status: "pending", metadata: {} });
    const source = "console.log(JSON.stringify({type: 'mao.record'}));";
    const response = await app.fetch(new Request(`http://localhost/api/v1/business-systems/${system.id}/units/${unit.id}/script`, {
      method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ language: "javascript", source }),
    }));
    expect(response.status).toBe(200);
    const units = await (await app.fetch(new Request(`http://localhost/api/v1/business-systems/${system.id}/units`))).json() as Array<{ id: string; metadata: Record<string, any> }>;
    expect(units.find(({ id }) => id === unit.id)?.metadata).toMatchObject({ operator_mode: "script", script: { language: "javascript", source } });
    expect((await app.fetch(new Request(`http://localhost/api/v1/business-systems/${system.id}/units/${unit.id}/script`, {
      method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ language: "python", source }),
    }))).status).toBe(400);
  } finally { app.stop(); }
});

test("workarea projects published run parameters and carries them alongside selected materials", async () => {
  const app = createApp({ dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false });
  try {
    const system = app.store.createBusinessSystem({ name: "Parameterized workarea" });
    const project = app.store.createIntake({ business_system_id: system.id, name: "Parameterized project" });
    const path = `http://localhost/api/v1/business-systems/${system.id}`;
    const post = (suffix: string, body: object) => app.fetch(new Request(path + suffix, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    }));
    const graph = {
      nodes: [{ id: project.id + ":operator" }], edges: [],
      inputs: [{ key: "caption", label: "标题", type: "string", required: true }],
      inputSchema: { type: "object", required: ["caption", "due"], properties: {
        caption: { type: "string", title: "标题", minLength: 1 },
        due: { type: "string", format: "date", title: "日期" },
        preview: { type: "boolean", title: "预览" },
      } },
    };
    const draft = await post("/graph/releases", { graph });
    expect(draft.status).toBe(201);
    const draftId = (await draft.json() as { id: string }).id;
    const getGraph = async () => (await app.fetch(new Request(`http://localhost/api/web/graph?scope=workarea&workarea=${system.id}`))).json();
    expect((await getGraph() as { metadata?: { inputParameters?: unknown } }).metadata?.inputParameters).toBeUndefined();
    expect((await post(`/graph/releases/${draftId}/publish`, {})).status).toBe(200);
    expect(await getGraph()).toMatchObject({ metadata: { inputParameters: [
      { key: "caption", label: "标题", type: "string", required: true, minLength: 1 },
      { key: "due", label: "日期", type: "date", required: true },
      { key: "preview", label: "预览", type: "boolean", required: false },
    ] } });
    const topologyDraft = await post("/graph/releases", { graph: { nodes: graph.nodes, edges: graph.edges } });
    expect(topologyDraft.status).toBe(201);
    const next = await topologyDraft.json() as { id: string; graph: object };
    expect(next.graph).toMatchObject({ inputSchema: graph.inputSchema, inputs: graph.inputs });
    expect((await post(`/graph/releases/${next.id}/publish`, {})).status).toBe(200);
    const material = app.store.addArtifact({ projectId: project.id, kind: "layout", recordType: "material", ref: "material://layout", metadata: {} });
    const invalid = await post("/runs", { parameters: { caption: "Draft", due: "2026-02-30" } });
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toMatchObject({ code: "BUSINESS_RUN_PARAMETERS_INVALID", field: "due" });
    const missing = await post("/runs", { parameters: { caption: "Draft" } });
    expect(missing.status).toBe(400);
    expect(await missing.json()).toMatchObject({ code: "BUSINESS_RUN_PARAMETERS_INVALID", field: "due" });
    expect((await post("/runs", { parameters: { caption: "Draft", due: "2026-12-02", unknown: 1 } })).status).toBe(400);
    expect(app.store.listBusinessRuns(system.id)).toEqual([]);

    const debug = await post("/runs", { mode: "debug", inputs: [material.ref], parameters: { due: "2024-02-29", caption: "A=B", preview: false } });
    expect(debug.status).toBe(201);
    expect(await debug.json()).toMatchObject({ metadata: { factoryMode: "debug", graphReleaseId: next.id }, units: [
      { inputs: [material.ref, "caption=A=B", "due=2024-02-29", "preview=false"] },
    ] });
    const legacy = await post("/runs", { inputs: [material.ref] });
    expect(legacy.status).toBe(201);
    expect(await legacy.json()).toMatchObject({ units: [{ inputs: [material.ref] }] });
  } finally { app.stop(); }
});

test("local web graph releases publish, reject stale drafts, and roll back without changing prior runs", async () => {
  const app = createApp({ dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false });
  try {
    const system = app.store.createBusinessSystem({ name: "Graph release factory" });
    const project = app.store.createIntake({ business_system_id: system.id, name: "Release project" });
    const machine = { id: `${project.id}:machine`, type: "machine", label: "Machine" };
    const operator = { id: `${project.id}:operator`, type: "operator", label: "Operator" };
    const base = `http://localhost/api/v1/business-systems/${system.id}/graph`;
    const post = (route: string, body: object) => app.fetch(new Request(base + route, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    }));
    const initial = { nodes: [machine, operator], edges: [{ source: machine.id, target: operator.id, kind: "material" }] };
    const applied = await post("", { graph: initial, by: "fixture" });
    expect(applied.status).toBe(200);
    expect(await applied.json()).toMatchObject({ id: system.id, metadata: { graph_updated_by: "fixture" } });
    const draftGraph = { nodes: [{ ...operator, label: "Published operator", position: { x: 12, y: 33 } }], edges: [] };
    const draft = await post("/releases", { graph: draftGraph });
    expect(draft.status).toBe(201);
    const draftId = (await draft.json() as { id: string }).id;
    const stale = await post("/releases", { graph: initial });
    const staleId = (await stale.json() as { id: string }).id;
    const before = app.store.createBusinessRun(system.id)!;
    expect(app.store.listUnitRuns(before.id)).toHaveLength(2);
    expect((await post(`/releases/${draftId}/publish`, {})).status).toBe(200);
    expect((await post(`/releases/${staleId}/publish`, {})).status).toBe(409);
    const during = app.store.createBusinessRun(system.id)!;
    expect(during.metadata.graphReleaseId).toBe(draftId);
    expect(app.store.listUnitRuns(during.id).map(({ unitId }) => unitId)).toEqual([operator.id]);
    const projected = await app.fetch(new Request(`http://localhost/api/web/graph?scope=workarea&workarea=${system.id}`));
    expect(await projected.json()).toMatchObject({ nodes: [{ id: operator.id, label: "Published operator", position: { x: 12, y: 33 } }] });
    const rolledBack = await post(`/releases/${before.metadata.graphReleaseId}/rollback`, {});
    expect(rolledBack.status).toBe(200);
    const restored = await rolledBack.json() as { id: string; baseReleaseId: string };
    expect(restored.id).not.toBe(before.metadata.graphReleaseId);
    expect(restored.baseReleaseId).toBe(draftId);
    const after = app.store.createBusinessRun(system.id)!;
    expect(after.metadata.graphReleaseId).toBe(restored.id);
    expect(app.store.listUnitRuns(after.id)).toHaveLength(2);
    expect(app.store.listUnitRuns(during.id)).toHaveLength(1);
    const listed = await app.fetch(new Request(base + "/releases"));
    expect(await listed.json()).toMatchObject({ activeReleaseId: restored.id, canEdit: true });
    const exported = await app.fetch(new Request(`http://localhost/api/v1/business-systems/${system.id}/export`));
    const older = await exported.json() as { system: { metadata: Record<string, unknown> }; runs: Array<{ metadata: Record<string, unknown> }> };
    expect(JSON.stringify(older)).not.toContain(restored.id);
    older.system.metadata.graphReleaseId = restored.id;
    older.runs[0].metadata.graphReleaseId = restored.id;
    const imported = await app.fetch(new Request("http://localhost/api/v1/business-systems/import", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(older),
    }));
    expect(imported.status).toBe(201);
    const copy = await imported.json() as { system: { id: string } };
    expect(JSON.stringify(app.store.getBusinessSystem(copy.system.id)?.metadata)).not.toContain(restored.id);
    const { baseGraph, baseRevision, ...importedReleases } = (app.store.listGraphReleases(copy.system.id))!;
    expect(baseGraph?.nodes.map(node => node.type)).toEqual(["machine", "operator"]);
    expect(baseGraph?.edges).toMatchObject([{ source: baseGraph!.nodes[0].id, target: baseGraph!.nodes[1].id, kind: "material" }]);
    expect(baseRevision).toMatch(/^[0-9a-f]{64}$/);
    expect(importedReleases).toEqual({ items: [], activeReleaseId: null, architectureManaged: false });
  } finally { app.stop(); }
});

test("web logs honor an incremental cursor and talk replies expose the event cursor", async () => {
  const app = createApp({ dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false });
  try {
    app.events.publish("first", { message: "one" });
    const cursor = app.store.latestEventSequence();
    app.events.publish("second", { message: "two" });
    const logs = await (await app.fetch(new Request(`http://localhost/api/web/logs?since=${cursor}`))).json() as Array<{ kind: string }>;
    expect(logs.map(({ kind }) => kind)).toEqual(["second"]);
    const response = await app.fetch(new Request("http://localhost/api/web/talk", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "hello" }),
    }));
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ state: "waiting_foreman", setup_required: true, eventCursor: app.store.latestEventSequence() });
  } finally { app.stop(); }
});

test("public artifact projection redacts metadata secrets", async () => {
  const app = createApp({ dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false });
  try {
    const project = app.store.createIntake({ name: "Secrets", skip_default_units: true });
    app.store.addArtifact({ projectId: project.id, kind: "report", ref: "material://report", summary: "Report", metadata: { api_key: "TOPSECRET" }, files: [
      { ref: "cas://relative", path: "reports/output.md" },
      { ref: "file:///srv/private/output.md", path: "/srv/private/output.md" },
    ] });
    const response = await app.fetch(new Request(`http://localhost/api/v1/projects/${project.id}/artifacts`));
    expect(response.status).toBe(200);
    const value = (await response.json() as Array<{ metadata: { api_key: string }; files: Array<Record<string, unknown>> }>)[0];
    expect(value.metadata.api_key).toBe("[REDACTED]");
    expect(value.files).toEqual([
      { ref: "cas://relative", path: "reports/output.md" },
      { ref: "[REDACTED]" },
    ]);
  } finally { app.stop(); }
});

test("scoped bootstrap exposes language defaults independently of platform editing on both stores", async () => {
  const oldScopes = process.env.MAO_AUTH_SCOPES_JSON;
  for (const asynchronous of [false, true]) {
    const root = mkdtempSync(join(tmpdir(), "mao-language-defaults-"));
    const app = asynchronous ? createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", MAO_SQLITE_DSN: "sqlite://:memory:" } })
      : createApp({ storageRoot: root, dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false });
    try {
      const store = await app.store;
      const settings = { uiLocale: "pt-BR", promptLocale: "ko-KR" };
      await store.setPlatformRecord("platform_settings", settings);
      process.env.MAO_AUTH_SCOPES_JSON = JSON.stringify({ viewer: { role: "viewer", projects: [] }, admin: { role: "admin" } });
      for (const token of ["viewer", "admin"]) {
        const headers = { authorization: "Bearer " + token };
        const result = await app.fetch(new Request("http://localhost/api/web/bootstrap", { headers }));
        expect(result.status).toBe(200);
        const data = await result.json();
        expect(data.languagePreferences).toEqual({ ...settings, canManage: token === "admin" });
        if (!asynchronous && token === "viewer") expect(data.platform_settings).toBeUndefined();
      }
    } finally {
      if (oldScopes === undefined) delete process.env.MAO_AUTH_SCOPES_JSON;
      else process.env.MAO_AUTH_SCOPES_JSON = oldScopes;
      await app.shutdown();
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test("asset content is lazy, scoped, scrubbed and bounded on both stores", async () => {
  const oldScopes = process.env.MAO_AUTH_SCOPES_JSON;
  for (const asynchronous of [false, true]) {
    const root = mkdtempSync(join(tmpdir(), "mao-asset-content-"));
    const app = asynchronous ? createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", MAO_SQLITE_DSN: "sqlite://:memory:" } })
      : createApp({ dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false });
    try {
      const store = await app.store;
      const system = await store.createBusinessSystem({ name: "Results" });
      const project = async (name: string) => "createProject" in store
        ? (await store.createProject({ name, businessSystemId: system.id })).id
        : store.createIntake({ name, business_system_id: system.id, skip_default_units: true }).id;
      const own = await project("mine");
      const other = await project("sibling");
      process.env.MAO_AUTH_SCOPES_JSON = JSON.stringify({
        viewer: { role: "viewer", projects: [own] }, whole: { role: "viewer", business_systems: [system.id] },
      });
      const add = async (id: string, projectId: string, metadata: Record<string, unknown>, recordType = "artifact", kind = "report") => {
        const record = { title: "Result", producer: { machine: "collector", runId: "run-1" }, recordType };
        await store.db.query("INSERT INTO artifacts(id,project_id,kind,ref,metadata,created_at) VALUES (?,?,?,?,?,'t')")
          .run(id, projectId, kind, "mao://" + id, JSON.stringify({ ...record, ...(asynchronous ? { metadata } : metadata) }));
      };
      const request = (path: string, token = "viewer") => app.fetch(new Request("http://remote.example/api/web/" + path,
        { headers: { authorization: "Bearer " + token } }));
      const detail = (id: string, scope = "", token = "viewer") => request("assets/" + id + "/content" + scope, token);
      const fields = { $preview: { version: 1, labels: { focus: "Objective" } }, topic: "survey", focus: "人均 80 元/人", coverage: { complete: false }, evidence: { count: 1 },
        insights: [{ title: "Observation", source: "https://example.org/note?id=1", replies: [null, 0, "a/b"] }] };
      await add("result:1", own, { ...fields, $preview: { ...fields.$preview, token: "hidden" }, schema: "test", machine_output: true, portId: "out", validation_epoch: "e1",
        apiKey: "hidden", insights: [{ ...fields.insights[0], source: "https://hidden:hidden@example.org/note?id=1&access_token=hidden&sig=hidden#session=hidden", cookies: "hidden" }],
        evidence: { ...fields.evidence, session_id: "hidden", accountId: "hidden", path: "C:\\hidden\\file", comment: "Bearer hidden",
          progress: "返回会话 01234567-89ab-cdef-0123-456789abcdef，已停止" } });
      await add("empty", own, { run_id: "declared", cookie: "hidden" });
      await add("input", own, { payload: "hidden" }, "material");
      await add("source", own, { source_facts: "hidden" }, "artifact", "project.source");
      await add("other", other, { body: "sibling" });
      const scope = "?project_id=" + own + "&business_system_id=" + system.id;
      for (const path of ["assets/page", "bootstrap"]) {
        const response = await request(path + scope);
        expect(response.status).toBe(200);
        const data = await response.json();
        const items = data.items ?? data.assets;
        expect(items.find((item: any) => item.id === "result:1")).toMatchObject({
          has_content: true, project_id: own, source: { run: "run-1", node: "collector" },
        });
        expect(items.find((item: any) => item.id === "empty")).toMatchObject({ has_content: false, source: { run: "declared" } });
        expect(items.filter((item: any) => item.has_content)).toHaveLength(1);
        expect(JSON.stringify(items)).not.toMatch(/survey|Observation|hidden|sibling/);
      }
      const response = await detail("result%3A1", scope);
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(await response.json()).toEqual({ id: "result:1", truncated: false, content: {
        ...fields, evidence: { count: 1, path: "[LOCAL_PATH]", comment: "[REDACTED]", progress: "返回会话 [REDACTED]，已停止" },
      } });
      for (const id of ["input", "empty", "source"]) expect(await (await detail(id)).json()).toEqual({ id, content: {}, truncated: false });
      expect((await detail("other")).status).toBe(404);
      expect((await detail("other", "?project_id=" + other)).status).toBe(403);
      expect((await detail("other", scope, "whole")).status).toBe(404);
      expect((await detail("missing")).status).toBe(404);
      expect((await detail("result:1", "?project_id=")).status).toBe(400);
      expect((await detail("%zz")).status).toBe(400);
      await store.db.query("INSERT INTO artifacts(id,project_id,kind,ref,metadata,created_at) VALUES ('old',?,'report','mao://old',?,'t')")
        .run(own, JSON.stringify({ record_type: "artifact", values: [false, 2], machine_output: true, validation_epoch: "old" }));
      expect(await (await detail("old")).json()).toEqual({ id: "old", content: { values: [false, 2] }, truncated: false });
      await add("deep", own, { chain: Array.from({ length: 100 }).reduce<object>(value => ({ next: value }), { end: true }) });
      const deep = await (await detail("deep")).json();
      expect(deep.truncated).toBe(true);
      expect(JSON.stringify(deep.content)).not.toContain("end");
      await add("large", own, { rows: Array(400).fill({ name: "测试".repeat(1000) }) });
      const bytes = await (await detail("large")).arrayBuffer();
      expect(bytes.byteLength).toBeLessThanOrEqual(1024 * 1024);
      const large = JSON.parse(new TextDecoder().decode(bytes));
      expect(large.truncated).toBe(true);
      expect(large.content.rows.length).toBeGreaterThan(0);
      await store.db.query("INSERT INTO business_recycle_bin VALUES (?,'active','business',0,'2026','2999')").run(system.id);
      expect((await detail("result:1", "", "whole")).status).toBe(404);
    } finally {
      if (oldScopes === undefined) delete process.env.MAO_AUTH_SCOPES_JSON;
      else process.env.MAO_AUTH_SCOPES_JSON = oldScopes;
      await app.shutdown();
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test("asset projection exposes a declared validation epoch without exposing private metadata", async () => {
  const app = createApp({ dbPath: ":memory:", legacyPath: ":memory:" });
  try {
    const system = app.store.createBusinessSystem({ name: "Validation epoch" });
    const project = app.store.createIntake({ business_system_id: system.id, name: "Validated project" });
    app.store.addArtifact({
      projectId: project.id, kind: "report", recordType: "material", ref: "material://validated", summary: "Validated",
      producer: { machine: `${project.id}:machine` }, metadata: { run_id: "completed-run", validation_epoch: "e-test", api_key: "hidden" },
    });
    app.store.addArtifact({
      projectId: project.id, kind: "external.measurement", recordType: "material", ref: "material://registered",
      summary: "Registered measurement", status: "produced", metadata: {},
    });
    const response = await app.fetch(new Request("http://localhost/api/web/assets"));
    expect(response.status).toBe(200);
    const assets = await response.json() as Array<{ ref: string }>;
    expect(assets.find((item) => item.ref === "material://validated")).toMatchObject({
      validation_epoch: "e-test", source: { node: `${project.id}:machine`, run: "completed-run" },
    });
    expect(assets.find((item) => item.ref === "material://registered")).toMatchObject({ status: "produced", source: {} });
    expect(JSON.stringify(assets)).not.toContain("hidden");
  } finally { app.stop(); }
});

test("public business projections redact local source and execution references", async () => {
  const app = createApp({ dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false });
  try {
    const system = app.store.createBusinessSystem({ name: "Portable references" });
    const project = app.store.createIntake({ business_system_id: system.id, name: "Project", uploaded_file_refs: ["/srv/private/input.txt"] });
    const run = app.store.createBusinessRun(system.id, "web", {}, ["file:///srv/private/input.txt", "/srv/private/output.txt"], false)!;
    app.store.createBusinessConversion({
      businessSystemId: system.id, kind: "path-test", summary: "Path test", status: "completed",
      inputs: ["file:///srv/private/input.txt"], outputs: ["/srv/private/output.txt"], metadata: {},
    });
    const detail = await app.fetch(new Request(`http://localhost/api/v1/business-systems/${system.id}`));
    const detailBody = await detail.json() as Record<string, any>;
    expect(JSON.stringify(detailBody)).not.toContain("/srv/private");
    expect(detailBody.projects[0].sources[0].fileRef).toBe("[REDACTED]");
    const conversions = await (await app.fetch(new Request(`http://localhost/api/v1/business-systems/${system.id}/conversions`))).json() as Array<Record<string, any>>;
    expect(conversions[0].inputs).toEqual(["[REDACTED]"]);
    expect(conversions[0].outputs).toEqual(["[REDACTED]"]);
    const runs = await (await app.fetch(new Request(`http://localhost/api/v1/business-systems/${system.id}/runs`))).json() as Array<Record<string, any>>;
    expect(JSON.stringify(runs)).not.toContain("/srv/private");
    expect(run.id).toBe(runs[0].id);
  } finally { app.stop(); }
});

test("the platform saves the Foreman experience review interval independently of other preferences", async () => {
  const app = createApp({ dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false });
  const endpoint = "http://localhost/api/v1/platform/settings";
  try {
    const update = (body: object) => app.fetch(new Request(endpoint, { method: "PATCH", body: JSON.stringify(body) }));
    expect((await update({ autonomy: { experienceReviewIntervalHours: 0 } })).status).toBe(400);
    expect((await update({ autonomy: { experienceReviewIntervalHours: 36 } })).status).toBe(200);
    expect((await update({ ui_locale: "en-US" })).status).toBe(200);
    expect(await (await app.fetch(new Request(endpoint))).json()).toMatchObject({ uiLocale: "en-US", autonomy: { experienceReviewIntervalHours: 36 } });
  } finally { app.stop(); }
});

test("Harness projection distinguishes host availability from configured container transport", async () => {
  const app = createApp({ dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false });
  try {
    app.store.saveHarnessProfile({ runtime: "codex", role: "operator", baseUrl: "", model: "fixture", mode: "session", image: "registry.example/codex@sha256:" + "a".repeat(64) });
    const response = await app.fetch(new Request("http://localhost/api/web/harnesses"));
    expect(response.status).toBe(200);
    const codex = (await response.json() as Array<Record<string, any>>).find((item) => item.id === "codex");
    expect(codex).toMatchObject({ container_configured: true });
  } finally { app.stop(); }
});

test("Harness settings persist individual switches and move existing role profiles to the selected scope", async () => {
  const app = createApp({ dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false });
  const catalog = async () => (await (await app.fetch(new Request("http://localhost/api/web/harnesses"))).json()) as Array<{ id: string; enabled: boolean; execution_scope: string }>;
  const patch = (acp: object) => app.fetch(new Request("http://localhost/api/v1/platform/settings", { method: "PATCH", body: JSON.stringify({ acp }) }));
  try {
    expect((await catalog()).filter(item => item.enabled).map(item => item.id)).toEqual(["codex"]);
    for (const role of ["operator", "foreman"] as const) {
      app.store.saveHarnessProfile({ runtime: "codex", role, baseUrl: "", model: "fixture", mode: "session", image: "registry.test/codex@sha256:" + "a".repeat(64) });
    }
    expect((await patch({ enabled: { pi: true }, scope: { codex: "local" } })).status).toBe(200);
    expect((await patch({ enabled: { codex: false } })).status).toBe(200);
    expect((await catalog()).filter(item => item.enabled).map(item => item.id)).toEqual(["pi"]);
    expect((await catalog()).find(item => item.id === "codex")?.execution_scope).toBe("local");
    expect(app.store.listHarnessProfiles().every(profile => profile.executionMode === "native_host" && !profile.image)).toBe(true);
    expect((await patch({ scope: { codex: "container" } })).status).toBe(200);
    expect(app.store.listHarnessProfiles().every(profile => profile.executionMode === "trusted_container")).toBe(true);
    expect((await patch({ enabled: { pi: "yes" } })).status).toBe(400);
  } finally { app.stop(); }
});

test("factory graph projects governed Registry Lines, explicit material edges, and legacy run status", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-web-registry-"));
  const registry = join(root, "registry");
  cpSync(resolve("spec/examples/registry"), registry, { recursive: true });
  writeFileSync(join(root, "factory.json"), JSON.stringify({ governance: { registry: "registry" } }));
  writeFileSync(join(registry, "lines", "consume.yaml"), `apiVersion: mao/v1
kind: Line
metadata: {name: consume, version: 1}
spec:
  interface:
    inputs: {brief: {type: brief.video@1}}
  keep: [consume.video, consume.subtitle, consume.script]
  steps:
    consume:
      station: explainer@3
      in: {brief: $inputs.brief}
`);
  writeFileSync(join(registry, "lines", "producer.yaml"), `apiVersion: mao/v1
kind: Line
metadata: {name: producer, version: 1}
spec:
  keep: [produce.brief]
  steps:
    produce:
      station: intake-brief@1
`);
  const app = createApp({ dbPath: ":memory:", legacyPath: ":memory:", storageRoot: root, dispatchWork: false });
  try {
    const source = app.store.createBusinessSystem({ name: "Independent source" });
    const target = app.store.createBusinessSystem({ name: "Independent target" });
    const link = { sourceSystemId: source.id, targetSystemId: target.id };
    const changeLink = (path: string, value: object) => app.fetch(new Request("http://localhost/api/v1/factory/links" + path, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(value),
    }));
    expect(await (await changeLink("", link)).json()).toEqual({ ...link, changed: true });
    expect(await (await changeLink("", link)).json()).toEqual({ ...link, changed: false });
    expect((await changeLink("", { sourceSystemId: target.id, targetSystemId: source.id })).status).toBe(409);
    app.store.db.exec(`
      CREATE TABLE runs (id TEXT PRIMARY KEY, line TEXT NOT NULL, state TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE run_nodes (run_id TEXT NOT NULL, node_id TEXT NOT NULL, job_id TEXT NOT NULL, state TEXT NOT NULL);
      CREATE TABLE jobs (id TEXT PRIMARY KEY, state TEXT NOT NULL);
      INSERT INTO jobs VALUES ('running-job','RUNNING'),('waiting-job','AWAITING_FOREMAN');
      INSERT INTO run_nodes VALUES ('run-1','produce','running-job','SUBMITTED'),('run-1','wait','waiting-job','SUBMITTED');
    `);
    app.store.db.query("INSERT INTO runs (id,line,state,created_at,updated_at) VALUES (?,?,?,?,?)").run("run-1", "Line:explainer-multilang@5", "FAILING", "2026-01-01T00:00:00.000Z", "2026-01-01T00:00:01.000Z");
    const response = await app.fetch(new Request("http://localhost/api/web/graph?scope=factory"));
    expect(response.status).toBe(200);
    const graph = await response.json() as { nodes: Array<Record<string, any>>; edges: Array<Record<string, any>>; metadata: Record<string, any> };
    expect(graph.metadata).toMatchObject({ projection: "web_read_model.registry", static_source: "registry Line, Station and Machine" });
    expect(new Set(graph.nodes.map((node) => node.id))).toEqual(new Set(["Line:consume@1", "Line:explainer-multilang@5", "Line:producer@1", source.id, target.id]));
    expect(graph.nodes.find((node) => node.id === "Line:explainer-multilang@5")).toMatchObject({ status: "exception", metadata: { active: 1, runs: 1, latest: "run-1", exception: 1 } });
    expect(graph.nodes.find((node) => node.id === "Line:explainer-multilang@5")?.metadata).not.toHaveProperty("project_count");
    app.store.db.query("UPDATE jobs SET state='SEALED' WHERE id=?").run("running-job");
    const settled = await (await app.fetch(new Request("http://localhost/api/web/graph?scope=factory"))).json();
    expect(settled.nodes.find((node: { id: string }) => node.id === "Line:explainer-multilang@5").metadata.active).toBe(0);
    expect(graph.edges.some((edge) => edge.source === "Line:producer@1" && edge.target === "Line:consume@1" && edge.kind === "material" && JSON.stringify(edge.metadata) === JSON.stringify({ types: ["brief.video@1"] }))).toBe(true);
    const arrow = { source: source.id, target: target.id, kind: "default", metadata: { factory_link: true } };
    expect(graph.edges.find((edge) => edge.metadata?.factory_link)).toMatchObject(arrow);
    const bootstrap = await (await app.fetch(new Request("http://localhost/api/web/bootstrap"))).json();
    expect(bootstrap.graph.factory.edges).toContainEqual(graph.edges.find((edge) => edge.metadata?.factory_link));
    expect(await (await changeLink("/disconnect", link)).json()).toEqual({ ...link, changed: true });
    expect(await (await changeLink("/disconnect", link)).json()).toEqual({ ...link, changed: false });
    expect(app.store.listFactoryLinks()).toEqual([]);
    expect(app.store.eventsAfter().filter((event) => event.type.startsWith("factory.link.")).map((event) => event.type)).toEqual([
      "factory.link.connected", "factory.link.disconnected",
    ]);
    const workareaResponse = await app.fetch(new Request("http://localhost/api/web/graph?scope=workarea&workarea=Line:consume@1"));
    expect(workareaResponse.status).toBe(200);
    const workarea = await workareaResponse.json() as { scope: string; id: string; nodes: Array<Record<string, any>>; edges: Array<Record<string, any>> };
    expect(workarea).toMatchObject({ scope: "workarea", id: "Line:consume@1" });
    expect(workarea.nodes).toHaveLength(2);
    expect(workarea.nodes.every((node) => node.type === "operator" || node.type === "machine")).toBe(true);
    expect(workarea.edges.some((edge) => edge.kind === "material")).toBe(true);
  } finally {
    app.stop();
    rmSync(root, { recursive: true, force: true });
  }
});

test("Registry graphs aggregate mapped and legacy history and resolve latest ties without loading runs", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-registry-activity-"));
  cpSync(resolve("spec/examples/registry"), join(root, "registry"), { recursive: true });
  writeFileSync(join(root, "factory.json"), JSON.stringify({ governance: { registry: "registry" } }));
  const app = createApp({ dbPath: ":memory:", legacyPath: ":memory:", storageRoot: root, dispatchWork: false });
  try {
    const { db } = app.store;
    const short = "explainer-multilang@5";
    const line = "Line:" + short;
    for (const [id, ref] of [["one", line], ["two", short], ["gone", line], ["other", "elsewhere"]]) {
      app.store.createBusinessSystem({ id, name: id, metadata: { kernel: { line: ref } } });
    }
    db.exec(`INSERT INTO business_recycle_bin VALUES ('gone','active','business',0,'2026','2999');
      CREATE TABLE runs (id TEXT PRIMARY KEY,line TEXT,state TEXT,created_at TEXT,updated_at TEXT);
      CREATE TABLE run_nodes (run_id TEXT,node_id TEXT,job_id TEXT,state TEXT);
      CREATE TABLE jobs (id TEXT PRIMARY KEY,state TEXT);
      INSERT INTO jobs VALUES ('job','RUNNING');
      INSERT INTO run_nodes VALUES ('l1','same','job','SUBMITTED'),('l2','same','job','SUBMITTED');
      WITH RECURSIVE history(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM history WHERE n<250)
      INSERT INTO business_runs(id,business_system_id,status,trigger,metadata,created_at,updated_at)
        SELECT 'old-'||n,'one','failed','manual',json_object('body',printf('%02048d',n)),'2024','2099' FROM history`);
    db.query("INSERT INTO runs VALUES ('l1',?,'FAILING','2024','2030'),('l2',?,'SUCCEEDED','2025','2030')").run(short, line);
    const [first, last] = ["z", "Z"].sort((a, b) => a.localeCompare(b));
    const insert = db.query("INSERT INTO business_runs(id,business_system_id,status,trigger,created_at,updated_at) VALUES (?,?,?,'manual',?,'2025')");
    insert.run("other-run", "other", "failed", "2030");
    insert.run("gone-run", "gone", "failed", "2031");
    insert.run("one-run", "one", "completed", "2025");
    insert.run(first, "two", "failed", "2026");
    insert.run(last, "two", "queued", "2026");
    app.store.init();
    const statements: string[] = [];
    const query = db.query.bind(db);
    db.query = <T,>(sql: string) => { statements.push(sql); return query<T>(sql); };
    const graph = async (scope: string) => {
      const result = await app.fetch(new Request("http://localhost/api/web/graph?scope=" + scope));
      expect(result.status).toBe(200);
      return result.json();
    };
    const factory = await graph("factory");
    expect(factory.nodes.find((node: { id: string }) => node.id === line)).toMatchObject({
      status: "waiting", metadata: { runs: 255, exception: 252, latest: last, active: 1 },
    });
    const counts = statements.filter(sql => /FROM business_runs WHERE business_system_id IN/.test(sql));
    expect(counts).toHaveLength(1);
    expect(counts[0]).toContain("COUNT(*)");
    const plan = query("EXPLAIN QUERY PLAN " + counts[0]).all('["one","two"]').map(row => row.detail).join("\n");
    expect(plan).toContain("business_runs_system_status");
    expect(plan).toContain("business_runs_system (business_system_id=? AND created_at=?)");
    expect(statements.some(sql => /SELECT \* FROM business_runs/i.test(sql))).toBe(false);
    statements.length = 0;
    const workarea = await graph("workarea&workarea=" + line);
    expect(workarea.nodes[0]).toMatchObject({ status: "waiting", metadata: { recent_status: "queued" } });
    expect(statements.filter(sql => /FROM (business_runs|runs) WHERE/i.test(sql)).every(sql =>
      /MAX\(created_at\)/i.test(sql) && !/COUNT\(|metadata|SELECT \*/i.test(sql))).toBe(true);
    db.query("UPDATE runs SET state='RUNNING',created_at='2027' WHERE id='l2'").run();
    const next = await graph("workarea&workarea=" + line);
    expect(next.nodes[0]).toMatchObject({ status: "running", metadata: { recent_status: "RUNNING" } });
    expect(app.store.listBusinessRuns("one")).toHaveLength(251);
  } finally {
    app.stop();
    rmSync(root, { recursive: true, force: true });
  }
});

test("public business projections redact metadata secrets and keep platform runtime admin-only", async () => {
  const previousScopes = process.env.MAO_AUTH_SCOPES_JSON;
  process.env.MAO_AUTH_SCOPES_JSON = JSON.stringify({ viewer: { role: "viewer", business_systems: ["system"] } });
  const app = createApp({ dbPath: ":memory:", legacyPath: ":memory:" });
  try {
    const system = app.store.createBusinessSystem({ id: "system", name: "Scoped", metadata: { api_key: "raw-system-secret" } });
    app.store.updateBusinessSystemMetadata(system.id, { graph: { nodes: [], edges: [], metadata: { api_key: "raw-graph-secret" } } });
    const headers = { authorization: "Bearer viewer" };
    const detail = await app.fetch(new Request(`http://localhost/api/v1/business-systems/${system.id}`, { headers }));
    expect(detail.status).toBe(200);
    const body = await detail.json() as Record<string, any>;
    expect(JSON.stringify(body)).not.toContain("raw-system-secret");
    const graph = await app.fetch(new Request(`http://localhost/api/v1/business-systems/${system.id}/graph`, { headers }));
    expect(graph.status).toBe(200);
    expect(JSON.stringify(await graph.json())).not.toContain("raw-graph-secret");
    expect((await app.fetch(new Request("http://localhost/api/v1/runtime", { headers }))).status).toBe(403);
  } finally {
    app.stop();
    if (previousScopes === undefined) delete process.env.MAO_AUTH_SCOPES_JSON;
    else process.env.MAO_AUTH_SCOPES_JSON = previousScopes;
  }
});

test("zero-restart platform settings, passive credential and constitution cards, MRL sandbox, and system deliveries work end-to-end", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-web-hot-config-"));
  const app = createApp({ dbPath: ":memory:", legacyPath: ":memory:", storageRoot: root, dispatchWork: false });
  try {
    // 1. Hot platform settings GET & PATCH
    const initialSettingsRes = await app.fetch(new Request("http://localhost/api/v1/platform/settings"));
    expect(initialSettingsRes.status).toBe(200);
    const patchedSettingsRes = await app.fetch(new Request("http://localhost/api/v1/platform/settings", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        sandbox: { egressAllowedHosts: ["api.deepseek.com", "open.bigmodel.cn"] },
        acp: { npmRegistry: "https://registry.npmjs.org" },
      }),
    }));
    expect(patchedSettingsRes.status).toBe(200);
    const patchedBody = await patchedSettingsRes.json() as { sandbox: { egressAllowedHosts: string[] }; acp: { npmRegistry: string } };
    expect(patchedBody.sandbox.egressAllowedHosts).toEqual(["api.deepseek.com", "open.bigmodel.cn"]);
    expect(patchedBody.acp.npmRegistry).toBe("https://registry.npmjs.org");

    // 2. Passive harness credential prompt card & answer
    const promptRes = await app.fetch(new Request("http://localhost/api/v1/harnesses/credential-prompts", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ runtime: "deepseek-harness", role: "foreman", model: "deepseek-chat", purpose: "Configure DeepSeek Foreman" }),
    }));
    expect(promptRes.status).toBe(201);
    const promptBody = await promptRes.json() as { id: string; status: string; card: { id: string; kind: string } };
    expect(promptBody.card.kind).toBe("harness_credential");
    expect(promptBody.status).toBe("open");

    const claimPromptRes = await app.fetch(new Request(`http://localhost/api/v1/human-actions/${promptBody.id}/claim`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    }));
    expect(claimPromptRes.status).toBe(200);
    const claimedPrompt = await claimPromptRes.json() as { claimToken: string };

    const answerCardRes = await app.fetch(new Request(`http://localhost/api/v1/human-actions/${promptBody.id}/answer`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        claim_token: claimedPrompt.claimToken,
        answer: {
          action: "set_credential",
          value: "sk-test-passive-credential-value",
          base_url: "https://api.deepseek.com/anthropic",
          model: "deepseek-chat",
        },
      }),
    }));
    expect(answerCardRes.status).toBe(200);
    const savedProfile = app.store.listHarnessProfiles().find((item) => item.id === "foreman:deepseek-harness");
    expect(savedProfile?.secretRef).toBeTruthy();
    expect(savedProfile?.model).toBe("deepseek-chat");

    // 3. Constitution read access and the local trust boundary
    const constGet = await app.fetch(new Request("http://localhost/api/v1/constitution"));
    expect(constGet.status).toBe(200);
    const constDoc = await constGet.json() as { available: boolean; status: string; source: string; rules: number };
    expect(constDoc.available).toBe(true);
    expect(constDoc.status).toBe("active");
    expect(constDoc.rules).toBeGreaterThan(0);

    const nextConstitution = `${constDoc.source}\nlimit("custom_budget_usd", 50).\n`;
    const proposalRes = await app.fetch(new Request("http://localhost/api/v1/constitution/proposals", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer unconfigured-credential" },
      body: JSON.stringify({ summary: "Lower custom budget limit", source: nextConstitution }),
    }));
    expect(proposalRes.status).toBe(403);

    const mrlEvalRes = await app.fetch(new Request("http://localhost/api/v1/mrl/evaluate", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        mode: "eval",
        source: "cost_usd > 50",
        env: { cost_usd: 80 },
        types: { cost_usd: "int" },
      }),
    }));
    expect(mrlEvalRes.status).toBe(200);
    const mrlEvalBody = await mrlEvalRes.json() as { ok: boolean; value: boolean };
    expect(mrlEvalBody).toMatchObject({ ok: true, value: true });

    // 4. System-level deliveries list and talk references
    const system = app.store.createBusinessSystem({ name: "Delivery & Reference System" });
    const deliveriesRes = await app.fetch(new Request(`http://localhost/api/v1/business-systems/${system.id}/deliveries`));
    expect(deliveriesRes.status).toBe(200);
    expect(await deliveriesRes.json()).toEqual([]);

    const talkRes = await app.fetch(new Request("http://localhost/api/web/talk", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        text: "Check this workarea",
        business_system_id: system.id,
        references: [{ kind: "workarea", id: system.id, label: "Delivery & Reference System" }],
      }),
    }));
    expect(talkRes.status).toBe(201);
    const talkHistory = await (await app.fetch(new Request(`http://localhost/api/web/talk?business_system_id=${system.id}`))).json() as Array<{ metadata?: { references?: Array<{ id: string }> } }>;
    expect(talkHistory.some((msg) => msg.metadata?.references?.[0]?.id === system.id)).toBe(true);
  } finally {
    await app.fetch(new Request("http://localhost/api/v1/platform/settings", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sandbox: { egressAllowedHosts: [] }, acp: { npmRegistry: "" } }),
    }));
    app.stop();
    rmSync(root, { recursive: true, force: true });
  }
});
