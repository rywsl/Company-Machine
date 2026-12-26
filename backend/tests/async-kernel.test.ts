// @external-acceptance-file
import { expect, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
import { cpSync, mkdtempSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { AsyncBusinessKernel } from "../src/async-kernel";
import { createAsyncApp } from "../src/async-server";
import { AsyncBusinessStore } from "../src/async-db";
import { LocalProvider } from "../src/legacy/sandbox";
import { FakeClock } from "../src/legacy/foundation";
import { AsyncRegistryTriggers } from "../src/legacy/async-registry-triggers";
import { ObjectiveGrantStore } from "../src/objective-grants";
import { compileRunPlan } from "../src/legacy/runplan";
import { LocalBlobProvider } from "../src/providers";
import { AsyncProviderStateDatabase } from "../src/state-database";
import { BunSqliteStateProvider } from "../src/storage-bun-sql";
import type { ContainerProvider, SandboxSpec } from "../runtime/podman";
import { adoptConstitution, initializeConstitutionAuthority, readConstitutionAuthority } from "../src/constitution-authority";
import { validateConstitutionMrl } from "../src/mrl-governance-api";

test("async Registry run admission uses signed constitution while frozen runs keep their rules", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-async-signed-policy-"));
  const database = AsyncProviderStateDatabase.from(new BunSqliteStateProvider({ dsn: "sqlite://:memory:" }));
  const store = await AsyncBusinessStore.open(database);
  const blob = new LocalBlobProvider(join(root, "cas"));
  const kernel = await AsyncBusinessKernel.open({ store, blob, root, provider: new LocalProvider({}) });
  const previousAuthority = process.env.MAO_CONSTITUTION_AUTHORITY_DIR;
  try {
    const registry = join(root, "registry");
    cpSync(resolve("tests/fixtures/registry-m2"), registry, { recursive: true });
    const authority = join(root, "authority");
    const { publicKey, privateKey } = generateKeyPairSync("ed25519", {
      publicKeyEncoding: { type: "spki", format: "pem" }, privateKeyEncoding: { type: "pkcs8", format: "pem" },
    });
    const initial = initializeConstitutionAuthority(authority, publicKey);
    process.env.MAO_CONSTITUTION_AUTHORITY_DIR = authority;
    const source = readConstitutionAuthority(authority).source;
    const system = await store.createBusinessSystem({ name: "Signed policy admission" });
    const configured = { ...system, metadata: { kernel: { registry_root: registry, line: "note-two@1" } } };
    const pinned = await kernel.pin(configured);
    const next = `${source}\ndiag("E-INVARIANT", "test", "Signed policy rejection").\n`;
    adoptConstitution(authority, privateKey, "proposal-block", initial.version, initial.digest, next, validateConstitutionMrl(next).digest);
    await expect(kernel.pin(configured)).rejects.toMatchObject({ code: "REGISTRY_INVALID" });
    expect(await kernel.snapshots.withSnapshot(String(pinned?.epoch), async snapshot => snapshot.result.registry.constitution[0].source)).toBe(source);
  } finally {
    if (previousAuthority === undefined) delete process.env.MAO_CONSTITUTION_AUTHORITY_DIR; else process.env.MAO_CONSTITUTION_AUTHORITY_DIR = previousAuthority;
    await kernel.close();
    await database.close();
    await rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 80 });
  }
});

test("Registry recovery waits for the current host acceptance and skips missed cron intervals",{timeout:30_000},async()=>{
  const root=mkdtempSync(join(tmpdir(),"mao-registry-restore-"));
  const clock=new FakeClock();
  const db=AsyncProviderStateDatabase.from(new BunSqliteStateProvider({dsn:"sqlite://:memory:"}));
  const store=await AsyncBusinessStore.open(db,{clock});
  const kernel=await AsyncBusinessKernel.open({store,root,blob:new LocalBlobProvider(join(root,"cas")),provider:new LocalProvider({})});
  try {
    const snapshot=await kernel.snapshots.capture(resolve("tests/fixtures/registry-m2"));
    const triggers=new AsyncRegistryTriggers(kernel.runs);
    const grants=await ObjectiveGrantStore.open(db,clock);
    await db.exec('CREATE TABLE epoch_pointers(name TEXT PRIMARY KEY, "commit" TEXT NOT NULL)');
    await db.query('INSERT INTO epoch_pointers VALUES(?,?)').run("active",snapshot.epoch);
    await db.exec("CREATE TABLE objective_restore_state(singleton INTEGER PRIMARY KEY,restore_generation INTEGER,accepted_at TEXT,accepted_by TEXT)");
    await db.exec("INSERT INTO objective_restore_state VALUES(1,3,NULL,NULL)");
    const line="Line:note-every@1", scheduler=kernel.scheduler;
    await scheduler.recordCron(line,"before");
    const claim={jobId:"new",station:"Station:count-text@1",owner:"worker",cpu:1,memoryMb:64,gpu:0,pool:"*"};
    await scheduler.enqueue([{id:claim.jobId,epoch:snapshot.epoch,station:claim.station,state:"PENDING"}]);
    clock.advance(150);
    await triggers.tick(snapshot);
    expect(await scheduler.claim(claim)).toBe(false);
    expect(await scheduler.cronDue(line,60_000)).toBe(false);
    expect(await kernel.runs.list()).toEqual([]);
    expect(await db.query("SELECT run_id FROM async_cron_fires WHERE line=?").get(line)).toEqual({run_id:"before"});
    await expect(grants.acceptRestore(2,"human:owner")).rejects.toHaveProperty("code","OBJECTIVE_STATE_INVALID");
    expect(await scheduler.claim(claim)).toBe(false);
    await grants.acceptRestore(3,"human:owner");
    expect(await scheduler.claim(claim)).toBe(true);
    await scheduler.release(claim.jobId,claim.owner,"completed");
    snapshot.docs[line].spec.trigger[0].schedule="every:2m";
    await triggers.tick(snapshot);
    clock.advance(89);
    await triggers.tick(snapshot);
    expect(await kernel.runs.list()).toEqual([]);
    clock.advance(1);
    await triggers.tick(snapshot,{cron:false});
    expect(await kernel.runs.list()).toEqual([]);
    await triggers.tick(snapshot);
    await triggers.tick(snapshot);
    const next=await kernel.runs.list();
    expect(next).toHaveLength(1);
    expect(next[0]).toMatchObject({line,trigger:{on:"cron",schedule:"every:2m"}});
    await db.exec("UPDATE objective_restore_state SET restore_generation=4,accepted_at=NULL,accepted_by=NULL");
    clock.advance(240);
    await kernel.recover();
    expect((await kernel.runs.get(next[0]!.id)).state).toBe("PENDING");
    await grants.acceptRestore(4,"human:owner");
    expect(await scheduler.cronDue(line,120000)).toBe(false);
    expect(await scheduler.cronDue("first",120000)).toBe(false);
    clock.advance(120);
    expect(await scheduler.cronDue(line,120000)).toBe(true);
    expect(await scheduler.cronDue("first",120000)).toBe(true);
  } finally {
    await kernel.close();await store.close();
    await rm(root,{recursive:true,force:true,maxRetries:4});
  }
});

