import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createApp } from "../src/server";
import { SqliteStore } from "../src/db";
import { foremanFaultEvidence, readOperatorEvidence, readRunWorkLogAsync } from "../src/run-work-log";
import { AsyncBusinessStore } from "../src/async-db";
import { AsyncProviderStateDatabase } from "../src/state-database";
import { BunSqliteStateProvider } from "../src/storage-bun-sql";
import { businessResourceRoutes, getPendingBusinessResourceSignal } from "../src/business-resource-grants";
import type { OfficialProcess } from "../src/harness";
import { HarnessEgressUnavailable, operatorStartupPermission } from "../src/harness-sandbox";
import { OperatorCoordinator, projectCredentialName } from "../src/operator";
import { resolveOperatorBinding } from "../src/operator-binding";
import type { HarnessProfile } from "../src/models";
import { prepareProjectSources, type PreparedProjectSources } from "../src/project-source-mounts";
import { Warehouse } from "../src/legacy/warehouse";
import { createMaterialFileStage } from "../src/material-files";
import { VaultStore } from "../src/vault";

function processForRecord(ref = "cas://report-1", summary = "项目已完成构建"): OfficialProcess {
  const record = JSON.stringify({ type: "mao.record", record_type: "material", kind: "build.report", ref, title: "构建报告", summary, files: [{ ref: `${ref}:file`, path: "build/report.md" }] });
  const body = new TextEncoder().encode(`${JSON.stringify({ type: "assistant", text: "开始构建" })}\n${record}\n${JSON.stringify({ type: "result", text: "完成" })}\n`);
  return { stdout: new ReadableStream({ start(controller) { controller.enqueue(body); controller.close(); } }), kill() {} };
}

function processForResult(text = "完成"): OfficialProcess {
  const body = new TextEncoder().encode(`${JSON.stringify({ type: "result", text })}\n`);
  return { stdout: new ReadableStream({ start(controller) { controller.enqueue(body); controller.close(); } }), kill() {} };
}

function processForFailure(): OfficialProcess {
  const body = new TextEncoder().encode(`${JSON.stringify({ type: "error", text: "构建失败" })}\n`);
  return { stdout: new ReadableStream({ start(controller) { controller.enqueue(body); controller.close(); } }), kill() {} };
}

function processForForemanSignal(): OfficialProcess {
  const body = new TextEncoder().encode(`${JSON.stringify({ type: "operator.signal", kind: "resource_request", severity: "blocking", summary: "容器内缺少 Git", required_resource: "git", requested_action: "由 Foreman 准备 Git", requires_action: true })}\n`);
  return { stdout: new ReadableStream({ start(controller) { controller.enqueue(body); controller.close(); } }), kill() {} };
}

