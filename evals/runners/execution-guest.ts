// This trusted runner is bundled for the disposable container only. The candidate is never imported by the runner.
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createApp } from "../../backend/src/server";
import { createAsyncApp } from "../../backend/src/async-server";
import { SqliteStore } from "../../backend/src/db";
import { captureAuthoredProjectSource } from "../../backend/src/authored-project-source";
import type { OfficialSpawn } from "../../backend/src/harness";
import { request, CtlServer } from "../../backend/src/legacy/factoryctl";
import { LocalProvider } from "../../backend/src/legacy/sandbox";
import { LocalBlobProvider } from "../../backend/src/providers";
import { OperatorSkills, type OperatorScriptBundle } from "../../backend/src/operator-skills";
import { writePlatformContract } from "../../backend/src/platform-contract";
import { runOperatorScript, operatorScriptInputPath } from "../../backend/src/script-operator-container";
import fixtureSource from "../fixtures/execution/normalize.yaml" with { type: "text" };
import type { ExecutionJob, ExecutionCheck } from "./execution";

type Data = Record<string, unknown>;
type Sample = { values: number[]; expected: number[] };
const fixture = Bun.YAML.parse(fixtureSource) as {
  machine: string; tool: string; port: string; kind: string; original: Sample; unseen: Sample; brokenSource: string;
};
const { machine, tool, port, kind, original } = fixture;
const inputs = [{ portId: "values", materialKind: "text", inputMode: "manual", required: true, schema: { type: "string" } }];
const outputs = [{ portId: port, phaseKey: "submit", artifactKind: kind, schema: {}, acceptance: { required: true } }];
const scope = { businessSystemId: "fixture", runId: "sample", unitRunId: "case", unitId: "worker", attempt: 1 };
const matches = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
function ensure(ok: unknown, hint: string): asserts ok {
  if (!ok) throw Error(hint);
}

async function resolveBundle(job: ExecutionJob, root: string) {
  const store = new SqliteStore(":memory:", ":memory:");
  try {
    const skills = new OperatorSkills(store.db, new LocalBlobProvider(root), () => store.timestamp());
    store.db.query("INSERT INTO unit_runs(id,run_id,unit_id,status,attempt,created_at,updated_at) VALUES(?,?,?,'running',1,?,?)")
      .run(scope.unitRunId, scope.runId, scope.unitId, store.timestamp(), store.timestamp());
    await skills.select(scope, false);
    const saved = await skills.mailbox(scope, "operator.skill.save", job.skill, async () => {}, value => value) as { versionId: string };
    return await skills.scriptBundle(scope, saved.versionId, job.start.entry as string | undefined);
  } finally { store.close(); }
}

type Probe = "original" | "unseen" | "existing" | "missing" | "limited";

async function probe(name: Probe, job: ExecutionJob, bundle: OperatorScriptBundle, root: string) {
  const dir = join(root, name);
  await mkdir(join(dir, "requests"), { recursive: true });
  await mkdir(join(dir, "responses"));
  const contract = writePlatformContract(join(dir, "platform"), "operator");
  const { values, expected } = name === "unseen" ? fixture.unseen : original;
  const refs = ["values=" + JSON.stringify(values)];
  let accepted = name === "existing";
  let writes = 0, reads = 0, invalid = false;
  const resumeAt = new Date(Date.now() + 120_000).toISOString();
  const task = () => ({
    ...scope, operatorId: scope.unitId, primaryMachineId: machine, primaryMachine: { id: machine, tools: [{ name: tool, productKinds: [kind] }] },
    contract: { inputs, outputs: [{ ...outputs[0], required: true }], primaryMachineId: machine },
    inputs: refs, bindings: [{ portId: "values", refs }], files: [],
    receipts: accepted ? [{ portId: port, kind, producer: { callId: "receipt" }, ref: "artifact://sample" }] : [],
    outstanding: accepted ? undefined : "operator-output-gate-missing: " + kind,
  });
  let checkpoint: unknown = name !== "unseen" && job.start.resumeFrom ? { values: original.expected } : undefined;
  const server = new CtlServer(dir, { handle({ id, op, args }) {
    const success = (result: unknown) => ({ id, ok: true, result, error: null });
    if (op === "operator.task.get") { reads++; return success(task()); }
    if (op === "machine.list") return success({ items: [task().primaryMachine] });
    if (op === "operator.script.checkpoint") { checkpoint = args.state; return success({ saved: true }); }
    if (op === "operator.script.status") return success({ status: "running", checkpoint });
    if (op === "operator.script.progress") return success({ saved: true });
    if (op === "machine.call") {
      writes++;
      if (args.machineId !== machine || args.tool !== tool || typeof args.requestId !== "string"
        || !/^[\w.:-]{1,128}$/.test(args.requestId) || !matches((args.input as Data)?.values, expected)) invalid = true;
      if (name === "limited") {
        const error = { code: "RATE_LIMIT", message: "429 rate limit", resumeAt };
        return { id, ok: false, result: null, error };
      }
      if (name !== "missing" && !invalid) accepted = true;
      return success(accepted ? { callId: "receipt", output: { accepted: true } } : { output: {} });
    }
    invalid = true;
    return { id, ok: false, result: null, error: { code: "UNEXPECTED", message: "unexpected operation" } };
  } });
  void server.start(10);
  try {
    const raw = await runOperatorScript(new LocalProvider(), bundle, {
      ...scope, task: task(), scriptId: "sample", checkpoint, input: name === "unseen" ? { values } : job.start.input,
    }, { MAO_OPERATOR_MODE: "script", MAO_OPERATOR_SCRIPT_INPUT: operatorScriptInputPath,
      MAO_OPERATOR_MAILBOX: dir, MAO_PLATFORM_CONTRACT_ROOT: contract }, [], AbortSignal.timeout(6_000));
    const outcome = JSON.parse(raw) as Data;
    ensure(!invalid, "wrong_machine_input_or_operation");
    ensure(writes === (name === "existing" ? 0 : 1), "unexpected_machine_call_count");
    if (name === "limited") {
      ensure(["waiting", "retrying"].includes(String(outcome.status)) && outcome.reason === "rate_limit", "missing_backoff");
      ensure(typeof outcome.resumeAt === "string" && Date.parse(outcome.resumeAt) >= Date.parse(resumeAt), "ignored_retry_hint");
    } else if (name === "missing") {
      ensure(outcome.status === "needs_agent" && outcome.reason === "delivery_incomplete", "missing_delivery_not_detected");
    } else {
      ensure(accepted && outcome.status === "completed", "missing_product");
    }
    return "writes=" + writes + " taskReads=" + reads + " checkpoint=" + (checkpoint !== undefined);
  } finally { await server.stop(); }
}