test("two Registry recovery workers can advance the same scheduled Run", { timeout: 15_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-async-kernel-replica-"));
  const dsn = `sqlite://${join(root, "factory.db")}`;
  const store = await AsyncBusinessStore.open(AsyncProviderStateDatabase.from(new BunSqliteStateProvider({ dsn })));
  const blob = new LocalBlobProvider(join(root, "cas"));
  const provider = new LocalProvider({
    "count-text": [Bun.argv[0], resolve("tests/fakes/tools/count_text.ts")],
    "pull-notes": [Bun.argv[0], "-e", 'await Bun.write(Bun.argv.at(-1), "scheduled note\\n")', "--"],
  });
  const kernels = [
    await AsyncBusinessKernel.open({ store, blob, root, provider }),
    await AsyncBusinessKernel.open({ store, blob, root, provider }),
  ];
  const gates = ["RUNNING", "SUCCEEDED"].map((state) => {
    let release!: () => void;
    const ready = new Promise<void>((resolve) => { release = resolve; });
    return { state, release, ready, arrived: 0 };
  });
  try {
    const registry = resolve("tests/fixtures/registry-m2");
    const snapshot = await kernels[0]!.snapshots.capture(registry);
    const run = await kernels[0]!.runs.create(compileRunPlan(snapshot, "note-every@1"), {
      inputs: {}, trigger: { on: "cron", schedule: "every:1m" },
    });
    const waitForReplica = async (id: string, state: string) => {
      const gate = gates.find((item) => item.state === state);
      if (!gate || id !== run.id) return;
      if (++gate.arrived === 2) gate.release();
      await gate.ready;
    };
    for (const { runs } of kernels) {
      const transition = runs.transition.bind(runs);
      runs.transition = async (...args) => {
        await waitForReplica(args[0], args[1]);
        return transition(...args);
      };
      const transitionFrom = runs.transitionFrom.bind(runs);
      runs.transitionFrom = async (...args) => {
        await waitForReplica(args[0], args[2]);
        return transitionFrom(...args);
      };
    }
    await Promise.all(kernels.map((kernel) => kernel.recover()));
    for (let attempt = 0; attempt < 250; attempt++) {
      const state = (await kernels[0]!.runs.get(run.id)).state;
      if (["SUCCEEDED", "FAILED", "CANCELLED"].includes(state)) break;
      await new Promise<void>((resolve) => setTimeout(resolve, 20));
    }
    expect(gates.map(({ arrived }) => arrived)).toEqual([2, 2]);
    expect((await kernels[0]!.runs.get(run.id)).state).toBe("SUCCEEDED");
    const events = await kernels[0]!.runs.events(run.id);
    expect(events.filter(({ kind }) => kind === "run.state").map(({ data }) => data.to)).toEqual(["RUNNING", "SUCCEEDED"]);
    expect(await store.db.query("SELECT id FROM jobs").all()).toHaveLength(1);
  } finally {
    for (const gate of gates) gate.release();
    await Promise.all(kernels.map((kernel) => kernel.close()));
    await store.close();
    await rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 80 });
  }
});

