import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createApp } from "../src/server";
import { createAsyncApp } from "../src/async-server";
import type { AcpSpawn } from "../src/acp";
import { AsyncOperatorCoordinator } from "../src/async-coordinators";
import { AsyncBusinessStore } from "../src/async-db";
import { SqliteStore } from "../src/db";
import { AsyncProviderStateDatabase } from "../src/state-database";
import { BunSqliteStateProvider } from "../src/storage-bun-sql";
import { operatorMachines, operatorTask } from "../src/operator-machines";
import type { AuthoredMachineRuntime } from "../src/authored-machine";
import { inspectDeliveryHistory } from "../src/production-history";
import { architectureGraph, validateBusinessArchitecture, type BusinessArchitecture, type ProductionPort, type ProductionUnitContract } from "../src/production-architecture";
import { productReceiptInsert, productReceiptValues } from "../src/production-delivery";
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
    const coordinator = asyncStore && new AsyncOperatorCoordinator({ store: asyncStore, acpSpawn, ensureRuntime: async () => {} });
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
