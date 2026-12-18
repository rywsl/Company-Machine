import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createApp } from "../src/server";
import { createAsyncApp } from "../src/async-server";
import type { OfficialSpawn } from "../src/harness";
import { setActivePlatformSettingsOverride } from "../src/platform-settings";
import { request } from "../src/legacy/factoryctl";
import { operatorLoginTicket } from "../src/operator-browser-login";
import { readFaultRepair } from "../src/operator-run-rebuild";
import { readOperatorEvidence } from "../src/run-work-log";
import { FactoryError } from "../src/legacy/errors";
import { projectForemanTalkSources } from "../src/foreman-talk-source";
import type { ResearchBrowserRuntime } from "../src/research-browser";
import { completeBrowserResource } from "../src/business-resource-grants";
import type { AcpSpawn } from "../src/acp";
import { AsyncOperatorCoordinator } from "../src/async-coordinators";
import { AsyncBusinessStore } from "../src/async-db";
import { SqliteStore } from "../src/db";
import { AsyncProviderStateDatabase } from "../src/state-database";
import { BunSqliteStateProvider } from "../src/storage-bun-sql";
import { operatorDispatchTask, operatorMachines, operatorTask } from "../src/operator-machines";
import { AuthoredMachineRuntime, asyncAuthoredMachineState, syncAuthoredMachineState } from "../src/authored-machine";
import { captureAuthoredProjectSource } from "../src/authored-project-source";
import { authoredProjectSourceFormat } from "../src/authored-project-source";
import { canonicalBytes, digestBytes } from "../src/legacy/foundation";
import { LocalProvider } from "../src/legacy/sandbox";
import { LocalBlobProvider } from "../src/providers";
import { inspectDeliveryHistory } from "../src/production-history";
import { architectureGraph, validateBusinessArchitecture, type BusinessArchitecture, type ProductionPort, type ProductionUnitContract } from "../src/production-architecture";
import { productReceiptInsert, productReceiptValues } from "../src/production-delivery";
import { planSetup, setupProjection, setupRevision } from "../src/production-setup";
import { factoryAdmissionFailure } from "../src/factory-run";
import type { UnitRun } from "../src/models";

const digest = "sha256:" + "f".repeat(64);
const files = [{ path: "rows.csv", digest, ref: "cas://" + digest, size: 7 }];
const csv = { kind: "rows.csv", summary: "rows", files };
const output = (portId: string, artifactKind: string, acceptance: unknown = { required: true }): ProductionPort =>
  ({ portId, artifactKind, acceptance, phaseKey: portId, schema: {} });

function architecture(systemId: string): BusinessArchitecture {
  const units = ["extract", "invoice", "parallel"].map((id): ProductionUnitContract => ({
    unitId: "stage-" + id, stageKey: id, systemId, primaryOperatorId: id, primaryMachineId: "mach-" + id, name: id, purpose: "purpose-" + id,
    inputs: id === "parallel" ? [] : [{ portId: id === "extract" ? "source" : "rows", materialKind: id === "extract" ? "text" : "rows.csv", schema: { type: "string" } }],
    outputs: id === "extract" ? [output("table", "rows.csv", { requiredFiles: ["rows.csv"] }), output("note", "note", { required: false })]
      : id === "invoice" ? [output("bill", "bill.pdf")] : [output("optional", "report", { required: false })],
    retryBoundary: "unit", archivePolicy: "retain",
    automation: { preferredMode: "script", replacementMode: "script", replaceable: true, deterministicInput: true },
  }));
  return { schemaVersion: "mao.business-architecture/1", revisionId: "v1", systemId, units, systemInputs: units[0].inputs,
    conversions: [{ sourceUnitId: "stage-extract", targetUnitId: "stage-invoice", sourcePortId: "table", targetPortId: "rows", materialKind: "rows.csv" }],
    systemOutputs: units[1].outputs };
}

async function fixture(mode: string, existing?: SqliteStore | AsyncBusinessStore) {
  const store = existing ?? (mode === "sync" ? new SqliteStore(":memory:", ":memory:")
    : await AsyncBusinessStore.open(AsyncProviderStateDatabase.from(new BunSqliteStateProvider({ dsn: "sqlite://:memory:" }))));
  const system = await store.createBusinessSystem({ name: "Delivery" });
  const project = store instanceof SqliteStore ? store.createIntake({ business_system_id: system.id, name: "Fixture", skip_default_units: true })
    : await store.createProject({ businessSystemId: system.id, name: "Fixture" });
  const arch = architecture(system.id);
  const base = { businessSystemId: system.id, projectId: project.id, status: "ready" as const };
  const sourceRef = "cas://" + digest;
  const machine = { ...base, kind: "machine" as const, machineRef: sourceRef, metadata: { authoredMachine: {
    sourceRef, access: "system", entrypoint: "main.ts", tools: [{ name: "export", entrypoint: "main.ts", inputSchema: { type: "object" } }],
  } } };
  for (const unit of arch.units) {
    await store.createBusinessUnit({ ...base, id: unit.primaryOperatorId, name: unit.name, kind: "operator", harnessRuntime: "kimi-code", metadata: {} });
    await store.createBusinessUnit({ ...machine, id: unit.primaryMachineId, name: unit.name });
  }
  const publish = async () => {
    expect(validateBusinessArchitecture(arch, await store.listBusinessUnits(system.id)).errors).toEqual([]);
    await store.updateBusinessSystemMetadata(system.id, { productionArchitecture: arch });
  };
  await publish();
  const start = async (parameters?: Record<string, string>) => store instanceof SqliteStore
    ? store.createBusinessRun(system.id, "manual", {}, [], true, {}, undefined, { parameters })!
    : await store.createBusinessRun({ businessSystemId: system.id, parameters });
  const claim = async (runId: string, unitId = "extract") => store instanceof SqliteStore ? store.claimUnitRun(runId, unitId, "claim")
    : await store.claimUnitRun(runId, unitId, "claim", ["material://injected"]);
  const produce = async (attempt: UnitRun, products: Record<string, unknown>[], machineId = "mach-" + attempt.unitId) =>
    await store.recordMachineOutputs({ machineId, operatorId: attempt.unitId, runId: attempt.runId, unitRunId: attempt.id,
      attempt: attempt.attempt, callId: crypto.randomUUID(), products });
  const finish = async (attempt: UnitRun, refs: string[] = []) => store instanceof SqliteStore
    ? store.completeUnitRun(attempt.id, "completed", refs) : await store.completeUnitRun(attempt.id, "completed", refs, undefined, "claim");
  return { store, system, machine, arch, publish, start, claim, produce, finish };
}

async function replacementFixture(mode: string, existing?: SqliteStore | AsyncBusinessStore) {
  const f = await fixture(mode, existing);
  const { store, system, arch, machine } = f;
  arch.units = arch.units.slice(0, 1);
  arch.systemOutputs = [arch.units[0].outputs[0]];
  arch.conversions = [];
  const publish = async (primaryMachineId: string) => {
    arch.units[0].primaryMachineId = primaryMachineId;
    arch.revisionId = crypto.randomUUID();
    const current = (await store.getBusinessSystem(system.id))!;
    const result = await store.applyProductionSetup({ action: "graph", systemId: system.id,
      input: { expectedRevision: setupRevision(current), architecture: arch } });
    expect(result.body).toMatchObject({ validation: { errors: [] } });
  };
  await publish("mach-extract");
  const blocked = async (resource = false, requiredResource = arch.units[0].primaryMachineId) => {
    const run = await f.start({ source: "上海火锅" });
    const attempt = store instanceof SqliteStore
      ? store.claimUnitRun(run.id, "extract", "claim", { token: "claim", scope: "fixture", pid: process.pid })!
      : (await f.claim(run.id))!;
    if (resource) {
      const signal = { runId: run.id, unitRunId: attempt.id, unitId: attempt.unitId, businessSystemId: system.id,
        projectId: machine.projectId, kind: "resource_request", severity: "blocking", summary: "主 Machine 未就绪",
        requiredResource, refs: [], source: "harness", requiresAction: true, dedupeKey: attempt.id } as const;
      if (store instanceof SqliteStore) store.waitForOperatorPermission({ ...signal, refs: [] }, [], "claim");
      else await store.recordOperatorSignalAndWake(signal, "claim", "waiting-foreman-action");
    } else {
      const failed = store instanceof SqliteStore ? store.completeUnitRun(attempt.id, "completed", [], undefined, "claim") : await f.finish(attempt);
      expect(failed?.status).toBe("failed");
    }
    const action = (await store.db.query<{ id: string; foreman_inbox_id: string }>(
      "SELECT id,foreman_inbox_id FROM action_requests WHERE unit_run_id=?").get(attempt.id))!;
    const source = { runId: run.id, unitRunId: attempt.id, attempt: attempt.attempt, projectId: machine.projectId, inboxId: action.foreman_inbox_id };
    return { source, actionId: action.id };
  };
  return { ...f, publish, blocked };
}

async function taskOrigin(store: SqliteStore | AsyncBusinessStore, attempt: UnitRun) {
  const operator = (await store.getBusinessUnit(attempt.unitId))!;
  const runtime = {} as AuthoredMachineRuntime;
  const initial = await operatorDispatchTask(runtime, store, operator, attempt, {});
  const call = operatorMachines(runtime, store, operator, attempt, "claim", () => true, () => {})!;
  const refreshed = await call("operator.task.get", {}, "read-origin") as typeof initial;
  expect(refreshed.runOrigin).toEqual(initial.runOrigin);
  return initial.runOrigin;
}

test("operator run origin distinguishes a new Web run from retries and ignores untrusted recovery labels", async () => {
  for (const mode of ["sync", "async"]) {
    const { store, system, claim, finish } = await replacementFixture(mode);
    try {
      const start = async (trigger: string) => {
        const metadata = { rebuiltFrom: "untrusted-run", sourceAttempt: 7, verificationFor: { runId: "untrusted-target" } };
        const parameters = { source: "example" };
        const run = store instanceof SqliteStore
          ? store.createBusinessRun(system.id, trigger, metadata, [], true, {}, undefined, { parameters })!
          : await store.createBusinessRun({ businessSystemId: system.id, trigger, metadata, parameters });
        return (await claim(run.id))!;
      };
      const first = await start("web");
      expect(await taskOrigin(store, first)).toEqual({ kind: "independent", trigger: "web" });
      expect((await finish(first))?.status).toBe("failed");
      await store.retryBusinessRun(first.runId);
      const retry = (await claim(first.runId))!;
      expect(await taskOrigin(store, retry)).toEqual({ kind: "retry", trigger: "web", initialKind: "independent" });
      await expect(taskOrigin(store, first)).rejects.toMatchObject({ code: "AUTHORED_MACHINE_CALL_ENDED" });
      expect(await taskOrigin(store, await start("web"))).toEqual({ kind: "independent", trigger: "web" });
      expect(await taskOrigin(store, await start("foreman-rebuild"))).toEqual({ kind: "unknown", trigger: "foreman-rebuild" });
      expect(await taskOrigin(store, await start("custom-trigger-text"))).toEqual({ kind: "unknown", trigger: "other" });
    } finally { await store.close(); }
  }
});