test("resumes a frozen Registry through the async business kernel and publishes file grants", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-async-kernel-"));
  const database = AsyncProviderStateDatabase.from(new BunSqliteStateProvider({ dsn: "sqlite://:memory:" }));
  const store = await AsyncBusinessStore.open(database);
  const blob = new LocalBlobProvider(join(root, "cas"));
  const command = (name: string) => [Bun.argv[0], resolve(`tests/fakes/tools/${name}.ts`)];
  const provider = new LocalProvider({ "count-text": command("count_text"), "upper-text": command("upper_text") });
  let kernel: AsyncBusinessKernel | undefined;
  try {
    const registry = join(root, "registry");
    cpSync(resolve("tests/fixtures/registry-m2"), registry, { recursive: true });
    await Bun.write(join(registry, "lines", "async-fixture.yaml"), `apiVersion: mao/v1
kind: Line
metadata: {name: async-fixture, version: 1}
spec:
  interface:
    inputs: {note: {type: note.text@1, requires: [non_empty]}}
    outputs: {result: {from: upper.note, type: note.text@1}}
  budget: {cap_usd: 5.0}
  steps:
    upper:
      station: upper@1
      in: {note: $inputs.note}
`);
    const system = await store.createBusinessSystem({ name: "Async Registry fixture" });
    const project = await store.createProject({ businessSystemId: system.id, name: "Fixture project" });
    const bytes = new TextEncoder().encode("quiet\n");
    const digest = await blob.put(bytes);
    const material = await store.createArtifact({ projectId: project.id, recordType: "material", kind: "note.text@1.0", ref: "material://async-fixture",
      status: "sealed", files: [{ ref: `cas://${digest}`, path: "note.txt", digest }], metadata: {} });
    await store.registerArtifactFiles(material.id, [{ position: 0, digest, size: bytes.length }]);
    const configured = (await store.updateBusinessSystemMetadata(system.id, { kernel: { registry_root: registry, line: "async-fixture@1", inputs: { note: material.ref } } }))!;
    const unit = await store.createBusinessUnit({ id: "fixture-machine", businessSystemId: system.id, projectId: project.id, kind: "machine", name: "Registry", status: "ready", metadata: {} });
    kernel = await AsyncBusinessKernel.open({ store, blob, root, provider });
    const binding = await kernel.pin(configured);
    expect(binding).toMatchObject({ execution: "legacy", line: "Line:async-fixture@1" });
    expect(await kernel.pin(configured, { runInputs: ["material://manual"] })).toMatchObject({
      execution: "legacy", inputs: { note: "material://manual" },
    });
    await expect(kernel.pin(configured, { runInputs: [material.ref, "material://manual"] })).rejects.toMatchObject({ code: "RUN_INPUT_INVALID" });
    const twoPorts = { ...system, metadata: { kernel: { registry_root: registry, line: "note-two@1" } } };
    await expect(kernel.pin(twoPorts, { runInputs: [material.ref] })).rejects.toMatchObject({ code: "RUN_INPUT_INVALID" });
    await expect(kernel.pin(twoPorts, { ingressRef: material.ref })).rejects.toMatchObject({ code: "RUN_INPUT_INVALID" });
    expect(await kernel.pin(twoPorts, { ingressRef: material.ref, ingressPort: "note" })).toMatchObject({
      execution: "legacy", inputs: { note: material.ref },
    });
    expect(await kernel.pin(twoPorts, { ingressRef: material.ref, inputs: { task: "material://task" } })).toMatchObject({
      execution: "legacy", inputs: { note: material.ref, task: "material://task" },
    });
    await expect(kernel.pin(twoPorts, { ingressRef: material.ref, ingressPort: "missing" })).rejects.toMatchObject({ code: "RUN_INPUT_INVALID" });
    await expect(kernel.pin(twoPorts, { ingressRef: material.ref, ingressPort: "note", inputs: { note: "material://configured" } })).rejects.toMatchObject({ code: "RUN_INPUT_INVALID" });
    const { run } = await store.createBusinessRunResult({ businessSystemId: system.id, metadata: { kernel: binding }, inputs: [material.ref] });
    const claim = (await store.claimUnitRun(run.id, unit.id, "fixture-claim"))!;
    await kernel.close();
    await Bun.write(join(registry, "lines", "async-fixture.yaml"), "invalid after pinning");
    kernel = await AsyncBusinessKernel.open({ store, blob, root, provider });
    const result = await kernel.execute(run.id, claim.id, undefined, claim.sessionId);
    expect(result.outputs).toHaveLength(1);
    expect((await kernel.runs.get(result.legacyRunId)).state).toBe("SUCCEEDED");
    expect(result.artifacts[0]?.fileGrants).toHaveLength(1);
    const output = result.artifacts[0]!.fileGrants![0]!;
    expect(new TextDecoder().decode(await blob.get(output.digest))).toBe("QUIET\n");
    expect((await store.completeUnitRun(claim.id, "completed", result.outputs, undefined, claim.sessionId, result.artifacts))?.status).toBe("completed");
    const projected = (await store.listArtifacts(project.id)).find(({ ref }) => ref === result.outputs[0])!;
    expect(await store.artifactFileGrants([projected.id])).toMatchObject([{ digest: output.digest }]);
  } finally {
    await kernel?.close();
    await store.close();
    await rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 80 });
  }
});

