import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createApp } from "../src/server";
import { createAsyncApp } from "../src/async-server";
import { SqliteStore } from "../src/db";
import { captureAuthoredProjectSource } from "../src/authored-project-source";
import type { OfficialSpawn } from "../src/harness";
import { request } from "../src/legacy/factoryctl";
import { demo } from "./capability-fixtures";
import { operatorSkillManifest } from "../src/operator-skills";

const machine = `
  export default ({ input, state, caller }) => {
    if (caller.unitId !== "worker" || (state ?? 0) + 1 !== input.round) throw Error("Unexpected call");
    return { output: { round: input.round }, state: input.round,
      products: [{ kind: "proof", record_type: "artifact", summary: "Round " + input.round }] };
  };
`;

const program = `
  import { join } from "node:path";
  import { pathToFileURL } from "node:url";
  import { verify } from "./verify.ts";
  const { request, script } = await import(pathToFileURL(join(process.env.MAO_PLATFORM_CONTRACT_ROOT, "machine.mjs")).href);
  const { input, task, checkpoint } = await script.readInput();
  if (task.primaryMachineId !== "producer") throw Error("Wrong task");
  if (checkpoint) {
    if (input.round !== 3 || task.receipts.length !== 1 || task.receipts[0].producer.callId !== checkpoint.callId)
      throw Error("Missing receipt or leaked checkpoint");
    verify(await script.readChunks(checkpoint.refs), input.round);
    script.finish({ status: "completed", result: { restored: true } });
  } else {
    const refs = await script.writeChunks(Buffer.alloc(512 * 1024 + 3, input.round));
    await script.checkpoint({ refs });
    await script.progress({ step: 1 });
    const restored = await script.readChunks((await script.status()).checkpoint.refs);
    verify(restored, input.round);
    const args = { machineId: task.primaryMachineId, tool: "build", requestId: "build", input };
    const first = await request("machine.call", args);
    const replay = await request("machine.call", args);
    if (!first.callId || first.callId !== replay.callId || !replay.replayed) throw Error("Invalid receipt");
    if (input.round === 3) {
      await script.checkpoint({ refs, callId: first.callId });
      script.finish({ status: "waiting", reason: "rate_limit", resumeAt: new Date(Date.now() + 3000).toISOString() });
    } else script.finish({ status: "completed", result: first.output });
  }
`;

function mailbox(ctl: string) {
  const send = (op: string, args: Record<string, unknown>) => request(op, args, { ctl, timeoutMs: 5000, pollIntervalMs: 10 });
  return {
    async call(op: string, args: Record<string, unknown> = {}) {
      const reply = await send(op, args);
      if (!reply.ok) throw Error(op + ": " + JSON.stringify(reply.error));
      return reply.result as Record<string, unknown>;
    },
    async denied(op: string, args: Record<string, unknown>, code: string) {
      expect(await send(op, args)).toMatchObject({ ok: false, error: { code } });
    },
  };
}