test("rebuilding a replaced primary preserves inputs and verifies only the replacement's accepted output", async () => {
  for (const mode of ["sync", "async"]) for (const resource of [false, true]) {
    const { store, system, publish, blocked, claim, produce, finish } = await replacementFixture(mode);
    try {
      const { source, actionId } = await blocked(resource);
      const recover = async (input = source) => {
        const result = await store.rebuildBusinessRun(system.id, input);
        return "receipt" in result ? result.receipt : result;
      };
      await expect(recover()).rejects.toMatchObject({ code: "RUN_REBUILD_UNAVAILABLE" });
      expect(await store.claimForemanMessage(source.inboxId, "repair")).toBeDefined();
      await expect(recover()).rejects.toMatchObject({ code: "RUN_REBUILD_UNCHANGED" });
      await publish("mach-parallel");
      await expect(recover({ ...source, projectId: "other" })).rejects.toMatchObject({ code: "RUN_REBUILD_UNAVAILABLE" });
      await expect(recover({ ...source, attempt: 2 })).rejects.toMatchObject({ code: "RUN_REBUILD_UNAVAILABLE" });
      if (!resource) {
        const retryOld = async () => store.retryUnitFault(system.id, source);
        await expect(retryOld()).rejects.toMatchObject({ code: "RUN_REBUILD_REQUIRED" });
      }
      const result = await recover();
      expect(result).toMatchObject({ sourceRunId: source.runId, sourceAttempt: 1, status: "queued", idempotent: false });
      expect(await recover()).toMatchObject({ id: result.id, idempotent: true });
      expect(await store.listBusinessRuns(system.id)).toHaveLength(2);
      if (store instanceof SqliteStore) store.finishForemanTurn(source.inboxId, { claimToken: "repair", businessStatus: "applied" });
      else await store.replyForemanMessage(source.inboxId, "done", {}, "repair", "applied");
      expect(await store.getForemanMessage(source.inboxId)).toMatchObject({ status: "done", businessStatus: "verification_pending" });
      expect((await store.retryBusinessRun(source.runId))?.status).toBe("cancelled");
      const original = await store.db.query<{ production_contract: string }>("SELECT production_contract FROM unit_runs WHERE id=?").get(source.unitRunId);
      expect(JSON.parse(original!.production_contract).primaryMachineId).toBe("mach-extract");
      const first = (await claim(result.id))!;
      const origin = { kind: "rebuild", trigger: "foreman-rebuild", sourceRunId: source.runId,
        sourceUnitRunId: source.unitRunId, sourceAttempt: source.attempt };
      expect(await taskOrigin(store, first)).toEqual(origin);
      expect(first.inputs).toEqual(["source=上海火锅"]);
      expect((await finish(first))?.status).toBe("failed");
      expect((await store.getActionRequest(actionId))?.status).not.toBe("resolved");
      expect((await store.getForemanMessage(source.inboxId))?.businessStatus).toBe("verification_pending");
      await store.retryBusinessRun(result.id);
      const retry = (await claim(result.id))!;
      expect(await taskOrigin(store, retry)).toEqual({ ...origin, kind: "retry", initialKind: "rebuild" });
      expect((await finish(retry, await produce(retry, [csv], "mach-parallel")))?.status).toBe("completed");
      expect((await store.getActionRequest(actionId))?.status).toBe("resolved");
      expect(await store.getForemanMessage(source.inboxId)).toMatchObject({ businessStatus: "verified" });
      expect((await store.getBusinessRun(source.runId))?.status).toBe("cancelled");
    } finally { await store.close(); }
  }
});

test("only linked Foreman repairs share one fault thread across failures and verified delivery", async () => {
  for (const mode of ["sync", "async"]) {
    const { store, system, blocked, publish, claim, finish, produce } = await replacementFixture(mode);
    try {
      const { source, actionId } = await blocked();
      const root = (await store.getActionRequest(actionId))!.sourceId;
      const messages = async () => projectForemanTalkSources(store.db, (await store.listTalkMessages()).filter(m => m.role === "operator"));
      const close = async (id: string) => {
        if (store instanceof SqliteStore) store.finishForemanTurn(id, { claimToken: "repair", businessStatus: "applied" });
        else await store.replyForemanMessage(id, "done", {}, "repair", "applied");
      };
      expect(await store.claimForemanMessage(source.inboxId, "repair")).toBeDefined();
      await publish("mach-parallel");
      const result = await store.rebuildBusinessRun(system.id, source);
      const runId = "receipt" in result ? result.receipt.id : result.id;
      await close(source.inboxId);
      for (const attempt of [1, 2]) {
        const unit = (await claim(runId))!;
        expect((await finish(unit))?.status).toBe("failed");
        const [inboxId] = await store.listQueuedForemanMessageIds();
        const page = (await store.listTalkMessages()).filter(m => m.metadata.inbox_id === inboxId);
        const [item] = await projectForemanTalkSources(store.db, page);
        expect(item.metadata).toMatchObject({ fault_attempt: attempt, fault_thread_id: root, fault_recovery: { phase: "processing" } });
        const [spoof] = await projectForemanTalkSources(store.db, [{ ...item, metadata: { ...item.metadata,
          project_id: "another-project", fault_thread_id: root } }]);
        expect(spoof.metadata).not.toHaveProperty("fault_thread_id");
        const [foreign] = await projectForemanTalkSources(store.db, [{ ...item, metadata: { ...item.metadata,
          business_system_id: "another-system", fault_thread_id: root } }]);
        expect(foreign.metadata).not.toHaveProperty("fault_thread_id");
        expect(await store.claimForemanMessage(inboxId, "repair")).toBeDefined();
        expect(await store.retryUnitFault(system.id, { runId, unitRunId: unit.id, attempt, inboxId })).toBeDefined();
        await close(inboxId);
      }
      const retry = (await claim(runId))!;
      expect((await finish(retry, await produce(retry, [csv], "mach-parallel")))?.status).toBe("completed");
      const verified = await messages();
      expect(verified).toHaveLength(3);
      for (const item of verified) expect(item.metadata).toMatchObject({ fault_thread_id: root, fault_recovery: { phase: "verified" } });
      if (mode === "async") {
        const parent = await store.db.query<{ details: string }>("SELECT details FROM operator_faults WHERE unit_run_id=? AND attempt=1").get(retry.id);
        const { foremanRetryTo, ...old } = JSON.parse(parent!.details);
        expect(foremanRetryTo).toBe(2);
        await store.db.query("UPDATE operator_faults SET details=? WHERE unit_run_id=? AND attempt=1").run(JSON.stringify(old), retry.id);
        expect((await messages()).find(m => m.metadata.fault_attempt === 2)?.metadata.fault_thread_id).toBe(root);
      }
      const other = await blocked();
      await store.retryBusinessRun(other.source.runId);
      expect((await finish((await claim(other.source.runId))!))?.status).toBe("failed");
      const manual = (await messages()).filter(m => m.metadata.run_id === other.source.runId);
      expect(manual).toHaveLength(2);
      expect(new Set(manual.map(m => m.metadata.fault_thread_id)).size).toBe(2);
      for (const item of manual) {
        expect(item.metadata.fault_thread_id).toBe(item.metadata.signal_id);
        expect(item.metadata.fault_thread_id).not.toBe(root);
      }
    } finally { await store.close(); }
  }
});

test("verified replacement closes only its contiguous Foreman retry ancestors", async () => {
  for (const mode of ["sync", "async"]) for (const manual of [false, true]) {
    const { store, system, blocked, publish, claim, produce, finish } = await replacementFixture(mode);
    try {
      const { source, actionId } = await blocked();
      const close = async (id: string) => {
        if (store instanceof SqliteStore) store.finishForemanTurn(id, { claimToken: "repair", businessStatus: "applied" });
        else await store.replyForemanMessage(id, "repair", {}, "repair", "applied");
      };
      expect(await store.claimForemanMessage(source.inboxId, "repair")).toBeDefined();
      if (!manual) expect(await store.retryUnitFault(system.id, source)).toBeDefined();
      await close(source.inboxId);
      if (manual) await store.retryBusinessRun(source.runId);
      const previous = (await claim(source.runId))!;
      expect(previous.attempt).toBe(2);
      expect((await finish(previous))?.status).toBe("failed");
      const [inboxId] = await store.listQueuedForemanMessageIds();
      expect(await store.claimForemanMessage(inboxId, "repair")).toBeDefined();
      await publish("mach-parallel");
      const result = await store.rebuildBusinessRun(system.id, { ...source, attempt: 2, inboxId });
      await close(inboxId);
      expect((await store.getActionRequest(actionId))?.status).not.toBe("resolved");
      const current = (await claim("receipt" in result ? result.receipt.id : result.id))!;
      expect((await finish(current, await produce(current, [csv], "mach-parallel")))?.status).toBe("completed");
      expect((await store.getForemanMessage(inboxId))?.businessStatus).toBe("verified");
      const original = await store.getActionRequest(actionId);
      expect(original?.status === "resolved").toBe(!manual);
      expect((await store.getForemanMessage(source.inboxId))?.businessStatus === "verified").toBe(!manual);
      const items = await projectForemanTalkSources(store.db, (await store.listTalkMessages()).filter(m => m.role === "operator"));
      expect(items.filter(m => m.metadata.fault_thread_id === original?.sourceId)).toHaveLength(manual ? 1 : 2);
      if (!manual) for (const item of items) expect(item.metadata.fault_recovery).toMatchObject({ phase: "verified" });
    } finally { await store.close(); }
  }
});

