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

async function verifyDelivery(asynchronous: boolean) {
  const root = await mkdtemp(join(tmpdir(), "mao-managed-delivery-"));
  const launches: Array<{ versionId: string; trial?: boolean }> = [];
  const failures: string[] = [];
  let saved = "";
  const spawn: OfficialSpawn = async (_argv, options) => {
    try {
      if (!options.operatorMailbox || !options.platformContractRoot) throw Error("Unexpected harness launch");
      const call = async (op: string, args: Record<string, unknown>) => {
        const reply = await request(op, args, { ctl: options.operatorMailbox, timeoutMs: 5000, pollIntervalMs: 10 });
        if (!reply.ok) throw Error(op + ": " + JSON.stringify(reply.error));
        return reply.result as { versionId: string; accepted: boolean };
      };
      const round = launches.length + 1;
      if (round === 1) {
        const result = await call("operator.skill.save", {
          key: "build", summary: "Produce evidence", applicability: "Repeatable builds",
          files: [{ path: "SKILL.md", content: "Run main.ts to produce evidence." }, { path: "main.ts", content: program },
            { path: "verify.ts", content: "export function verify(bytes, value) { if(bytes.length !== 524291 || bytes.at(-1) !== value) throw Error('Bad checkpoint'); }" }],
        });
        saved = result.versionId;
        launches.push({ versionId: saved });
      } else {
        const manifest = await Bun.file(join(options.platformContractRoot, operatorSkillManifest)).json() as { skills: typeof launches };
        const { versionId, trial } = manifest.skills[0];
        launches.push({ versionId, trial });
      }
      const started = await call("operator.script.start", { versionId: launches.at(-1)!.versionId, requestId: "first", input: { round } });
      if (!started.accepted) throw Error("Handoff refused");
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
    await store.createBusinessUnit({ ...base, id: "worker", name: "Worker", kind: "operator", harnessRuntime: "codex", metadata: {} });
    const profile = { role: "operator" as const, runtime: "codex", model: "fixture", mode: "session" as const };
    if (store instanceof SqliteStore) store.saveHarnessProfile({ ...profile, baseUrl: "", executionMode: "native_host" });
    else await store.saveHarnessProfile({ ...profile, base_url: "", execution_mode: "native_host" });
    const outputs = [{ portId: "proof", phaseKey: "build", artifactKind: "proof", schema: {}, acceptance: { required: true } }];
    await store.updateBusinessSystemMetadata(businessSystemId, { productionArchitecture: {
      systemId: businessSystemId, schemaVersion: "mao.business-architecture/1", revisionId: "v1", systemInputs: [], systemOutputs: outputs,
      units: [{ unitId: "unit", stageKey: "build", systemId: businessSystemId, primaryOperatorId: "worker", primaryMachineId: "producer",
        name: "Build", purpose: "Produce proof", inputs: [], outputs, retryBoundary: "unit", archivePolicy: "retain",
        automation: { preferredMode: "hybrid", replacementMode: "script", replaceable: true, deterministicInput: true } }], conversions: [],
    } });
    for (const round of [1, 2, 3]) {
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
        if (round === 3 && !interrupted && await store.db.query(`SELECT 1 FROM operator_programs p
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
      expect(interrupted).toBe(round === 3);
      const [run] = await store.listUnitRuns(id);
      expect(run).toMatchObject({ unitId: "worker", status: "completed", attempt: 1 });
      expect(launches).toHaveLength(round);
      const artifacts = await store.listArtifacts(project.id);
      expect(artifacts).toHaveLength(round);
      const artifact = artifacts.find(item => item.producer?.runId === id)!;
      expect(artifact).toMatchObject({ kind: "proof", summary: "Round " + round,
        producer: { machine: "producer", operator: "worker", unitRunId: run.id, attempt: 1 } });
      expect(run.outputs).toEqual(["artifact://" + artifact.id]);
      const events = (await store.eventsAfter(0)).filter(event => event.type === "operator.program.completed"
        && (event.data as { runId: string }).runId === id);
      expect(events).toHaveLength(1);
      const executions = interrupted ? 2 : 1;
      expect(events[0].data).toMatchObject({ executions, interventions: 0, versionId: saved });
      const diagnosis = await app.fetch(new Request("http://localhost/api/v1/business-systems/" + businessSystemId + "/runs/" + id + "/diagnosis"));
      expect(diagnosis.status).toBe(200);
      expect(await diagnosis.json()).toMatchObject({ units: [{ programHistory: [{ agentStarts: 1, executions, interventions: 0,
        versionId: saved, status: "completed", reused: round > 1, trial: round === 2, waitCount: interrupted ? 1 : 0 }] }] });
    }
    expect(launches).toEqual([{ versionId: saved }, { versionId: saved, trial: true }, { versionId: saved, trial: false }]);
    expect(await store.db.query("SELECT * FROM human_action_cards").all()).toHaveLength(0);
    expect(await store.db.query("SELECT id FROM authored_machine_calls").all()).toHaveLength(3);
    expect(await store.db.query("SELECT version_id FROM operator_skill_heads WHERE unit_id='worker'").get()).toMatchObject({ version_id: saved });
  } finally {
    await app.shutdown();
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
}

test("one Agent launch hands off to a reusable script and delivers verified Machine products on both stores", { timeout: 150_000 }, async () => {
  const previous = process.env.MAO_CONTAINER_RUNTIME;
  try {
    process.env.MAO_CONTAINER_RUNTIME = "local";
    await verifyDelivery(false);
    await verifyDelivery(true);
  } finally {
    if (previous === undefined) delete process.env.MAO_CONTAINER_RUNTIME;
    else process.env.MAO_CONTAINER_RUNTIME = previous;
  }
});
