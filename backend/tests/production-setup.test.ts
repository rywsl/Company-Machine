import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createApp } from "../src/server";
import { createAsyncApp } from "../src/async-server";
import { openForemanMailbox } from "../src/foreman-mailbox";
import { productionArguments } from "../src/production-arguments";
import { readBusinessArchitecture } from "../src/production-architecture";

function client(root: string) {
  let index = 0;
  return async (op: string, args: Record<string, unknown>) => {
    const id = "r-" + (++index).toString(16).padStart(32, "0");
    const path = join(root, "requests", id + ".json");
    await Bun.write(path + ".part", JSON.stringify({ id, op, args }));
    renameSync(path + ".part", path);
    const response = join(root, "responses", id + ".json");
    for (let i = 0; i < 300 && !existsSync(response); i++) await new Promise(done => setTimeout(done, 10));
    return JSON.parse(await Bun.file(response).text());
  };
}

function unit(stageKey: string, primaryOperatorId: string, primaryMachineId: string) {
  return { unitId: "unit:" + stageKey, stageKey, name: stageKey, purpose: "capture value", primaryOperatorId, primaryMachineId,
    inputs: [], outputs: [{ portId: "captured", artifactKind: "captured", phaseKey: "capture", schema: {}, acceptance: {} }],
    automation: { preferredMode: "script", replacementMode: "script", replaceable: true, deterministicInput: true },
    retryBoundary: "unit", archivePolicy: "retain" };
}

test("sync Foreman reserves and commits dependent stages atomically", { timeout: 20000 }, () => scenario("sync"));
test("async Foreman reserves and commits dependent stages atomically", { timeout: 20000 }, () => scenario("async"));