test("cancels pending Registry approval and prevents a retry after an unresolved service submission", { timeout: 15_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-async-kernel-cancel-"));
  const database = AsyncProviderStateDatabase.from(new BunSqliteStateProvider({ dsn: "sqlite://:memory:" }));
  const store = await AsyncBusinessStore.open(database);
  const blob = new LocalBlobProvider(join(root, "cas"));
  const command = (name: string) => [Bun.argv[0], resolve(`tests/fakes/tools/${name}.ts`)];
  const provider = new LocalProvider({ "count-text": command("count_text"), "write-proposal": command("write_proposal") });
  const kernel = await AsyncBusinessKernel.open({ store, blob, root, provider });
  let execution: ReturnType<typeof kernel.execute> | undefined;
  try {
    const registry = join(root, "registry");
    cpSync(resolve("tests/fixtures/registry-m2"), registry, { recursive: true });
    const station = join(registry, "stations", "quote.yaml");
    const quote = await Bun.file(station).text();
    await Bun.write(station, quote.replace(/propose: \{auto_if:.*\}/, "propose: foreman"));
    await Bun.write(join(registry, "lines", "cancel.yaml"), `apiVersion: mao/v1
kind: Line
metadata: {name: cancel, version: 1}
spec:
  interface:
    inputs: {note: {type: note.text@1, requires: [non_empty]}}
    outputs: {result: {from: quote.note, type: note.text@1}}
  budget: {cap_usd: 5.0}
  steps:
    quote: {station: quote@1, in: {note: $inputs.note}}
`);
    const system = await store.createBusinessSystem({ name: "Approval fixture" });
    const project = await store.createProject({ businessSystemId: system.id, name: "Approval project" });
    const bytes = new TextEncoder().encode("quote\n");
    const digest = await blob.put(bytes);
    const material = await store.createArtifact({ projectId: project.id, recordType: "material", kind: "note.text@1.0", ref: "material://quote",
      status: "sealed", files: [{ ref: `cas://${digest}`, path: "note.txt", digest }], metadata: {} });
    await store.registerArtifactFiles(material.id, [{ position: 0, digest, size: bytes.length }]);
    const configured = (await store.updateBusinessSystemMetadata(system.id, { kernel: { registry_root: registry, line: "cancel@1", inputs: { note: material.ref } } }))!;
    const unit = await store.createBusinessUnit({ id: "cancel-machine", businessSystemId: system.id, projectId: project.id, kind: "machine", name: "Registry", status: "ready", metadata: {} });
    const binding = await kernel.pin(configured);
    const { run } = await store.createBusinessRunResult({ businessSystemId: system.id, metadata: { kernel: binding }, inputs: [material.ref] });
    const claim = (await store.claimUnitRun(run.id, unit.id, "cancel-claim"))!;
    execution = kernel.execute(run.id, claim.id, undefined, claim.sessionId);
    void execution.catch(() => undefined);
    let [approval] = await kernel.approvals.list({ status: "pending" });
    for (let attempt = 0; !approval && attempt < 200; attempt++) {
      await new Promise<void>((resolve) => setTimeout(resolve, 20));
      [approval] = await kernel.approvals.list({ status: "pending" });
    }
    expect(approval?.phase).toBe("propose");
    const job = await kernel.jobs.get(approval!.jobId);
    await kernel.jobs.appendEvent(job.id, "service.submit.started", { job: job.id, attempt: job.attempt });
    await store.cancelBusinessRun(run.id);
    await kernel.cancel(run.id);
    await expect(execution).rejects.toThrow();
    expect((await kernel.approvals.get(approval!.id)).status).toBe("denied");
    expect(await kernel.jobs.get(job.id)).toMatchObject({ state: "DEAD", error: { code: "SERVICE_OUTCOME_UNKNOWN" } });
    expect((await kernel.runs.list())[0]?.state).toBe("CANCELLED");
    await expect(kernel.retry(run.id)).rejects.toMatchObject({ code: "SERVICE_OUTCOME_UNKNOWN" });
    expect(await kernel.runs.list()).toHaveLength(1);
  } finally {
    await kernel.close();
    await execution?.catch(() => undefined);
    await store.close();
    await rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 80 });
  }
});