test("a login request may rebuild a changed primary only after the same card is applied and the browser grant is live", async () => {
  for (const mode of ["sync", "async"]) {
    const { store, system, blocked, publish } = await replacementFixture(mode);
    try {
      const name = "SITE_LOGIN";
      const { source, actionId } = await blocked(true, name);
      const signalId = (await store.getActionRequest(actionId))!.sourceId;
      const ticket = operatorLoginTicket({ id: signalId, projectId: source.projectId, businessSystemId: system.id },
        { name, purpose: "搜索", entry: "https://example.org/login" });
      await store.db.query(ticket.sql).run(...ticket.params);
      await store.createHumanActionCard(ticket.card);
      await publish("mach-parallel");
      expect(await store.claimForemanMessage(source.inboxId, "repair")).toBeDefined();
      const recover = async () => store.rebuildBusinessRun(system.id, source);
      await expect(recover()).rejects.toMatchObject({ code: "RUN_REBUILD_UNAVAILABLE" });
      if (store instanceof SqliteStore) store.finishForemanTurn(source.inboxId, { claimToken: "repair" });
      else await store.replyForemanMessage(source.inboxId, "login", {}, "repair");
      await store.db.query("UPDATE browser_authorizations SET status='finishing' WHERE id=?").run(signalId);
      expect(await completeBrowserResource(store, { signalId, name, accountId: ticket.card.payload.accountId })).toEqual([]);
      await store.db.query("UPDATE browser_authorizations SET status='applied' WHERE id=?").run(signalId);
      await store.db.query("UPDATE human_action_cards SET status='applied' WHERE source_ref=?").run(signalId);
      expect(await store.retryWaitingForemanAction(source.runId, source.unitRunId, actionId)).toMatchObject({ status: "queued" });
      expect(await store.claimForemanMessage(source.inboxId, "repair-2")).toBeDefined();
      await store.db.query("UPDATE business_resource_grants SET revoked_at=? WHERE binding_name=?").run(store.timestamp(), name);
      await expect(recover()).rejects.toMatchObject({ code: "RUN_REBUILD_UNAVAILABLE" });
      await store.db.query("UPDATE business_resource_grants SET revoked_at=NULL WHERE binding_name=?").run(name);
      const result = await recover();
      const receipt = "receipt" in result ? result.receipt : result;
      expect(receipt).toMatchObject({ sourceRunId: source.runId, sourceAttempt: 1 });
      expect((await store.listUnitRuns(receipt.id))[0].inputs).toEqual(["source=上海火锅"]);
    } finally { await store.close(); }
  }
});

test("unsafe replay or changed acceptance rolls back the replacement and preserves the old wait", async () => {
  for (const mode of ["sync", "async"]) {
    const { store, system, arch, publish, blocked } = await replacementFixture(mode);
    try {
      const { source } = await blocked(true);
      expect(await store.claimForemanMessage(source.inboxId, "repair")).toBeDefined();
      const recover = async () => store.rebuildBusinessRun(system.id, source);
      arch.units[0].outputs[0].acceptance = { requiredFiles: ["changed.csv"] };
      await publish("mach-parallel");
      await expect(recover()).rejects.toMatchObject({ code: "RUN_REBUILD_INCOMPATIBLE" });
      expect(await store.listBusinessRuns(system.id)).toHaveLength(1);
      arch.units[0].outputs[0].acceptance = { requiredFiles: ["rows.csv"] };
      await publish("mach-parallel");
      await store.appendEvent(mode === "sync" ? "operator.machine.call.started" : "operator.machine.exec.started", { runId: source.runId, unitRunId: source.unitRunId });
      await expect(recover()).rejects.toMatchObject({ code: "RUN_REBUILD_UNSAFE" });
      expect(await store.listBusinessRuns(system.id)).toHaveLength(1);
      expect((await store.getUnitRun(source.runId, source.unitRunId))?.status).toBe("waiting_resources");
      await store.pauseBusinessRun(source.runId);
      await expect(recover()).rejects.toMatchObject({ code: "RUN_REBUILD_UNAVAILABLE" });
    } finally { await store.close(); }
  }
});

test("the Foreman mailbox rebuilds only the claimed Machine request and returns the frozen binding in diagnosis", { timeout: 20000 }, async () => {
  for (const mode of ["sync", "async"]) {
    const root = mkdtempSync(join(tmpdir(), "mao-rebuild-"));
    let target: { systemId: string; runId: string; unitRunId: string; attempt: number };
    const replies: unknown[] = [];
    let tried = false;
    const spawn: OfficialSpawn = async (_args, options) => {
      if (options.foremanMailbox && !tried) {
        tried = true;
        // A settings change during this turn must not switch the language of its receipts.
        setActivePlatformSettingsOverride({ promptLocale: "zh-CN", uiLocale: "zh-CN" });
        const ctl = { ctl: options.foremanMailbox, timeoutMs: 2500, pollIntervalMs: 5 };
        replies.push(await request("business.run.show", target, ctl));
        replies.push(await request("business.run.rebuild", { ...target, attempt: 2 }, ctl));
        // The coordinator may close the mailbox as soon as MAO commits the new run.
        await request("business.run.rebuild", target, ctl).catch(() => {});
      }
      return { stdout: new ReadableStream({ start(c) {
        c.enqueue(new TextEncoder().encode('{"type":"result","result":"checked"}\\n'));
        c.close();
      } }), kill() {} };
    };
    const app = mode === "sync" ? createApp({ storageRoot: root, dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false,
      runtime: { health: async () => ({ available: true, platform: "linux", executable: "fixture", machine: null, rootless: null }) },
      foreman: { spawn } }) : createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", FACTORY_ROOT: root, MAO_SQLITE_DSN: "sqlite://:memory:" },
        ensureRuntime: async () => {}, spawn });
    try {
      const { store, system, blocked, publish } = await replacementFixture(mode, await app.store);
      await store.saveHarnessProfile({ role: "foreman", runtime: "claude-code", model: "fixture", mode: "session",
        baseUrl: "", image: "registry.example/foreman@sha256:" + "a".repeat(64) });
      const { source } = await blocked(true);
      await publish("mach-parallel");
      target = { systemId: system.id, runId: source.runId, unitRunId: source.unitRunId, attempt: source.attempt };
      const prefix = mode === "sync" ? "/api/v1" : "/api/async";
      const path = "http://localhost" + prefix + "/business-systems/" + system.id + "/runs/" + source.runId;
      expect((await app.fetch(new Request(path + "/rebuild", { method: "POST", body: JSON.stringify(target) }))).status).toBe(403);
      setActivePlatformSettingsOverride({ promptLocale: "en-US", uiLocale: "zh-CN" });
      if ("foreman" in app) await app.foreman.dispatch(source.inboxId);
      else await app.recoverQueuedWork();
      for (let i = 0; i < 500; ++i) {
        const state = (await store.getForemanMessage(source.inboxId))?.status;
        if (state === "done" || state === "failed") break;
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      expect(replies).toMatchObject([{ ok: true, result: { units: [{ frozenPrimaryMachineId: "mach-extract" }] } },
        { ok: false, error: { code: "RUN_REBUILD_UNAVAILABLE", message: expect.stringContaining("Check the project") } }]);
      expect(await store.getForemanMessage(source.inboxId)).toMatchObject({ status: "done", businessStatus: "verification_pending" });
      const runs = await store.listBusinessRuns(system.id);
      expect(runs).toHaveLength(2);
      const next = runs.find(r => r.id !== source.runId)!;
      expect(next.metadata).toMatchObject({ rebuiltFrom: source.runId });
      const diagnosis = await (await app.fetch(new Request(path + "/diagnosis"))).json();
      expect(diagnosis).toMatchObject({ status: "cancelled", units: [{ replacementRunId: next.id, frozenPrimaryMachineId: "mach-extract" }] });
      const retry = await app.fetch(new Request("http://localhost" + prefix + "/runs/" + source.runId + "/retry", { method: "POST" }));
      expect(retry.status).toBe(409);
      expect(await retry.json()).toMatchObject({ code: "RUN_ALREADY_REBUILT", replacementRunId: next.id, message: expect.stringContaining("该运行已重建") });
    } finally {
      setActivePlatformSettingsOverride({});
      await app.shutdown();
      rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  }
});

test("Foreman closes a repair with original inputs and blocks replay after Machine activity", { timeout: 25000 }, async () => {
  for (const mode of ["sync", "async"]) for (const operation of ["graph", "intent", "script", "unsafe", "unsafe-debug"]) {
    const root = mkdtempSync(join(tmpdir(), "mao-fault-repair-"));
    let args: Record<string, unknown>;
    const replies: unknown[] = [];
    const dispatched: string[] = [];
    const spawn: OfficialSpawn = async (_args, options) => {
      if (options.foremanMailbox) {
        replies.push(await request(operation === "unsafe-debug" ? "business.run" : operation === "script" ? "business.script.update" : "business.graph", args,
          { ctl: options.foremanMailbox, timeoutMs: 2500, pollIntervalMs: 5 }));
      }
      return { stdout: new ReadableStream({ start(c) {
        c.enqueue(new TextEncoder().encode('{"type":"result","result":"repair published"}\n'));
        c.close();
      } }), kill() {} };
    };
    const app = mode === "sync" ? createApp({ storageRoot: root, dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false,
      runtime: { health: async () => ({ available: true, platform: "linux", executable: "fixture", machine: null, rootless: null }) },
      foreman: { spawn } }) : createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", FACTORY_ROOT: root, MAO_SQLITE_DSN: "sqlite://:memory:" },
        ensureRuntime: async () => {}, spawn });
    try {
      const { store, system, arch, blocked, claim, produce, finish } = await replacementFixture(mode, await app.store);
      await store.saveHarnessProfile({ role: "foreman", runtime: "claude-code", model: "fixture", mode: "session",
        baseUrl: "", image: "registry.example/foreman@sha256:" + "a".repeat(64) });
      const { source, actionId } = await blocked();
      if (store instanceof AsyncBusinessStore) {
        // Let the real mailbox and dispatcher commit. Supply the worker receipt explicitly below.
        const plan = store.getBusinessRunPlan.bind(store);
        store.getBusinessRunPlan = async id => {
          const result = await plan(id);
          if (result.dispatchAllowed) dispatched.push(id);
          return { ...result, dispatchAllowed: false };
        };
      }
      if (operation === "unsafe" || operation === "unsafe-debug") {
        await store.appendEvent("operator.machine.call.started", { runId: source.runId, unitRunId: source.unitRunId });
        await store.appendEvent("operator.machine.call.finished", { runId: source.runId, unitRunId: source.unitRunId,
          status: "completed", result: { delivered: false, reason: "risk", count: 0 } });
      }
      const current = (await store.getBusinessSystem(system.id))!;
      if (operation !== "intent") arch.units[0].primaryMachineId = "mach-parallel";
      arch.units[0].purpose = "repair delivery when the stop condition is reached";
      arch.revisionId = crypto.randomUUID();
      args = operation === "unsafe-debug" ? { systemId: system.id, mode: "debug", parameters: { source: "修正的参数" },
        verificationFor: { runId: source.runId, unitRunId: source.unitRunId, attempt: source.attempt } }
        : operation === "script" ? { systemId: system.id, unitId: "extract", source: "console.log('repaired')" }
        : { systemId: system.id, expectedRevision: setupRevision(current), architecture: arch };
      if ("foreman" in app) await app.foreman.dispatch(source.inboxId);
      else await app.recoverQueuedWork();
      for (let i = 0; i < 500; ++i) {
        if (["done", "failed"].includes((await store.getForemanMessage(source.inboxId))!.status)) break;
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      expect(replies).toMatchObject(operation === "unsafe-debug" ? [{ ok: false, error: { code: "RUN_REBUILD_UNSAFE" } }] : [{ ok: true }]);
      const runs = await store.listBusinessRuns(system.id);
      if (operation === "unsafe" || operation === "unsafe-debug") {
        expect(await store.getForemanMessage(source.inboxId)).toMatchObject({ status: "done", businessStatus: "diagnosis_pending", businessReason: "RUN_REBUILD_UNSAFE" });
        expect(runs).toHaveLength(1);
        expect(dispatched).toEqual([]);
        await store.db.query("UPDATE foreman_outbox SET completed_at=? WHERE id=?").run("2000-01-01T00:00:00.000Z", source.inboxId);
        await store.recoverOperatorFaults();
        expect(await store.listQueuedForemanMessageIds()).toEqual([]);
        continue;
      }
      expect(await store.getForemanMessage(source.inboxId)).toMatchObject({ status: "done", businessStatus: "verification_pending" });
      expect(runs).toHaveLength(operation === "script" ? 1 : 2);
      const next = operation === "script" ? runs[0] : runs.find(item => item.id !== source.runId)!;
      if (mode === "async") expect(dispatched).toEqual([next.id]);
      const active = (await claim(next.id))!;
      expect(active.inputs).toEqual(["source=上海火锅"]);
      expect(active.attempt).toBe(operation === "script" ? 2 : 1);
      if (operation !== "script") {
        const row = await store.db.query<{ production_contract: string }>("SELECT production_contract FROM unit_runs WHERE id=?").get(active.id);
        expect(JSON.parse(row!.production_contract).purpose).toBe(arch.units[0].purpose);
      }
      expect((await finish(active, await produce(active, [csv], operation === "graph" ? "mach-parallel" : "mach-extract")))?.status).toBe("completed");
      expect((await store.getActionRequest(actionId))?.status).toBe("resolved");
      expect(await store.getForemanMessage(source.inboxId)).toMatchObject({ businessStatus: "verified" });
    } finally {
      await app.shutdown();
      rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  }
});

