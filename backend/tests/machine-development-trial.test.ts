import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ContainerProvider } from "../runtime/podman";
import { AsyncBusinessStore } from "../src/async-db";
import { AuthoredMachineRuntime, asyncAuthoredMachineState, syncAuthoredMachineState } from "../src/authored-machine";
import { captureAuthoredProjectSource } from "../src/authored-project-source";
import { SqliteStore } from "../src/db";
import { MachineDevelopment, privateMachineTrial, type MachineActor } from "../src/machine-development";
import { operatorMachines } from "../src/operator-machines";
import { LocalBlobProvider } from "../src/providers";
import { AsyncProviderStateDatabase } from "../src/state-database";
import { BunSqliteStateProvider } from "../src/storage-bun-sql";

async function trial(mode: "sync" | "async") {
  const root = await mkdtemp(join(tmpdir(), "mao-private-trial-"));
  const sync = mode === "sync" ? new SqliteStore(":memory:", ":memory:") : undefined;
  const asynchronous = sync ? undefined : await AsyncBusinessStore.open(AsyncProviderStateDatabase.from(
    new BunSqliteStateProvider({ dsn: "sqlite://:memory:" })));
  const store = sync ?? asynchronous!;
  const db = store.db;
  const blob = new LocalBlobProvider(join(root, "cas"));
  const workspace = { root, container: false };
  try {
    const system = await store.createBusinessSystem({ name: "Trials" });
    const operator = await store.createBusinessUnit({ id: "dev", businessSystemId: system.id, name: "Developer",
      kind: "operator", status: "ready", metadata: { operator_role: "developer" } });
    const dir = join(root, "published");
    await mkdir(dir);
    await Bun.write(join(dir, "main.ts"), "export default () => ({ output: 1 })");
    await Bun.write(join(dir, "machine.web.json"), JSON.stringify({ internalPort: 3000, entrypoint: "main.ts",
      ownership: { default: "foreman", rules: [{ path: "main.ts", owner: "operator", operators: [operator.id] }] } }));
    const snapshot = await captureAuthoredProjectSource(blob, root, "published", false);
    const project = sync ? sync.createIntake({ name: "Board", business_system_id: system.id, portable_sources: [snapshot] })
      : await asynchronous!.createProject({ businessSystemId: system.id, name: "Board" });
    const metadata = { authoredMachine: { sourceRef: snapshot.ref, entrypoint: "main.ts", access: "system" } };
    const machine = await store.createBusinessUnit({ id: "board", businessSystemId: system.id, projectId: project.id,
      kind: "machine", name: "Board", status: "ready", metadata, machineRef: snapshot.ref });
    const service = new MachineDevelopment({ root, blob, store });
    const args = { systemId: system.id, machineId: machine.id };
    const foreman: MachineActor = { role: "foreman", id: "foreman", businessSystemId: system.id };
    const developer: MachineActor = { role: "operator", id: operator.id, businessSystemId: system.id };
    await service.execute("machine.dev.create", args, foreman);
    await service.execute("machine.dev.invite", { ...args, operatorId: operator.id }, foreman);
    const { commit } = await service.execute("machine.dev.checkout", { ...args, workspaceDir: "draft" }, developer, workspace) as { commit: string };
    await Bun.write(join(root, "draft", "main.ts"), "export default () => ({ output: 2 })");
    const revision = await service.execute("machine.dev.commit", { ...args, workspaceDir: "draft", expectedHead: commit, message: "Test changes" },
      developer, workspace) as { revisionId: string; ownershipDigest: string };
    expect(revision).toMatchObject({ private: true, status: "committed" });
    const record = (await service.get(machine.id))!;
    const binding = privateMachineTrial(record.state, operator.id, revision.revisionId, snapshot.ref);
    expect(binding.tree).toBe(true);
    expect(binding.sourceRef).not.toBe(snapshot.ref);
    expect(() => privateMachineTrial({ ...record.state, privateRevisions: record.state.privateRevisions!.map(row =>
      ({ ...row, ownershipDigest: "sha256:" + "0".repeat(64) })) }, operator.id, revision.revisionId, snapshot.ref)).toThrow();
    expect(() => privateMachineTrial(record.state, "other", revision.revisionId, snapshot.ref)).toThrow();
    expect(() => privateMachineTrial(record.state, operator.id, revision.revisionId, binding.sourceRef)).toThrow();
    const now = store.timestamp();
    await db.query("INSERT INTO business_runs(id,business_system_id,status,trigger,metadata,created_at,updated_at) VALUES (?,?,'running','manual','{}',?,?)")
      .run("run", system.id, now, now);
    await db.query("INSERT INTO unit_runs(id,run_id,unit_id,status,session_id,inputs,outputs,created_at,updated_at) VALUES (?,?,?,'running',?,'[]','[]',?,?)")
      .run("attempt", "run", operator.id, "claim", now, now);
    if (sync) await db.query("INSERT INTO unit_run_owners(unit_run_id,token,pid) VALUES (?,?,1)").run("attempt", "claim");
    await db.query("INSERT INTO authored_machine_state(unit_id,revision,value) VALUES (?,1,?)").run(machine.id, "42");
    const attempt = (await store.getUnitRun("run", "attempt"))!;
    const state = sync ? syncAuthoredMachineState(sync.db) : asyncAuthoredMachineState(asynchronous!.db);
    let executions = 0, products = 0;
    let during: (() => Promise<unknown>) | undefined;
    const provider: ContainerProvider = {
      name: "fixture",
      async open(spec) {
        if (mode === "async") {
          const code = spec.mounts[0].source;
          expect(code).not.toBe(join(root, "draft"));
          expect(await Bun.file(join(code, "main.ts")).text()).toContain("output: 2");
        }
        const input = spec.mounts.find(mount => mount.target.endsWith("-input"))!;
        const { state: prior } = await Bun.file(join(input.source, "request.json")).json() as { state: number | null };
        return { name: spec.name, async close() {}, async exec(argv, { stdout }) {
          if (argv[0] === "head") {
            await Bun.write(stdout, JSON.stringify({ output: { prior }, state: (prior ?? 0) + 1, products: [{ kind: "report" }] }));
          } else {
            executions++;
            await during?.();
          }
          return { exitCode: 0, durationMs: 1, timedOut: false };
        } };
      },
    } as ContainerProvider;
    const runtime = new AuthoredMachineRuntime({ state, provider: () => provider, reviewBlob: mode === "async" ? blob : undefined, prepareSources: async project => {
      expect(project.sources[0].fileRef).toBe(binding.sourceRef);
      return { facts: [], mounts: [{ index: 1, source: join(root, "draft") }], close() {} };
    } });
    const call = operatorMachines(runtime, store, operator, attempt, "claim", () => true, () => {}, { service, workspace },
      () => { products++; })!;
    const invoke = (requestId: string, revisionId = revision.revisionId) => call("machine.call", { machineId: machine.id, requestId, revisionId, input: {} }, requestId);
    await expect(invoke("foreign", "foreign")).rejects.toHaveProperty("code", "MACHINE_REVISION_FORBIDDEN");
    expect(executions).toBe(0);
    const result = await invoke("first");
    expect(result).toMatchObject({ trial: true, output: { prior: null }, revisionId: revision.revisionId,
      ownershipDigest: revision.ownershipDigest, sourceRef: binding.sourceRef, publishedSourceRef: snapshot.ref });
    expect(await invoke("first")).toEqual(result);
    expect(executions).toBe(1);
    expect(await invoke("second")).toMatchObject({ trial: true, output: { prior: 1 } });
    expect(await state.read(machine.id, binding)).toMatchObject({ revision: 2, value: "2" });
    expect(await state.read(machine.id)).toMatchObject({ revision: 1, value: "42" });
    expect(products).toBe(0);
    const save = async (editors: string[]) => db.query("UPDATE machine_development SET state=?,revision=revision+1 WHERE machine_id=?")
      .run(JSON.stringify({ ...record.state, editors }), machine.id);
    during = () => save([]);
    await expect(invoke("revoke")).rejects.toHaveProperty("code", "MACHINE_REVISION_FORBIDDEN");
    expect(executions).toBe(3);
    await expect(invoke("first")).rejects.toHaveProperty("code", "MACHINE_REVISION_FORBIDDEN");
    expect(executions).toBe(3);
    await save([operator.id]);
    during = async () => db.query("UPDATE business_units SET machine_ref=? WHERE id=?").run(binding.sourceRef, machine.id);
    await expect(invoke("republish")).rejects.toHaveProperty("code", "MACHINE_REVISION_STALE");
    expect(executions).toBe(4);
    await db.query("UPDATE business_units SET machine_ref=?,metadata=? WHERE id=?").run(snapshot.ref,
      JSON.stringify({ authoredMachine: { ...metadata.authoredMachine, usesPostgres: true } }), machine.id);
    await expect(invoke("database")).rejects.toHaveProperty("code", "MACHINE_TRIAL_DATABASE_UNAVAILABLE");
    expect(executions).toBe(4);
    expect(await state.read(machine.id, binding)).toMatchObject({ revision: 2, value: "2" });
    expect(await state.read(machine.id)).toMatchObject({ revision: 1, value: "42" });
    expect(products).toBe(0);
  } finally {
    await store.close();
    await rm(root, { recursive: true, force: true });
  }
}

test("private Machine revisions pin the published baseline and isolate trial state and products", { timeout: 60_000 }, async () => {
  await trial("sync");
  await trial("async");
});