async function deliveryFixture(asynchronous: boolean, agent: (api: ReturnType<typeof mailbox>, root: string) => Promise<void>,
  preferredMode: "agent" | "hybrid" = "hybrid", inside?: ReturnType<typeof demo>) {
  const root = await mkdtemp(join(tmpdir(), "mao-managed-delivery-"));
  const failures: string[] = [];
  const spawn: OfficialSpawn = async (_argv, options) => {
    try {
      if (!options.operatorMailbox || !options.platformContractRoot) throw Error("Unexpected harness launch");
      await agent(mailbox(options.operatorMailbox), options.platformContractRoot);
    } catch (error) {
      failures.push(String(error));
      throw error;
    }
    return { stdout: new Response('{"type":"turn.completed"}\n').body!, exited: Promise.resolve(0), kill() {} };
  };
  const app = asynchronous
    ? createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", FACTORY_ROOT: root, MAO_SQLITE_DSN: "sqlite://:memory:", MAO_CONTAINER_RUNTIME: "local" },
      spawn, ensureRuntime: async () => {} })
    : createApp({ storageRoot: root, dbPath: ":memory:", legacyPath: ":memory:", operator: { spawn } });
  const close = async () => {
    await app.shutdown();
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  };
  try {
    const store = await app.store;
    const { id: businessSystemId } = await store.createBusinessSystem({ name: "Managed handoff" });
    await mkdir(join(root, "source"));
    await writeFile(join(root, "source", "main.ts"), machine, "utf8");
    const snapshot = await captureAuthoredProjectSource(app.storage.blob, root, "source", false);
    if (store instanceof SqliteStore) store.recordIntakeUpload(snapshot.metadata.digest, snapshot.size);
    const project = store instanceof SqliteStore
      ? store.createIntake({ business_system_id: businessSystemId, name: "Proof", portable_sources: [snapshot], skip_default_units: true })
      : await store.createIntake({ businessSystemId, name: "Proof", authoredSource: snapshot });
    const base = { businessSystemId, projectId: project.id, status: "ready" as const };
    await store.createBusinessUnit({ ...base, id: "producer", name: "Producer", kind: "machine",
      machineRef: snapshot.ref, metadata: { authoredMachine: { sourceRef: snapshot.ref, entrypoint: "main.ts", access: "system",
        tools: [{ name: "build", entrypoint: "main.ts", productKinds: ["proof"] }] } } });
    const capabilityPlan = { "inside.history":"cli", "orders.inspect":"cli", "reports.count":"cli" };
    await store.createBusinessUnit({ ...base, id: "worker", name: "Worker", kind: "operator", harnessRuntime: "codex",
      metadata: inside ? { capabilityPlan } : {} });
    if (inside) {
      await mkdir(join(root, "capabilities"));
      await writeFile(join(root, "capabilities", "inside.json"), JSON.stringify({version:1, bindings:[{
        machineId:"producer", operatorId:"worker", businessSystemId, machineRef:snapshot.ref,
        sources:inside.sources.map(source=>({...source,machine:"producer"})),
      }]}), "utf8");
    }
    const profile = { role: "operator" as const, runtime: "codex", model: "fixture", mode: "session" as const };
    if (store instanceof SqliteStore) store.saveHarnessProfile({ ...profile, baseUrl: "", executionMode: "native_host" });
    else await store.saveHarnessProfile({ ...profile, base_url: "", execution_mode: "native_host" });
    const outputs = [{ portId: "proof", phaseKey: "build", artifactKind: "proof", schema: {}, acceptance: { required: true } }];
    await store.updateBusinessSystemMetadata(businessSystemId, { productionArchitecture: {
      systemId: businessSystemId, schemaVersion: "mao.business-architecture/1", revisionId: "v1", systemInputs: [], systemOutputs: outputs,
      units: [{ unitId: "unit", stageKey: "build", systemId: businessSystemId, primaryOperatorId: "worker", primaryMachineId: "producer",
        name: "Build", purpose: "Produce proof", inputs: [], outputs, retryBoundary: "unit", archivePolicy: "retain",
        automation: { preferredMode, replacementMode: "script", replaceable: true, deterministicInput: true } }], conversions: [],
    } });
    const runRound = async (round: number, pauseAfterDelivery = false, completedPrograms = preferredMode === "agent" ? 0 : 1) => {
      const response = await app.fetch(new Request("http://localhost/api/v1/business-systems/" + businessSystemId + "/runs",
        { method: "POST", body: JSON.stringify({ dispatch: true }) }));
      if (response.status !== (asynchronous ? 202 : 201)) throw Error(await response.text());
      const { id } = await response.json() as { id: string };
      const end = Date.now() + 22_000;
      const control = (action: string) => app.fetch(new Request("http://localhost/api/v1/runs/" + id + "/" + action, { method: "POST" }));
      let interrupted = false;
      while (Date.now() < end && !failures.length) {
        const status = (await store.getBusinessRun(id))?.status;
        if (status !== "running" && status !== "queued") break;
        if (pauseAfterDelivery && !interrupted && await store.db.query(`SELECT 1 FROM operator_programs p
          JOIN unit_runs u ON u.id=p.unit_run_id WHERE u.run_id=? AND p.status='waiting'`).get(id)) {
          // Pause the real dispatcher after the product exists but before the delivery gate.
          expect((await control("pause")).status).toBe(200);
          expect((await store.getBusinessRun(id))?.status).toBe("paused");
          expect(await store.listArtifacts(project.id)).toHaveLength(round);
          expect((await control("resume")).status).toBe(200);
          interrupted = true;
        }
        await new Promise(resolve => setTimeout(resolve, 30));
      }
      expect(failures).toEqual([]);
      expect(interrupted).toBe(pauseAfterDelivery);
      const [run] = await store.listUnitRuns(id);
      expect(run).toMatchObject({ unitId: "worker", status: "completed", attempt: 1 });
      const artifacts = await store.listArtifacts(project.id);
      expect(artifacts).toHaveLength(round);
      const artifact = artifacts.find(item => item.producer?.runId === id)!;
      expect(artifact).toMatchObject({ kind: "proof", summary: "Round " + round,
        producer: { machine: "producer", operator: "worker", unitRunId: run.id, attempt: 1 } });
      expect(run.outputs).toEqual(["artifact://" + artifact.id]);
      const events = (await store.eventsAfter(0)).filter(event => event.type === "operator.program.completed"
        && (event.data as { runId: string }).runId === id);
      expect(events).toHaveLength(completedPrograms);
      const diagnosis = await app.fetch(new Request("http://localhost/api/v1/business-systems/" + businessSystemId + "/runs/" + id + "/diagnosis"));
      expect(diagnosis.status).toBe(200);
      expect(await store.db.query("SELECT * FROM human_action_cards").all()).toHaveLength(0);
      expect(await store.db.query("SELECT id FROM authored_machine_calls").all()).toHaveLength(round);
      return { completed: events[0]?.data, diagnosis: await diagnosis.json() };
    };
    return { runRound, store, close };
  } catch (error) {
    await close();
    throw error;
  }
}