test("only a changed callable primary published in its fault turn can retry the original inputs", { timeout: 20000 }, async () => {
  for (const mode of ["sync", "async"]) for (const scenario of ["repair", "effect", "same", "other"]) {
    const root = mkdtempSync(join(tmpdir(), "mao-primary-repair-"));
    const dispatches: string[] = [];
    let publication: Record<string, unknown>;
    let reply: unknown;
    const spawn: OfficialSpawn = async (_args, options) => {
      if (options.foremanMailbox) reply = await request("business.machine.publish", publication,
        { ctl: options.foremanMailbox, timeoutMs: 2500, pollIntervalMs: 5 });
      return { stdout: new Response('{"type":"result","result":"published"}\n').body!, kill() {} };
    };
    const app = mode === "sync" ? createApp({ storageRoot: root, dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false,
      runtime: { health: async () => ({ available: true, platform: "linux", executable: "fixture", machine: null, rootless: null }) },
      foreman: { spawn } }) : createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", FACTORY_ROOT: root, MAO_SQLITE_DSN: "sqlite://:memory:" },
        ensureRuntime: async () => {}, spawn });
    try {
      const { store, system, machine, blocked, claim, finish, produce } = await replacementFixture(mode, await app.store);
      await store.saveHarnessProfile({ role: "foreman", runtime: "claude-code", model: "fixture", mode: "session",
        baseUrl: "", image: "registry.example/foreman@sha256:" + "a".repeat(64) });
      await Bun.write(join(root, "source", "main.ts"), "export default () => ({ output: { ready: true } })");
      const snapshot = await captureAuthoredProjectSource(app.storage.blob, root, "source", false);
      const projectId = machine.projectId;
      const uploaded = (await store.publishAuthoredProjectSource({ projectId }, snapshot))!;
      const unitId = scenario === "other" ? "mach-parallel" : "mach-extract";
      const tools = machine.metadata.authoredMachine.tools;
      if (scenario === "same") await store.db.query("UPDATE business_units SET machine_ref=?,metadata=? WHERE id=?")
        .run(snapshot.ref, JSON.stringify({ authoredMachine: { ...machine.metadata.authoredMachine, sourceRef: snapshot.ref } }), unitId);
      publication = { unitId, projectId, systemId: system.id, sourceId: uploaded.sourceId, name: "renamed", usage: "Updated notes", entrypoint: "main.ts", tools };
      const { source, actionId } = await blocked();
      if (scenario === "effect") await store.appendEvent("operator.machine.call.started",
        { runId: source.runId, unitRunId: source.unitRunId, attempt: source.attempt });
      if (store instanceof AsyncBusinessStore) {
        const plan = store.getBusinessRunPlan.bind(store);
        store.getBusinessRunPlan = async id => {
          const result = await plan(id);
          if (result.dispatchAllowed) dispatches.push(id);
          return { ...result, dispatchAllowed: false };
        };
      }
      if ("foreman" in app) await app.foreman.dispatch(source.inboxId);
      else await app.recoverQueuedWork();
      for (let i = 0; i < 500 && (await store.getForemanMessage(source.inboxId))?.status !== "done"; i++)
        await new Promise(resolve => setTimeout(resolve, 10));
      expect(reply).toMatchObject({ ok: true, result: { unitId, sourceRef: snapshot.ref } });
      expect(await store.listBusinessRuns(system.id)).toHaveLength(1);
      const envelope = await store.getForemanMessage(source.inboxId);
      if (scenario !== "repair") {
        expect(dispatches).toEqual([]);
        expect((await store.listUnitRuns(source.runId))[0]).toMatchObject({ attempt: 1, status: "failed" });
        expect(envelope?.businessStatus).toBe("diagnosis_pending");
        if (scenario === "effect") expect(envelope?.businessReason).toBe("RUN_REBUILD_UNSAFE");
      } else {
        expect(envelope?.businessStatus).toBe("verification_pending");
        if (mode === "async") expect(dispatches).toEqual([source.runId]);
        const active = (await claim(source.runId))!;
        expect(active).toMatchObject({ id: source.unitRunId, attempt: 2, inputs: ["source=上海火锅"] });
        expect((await finish(active, await produce(active, [csv])))?.status).toBe("completed");
        expect((await store.getActionRequest(actionId))?.status).toBe("resolved");
        expect((await store.getForemanMessage(source.inboxId))?.businessStatus).toBe("verified");
      }
    } finally {
      await app.shutdown();
      rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  }
});

test("a linked verification fences concurrent launches and retains effects after it fails", async () => {
  for (const mode of ["sync", "async"]) {
    const { store, system, blocked, claim, finish, publish } = await replacementFixture(mode);
    try {
      const { source, actionId } = await blocked();
      await store.claimForemanMessage(source.inboxId, "repair");
      const verify = async (value: string) => store instanceof SqliteStore
        ? store.createBusinessRun(system.id, "foreman", {}, [], true, {}, { mode: "debug" },
          { verificationFor: source, parameters: { source: value } })!
        : store.createBusinessRun({ businessSystemId: system.id, trigger: "foreman", factory: { mode: "debug" },
          verificationFor: source, parameters: { source: value } });
      const verification = await verify("验证新参数");
      const retry = async () => store.retryUnitFault(system.id, source);
      await expect(verify("第二次调试")).rejects.toMatchObject({ code: "RUN_REBUILD_UNSAFE" });
      await expect(retry()).rejects.toMatchObject({ code: "RUN_REBUILD_UNSAFE" });
      const active = (await claim(verification.id))!;
      expect(await taskOrigin(store, active)).toEqual({ kind: "verification", trigger: "foreman",
        sourceRunId: source.runId, sourceUnitRunId: source.unitRunId, sourceAttempt: source.attempt });
      await store.appendEvent("operator.browser.action.started", { runId: verification.id, unitRunId: active.id, attempt: active.attempt });
      expect((await finish(active))?.status).toBe("failed");
      await expect(verify("再次调试")).rejects.toMatchObject({ code: "RUN_REBUILD_UNSAFE" });
      await expect(retry()).rejects.toMatchObject({ code: "RUN_REBUILD_UNSAFE" });
      await publish("mach-parallel");
      const rebuild = async () => store.rebuildBusinessRun(system.id, source);
      await expect(rebuild()).rejects.toMatchObject({ code: "RUN_REBUILD_UNSAFE" });
      expect(await store.listBusinessRuns(system.id)).toHaveLength(2);
      expect((await store.getActionRequest(actionId))?.status).toBe("open");
      expect(await store.db.query("SELECT run_id FROM operator_fault_verifications").all()).toEqual([{ run_id: verification.id }]);
    } finally { await store.close(); }
  }
});