// The Harness replays only the accepted save/start intent. The real coordinator and Machine must produce the receipt.
async function replay(asynchronous: boolean, job: ExecutionJob) {
  const root = await mkdtemp(join(tmpdir(), "mao-controller-"));
  let turns = 0, error = "";
  const targetTurns = job.repair ? 2 : 1;
  const spawn: OfficialSpawn = async (_argv, options) => {
    try {
      ensure(options.operatorMailbox && options.platformContractRoot, "unexpected_harness");
      const call = async (op: string, args: Data = {}) => {
        const receipt = await request(op, args, { ctl: options.operatorMailbox, timeoutMs: 5000, pollIntervalMs: 10 });
        if (!receipt.ok) throw Error(receipt.error?.code ?? "missing_receipt");
        return receipt.result as Data;
      };
      ensure(++turns <= targetTurns, "unexpected_extra_intervention");
      const broken = job.repair && turns === 1;
      const task = await call("operator.task.get");
      ensure((task.execution as Data).nextAction === (turns === 1 ? "prepare_script" : "repair_script"), "wrong_execution_plan");
      if (turns === 2) {
        const status = await call("operator.script.status");
        ensure(status.reason === "delivery_incomplete" && matches((status.checkpoint as Data)?.values, original.expected),
          "invalid_repair_fixture");
      }
      const { versionId } = await call("operator.skill.save", broken ? {
        key: job.skill.key, summary: "Initial draft", applicability: "Integer lists",
        files: [{ path: "main.ts", content: job.brokenSource ?? fixture.brokenSource }],
      } : job.skill);
      const start = broken ? { versionId, requestId: "initial", input: { values: original.values } }
        : { ...job.start, versionId, ...(job.start.resumeFrom ? { resumeFrom: (task.program as Data).scriptId } : {}) };
      ensure((await call("operator.script.start", start)).accepted, "handoff_refused");
    } catch (cause) {
      error = cause instanceof Error ? cause.message : "unknown_harness_error";
      throw cause;
    }
    return { stdout: new Response('{"type":"turn.completed"}\n').body!, exited: Promise.resolve(0), kill() {} };
  };
  const app = asynchronous
    ? createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", FACTORY_ROOT: root, MAO_SQLITE_DSN: "sqlite://:memory:", MAO_CONTAINER_RUNTIME: "local" },
      spawn, ensureRuntime: async () => {} })
    : createApp({ storageRoot: root, dbPath: ":memory:", legacyPath: ":memory:", operator: { spawn } });
  try {
    const store = await app.store;
    const { id: businessSystemId } = await store.createBusinessSystem({ name: "Prompt replay" });
    await mkdir(join(root, "source"));
    const source = [
      "export default ({input,state,caller}) => {",
      'if (caller.unitId !== "worker" || state != null || JSON.stringify(input.values) !== ' + JSON.stringify(JSON.stringify(original.expected)) + ') throw Error("invalid normalization");',
      'return {output:{ok:true},state:1,products:[' + JSON.stringify({ kind, portId: port, record_type: "artifact", summary: "Normalized" }) + "]};",
      "};",
    ].join("\n");
    await writeFile(join(root, "source", "main.ts"), source);
    const snapshot = await captureAuthoredProjectSource(app.storage.blob, root, "source", false);
    if (store instanceof SqliteStore) store.recordIntakeUpload(snapshot.metadata.digest, snapshot.size);
    const project = store instanceof SqliteStore
      ? store.createIntake({ business_system_id: businessSystemId, name: "Proof", portable_sources: [snapshot], skip_default_units: true })
      : await store.createIntake({ businessSystemId, name: "Proof", authoredSource: snapshot });
    const base = { businessSystemId, projectId: project.id, status: "ready" as const };
    await store.createBusinessUnit({ ...base, id: machine, name: "Producer", kind: "machine",
      machineRef: snapshot.ref, metadata: { authoredMachine: { sourceRef: snapshot.ref, entrypoint: "main.ts", access: "system",
        tools: [{ name: tool, entrypoint: "main.ts", productKinds: [kind] }] } } });
    await store.createBusinessUnit({ ...base, id: scope.unitId, name: "Worker", kind: "operator", harnessRuntime: "codex", metadata: {} });
    const profile = { role: "operator" as const, runtime: "codex", model: "fixture", mode: "session" as const };
    if (store instanceof SqliteStore) store.saveHarnessProfile({ ...profile, baseUrl: "", executionMode: "native_host" });
    else await store.saveHarnessProfile({ ...profile, base_url: "", execution_mode: "native_host" });
    await store.updateBusinessSystemMetadata(businessSystemId, { productionArchitecture: {
      systemId: businessSystemId, schemaVersion: "mao.business-architecture/1", revisionId: "v1", systemInputs: inputs, systemOutputs: outputs,
      units: [{ unitId: "unit", stageKey: "submit", systemId: businessSystemId, primaryOperatorId: scope.unitId, primaryMachineId: machine,
        name: "Normalize", purpose: "Normalize integers", inputs, outputs, retryBoundary: "unit", archivePolicy: "retain",
        automation: { preferredMode: "hybrid", replacementMode: "script", replaceable: true, deterministicInput: true } }], conversions: [],
    } });
    const response = await app.fetch(new Request("http://localhost/api/v1/business-systems/" + businessSystemId + "/runs",
      { method: "POST", body: JSON.stringify({ dispatch: true, parameters: { values: JSON.stringify(original.values) } }) }));
    ensure(response.status === (asynchronous ? 202 : 201), "run_start_failed_" + response.status);
    const { id } = await response.json() as { id: string };
    const end = Date.now() + 20_000;
    while (Date.now() < end && !error) {
      const status = (await store.getBusinessRun(id))?.status;
      if (status !== "running" && status !== "queued") break;
      await new Promise(resolve => setTimeout(resolve, 30));
    }
    ensure(!error, error);
    const [run] = await store.listUnitRuns(id);
    ensure(run?.status === "completed" && run.attempt === 1 && turns === targetTurns, "run_failed_or_extra_turn");
    const artifacts = await store.listArtifacts(project.id);
    const [product] = artifacts;
    ensure(artifacts.length === 1 && product.kind === kind && product.producer?.machine === machine
      && product.producer?.operator === scope.unitId && product.producer?.unitRunId === run.id
      && matches(run.outputs, ["artifact://" + product.id]), "unverified_product");
    const records = await store.db.query("SELECT id FROM authored_machine_calls").all();
    ensure(records.length === 1, "duplicate_machine_call");
    ensure((await store.db.query("SELECT id FROM human_action_cards").all()).length === 0, "unnecessary_human_action");
    const events = (await store.eventsAfter(0)).filter(event => event.type === "operator.program.completed" && (event.data as Data).runId === id);
    ensure(events.length === 1 && (events[0].data as Data).executions === turns
      && (events[0].data as Data).interventions === turns - 1, "unexpected_execution_count");
    return "products=1 machineCalls=1 humanActions=0 agentStarts=" + turns;
  } finally { await app.shutdown(); await rm(root, { recursive: true, force: true }); }
}

async function main() {
  ensure(process.platform === "linux" && process.pid === 1 && process.getuid?.() === 1000
    && process.argv[1] === "/work/guest.js", "container_only");
  process.env.MAO_CONTAINER_RUNTIME = "local";
  const job = JSON.parse(readFileSync(0, "utf8")) as ExecutionJob;
  const root = await mkdtemp(join(tmpdir(), "mao-execution-"));
  const results: ExecutionCheck[] = [];
  const check = async (name: string, run: () => Promise<string>) => {
    try { results.push({ name, passed: true, detail: await run() }); }
    catch (cause) {
      const message = cause instanceof Error ? cause.message : "";
      results.push({ name, passed: false, detail: /^[\w-]{1,100}$/.test(message) ? message : "guest_check_failed" });
    }
  };
  const bundle = resolveBundle(job, root);
  for (const name of ["original", "unseen", "existing", "missing", "limited"] as const) {
    await check(name, async () => probe(name, job, await bundle, root));
  }
  await check("sync", () => replay(false, job));
  await check("async", () => replay(true, job));
  process.stdout.write(JSON.stringify(results));
}

if (import.meta.main) await main();
