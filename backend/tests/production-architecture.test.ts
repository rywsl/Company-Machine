import { expect, test } from "bun:test";
import { createApp } from "../src/server";
import { createAsyncApp } from "../src/async-server";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { freezeProduction, frozenUnitDesign, productionInputs } from "../src/production-delivery";
import { setupProjection } from "../src/production-setup";
import { businessRunInputs, businessRunParameterContract } from "../src/business-run-parameters";
import {
  architectureGraph,
  emptyBusinessArchitecture,
  parseBusinessArchitecture,
  parseProductionUnitContract,
  validateBusinessArchitecture,
  visibleBusinessArchitecture,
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

function scopedPorts(systemId: string): BusinessArchitecture {
  const architecture = emptyBusinessArchitecture(systemId);
  architecture.units = ["a", "b"].map(id => ({
    ...unit(systemId, id, id, "op-" + id, "m-" + id),
    inputs: [{ portId: "client", materialKind: "customer", schema: { type: "string" } }],
  }));
  architecture.systemInputs = architecture.units.map(({ unitId, inputs }) => ({
    ...inputs[0], portId: unitId === "a" ? "client" : "otherClient", targetUnitId: unitId, targetPortId: "client",
  }));
  architecture.systemOutputs = [{ ...architecture.units[0].outputs[0], targetUnitId: "a", targetPortId: "out" }];
  return architecture;
}

test("unit design is frozen per release independently of delivery and excludes runtime values", () => {
  const architecture = scopedPorts("system");
  const design = { rationale: "Operator 筛选，Machine 汇总", failurePolicy: "风险停止", validation: "核对来源与回执", changeNote: "限制数量" };
  architecture.units[0].design = { ...design, privateNote: "never project" } as typeof design;
  const normalized = parseBusinessArchitecture(architecture, "system")!;
  expect(normalized.units[0].design).toEqual(design);
  const freeze = () => freezeProduction(normalized, [{ ref: "client=sensitive-input" }]).get("op-a")!;
  const snapshot = freeze();
  normalized.units[0].design!.changeNote = "修复停止条件";
  const next = freeze();
  expect(snapshot.digest).toBe(next.digest);
  const summary = frozenUnitDesign(snapshot)!;
  expect(summary.design).toEqual(design);
  expect(summary.designDigest).not.toBe(frozenUnitDesign(next)!.designDigest);
  expect(JSON.stringify(summary)).not.toContain("sensitive-input");
  const legacy = frozenUnitDesign(freezeProduction(normalized, []).get("op-b"))!;
  expect(legacy.design).toBeUndefined();
  expect(legacy.purpose).toBe(architecture.units[1].purpose);
  expect(validateBusinessArchitecture(normalized, []).warnings.some(w => w.startsWith("UNIT_DESIGN_MISSING: b "))).toBe(true);
  for (const changeNote of ["", " ", "a".repeat(2049)]) {
    expect(parseProductionUnitContract({ ...normalized.units[0], design: { ...design, changeNote } }, "system")).toBeUndefined();
  }
});

test("public creation and plain graph releases cannot bypass quality publication", async () => {
  for (const mode of ["sync", "async"]) {
    const root = mkdtempSync(join(tmpdir(), "mao-protected-architecture-"));
    const app = mode === "sync"
      ? createApp({ storageRoot: root, dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false })
      : createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", MAO_SQLITE_DSN: "sqlite://:memory:" }, dispatchers: {} });
    try {
      const store = await app.store;
      const { id } = await store.createBusinessSystem({ name: "quality" });
      const architecture = scopedPorts(id);
      architecture.systemOutputs[0].acceptance = { criteria: "报告是否专业" };
      const graph = { ...architectureGraph(architecture), productionArchitecture: architecture };
      const post = (path: string, body: object) => app.fetch(new Request("http://localhost/api/v1/business-systems" + path, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
      }));
      for (const metadata of [{ productionArchitecture: architecture }, { production_architecture: architecture }, { graph }]) {
        const result = await post("", { name: "bypass", metadata });
        expect(result.status).toBe(400);
        expect(await result.json()).toMatchObject({ code: "BUSINESS_ARCHITECTURE_INVALID", nextAction: "business.graph" });
      }
      expect(await store.listBusinessSystems()).toHaveLength(1);
      for (const stage of architecture.units) {
        for (const kind of ["machine", "operator"] as const) await store.createBusinessUnit({
          businessSystemId: id, kind, id: kind === "machine" ? stage.primaryMachineId : stage.primaryOperatorId,
          name: stage.name, status: "ready", metadata: {},
        });
      }
      expect((await post("/" + id + "/graph", { graph })).status).toBe(409);
      expect((await post("/" + id + "/graph/releases", { graph })).status).toBe(409);
      const invalid = await post("/" + id + "/graph", { architecture });
      expect(invalid.status).toBe(400);
      expect(await invalid.text()).toContain("reviewMachineId");
      await store.updateBusinessSystemMetadata(id, { productionArchitecture: architecture });
      expect((await post("/" + id + "/graph", { graph })).status).toBe(409);
      expect((await store.listGraphReleases(id))?.items).toHaveLength(0);
      architecture.systemOutputs[0].acceptance = { criteria: "报告是否专业", reviewMachineId: "private" };
      const visible = visibleBusinessArchitecture(architecture, new Set(["op-a", "m-a", "op-b", "m-b"]));
      expect(visible.units.map(item => item.unitId)).toEqual(["b"]);
      expect(visible.systemOutputs).toEqual([]);
    } finally {
      await app.shutdown();
      rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  }
});

test("explicit system ports stay scoped through validation, projection and frozen input binding", async () => {
  for (const mode of ["sync", "async"]) {
    const root = mkdtempSync(join(tmpdir(), "mao-port-contracts-"));
    const app = mode === "sync"
      ? createApp({ storageRoot: root, dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false })
      : createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", MAO_SQLITE_DSN: "sqlite://:memory:" }, dispatchers: {} });
    try {
      const store = await app.store;
      const { id } = await store.createBusinessSystem({ name: "ports" });
      const architecture = scopedPorts(id);
      const project = "createProject" in store ? await store.createProject({ businessSystemId: id, name: "ports" })
        : store.createIntake({ business_system_id: id, name: "ports", skip_default_units: true });
      const machineRef = "cas://sha256:" + "a".repeat(64);
      for (const stage of architecture.units) {
        for (const kind of ["machine", "operator"] as const) await store.createBusinessUnit({
          businessSystemId: id, kind, id: kind === "machine" ? stage.primaryMachineId : stage.primaryOperatorId,
          name: stage.name, status: "ready", projectId: project.id, metadata: {},
          ...(kind === "machine" && { machineRef, metadata: { authoredMachine: { sourceRef: machineRef, entrypoint: "produce.ts", access: "system" } } }),
        });
      }
      const post = (path: string, body: object) => app.fetch(new Request("http://localhost/api/v1/business-systems/" + id + "/" + path, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
      }));
      const invalid = { ...architecture, systemOutputs: [{ ...architecture.systemOutputs[0], artifactKind: "report.pdf" }] };
      expect((await post("graph", { architecture: invalid })).status).toBe(400);
      expect(() => freezeProduction(invalid, [])).toThrow("artifactKind");
      expect((await post("graph", { architecture })).status).toBe(200);
      const response = await post("runs", { parameters: { client: "Alice", otherClient: "Bob" } });
      expect(response.ok).toBe(true);
      const run = await response.json() as { id: string };
      const rows = await store.listUnitRuns(run.id);
      expect(rows.find(row => row.unitId === "op-a")?.inputs).toEqual(["client=Alice"]);
      expect(rows.find(row => row.unitId === "op-b")?.inputs).toEqual(["otherClient=Bob"]);
      const visible = (await store.listBusinessUnits(id)).filter(item => item.id.endsWith("-b"));
      for (const projected of [visibleBusinessArchitecture(architecture, new Set(visible.map(item => item.id))), setupProjection(architecture, visible)]) {
        expect(projected.systemInputs.map(input => input.portId)).toEqual(["otherClient"]);
        expect(projected.systemOutputs).toEqual([]);
      }
      await store.updateBusinessSystemMetadata(id, { productionArchitecture: invalid });
      expect((await post("runs", { parameters: { client: "Alice", otherClient: "Bob" } })).status).toBe(400);
      expect(await store.listBusinessRuns(id)).toHaveLength(1);
    } finally {
      await app.shutdown();
      rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  }
});

test("same-name and same-kind inputs require unambiguous mapping without implicit fan-out", () => {
  const architecture = scopedPorts("system");
  const material = { ref: "material://bob", record: { kind: "customer" } };
  expect(() => freezeProduction(architecture, [material])).toThrow("同类物料");
  const frozen = freezeProduction(architecture, [material, { ref: "client=Alice", record: { kind: "customer" } }]);
  expect(frozen.get("op-a")?.external).toEqual([{ portId: "client", refs: ["client=Alice"] }]);
  expect(frozen.get("op-b")?.external).toEqual([{ portId: "client", refs: ["material://bob"] }]);
  const byKey = { ...architecture, systemInputs: architecture.systemInputs.map((input, index) =>
    ({ ...input, portId: index ? "b:client" : "a:client", targetUnitId: undefined, targetPortId: undefined })) };
  expect(freezeProduction(byKey, [{ ref: "a:client=Alice" }, { ref: "b:client=Bob" }]).get("op-a")?.external[0].refs).toEqual(["a:client=Alice"]);
  expect(() => freezeProduction({ ...architecture, systemInputs: [architecture.units[0].inputs[0]] }, [])).toThrow("ambiguous target");
  expect(() => freezeProduction({ ...architecture, systemOutputs: [architecture.units[0].outputs[0]] }, [])).toThrow("ambiguous target");
  expect(() => freezeProduction({ ...architecture, systemInputs: [architecture.systemInputs[0]] }, [])).toThrow("b.client");
});

test("port schemas and material kinds must be compatible in the direction of delivery", () => {
  const architecture = scopedPorts("system");
  const [a, b] = architecture.units;
  architecture.systemInputs.pop();
  b.inputs[0] = { portId: "client", materialKind: "value", schema: { type: "number" } };
  a.outputs[0].schema = { type: "integer" };
  architecture.systemOutputs[0].schema = { type: "number" };
  architecture.conversions = [{ sourceUnitId: "a", sourcePortId: "out", targetUnitId: "b", targetPortId: "client", materialKind: "value" }];
  const bound = architecture.units.flatMap(u => [
    { id: u.primaryOperatorId, businessSystemId: "system", kind: "operator" as const },
    { id: u.primaryMachineId, businessSystemId: "system", kind: "machine" as const },
  ]);
  const validate = () => validateBusinessArchitecture(architecture, bound).errors;
  expect(validate()).toEqual([]);
  const frozen = freezeProduction(architecture, [{ ref: "client=Alice" }]).get("op-b")!;
  expect(productionInputs(frozen, [{ status: "completed", attempt: 1, unit_id: "op-a",
    production_receipt: JSON.stringify({ attempt: 1, accepted: [{ portId: "out", kind: "wrong", ref: "artifact://wrong" }] }) }])).toBeUndefined();
  for (const port of [architecture.systemInputs[0], architecture.systemOutputs[0], b.inputs[0]]) {
    const saved = port.schema;
    port.schema = { type: "boolean" };
    expect(validate().join(" ")).toContain("schema type does not match");
    expect(() => freezeProduction(architecture, [])).toThrow("schema type does not match");
    port.schema = saved;
  }
  architecture.conversions[0].materialKind = "unexpected";
  expect(validate().join(" ")).toContain("conversion material kind does not match");
  expect(() => freezeProduction(architecture, [])).toThrow("conversion material kind does not match");
});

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

test("Web production view separates Machine bindings and safe resources from the execution graph", async () => {
  for (const mode of ["sync", "async"]) {
    const root = mkdtempSync(join(tmpdir(), "mao-production-view-"));
    const app = mode === "sync"
      ? createApp({ storageRoot: root, dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false })
      : createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", MAO_SQLITE_DSN: "sqlite://:memory:" }, dispatchers: {} });
    try {
      const store = await app.store;
      const { id } = await store.createBusinessSystem({ name: "采集" });
      const project = "createProject" in store ? await store.createProject({ businessSystemId: id, name: "采集" })
        : store.createIntake({ business_system_id: id, name: "采集", skip_default_units: true });
      const sourceRef = "cas://sha256:" + "a".repeat(64);
      await store.createBusinessUnit({ id: "collector", businessSystemId: id, projectId: project.id, name: "采集员", kind: "operator", status: "ready", metadata: {} });
      for (const machine of ["producer", "helper"]) {
        await store.createBusinessUnit({ id: machine, businessSystemId: id, projectId: project.id, name: machine, kind: "machine", status: "ready",
          machineRef: sourceRef, metadata: { privateKey: "PRIVATE_FIELD", authoredMachine: { sourceRef, entrypoint: "produce.ts", access: "system", usage: "读取网页" } } });
      }
      const stage = unit(id, "collect", "collect", "collector", "producer");
      stage.inputs.push({ portId: "topic", materialKind: "topic", schema: { type: "string", title: "主题" } });
      stage.outputs[0].acceptance = { required: false };
      const architecture = { ...emptyBusinessArchitecture(id), units: [stage], systemInputs: stage.inputs,
        systemOutputs: [{ ...stage.outputs[0], acceptance: { required: true, criteria: "count >= 1" } }] };
      await store.updateBusinessSystemMetadata(id, { productionArchitecture: architecture });
      const db = store.db;
      for (const [name, kind, resource, revoked] of [["account", "browser_account", "PRIVATE_ACCOUNT", null],
        ["writer", "machine", "helper", null], ["key", "secret", "PRIVATE_SECRET", null], ["old", "secret", "revoked", "then"]]) {
        await db.query("INSERT INTO business_resource_grants(unit_id,binding_name,kind,resource_id,updated_at,revoked_at) VALUES(?,?,?,?,?,?)")
          .run("collector", name, kind, resource, "now", revoked);
      }
      await db.query(`INSERT INTO operator_skill_versions(id,business_system_id,unit_id,skill_key,document,base_generation,executable,
        source_run_id,source_unit_run_id,source_attempt,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)`)
        .run("active", id, "collector", "dedup", '{"summary":"PRIVATE_DOC"}', 0, 0, "r", "u", 1, "now");
      await db.query("INSERT INTO operator_skill_heads(unit_id,skill_key,version_id) VALUES(?,?,?)").run("collector", "dedup", "active");
      await db.query(`INSERT INTO operator_skill_versions(id,business_system_id,unit_id,skill_key,document,base_generation,executable,
        source_run_id,source_unit_run_id,source_attempt,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)`)
        .run("draft", id, "collector", "candidate", '{"summary":"PRIVATE_DOC"}', 0, 0, "r", "u", 1, "2026-12-18T12:00:00Z");
      await db.query("INSERT INTO operator_skill_heads(unit_id,skill_key,version_id) VALUES(?,?,?)").run("collector", "candidate", null);
      const graph = await (await app.fetch(new Request("http://localhost/api/web/graph?scope=workarea&workarea=" + id))).json();
      expect(graph.nodes.map((n: { id: string }) => n.id)).toEqual(["collector"]);
      expect(graph.edges).toEqual([]);
      const view = graph.metadata.productionView;
      expect(view.stations[0].inactiveSkills).toEqual([{ name: "candidate", version: "draft", createdAt: "2026-12-18T12:00:00Z" }]);
      expect(view.stations).toMatchObject([{ id: "collect", operatorId: "collector", operatorName: "采集员", machineId: "producer", ready: true,
        purpose: stage.purpose, inputs: [{ id: "topic", label: "主题" }],
        outputs: [{ required: true, acceptance: [{ required: false }, { required: true, criteria: "count >= 1" }] }],
        skills: [{ name: "dedup", version: "active" }] }]);
      expect(view.stations[0].resources).toEqual([{ name: "account", kind: "browser_account" }, { name: "key", kind: "secret" },
        { name: "writer", kind: "machine", machineId: "helper" }]);
      expect(view.machines).toHaveLength(2);
      expect(view.machines.find((m: { id: string }) => m.id === "producer")).toMatchObject({ version: sourceRef, usage: "读取网页" });
      expect(JSON.stringify(graph)).not.toContain("PRIVATE_");
      const canonical = await (await app.fetch(new Request("http://localhost/api/v1/business-systems/" + id + "/graph"))).json();
      expect(JSON.stringify(canonical)).not.toContain("productionView");
      expect(canonical.nodes).toHaveLength(1);
    } finally {
      await app.shutdown();
      rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  }
});

test("Web and Foreman expose a wrapped topic and both manual modes deliver the declared object", async () => {
  for (const mode of ["sync", "async"]) {
    const root = mkdtempSync(join(tmpdir(), "mao-manual-parameters-"));
    const app = mode === "sync"
      ? createApp({ storageRoot: root, dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false })
      : createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", MAO_SQLITE_DSN: "sqlite://:memory:" }, dispatchers: {} });
    try {
      const store = await app.store;
      const { id } = await store.createBusinessSystem({ name: "主题采集" });
      for (const kind of ["machine", "operator"] as const) await store.createBusinessUnit({
        businessSystemId: id, id: kind, name: kind, kind, status: "ready", metadata: {},
      });
      const topic = { portId: "topic", materialKind: "xhs.topic", required: true, schema: {
        type: "object", properties: { topic: { type: "string", minLength: 1, title: "采集主题" } }, required: ["topic"],
      } };
      const architecture = emptyBusinessArchitecture(id);
      architecture.units = [{ ...unit(id, "collector", "collect", "operator", "machine"), inputs: [topic] }];
      architecture.systemInputs = [topic];
      const base = "http://localhost/api/v1/business-systems/" + id;
      const post = (path: string, body: object) => app.fetch(new Request(base + path, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
      }));
      expect((await post("/graph", { architecture })).status).toBe(200);
      const graph = await app.fetch(new Request("http://localhost/api/web/graph?scope=workarea&workarea=" + id));
      const expected = [{ key: "topic", label: "采集主题", type: "string", required: true, minLength: 1 }];
      expect(await graph.json()).toMatchObject({ nodes: [{ id: "operator", status: "blocked" }], metadata: { inputParameters: expected } });
      const published = await (await app.fetch(new Request(base + "/graph"))).json();
      expect(businessRunParameterContract(published).parameters).toMatchObject(expected);
      for (const parameters of [undefined, {}, { topic: "" }, { topic: "  " }, { topic: 1 }]) {
        const invalid = await post("/runs", { trigger: "web", mode: "debug", dispatch: false, parameters });
        expect(invalid.status).toBe(400);
        expect(await invalid.json()).toMatchObject({ code: "BUSINESS_RUN_PARAMETERS_INVALID" });
      }
      expect(await store.listBusinessRuns(id)).toHaveLength(0);
      for (const launch of ["debug", "start"]) {
        const response = await post("/runs", { trigger: "web", mode: launch, parameters: { topic: "春日露营" } });
        expect(response.status).toBe(400);
        const error = await response.json() as { code: string; message: string };
        expect(error.code).toBe("BUSINESS_RUN_CONTRACT_INVALID");
        expect(error.message).toContain("主 Machine machine");
      }
      expect(await store.listBusinessRuns(id)).toHaveLength(0);
      for (const launch of ["debug", "start"]) {
        const parameters = { topic: '春日="露营"' };
        const response = await post("/runs", { trigger: "web", mode: launch, dispatch: false, parameters });
        expect(response.ok).toBe(true);
        const run = await response.json() as { id: string };
        expect(await store.listUnitRuns(run.id)).toMatchObject([{ unitId: "operator", inputs: ["topic=" + JSON.stringify(parameters)] }]);
      }
    } finally {
      await app.shutdown();
      rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  }
});

test("wrapped scalar constraints preserve port optionality and complex materials stay intact", () => {
  const arch = emptyBusinessArchitecture("system");
  const schema = { type: "object", properties: { count: { type: "integer", minimum: 1, enum: [1, 2] } }, required: ["count"] };
  arch.systemInputs = [{ portId: "count", materialKind: "quantity", schema, required: false }];
  arch.units = [{ ...unit("system", "u", "collect", "op", "m"), inputs: arch.systemInputs }];
  expect(businessRunParameterContract(arch).parameters).toMatchObject([
    { key: "count", type: "integer", minimum: 1, choices: [1, 2], required: false },
  ]);
  expect(businessRunInputs(arch, [], {})).toEqual([]);
  expect(businessRunInputs(arch, [], { count: 2 })).toEqual(['count={"count":2}']);
  expect(() => businessRunInputs(arch, [], { count: 0 })).toThrow("不能小于");
  expect(() => businessRunInputs(arch, [], { count: 3 })).toThrow("可选值");
  expect(() => businessRunInputs(arch, ["count=1"], { count: 2 })).toThrow("已通过普通输入提供");
  for (const other of [{ type: "object" }, { ...schema, required: ["missing"] },
    { ...schema, properties: { name: { type: "string" } } },
    { ...schema, properties: { ...schema.properties, name: { type: "string" } } }]) {
    arch.systemInputs[0].schema = other;
    expect(businessRunParameterContract(arch).parameters).toEqual([]);
    const material = { ref: "material://quantity", record: { kind: "quantity" } };
    expect(freezeProduction(arch, [material]).get("op")?.external[0].refs).toEqual([material.ref]);
  }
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