test("unsafe replay suppresses configuration-only followups while decisions, waits and cleared risks still wake", { timeout: 20000 }, async () => {
  for (const mode of ["sync", "async"]) for (const scenario of ["decision", "scheduled", "cleared", "other-reason", "unattributed"]) {
    const { store, system, blocked, start, publish } = await replacementFixture(mode);
    try {
      const { source, actionId } = await blocked();
      const signalId = (await store.getActionRequest(actionId))!.sourceId;
      await store.claimForemanMessage(source.inboxId, "repair");
      const retry = async () => store.retryUnitFault(system.id, source);
      if (scenario === "cleared") {
        const verification = store instanceof SqliteStore
          ? store.createBusinessRun(system.id, "foreman", {}, [], true, {}, { mode: "debug" },
            { verificationFor: source, parameters: { source: "verification" } })!
          : await store.createBusinessRun({ businessSystemId: system.id, trigger: "foreman", factory: { mode: "debug" },
            verificationFor: source, parameters: { source: "verification" } });
        await expect(retry()).rejects.toMatchObject({ code: "RUN_REBUILD_UNSAFE" });
        await store.cancelBusinessRun(verification.id);
      } else {
        await store.appendEvent("operator.machine.call.started", { runId: source.runId,
          unitRunId: scenario === "unattributed" ? undefined : source.unitRunId, attempt: source.attempt });
        await expect(retry()).rejects.toMatchObject({ code: "RUN_REBUILD_UNSAFE" });
      }
      if (scenario === "scheduled") {
        expect(await store.waitForExternalFault(system.id, source, { dependency: "Verify receipt", wakeOnEvidenceChange: true,
          wakeAt: new Date(store.clock.now().getTime() + 3600000).toISOString() })).toBeDefined();
      }
      const reason = scenario === "other-reason" ? "RUN_REBUILD_REQUIRED" : "RUN_REBUILD_UNSAFE";
      if (store instanceof SqliteStore) store.finishForemanTurn(source.inboxId, { claimToken: "repair", businessStatus: "applied", businessReason: reason });
      else await store.replyForemanMessage(source.inboxId, "Check the original receipt", {}, "repair", "applied", undefined, false, reason);
      await store.db.query("UPDATE foreman_outbox SET completed_at=? WHERE id=?").run("2000-01-01T00:00:00.000Z", source.inboxId);
      await publish("mach-parallel");
      const independent = await start({ source: "independent" });
      expect(independent.id).not.toBe(source.runId);
      await store.recoverOperatorFaults();
      await store.recoverOperatorFaults();
      if (scenario === "decision") {
        expect(await store.listQueuedForemanMessageIds()).toEqual([]);
        expect(await store.getForemanMessage(source.inboxId)).toMatchObject({ status: "done", businessStatus: "diagnosis_pending", businessReason: reason });
        expect((await store.getActionRequest(actionId))?.status).toBe("open");
        expect(await store.getUnitRun(source.runId, source.unitRunId)).toMatchObject({ status: "failed", attempt: source.attempt });
        const card = await store.createHumanActionCard({ kind: "foreman_failed", title: "Check receipt", summary: "Review",
          idempotencyKey: "followup-review", sourceRef: signalId, businessSystemId: system.id });
        const claimed = await store.claimHumanActionCard(card.id, "tester");
        await store.answerHumanActionCard(card.id, claimed!.claimToken!, { action: "acknowledge" }, "tester");
        await store.recoverOperatorFaults();
        await store.recoverOperatorFaults();
      }
      const queued = await store.listQueuedForemanMessageIds();
      expect(queued).toHaveLength(1);
      expect(queued[0]).not.toBe(source.inboxId);
      const followup = (await store.getForemanMessage(queued[0]))!;
      const metadata = store instanceof SqliteStore ? store.talkMessageMetadata(followup.messageId)
        : (await store.getTalkMessage(followup.messageId))!.metadata;
      expect(metadata).toMatchObject({ signal_id: signalId, previous_inbox_id: source.inboxId, run_id: source.runId });
    } finally { await store.close(); }
  }
});

test("a scoped Foreman retry also rejects uncertain effects and never loops a failed replacement", async () => {
  for (const mode of ["sync", "async"]) {
    const { store, system, blocked, claim, finish, publish } = await replacementFixture(mode);
    try {
      const { source } = await blocked();
      await store.claimForemanMessage(source.inboxId, "repair");
      await publish("mach-parallel");
      const result = await store.rebuildBusinessRun(system.id, source);
      const runId = "receipt" in result ? result.receipt.id : result.id;
      const active = (await claim(runId))!;
      await store.appendEvent("operator.machine.exec.started", { runId, unitRunId: active.id });
      expect((await finish(active))?.status).toBe("failed");
      const [inboxId] = await store.listQueuedForemanMessageIds();
      expect(await store.claimForemanMessage(inboxId, "second")).toBeDefined();
      expect(await readFaultRepair(store, inboxId)).toBeUndefined();
      const retry = async () => store.retryUnitFault(system.id, { runId, unitRunId: active.id, attempt: 1, inboxId });
      await expect(retry()).rejects.toMatchObject({ code: "RUN_REBUILD_UNSAFE" });
      expect((await store.getUnitRun(runId, active.id))?.attempt).toBe(1);
      expect(await store.listBusinessRuns(system.id)).toHaveLength(2);
    } finally { await store.close(); }
  }
});

test("browser actions fence retry and rebuild before dispatch while observations remain repeatable", async () => {
  for (const mode of ["sync", "async"]) {
    const { store, system, start, claim, finish, publish } = await replacementFixture(mode);
    try {
      const run = await start({ source: "input" });
      const active = (await claim(run.id))!;
      const unit = (await store.getBusinessUnit(active.unitId))!;
      const logged: Record<string, unknown>[] = [];
      let effects = 0;
      const effect = async () => {
        expect(logged.at(-1)?.type).toBe("operator.browser.action.started");
        effects++;
        throw new Error("uncertain browser outcome");
      };
      const checks: Record<string, unknown>[] = [];
      const runtime = { browser: { operatorSession: async (op: string, args: Record<string, unknown>) => {
        if (op === "browser.session.observe" && args.sessionId === "missing")
          throw new FactoryError("BROWSER_SESSION_UNAVAILABLE", "private-message");
        return ["browser.session.list", "browser.session.observe", "browser.session.capabilities"].includes(op)
          ? { page: { title: "private-title" } } : effect();
      } } } as unknown as AuthoredMachineRuntime;
      const call = operatorMachines(runtime, store, unit, active, "claim", () => true, async (type, data) => {
        (type === "operator.browser.observation.finished" ? checks : logged).push({ type, ...data });
        await store.appendEvent(type, data);
      }, undefined, undefined, { open: effect, step: effect } as unknown as ResearchBrowserRuntime)!;
      const evidence = async (attempt = active.attempt) => (await readOperatorEvidence(store.db, run.id,
        [{ ...active, attempt, status: "waiting_resources" }])).get(active.id);
      await call("browser.session.list", {}, "list");
      expect((await evidence())?.browser?.directory).toMatchObject({ tool: "browser.session.list", status: "completed" });
      expect((await evidence())?.browser?.page).toBeUndefined();
      await expect(call("browser.session.observe", { sessionId: "missing" }, "error")).rejects.toHaveProperty("code","BROWSER_SESSION_UNAVAILABLE");
      expect((await evidence())?.browser?.page).toMatchObject({ status: "failed", error: "BROWSER_SESSION_UNAVAILABLE" });
      expect((await evidence())?.lastFailure?.output).toBe("BROWSER_SESSION_UNAVAILABLE");
      await call("browser.session.observe", { sessionId: "private-session" }, "read");
      await call("browser.capabilities", { sessionId: "private-session" }, "caps");
      expect((await evidence())?.browser?.page).toMatchObject({ status: "completed", tool: "browser.session.observe" });
      expect((await evidence(active.attempt + 1))?.browser).toBeUndefined();
      expect(checks).toHaveLength(3);
      expect(JSON.stringify(await evidence())).not.toContain("private-");
      expect(logged).toHaveLength(0);
      const actions = ["browser.session.step", "browser.session.batch", "browser.script.evaluate", "browser.session.cdp.send",
        "browser.session.file.upload", "browser.session.captcha", "browser.research.open", "browser.research.step"];
      for (const op of actions) {
        const action = { type: "fill", text: "private-input" };
        await expect(call(op, { sessionId: "private-session", url: "https://example.org/", action, actions: [action] }, "op-" + effects))
          .rejects.toThrow("uncertain browser outcome");
      }
      expect(effects).toBe(actions.length);
      expect(logged).toHaveLength(actions.length * 2);
      expect((await evidence())?.browser?.page).toMatchObject({ status: "failed", tool: "browser.research.open" });
      expect(JSON.stringify(logged)).not.toContain("private-");
      expect((await finish(active))?.status).toBe("failed");
      const [inboxId] = await store.listQueuedForemanMessageIds();
      await store.claimForemanMessage(inboxId, "repair");
      const source = { runId: run.id, unitRunId: active.id, attempt: 1, inboxId };
      const retry = async () => store.retryUnitFault(system.id, source);
      await expect(retry()).rejects.toMatchObject({ code: "RUN_REBUILD_UNSAFE" });
      await publish("mach-parallel");
      const rebuild = async () => store.rebuildBusinessRun(system.id, source);
      await expect(rebuild()).rejects.toMatchObject({ code: "RUN_REBUILD_UNSAFE" });
      expect(await store.listBusinessRuns(system.id)).toHaveLength(1);
      expect(await store.getUnitRun(run.id, active.id)).toMatchObject({ attempt: 1, status: "failed" });
    } finally { await store.close(); }
  }
});

test("mixed manual values and required material ports bind together and still reject missing materials", async () => {
  for (const mode of ["sync", "async"]) {
    const { store, system, machine, arch, publish } = await fixture(mode);
    try {
      const dataset = { portId: "dataset", materialKind: "raw.csv", schema: { type: "string" }, required: true };
      arch.systemInputs = [...arch.systemInputs, { ...dataset, inputMode: "material" }];
      arch.units[0].inputs.push(dataset);
      await publish();
      const input = { projectId: machine.projectId, kind: dataset.materialKind, recordType: "material" as const,
        ref: "cas://raw-csv", status: "sealed", metadata: {} };
      const raw = store instanceof SqliteStore ? store.addArtifact(input) : await store.createArtifact(input);
      const ref = "material://" + raw.id;
      const launch = async (parameters: Record<string, string>, rawInputs: string[] = [], inputs: string[] = []) => store instanceof SqliteStore
        ? store.createBusinessRun(system.id, "manual", {}, inputs, false, {}, undefined, { parameters, rawInputs })!
        : store.createBusinessRun({ businessSystemId: system.id, dispatch: false, parameters, rawInputs, inputs });
      const values = { source: "春日露营" };
      await expect(launch(values)).rejects.toThrow("缺少必填输入 dataset");
      await expect(launch({ ...values, dataset: ref })).rejects.toThrow("未声明的运行参数");
      await expect(launch(values, [], ["dataset=forged"])).rejects.toThrow("缺少必填输入 dataset");
      expect(await store.listBusinessRuns(system.id)).toHaveLength(0);
      const run = await launch(values, [ref]);
      const units = await store.listUnitRuns(run.id);
      expect(units.find(unit => unit.unitId === "extract")?.inputs).toEqual(["source=春日露营", ref]);
      expect(units.find(unit => unit.unitId === "parallel")?.inputs).toEqual([]);
    } finally { await store.close(); }
  }
});