async function verifyDelivery(asynchronous: boolean) {
  const launches: Array<{ versionId: string; trial?: boolean }> = [];
  let saved = "";
  const fixture = await deliveryFixture(asynchronous, async ({ call }, root) => {
    const round = launches.length + 1;
    if (round === 1) {
      const result = await call("operator.skill.save", {
        key: "build", summary: "Produce evidence", applicability: "Repeatable builds",
        files: [{ path: "SKILL.md", content: "Run main.ts to produce evidence." }, { path: "main.ts", content: program },
          { path: "verify.ts", content: "export function verify(bytes, value) { if(bytes.length !== 524291 || bytes.at(-1) !== value) throw Error('Bad checkpoint'); }" }],
      });
      saved = result.versionId as string;
      launches.push({ versionId: saved });
    } else {
      const manifest = await Bun.file(join(root, operatorSkillManifest)).json() as { skills: typeof launches };
      const { versionId, trial } = manifest.skills[0];
      launches.push({ versionId, trial });
    }
    const started = await call("operator.script.start", { versionId: launches.at(-1)!.versionId, requestId: "first", input: { round } });
    if (!started.accepted) throw Error("Handoff refused");
  });
  try {
    for (const round of [1, 2, 3]) {
      const interrupted = round === 3;
      const { completed, diagnosis } = await fixture.runRound(round, interrupted);
      expect(launches).toHaveLength(round);
      const executions = interrupted ? 2 : 1;
      expect(completed).toMatchObject({ executions, interventions: 0, versionId: saved });
      expect(diagnosis).toMatchObject({ units: [{ programHistory: [{ agentStarts: 1, executions, interventions: 0,
        versionId: saved, status: "completed", reused: round > 1, trial: round === 2, waitCount: interrupted ? 1 : 0 }] }] });
    }
    expect(launches).toEqual([{ versionId: saved }, { versionId: saved, trial: true }, { versionId: saved, trial: false }]);
    expect(await fixture.store.db.query("SELECT version_id FROM operator_skill_heads WHERE unit_id='worker'").get()).toMatchObject({ version_id: saved });
  } finally {
    await fixture.close();
  }
}

async function bothStores(verify: (asynchronous: boolean) => Promise<void>) {
  const previous = process.env.MAO_CONTAINER_RUNTIME;
  try {
    process.env.MAO_CONTAINER_RUNTIME = "local";
    await verify(false);
    await verify(true);
  } finally {
    if (previous === undefined) delete process.env.MAO_CONTAINER_RUNTIME;
    else process.env.MAO_CONTAINER_RUNTIME = previous;
  }
}

test("one Agent launch hands off to a reusable script and delivers verified Machine products on both stores", { timeout: 150_000 },
  () => bothStores(verifyDelivery));

