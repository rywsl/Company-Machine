import { expect, test } from "bun:test";
import { createApp } from "../src/server";
import { businessRunParameterContract } from "../src/business-run-parameters";
import {
  architectureGraph,
  emptyBusinessArchitecture,
  parseBusinessArchitecture,
  parseProductionUnitContract,
  validateBusinessArchitecture,
  type BusinessArchitecture,
  type ProductionUnitContract,
} from "../src/production-architecture";

function unit(systemId: string, unitId: string, stageKey: string, operatorId: string, machineId: string, outputs: ProductionUnitContract["outputs"] = [{
  portId: "out", artifactKind: "value", phaseKey: stageKey, schema: { type: "object" }, acceptance: { required: true },
}]): ProductionUnitContract {
  return {
    unitId, systemId, stageKey, name: stageKey, purpose: "形成可归档价值",
    primaryOperatorId: operatorId, primaryMachineId: machineId,
    inputs: [], outputs, retryBoundary: "unit", archivePolicy: "retain",
    automation: { preferredMode: "script", replacementMode: "script", replaceable: true, deterministicInput: true },
  };
}

test("production architecture uses value boundaries and warns on hidden multi-stage value", () => {
  const architecture: BusinessArchitecture = {
    schemaVersion: "mao.business-architecture/1", systemId: "system", revisionId: "r1", complexityHint: "multiStage",
    units: [unit("system", "u1", "collect", "operator:1", "machine:1", [
      { portId: "captured", artifactKind: "captured", phaseKey: "captured", schema: {}, acceptance: {}, boundaryReasons: ["archive", "reuse"] },
      { portId: "analysis", artifactKind: "analysis", phaseKey: "analysis", schema: {}, acceptance: {}, boundaryReasons: ["phase", "branch"] },
    ])], conversions: [], systemInputs: [], systemOutputs: [],
  };
  const validation = validateBusinessArchitecture(architecture, [
    { id: "operator:1", businessSystemId: "system", kind: "operator", name: "operator", status: "ready", metadata: {}, createdAt: "", updatedAt: "" },
    { id: "machine:1", businessSystemId: "system", kind: "machine", name: "machine", status: "ready", metadata: {}, createdAt: "", updatedAt: "" },
  ]);
  expect(validation.errors).toEqual([]);
  expect(validation.warnings).toContain("MULTI_STAGE_SINGLE_UNIT: this architecture may contain multiple independent stages but declares only one production unit");
  expect(validation.warnings).toContain("MULTI_VALUE_BOUNDARY_SINGLE_UNIT: multiple archivable or branchable value outputs are hidden inside one production unit");
  expect(architectureGraph(architecture).nodes[0]).toMatchObject({ productionUnitId: "u1", primaryMachineId: "machine:1" });
});

test("declared empty input contract is different from missing input contract", () => {
  const declared = emptyBusinessArchitecture("system");
  declared.units = [unit("system", "u1", "single", "operator:1", "machine:1")];
  expect(businessRunParameterContract({ architecture: declared })).toMatchObject({ declared: true, parameters: [], rootInputs: [], missingExternalInputs: [] });
  const missing = { ...declared, units: [{ ...declared.units[0], inputs: [{ portId: "source", materialKind: "external", schema: { type: "string" }, required: true }] }], systemInputs: [] };
  expect(businessRunParameterContract({ architecture: missing })).toMatchObject({ declared: true, parameters: [], missingExternalInputs: [{ unitId: "u1", portId: "source" }] });
});