describe("Bun business execution loop", () => {
  test("operator evidence retains terminal failures and risk stops across streamed replies without mixing projects or attempts", async () => {
    const app = createApp({ dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false });
    const asyncStore = await AsyncBusinessStore.open(AsyncProviderStateDatabase.from(new BunSqliteStateProvider({ dsn: "sqlite://:memory:" })));
    try {
      const system = app.store.createBusinessSystem({ name: "Evidence" });
      const project = app.store.createIntake({ name: "Owned", business_system_id: system.id });
      const other = app.store.createIntake({ name: "Sibling", business_system_id: system.id });
      const run = app.store.createBusinessRun(system.id)!;
      const units = app.store.listUnitRuns(run.id);
      const unit = units.find(u => u.unitId === project.id + ":operator")!;
      const sibling = units.find(u => u.unitId === other.id + ":operator")!;
      const scope = { runId: run.id, unitRunId: unit.id, sessionId: "session" };
      for (const store of [app.store, asyncStore]) {
        const put = (type: string, data: object) => store.appendEvent("operator." + type, { ...scope, ...data });
        await put("session.text.delta", { unitRunId: sibling.id, text: "never-sibling" });
        await put("session.text.delta", { runId: "another-run", text: "never-other-run" });
        await put("session.raw", { metadata: { update: { sessionUpdate: "agent_thought_chunk", content: { text: "never-thought" } } } });
        await put("session.text.delta", { metadata: { type: "reasoning" }, text: "never-reasoning" });
        await put("session.tool.finished", { metadata: { update: { rawOutput: 'error: {"reasoning":"never-expose","password":"never-password"}' } } });
        await put("session.tool.started", { metadata: { update: { toolCall: { toolCallId: "login", title: "check",
          rawInput: { command: "check session", token: "never-token", reasoning: "never-private" } } } } });
        const terminal = (toolCallId: string, data: string) => put("session.raw", {
          metadata: { update: { sessionUpdate: "tool_call_update", toolCallId, _meta: { terminal_output_delta: { data } } } },
        });
        await terminal("login", "BROWSER_SESSION_UNAVAILABLE 当前 Operator 没有有效授权");
        await put("session.raw", { metadata: { update: { sessionUpdate: "tool_call_update", toolCallId: "login", _meta: { terminal_exit: { exit_code: 1 } } } } });
        await put("session.tool.started", { sessionId: "other", metadata: { update: { toolCallId: "login", rawOutput: "different session" } } });
        const failed = await put("session.tool.finished", { metadata: { update: { toolCallId: "login", status: "failed" } } });
        await put("machine.call.started", { machineId: "machine", tool: "collect", callId: "collect" });
        await terminal("collect", JSON.stringify({ output: { stop: true, reason: "risk", delivered: false, count: 0, cookie: "never-cookie" } }));
        for (const fragment of "可见回复" + "片".repeat(150)) await put(store === asyncStore ? "message.delta" : "session.text.delta", { text: fragment });
        await put("session.text.delta", { attempt: 2, text: "next-attempt" });
        const evidence = (await readOperatorEvidence(store.db, run.id, [{ ...unit, status: "failed" }])).get(unit.id)!;
        expect(evidence.lastFailure).toEqual({ name: "check", output: "BROWSER_SESSION_UNAVAILABLE 当前 Operator 没有有效授权", seq: failed.seq, exitCode: 1 });
        expect((await readOperatorEvidence(store.db, run.id, [{ ...unit, status: "completed" }])).get(unit.id)?.lastFailure).toBeUndefined();
        expect(JSON.stringify(evidence)).not.toContain("never-");
        expect(JSON.stringify(evidence)).not.toContain("next-attempt");
        expect(evidence.items.map(i => i.output)).toContain("BROWSER_SESSION_UNAVAILABLE 当前 Operator 没有有效授权");
        expect(evidence.items.at(-1)?.output).toBe("可见回复" + "片".repeat(150));
        expect(evidence.items.find(item => item.callId === "login")).toMatchObject({ input: { command: "check session", token: "[REDACTED]" } });
        expect(evidence.risks).toContain("工具返回风险停止或不确定结果");
        const retry = (await readOperatorEvidence(store.db, run.id, [{ ...unit, attempt: 2 }])).get(unit.id)!;
        expect(retry.items.map(i => i.output)).toEqual(["next-attempt"]);
        expect(retry.truncated).toBe(true);
      }
      const path = `http://localhost/api/v1/business-systems/${system.id}/runs/${run.id}/diagnosis?project_id=${project.id}`;
      const response = await app.fetch(new Request(path));
      expect(response.status).toBe(200);
      const result = await response.text();
      expect(result).toContain("BROWSER_SESSION_UNAVAILABLE");
      expect(result).not.toContain("never-");
      const queued = app.store.enqueueOperatorSignal({ ...scope, unitId: unit.unitId, businessSystemId: system.id, projectId: project.id,
        source: "harness", kind: "failed", severity: "error", summary: "failure", requiresAction: true, refs: [], dedupeKey: "trace-failure" });
      app.store.db.query("INSERT INTO operator_faults(unit_run_id,attempt,reason,details,status,signal_id,created_at,updated_at) VALUES(?,?,'operator-execution-fault','{}','open',?,'now','now')")
        .run(unit.id, unit.attempt, queued.signal.id);
      const metadata = { signal_id: queued.signal.id, run_id: run.id, unit_run_id: unit.id };
      const evidence = await foremanFaultEvidence(app.store.db, queued.envelope.id, system.id, project.id, metadata);
      expect(evidence?.evidence?.items.at(-1)?.type).toBe("message");
      expect(await foremanFaultEvidence(app.store.db, queued.envelope.id, system.id, other.id, metadata)).toBeUndefined();
      expect(await foremanFaultEvidence(app.store.db, "wrong-inbox", system.id, project.id, metadata)).toBeUndefined();
    } finally { await asyncStore.close(); await app.shutdown(); }
  });
  test("a parallel Machine retains its claim and can still fail after its Operator finishes", () => {
    const store = new SqliteStore(":memory:");
    try {
      const system = store.createBusinessSystem({ name: "Parallel settlement" });
      const project = store.createIntake({ name: "Fixture", business_system_id: system.id });
      const operatorId = project.id + ":operator";
      const machineId = project.id + ":machine";
      store.updateBusinessSystemMetadata(system.id, { graph: { nodes: [{ id: machineId }, { id: operatorId }], edges: [] } });
      const run = store.createBusinessRun(system.id)!;
      store.listReadyUnitRuns(run.id);
      const operator = store.claimUnitRun(run.id, operatorId, "parallel-operator")!;
      const [machine] = store.listReadySourceMachineRuns(run.id);
      const attempt = store.startMachineAttempt(machine.id, machine.sessionId!, false)!;
      expect(store.completeUnitRun(operator.id, "completed")).toBeDefined();
      expect(store.getBusinessRun(run.id)?.status).toBe("running");
      expect(store.getUnitRun(run.id, machine.id)).toMatchObject({ status: "running", sessionId: machine.sessionId });
      expect(store.getUnitRunOwnerToken(machine.id)).toBe(attempt.ownerToken);
      expect(store.completeUnitRun(machine.id, "failed", [], "source unavailable", attempt.ownerToken)?.status).toBe("failed");
      expect(store.getBusinessRun(run.id)?.status).toBe("failed");
    } finally { store.close(); }
  });

  test("work log polls advance across empty ranges without skipping the next matching unit", async () => {
    const app = createApp({ dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false });
    const asynchronous = await AsyncBusinessStore.open(AsyncProviderStateDatabase.from(new BunSqliteStateProvider({ dsn: "sqlite://:memory:" })));
    try {
      const system = app.store.createBusinessSystem({ name: "Work cursor" });
      app.store.createIntake({ name: "Fixture", business_system_id: system.id });
      const run = app.store.createBusinessRun(system.id)!;
      const unit = app.store.listUnitRuns(run.id)[0];
      const path = `http://localhost/api/v1/business-systems/${system.id}/runs/${run.id}/work-log?unit_run_id=${unit.id}`;
      const syncRead = async (before?: number, after?: number) => {
        const response = await app.fetch(new Request(path + (before !== undefined ? "&before=" + before : after !== undefined ? "&after=" + after : "")));
        expect(response.status).toBe(200);
        return await response.json() as Awaited<ReturnType<typeof readRunWorkLogAsync>>;
      };
      for (const store of [app.store, asynchronous]) {
        const read = store instanceof SqliteStore ? syncRead : (before?: number, after?: number) =>
          readRunWorkLogAsync(store.db, run.id, [unit.id], before, after);
        const append = (unitRunId: string) => store.appendEvent("operator.session.tool.finished", { unitRunId, runId: run.id });
        const high = (await append("unrelated")).seq;
        const first = await read();
        expect(first).toMatchObject({ items: [], cursor: high, hasMore: false, olderCursor: null });
        expect(await read(undefined, first.cursor)).toEqual(first);
        const idle = (await append("unrelated")).seq;
        expect(await read(undefined, first.cursor)).toMatchObject({ items: [], cursor: idle });
        const sequences: number[] = [];
        for (let i = 0; i < 100; i++) sequences.push((await append(unit.id)).seq);
        const last = (await append("unrelated")).seq;
        const page = await read(undefined, idle);
        expect(page.items.map(item => item.seq)).toEqual(sequences.slice(0, 50));
        expect(page).toMatchObject({ cursor: sequences[49], hasMore: true, olderCursor: null });
        const tail = await read(undefined, page.cursor);
        expect(tail.items.map(item => item.seq)).toEqual(sequences.slice(50));
        expect(tail).toMatchObject({ cursor: last, hasMore: false, olderCursor: null });
        const latest = await read();
        expect(latest.items.map(item => item.seq)).toEqual(sequences.slice(50).reverse());
        expect(latest).toMatchObject({ cursor: last, olderCursor: sequences[50] });
        const older = await read(latest.olderCursor!);
        expect(older.items.map(item => item.seq)).toEqual(sequences.slice(0, 50).reverse());
        expect(older.olderCursor).toBeNull();
      }
    } finally { await asynchronous.close(); await app.shutdown(); }
  });

  test("shows script Machine calls and historical Harness details in the original run's work log", async () => {
    const root = mkdtempSync(join(tmpdir(), "mao-run-work-log-"));
    const app = createApp({ dbPath: ":memory:", legacyPath: ":memory:", storageRoot: root, dispatchWork: false });
    try {
      const system = app.store.createBusinessSystem({ name: "Work log" });
      const project = app.store.createIntake({ name: "Fixture", business_system_id: system.id });
      const operatorId = project.id + ":operator";
      app.store.updateBusinessSystemMetadata(system.id, { graph: {
        nodes: [{ id: operatorId }, { id: project.id + ":machine" }], edges: [],
      } });
      app.store.updateBusinessUnitScript(system.id, operatorId, [
        "const { machines: [machine] } = await Bun.file(process.env.MAO_SCRIPT_INPUT_FILE).json();",
        "const call = { type: 'mao.machine_call', machineId: machine.id, callId: 'format', name: 'format report' };",
        "console.log(JSON.stringify({ ...call, phase: 'started', input: { format: 'pdf', ['api_'+'key']: 'fixture-private' } }));",
        "console.log(JSON.stringify({ ...call, phase: 'finished', output: 'fixture result', exitCode: 0 }));",
        "console.log(JSON.stringify({ ...call, machineId: 'outside-this-run', phase: 'finished' }));",
        "console.log(JSON.stringify({ type: 'result', text: 'Done' }));",
      ].join("\n"));
      const run = app.store.createBusinessRun(system.id)!;
      const unit = app.store.listUnitRuns(run.id).find(({ unitId }) => unitId === operatorId)!;
      await app.operator.dispatch(run.id, unit.id);
      expect(app.store.getUnitRun(run.id, unit.id)).toMatchObject({ status: "completed", error: undefined });
      const scope = { runId: run.id, unitRunId: unit.id, sessionId: "harness-session" };
      app.store.appendEvent("operator.session.tool.started", { ...scope, metadata: { update: { toolCallId: "tool-1", title: "Build", rawInput: { command: "fixture" } } } });
      app.store.appendEvent("operator.session.tool.finished", { ...scope, metadata: { update: { toolCallId: "tool-1", _meta: { terminal_output_delta: { data: "fixture output" }, terminal_exit: { exit_code: 2 } } } } });
      app.store.appendEvent("operator.session.tool.started", { ...scope, unitRunId: "unrelated", metadata: {} });
      const path = `http://localhost/api/v1/business-systems/${system.id}/runs/${run.id}/work-log?unit_run_id=${unit.id}`;
      const page = await (await app.fetch(new Request(path))).json() as { items: Array<{ seq: number; type: string }> };
      expect(page.items).toHaveLength(4);
      expect(page.items).toMatchObject([
        { type: "tool", callId: "tool-1", status: "failed", output: "fixture output", exitCode: 2 },
        { type: "tool", callId: "tool-1", name: "Build", input: { command: "fixture" } },
        { type: "script", callId: "format", phase: "finished", output: "fixture result" },
        { type: "script", callId: "format", phase: "started", input: { format: "pdf", api_key: "[REDACTED]" } },
      ]);
      const follow = await (await app.fetch(new Request(path + "&after=" + page.items[2].seq))).json() as { items: Array<{ seq: number }> };
      expect(follow.items.map(({ seq }) => seq)).toEqual([page.items[1].seq, page.items[0].seq]);
    } finally {
      await app.shutdown();
      await rm(root, { recursive: true, force: true });
    }
  });
  test("rejects a signal disguised as a record and accepts legacy material records", async () => {
    const root = mkdtempSync(join(tmpdir(), "mao-operator-record-type-"));
    let recordType: string | undefined = "operator_signal";
    const app = createApp({ dbPath: ":memory:", legacyPath: ":memory:", storageRoot: root, dispatchWork: false,
      operator: { spawn: () => ({
        stdout: new Response(JSON.stringify({ type: "mao.record", record_type: recordType, kind: "test.record", ref: "record-test", summary: "Record type check" })
          + '\n{"type":"result","text":"done"}\n').body!, kill() {},
      }) },
    });
    try {
      const system = app.store.createBusinessSystem({ name: "Record types" });
      const project = app.store.createIntake({ name: "Project", business_system_id: system.id, skip_default_units: true });
      app.store.createBusinessUnit({ id: `${project.id}:operator`, businessSystemId: system.id, projectId: project.id, kind: "operator", name: "Operator", status: "pending", metadata: {} });
      app.store.saveHarnessProfile({ runtime: "claude-code", role: "operator", baseUrl: "", model: "fixture", mode: "session" });
      const execute = async () => {
        const run = app.store.createBusinessRun(system.id)!;
        const [unit] = app.store.listUnitRuns(run.id);
        await app.operator.dispatch(run.id, unit.id);
        return app.store.getUnitRun(run.id, unit.id);
      };
      expect(await execute()).toMatchObject({ status: "failed", error: "operator-direct-product-forbidden", outputs: [] });
      expect(app.store.listArtifacts(project.id)).toEqual([]);
      recordType = undefined;
      expect(await execute()).toMatchObject({ status: "failed", error: "operator-direct-product-forbidden", outputs: [] });
      expect(app.store.listArtifacts(project.id)).toEqual([]);
    } finally {
      await app.stop();
      await rm(root, { recursive: true, force: true });
    }
  });

  test("returns the Foreman decision and next step to the requesting script Operator", async () => {
    const root = mkdtempSync(join(tmpdir(), "mao-script-permission-feedback-"));
    const app = createApp({ dbPath: ":memory:", legacyPath: ":memory:", storageRoot: root, dispatchWork: false,
      foreman: { spawn: async () => ({
        stdout: new Response('{"type":"result","result":"Use the cached repository instead of requesting host access."}\n').body!, kill() {},
      }) },
    });
    try {
      const system = app.store.createBusinessSystem({ name: "Returned permission" });
      const project = app.store.createIntake({ name: "Script project", business_system_id: system.id, skip_default_units: true });
      const unit = app.store.createBusinessUnit({ id: `${project.id}:operator`, businessSystemId: system.id, projectId: project.id, kind: "operator", name: "Script Operator", status: "pending", metadata: {} });
      app.store.saveHarnessProfile({ runtime: "claude-code", role: "foreman", baseUrl: "", model: "fixture", mode: "session" });
      app.store.updateBusinessUnitScript(system.id, unit.id, [
        "const input = await Bun.file(process.env.MAO_SCRIPT_INPUT_FILE).json();",
        "const feedback = input.permissionFeedback?.at(-1);",
        "console.log(JSON.stringify(feedback ? { type: 'result', text: feedback.reason + ' / ' + feedback.nextStep }",
        "  : { type: 'mao.signal', kind: 'permission_request', summary: 'Extra sandbox capability', permission_request: { readOnly: false } }));",
      ].join("\n"));
      const run = app.store.createBusinessRun(system.id)!;
      const unitRun = app.store.listUnitRuns(run.id)[0];
      await app.operator.dispatch(run.id, unitRun.id);
      const signals = app.store.listOperatorSignals(system.id).filter((item) => item.kind === "permission_request");
      expect(signals).toHaveLength(1);
      expect(app.store.getUnitRun(run.id, unitRun.id)?.status).toBe("waiting_resources");
      const inboxId = app.store.getActionRequest(`action:${signals[0].id}`)?.foremanInboxId;
      expect(inboxId).toBeTruthy();
      await app.foreman.dispatch(inboxId!);
      const feedback = app.store.getOperatorPermissionFeedback(unitRun.id);
      expect(feedback).toHaveLength(1);
      expect(feedback[0].reason).toContain("Use the cached repository");
      expect(feedback[0].nextStep).toBeTruthy();
      expect(app.store.getUnitRun(run.id, unitRun.id)?.status).toBe("queued");
      await app.operator.dispatch(run.id, unitRun.id);
      expect(app.store.getUnitRun(run.id, unitRun.id)?.status).toBe("completed");
      expect(app.store.listArtifacts(project.id)).toEqual([]);
    } finally {
      await app.stop();
      await rm(root, { recursive: true, force: true });
    }
  });

  test("runs a pure JavaScript Operator through Bun and publishes its records", async () => {
    const root = mkdtempSync(join(tmpdir(), "mao-script-operator-"));
    const app = createApp({ dbPath: ":memory:", legacyPath: ":memory:", storageRoot: root, dispatchWork: false });
    try {
      const system = app.store.createBusinessSystem({ name: "Script workarea" });
      const project = app.store.createIntake({ name: "Script project", business_system_id: system.id, skip_default_units: true });
      const unit = app.store.createBusinessUnit({ id: `${project.id}:operator`, businessSystemId: system.id, projectId: project.id, kind: "operator", name: "Script Operator", status: "pending", metadata: {} });
      app.store.updateBusinessUnitScript(system.id, unit.id, [
        "const input = await Bun.file(process.env.MAO_SCRIPT_INPUT_FILE).text();",
        "const context = JSON.parse(input);",
        "console.log(JSON.stringify({ type: 'result', result: `脚本收到 ${context.runId}` }));",
      ].join("\n"));
      const run = app.store.createBusinessRun(system.id)!;
      const unitRun = app.store.listUnitRuns(run.id)[0];
      await app.operator.dispatch(run.id, unitRun.id);
      expect(app.store.getUnitRun(run.id, unitRun.id)?.status).toBe("completed");
      expect(app.store.listArtifacts(project.id)).toHaveLength(0);
    } finally {
      await app.stop();
      await rm(root, { recursive: true, force: true });
    }
  });

  test("rejects direct staged Operator products before downstream dispatch", async () => {
    const root = mkdtempSync(join(tmpdir(), "mao-material-handoff-"));
    const app = createApp({
      dbPath: ":memory:", legacyPath: ":memory:", storageRoot: root, dispatchWork: false,
      operator: { spawn: () => processForRecord() },
    });
    try {
      const system = app.store.createBusinessSystem({ name: "File handoff" });
      const project = app.store.createIntake({ name: "Producer", business_system_id: system.id, repo_url: "https://example.test/producer", skip_default_units: true });
      app.store.createBusinessUnit({ id: project.id + ":operator", businessSystemId: system.id, projectId: project.id,
        kind: "operator", name: "Producer Operator", status: "ready", metadata: {} });
      app.store.updateBusinessSystemMetadata(system.id, { graph: {
        nodes: [{ id: project.id + ":operator", type: "operator" }], edges: [],
      } });
      app.store.saveHarnessProfile({ runtime: "codex", role: "operator", baseUrl: "", model: "fixture", mode: "session" });
      const run = app.store.createBusinessRun(system.id)!;
      const [unitRun] = app.store.listReadyUnitRuns(run.id);
      await app.operator.dispatch(run.id, unitRun.id);
      expect(app.store.getUnitRun(run.id, unitRun.id)).toMatchObject({
        status: "failed", error: "operator-direct-product-forbidden", outputs: [],
      });
      expect(app.store.listArtifacts(project.id)).toEqual([]);
      expect(app.store.listReadyUnitRuns(run.id)).toEqual([]);
    } finally {
      await app.shutdown();
      await rm(root, { recursive: true, force: true });
    }
  });

  test("stages only the Operator project's registered sources and clears private upload copies", async () => {
    const root = mkdtempSync(join(tmpdir(), "mao-operator-sources-"));
    const storageRoot = join(root, "factory");
    const folder = join(root, "chosen");
    mkdirSync(folder);
    await Bun.write(join(folder, "readme.txt"), "chosen project");
    const app = createApp({ dbPath: ":memory:", legacyPath: ":memory:", storageRoot, dispatchWork: false });
    const warehouse = new Warehouse(storageRoot, app.store.db, app.store.clock);
    let mounts: PreparedProjectSources["mounts"] | undefined;
    const operator = new OperatorCoordinator({
      store: app.store, events: app.events,
      prepareSources: (project) => prepareProjectSources(project, (digest) => {
        const row = app.store.db.query<{ size: number }>("SELECT size FROM intake_uploads WHERE digest=?").get(digest);
        return row ? { path: warehouse.blobPath(digest), size: row.size } : undefined;
      }, [storageRoot]),
      spawn: async (argv, options) => {
        mounts = options.projectSources;
        expect(options.foremanMailbox).toBeUndefined();
        expect(mounts?.length).toBe(2);
        const upload = mounts?.find(({ source }) => source !== folder);
        expect(upload).toBeDefined();
        expect(await Bun.file(upload!.source).text()).toBe("upload bytes");
        expect(await Bun.file(join(mounts!.find(({ source }) => source === folder)!.source, "readme.txt")).text()).toBe("chosen project");
        const prompt = argv.at(-1);
        expect(prompt).toContain(`/mao/sources/${upload!.index}`);
        expect(prompt).toContain("fixture upload.txt");
        expect(prompt).not.toContain(root);
        expect(prompt).not.toContain("other-project.invalid");
        return processForResult();
      },
    });
    try {
      const system = app.store.createBusinessSystem({ name: "Source isolation" });
      const form = new FormData();
      form.set("name", "Source project");
      form.set("business_system_id", system.id);
      form.set("local_folder", folder);
      form.set("files", new File(["upload bytes"], "fixture upload.txt"));
      const created = await app.fetch(new Request("http://localhost/api/v1/projects/intake", { method: "POST", body: form }));
      expect(created.status).toBe(201);
      const { project_id } = await created.json() as { project_id: string };
      const submitted = app.store.getProject(project_id)?.sources.find(({ kind }) => kind === "uploaded_file");
      const blob = warehouse.blobPath(submitted!.fileRef!.slice(6));
      chmodSync(blob, 0o600);
      app.store.createIntake({ name: "Unrelated", business_system_id: system.id, repo_url: "https://other-project.invalid/repo" });
      app.store.saveHarnessProfile({
        runtime: "codex", role: "operator", baseUrl: "", model: "fixture", mode: "session",
        image: `registry.example/operator@sha256:${"a".repeat(64)}`,
      });
      const run = app.store.createBusinessRun(system.id)!;
      const own = app.store.listUnitRuns(run.id).find(({ unitId }) => unitId === `${project_id}:operator`)!;
      await operator.dispatch(run.id, own.id);
      expect(app.store.getUnitRun(run.id, own.id)?.status).toBe("completed");
      const temporary = mounts?.find(({ source }) => source !== folder);
      if (process.platform !== "win32") {
        expect(temporary?.source).not.toBe(blob);
        expect(existsSync(temporary!.source)).toBe(false);
      }
      expect(await Bun.file(blob).text()).toBe("upload bytes");
      expect(await Bun.file(join(folder, "readme.txt")).text()).toBe("chosen project");
    } finally {
      await operator.close();
      app.stop();
      await rm(root, { recursive: true, force: true });
    }
  });

  test("pauses a container Operator when it asks Foreman for a missing source tool", async () => {
    const app = createApp({ dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false });
    const operator = new OperatorCoordinator({
      store: app.store,
      events: app.events,
      spawn: () => processForForemanSignal(),
      onForemanSignal: (signal) => { app.store.enqueueOperatorSignal(signal); },
    });
    try {
      const system = app.store.createBusinessSystem({ name: "Source tool wait" });
      const project = app.store.createIntake({ business_system_id: system.id, name: "Private source", repo_url: "https://git.example/private/repo" });
      app.store.saveHarnessProfile({ runtime: "codex", role: "operator", baseUrl: "", model: "fixture", mode: "session", image: `registry.example/operator@sha256:${"a".repeat(64)}` });
      const run = app.store.createBusinessRun(system.id)!;
      await operator.dispatch(run.id);
      const unit = app.store.listUnitRuns(run.id)[0];
      expect(unit).toMatchObject({ status: "waiting_resources", error: "waiting-foreman-action" });
      expect(app.store.listOperatorSignals(system.id).some((signal) => signal.kind === "resource_request" && signal.requiredResource === "git" && signal.status === "queued")).toBe(true);
    } finally {
      await operator.close();
      app.stop();
    }
  });

  test("defers repository source preparation to the container Operator", async () => {
    const app = createApp({ dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false });
    let started = false;
    const operator = new OperatorCoordinator({
      store: app.store, events: app.events,
      prepareSources: async () => { started = true; return undefined; },
      spawn: () => processForFailure(),
    });
    try {
      const system = app.store.createBusinessSystem({ name: "Late source cleanup" });
      app.store.createIntake({ name: "Source", business_system_id: system.id, repo_url: "https://example.invalid/repo" });
      app.store.saveHarnessProfile({
        runtime: "codex", role: "operator", baseUrl: "", model: "fixture", mode: "session",
        image: `registry.example/operator@sha256:${"a".repeat(64)}`,
      });
      const run = app.store.createBusinessRun(system.id)!;
      await operator.dispatch(run.id);
      expect(started).toBe(false);
      expect(app.store.listUnitRuns(run.id)[0]).toMatchObject({ status: "failed" });
    } finally {
      await operator.close();
      app.stop();
    }
  });

  test("waits for Foreman to adopt a repository before activating its Machine", async () => {
    const root = mkdtempSync(join(tmpdir(), "mao-source-wait-"));
    let provideCheckout = false;
    const app = createApp({
      dbPath: ":memory:", legacyPath: ":memory:", storageRoot: root,
      runtime: { health: async () => ({ available: true, platform: process.platform, machine: null, executable: "fixture", rootless: true }) },
      foreman: { spawn: (_argv, options) => {
        const checkout = join(options.foremanWorkspace!, "project-1");
        mkdirSync(checkout, { recursive: true });
        if (provideCheckout) {
          writeFileSync(join(checkout, "README.md"), "Project checkout");
        }
        const body = new TextEncoder().encode([
          JSON.stringify({ type: "item.completed", item: { type: "command_execution", command: "pwd", exit_code: 0 } }),
          JSON.stringify({ type: "item.completed", item: { type: "reasoning", text: "Checking source" } }),
          JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: "Source status checked" } }),
          JSON.stringify({ type: "turn.completed" }),
        ].join("\n") + "\n");
        return { stdout: new ReadableStream({ start(controller) { controller.enqueue(body); controller.close(); } }), kill() {} };
      } },
    });
    try {
      const system = app.store.createBusinessSystem({ name: "Source wait" });
      const project = app.store.createIntake({ business_system_id: system.id, name: "Repository", repo_url: "https://github.com/example/repository.git" });
      app.store.saveHarnessProfile({ runtime: "codex", role: "foreman", baseUrl: "", model: "fixture", mode: "session", executionMode: "trusted_container", image: `registry.example/foreman@sha256:${"a".repeat(64)}` });
      const run = app.store.createBusinessRun(system.id, "test", {}, [], false)!;
      app.store.authorizeBusinessRunDispatch(run.id);
      app.recoverQueuedWork();
      const machineRun = () => app.store.listUnitRuns(run.id).find((item) => item.unitId.endsWith(":machine"));
      for (let attempt = 0; attempt < 40 && machineRun()?.status !== "waiting_resources"; attempt += 1) await new Promise((resolve) => setTimeout(resolve, 5));
      expect(machineRun()).toMatchObject({ status: "waiting_resources", error: "waiting-foreman-action" });
      const sourceRequest = app.store.listOperatorSignals(system.id).find((signal) => signal.requiredResource === "project-source")!;
      const inboxId = app.store.listActionRequests().find(({ sourceId }) => sourceId === sourceRequest.id)!.foremanInboxId!;
      expect(app.store.db.query<{ waiting_foreman_id: string }>("SELECT waiting_foreman_id FROM unit_runs WHERE id=?").get(machineRun()!.id)?.waiting_foreman_id).toBe(inboxId);
      await app.foreman.dispatch(inboxId);
      expect(app.store.getForemanMessage(inboxId)).toMatchObject({ status: "done", businessStatus: "blocked_input", businessReason: "project-source-unavailable" });
      expect(machineRun()?.status).toBe("waiting_resources");
      expect(app.store.listOperatorSignals(system.id)).toHaveLength(1);
      expect(app.store.resumeForemanAction(run.id, machineRun()!.id, inboxId)).toBeUndefined();
      provideCheckout = true;
      const action = app.store.listActionRequests().find(({ sourceId }) => sourceId === sourceRequest.id)!;
      expect(app.store.retryWaitingForemanAction(run.id, machineRun()!.id, action.id)?.status).toBe("queued");
      await app.foreman.dispatch(inboxId);
      for (let attempt = 0; attempt < 40 && machineRun()?.status !== "completed"; attempt += 1) await new Promise((resolve) => setTimeout(resolve, 5));
      expect(app.store.getForemanMessage(inboxId)).toMatchObject({ status: "done", businessStatus: "applied" });
      expect(machineRun()).toMatchObject({ status: "completed", outputs: [`material://project-source/${project.id}`] });
    } finally {
      app.stop();
      await rm(root, { recursive: true, force: true });
    }
  });

  test("detaches a mistaken repository and retries the same Machine with the recorded requirements", async () => {
    const root = mkdtempSync(join(tmpdir(), "mao-source-correction-"));
    let launchedForeman = 0;
    const app = createApp({
      dbPath: ":memory:", legacyPath: ":memory:", storageRoot: root,
      runtime: { health: async () => ({ available: true, platform: process.platform, machine: null, executable: "fixture", rootless: true }) },
      foreman: { spawn: () => {
        launchedForeman += 1;
        return processForFailure();
      } },
      operator: { spawn: () => processForResult() },
    });
    const headers = { "content-type": "application/json" };
    try {
      const system = app.store.createBusinessSystem({ name: "Requirements-only system" });
      const project = app.store.createIntake({ business_system_id: system.id, name: "Card", repo_url: "https://example.invalid/card.git" });
      const [source] = project.sources;
      const operator = `${project.id}:operator`;
      const machine = `${project.id}:machine`;
      app.store.updateBusinessSystemMetadata(system.id, {
        graph: { nodes: [{ id: machine }, { id: operator }], edges: [{ source: machine, target: operator }] },
      });
      app.store.saveHarnessProfile({ runtime: "codex", role: "foreman", baseUrl: "", model: "fixture", mode: "session", executionMode: "trusted_container", image: `registry.example/foreman@sha256:${"a".repeat(64)}` });
      app.store.saveHarnessProfile({ runtime: "codex", role: "operator", baseUrl: "", model: "fixture", mode: "session" });
      const run = app.store.createBusinessRun(system.id, "test", {}, ["name=Test", "birthDate=2000-01-15"], true)!;
      app.recoverQueuedWork();
      for (let attempt = 0; attempt < 100 && !app.store.listActionRequests().length; attempt++) await new Promise((resolve) => setTimeout(resolve, 5));
      const action = app.store.listActionRequests()[0]!;
      await app.foreman.dispatch(action.foremanInboxId!);
      expect(app.store.getForemanMessage(action.foremanInboxId!)?.status).toBe("failed");
      expect(launchedForeman).toBe(1);
      const machineId = action.unitRunId!;
      const unit = () => app.store.getUnitRun(run.id, machineId);
      expect(unit()).toMatchObject({ status: "waiting_resources", error: "waiting-foreman-action" });
      const update = (body: object) => app.fetch(new Request(`http://localhost/api/v1/projects/${project.id}`, {
        method: "PATCH", headers, body: JSON.stringify(body),
      }));
      const removal = { sources: [{ id: source.id, remove: true }] };
      expect((await update(removal)).status).toBe(400);
      expect(app.store.getProject(project.id)?.sources).toHaveLength(1);
      const requirements = "Render a birthday card from name and birthDate.";
      const corrected = await update({ ...removal, requirements });
      expect(corrected.status).toBe(200);
      expect(app.store.getProject(project.id)).toMatchObject({ metadata: { requirements }, sources: [] });
      expect(app.store.getBusinessUnit(machine)?.machineRef).toBeUndefined();
      expect(app.store.eventsAfter().find(({ type }) => type === "project.source.detached")?.data).toMatchObject({
        projectId: project.id, sourceId: source.id, repository: source.repoUrl,
      });
      app.store.db.query("UPDATE unit_runs SET waiting_foreman_id=NULL WHERE id=?").run(machineId);
      const retry = await app.fetch(new Request(`http://localhost/api/v1/business-systems/${system.id}/runs/${run.id}/unit-runs/${machineId}/actions/${encodeURIComponent(action.id)}/retry`, {
        method: "POST", headers, body: "{}",
      }));
      expect(retry.status).toBe(202);
      await app.foreman.dispatchRetry(action.foremanInboxId!);
      for (let attempt = 0; attempt < 100 && app.store.getBusinessRun(run.id)?.status !== "completed"; attempt++) await new Promise((resolve) => setTimeout(resolve, 5));
      expect(launchedForeman).toBe(1);
      expect(app.store.getForemanMessage(action.foremanInboxId!)).toMatchObject({ status: "done", businessStatus: "applied" });
      expect(unit()).toMatchObject({ id: machineId, status: "completed", inputs: ["name=Test", "birthDate=2000-01-15"] });
      expect(app.store.getBusinessRun(run.id)?.status).toBe("completed");
    } finally {
      await app.shutdown();
      await rm(root, { recursive: true, force: true });
    }
  });
  test("uses ACP from a configured Operator image without host ACP discovery", async () => {
    const previous = process.env.MAO_ACP_AVAILABLE;
    delete process.env.MAO_ACP_AVAILABLE;
    let output!: ReadableStreamDefaultController<Uint8Array>;
    const frame = (value: Record<string, unknown>) => new TextEncoder().encode(JSON.stringify(value) + "\n");
    const app = createApp({
      dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false,
      runtime: { health: async () => ({ available: true, platform: "linux", executable: "kiri", machine: "linux-host", rootless: null }) },
      operator: { acpSpawn: (_argv, options) => ({
        stdout: new ReadableStream({ start(controller) { output = controller; } }),
        stdin: { write(data) {
          const request = JSON.parse(new TextDecoder().decode(data));
          if (request.method === "initialize") output.enqueue(frame({ jsonrpc: "2.0", id: request.id, result: { protocolVersion: 1 } }));
          if (request.method === "session/new") output.enqueue(frame({ jsonrpc: "2.0", id: request.id, result: { sessionId: "image-acp" } }));
          if (request.method === "session/prompt") {
            output.enqueue(frame({ jsonrpc: "2.0", method: "session/complete", params: { sessionId: "image-acp" } }));
            output.enqueue(frame({ jsonrpc: "2.0", id: request.id, result: { stopReason: "end_turn" } }));
          }
        } },
        kill() { output?.close(); },
      }) },
    });
    try {
      const system = app.store.createBusinessSystem({ name: "ACP image" });
      const project = app.store.createIntake({ business_system_id: system.id, name: "Project", repo_url: "https://example.test/project.git" });
      app.store.saveHarnessProfile({ runtime: "kimi-code", role: "operator", baseUrl: "", model: "fixture", mode: "session", image: `registry.example/operator@sha256:${"a".repeat(64)}` });
      app.store.updateOperatorBinding(system.id, `${project.id}:operator`, { harnessRuntime: "kimi-code" });
      const run = app.store.createBusinessRun(system.id)!;
      await app.operator.dispatch(run.id);
      expect(app.store.listUnitRuns(run.id).find(({ unitId }) => unitId === `${project.id}:operator`)).toMatchObject({ status: "completed" });
      expect(app.store.listArtifacts(project.id)).toEqual([]);
    } finally {
      app.stop();
      if (previous === undefined) delete process.env.MAO_ACP_AVAILABLE;
      else process.env.MAO_ACP_AVAILABLE = previous;
    }
  });

  test("reserves engine connection and registry configuration for the deployment", () => {
    for (const name of ["CONTAINER_HOST", "CONTAINER_CONNECTION", "CONTAINERS_CONF", "REGISTRY_AUTH_FILE"]) {
      expect(projectCredentialName(name)).toBe(false);
    }
    expect(projectCredentialName("PUBLISH_TOKEN")).toBe(true);
  });

  test("reports an intake Operator Harness mismatch and retries after rebinding", async () => {
    const root = mkdtempSync(join(tmpdir(), "mao-operator-mismatch-"));
    const invocations: string[] = [];
    const app = createApp({
      dbPath: ":memory:", legacyPath: ":memory:", storageRoot: root, dispatchWork: false,
      vault: new VaultStore(join(root, "vault.json"), join(root, "vault.key")),
      operator: { spawn: ([command]) => {
        invocations.push(command);
        return processForResult();
      } },
    });
    const request = (path: string, method = "GET", body?: unknown) => app.fetch(new Request(`http://localhost${path}`, {
      method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body),
    }));
    try {
      const profile = await request("/api/web/harnesses/configure", "POST", { runtime: "claude-code", role: "operator", model: "fixture" });
      expect(profile.status).toBe(200);
      const intake = await request("/api/v1/projects/intake", "POST", { name: "Harness mismatch", repo_url: "https://example.test/project.git",
        metadata: { operator_runtime: "OperatorRuntime:Codex@1" } });
      expect(intake.status).toBe(201);
      const project = await intake.json() as { id: string; businessSystemId: string };
      const unitId = `${project.id}:operator`;
      const systemRoute = `/api/v1/business-systems/${project.businessSystemId}`;
      const graph = await request(`/api/web/graph?scope=workarea&workarea=${project.businessSystemId}`);
      const { nodes } = await graph.json() as { nodes: Array<{ id: string }> };
      const mismatch = {
        reason: "operator-harness-mismatch", requiredRuntime: "codex", configuredRuntimes: ["claude-code"],
      };
      expect(nodes.find(({ id }) => id === unitId)).toMatchObject({ operatorBinding: { requestedRuntime: "codex", harnessRuntime: "codex", ...mismatch } });
      const unbound = app.store.createIntake({ name: "No runtime selected", business_system_id: app.store.createBusinessSystem({ name: "Separate workarea" }).id });
      const otherUnit = app.store.getBusinessUnit(unbound.id + ":operator");
      expect(otherUnit?.harnessRuntime).toBeUndefined();
      expect(resolveOperatorBinding(otherUnit!, app.store.listHarnessProfiles())).toMatchObject({ model: "fixture", explicitModel: false });

      const started = await request(`${systemRoute}/runs`, "POST", {});
      expect(started.status).toBe(201);
      const { id: runId, units } = await started.json() as { id: string; units: Array<{ id: string; unitId: string }> };
      const unitRunId = units.find((unit) => unit.unitId === unitId)!.id;
      await app.operator.dispatch(runId, unitRunId);
      const runs = await request(`${systemRoute}/runs`);
      const [run] = await runs.json() as Array<{ id: string; units: Array<{ id: string }> }>;
      expect(run.units.find(({ id }) => id === unitRunId)).toMatchObject({ status: "blocked", error: mismatch.reason, outputs: [] });
      expect(app.store.eventsAfter().find(({ type }) => type === "operator.run.blocked")?.data)
        .toMatchObject({ runId, unitRunId, ...mismatch });
      expect(app.store.eventsAfter().find(({ type }) => type === "operator.signal.created")?.data)
        .toMatchObject({ runId, unitRunId, kind: "blocked", detail: mismatch.reason });
      expect(invocations).toEqual([]);

      const binding = await request(`${systemRoute}/units/${encodeURIComponent(unitId)}/binding`, "PATCH", { harness_runtime: "claude-code" });
      expect(binding.status).toBe(200);
      expect(await binding.json()).toMatchObject({ binding: { harnessRuntime: "claude-code", profileId: "operator:claude-code" } });
      expect((await request(`/api/v1/runs/${runId}/retry`, "POST", {})).status).toBe(200);
      await app.operator.dispatch(runId, unitRunId);
      expect(app.store.getUnitRun(runId, unitRunId)?.status).toBe("completed");
      expect(invocations).toEqual(["claude"]);
    } finally {
      await app.shutdown();
    }
  });

  test("distinguishes Harness mismatch from other Operator binding errors", () => {
    const codex: HarnessProfile = {
      id: "operator:codex", runtime: "codex", role: "operator", model: "fixture", baseUrl: "", mode: "session",
      updatedAt: "2026-11-24T00:00:00.000Z",
    };
    const claude = { ...codex, id: "operator:claude-code", runtime: "claude-code" };
    const legacyClaude = { ...claude, id: "legacy-claude", runtime: "OperatorRuntime:Claude-Code@4" };
    const pi = { ...codex, id: "operator:pi", runtime: "pi" };
    const foreman = { ...codex, id: "foreman:codex", role: "foreman" };
    const unknown = { ...codex, id: "operator:unknown", runtime: "unknown" };
    expect(resolveOperatorBinding({ harnessRuntime: "codex" }, [foreman, unknown]))
      .toEqual({ reason: "operator-harness-not-configured" });
    expect(resolveOperatorBinding({ harnessRuntime: "OperatorRuntime:Codex@1" }, [pi, claude, legacyClaude, foreman, unknown]))
      .toEqual({ reason: "operator-harness-mismatch", requiredRuntime: "codex", configuredRuntimes: ["claude-code", "pi"] });
    expect(resolveOperatorBinding({ harnessRuntime: "unknown" }, [claude])).toEqual({ reason: "operator-harness-unsupported" });
    expect(resolveOperatorBinding({}, [codex, claude])).toEqual({ reason: "operator-harness-ambiguous" });
    expect(resolveOperatorBinding({ harnessRuntime: "codex", model: "-invalid" }, [codex, claude])).toEqual({ reason: "operator-model-invalid" });
  });

  test("persists a scoped Operator binding, projects it in the graph and invokes the exact model", async () => {
    const invocations: string[][] = [];
    const app = createApp({ dbPath: ":memory:", legacyPath: ":memory:", operator: { spawn: (argv) => {
      invocations.push(argv);
      return processForResult();
    } } });
    try {
      const system = app.store.createBusinessSystem({ name: "Binding" });
      const other = app.store.createBusinessSystem({ name: "Other" });
      const project = app.store.createIntake({ business_system_id: system.id, name: "Model", repo_url: "https://example.test/project.git" });
      const unitId = `${project.id}:operator`;
      app.store.saveHarnessProfile({ runtime: "codex", role: "operator", baseUrl: "", model: "codex-default", mode: "session" });
      app.store.saveHarnessProfile({ runtime: "OperatorRuntime:claude-code@4", role: "operator", baseUrl: "", model: "claude-default", mode: "session" });
      const bind = (body: unknown, systemId = system.id, id = unitId) =>
        app.fetch(new Request(`http://localhost/api/v1/business-systems/${systemId}/units/${encodeURIComponent(id)}/binding`, {
          method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
        }));
      const binding = { harness_runtime: "claude-code", model: "custom/model@v2" };
      expect((await bind({ ...binding, harness_runtime: "code" })).status).toBe(400);
      expect((await bind(binding, other.id)).status).toBe(404);
      expect((await bind(binding, system.id, `${project.id}:machine`)).status).toBe(404);
      const response = await bind(binding);
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ binding: { harnessRuntime: "claude-code", model: binding.model, effectiveModel: binding.model } });
      const graph = await (await app.fetch(new Request(`http://localhost/api/web/graph?scope=workarea&workarea=${system.id}`))).json() as { nodes: unknown[] };
      expect(graph.nodes.find((node) => (node as { id: string }).id === unitId)).toMatchObject({ operatorBinding: { effectiveModel: binding.model } });
      const run = app.store.createBusinessRun(system.id)!;
      await app.operator.dispatch(run.id);
      expect(invocations).toHaveLength(1);
      expect(invocations[0][0]).toBe("claude");
      expect(invocations[0][invocations[0].indexOf("--model") + 1]).toBe(binding.model);
      expect(app.store.getBusinessRun(run.id)?.status).toBe("completed");
      expect((await bind({ harness_runtime: "codex", model: null })).status).toBe(200);
      const next = app.store.createBusinessRun(system.id)!;
      await app.operator.dispatch(next.id);
      expect(invocations[1][0]).toBe("codex");
      expect(invocations[1][invocations[1].indexOf("--model") + 1]).toBe("codex-default");
    } finally { app.stop(); }
  });

  test("resumes the requesting project only after all of its required credentials are available", async () => {
    const root = mkdtempSync(join(tmpdir(), "mao-credentials-"));
    const credential = "local-test-credential";
    const invocations: Record<string, string>[] = [];
    const app = createApp({
      dbPath: ":memory:", legacyPath: ":memory:",
      vault: new VaultStore(join(root, "vault.json"), join(root, "vault.key")),
      operator: { spawn: (_args, { env }) => {
        invocations.push(env);
        if (env.VIDEO_API_KEY && env.PUBLISH_TOKEN) return processForResult(`Produced with ${credential}`);
        const requests = ["VIDEO_API_KEY", "VIDEO_API_KEY", "PUBLISH_TOKEN"].map((name) => JSON.stringify({ type: "mao.secret_request", name, purpose: "Fixture operation" })).join("\n");
        const body = new TextEncoder().encode(`${requests}\n`);
        return { stdout: new ReadableStream({ start(controller) { controller.enqueue(body); controller.close(); } }), kill() {} };
      } },
    });
    const post = async (path: string, body: unknown) => app.fetch(new Request(`http://localhost${path}`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    }));
    const waitFor = async (check: () => boolean) => {
      for (let attempt = 0; attempt < 40 && !check(); attempt += 1) await new Promise((resolve) => setTimeout(resolve, 5));
      expect(check()).toBe(true);
    };
    try {
      const system = await (await post("/api/v1/business-systems", { name: "项目资源" })).json() as { id: string };
      const project = await (await post("/api/v1/projects/intake", { business_system_id: system.id, name: "视频项目", repo_url: "https://example.test/video.git" })).json() as { id: string };
      const otherSystem = app.store.createBusinessSystem({ name: "Shared credentials" });
      const owner = app.store.createIntake({ business_system_id: otherSystem.id, name: "Credential owner" });
      const shared = app.store.createSecretRequest({ projectId: owner.id, name: "SHARED_VIDEO_KEY", vaultRef: `vault://secret/${randomUUID()}` });
      expect((await post(`/api/v1/secrets/requests/${shared.id}/value`, { value: credential })).status).toBe(200);
      app.store.saveHarnessProfile({ runtime: "codex", role: "operator", baseUrl: "https://example.invalid", model: "fixture", mode: "session" });
      const run = await (await post(`/api/v1/business-systems/${system.id}/runs`, {})).json() as { id: string };
      await waitFor(() => app.store.listUnitRuns(run.id)[0]?.status === "waiting_resources");
      const [signal] = app.store.listOperatorSignals(system.id);
      expect(signal).toMatchObject({ kind: "secret_request", refs: ["PUBLISH_TOKEN", "VIDEO_API_KEY"] });
      expect(app.store.listSecretRequests().filter(({ projectId }) => projectId === project.id)).toEqual([]);
      expect(app.store.listHumanActionCards(100, undefined, project.id).filter(({ kind }) => kind === "secret_request")).toEqual([]);
      const pending = await getPendingBusinessResourceSignal(app.store.db, signal.id);
      expect(pending).toBeDefined();
      const inboxId = pending!.foreman_inbox_id;
      app.store.claimForemanMessage(inboxId);
      const resolve = async (name: string, kind: string, resourceId?: string) => businessResourceRoutes(new Request("http://localhost/api/v1/factory/resources/resolve", {
        method: "POST", body: JSON.stringify({ signalId: signal.id, name, kind, resourceId }),
      }), { store: app.store, inboxId, readSecret: async () => credential, dispatch: () => undefined });
      expect(await (await resolve("VIDEO_API_KEY", "secret", shared.id)).json()).toMatchObject({ status: "bound" });
      expect((await resolve("PUBLISH_TOKEN", "request_human")).status).toBe(200);
      expect(app.store.listUnitRuns(run.id)[0]?.status).toBe("waiting_resources");
      expect(invocations).toHaveLength(1);
      const local = app.store.listSecretRequests().find(({ name }) => name === "PUBLISH_TOKEN")!;
      expect((await post(`/api/v1/secrets/requests/${local.id}/value`, { value: credential })).status).toBe(200);
      await waitFor(() => app.store.getBusinessRun(run.id)?.status === "completed");
      expect(invocations).toHaveLength(2);
      expect(invocations[1]).toMatchObject({ VIDEO_API_KEY: credential, PUBLISH_TOKEN: credential });
      expect(JSON.stringify(app.events.after())).not.toContain(credential);
      expect(app.store.listArtifacts(project.id).filter((artifact) => artifact.kind === "build.report")).toHaveLength(0);
      const next = app.store.createBusinessRun(system.id)!;
      await app.operator.dispatch(next.id);
      expect(invocations[2]).toMatchObject({ VIDEO_API_KEY: credential, PUBLISH_TOKEN: credential });
    } finally {
      await app.operator.close();
      await app.foreman.close();
      app.store.close();
      await rm(root, { recursive: true, force: true });
    }
  });

  test("keeps the dependency edges of an existing run when the system is edited", () => {
    const app = createApp({ dbPath: ":memory:", legacyPath: ":memory:" });
    try {
      const system = app.store.createBusinessSystem({ name: "DAG 快照" });
      const first = app.store.createIntake({ business_system_id: system.id, name: "First", repo_url: "https://example.test/first.git" });
      const second = app.store.createIntake({ business_system_id: system.id, name: "Second", repo_url: "https://example.test/second.git" });
      const source = `${first.id}:operator`;
      const target = `${second.id}:operator`;
      app.store.updateBusinessSystemMetadata(system.id, { graph: { edges: [{ source, target }] } });
      const earlier = app.store.createBusinessRun(system.id)!;
      app.store.updateBusinessSystemMetadata(system.id, { graph: { edges: [] } });
      const later = app.store.createBusinessRun(system.id)!;
      expect(app.store.listReadyUnitRuns(earlier.id).map(({ unitId }) => unitId)).toEqual([source]);
      expect(app.store.listReadyUnitRuns(later.id).map(({ unitId }) => unitId).sort()).toEqual([source, target].sort());
    } finally {
      app.stop();
    }
  });

  test("executes only units declared by an authored graph node set", () => {
    const app = createApp({ dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false });
    try {
      const system = app.store.createBusinessSystem({ name: "DAG node scope" });
      const first = app.store.createIntake({ business_system_id: system.id, name: "First", repo_url: "https://example.test/first.git" });
      app.store.createIntake({ business_system_id: system.id, name: "Second", repo_url: "https://example.test/second.git" });
      const selected = `${first.id}:operator`;
      app.store.updateBusinessSystemMetadata(system.id, { graph: { nodes: [{ id: selected, type: "operator" }], edges: [] } });
      const run = app.store.createBusinessRun(system.id)!;
      expect(app.store.listUnitRuns(run.id).map(({ unitId }) => unitId)).toEqual([selected]);
      expect(app.store.listReadyUnitRuns(run.id).map(({ unitId }) => unitId)).toEqual([selected]);
    } finally { app.stop(); }
  });

  test("dispatches a join once all predecessors complete in a historical frozen graph", () => {
    const app = createApp({ dbPath: ":memory:", legacyPath: ":memory:" });
    const { store } = app;
    try {
      const system = store.createBusinessSystem({ name: "DAG fan-in" });
      const operator = (name: string) => `${store.createIntake({ business_system_id: system.id, name }).id}:operator`;
      const root = operator("Root");
      const left = operator("Left");
      const right = operator("Right");
      const join = operator("Join");
      const edges = [
        { source: root, target: left }, { source: root, target: right },
        { source: right, target: join }, { source: left, target: join },
      ];
      store.updateBusinessSystemMetadata(system.id, { graph: { edges } });
      const run = store.createBusinessRun(system.id, "test", {}, ["cas://original"])!;
      const finish = (unitId: string, outputs: string[] = []) => {
        const unit = store.claimUnitRun(run.id, unitId, "fixture-session")!;
        store.completeUnitRun(unit.id, "completed", outputs);
        return unit.id;
      };

      expect(store.listReadyUnitRuns(run.id).map(({ unitId }) => unitId)).toEqual([root]);
      const completedRoot = finish(root, ["cas://root"]);
      store.db.exec("DELETE FROM business_run_edges; ALTER TABLE business_run_graphs DROP COLUMN edges_indexed");
      store.init();
      store.updateBusinessSystemMetadata(system.id, { graph: { edges: [] } });

      const ready = store.listReadyUnitRuns(run.id, completedRoot);
      expect(ready.map(({ unitId }) => unitId).sort()).toEqual([left, right].sort());
      expect(ready.map(({ inputs }) => inputs)).toEqual([["cas://original", "cas://root"], ["cas://original", "cas://root"]]);
      expect(store.db.query("SELECT edges_indexed FROM business_run_graphs WHERE run_id=?").get(run.id)).toEqual({ edges_indexed: 1 });

      const completedLeft = finish(left, ["cas://shared", "cas://left"]);
      expect(store.listReadyUnitRuns(run.id, completedLeft)).toEqual([]);
      const completedRight = finish(right, ["cas://right", "cas://shared", "cas://original"]);
      const joinInputs = ["cas://original", "cas://right", "cas://shared", "cas://left"];
      expect(store.listReadyUnitRuns(run.id, completedRight)).toMatchObject([{ unitId: join, inputs: joinInputs }]);
      expect(store.listReadyUnitRuns(run.id, completedRight)).toMatchObject([{ unitId: join, inputs: joinInputs }]);
      expect(store.claimUnitRun(run.id, join, "join-session")?.inputs).toEqual(joinInputs);
      expect(store.claimUnitRun(run.id, join, "duplicate-session")).toBeUndefined();
      expect(store.listReadyUnitRuns(run.id, completedRight)).toEqual([]);
    } finally { app.stop(); }
  });

  test("ensures the selected container runtime before a containerized Operator starts", async () => {
    const dbPath = ":memory:";
    let ensured = 0;
    let spawned = 0;
    const app = createApp({
      dbPath,
      legacyPath: dbPath,
      runtime: {
        health: async () => ({ available: false, platform: "linux", executable: "kiri", machine: "linux-host", rootless: null }),
        ensureReady: async () => { ensured += 1; return { available: true, platform: "linux", executable: "kiri", machine: "linux-host", rootless: null }; },
      },
      operator: { spawn: () => { spawned += 1; return processForResult(); } },
    });
    const headers = { "content-type": "application/json" };
    try {
      const system = await (await app.fetch(new Request("http://localhost/api/v1/business-systems", { method: "POST", headers, body: JSON.stringify({ name: "运行时就绪业务" }) }))).json() as { id: string };
      const project = await (await app.fetch(new Request("http://localhost/api/v1/projects/intake", { method: "POST", headers, body: JSON.stringify({ business_system_id: system.id, name: "容器步骤", repo_url: "https://example.test/runtime.git" }) }))).json() as { id: string };
      app.store.saveHarnessProfile({ runtime: "codex", role: "operator", baseUrl: "https://example.invalid", model: "codex-test", mode: "session", image: `registry.example/harness@sha256:${"a".repeat(64)}` });
      const run = await (await app.fetch(new Request(`http://localhost/api/v1/business-systems/${system.id}/runs`, { method: "POST", headers, body: JSON.stringify({}) }))).json() as { id: string };
      for (let attempt = 0; attempt < 30 && !app.store.listArtifacts(project.id).some((artifact) => artifact.kind === "build.report"); attempt += 1) await new Promise((resolve) => setTimeout(resolve, 5));
      expect(app.store.listArtifacts(project.id).filter((artifact) => artifact.kind === "build.report")).toHaveLength(0);
      expect(ensured).toBe(1);
      expect(spawned).toBe(1);
      expect(app.store.getBusinessRun(run.id)?.status).toBe("completed");
    } finally {
      await app.operator.close();
      await app.foreman.close();
      app.store.close();
    }
  });

  test("creates operator and machine units and records a Harness material", async () => {
    const dbPath = `.factory/business-runtime-${randomUUID()}.db`;
    const app = createApp({ dbPath, legacyPath: dbPath, operator: { spawn: () => processForResult() } });
    const headers = { "content-type": "application/json" };
    try {
      const system = await (await app.fetch(new Request("http://localhost/api/v1/business-systems", { method: "POST", headers, body: JSON.stringify({ name: "闭环业务" }) }))).json() as { id: string };
      const project = await (await app.fetch(new Request("http://localhost/api/v1/projects/intake", { method: "POST", headers, body: JSON.stringify({ business_system_id: system.id, name: "构建项目", repo_url: "https://example.test/repo.git" }) }))).json() as { id: string };
      const units = await (await app.fetch(new Request(`http://localhost/api/v1/business-systems/${system.id}/units`))).json() as Array<{ kind: string }>;
      expect(units.map((unit) => unit.kind).sort()).toEqual(["machine", "operator"]);
      app.store.saveHarnessProfile({ runtime: "codex", role: "operator", baseUrl: "https://example.invalid", model: "codex-test", mode: "session" });
      const runResponse = await app.fetch(new Request(`http://localhost/api/v1/business-systems/${system.id}/runs`, { method: "POST", headers, body: JSON.stringify({ trigger: "test" }) }));
      expect(runResponse.status).toBe(201);
      const run = await runResponse.json() as { id: string };
      for (let attempt = 0; attempt < 30 && app.store.getBusinessRun(run.id)?.status !== "completed"; attempt += 1) await new Promise((resolve) => setTimeout(resolve, 5));
      const artifacts = app.store.listArtifacts(project.id);
      expect(artifacts.filter((artifact) => artifact.kind === "build.report")).toHaveLength(0);
      const details = await (await app.fetch(new Request(`http://localhost/api/v1/runs/${run.id}`))).json() as { status: string; units: Array<{ status: string }> };
      expect(details.status).toBe("completed");
      expect(details.units).toHaveLength(2);
      expect(details.units.every((unit) => unit.status === "completed")).toBe(true);
    } finally {
      app.stop();
      await rm(dbPath, { force: true });
    }
  });

  test("reuses model connectivity from a bridged Foreman profile inside the Operator sandbox", async () => {
    const root = mkdtempSync(join(tmpdir(), "mao-operator-profile-fallback-"));
    const vault = new VaultStore(join(root, "vault.json"), join(root, "vault.key"));
    const environments: Array<Record<string, string>> = [];
    const app = createApp({
      dbPath: ":memory:", legacyPath: ":memory:", storageRoot: root, vault,
      runtime: { health: async () => ({ available: true, platform: process.platform, executable: "fixture", machine: null, rootless: true }) },
      operator: { spawn: (_argv, options) => {
        environments.push({ ...(options.env ?? {}) });
        expect(options).toMatchObject({ network: "bridge", allowOperatorBridge: true, egressBaseUrl: "https://provider.example" });
        expect(options.trustedForeman).toBeUndefined();
        expect(options.operatorSandboxGrant).toBeUndefined();
        return processForResult();
      } },
    });
    try {
      const system = app.store.createBusinessSystem({ name: "Automatic Operator" });
      const project = app.store.createIntake({ business_system_id: system.id, name: "Configured project" });
      const secretRef = "vault://harness/foreman/codex/fallback";
      vault.put(secretRef, "operator-provider-secret");
      app.store.saveHarnessProfile({
        runtime: "codex", role: "foreman", baseUrl: "https://provider.example", model: "fixture", mode: "session",
        executionMode: "trusted_container", image: `registry.example/foreman@sha256:${"a".repeat(64)}`, network: "bridge", secretRef,
      });
      const run = app.store.createBusinessRun(system.id)!;
      const unitRun = app.store.listUnitRuns(run.id).find(({ unitId }) => unitId === `${project.id}:operator`)!;
      await app.operator.dispatch(run.id, unitRun.id);
      expect(app.store.getUnitRun(run.id, unitRun.id)).toMatchObject({ status: "completed" });
      expect(environments[0]).toMatchObject({ OPENAI_API_KEY: "operator-provider-secret", OPENAI_BASE_URL: "https://provider.example/v1" });
      expect(app.store.listArtifacts(project.id)).toHaveLength(0);
    } finally {
      await app.shutdown();
      await rm(root, { recursive: true, force: true });
    }
  });

  test("resumes a historical bridge wait with default networking while preserving another unit's offline policy", async () => {
    const launches: string[] = [];
    const app = createApp({
      dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false,
      runtime: { health: async () => ({ available: true, platform: process.platform, executable: "fixture", machine: null, rootless: true }) },
      operator: { spawn: (_argv, options) => {
        launches.push(options.network!);
        return processForResult();
      } },
    });
    try {
      const store = app.store;
      const system = store.createBusinessSystem({ name: "Network recovery" });
      const first = store.createIntake({ business_system_id: system.id, name: "Default project" });
      const second = store.createIntake({ business_system_id: system.id, name: "Offline project" });
      const image = `registry.example/worker@sha256:${"a".repeat(64)}`;
      const baseUrl = "https://provider.example";
      store.saveHarnessProfile({
        runtime: "codex", role: "foreman", baseUrl, model: "fixture", mode: "session",
        executionMode: "trusted_container", image, network: "bridge",
      });
      const run = store.createBusinessRun(system.id, "test", {}, [], true)!;
      const permission = operatorStartupPermission(new HarnessEgressUnavailable(), { image, baseUrl, network: "egress" })!;
      const suspend = (projectId: string) => {
        const unitId = `${projectId}:operator`;
        const token = `owner:${unitId}`;
        const unit = store.claimUnitRun(run.id, unitId, `session:${unitId}`, { token, scope: "test", pid: process.pid })!;
        const { envelope, signal } = store.waitForOperatorPermission({
          ...permission, businessSystemId: system.id, projectId, unitId, unitRunId: unit.id, runId: run.id,
          source: "platform", refs: [], dedupeKey: unit.id,
        }, [], token)!;
        store.claimForemanMessage(envelope.id);
        store.finishForemanTurn(envelope.id, { businessStatus: "no_change" });
        return { unit, signal, actionId: `action:${signal.id}` };
      };
      const ready = suspend(first.id);
      const offline = suspend(second.id);
      app.runtimeRevisions.createRevision({
        businessSystemId: system.id, targetKind: "operator", targetId: offline.unit.unitId,
        configuration: { sandboxGrant: { network: "none" } }, patchSummary: "Keep this unit offline",
      });
      store.recoverOperatorNetworkWaits();
      store.recoverOperatorNetworkWaits();
      expect(store.getUnitRun(run.id, ready.unit.id)?.status).toBe("queued");
      expect(store.getUnitRun(run.id, offline.unit.id)?.status).toBe("waiting_resources");
      expect(store.listOperatorSignals(system.id).find(({ id }) => id === ready.signal.id)?.status).toBe("resolved");
      expect(store.getActionReceipt(ready.actionId)?.outcome).toBe("no_change");
      expect(store.db.query("SELECT id FROM runtime_permission_grants WHERE signal_id=?").get(ready.signal.id)).toBeNull();
      expect(store.db.query("SELECT seq FROM business_events WHERE type='run.unit.resumed' AND data LIKE ?").all(`%${ready.signal.id}%`)).toHaveLength(1);
      await app.operator.dispatch(run.id, ready.unit.id);
      expect(store.getUnitRun(run.id, ready.unit.id)).toMatchObject({ status: "completed", outputs: [] });
      expect(launches).toEqual(["bridge"]);
    } finally {
      await app.shutdown();
    }
  });

  test("routes Operator boot-time egress limits to Foreman and resumes only the granted wait", async () => {
    const root = mkdtempSync(join(tmpdir(), "mao-operator-egress-permission-"));
    const launches: string[] = [];
    const app = createApp({
      dbPath: ":memory:", legacyPath: ":memory:", storageRoot: root, dispatchWork: false,
      runtime: { health: async () => ({ available: true, platform: process.platform, executable: "fixture", machine: null, rootless: true }) },
      operator: { spawn: (_argv, options) => {
        launches.push(options.network!);
        if (options.operatorSandboxGrant?.network !== "bridge") throw new HarnessEgressUnavailable();
        expect(options.operatorSandboxGrant).toEqual({ network: "bridge", readOnly: true });
        return processForResult();
      } },
    });
    try {
      const system = app.store.createBusinessSystem({ name: "Scoped execution" });
      const project = app.store.createIntake({ business_system_id: system.id, name: "Input and output" });
      const unitId = `${project.id}:operator`;
      app.store.saveHarnessProfile({
        runtime: "codex", role: "operator", baseUrl: "https://provider.example", model: "fixture", mode: "session",
        image: `registry.example/worker@sha256:${"a".repeat(64)}`, network: "egress",
      });
      app.runtimeRevisions.createRevision({
        businessSystemId: system.id, targetKind: "operator", targetId: unitId,
        configuration: { sandboxGrant: { readOnly: true }, keep: "fixture" }, patchSummary: "Set execution configuration",
      });
      const run = app.store.createBusinessRun(system.id, "test", {}, ["quantity=2"], true)!;
      const operatorRun = app.store.listUnitRuns(run.id).find((item) => item.unitId === unitId)!;
      const previous = app.store.enqueueOperatorSignal({
        businessSystemId: system.id, projectId: project.id, runId: run.id, unitRunId: operatorRun.id, unitId,
        kind: "failed", severity: "error", summary: "Earlier unrelated failure", source: "platform", refs: [],
        requiresAction: true, dedupeKey: "older-action-already-applied",
      });
      app.store.claimForemanMessage(previous.envelope.id);
      app.store.finishForemanTurn(previous.envelope.id, { businessStatus: "applied" });
      const otherResource = app.store.createSecretRequest({
        projectId: project.id, name: "MAO_TEST_RESOURCE", vaultRef: "vault://test/existing-resource", status: "available",
      });
      app.store.linkUnitSecret(operatorRun.id, otherResource.id);
      await app.operator.dispatch(run.id, operatorRun.id);
      await app.operator.dispatch(run.id, operatorRun.id);
      expect(app.store.getUnitRun(run.id, operatorRun.id)).toMatchObject({ status: "waiting_resources", error: "waiting-foreman-action", inputs: ["quantity=2"] });
      expect(app.store.getBusinessRun(run.id)?.status).toBe("running");
      const signal = app.store.listOperatorSignals(system.id).find((item) => item.kind === "permission_request")!;
      const inbox = app.store.listForemanInbox().find((item) => item.id !== previous.envelope.id)!;
      const actionId = `action:${signal.id}`;
      expect(signal).toMatchObject({ kind: "permission_request", source: "platform", requiredResource: "sandbox-network", permissionRequest: { network: "bridge" } });
      expect(app.store.getActionRequest(actionId)).toMatchObject({ status: "open", foremanInboxId: inbox.id, unitRunId: operatorRun.id });
      expect(app.store.claimForemanMessage(inbox.id)?.status).toBe("claimed");
      app.store.finishForemanTurn(inbox.id, { businessStatus: "applied" });
      expect(app.store.getForemanMessage(inbox.id)).toMatchObject({ businessStatus: "no_change", businessReason: "sandbox-network-authorization-required" });
      expect(app.store.getActionReceipt(actionId)).toMatchObject({ outcome: "no_change", reason: "sandbox-network-authorization-required" });
      const diagnosis = await app.fetch(new Request(`http://localhost/api/v1/business-systems/${system.id}/runs/${run.id}/diagnosis?unit_run_id=${operatorRun.id}`));
      const diagnosticReceipt = (await diagnosis.json()).units?.[0]?.wait?.actions?.[0]?.receipt;
      expect(diagnosticReceipt).toMatchObject({ outcome: "no_change", decision: "platform" });
      expect(diagnosticReceipt?.nextStep).toContain("MAO");
      expect(app.store.resumeForemanAction(run.id, operatorRun.id, inbox.id)).toBeUndefined();
      expect(app.store.retryWaitingForemanAction(run.id, operatorRun.id, actionId)).toMatchObject({ id: inbox.id, status: "queued" });
      expect(app.store.resumeResourceRuns()).toEqual([]);
      expect(app.store.resumeResourceRuns(otherResource.id)).toEqual([]);
      app.store.recoverAppliedForemanActions();
      expect(app.store.resumeForemanAction(run.id, operatorRun.id, previous.envelope.id)).toBeUndefined();
      expect(app.store.listReadyUnitRuns(run.id)).toEqual([]);
      expect(app.store.getUnitRun(run.id, operatorRun.id)?.status).toBe("waiting_resources");
      const sibling = app.store.listUnitRuns(run.id).find((item) => item.unitId !== unitId)!;
      expect(app.store.completeUnitRun(sibling.id, "failed", [], "unrelated failure")?.status).toBe("failed");
      expect(app.store.retryBusinessRun(run.id)?.status).toBe("queued");
      expect(app.store.getUnitRun(run.id, operatorRun.id)?.status).toBe("waiting_resources");

      const otherRun = app.store.createBusinessRun(system.id, "test", {}, [], true)!;
      const otherOperator = app.store.listUnitRuns(otherRun.id).find((item) => item.unitId === unitId)!;
      await app.operator.dispatch(otherRun.id, otherOperator.id);
      const [otherSignal] = app.store.listOperatorSignals(system.id).filter((item) => item.unitRunId === otherOperator.id);
      app.store.cancelBusinessRun(otherRun.id);
      expect(app.store.getActionRequest(`action:${otherSignal.id}`)).toMatchObject({ status: "cancelled" });

      const apply = (patch: Record<string, unknown> = {}) => app.runtimeRevisions.grantOperatorPermission({
        businessSystemId: system.id, targetId: unitId, signalId: signal.id, unitRunId: operatorRun.id,
        scope: "queued", grant: { network: "bridge" }, ...patch,
      });
      expect(() => apply({ scope: "running" })).toThrow("PERMISSION_GRANT_STARTUP_SCOPE_INVALID");
      expect(() => apply({ grant: { network: "bridge", runAs: "root" } })).toThrow("PERMISSION_GRANT_STARTUP_SCOPE_INVALID");
      expect(() => apply({ signalId: otherSignal.id, unitRunId: otherOperator.id })).toThrow("PERMISSION_GRANT_SIGNAL_INVALID");
      const granted = apply();
      expect(granted.dispatchRunIds).toEqual([run.id]);
      expect(granted.revision.configuration).toEqual({ sandboxGrant: { network: "bridge", readOnly: true }, keep: "fixture" });
      expect(apply().permissionGrant.id).toBe(granted.permissionGrant.id);
      expect(app.store.getActionReceipt(actionId)).toMatchObject({ outcome: "applied", result: { permissionGrantId: granted.permissionGrant.id } });
      await app.operator.dispatch(run.id, operatorRun.id);
      expect(app.store.getUnitRun(run.id, operatorRun.id)).toMatchObject({
        status: "completed", inputs: ["quantity=2"], outputs: [],
      });
      expect(app.store.getUnitRun(otherRun.id, otherOperator.id)?.status).toBe("cancelled");
      expect(launches).toHaveLength(3);
    } finally {
      await app.shutdown();
      await rm(root, { recursive: true, force: true });
    }
  });

  test("persists ordinary Machine attempts, resumes them, and retries failed source activation", async () => {
    const root = mkdtempSync(join(tmpdir(), "mao-machine-lifecycle-"));
    const dbPath = join(root, "business.db");
    const sourceRoot = mkdtempSync(join(tmpdir(), "mao-machine-source-"));
    const source = join(sourceRoot, "source");
    mkdirSync(source);
    const app = createApp({ dbPath, legacyPath: dbPath, storageRoot: root, operator: { spawn: () => processForResult() } });
    try {
      const system = app.store.createBusinessSystem({ name: "Machine lifecycle" });
      const project = app.store.createIntake({ business_system_id: system.id, name: "Local source", local_folder: source });
      app.store.saveHarnessProfile({ runtime: "codex", role: "operator", baseUrl: "", model: "fixture", mode: "session" });
      const run = app.store.createBusinessRun(system.id, "test", {}, [], false)!;
      app.store.authorizeBusinessRunDispatch(run.id);
      rmSync(source, { recursive: true, force: true });
      app.recoverQueuedWork();
      for (let attempt = 0; attempt < 40 && app.store.getBusinessRun(run.id)?.status !== "failed"; attempt += 1) await new Promise((resolve) => setTimeout(resolve, 5));
      const machineRun = app.store.listUnitRuns(run.id).find(({ unitId }) => unitId === `${project.id}:machine`)!;
      expect(machineRun.status).toBe("failed");
      expect(app.store.getMachineAttempt(machineRun.id)).toMatchObject({ attempt: 1, status: "failed", sessionId: `machine:${machineRun.id}` });

      mkdirSync(source);
      expect(app.store.retryBusinessRun(run.id)?.status).toBe("queued");
      app.recoverQueuedWork();
      for (let attempt = 0; attempt < 40 && app.store.getBusinessRun(run.id)?.status !== "completed"; attempt += 1) await new Promise((resolve) => setTimeout(resolve, 5));
      expect(app.store.getBusinessRun(run.id)?.status).toBe("completed");
      expect(app.store.getMachineAttempt(machineRun.id)).toMatchObject({ attempt: 2, status: "completed" });
    } finally {
      await app.shutdown();
      await rm(root, { recursive: true, force: true, maxRetries: 5 });
      await rm(sourceRoot, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  test("rejects a cross-system DAG input before Operator dispatch", async () => {
    const dbPath = ".factory/business-dag-" + randomUUID() + ".db";
    const app = createApp({ dbPath, legacyPath: dbPath, dispatchWork: false });
    const headers = { "content-type": "application/json" };
    try {
      const system = app.store.createBusinessSystem({ name: "DAG 业务" });
      const project = app.store.createIntake({ business_system_id: system.id, name: "第一步", repo_url: "https://example.test/one.git" });
      const other = app.store.createBusinessSystem({ name: "Unrelated system" });
      const otherProject = app.store.createIntake({ business_system_id: other.id, name: "Unrelated project" });
      const foreign = app.store.addArtifact({ projectId: otherProject.id, recordType: "material", kind: "private", ref: "material://foreign-dag", summary: "外部业务私有内容", metadata: {} });
      app.store.updateBusinessSystemMetadata(system.id, { graph: {
        nodes: [project.id + ":operator"], edges: [],
      } });
      const response = await app.fetch(new Request("http://localhost/api/v1/business-systems/" + system.id + "/runs", {
        method: "POST", headers, body: JSON.stringify({ inputs: [foreign.ref] }),
      }));
      expect(response.status).toBe(400);
      expect(app.store.listBusinessRuns(system.id)).toEqual([]);
    } finally {
      app.stop();
      await rm(dbPath, { force: true });
    }
  });

  test("activates a Machine successor after an Operator completes", async () => {
    const dbPath = `.factory/business-dag-machine-${randomUUID()}.db`;
    const app = createApp({ dbPath, legacyPath: dbPath, operator: { spawn: () => processForResult() } });
    const headers = { "content-type": "application/json" };
    try {
      const system = app.store.createBusinessSystem({ name: "Generic Operator Machine flow" });
      const project = app.store.createIntake({
        business_system_id: system.id,
        name: "Requirements-only project",
        requirements: "Produce a generic project material from this requirement.",
      });
      const operator = `${project.id}:operator`;
      const machine = `${project.id}:machine`;
      app.store.updateBusinessSystemMetadata(system.id, {
        graph: { nodes: [{ id: operator, type: "operator" }, { id: machine, type: "machine" }], edges: [{ source: operator, target: machine }] },
      });
      app.store.saveHarnessProfile({ runtime: "codex", role: "operator", baseUrl: "https://example.invalid", model: "codex-test", mode: "session" });
      const response = await app.fetch(new Request(`http://localhost/api/v1/business-systems/${system.id}/runs`, {
        method: "POST", headers, body: JSON.stringify({}),
      }));
      expect(response.status).toBe(201);
      const run = await response.json() as { id: string };
      for (let attempt = 0; attempt < 50 && app.store.getBusinessRun(run.id)?.status !== "completed"; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      expect(app.store.getBusinessRun(run.id)?.status).toBe("completed");
      expect(app.store.listUnitRuns(run.id).map(({ unitId, status }) => ({ unitId, status }))).toEqual([
        { unitId: operator, status: "completed" },
        { unitId: machine, status: "completed" },
      ]);
      expect(app.store.listArtifacts(project.id).some(({ kind }) => kind === "project.source")).toBe(true);
    } finally {
      app.stop();
      await rm(dbPath, { force: true });
    }
  });

  test("rejects graph nodes outside the business units and explicit cross-system inputs", async () => {
    const dbPath = `.factory/business-boundaries-${randomUUID()}.db`;
    const app = createApp({ dbPath, legacyPath: dbPath, dispatchWork: false });
    const headers = { "content-type": "application/json" };
    try {
      const system = await (await app.fetch(new Request("http://localhost/api/v1/business-systems", { method: "POST", headers, body: JSON.stringify({ name: "边界业务" }) }))).json() as { id: string };
      const project = await (await app.fetch(new Request("http://localhost/api/v1/projects/intake", { method: "POST", headers, body: JSON.stringify({ business_system_id: system.id, name: "项目", repo_url: "https://example.test/boundary.git" }) }))).json() as { id: string };
      const graph = { nodes: [{ id: `${project.id}:operator` }, { id: "foreign-unit", type: "operator" }], edges: [] };
      const graphResponse = await app.fetch(new Request(`http://localhost/api/v1/business-systems/${system.id}/graph`, { method: "POST", headers, body: JSON.stringify({ graph }) }));
      expect(graphResponse.status).toBe(400);
      const other = app.store.createBusinessSystem({ name: "其他业务" });
      const foreignProject = app.store.createIntake({ business_system_id: other.id, name: "外部项目", repo_url: "https://example.test/foreign.git" });
      const foreignArtifact = app.store.addArtifact({ projectId: foreignProject.id, kind: "material", recordType: "material", ref: "material://foreign", summary: "外部物料", metadata: {} });
      const runResponse = await app.fetch(new Request(`http://localhost/api/v1/business-systems/${system.id}/runs`, { method: "POST", headers, body: JSON.stringify({ inputs: [foreignArtifact.ref] }) }));
      expect(runResponse.status).toBe(400);
    } finally {
      app.stop();
      await rm(dbPath, { force: true });
    }
  });

  test("blocks downstream operators when a predecessor fails", async () => {
    const dbPath = `.factory/business-dag-failure-${randomUUID()}.db`;
    const app = createApp({ dbPath, legacyPath: dbPath, operator: { spawn: () => processForFailure() } });
    const headers = { "content-type": "application/json" };
    try {
      const system = await (await app.fetch(new Request("http://localhost/api/v1/business-systems", { method: "POST", headers, body: JSON.stringify({ name: "失败传播业务" }) }))).json() as { id: string };
      const first = await (await app.fetch(new Request("http://localhost/api/v1/projects/intake", { method: "POST", headers, body: JSON.stringify({ business_system_id: system.id, name: "失败步骤", repo_url: "https://example.test/fail.git" }) }))).json() as { id: string };
      const second = await (await app.fetch(new Request("http://localhost/api/v1/projects/intake", { method: "POST", headers, body: JSON.stringify({ business_system_id: system.id, name: "下游步骤", repo_url: "https://example.test/downstream.git" }) }))).json() as { id: string };
      const source = `${first.id}:operator`;
      const target = `${second.id}:operator`;
      const graphResponse = await app.fetch(new Request(`http://localhost/api/v1/business-systems/${system.id}/graph`, { method: "POST", headers, body: JSON.stringify({ graph: { nodes: [{ id: source }, { id: target }], edges: [{ source, target }] } }) }));
      expect(graphResponse.status).toBe(200);
      app.store.saveHarnessProfile({ runtime: "codex", role: "operator", baseUrl: "https://example.invalid", model: "codex-test", mode: "session" });
      const run = await (await app.fetch(new Request(`http://localhost/api/v1/business-systems/${system.id}/runs`, { method: "POST", headers, body: JSON.stringify({}) }))).json() as { id: string };
      for (let attempt = 0; attempt < 200 && app.store.listUnitRuns(run.id).find((item) => item.unitId === target)?.status !== "blocked"; attempt += 1) await new Promise((resolve) => setTimeout(resolve, 5));
      expect(app.store.getBusinessRun(run.id)?.status).toBe("failed");
      const unitRuns = app.store.listUnitRuns(run.id);
      expect(unitRuns.find((item) => item.unitId === source)?.status).toBe("failed");
      expect(unitRuns.find((item) => item.unitId === target)?.status).toBe("blocked");
    } finally {
      app.stop();
      await rm(dbPath, { force: true });
    }
  });

  test("pins a BusinessRun to the validated MAO kernel snapshot", async () => {
    const app = createApp({ dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false });
    try {
      const ordinary=app.store.createBusinessSystem({name:"Unbound business"});
      const unbound=await app.fetch(new Request(`http://localhost/api/v1/business-systems/${ordinary.id}/runs`,{
        method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({dispatch:false,
          metadata:{kernel:{epoch:"unverified",execution:"legacy"},registry_route:{},legacy_run_id:"unverified",note:"retained"}}),
      }));
      expect(unbound.status).toBe(201);
      expect((await unbound.json() as {metadata:object}).metadata).toEqual({note:"retained"});
      const system = app.store.createBusinessSystem({
        name: "Kernel-bound business",
        metadata: { kernel: { registry_root: resolve("spec/examples/registry"), line: "explainer-multilang@5" } },
      });
      const response = await app.fetch(new Request(`http://localhost/api/v1/business-systems/${system.id}/runs`, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ dispatch: false }),
      }));
      expect(response.status).toBe(201);
      const run = await response.json() as { id: string; metadata: { kernel: { epoch: string; line: string; registry_root: string } } };
      expect(run.metadata.kernel.line).toBe("Line:explainer-multilang@5");
      expect(run.metadata.kernel.epoch).toMatch(/^e-[0-9a-f]{16}$/);
      expect(run.metadata.kernel.registry_root).toBe("registry://configured");
      const frozen=app.store.db.query<{manifest:string;release_id:string}>("SELECT manifest,release_id FROM management_releases WHERE run_id=?").get(run.id)!;
      const registry=JSON.parse(frozen.manifest).registry;
      expect(registry).toMatchObject({epoch:run.metadata.kernel.epoch,line:run.metadata.kernel.line,mode:"validation"});
      expect(registry.treeDigest).toMatch(/^sha256:[a-f0-9]{64}$/);
      expect(registry.payloadDigest).toMatch(/^sha256:[a-f0-9]{64}$/);
      expect(frozen.manifest).not.toContain("registry_root");
      expect(app.store.db.query("SELECT relation FROM management_lineage WHERE source_id=? AND target_id=?")
        .get("registry:"+registry.epoch,"release:"+frozen.release_id)).toEqual({relation:"registry-validation"});
      expect(app.store.db.query("SELECT 1 FROM management_lineage WHERE source_id=?").get("registry:unverified")).toBeNull();
      expect(app.events.after().some(({ type, data }) => type === "business-run.kernel.bound" && (data as any).runId === run.id)).toBe(true);
    } finally { app.stop(); }
  });
});
