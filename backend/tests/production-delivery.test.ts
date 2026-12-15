import { expect, test } from "bun:test";
import { AsyncBusinessStore } from "../src/async-db";
import { SqliteStore } from "../src/db";
import { AsyncProviderStateDatabase } from "../src/state-database";
import { BunSqliteStateProvider } from "../src/storage-bun-sql";
import { operatorMachines, operatorTask } from "../src/operator-machines";
import type { AuthoredMachineRuntime } from "../src/authored-machine";
import { validateBusinessArchitecture, type BusinessArchitecture, type ProductionPort, type ProductionUnitContract } from "../src/production-architecture";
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

async function fixture(mode: string) {
  const store = mode === "sync" ? new SqliteStore(":memory:", ":memory:")
    : await AsyncBusinessStore.open(AsyncProviderStateDatabase.from(new BunSqliteStateProvider({ dsn: "sqlite://:memory:" })));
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
    await store.createBusinessUnit({ ...base, id: unit.primaryOperatorId, name: unit.name, kind: "operator", metadata: {} });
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