test("a primary Machine must support every required product at admission and retain its frozen identity on retry", async () => {
  for (const mode of ["sync", "async"]) {
    const { store, system, machine, arch, publish, start, claim, finish } = await fixture(mode);
    try {
      const id = arch.units[0].primaryMachineId;
      const definition = machine.metadata.authoredMachine;
      const update = (ref: string | null, metadata: object) => store.db.query(
        "UPDATE business_units SET machine_ref=?,metadata=? WHERE id=?").run(ref, JSON.stringify(metadata), id);
      const withKinds = (kinds: string[]) => update(machine.machineRef, {
        authoredMachine: { ...definition, tools: [{ ...definition.tools[0], productKinds: kinds }] },
      });
      // The downstream invoice requires this port even when the producer calls it optional.
      arch.units[0].outputs[0].acceptance = { required: false, requiredFiles: ["rows.csv"] };
      await publish();
      await update(null, {});
      await expect(start({ source: "example" })).rejects.toThrow("主 Machine " + id);
      await update("cas://sha256:" + "a".repeat(64), machine.metadata);
      await expect(start({ source: "example" })).rejects.toThrow("可调用定义");
      await update("browser://machine/" + id, { browserMachine: { accountId: "account", entryUrl: "https://example.org/" } });
      await expect(start({ source: "example" })).rejects.toThrow("rows.csv");
      await withKinds(["note"]);
      const unavailable = validateBusinessArchitecture(arch, await store.listBusinessUnits(system.id)).machineReadiness[0];
      expect(unavailable).toMatchObject({ ready: false, required: ["rows.csv"], reason: "primary-machine-products-missing" });
      await expect(start({ source: "example" })).rejects.toThrow("rows.csv");
      expect(await store.listBusinessRuns(system.id)).toHaveLength(0);
      await withKinds(["rows.csv"]);
      const run = await start({ source: "example" });
      const first = (await claim(run.id))!;
      expect((await finish(first))?.status).toBe("failed");
      const parallel = (await claim(run.id, "parallel"))!;
      await finish(parallel);
      if (!(store instanceof SqliteStore)) {
        const downstream = (await store.listUnitRuns(run.id)).find(u => u.unitId === "invoice")!;
        await store.completeUnitRun(downstream.id, "blocked", [], "predecessor-failed");
      } else store.listReadyUnitRuns(run.id);
      arch.units[0].primaryMachineId = "mach-parallel";
      await publish();
      await withKinds(["note"]);
      await store.retryBusinessRun(run.id);
      const retry = (await claim(run.id))!;
      const operator = (await store.getBusinessUnit(retry.unitId))!;
      expect(retry.attempt).toBe(2);
      await expect(operatorDispatchTask({} as AuthoredMachineRuntime, store, operator, retry, {})).rejects.toThrow("mach-extract");
      await withKinds(["rows.csv"]);
      expect(await operatorDispatchTask({} as AuthoredMachineRuntime, store, operator, retry, {})).toMatchObject({ primaryMachineId: id });
    } finally { await store.close(); }
  }
});

test("a normal ACP end without products fails the first stage without launching the downstream agent", async () => {
  for (const mode of ["sync", "async"]) {
    const root = mkdtempSync(join(tmpdir(), "mao-production-ports-"));
    const prompts: string[] = [];
    const acpSpawn: AcpSpawn = () => {
      let out!: ReadableStreamDefaultController<Uint8Array>;
      const emit = (value: object) => out.enqueue(new TextEncoder().encode(JSON.stringify({ jsonrpc: "2.0", ...value }) + "\n"));
      return {
        stdout: new ReadableStream({ start(controller) { out = controller; } }),
        stdin: { write(data) {
          const { id, method, params } = JSON.parse(new TextDecoder().decode(data));
          if (method === "initialize") emit({ id, result: { protocolVersion: 1 } });
          if (method === "session/new") emit({ id, result: { sessionId: "test" } });
          if (method === "session/prompt") {
            prompts.push(params.prompt[0].text);
            emit({ method: "session/update", params: { sessionId: "test",
              update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "done" } } } });
            emit({ id, result: { stopReason: "end_turn" } });
          }
        } },
        kill() { out.close(); },
      };
    };
    const syncApp = mode === "sync" ? createApp({ storageRoot: root, dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false,
      runtime: { health: async () => ({ available: true, platform: "linux", executable: "kiri", machine: "linux-host", rootless: null }) },
      operator: { acpSpawn } }) : undefined;
    const asyncApp = !syncApp ? createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", FACTORY_ROOT: root, MAO_SQLITE_DSN: "sqlite://:memory:" },
      acpSpawn, ensureRuntime: async () => {} }) : undefined;
    const asyncStore = await asyncApp?.store;
    const coordinator = asyncStore && new AsyncOperatorCoordinator({ store: asyncStore, acpSpawn, ensureRuntime: async () => {},
      authoredMachines: new AuthoredMachineRuntime({ state: asyncAuthoredMachineState(asyncStore.db), provider: () => new LocalProvider(),
        prepareSources: async () => { throw new Error("the empty delivery fixture must not invoke a Machine"); } }),
    });
    try {
      const { store, arch, publish, start } = await fixture(mode, syncApp?.store ?? asyncStore);
      arch.units.pop();
      await publish();
      const image = "registry.example/fixture@sha256:" + "a".repeat(64);
      if (store instanceof SqliteStore) store.saveHarnessProfile({ role: "operator", runtime: "kimi-code", model: "fixture", mode: "session", image, baseUrl: "" });
      else await store.saveHarnessProfile({ role: "operator", runtime: "kimi-code", model: "fixture", mode: "session", image, base_url: "", execution_mode: "trusted_container" });
      const run = await start({ source: "example" });
      if (syncApp) {
        for (let turn = 0; turn < 3; turn++) for (const item of syncApp.store.listReadyUnitRuns(run.id)) await syncApp.operator.dispatch(run.id, item.id);
      } else await coordinator!.dispatch(run.id);
      const units = await store.listUnitRuns(run.id);
      expect(units.find(unit => unit.unitId === "extract")?.error).toContain("operator-output-gate-missing");
      expect(units.find(unit => unit.unitId === "invoice")).toMatchObject({ status: "blocked", error: "predecessor-failed" });
      expect((await store.getBusinessRun(run.id))?.status).toBe("failed");
      expect(prompts).toHaveLength(1);
      expect(prompts[0]).toContain('"runOrigin":{"kind":"independent","trigger":"manual"}');
      for (const required of ["mach-extract", "purpose-extract", "rows.csv", "source=example"]) expect(prompts[0]).toContain(required);
    } finally {
      syncApp?.stop();
      await coordinator?.close();
      await asyncApp?.shutdown();
      rmSync(root, { recursive: true, force: true });
    }
  }
});

for (const mode of ["sync", "async"]) {
  test(`${mode} frozen ports stop empty deliveries and only a newly proven retry releases the corresponding downstream input`, async () => {
    const { store, system, arch, publish, start, claim, produce, finish } = await fixture(mode);
    try {
      await expect(start()).rejects.toThrow("source");
      const run = await start({ source: "example" });
      const first = (await claim(run.id))!;
      expect(first.inputs).toEqual(["source=example"]);
      expect(await claim(run.id, "invoice")).toBeUndefined();
      const result = await finish(first);
      expect(result?.status).toBe("failed");
      expect(result?.error).toContain('"portId":"table"');
      const [fault] = await store.listOperatorSignals(system.id);
      expect(fault.detail).toContain("rows.csv");
      expect(await claim(run.id, "invoice")).toBeUndefined();
      if (store instanceof SqliteStore) expect(store.listReadyUnitRuns(run.id).map(u => u.unitId)).toEqual(["parallel"]);
      expect((await store.getBusinessRun(run.id))?.status).toBe("running");
      const independent = (await claim(run.id, "parallel"))!;
      expect(independent.inputs).toEqual([]);
      expect((await finish(independent))?.status).toBe("completed");
      if (store instanceof SqliteStore) expect(store.listReadyUnitRuns(run.id)).toEqual([]);
      else {
        const downstream = (await store.listUnitRuns(run.id)).find(u => u.unitId === "invoice")!;
        await store.completeUnitRun(downstream.id, "blocked", [], "predecessor-failed");
      }
      expect((await store.getBusinessRun(run.id))?.status).toBe("failed");
      arch.revisionId = "v2";
      arch.units[0].primaryMachineId = "mach-parallel";
      await publish();
      await store.retryBusinessRun(run.id);
      const retry = (await claim(run.id))!;
      expect(retry.attempt).toBe(2);
      const refs = await produce(retry, [csv, { kind: "note", summary: "note" }]);
      expect((await finish(retry, refs))?.status).toBe("completed");
      expect((await store.getActionRequest("action:" + fault.id))?.status).toBe("open");
      if (store instanceof SqliteStore) expect(store.listReadyUnitRuns(run.id)[0].inputs).toEqual([refs[0]]);
      const invoice = (await claim(run.id, "invoice"))!;
      expect(invoice.inputs).toEqual([refs[0]]);
      expect(await claim(run.id, "invoice")).toBeUndefined();
      const bill = await produce(invoice, [{ kind: "bill.pdf", summary: "invoice" }]);
      expect((await finish(invoice, bill))?.status).toBe("completed");
      expect((await store.getBusinessRun(run.id))?.status).toBe("completed");
      expect((await store.getActionRequest("action:" + fault.id))?.status).toBe("resolved");
      const next = await start({ source: "next" });
      const nextAttempt = (await claim(next.id))!;
      expect((await finish(nextAttempt, await produce(nextAttempt, [csv])))?.error).toContain("wrong-machine");
    } finally { await store.close(); }
  });

  test(`${mode} one product cannot satisfy two same-kind ports and invalid files, lineage or other attempts never count`, async () => {
    const { store, arch, publish, start, claim, produce, finish } = await fixture(mode);
    try {
      const attempt = async () => (await claim((await start({ source: "example" })).id))!;
      for (const [draft, reason] of [
        [{ ...csv, kind: "wrong" }, "unexpected-kind-or-port"], [{ ...csv, files: [] }, "invalid-files"],
        [{ ...csv, lineage: [] }, "missing-lineage"], [{ ...csv, status: "failed" }, "operator-output-gate-missing"],
      ] as const) {
        const current = await attempt();
        const refs = await produce(current, [draft]);
        expect((await finish(current, refs))?.error).toContain(reason);
      }
      const other = await attempt();
      const previous = await produce(other, [csv]);
      expect((await finish(other, previous))?.status).toBe("completed");
      expect((await finish(await attempt(), previous))?.status).toBe("failed");
      arch.units[0].outputs.push(output("copy", "rows.csv", { required: true, quality: "checked" }));
      await publish();
      const ambiguous = await attempt();
      expect((await finish(ambiguous, await produce(ambiguous, [csv])))?.error).toContain("ambiguous-port");
      const partial = await attempt();
      expect((await finish(partial, await produce(partial, [{ ...csv, portId: "table" }, { ...csv, portId: "copy" }])))?.error).toContain("machine-validation-required");
      const good = await attempt();
      expect((await finish(good, await produce(good, [{ ...csv, portId: "table" },
        { ...csv, portId: "copy", status: "validated", evidence: { check: "ok" } }])))?.status).toBe("completed");
    } finally { await store.close(); }
  });

  test(`${mode} an explicitly reused receipt can supply a port but cannot close the original production fault`, async () => {
    const { store, arch, system, publish, start, claim, produce, finish } = await fixture(mode);
    try {
      arch.units = arch.units.slice(0, 1);
      arch.systemOutputs = [];
      arch.conversions = [];
      await publish();
      const run = await start({ source: "example" });
      const current = (await claim(run.id))!;
      const [ref] = await produce(current, [csv]);
      if (store instanceof SqliteStore) store.completeUnitRun(current.id, "failed", [ref], "worker-failed");
      else await store.completeUnitRun(current.id, "failed", [ref], "worker-failed", "claim");
      const [fault] = await store.listOperatorSignals(system.id);
      await store.retryBusinessRun(run.id);
      const retry = (await claim(run.id))!;
      const proof = await store.db.query<{ producer: string; artifact_id: string }>(
        "SELECT producer,artifact_id FROM unit_machine_products WHERE unit_run_id=? AND attempt=?").get(current.id, current.attempt);
      await store.db.query(productReceiptInsert()).run(...productReceiptValues(retry.id, retry.attempt, proof!.artifact_id, JSON.parse(proof!.producer), undefined, true));
      expect((await finish(retry, [ref]))?.status).toBe("completed");
      expect((await store.getBusinessRun(run.id))?.status).toBe("completed");
      expect((await store.getActionRequest("action:" + fault.id))?.status).toBe("open");
    } finally { await store.close(); }
  });

  test(`${mode} current task identifies the authorized primary Machine beyond page one and reports live receipts until claim loss`, async () => {
    const { store, machine, claim, start, produce } = await fixture(mode);
    try {
      for (let index = 0; index < 51; index++) await store.createBusinessUnit({ ...machine, id: "aaa" + index, name: "other" });
      const first = (await claim((await start({ source: "example" })).id))!;
      const operator = (await store.getBusinessUnit(first.unitId))!;
      let active = true;
      const calls = operatorMachines({} as AuthoredMachineRuntime, store, operator, first, "claim", () => active, () => {})!;
      expect(await calls("machine.list", { machineId: "mach-extract" }, "list")).toMatchObject({ items: [{ primary: true, id: "mach-extract" }] });
      expect(await calls("operator.task.get", {}, "read")).toMatchObject({ primaryMachine: { id: "mach-extract", tools: [{ name: "export" }] },
        inputs: ["source=example"], contract: { purpose: "purpose-extract" }, receipts: [] });
      expect(await operatorTask(undefined, store, operator, first, {})).toMatchObject({ request: { op: "operator.signal" } });
      const [ref] = await produce(first, [csv]);
      expect(await calls("operator.task.get", {}, "read")).toMatchObject({ receipts: [{ portId: "table", ref }] });
      await expect(calls("operator.task.get", { unitRunId: "other" }, "other")).rejects.toThrow();
      active = false;
      await expect(calls("operator.task.get", {}, "stale")).rejects.toThrow();
    } finally { await store.close(); }
  });
}

