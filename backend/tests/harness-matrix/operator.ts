import assert from "node:assert/strict";
import { join } from "node:path";
import type { ContainerProvider } from "../../runtime/podman";
import { AsyncOperatorCoordinator } from "../../src/async-coordinators";
import { AsyncBusinessStore } from "../../src/async-db";
import { AuthoredMachineRuntime, asyncAuthoredMachineState } from "../../src/authored-machine";
import { authoredProjectSourceFormat } from "../../src/authored-project-source";
import { harnessProcessCommand, supportsContainerMounts, type OfficialHarnessName } from "../../src/harness";
import { createMaterialFileStage, materialInputRoot } from "../../src/material-files";
import { validateBusinessArchitecture, type BusinessArchitecture, type ProductionUnitContract } from "../../src/production-architecture";
import { prepareProjectSources, projectSourceRoot, type PrepareProjectSources } from "../../src/project-source-mounts";
import { LocalBlobProvider } from "../../src/providers";
import { AsyncProviderStateDatabase } from "../../src/state-database";
import { BunSqliteStateProvider } from "../../src/storage-bun-sql";
import { createZip } from "../../src/zip";
import { mailbox, replay } from "./replay";

const image = "registry.invalid/operator@sha256:" + "a".repeat(64);
const rows = "name,qty\napple,2\n";
const encode = (value: string) => new TextEncoder().encode(value);

function production(systemId: string): BusinessArchitecture {
  const units = ["extract", "report"].map((id, index): ProductionUnitContract => ({
    systemId, unitId: "stage-" + id, stageKey: id, name: id, purpose: "produce-" + id,
    primaryOperatorId: id, primaryMachineId: "machine-" + id,
    inputs: [{ portId: index ? "rows" : "source", materialKind: index ? "rows.csv" : "text", schema: { type: "string" } }],
    outputs: [{ portId: index ? "summary" : "table", artifactKind: index ? "report" : "rows.csv", phaseKey: id,
      schema: {}, acceptance: index ? { required: true } : { requiredFiles: ["rows.csv"] } }],
    retryBoundary: "unit", archivePolicy: "retain",
    automation: { preferredMode: "script", replacementMode: "script", replaceable: true, deterministicInput: true },
  }));
  return { systemId, units, schemaVersion: "mao.business-architecture/1", revisionId: "v1",
    conversions: [{ sourceUnitId: "stage-extract", sourcePortId: "table", targetUnitId: "stage-report",
      targetPortId: "rows", materialKind: "rows.csv" }],
    systemInputs: units[0].inputs, systemOutputs: units[1].outputs };
}

// Only the guest process is simulated. The actual Machine runtime validates the
// source, caller, tool contract, invocation receipt, replay and product registration.
function guest(blob: LocalBlobProvider, executed: string[]): ContainerProvider {
  const unused = (): never => assert.fail("unexpected container operation");
  return {
    name: "offline", buildRunArgv: unused, health: unused, ensureReady: unused, resolveImage: unused,
    prepareInjectVolume: unused, removeVolume: unused, reap: unused,
    async open(spec) {
      assert.equal(spec.network, "none");
      assert(spec.mounts.every(mount => mount.readonly));
      const inputRoot = spec.mounts.find(mount => mount.target === "/mao/machine-input")!.source;
      const { caller, input, tool } = await Bun.file(join(inputRoot, "request.json")).json() as {
        caller: { unitId: string; ownerToken?: string }; input: { source: string }; tool: string;
      };
      assert.equal(tool, "produce");
      assert.equal(caller.ownerToken, undefined);
      assert.equal(input.source, caller.unitId === "extract" ? "source=fruit" : rows);
      return { name: spec.name, async close() {}, async exec(argv, { stdout }) {
        if (argv[0] === "/bin/sh") executed.push(caller.unitId);
        else {
          assert.equal(argv[0], "head");
          const data = encode(rows);
          const digest = await blob.put(data);
          const product = caller.unitId === "extract"
            ? { kind: "rows.csv", summary: "Fruit rows", files: [{ path: "rows.csv", digest, ref: "cas://" + digest, size: data.length }] }
            : { kind: "report", summary: "Two apples" };
          await Bun.write(stdout, JSON.stringify({ output: { kind: product.kind }, products: [product], state: null }));
        }
        return { exitCode: 0, timedOut: false, durationMs: 1 };
      } };
    },
  };
}

type Flow = "production" | "permission" | "resources" | "recovery" | "retry";