test("sync architecture projection records units and preserves superseded artifacts", async () => {
  const app = createApp({ dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false });
  try {
    const system = app.store.createBusinessSystem({ name: "Value boundary system" });
    const project = app.store.createIntake({ business_system_id: system.id, name: "Value project" });
    const units = app.store.listBusinessUnits(system.id);
    const operator = units.find((item) => item.kind === "operator");
    const machine = units.find((item) => item.kind === "machine");
    if (!operator || !machine) throw new Error("expected intake units");
    const declared = await app.fetch(new Request("http://localhost/api/v1/business-systems/" + system.id + "/production-units", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ unitId: "production:collect", stageKey: "collect", name: "采集", purpose: "形成可归档采集物料", primaryOperatorId: operator.id, primaryMachineId: machine.id, inputs: [], outputs: [{ portId: "captured", artifactKind: "captured", phaseKey: "captured", schema: {}, acceptance: {} }], retryBoundary: "unit", archivePolicy: "retain", automation: { preferredMode: "script", replacementMode: "script", replaceable: true, deterministicInput: true } }),
    }));
    expect(declared.status).toBe(201);
    const architecture = await app.fetch(new Request("http://localhost/api/v1/business-systems/" + system.id + "/architecture"));
    const architectureBody = await architecture.json() as { actualProductionUnitCount: number; productionUnits: Array<{ unitId: string }>; visibility: { hidden: boolean } };
    expect(architectureBody.actualProductionUnitCount).toBe(1);
    expect(architectureBody.productionUnits[0]?.unitId).toBe("production:collect");
    expect(architectureBody.visibility.hidden).toBe(false);
    const unitsResponse = await app.fetch(new Request("http://localhost/api/v1/business-systems/" + system.id + "/units"));
    const unitRows = await unitsResponse.json() as Array<{ productionUnit?: { unitId: string } }>;
    expect(unitRows.find((row) => row.productionUnit)?.productionUnit?.unitId).toBe("production:collect");
    const record = async (ref: string, supersedes?: string) => {
      const response = await app.fetch(new Request("http://localhost/api/v1/business-systems/" + system.id + "/artifacts", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ projectId: project.id, unitId: "production:collect", kind: "captured", ref, summary: ref, phaseKey: "captured", ...(supersedes ? { supersedes } : {}) }),
      }));
      expect(response.status).toBe(201);
      return await response.json() as { id: string; status: string; metadata?: Record<string, unknown> };
    };
    const first = await record("material://captured/1");
    const second = await record("material://captured/2", first.id);
    expect(second.id).not.toBe(first.id);
    expect(second.metadata).toMatchObject({ unit_id: "production:collect", production_unit_id: "production:collect" });
    const records = await (await app.fetch(new Request("http://localhost/api/v1/business-systems/" + system.id + "/artifacts"))).json() as Array<{ id: string; status: string }>;
    expect(records.find((item) => item.id === first.id)?.status).toBe("superseded");
    expect(records.find((item) => item.id === second.id)?.status).toBe("produced");
  } finally {
    app.stop();
  }
});

test("new unit declarations require explicit retry and replacement contracts while legacy snapshots remain readable", () => {
  const legacy = { ...unit("system", "u1", "collect", "operator:1", "machine:1"), retryBoundary: undefined, archivePolicy: undefined, automation: { preferredMode: "agent" } };
  expect(parseProductionUnitContract(legacy, "system")).toBeUndefined();
  expect(parseProductionUnitContract(legacy, "system", { allowLegacy: true })).toMatchObject({ retryBoundary: "unit", archivePolicy: "supersede", automation: { replacementMode: "program", replaceable: true, deterministicInput: true } });
});
test("AI bootstrap operators declare a concrete script/program replacement target", () => {
  const parsed = parseBusinessArchitecture({
    schemaVersion: "mao.business-architecture/1", systemId: "system", revisionId: "r-agent",
    units: [{ ...unit("system", "u1", "collect", "operator:1", "machine:1"), automation: { preferredMode: "agent", replacementMode: "program", replaceable: true, deterministicInput: false } }],
    conversions: [], systemInputs: [], systemOutputs: [],
  }, "system");
  expect(parsed?.units[0]?.automation).toMatchObject({ preferredMode: "agent", replacementMode: "program", replaceable: true });
  const validation = validateBusinessArchitecture(parsed!, [
    { id: "operator:1", businessSystemId: "system", kind: "operator", name: "operator", status: "ready", metadata: {}, createdAt: "", updatedAt: "" },
    { id: "machine:1", businessSystemId: "system", kind: "machine", name: "machine", status: "ready", metadata: {}, createdAt: "", updatedAt: "" },
  ]);
  expect(validation.errors).toEqual([]);
  expect(validation.warnings).toContain("AGENT_IMPLEMENTATION_WITHOUT_REPLACEMENT_REASON: record why an AI Operator is still needed and keep a program/script replacement contract");
  expect(validation.warnings).toContain("AGENT_NON_DETERMINISTIC_INPUT: stabilize the unit input contract before replacing the AI Operator");
});