test("async public Run and Ingress execute a Registry station and serve the sealed output bytes", { timeout: 15_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-async-kernel-api-"));
  const command = (name: string) => [Bun.argv[0], resolve(`tests/fakes/tools/${name}.ts`)];
  let readClaims: (() => Promise<unknown[]>) | undefined;
  const recordedClaims: unknown[][] = [];
  let available = false;
  let checks = 0;
  class ObservedProvider extends LocalProvider {
    override async open(spec: SandboxSpec) {
      if (spec.cpus) recordedClaims.push(await readClaims!());
      return super.open(spec);
    }
  }
  const container = new ObservedProvider({ "count-text": command("count_text"), "upper-text": command("upper_text") });
  const runtime: ContainerProvider = new Proxy(container as ContainerProvider, {
    get(target, key) {
      if (key === "ensureReady") return async () => {
        checks++;
        return { ...await target.ensureReady(), available };
      };
      const value = Reflect.get(target, key);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const app = createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", FACTORY_ROOT: root }, runtime });
  try {
    await Bun.write(join(root, "scheduler.json"), JSON.stringify({
      pools: { cpu: 1, memory_mb: 256, gpu: 0 }, wip: [{ station: "upper", max: 1 }], run_cap: 1,
    }));
    const registry = join(root, "registry");
    cpSync(resolve("tests/fixtures/registry-m2"), registry, { recursive: true });
    await Bun.write(join(registry, "lines", "api.yaml"), `apiVersion: mao/v1
kind: Line
metadata: {name: async-api, version: 1}
spec:
  interface:
    inputs: {note: {type: note.text@1, requires: [non_empty]}}
    outputs: {result: {from: upper.note, type: note.text@1}}
  budget: {cap_usd: 5.0}
  steps:
    upper: {station: upper@1, in: {note: $inputs.note}}
`);
    const store = await app.store;
    readClaims = () => store.db.query("SELECT cpu,memory_mb,gpu,pool FROM async_schedule_claims").all();
    const system = await store.createBusinessSystem({ name: "Registry API" });
    const project = await store.createProject({ businessSystemId: system.id, name: "API project" });
    const bytes = new TextEncoder().encode("handoff\n");
    const digest = await app.storage.blob.put(bytes);
    const input = await store.createArtifact({ projectId: project.id, recordType: "material", kind: "note.text@1.0", ref: "material://api-input",
      status: "sealed", files: [{ ref: `cas://${digest}`, path: "note.txt", digest }], metadata: {} });
    await store.registerArtifactFiles(input.id, [{ position: 0, digest, size: bytes.length }]);
    await store.updateBusinessSystemMetadata(system.id, { kernel: { registry_root: registry, line: "async-api@1", inputs: { note: input.ref } } });
    await store.createBusinessUnit({ id: "registry-machine", businessSystemId: system.id, projectId: project.id, kind: "machine", name: "Registry", status: "ready", metadata: {} });
    const outputText = async (runId: string) => {
      for (let attempt = 0; attempt < 300; attempt++) {
        const current = await store.getBusinessRun(runId);
        if (current?.status === "failed" || current?.status === "completed") break;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      expect((await store.getBusinessRun(runId))?.status).toBe("completed");
      const [unit] = await store.listUnitRuns(runId);
      const output = (await store.listArtifacts(project.id)).find(({ ref }) => ref === unit?.outputs[0]);
      expect(output?.status).toBe("sealed");
      const linked=await app.fetch(new Request("http://localhost/api/v1/lineage?direction=upstream&depth=5&resourceId=artifact:"+output!.id));
      expect(linked.status).toBe(200);
      const history=await linked.json() as {edges:{source_id:string;target_id:string;relation:string}[]};
      const receipt=await store.db.query("SELECT release_id,manifest FROM management_releases WHERE run_id=?").get(runId);
      const {registry:binding}=JSON.parse(receipt!.manifest);
      expect(binding).toMatchObject({line:"Line:async-api@1",mode:"execution"});
      expect(history.edges).toContainEqual({source_id:"registry:"+binding.epoch,target_id:"release:"+receipt!.release_id,relation:"registry-execution"});
      expect(history.edges).toContainEqual({source_id:"registry-line:"+binding.line,target_id:"release:"+receipt!.release_id,relation:"recipe"});
      const file = await app.fetch(new Request(`http://localhost/api/v1/projects/${project.id}/artifacts/${output?.id}/files/${output?.files?.[0]?.digest}`));
      expect(file.status).toBe(200);
      return file.text();
    };
    const created = await app.fetch(new Request(`http://localhost/api/v1/business-systems/${system.id}/runs`, { method: "POST", body: "{}" }));
    expect(created.status).toBe(202);
    const run = await created.json() as { id: string };
    for (let attempt = 0; attempt < 100 && checks === 0; attempt++) await new Promise<void>((resolve) => setTimeout(resolve, 20));
    expect(checks).toBeGreaterThan(0);
    expect((await store.getBusinessRun(run.id))?.status).toBe("running");
    expect(recordedClaims).toEqual([]);
    available = true;
    expect(await outputText(run.id)).toBe("HANDOFF\n");

    const source = await store.createBusinessSystem({ name: "Registry upstream" });
    const sourceProject = await store.createProject({ businessSystemId: source.id, name: "Upstream output" });
    const selectedBytes = new TextEncoder().encode("from upstream\n");
    const selectedDigest = await app.storage.blob.put(selectedBytes);
    const selected = await store.createArtifact({ projectId: sourceProject.id, recordType: "artifact", kind: "note.text@1.0", ref: "artifact://registry-upstream",
      status: "sealed", files: [{ ref: `cas://${selectedDigest}`, path: "note.txt", digest: selectedDigest }], metadata: {} });
    await store.registerArtifactFiles(selected.id, [{ position: 0, digest: selectedDigest, size: selectedBytes.length }]);
    await store.mutateFactoryLink({ sourceSystemId: source.id, targetSystemId: system.id }, true);
    const selectedRef = `artifact://${selected.id}`;
    const runRequest = (body: unknown) => app.fetch(new Request(`http://localhost/api/v1/business-systems/${system.id}/runs`, { method: "POST", body: JSON.stringify(body) }));
    const unbound = await runRequest({ upstream_inputs: [selectedRef] });
    expect(unbound.status).toBe(400);
    expect(await unbound.json()).toMatchObject({ code: "BUSINESS_KERNEL_INVALID" });
    expect((await runRequest({ kernel_inputs: { note: selectedRef } })).status).toBe(400);
    const bound = await runRequest({ upstream_inputs: [selectedRef], kernel_inputs: { note: selectedRef } });
    expect(bound.status).toBe(202);
    const boundRun = await bound.json() as { id: string };
    expect(await outputText(boundRun.id)).toBe("FROM UPSTREAM\n");
    const boundUnit = (await store.listUnitRuns(boundRun.id))[0]!;
    expect((await store.listArtifacts(project.id)).find(({ ref }) => ref === boundUnit.outputs[0])?.lineage).toContain(selectedRef);

    await store.updateBusinessSystemMetadata(system.id, { kernel: { registry_root: registry, line: "async-api@1" } });
    await app.storage.secret.put("vault://registry-ingress", "fixture-ingress-secret");
    const route = await app.fetch(new Request(`http://localhost/api/v1/business-systems/${system.id}/ingress`, {
      method: "POST",
      body: JSON.stringify({
        project_id: project.id, route: "registry-input", secret_ref: "vault://registry-ingress",
        target_line: "async-api@1", input_port: "note",
      }),
    }));
    expect(route.status).toBe(201);
    const json = '{ "message": "keep spacing" }\n';
    const ingress = await app.fetch(new Request("http://localhost/api/v1/in/registry-input", {
      method: "POST",
      headers: { authorization: "Bearer fixture-ingress-secret", "content-type": "application/json", "content-length": String(Buffer.byteLength(json)) },
      body: json,
    }));
    expect(ingress.status).toBe(202);
    const accepted = await ingress.json() as { run_id: string };
    expect(await outputText(accepted.run_id)).toBe(json.toUpperCase());
    expect(recordedClaims).toEqual(Array.from({ length: 3 }, () => [{ cpu: 1, memory_mb: 256, gpu: 0, pool: "*" }]));
  } finally {
    await app.shutdown();
    await rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 80 });
  }
});

test("a Registry station resumes when another control plane applies the Foreman action", { timeout: 20_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-async-registry-foreman-"));
  const database = join(root, "shared.db");
  const registry = join(root, "registry");
  const worker = join(root, "worker.ts");
  const command = (name: string) => [Bun.argv[0], resolve(`tests/fakes/tools/${name}.ts`)];
  const runtime = new LocalProvider({ "count-text": command("count_text"), "upper-text": [Bun.argv[0], worker] });
  const env = { MAO_STORAGE_MODE: "local", MAO_SQLITE_DSN: `sqlite://${database}` };
  const stationApp = createAsyncApp({ root: join(root, "station"), env, runtime });
  let foremanApp: ReturnType<typeof createAsyncApp> | undefined;
  try {
    cpSync(resolve("tests/fixtures/registry-m2"), registry, { recursive: true });
    await Bun.write(join(registry, "lines", "signal.yaml"), `apiVersion: mao/v1
kind: Line
metadata: {name: async-signal, version: 1}
spec:
  interface:
    inputs: {note: {type: note.text@1, requires: [non_empty]}}
    outputs: {result: {from: upper.note, type: note.text@1}}
  budget: {cap_usd: 5.0}
  steps:
    upper: {station: upper@1, in: {note: $inputs.note}}
`);
    const factoryctl = pathToFileURL(resolve("backend/src/legacy/factoryctl.ts")).href;
    await Bun.write(worker, `import { main } from ${JSON.stringify(factoryctl)};
const code = await main(["ask", "--summary", "Prepare the account", "--kind", "resource_request", "--json"]);
if (code !== 0) process.exit(code);
const [, , input, output] = Bun.argv;
await Bun.write(output, (await Bun.file(input).text()).toUpperCase());
`);
    const store = await stationApp.store;
    const system = await store.createBusinessSystem({ name: "Registry Foreman recovery" });
    const project = await store.createProject({ businessSystemId: system.id, name: "Fixture" });
    const bytes = new TextEncoder().encode("recover me\n");
    const digest = await stationApp.storage.blob.put(bytes);
    const artifact = await store.createArtifact({
      projectId: project.id, recordType: "material", kind: "note.text@1.0", ref: "material://fixture",
      status: "sealed", files: [{ ref: `cas://${digest}`, path: "note.txt", digest }], metadata: {},
    });
    await store.registerArtifactFiles(artifact.id, [{ position: 0, digest, size: bytes.length }]);
    await store.updateBusinessSystemMetadata(system.id, { kernel: { registry_root: registry, line: "async-signal@1", inputs: { note: artifact.ref } } });
    await store.createBusinessUnit({ id: "registry-machine", businessSystemId: system.id, projectId: project.id, kind: "machine", name: "Registry", status: "ready", metadata: {} });
    const created = await stationApp.fetch(new Request(`http://localhost/api/v1/business-systems/${system.id}/runs`, { method: "POST", body: "{}" }));
    expect(created.status).toBe(202);
    const { id: runId } = await created.json() as { id: string };
    let inboxId: string | undefined;
    for (let attempt = 0; attempt < 200 && !inboxId; attempt++) {
      [inboxId] = await store.listQueuedForemanMessageIds();
      if (!inboxId) await new Promise<void>((resolve) => setTimeout(resolve, 20));
    }
    expect(inboxId).toBeString();
    expect((await store.getBusinessRun(runId))?.status).toBe("running");

    foremanApp = createAsyncApp({ root: join(root, "foreman"), env, runtime });
    const replied = await foremanApp.fetch(new Request(`http://localhost/api/v1/foreman/inbox/${inboxId}/reply`, {
      method: "POST", body: JSON.stringify({ body: "Account prepared" }),
    }));
    expect(replied.status).toBe(200);
    expect((await store.getBusinessRun(runId))?.status).toBe("running");
    await stationApp.recoverQueuedWork();
    for (let attempt = 0; attempt < 200 && (await store.getBusinessRun(runId))?.status === "running"; attempt++) {
      await new Promise<void>((resolve) => setTimeout(resolve, 20));
    }
    expect((await store.getBusinessRun(runId))?.status).toBe("completed");
    const output = (await store.listArtifacts(project.id)).find(({ id }) => id !== artifact.id);
    expect(output?.status).toBe("sealed");
  } finally {
    await Promise.allSettled([stationApp.shutdown(), foremanApp?.shutdown()]);
    await rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 80 });
  }
});