async function exercise(runtime: OfficialHarnessName, flow: Flow) {
  const store = await AsyncBusinessStore.open(AsyncProviderStateDatabase.from(new BunSqliteStateProvider({ dsn: "sqlite://:memory:" })));
  const root = process.env.FACTORY_ROOT!;
  const blob = new LocalBlobProvider(join(root, "operator-cas"));
  const prepareSources: PrepareProjectSources = (project, options) => prepareProjectSources(project, async digest => {
    const path = blob.blobPath(digest);
    return { path, size: Bun.file(path).size };
  }, [], { ...options, cloneRepositories: false });
  const executed: string[] = [];
  const authoredMachines = new AuthoredMachineRuntime({
    provider: () => guest(blob, executed), prepareSources, state: asyncAuthoredMachineState(store.db),
  });
  const turns: Array<{
    task: any; listing: any; result: any; duplicate: any; updated: any; source: string; prompt: string;
  }> = [];
  const choices: string[] = [];
  const sim = replay(runtime, async (rpc, ctx) => {
    if (!rpc.method && (rpc.id === 81 || rpc.id === 82)) {
      choices.push(rpc.result.outcome.optionId);
      return true;
    }
    if (rpc.method !== "session/prompt") return;
    const ctl = ctx.options.operatorMailbox;
    assert(ctl);
    assert.equal(ctx.options.containerImage, image);
    const task = await mailbox(ctl, "operator.task.get");
    assert.equal((await store.getUnitRun(task.runId, task.unitRunId))?.status, "running");
    if (flow === "permission") {
      for (const [id, kind] of [[81, "read"], [82, "edit"]] as const) {
        ctx.send({ id, method: "session/request_permission", params: {
          sessionId: ctx.sessionId, toolCall: { kind, toolCallId: kind, rawInput: { path: projectSourceRoot + "/1/main.ts" } },
          options: [{ kind: "allow_always", optionId: "persistent" }, { kind: "allow_once", optionId: "once" },
            { kind: "reject_once", optionId: "deny" }],
        } });
      }
    } else if (flow === "resources") {
      ctx.text(JSON.stringify({ type: "mao.operator_signal", kind: "resource_request", requires_action: true,
        required_resource: "inventory", summary: "Provide inventory data", unitRunId: "wrong-attempt" }) + "\n");
    } else if (flow !== "retry" || ctx.index > 0) {
      const listing = await mailbox(ctl, "machine.list");
      const inputs = ctx.options.materialFiles?.inputs ?? [];
      let source: string;
      if (task.operatorId === "extract") {
        assert.equal(inputs.length, 0);
        source = task.inputs[0];
      } else {
        // Resolve the exact file visible to the guest. A correct host file at the
        // wrong mount index must not satisfy the downstream delivery.
        assert.equal(inputs.length, 1);
        assert.equal(task.files.length, 1);
        const path = task.files[0].containerPath;
        const mount = inputs.find(item => materialInputRoot + "/" + item.index === path);
        assert(mount, "task file was not mounted at its advertised path");
        if (supportsContainerMounts()) {
          const { command } = harnessProcessCommand(ctx.argv, ctx.options);
          assert(command.includes("type=bind,source=" + mount.source + ",target=" + path + ",readonly"));
        }
        source = await Bun.file(mount.source).text();
      }
      const call = { machineId: task.primaryMachineId, requestId: "produce", tool: "produce", input: { source } };
      const result = await mailbox(ctl, "machine.call", call);
      const duplicate = await mailbox(ctl, "machine.call", call);
      const updated = await mailbox(ctl, "operator.task.get");
      turns.push({ task, listing, result, duplicate, updated, source, prompt: rpc.params.prompt[0].text });
    }
    ctx.finish();
    return true;
  });
  const coordinator = new AsyncOperatorCoordinator({
    store, authoredMachines, prepareSources, materialStage: () => createMaterialFileStage(blob),
    acpSpawn: sim.acpSpawn, ensureRuntime: async () => {}, deepSeekCheckpointRoot: root,
    readSecret: async () => assert.fail("unexpected secret lookup"),
  });
  try {
    const system = await store.createBusinessSystem({ name: "Fruit" });
    const archive = await createZip(new Map([["main.ts", encode("// guest output supplied by the static Machine fixture")]]));
    const digest = await blob.put(archive);
    const sourceRef = "cas://" + digest;
    const project = await store.createIntake({ name: "Fruit project", businessSystemId: system.id, authoredSource: {
      kind: "uploaded_file", ref: sourceRef, size: archive.length,
      metadata: { format: authoredProjectSourceFormat, name: "fruit.zip", digest, revisions: [] },
    } });
    const architecture = production(system.id);
    for (const stage of architecture.units) {
      const common = { businessSystemId: system.id, projectId: project.id, status: "ready" as const };
      await store.createBusinessUnit({ ...common, kind: "operator", id: stage.primaryOperatorId, name: stage.name,
        harnessRuntime: runtime, metadata: {} });
      await store.createBusinessUnit({ ...common, kind: "machine", id: stage.primaryMachineId, name: stage.primaryMachineId,
        machineRef: sourceRef, metadata: { authoredMachine: { sourceRef, access: "system", entrypoint: "main.ts", tools: [
          { name: "produce", entrypoint: "main.ts", inputSchema: { type: "object" }, productKinds: [stage.outputs[0].artifactKind] },
        ] } } });
    }
    assert.deepEqual(validateBusinessArchitecture(architecture, await store.listBusinessUnits(system.id)).errors, []);
    await store.updateBusinessSystemMetadata(system.id, { productionArchitecture: architecture });
    await store.saveHarnessProfile({ role: "operator", runtime, model: "fixture", execution_mode: "trusted_container", image, network: "none" });
    const run = await store.createBusinessRun({ businessSystemId: system.id, parameters: { source: "fruit" } });
    if (flow === "recovery") {
      const stale = await store.claimUnitRun(run.id, "extract", "expired");
      assert(stale);
      if (runtime === "deepseek-harness") await store.bindUnitCheckpointEngine(stale.id, "expired", "b".repeat(64));
      if (runtime !== "qwen-code") await store.saveUnitOfficialSession(stale.id, "expired", "original-session");
      assert.deepEqual(await store.recoverStaleUnitRuns("9999-01-01T00:00:00.000Z"), [stale.id]);
      assert(!await store.ownsUnitRunClaim(stale.id, "expired"));
    }
    await coordinator.dispatch(run.id);
    const before = await store.listUnitRuns(run.id);
    const firstStatus = (await store.getBusinessRun(run.id))?.status;
    const firstLaunches = sim.launches.length;
    if (flow === "retry") {
      await store.retryBusinessRun(run.id);
      await coordinator.dispatch(run.id);
    }
    if (flow !== "recovery" || runtime !== "qwen-code") sim.check();
    const units = await store.listUnitRuns(run.id);
    const extract = units.find(unit => unit.unitId === "extract")!;
    const report = units.find(unit => unit.unitId === "report")!;
    const signals = await store.listOperatorSignals(system.id);
    const signal = signals.find(item => item.unitRunId === extract.id && item.source === "harness");
    const action = signal && await store.getActionRequest("action:" + signal.id);
    const inbox = signal && await store.getForemanMessage(String(signal.foremanInboxId));
    const status = (await store.getBusinessRun(run.id))?.status;
    return { run, turns, executed, status, extract, report, before, firstLaunches, firstStatus, signal, action, inbox, choices,
      calls: sim.calls, launches: sim.launches };
  } finally {
    await coordinator.close();
    await store.close();
  }
}