test("quality publication rejects missing, self, unpublished, foreign and conflicting reviewers with a Foreman hint", async () => {
  for (const mode of ["sync", "async"]) {
    const { store, system, arch } = await fixture(mode);
    try {
      const saved = (await store.getBusinessSystem(system.id))!;
      const units = await store.listBusinessUnits(system.id);
      const reviewMachineId = "mach-parallel";
      const plan = (available = units) => planSetup({ action: "graph", systemId: system.id,
        input: { expectedRevision: setupRevision(saved), architecture: arch } }, saved, available, []);
      const port = arch.units[0].outputs[0];
      const criteria = ["total >= 100", "报告是否专业"];
      port.acceptance = { criteria };
      expect(plan()).toMatchObject({ status: 400, body: { code: "BUSINESS_ARCHITECTURE_INVALID", nextAction: "business.units" } });
      expect(plan().body.hint).toContain("请厂长");
      expect(plan().body.hint).toContain("stage-extract.table");
      for (const invalid of ["mach-extract", "missing", "invoice"]) {
        port.acceptance = { criteria, reviewMachineId: invalid };
        expect(plan().status).toBe(400);
      }
      port.acceptance = { criteria, reviewMachineId, reviewTool: "missing" };
      expect(plan().status).toBe(400);
      port.acceptance = { criteria, reviewMachineId, reviewTool: "export" };
      expect(plan().status).toBe(200);
      expect(setupProjection(arch, units.filter(item => item.id !== reviewMachineId)).units.map(item => item.unitId))
        .toEqual(["stage-invoice"]);
      for (const override of [{ status: "pending" as const }, { businessSystemId: "other" }, { metadata: {} }]) {
        expect(plan(units.map(u => u.id === reviewMachineId ? { ...u, ...override } : u)).status).toBe(400);
      }
      arch.systemOutputs = [...arch.systemOutputs, output("table", "rows.csv", { reviewMachineId: "mach-invoice" })];
      expect(plan().body.hint).toContain("不一致");
      await store.updateBusinessSystemMetadata(system.id, { productionArchitecture: arch });
      const start = async () => store instanceof SqliteStore ? store.createBusinessRun(system.id, "manual", {}, [], false, {}, undefined, { parameters: { source: "input" } })
        : store.createBusinessRun({ businessSystemId: system.id, parameters: { source: "input" } });
      await expect(start()).rejects.toThrow("不一致");
      expect(await start().catch(factoryAdmissionFailure)).toEqual({ reason: "BUSINESS_RUN_CONTRACT_INVALID" });
      expect(await store.listBusinessRuns(system.id)).toHaveLength(0);
    } finally { await store.close(); }
  }
});

test("numeric evidence must meet every frozen unit and system condition before downstream or manual selection", async () => {
  for (const mode of ["sync", "async"]) {
    const { store, system, arch, publish, start, claim, produce, finish } = await fixture(mode);
    try {
      const target = await store.createBusinessSystem({ name: "target" });
      await store.mutateFactoryLink({ sourceSystemId: system.id, targetSystemId: target.id }, true);
      const available = async () => (await store.factoryRunInputCandidates(target.id, () => true)).map(item => item.ref);
      arch.units[0].outputs[0].acceptance = { criteria: "total >= 100" };
      arch.systemOutputs = [...arch.systemOutputs, output("table", "rows.csv", { criteria: ["evidence.stats.errors == 0", "rate < .5"] })];
      await publish();
      const begin = async () => (await claim((await start({ source: "example" })).id))!;
      const good = { total: 100, stats: { errors: 0 }, rate: 0.49 };
      for (const patch of [{ total: 99 }, { total: "100" }, { total: null }, { stats: {} }, { stats: { errors: 1 } }, { rate: .5 }]) {
        const current = await begin();
        const refs = await produce(current, [{ ...csv, status: "validated", evidence: { ...good, ...patch }, metadata: { evidence: good } }]);
        expect((await finish(current, refs))?.error).toContain("quality-number-failed");
        expect(await claim(current.runId, "invoice")).toBeUndefined();
        expect(await store.invalidBusinessInputRefs(system.id, refs, true)).toEqual(refs);
      }
      const attempt = await begin();
      arch.systemOutputs.pop();
      await publish();
      const refs = await produce(attempt, [{ ...csv, evidence: { ...good, rate: .6 } }, { ...csv, evidence: good }]);
      expect(await available()).toEqual([]);
      expect(await finish(attempt, refs)).toMatchObject({ status: "completed", outputs: [refs[1]] });
      expect(await available()).toEqual([refs[1]]);
      expect(await store.invalidBusinessInputRefs(system.id, refs, true)).toEqual([refs[0]]);
      expect((await claim(attempt.runId, "invoice"))?.inputs).toEqual([refs[1]]);
      const result = await store.db.query<{ production_receipt: string }>("SELECT production_receipt FROM unit_runs WHERE id=?").get(attempt.id);
      expect(JSON.parse(result!.production_receipt).accepted[0].checks).toHaveLength(3);
      await store.updateArtifactMetadata(refs[1].slice("material://".length), { summary: "modified" });
      expect(await available()).toEqual([]);
      expect(await store.invalidBusinessInputRefs(system.id, refs, true)).toEqual(refs);
      arch.units[0].outputs[0].acceptance = { quality: "checked" };
      await publish();
      const checked = await begin();
      expect((await finish(checked, await produce(checked, [{ ...csv, status: "validated", evidence: { ok: true } }])))?.error)
        .toContain("machine-validation-required");
    } finally { await store.close(); }
  }
});

test("sync independent Machine reviews bind verified files and reject stale or changed products", { timeout: 30_000 },
  () => checkIndependentReviews("sync"));
test("async independent Machine reviews bind verified files and reject stale or changed products", { timeout: 30_000 },
  () => checkIndependentReviews("async"));