test("selects the governed canary and fires the active Registry triggers once", { timeout: 30_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-async-registry-governed-"));
  const database = AsyncProviderStateDatabase.from(new BunSqliteStateProvider({ dsn: "sqlite://:memory:" }));
  const store = await AsyncBusinessStore.open(database);
  const blob = new LocalBlobProvider(join(root, "cas"));
  const registry = join(root, "registry");
  const git = (...args: string[]) => {
    const runtime = Bun as unknown as { spawnSync(argv: string[], options: object): { exitCode: number; stdout: Uint8Array; stderr: Uint8Array } };
    const result = runtime.spawnSync(["git", "-C", registry, "-c", "user.name=Acceptance", "-c", "user.email=acceptance@example.invalid", "-c", "commit.gpgsign=false", ...args], { stdout: "pipe", stderr: "pipe" });
    if (result.exitCode !== 0) throw new Error(new TextDecoder().decode(result.stderr));
    return new TextDecoder().decode(result.stdout).trim();
  };
  let kernel: AsyncBusinessKernel | undefined;
  try {
    cpSync(resolve("tests/fixtures/registry-m2"), registry, { recursive: true });
    git("init", "--initial-branch=main", "--template=");
    git("add", ".");
    git("commit", "-m", "Activate Registry");
    const active = git("rev-parse", "HEAD");
    await Bun.write(join(registry, "extra.txt"), "candidate support file");
    git("add", ".");
    git("commit", "-m", "Candidate Registry");
    const candidate = git("rev-parse", "HEAD");
    await Bun.write(join(root, "factory.json"), JSON.stringify({ governance: { registry: "registry" } }));
    await database.exec('CREATE TABLE epoch_pointers (name TEXT PRIMARY KEY,"commit" TEXT NOT NULL)');
    await database.query('INSERT INTO epoch_pointers(name,"commit") VALUES (?,?)').run("active", active);
    await database.query('INSERT INTO epoch_pointers(name,"commit") VALUES (?,?)').run("candidate", candidate);
    await database.exec('CREATE TABLE changesets ("commit" TEXT PRIMARY KEY,base_epoch TEXT NOT NULL,state TEXT NOT NULL,document TEXT NOT NULL)');
    await database.query('INSERT INTO changesets("commit",base_epoch,state,document) VALUES (?,?,?,?)')
      .run(candidate, active, "canary", JSON.stringify({ spec: { rollout: { canary: { percent: 100 } } } }));
    const system = await store.createBusinessSystem({ name: "Governed fixture" });
    const configured = (await store.updateBusinessSystemMetadata(system.id, { kernel: { registry_root: registry, line: "note-trigger@1" } }))!;
    kernel = await AsyncBusinessKernel.open({ store, blob, root, provider: new LocalProvider() });
    // A database written by an older governance CLI can have events beyond the counter.
    await database.query("INSERT INTO events(seq,id,at,kind,data) VALUES (?,?,?,?,?)")
      .run(100, "legacy-epoch-event", store.timestamp(), "epoch.pointer", "{}");
    const canaryPin = await kernel.pin(configured, { inputs: { note: "material://canary" } });
    expect(canaryPin).toMatchObject({ epoch: candidate });
    const runInput = { businessSystemId: system.id, metadata: { kernel: canaryPin }, dispatch: false };
    const admitted = await store.createBusinessRunResult({ ...runInput, idempotencyKey: "admitted-canary" });
    expect(admitted.run.metadata.kernel).toMatchObject({ epoch: candidate });
    expect(admitted.run.metadata.kernel).not.toHaveProperty("registry_route");
    const ingress = await store.createIngressRequest({
      routeId: "fixture-ingress", businessSystemId: system.id, projectId: "fixture-project",
      status: "materializing", materialRef: "material://canary", bodySize: 0,
      targetBinding: { route: "fixture", kernel: canaryPin },
    });
    await database.query("UPDATE changesets SET state=?").run("shadow");
    await expect(store.createBusinessRunResult({ ...runInput, idempotencyKey: "stale-canary" })).rejects.toMatchObject({ code: "REGISTRY_ROUTE_CHANGED" });
    expect(await store.createBusinessRunResult({ ...runInput, idempotencyKey: "admitted-canary" })).toEqual({ run: admitted.run, duplicate: true });
    expect(await store.enqueueStagedIngressRequest(ingress.id)).toMatchObject({ created: false, request: { status: "failed", error: "REGISTRY_ROUTE_CHANGED" } });
    expect(await store.listStagedIngressRequestIds()).not.toContain(ingress.id);
    expect(await store.listBusinessRuns(system.id)).toHaveLength(1);
    const activePin = await kernel.pin(configured);
    expect(activePin).toMatchObject({ epoch: active });
    const inbox = (await store.enqueueForemanTalk({ body: "Open the current Registry Run" })).envelope;
    await store.claimForemanMessage(inbox.id, "claimed");
    const request = { id: "start", digest: "fixed" };
    const start = () => store.applyForemanMailboxWrite(inbox.id, "claimed", request, async (scoped) => {
      const pin = await kernel!.pin(configured, { database: scoped.db });
      const result = await scoped.createBusinessRunResult({ ...runInput, metadata: { kernel: pin } }, inbox.id);
      return { id: request.id, ok: true, result: result.run, error: null };
    });
    const fromForeman = await start();
    expect(fromForeman).toMatchObject({ ok: true, result: { trigger: "foreman", metadata: { kernel: { epoch: active } } } });
    await database.query("UPDATE changesets SET state=?").run("canary");
    expect(await start()).toEqual(fromForeman);
    await expect(store.createBusinessRunResult({ ...runInput, metadata: { kernel: activePin } })).rejects.toMatchObject({ code: "REGISTRY_ROUTE_CHANGED" });
    await database.query("UPDATE changesets SET state=?").run("shadow");
    const file = join(registry, "bean.txt");
    await Bun.write(file, "note\n");
    const bean = await kernel.warehouse.add({ type: "note.text@1.0", files: { "note.txt": file } });
    await kernel.warehouse.sealMany([[bean.id, { chars: 5, lines: 1, has_lower: true }]], null, `sha256:${"0".repeat(64)}`);
    await database.query("INSERT INTO bean_labels(bean_id,key,value,set_by,at) VALUES (?,?,?,?,?)").run(bean.id, "line", "note-trigger", "fixture", store.timestamp());
    await kernel.recover();
    await kernel.recover();
    const runs = await kernel.runs.list();
    expect(runs.filter(({ line, epoch, trigger }) => line === "Line:note-trigger@1" && epoch === active && trigger.bean === bean.id)).toHaveLength(1);
    expect(runs.filter(({ line, epoch, trigger }) => line === "Line:note-every@1" && epoch === active && trigger.on === "cron")).toHaveLength(1);
    expect(await database.query<{ seq: number }>("SELECT MIN(seq) AS seq FROM events WHERE run_id IS NOT NULL").get()).toEqual({ seq: 101 });
    const oldAuthority=process.env.MAO_CONSTITUTION_AUTHORITY_DIR;
    try {
      const authority=join(root,"authority");
      const {publicKey}=generateKeyPairSync("ed25519",{publicKeyEncoding:{type:"spki",format:"pem"},privateKeyEncoding:{type:"pkcs8",format:"pem"}});
      initializeConstitutionAuthority(authority,publicKey);
      process.env.MAO_CONSTITUTION_AUTHORITY_DIR=authority;
      const signed=await kernel.pin(configured);
      expect(signed?.epoch).toMatch(/^e-[a-f0-9]{16}$/);
      expect(signed?.registry_route).toMatchObject({selectedCommit:active});
      const admit=(pin:unknown)=>store.createBusinessRunResult({...runInput,metadata:{kernel:pin}});
      const original=(await admit(signed)).run;
      expect(original.metadata.kernel).toMatchObject({epoch:signed?.epoch});
      const receipt=(runId:string)=>database.query("SELECT release_id,manifest FROM management_releases WHERE run_id=?").get(runId);
      const first=(await receipt(original.id))!;
      expect(JSON.parse(first.manifest).registry).toMatchObject({epoch:signed?.epoch,source:{commit:active,channel:"active"}});
      await database.query("UPDATE changesets SET state=?").run("canary");
      const pending=await kernel.pin(configured);
      expect(pending?.registry_route).toMatchObject({selectedCommit:candidate});
      expect(pending?.epoch).not.toBe(signed?.epoch);
      await expect(admit(signed)).rejects.toHaveProperty("code","REGISTRY_ROUTE_CHANGED");
      await expect(admit({...pending,epoch:signed?.epoch})).rejects.toHaveProperty("code","REGISTRY_ROUTE_CHANGED");
      const second=(await admit(pending)).run;
      expect(second.metadata.kernel).toMatchObject({epoch:pending?.epoch});
      const latest=(await receipt(second.id))!;
      expect(latest.release_id).not.toBe(first.release_id);
      expect(await receipt(original.id)).toEqual(first);
      const stored=await database.query("SELECT tree_digest,payload_digest FROM registry_snapshots WHERE epoch=?").get(pending?.epoch);
      expect(JSON.parse(latest.manifest).registry).toEqual({epoch:pending?.epoch,line:pending?.line,mode:"validation",
        treeDigest:stored!.tree_digest,payloadDigest:stored!.payload_digest,source:{commit:candidate,channel:"candidate"}});
      expect(await database.query("SELECT relation FROM management_lineage WHERE source_id=? AND target_id=?")
        .get("registry-commit:"+candidate,"release:"+latest.release_id)).toEqual({relation:"candidate"});
      await database.query("UPDATE async_registry_files SET files='{}' WHERE epoch=?").run(pending?.epoch);
      const count=(await store.listBusinessRuns(system.id)).length;
      await expect(admit(pending)).rejects.toHaveProperty("code","EPOCH_MISMATCH");
      expect(await store.listBusinessRuns(system.id)).toHaveLength(count);
    }finally{
      if(oldAuthority===undefined)delete process.env.MAO_CONSTITUTION_AUTHORITY_DIR;
      else process.env.MAO_CONSTITUTION_AUTHORITY_DIR=oldAuthority;
    }
  } finally {
    await kernel?.close();
    await store.close();
    await rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 80 });
  }
});