// These six assertions observe the same successful two-stage run. Negative and
// retry cases get fresh stores so a failure cannot supply another case's evidence.
const completed = new Map<OfficialHarnessName, ReturnType<typeof exercise>>();
export async function runOperator(runtime: OfficialHarnessName, scenario: string): Promise<void> {
  const flow = scenario === "permission" || scenario === "resources" || scenario === "retry" || scenario === "recovery"
    ? scenario : "production";
  if (flow === "production" && !completed.has(runtime)) completed.set(runtime, exercise(runtime, flow));
  const result = await (flow === "production" ? completed.get(runtime)! : exercise(runtime, flow));
  const { extract, report, turns, run, status, launches } = result;
  const [first, second] = turns;
  if (scenario === "permission" || scenario === "resources") {
    const { signal, action, inbox, choices } = result;
    assert.equal(launches.length, 1);
    assert.equal(extract.status, "waiting_resources", extract.error);
    assert.equal(extract.error, "waiting-foreman-action");
    assert.deepEqual(extract.outputs, []);
    assert.equal(report.status, "queued");
    assert(signal && action && inbox);
    assert.equal(signal.kind, scenario === "permission" ? "permission_request" : "resource_request");
    assert.equal(signal.requiredResource, scenario === "permission" ? "source-write" : "inventory");
    assert.equal(signal.requiresAction, true);
    assert.equal(action.status, "open");
    assert.equal(action.foremanInboxId, inbox.id);
    assert.equal(action.unitRunId, extract.id);
    assert.equal(inbox.status, "queued");
    if (scenario === "permission") {
      assert.deepEqual(choices, ["once", "deny"]);
      assert.equal((signal.permissionRequest as { sourceWrite: boolean }).sourceWrite, true);
    }
    return;
  }
  if (scenario === "recovery" && runtime === "qwen-code") {
    assert.equal(launches.length, 0);
    assert.equal(extract.status, "failed");
    assert.equal(extract.error, "operator-session-checkpoint-unavailable");
    assert.equal(report.status, "blocked");
    return;
  }
  assert.equal(status, "completed", JSON.stringify([extract.error, report.error]));
  assert.equal(turns.length, 2);
  switch (scenario) {
    case "task":
      assert.equal(first.task.runId, run.id);
      assert.equal(first.task.unitRunId, extract.id);
      assert.equal(first.task.attempt, extract.attempt);
      assert.deepEqual(first.task.inputs, ["source=fruit"]);
      assert.equal(first.task.contract.primaryMachineId, "machine-extract");
      assert(first.prompt.includes("produce-extract") && first.prompt.includes(extract.id));
      return;
    case "materials":
      assert.deepEqual(second.task.inputs, extract.outputs);
      assert.equal(second.task.files.length, 1);
      assert.equal(second.task.files[0].containerPath, materialInputRoot + "/1");
      assert.equal(second.task.files[0].localPath, undefined);
      assert.equal(second.source, rows);
      assert(second.prompt.includes(materialInputRoot + "/1"));
      return;
    case "machines":
      for (const { task, listing } of turns) {
        const primary = listing.items.filter((item: { primary?: boolean }) => item.primary);
        assert.equal(primary.length, 1);
        assert.equal(primary[0].id, "machine-" + task.operatorId);
        assert.equal(primary[0].tools[0].name, "produce");
        assert.equal(task.primaryMachine.id, primary[0].id);
        assert.equal(task.primaryMachine.operation, "machine.call");
      }
      return;
    case "call":
      assert.deepEqual(result.executed, ["extract", "report"]);
      for (const { result, duplicate } of turns) {
        assert.equal(result.replayed, false);
        assert.equal(duplicate.replayed, true);
        assert.equal(duplicate.callId, result.callId);
        assert.deepEqual(duplicate.output, result.output);
      }
      return;
    case "submit":
      for (const { task, result, updated } of turns) {
        assert.match(task.outstanding, /operator-output-gate-missing/);
        assert.equal(updated.outstanding, undefined);
        assert.equal(updated.receipts.length, 1);
        const receipt = updated.receipts[0];
        assert.equal(receipt.producer.callId, result.callId);
        assert.equal(receipt.producer.machine, task.primaryMachineId);
        assert.equal(receipt.producer.unitRunId, task.unitRunId);
        assert.equal(receipt.producer.attempt, task.attempt);
      }
      return;
    case "delivery":
      assert.equal(extract.status, "completed");
      assert.equal(report.status, "completed");
      assert.deepEqual(extract.outputs, [first.updated.receipts[0].ref]);
      assert.deepEqual(report.inputs, extract.outputs);
      assert.deepEqual(report.outputs, [second.updated.receipts[0].ref]);
      assert.equal(second.updated.receipts[0].kind, "report");
      return;
    case "recovery":
      assert.deepEqual(result.calls.slice(0, 3).map(call => call.method), ["initialize", "session/load", "session/prompt"]);
      assert.equal(result.calls[2].params.sessionId, "original-session");
      assert.equal(extract.attempt, 1);
      if (runtime === "deepseek-harness") {
        const checkpoint = launches[0].options.deepSeekOperatorCheckpoint;
        assert(checkpoint?.required);
        assert.equal(checkpoint.engineId, "b".repeat(64));
        assert.equal(checkpoint.unitRunId, extract.id);
        assert.notEqual(checkpoint.claimId, "expired");
      }
      return;
    case "retry": {
      const original = result.before.find(unit => unit.unitId === "extract")!;
      assert.equal(result.firstStatus, "failed");
      assert.equal(result.firstLaunches, 1);
      assert.match(original.error ?? "", /operator-output-gate-missing/);
      assert.equal(result.before.find(unit => unit.unitId === "report")?.error, "predecessor-failed");
      assert.equal(extract.id, original.id);
      assert.equal(extract.attempt, 2);
      assert.equal(first.updated.receipts[0].producer.attempt, 2);
      assert.deepEqual(report.inputs, extract.outputs);
      return;
    }
    default: assert.fail("unknown Operator case " + scenario);
  }
}