async function verifyRepair(asynchronous: boolean) {
  const imports = `
    import { join } from "node:path";
    import { pathToFileURL } from "node:url";
    const { request, script } = await import(pathToFileURL(join(process.env.MAO_PLATFORM_CONTRACT_ROOT, "machine.mjs")).href);
    const { task, input, checkpoint } = await script.readInput();
  `;
  const defective = imports + `
    await script.checkpoint({ prepared: input });
    script.finish({ status: "completed" });
  `;
  const repaired = imports + `
    const payload = checkpoint?.prepared ?? input;
    const outcome = await script.deliver({ tool: "build", requestId: "build", input: payload });
    if (outcome.status !== "completed" || (await request("operator.task.get")).outstanding) throw Error("Missing delivery");
    script.finish(outcome);
  `;
  let turns = 0;
  let original = "";
  let replacement = "";
  const fixture = await deliveryFixture(asynchronous, async ({ call, denied }) => {
    if (++turns > 2) throw Error("Unexpected extra intervention");
    const save = async (code: string, guidance = "Build evidence.") => {
      const saved = await call("operator.skill.save", {
        key: "build", summary: "Produce evidence", applicability: "Repeatable builds",
        files: [{ path: "SKILL.md", content: guidance }, { path: "main.ts", content: code }],
      });
      return saved.versionId as string;
    };
    const task = await call("operator.task.get");
    const input = { round: 1 };
    const direct = { machineId: "producer", tool: "build", requestId: "manual", input };
    if (turns === 1) {
      expect(task).toMatchObject({ execution: { nextAction: "prepare_script", deliveryBy: "script" }, receipts: [] });
      await denied("machine.call", direct, "OPERATOR_SCRIPT_REQUIRED");
      original = await save(defective);
      expect(await call("operator.script.start", { versionId: original, requestId: "initial", input })).toMatchObject({ accepted: true });
      return;
    }
    expect(task).toMatchObject({ execution: { nextAction: "repair_script", deliveryBy: "script" }, receipts: [],
      program: { versionId: original, status: "needs_agent", reason: "delivery_incomplete", hasCheckpoint: true } });
    const status = await call("operator.script.status");
    expect(status).toMatchObject({ checkpoint: { prepared: input }, executions: 1, interventions: 1 });
    const source = await call("operator.skill.read", { versionId: original, path: "main.ts" });
    expect(source.content).toBe(defective);
    const required = "OPERATOR_SCRIPT_REPAIR_REQUIRED";
    await denied("machine.call", direct, required);
    await denied("operator.script.resume", {}, required);
    await denied("operator.script.start", { versionId: original, requestId: "restart", input }, required);
    const docsOnly = await save(source.content as string, "Changed instructions without repairing the program.");
    expect(docsOnly).not.toBe(original);
    await denied("operator.script.start", { versionId: docsOnly, requestId: "docs", input }, required);
    replacement = await save(repaired);
    // Only the original checkpoint contains the prepared payload. A fresh start would fail inside the Machine.
    expect(await call("operator.script.start", { versionId: replacement, requestId: "repaired", resumeFrom: status.scriptId }))
      .toMatchObject({ accepted: true });
  });
  try {
    const { completed, diagnosis } = await fixture.runRound(1);
    expect(turns).toBe(2);
    expect(completed).toMatchObject({ executions: 2, interventions: 1, versionId: replacement });
    const used = [original, replacement].sort().map(versionId => ({
      versionId, evidence: { kind: "managed-script", success: versionId === replacement },
    }));
    expect(diagnosis).toMatchObject({ units: [{
      programHistory: [{ attempt: 1, agentStarts: 2, executions: 2, interventions: 1, versionId: replacement, status: "completed" }],
      skillHistory: [{ attempt: 1, used }],
    }] });
  } finally {
    await fixture.close();
  }
}

test("a missing delivery requires changed code and the repaired script delivers once from its checkpoint on both stores",
  { timeout: 60_000 }, () => bothStores(verifyRepair));