async function scenario(mode: "sync" | "async") {
  const root = mkdtempSync(join(tmpdir(), "mao-setup-"));
  const sync = mode === "sync" ? createApp({ storageRoot: root, dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false }) : undefined;
  const asyncApp = mode === "async" ? createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", MAO_SQLITE_DSN: "sqlite://:memory:" } }) : undefined;
  const app = sync ?? asyncApp!;
  const store = await app.store;
  const { id: systemId } = await store.createBusinessSystem({ name: "test" });
  const intake = async (name: string) => sync ? sync.store.createIntake({ name, business_system_id: systemId })
    : (await (await asyncApp!.store).onboardProject({ name, businessSystemId: systemId }, false))!.project;
  const project = await intake("local");
  const other = await intake("other");
  let writable = false;
  const mailbox = openForemanMailbox({ projectId: project.id, systems: new Set([systemId]), inboxId: "test",
    projectSystem: id => id === project.id ? systemId : undefined, canWrite: () => writable, ownsClaim: () => true },
    async request => app.fetch(request));
  const ask = client(mailbox.root);
  const post = (endpoint: string, body: object) => app.fetch(new Request("http://localhost/api/v1/business-systems/" + systemId + "/" + endpoint, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  }));
  try {
    const units = await store.listBusinessUnits(systemId);
    const operator = units.find(u => u.projectId === project.id && u.kind === "operator")!;
    const machine = units.find(u => u.projectId === project.id && u.kind === "machine")!;
    const foreign = unit("outside", units.find(u => u.projectId === other.id && u.kind === "operator")!.id,
      units.find(u => u.projectId === other.id && u.kind === "machine")!.id);
    const first = unit("collect", operator.id, machine.id);
    const basic = { schemaVersion: "mao.business-architecture/1", systemId, revisionId: "r1", units: [first], conversions: [], systemInputs: [], systemOutputs: [] };
    const validate = (architecture: object) => ask("business.architecture.validate", { systemId, architecture });
    const reserve = (stageKey: string) => ask("business.operator.ensure", { systemId, stageKey, name: stageKey });
    expect(await reserve("review")).toMatchObject({ ok: false, error: { code: "FOREMAN_PLAN_READ_ONLY" } });
    expect(await validate({ ...basic, units: [{ ...first, primaryOperatorId: "missing" }] })).toMatchObject({
      ok: true, result: { valid: false, errors: ["primary operator is invalid: missing"], field: "units[0].primaryOperatorId", nextAction: "business.units" },
    });
    expect(await validate(basic)).toMatchObject({ ok: true, result: { valid: true } });
    expect(await validate({})).toMatchObject({ ok: false, error: { detail: { field: "architecture" } } });
    expect(mailbox.operationCount).toBe(0);
    writable = true;
    expect((await post("production-units", foreign)).status).toBe(201);
    expect(await reserve("outside")).toMatchObject({ ok: false, error: { code: "FORBIDDEN_SCOPE" } });
    expect(await reserve("collect")).toMatchObject({ ok: true, result: { unitId: operator.id } });
    const reservations = await Promise.all([reserve("review"), reserve("review")]);
    expect(reservations[0]).toMatchObject({ ok: true, result: { reserved: true, missing: ["architecture", "scriptOrHarness"] } });
    const reviewId = reservations[0].result.unitId;
    expect(reservations[1].result.unitId).toBe(reviewId);
    expect(await store.getBusinessUnit(reviewId)).toBeUndefined();
    const second = { ...unit("review", reviewId, machine.id), inputs: [{ portId: "source", materialKind: "captured", schema: {}, required: true }] };
    expect(await ask("business.unit.declare", { systemId, ...second })).toMatchObject({
      ok: false, error: { detail: { nextAction: "business.graph", missingInputs: [{ targetPortId: "source" }] } },
    });
    expect(await store.getBusinessUnit(reviewId)).toBeUndefined();
    const edge = productionArguments["business.conversion.register"];
    const { systemId: _unused, ...conversion } = edge;
    const architecture = { ...basic, units: [first, second], conversions: [conversion] };
    const check = await validate(architecture);
    expect(check).toMatchObject({ ok: true, result: { valid: true } });
    const commit = (expectedRevision: string) => ask("business.graph", { systemId, architecture, expectedRevision });
    expect(await commit("stale")).toMatchObject({ ok: false, error: { code: "BUSINESS_ARCHITECTURE_REVISION_CONFLICT" } });
    expect(mailbox.operationCount).toBe(0);
    const result = await commit(check.result.baseRevision);
    expect(result).toMatchObject({ ok: true, result: { idempotent: false } });
    expect((await store.getBusinessUnit(reviewId))?.metadata).toMatchObject({ source: "production", productionUnitId: "unit:review" });
    const read = await ask("business.architecture", { systemId });
    expect(read.result.baseRevision).toBe(result.result.baseRevision);
    expect(read.result.architecture.units.length).toBe(2);
    expect(JSON.stringify(read)).not.toContain("outside");
    expect(readBusinessArchitecture((await store.getBusinessSystem(systemId))!)?.units.length).toBe(3);
    expect(await commit(check.result.baseRevision)).toMatchObject({ ok: false, error: { code: "BUSINESS_ARCHITECTURE_REVISION_CONFLICT" } });
    expect(await ask("business.unit.declare", { ...first, systemId })).toMatchObject({ ok: true, result: { idempotent: true, unit: { unitId: first.unitId } } });
    expect(await ask("business.conversion.register", { ...edge, systemId })).toMatchObject({ ok: true, result: { idempotent: true } });
    expect(await store.listBusinessConversions(systemId)).toHaveLength(0);
    expect(mailbox.operationCount).toBe(1);
    expect(await ask("business.script.update", { systemId, unitId: reviewId, source: "console.log('review')" })).toMatchObject({ ok: true });
    const material = { ...productionArguments["business.material.register"], projectId: project.id };
    expect(await ask("business.material.register", material)).toMatchObject({ ok: true, result: { ref: material.ref } });
    expect((await post("materials", material)).status).toBe(201);
    for (const ref of ["C:\\local\\file", "../data", "/root/x", "file:///secret", 1]) {
      expect(await ask("business.material.register", { ...material, ref })).toMatchObject({ ok: false, error: { detail: { field: "ref" } } });
      expect((await post("materials", { ...material, ref })).status).toBe(400);
    }
    expect(await ask("business.artifact.record", material)).toMatchObject({ ok: false, error: { detail: { field: "unitId" } } });
    expect(await ask("business.artifact.record", { ...material, unitId: foreign.unitId })).toMatchObject({ ok: false, error: { code: "FORBIDDEN_SCOPE" } });
    expect(await ask("business.artifact.record", { ...productionArguments["business.artifact.record"], projectId: project.id })).toMatchObject({ ok: true });
    expect(await ask("business.conversion.register", { ...edge, systemId, materialKind: null })).toMatchObject({ ok: false, error: { detail: { field: "materialKind" } } });
    expect((await post("conversions", { architecture: { ...conversion, materialKind: null } })).status).toBe(400);
  } finally {
    await mailbox.stop();
    mailbox.remove();
    if (sync) sync.stop();
    else await asyncApp!.shutdown();
    rmSync(root, { recursive: true, force: true });
  }
}