async function checkIndependentReviews(mode: "sync" | "async") {
  const { store, arch, machine, publish, start } = await fixture(mode);
  const root = mkdtempSync(join(tmpdir(), "mao-independent-review-"));
  try {
    const blob = new LocalBlobProvider(join(root, "blobs"));
    const reviewRef = "cas://sha256:" + "e".repeat(64);
    const reviewMachineId = "check-rows";
    await store.createBusinessUnit({ ...machine, id: reviewMachineId, name: "Independent review", machineRef: reviewRef,
      metadata: { authoredMachine: { sourceRef: reviewRef, access: "system", entrypoint: "review.ts",
        tools: [{ name: "inspect", entrypoint: "review.ts", inputSchema: { type: "object" } }] } } });
    for (const [name, ref] of [["production", machine.machineRef], ["review", reviewRef]]) {
      await store.db.query("INSERT INTO project_sources(id,project_id,kind,file_ref,metadata,created_at) VALUES(?,?,?,?,?,?)")
        .run(name, machine.projectId, "uploaded_file", ref, JSON.stringify({ format: authoredProjectSourceFormat }), store.timestamp());
    }
    const production = join(root, "production"), review = join(root, "review");
    // The producer always claims validation. Only the separate reader sees the actual CSV bytes.
    await Bun.write(join(production, "main.ts"), `
      export default ({ input }) => ({
        output: { complete: true }, products: [{ kind: "rows.csv", summary: "Report", portId: "table",
          status: "validated", evidence: { passed: true }, metadata: { document: "invoice" }, files: [input.file] }]
      });
    `);
    await Bun.write(join(review, "review.ts"), `
      export default async ({ input, caller, tool, reviewFiles }) => {
        const artifact = input.artifact;
        const rule = input.acceptance.find(rule => rule.criteria === "approved invoice");
        if (!rule || tool !== rule.reviewTool || input.portId !== "table" || !input.contractDigest ||
          input.runId !== caller.runId || input.unitRunId !== caller.unitRunId || !input.attempt ||
          artifact.kind !== "rows.csv" || artifact.metadata.document !== "invoice" || artifact.files[0].path !== "rows.csv" ||
          reviewFiles.length !== 1 || reviewFiles[0].digest !== artifact.files[0].digest) throw new Error("invalid review context");
        const data = await Bun.file(reviewFiles[0].localPath).text();
        return { output: { passed: data === "approved", evidence: { inspected: artifact.files[0].digest, attempt: input.attempt } } };
      };
    `);
    const state = store instanceof SqliteStore ? syncAuthoredMachineState(store.db) : asyncAuthoredMachineState(store.db);
    const runtime = new AuthoredMachineRuntime({ state, provider: () => new LocalProvider(), reviewBlob: blob,
      prepareSources: async project => ({ facts: [], mounts: [{ source: project.sources[0].fileRef === reviewRef ? review : production, index: 1 }], close() {} }),
    });
    const op = (await store.getBusinessUnit("extract"))!;
    arch.units = arch.units.slice(0, 1);
    arch.conversions = [];
    arch.systemOutputs = [];
    const acceptance = { requiredFiles: ["rows.csv"], criteria: "approved invoice", reviewMachineId };
    arch.units[0].outputs = [output("table", "rows.csv", { ...acceptance, reviewTool: "inspect" })];
    await publish();

    const begin = async (runId?: string) => {
      const id = runId ?? (await start({ source: "input" })).id;
      const token = crypto.randomUUID();
      const attempt = (store instanceof SqliteStore
        ? store.claimUnitRun(id, op.id, token, { token, pid: process.pid, scope: "production-review" })
        : await store.claimUnitRun(id, op.id, token))!;
      let refs: string[] = [];
      const call = operatorMachines(runtime, store, op, attempt, token, () => true, () => {}, undefined,
        async ({ machine, products, result }) => {
          refs = await store.recordMachineOutputs({ machineId: machine.id, operatorId: op.id, runId: id,
            unitRunId: attempt.id, attempt: attempt.attempt, callId: result.callId, products });
        })!;
      const produce = async (text: string) => {
        const bytes = new TextEncoder().encode(text);
        const digest = await blob.put(bytes);
        const file = { digest, path: "rows.csv", ref: "cas://" + digest, size: bytes.length };
        const result = await call("machine.call", { machineId: "mach-extract", tool: "export", requestId: "export", input: { file } }, token) as {
          callId: string; replayed: boolean; reviews: { artifactId: string; machineId: string; callId: string; passed: boolean }[];
        };
        expect(refs).toHaveLength(1);
        expect(result.reviews).toHaveLength(1);
        const [decision] = result.reviews;
        expect(decision).toMatchObject({ machineId: reviewMachineId, artifactId: refs[0].slice("material://".length) });
        expect(decision.callId).toMatch(/^sha256:[a-f0-9]{64}$/);
        expect(decision.callId).not.toBe(result.callId);
        return { decision, digest, result, refs };
      };
      const task = async () => await call("operator.task.get", {}, token) as { outstanding?: string; receipts: unknown[] };
      const finish = (status: "completed" | "failed" = "completed", outputs = refs) =>
        store.completeUnitRun(attempt.id, status, outputs, status === "failed" ? "worker-failed" : undefined, token);
      return { attempt, produce, task, finish };
    };

    const rejected = await begin();
    const bad = await rejected.produce("rejected");
    expect(bad.decision.passed).toBe(false);
    const replay = await rejected.produce("rejected");
    expect(replay.result.replayed).toBe(true);
    expect(replay.decision).toEqual(bad.decision);
    expect((await state.read(reviewMachineId))?.revision).toBe(1);
    expect((await rejected.task()).outstanding).toContain("independent-review-rejected");
    expect((await rejected.finish())?.status).toBe("failed");

    const interrupted = await begin();
    const previous = await interrupted.produce("approved");
    expect(previous.decision.passed).toBe(true);
    expect((await interrupted.finish("failed"))?.status).toBe("failed");
    await store.retryBusinessRun(interrupted.attempt.runId);
    const retry = await begin(interrupted.attempt.runId);
    expect(retry.attempt.attempt).toBe(2);
    // Re-registering a prior Machine product alone cannot authorize the new attempt.
    const original = await state.replay(previous.result.callId);
    const reused = await store.recordMachineOutputs({ machineId: "mach-extract", operatorId: op.id,
      runId: retry.attempt.runId, unitRunId: retry.attempt.id, attempt: retry.attempt.attempt,
      callId: previous.result.callId, products: JSON.parse(original!.output).products });
    expect(reused).toEqual(previous.refs);
    const pending = await retry.task();
    expect(pending.receipts).toEqual([]);
    expect(pending.outstanding).toContain("independent-review-required");
    // A stale association must also fail when the original decision is still a genuine pass.
    await store.db.query("UPDATE unit_product_reviews SET attempt=? WHERE call_id=?")
      .run(retry.attempt.attempt, previous.decision.callId);
    expect((await retry.task()).outstanding).toContain("independent-review-invalid");
    expect((await retry.finish("completed", reused))?.status).toBe("failed");

    const changed = await begin();
    const accepted = await changed.produce("approved");
    expect(accepted.decision.passed).toBe(true);
    const row = await store.db.query<{ metadata: string }>("SELECT metadata FROM artifacts WHERE id=?").get(accepted.decision.artifactId);
    const stored = JSON.parse(row!.metadata);
    (stored.metadata ?? stored).document = "changed after review";
    await store.db.query("UPDATE artifacts SET metadata=? WHERE id=?").run(JSON.stringify(stored), accepted.decision.artifactId);
    expect((await changed.task()).outstanding).toContain("independent-review-invalid");
    expect((await changed.finish())?.status).toBe("failed");

    arch.units[0].outputs[0].acceptance = acceptance;
    await publish();
    const valid = await begin();
    const good = await valid.produce("approved");
    expect(good.decision.passed).toBe(true);
    expect((await valid.produce("approved")).decision).toEqual(good.decision);
    expect((await state.read(reviewMachineId))?.revision).toBe(4);
    expect((await valid.finish())?.status).toBe("completed");
    const receipt = await store.db.query<{ production_receipt: string }>("SELECT production_receipt FROM unit_runs WHERE id=?").get(valid.attempt.id);
    expect(JSON.parse(receipt!.production_receipt).accepted).toMatchObject([{ portId: "table", ref: good.refs[0],
      review: { machineId: reviewMachineId, callId: good.decision.callId,
        evidenceDigest: digestBytes(canonicalBytes({ inspected: good.digest, attempt: valid.attempt.attempt })) } }]);
    expect((await store.getBusinessRun(valid.attempt.runId))?.status).toBe("completed");
    expect(await store.listArtifacts(machine.projectId)).toHaveLength(4);
  } finally {
    await store.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
}

test("architecture rejects conflicting required flags and malformed file criteria before publication", () => {
  const arch = architecture("fixture");
  arch.units[1].outputs[0].required = false;
  arch.units[0].outputs[0].acceptance = { requiredFiles: [false] };
  const errors = validateBusinessArchitecture(arch, []).errors.join(", ");
  expect(errors).toContain("acceptance.required must be boolean and match required");
  expect(errors).toContain("acceptance.requiredFiles must specify unique file paths");
});

test("upgrade restores only a matching frozen release and lists historical doubts without changing completed or undeclared runs", async () => {
  for (const mode of ["sync", "async"]) {
    const root = mkdtempSync(join(tmpdir(), "mao-production-history-"));
    const path = join(root, "state.db");
    const open = async () => mode === "sync" ? new SqliteStore(path, join(root, "legacy.db"))
      : await AsyncBusinessStore.open(AsyncProviderStateDatabase.from(new BunSqliteStateProvider({ dsn: "sqlite://" + path })));
    let store = await open();
    try {
      const { system, arch, start, publish } = await fixture(mode, store);
      await store.appendEvent("business.architecture.updated", { businessSystemId: system.id, revisionId: "v1" });
      const unverifiable = await start({ source: "secret-input" });
      const completed = await start({ source: "historical-input" });
      await store.db.query("UPDATE unit_runs SET status='completed',outputs='[]' WHERE run_id=?").run(completed.id);
      await store.db.query("UPDATE business_runs SET status='completed' WHERE id=?").run(completed.id);
      const before = await store.listUnitRuns(completed.id);
      const plain = await store.createBusinessSystem({ name: "Legacy" });
      await store.createBusinessUnit({ id: "legacy", businessSystemId: plain.id, kind: "operator", name: "legacy", metadata: {}, status: "ready" });
      const old = store instanceof SqliteStore ? store.createBusinessRun(plain.id)! : await store.createBusinessRun({ businessSystemId: plain.id });
      const graph = { ...architectureGraph(arch), productionArchitecture: arch };
      const release = store instanceof SqliteStore ? store.changeGraphRelease(system.id, { kind: "apply", graph, updatedBy: "foreman", publicGraph: graph })
        : await store.changeGraphRelease(system.id, { kind: "apply", graph });
      expect(release.release?.id).toBeDefined();
      const pending = await start({ source: "parameter" });
      arch.revisionId = "v2";
      arch.units[0].primaryMachineId = "mach-parallel";
      await publish();
      await store.db.exec("ALTER TABLE unit_runs DROP COLUMN production_contract");
      await store.db.exec("ALTER TABLE unit_runs DROP COLUMN production_receipt");
      await store.close();
      store = await open();
      const row = await store.db.query<{ production_contract: string }>("SELECT production_contract FROM unit_runs WHERE run_id=? AND unit_id=?").get(pending.id, "extract");
      expect(JSON.parse(row!.production_contract)).toMatchObject({ primaryMachineId: "mach-extract", revisionId: "v1" });
      const findings = await inspectDeliveryHistory(store, system.id);
      expect(findings).toHaveLength(2);
      expect(findings.find(item => item.runId === completed.id)).toMatchObject({ status: "needs_review", reason: "historical-receipts-unverified" });
      expect(findings.find(item => item.runId === unverifiable.id)).toMatchObject({ status: "needs_review", reason: "original-architecture-unproven" });
      expect(JSON.stringify(findings)).not.toContain("secret-input");
      expect(await inspectDeliveryHistory(store, system.id)).toEqual(findings);
      expect(await store.listUnitRuns(completed.id)).toEqual(before);
      expect(await inspectDeliveryHistory(store, plain.id)).toEqual([]);
      const legacy = (await store.listUnitRuns(old.id))[0];
      expect((await store.completeUnitRun(legacy.id, "completed", []))?.status).toBe("completed");
    } finally {
      await store.close();
      rmSync(root, { recursive: true, force: true });
    }
  }
});