test("a program fault after acceptance preserves receipts and refuses both restart and resume",
  { timeout: 60_000 }, () => bothStores(async asynchronous => {
    let turns = 0;
    const fixture = await deliveryFixture(asynchronous, async ({ call, denied }) => {
      if (++turns === 1) {
        const source = `
          import { join } from "node:path";
          import { pathToFileURL } from "node:url";
          const { script } = await import(pathToFileURL(join(process.env.MAO_PLATFORM_CONTRACT_ROOT, "machine.mjs")).href);
          await script.deliver({ tool: "build", input: { round: 1 }, requestId: "build" });
          throw Error("post-delivery error");
        `;
        const { versionId } = await call("operator.skill.save", { key: "one", summary: "One", applicability: "Build",
          files: [{ path: "main.ts", content: source }] });
        await call("operator.script.start", { versionId, requestId: "first" });
        return;
      }
      if (turns > 2) throw Error("Repeated accepted work");
      expect(await call("operator.task.get")).toMatchObject({ execution: { nextAction: "finish" },
        program: { reason: "script_failed" }, receipts: [{ portId: "proof" }] });
      const { versionId } = await call("operator.script.status");
      await denied("operator.script.start", { versionId, requestId: "again" }, "OPERATOR_SCRIPT_ALREADY_DELIVERED");
      await denied("operator.script.resume", {}, "OPERATOR_SCRIPT_ALREADY_DELIVERED");
    });
    try {
      const { diagnosis } = await fixture.runRound(1, false, 0);
      expect(turns).toBe(2);
      expect(diagnosis).toMatchObject({ units: [{ programHistory: [{ status: "needs_agent", reason: "script_failed" }] }] });
    } finally { await fixture.close(); }
  }));

test("an Agent can deliver judgment work but cannot launch a second production after acceptance on either store",
  { timeout: 60_000 }, () => bothStores(async asynchronous => {
    const fixture = await deliveryFixture(asynchronous, async ({ call, denied }) => {
      expect(await call("operator.task.get")).toMatchObject({ execution: { nextAction: "choose", deliveryBy: "operator" } });
      const args = { machineId: "producer", tool: "build", requestId: "judgment", input: { round: 1 } };
      const receipt = await call("machine.call", args);
      expect(await call("machine.call", args)).toMatchObject({ callId: receipt.callId, replayed: true });
      expect(await call("operator.task.get")).toMatchObject({ execution: { nextAction: "finish" }, receipts: [{ portId: "proof" }] });
      const saved = await call("operator.skill.save", { key: "followup", summary: "Follow-up", applicability: "Next run",
        files: [{ path: "main.ts", content: "throw Error('Already delivered')" }] });
      await denied("operator.script.start", { versionId: saved.versionId, requestId: "duplicate" }, "OPERATOR_SCRIPT_ALREADY_DELIVERED");
    }, "agent");
    try { await fixture.runRound(1); } finally { await fixture.close(); }
  }));

test("Operator dispatch exposes Inside services without MCU and preserves the Machine delivery gate on both stores", { timeout: 90_000 }, async () => {
  await bothStores(async asynchronous => {
    const inside = demo();
    const fixture = await deliveryFixture(asynchronous, async ({call, denied}, contract) => {
      const task = await call("operator.task.get");
      expect(task.capabilities).toMatchObject({ native:[], cli:["inside.history","orders.inspect","reports.count"] });
      await denied("capability.call", {id:"inside.inspect",surface:"cli",input:{id:"a"}}, "ACTION_NOT_AVAILABLE");
      await denied("capability.call", {id:"inside.history",surface:"native",input:{id:"a"}}, "ACTION_NOT_AVAILABLE");
      const cli = async (...args:string[]) => {
        const child = Bun.spawn([process.execPath, "--no-env-file", join(contract,"mcp2cli.mjs"), ...args], {
          env: { MAO_OPERATOR_MAILBOX:join(contract,"..") }, stdout:"pipe", stderr:"pipe", timeout:10000,
        });
        const result = await new Response(child.stdout).text();
        if (await child.exited !== 0) throw new Error("Inside client failed: " + result + await new Response(child.stderr).text());
        return JSON.parse(result);
      };
      expect(await cli("inside.history","--id","doc")).toMatchObject({data:{structuredContent:{id:"doc",revision:7}}});
      expect(await cli("orders.inspect","--input",'{"id":"order"}')).toMatchObject({data:{id:"order",state:"open"}});
      expect(await cli("reports.count")).toMatchObject({data:8});
      const after = await call("operator.task.get");
      expect(after.receipts).toEqual([]);
      await call("machine.call", {machineId:"producer", tool:"build", input:{round:1}, requestId:"build"});
    }, "agent", inside);
    try { await fixture.runRound(1); }
    finally { inside.close(); await fixture.close(); }
  });
});
