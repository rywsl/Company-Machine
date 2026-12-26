// @external-acceptance-file
import { expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { PodmanProvider, runCommand, type ContainerProvider, type SandboxSpec } from "../runtime/podman";
import { AsyncBusinessStore, openAsyncBusinessStore } from "../src/async-db";
import { AuthoredMachineRuntime, asyncAuthoredMachineState, prepareAuthoredMachinePublication, productReviewCallId, syncAuthoredMachineState } from "../src/authored-machine";
import { purgeAsyncBusinessRows, purgeBusinessRows } from "../src/business-purge";
import { canonicalBytes, digestBytes } from "../src/legacy/foundation";
import { authoredProjectSourceFormat, captureAuthoredProjectSource } from "../src/authored-project-source";
import { exportBusinessBundle, importBusinessBundle } from "../src/business-bundle";
import { SqliteStore } from "../src/db";
import { EventBus } from "../src/event-bus";
import { OperatorCoordinator } from "../src/operator";
import { AsyncProviderStateDatabase, type AsyncStateDatabase, type StateDatabase } from "../src/state-database";
import { BunSqliteStateProvider } from "../src/storage-bun-sql";
import { closeAsyncStorage, createAsyncStorageProviders, type AsyncStorageProviders } from "../src/storage-factory";
import type { BusinessUnit, Project } from "../src/models";
import { prepareProjectSources, type PrepareProjectSources } from "../src/project-source-mounts";
import { operatorMachines } from "../src/operator-machines";
import { OperatorProgram } from "../src/operator-program";
import { OperatorSkills } from "../src/operator-skills";
import { openOperatorMailbox, writePlatformContract, type OperatorMailbox } from "../src/platform-contract";
import { inlineResourceConnection } from "../src/external-resource-types";
import { MachinePostgres, managedMachinePostgresSettings } from "../src/machine-postgres";
import { randomBytes } from "node:crypto";
import { LocalProvider } from "../src/legacy/sandbox";
import { LocalBlobProvider } from "../src/providers";

const now = "2026-01-02T00:00:00.000Z";
const ref = "cas://sha256:" + "a".repeat(64);
const previousRef = "cas://sha256:" + "b".repeat(64);
const project: Project = {
  id: "source-project", businessSystemId: "factory-a", name: "Experience board",
  metadata: {}, secretRequests: [], createdAt: now, updatedAt: now,
  sources: [{
    id: "authored-source", projectId: "source-project", kind: "uploaded_file", fileRef: ref, createdAt: now,
    metadata: { format: authoredProjectSourceFormat, digest: ref.slice(6), revisions: [previousRef] },
  }],
};
const machine: BusinessUnit = {
  id: "shared-board", kind: "machine", projectId: project.id, businessSystemId: "factory-a",
  machineRef: previousRef, name: project.name, status: "ready", createdAt: now, updatedAt: now,
  metadata: { authoredMachine: { sourceRef: previousRef, entrypoint: "entry.ts", access: "factory" } },
};
const caller = (id: string) => ({ unitId: "operator-" + id, runId: "run-" + id,
  unitRunId: "unit-run-" + id, businessSystemId: "factory-" + id, ownerToken: "owner-" + id });

async function seed(db: StateDatabase | AsyncStateDatabase, asyncClaims = false) {
  await db.query("INSERT INTO business_systems(id,name,status,created_at,updated_at) VALUES ('factory-a','A','active',?,?),('factory-b','B','active',?,?)")
    .run(now, now, now, now);
  await db.query(`INSERT INTO business_units(id,business_system_id,project_id,kind,name,machine_ref,status,metadata,created_at,updated_at)
    VALUES (?,?,?,'machine',?,?,'ready',?,?,?)`)
    .run(machine.id, machine.businessSystemId, machine.projectId, machine.name, machine.machineRef, JSON.stringify(machine.metadata), now, now);
  for (const item of [caller("a"), caller("b")]) {
    await db.query("INSERT INTO business_runs(id,business_system_id,status,trigger,created_at,updated_at) VALUES (?,?,'running','manual',?,?)")
      .run(item.runId, item.businessSystemId, now, now);
    await db.query("INSERT INTO unit_runs(id,run_id,unit_id,status,session_id,created_at,updated_at) VALUES (?,?,?,'running',?,?,?)")
      .run(item.unitRunId, item.runId, item.unitId, item.ownerToken, now, now);
    if (!asyncClaims) {
      await db.query("INSERT INTO unit_run_owners(unit_run_id,token,pid) VALUES (?,?,1)").run(item.unitRunId, item.ownerToken);
    }
  }
}

async function sourceDirectory() {
  const path = mkdtempSync(join(tmpdir(), "mao-board-test-"));
  chmodSync(path, 0o755);
  await Bun.write(join(path, "name.ts"), 'export const board: string = "experience";');
  await Bun.write(join(path, "entry.ts"), `
import { board } from "./name";
type Entry = { note: string; by: string };
export default ({ input, state, caller }: { input: { note?: string }; state: Entry[] | null; caller: { unitId: string } }) => {
  if (input.note === "fail") throw new Error("fixture failure");
  const entries = [...(state ?? [])];
  if (input.note) entries.push({ note: input.note, by: caller.unitId });
  return { output: { board, entries }, state: entries };
};
`);
  const prepare: PrepareProjectSources = async (value) => {
    expect(value.sources).toHaveLength(1);
    expect(value.sources[0].fileRef === ref || value.sources[0].fileRef === previousRef).toBe(true);
    return { facts: [], mounts: [{ source: path, index: 1 }], close() {} };
  };
  return { path, prepare, close: () => rmSync(path, { recursive: true, force: true }) };
}

const expected = (entries: Array<{ note: string; by: string }>) => ({ board: "experience", entries });
const note = { note: "lessons from tests", by: "operator-a" };
const invoke = (runtime: AuthoredMachineRuntime, id: string, requestId: string, input: unknown) =>
  runtime.invoke({ machine, project, caller: caller(id), requestId, input });

test("product reviews bind the active owner and attempt and commit one independent receipt atomically", { timeout: 15_000 }, async () => {
  for (const mode of ["sync", "async"]) {
    const files = await sourceDirectory();
    const store = mode === "sync" ? new SqliteStore(":memory:", ":memory:")
      : await AsyncBusinessStore.open(AsyncProviderStateDatabase.from(new BunSqliteStateProvider({ dsn: "sqlite://:memory:" })));
    try {
      const { db } = store;
      await seed(db, mode === "async");
      const state = store instanceof SqliteStore ? syncAuthoredMachineState(store.db) : asyncAuthoredMachineState(store.db);
      await Bun.write(join(files.path, "entry.ts"), `
export default ({ input, state }) => ({
  output: { passed: true, evidence: { checked: 1 } },
  products: input.produce ? [{ kind: "unexpected" }] : [],
  state: (state ?? 0) + 1,
});`);
      const runtime = new AuthoredMachineRuntime({ provider: () => new LocalProvider(), state, prepareSources: files.prepare });
      const owner = { ...caller("a"), attempt: 1 };
      const review = { artifactId: "report", attempt: 1 };
      const request = { machine, project, caller: owner, requestId: "same-request", input: { count: 3 } };
      const register = (attempt: number, artifactId: string, producer = "primary") =>
        db.query("INSERT INTO unit_machine_products(unit_run_id,attempt,artifact_id,producer,reused) VALUES (?,?,?,?,?)")
          .run(owner.unitRunId, attempt, artifactId, JSON.stringify({ machine: producer, attempt: 1 }), Number(attempt > 1));
      const verdicts = () => db.query<{ call_id: string }>("SELECT call_id FROM unit_product_reviews ORDER BY attempt").all();
      await expect(runtime.invoke({ ...request, review })).rejects.toHaveProperty("code", "AUTHORED_MACHINE_REVIEW_FORBIDDEN");
      await register(1, review.artifactId);
      await register(1, "self", machine.id);
      await expect(runtime.invoke({ ...request, review: { ...review, artifactId: "self" } })).rejects.toHaveProperty("code", "AUTHORED_MACHINE_REVIEW_FORBIDDEN");
      for (const patch of [{ ownerToken: undefined }, { ownerToken: "stale" }, { attempt: 2 }]) {
        await expect(runtime.invoke({ ...request, review, caller: { ...owner, ...patch } })).rejects.toHaveProperty("code", "AUTHORED_MACHINE_REVIEW_FORBIDDEN");
      }
      await expect(runtime.invoke({ ...request, review, trial: { revisionId: "trial", owner: owner.unitId,
        sourceRef: ref, publishedSourceRef: previousRef, ownershipDigest: "owner", key: "key" } })).rejects.toHaveProperty("code", "AUTHORED_MACHINE_REVIEW_FORBIDDEN");
      await expect(runtime.invoke({ ...request, review, input: { produce: true } })).rejects.toHaveProperty("code", "AUTHORED_MACHINE_REVIEW_PRODUCTS");
      expect(await state.read(machine.id)).toBeNull();
      const ordinary = await runtime.invokeWithReceipt(request);
      expect(await verdicts()).toEqual([]);
      const digest = digestBytes(canonicalBytes(request.input));
      const expectedId = productReviewCallId(machine.id, previousRef, undefined, owner.unitRunId, 1, review.artifactId, digest);
      expect(expectedId).not.toBe(ordinary.callId);
      expect(expectedId).not.toBe(productReviewCallId(machine.id, previousRef, "check", owner.unitRunId, 1, review.artifactId, digest));
      await db.exec("CREATE TRIGGER reject_review BEFORE INSERT ON unit_product_reviews BEGIN SELECT RAISE(ABORT,'review interrupted'); END");
      await expect(runtime.invoke({ ...request, review })).rejects.toThrow();
      expect(await state.replay(expectedId)).toBeNull();
      expect((await state.read(machine.id))?.revision).toBe(1);
      await db.exec("DROP TRIGGER reject_review");
      const verified = await runtime.invokeWithReceipt({ ...request, review });
      expect(verified.callId).toBe(expectedId);
      expect(await verdicts()).toEqual([{ call_id: expectedId }]);
      const saved = await state.replay(expectedId);
      expect(saved?.digest).toBe(digest);
      expect(JSON.parse(saved!.output)).toMatchObject({ review, attempt: 1, products: [], output: { passed: true, evidence: { checked: 1 } } });
      expect(await runtime.invokeWithReceipt({ ...request, review, requestId: "retry" })).toMatchObject({ replayed: true, callId: verified.callId });
      expect((await state.read(machine.id))?.revision).toBe(2);
      await expect(runtime.invoke({ ...request, review, input: { count: 4 } })).rejects.toHaveProperty("code", "AUTHORED_MACHINE_CALL_CONFLICT");
      await expect(runtime.invoke({ ...request, review, reviewFiles: [{ ref }] })).rejects.toHaveProperty("code", "AUTHORED_MACHINE_CALL_CONFLICT");
      await register(1, "delayed");
      const stale = new AuthoredMachineRuntime({ provider: () => new LocalProvider(), prepareSources: files.prepare, state: {
        ...state, commit: async input => {
          await db.query("UPDATE unit_runs SET attempt=2 WHERE id=?").run(owner.unitRunId);
          return state.commit(input);
        },
      } });
      await expect(stale.invoke({ ...request, review: { ...review, artifactId: "delayed" } })).rejects.toHaveProperty("code", "AUTHORED_MACHINE_REVIEW_FORBIDDEN");
      await expect(runtime.invoke({ ...request, review })).rejects.toHaveProperty("code", "AUTHORED_MACHINE_REVIEW_FORBIDDEN");
      expect(await verdicts()).toHaveLength(1);
      await register(2, review.artifactId);
      const retry = await runtime.invokeWithReceipt({ ...request, caller: { ...owner, attempt: 2 }, review: { ...review, attempt: 2 } });
      expect(retry.callId).not.toBe(verified.callId);
      expect(await verdicts()).toEqual([{ call_id: verified.callId }, { call_id: retry.callId }]);
      if (store instanceof SqliteStore) store.db.transaction(() => purgeBusinessRows(store.db, owner.businessSystemId)).immediate();
      else await store.transaction(tx => purgeAsyncBusinessRows(tx, owner.businessSystemId));
      expect(await verdicts()).toEqual([]);
      expect(await state.replay(verified.callId)).toBeNull();
      expect(await state.replay(retry.callId)).toBeNull();
      expect(await state.replay(ordinary.callId)).toBeTruthy();
    } finally {
      await store.close();
      files.close();
    }
  }
});

test("local review Machines read verified copies without exposing the blob store or trusting input paths", { timeout: 15_000 }, async () => {
  const files = await sourceDirectory();
  const root = mkdtempSync(join(tmpdir(), "mao-review-blob-"));
  const store = new SqliteStore(":memory:", ":memory:");
  const blob = new LocalBlobProvider(root);
  try {
    await seed(store.db);
    await Bun.write(join(files.path, "entry.ts"), `
import { chmodSync, statSync } from "node:fs";
export default async ({ input, reviewFiles }) => {
  const output = [];
  for (const file of reviewFiles ?? []) {
    const bytes = [...new Uint8Array(await Bun.file(file.localPath).arrayBuffer())];
    const writable = Boolean(statSync(file.localPath).mode & 0o222);
    // A native process can change its own permissions. This must only affect its private copy.
    chmodSync(file.localPath, 0o600);
    await Bun.write(file.localPath, "edited copy");
    output.push({ ...file, bytes, writable });
  }
  return { output: { input, files: output } };
};`);
    const options = { provider: () => new LocalProvider(), prepareSources: files.prepare, state: syncAuthoredMachineState(store.db) };
    const runtime = new AuthoredMachineRuntime({ ...options, reviewBlob: blob });
    const bytes = new Uint8Array([0, 255, 17, 13, 10]);
    const digest = await blob.put(bytes);
    const file = { path: "reports/output.bin", ref: "cas://" + digest, digest, size: bytes.byteLength };
    const input = { reviewFiles: [{ localPath: "ignored", ...file }] };
    const request = { machine, project, caller: caller("a"), input };
    expect(await runtime.invoke({ ...request, requestId: "ordinary" })).toEqual({ input, files: [] });
    const result = await runtime.invoke({ ...request, requestId: "review", reviewFiles: [file, { ref: file.ref, path: file.path }] }) as
      { input: unknown; files: Array<{ localPath: string }> };
    expect(result.input).toEqual(input);
    expect(result.files).toHaveLength(2);
    expect(result.files[0].localPath).not.toBe(result.files[1].localPath);
    for (const item of result.files) {
      expect(item).toEqual({ path: file.path, digest, size: bytes.byteLength, localPath: item.localPath, bytes: [...bytes], writable: false });
      expect(item.localPath).not.toBe(blob.blobPath(digest));
      expect(existsSync(item.localPath)).toBe(false);
    }
    expect(await blob.get(digest)).toEqual(bytes);
    const invalid = { ...request, requestId: "invalid", reviewFiles: [file] };
    for (const patch of [{ size: 2 }, { ref: "file:///source" }, { digest: previousRef.slice(6) }]) {
      await expect(runtime.invoke({ ...invalid, reviewFiles: [{ ...file, ...patch }] })).rejects.toHaveProperty("code", "AUTHORED_MACHINE_REVIEW_FILE");
    }
    await expect(new AuthoredMachineRuntime(options).invoke(invalid)).rejects.toHaveProperty("code", "AUTHORED_MACHINE_REVIEW_FILE");
    const corrupt = new AuthoredMachineRuntime({ ...options, reviewBlob: { get: async () => new Uint8Array(bytes.length) } });
    await expect(corrupt.invoke(invalid)).rejects.toHaveProperty("code", "AUTHORED_MACHINE_REVIEW_FILE");
    await expect(runtime.invoke({ ...invalid, reviewFiles: [{ ref: previousRef }] })).rejects.toHaveProperty("code", "AUTHORED_MACHINE_REVIEW_FILE");
  } finally {
    store.close();
    files.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("container review descriptors point only to verified files in the read-only runner mount", async () => {
  const files = await sourceDirectory();
  const root = mkdtempSync(join(tmpdir(), "mao-review-container-"));
  const store = new SqliteStore(":memory:", ":memory:");
  const blob = new LocalBlobProvider(root);
  try {
    await seed(store.db);
    const provider = fixtureProvider();
    const open = provider.open.bind(provider);
    let staged = "";
    const digest = await blob.put(new Uint8Array());
    provider.open = async spec => {
      const mount = spec.mounts.find(item => item.target === "/mao/machine-input")!;
      expect(mount.readonly).toBe(true);
      const request = await Bun.file(join(mount.source, "request.json")).json() as { reviewFiles: unknown };
      expect(request.reviewFiles).toEqual([{ path: "review-1", localPath: "/mao/machine-input/review-1", digest, size: 0 }]);
      expect(JSON.stringify(request)).not.toContain(root);
      staged = join(mount.source, "review-1");
      expect(existsSync(staged)).toBe(true);
      return open(spec);
    };
    const runtime = new AuthoredMachineRuntime({ provider: () => provider, prepareSources: files.prepare,
      state: syncAuthoredMachineState(store.db), reviewBlob: blob });
    await runtime.invoke({ machine, project, caller: caller("a"), requestId: "review", input: {}, reviewFiles: [{ ref: "cas://" + digest }] });
    expect(staged).not.toBe("");
    expect(existsSync(staged)).toBe(false);
  } finally {
    store.close();
    files.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("local Bun Machine runs real tools and terminals with isolated state, stdin and a private environment", { timeout: 15_000 }, async () => {
  const files = await sourceDirectory();
  const store = new SqliteStore(":memory:", ":memory:");
  const provider = new LocalProvider();
  const runtime = new AuthoredMachineRuntime({ provider: () => provider, prepareSources: files.prepare, state: syncAuthoredMachineState(store.db) });
  const terminal = { machine, project, caller: caller("a"), requestId: "terminal", argv: ["bun", "-e", `
    console.log(JSON.stringify({ text:await Bun.stdin.text(), custom:process.env.SAMPLE, secret:process.env.MAO_TEST_MACHINE_SECRET,
      hasEntry:await Bun.file("entry.ts").exists() }));
    await Bun.write("entry.ts", "an attempted overwrite of shared source");
    console.error("native stderr");
  `], env: { SAMPLE: "allowed" }, stdin: new TextEncoder().encode("local input") };
  const previous = process.env.MAO_TEST_MACHINE_SECRET;
  try {
    process.env.MAO_TEST_MACHINE_SECRET = "private";
    await seed(store.db);
    expect(await invoke(runtime, "a", "local", { note: note.note })).toEqual(expected([note]));
    expect(await invoke(runtime, "a", "local", { note: note.note })).toEqual(expected([note]));
    expect(await invoke(runtime, "b", "shared", {})).toEqual(expected([note]));
    const result = await runtime.execTerminal(terminal);
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({ text: "local input", custom: "allowed", hasEntry: true });
    expect(result.stderr.trim()).toBe("native stderr");
    expect(await Bun.file(join(files.path,"entry.ts")).text()).toContain("export default");
    await expect(runtime.execTerminal({ ...terminal, cwd: "../other" })).rejects.toHaveProperty("code", "AUTHORED_MACHINE_INPUT");
    await expect(runtime.execTerminal({ ...terminal, active: () => false })).rejects.toHaveProperty("code", "AUTHORED_MACHINE_CALL_ENDED");
    const timed = await runtime.execTerminal({ ...terminal, stdin: undefined, argv: ["bun", "-e", "await Bun.sleep(10000)"], timeoutMs: 100 });
    expect(timed).toMatchObject({ exitCode: null, timedOut: true });
    await Bun.write(join(files.path,"package.json"), JSON.stringify({dependencies:{sibling:"file:../sibling"}}));
    await expect(runtime.execTerminal(terminal)).rejects.toHaveProperty("code", "MACHINE_DEPENDENCIES_FAILED");
  } finally {
    if (previous === undefined) delete process.env.MAO_TEST_MACHINE_SECRET;
    else process.env.MAO_TEST_MACHINE_SECRET = previous;
    store.close();
    files.close();
  }
});

test("local Bun Machine runs package scripts with Bun even when they name node", { timeout: 30_000 }, async () => {
  const files = await sourceDirectory();
  const store = new SqliteStore(":memory:", ":memory:");
  try {
    const runtime = new AuthoredMachineRuntime({ provider: () => new LocalProvider(), prepareSources: files.prepare, state: syncAuthoredMachineState(store.db) });
    await Bun.write(join(files.path, "package.json"), JSON.stringify({ scripts: { probe: "node probe.js" } }));
    await Bun.write(join(files.path, "probe.js"), "console.log(process.versions.bun)");
    const probe = await runtime.execTerminal({ machine, project, caller: caller("a"), requestId: "probe", argv: ["bun", "run", "probe"] });
    expect(probe.exitCode).toBe(0);
    expect(probe.stdout.trim()).toBe(Bun.version);
  } finally {
    store.close();
    files.close();
  }
});

function fixtureProvider(onFirstExec?: () => Promise<void>): ContainerProvider {
  return {
    name: "fixture",
    async open(spec: SandboxSpec) {
      expect(spec.network).toBe("none");
      expect(spec.mounts.every(({ readonly }) => readonly)).toBe(true);
      const root = spec.mounts.find(({ target }) => target.endsWith("-input"))!.source;
      const { caller, input, state, tool } = JSON.parse(await Bun.file(join(root, "request.json")).text());
      expect(caller.ownerToken).toBeUndefined();
      const entries = [...(state ?? [])];
      return {
        name: spec.name, async close() {},
        async exec(argv, { stdout }) {
          if (argv[0] === "/bin/sh") {
            if (input.note === "fail") return { exitCode: 1, timedOut: false, durationMs: 1 };
            await onFirstExec?.();
          } else {
            if (input.note) entries.push({ note: input.note, by: caller.unitId });
            await Bun.write(stdout, JSON.stringify({ output: expected(entries), products: tool ? [{ record_type: "material", kind: "note", ref: "material://tool-output", summary: "Machine output" }] : [], state: entries }));
          }
          return { exitCode: 0, timedOut: false, durationMs: 1 };
        },
      };
    },
  } as ContainerProvider;
}

test("program files are scoped to one UnitRun and bind ordered verified inputs to Machine calls", { timeout: 30_000 }, async () => {
  for (const mode of ["sync", "async"]) {
    const source = await sourceDirectory();
    const root = mkdtempSync(join(tmpdir(), "mao-program-files-"));
    const store = mode === "sync" ? new SqliteStore(":memory:", ":memory:")
      : await AsyncBusinessStore.open(AsyncProviderStateDatabase.from(new BunSqliteStateProvider({ dsn: "sqlite://:memory:" })));
    try {
      await Bun.write(join(source.path, "entry.ts"), `
        import { statSync } from "node:fs";
        export default async ({ input, programFiles, reviewFiles }) => {
          if (reviewFiles) throw Error("Unexpected reviewer input");
          const files = [];
          for (const file of programFiles ?? []) {
            const bytes = new Uint8Array(await Bun.file(file.localPath).arrayBuffer());
            files.push({ ...file, count: bytes.length, first: bytes[0], writable: Boolean(statSync(file.localPath).mode & 0o222) });
          }
          return { output: { input, files } };
        };`);
      const businessSystemId = (await store.createBusinessSystem({ name: "Work" })).id;
      const project = store instanceof SqliteStore ? store.createIntake({ business_system_id: businessSystemId, name: "Work", skip_default_units: true })
        : await store.createProject({ businessSystemId, name: "Work" });
      const op = await store.createBusinessUnit({ businessSystemId, projectId: project.id, id: "op", name: "Worker",
        kind: "operator", status: "ready", metadata: {} });
      const service = await store.createBusinessUnit({ businessSystemId, projectId: project.id, id: "processor", name: "Read",
        kind: "machine", status: "ready", machineRef: previousRef, metadata: machine.metadata });
      await store.db.query("INSERT INTO project_sources(id,project_id,kind,file_ref,metadata,created_at) VALUES(?,?,?,?,?,?)")
        .run("source", project.id, "uploaded_file", previousRef, JSON.stringify({ format: authoredProjectSourceFormat }), now);
      const run = store instanceof SqliteStore ? store.createBusinessRun(businessSystemId)! : await store.createBusinessRun({ businessSystemId });
      const attempt = (store instanceof SqliteStore
        ? store.claimUnitRun(run.id, op.id, "owner", { token: "owner", scope: "test", pid: process.pid })
        : await store.claimUnitRun(run.id, op.id, "owner"))!;
      const scope = { businessSystemId, runId: run.id, unitRunId: attempt.id, unitId: op.id, attempt: attempt.attempt };
      const blob = new LocalBlobProvider(root);
      const program = new OperatorProgram({ scope, db: store.db, now: () => new Date(), skills: new OperatorSkills(store.db, blob, () => now),
        claim: store instanceof SqliteStore ? { owner: "owner" } : { session: "owner" }, verify: async () => {}, event: () => {}, redact: v => v });
      const state = store instanceof SqliteStore ? syncAuthoredMachineState(store.db) : asyncAuthoredMachineState(store.db);
      const runtime = new AuthoredMachineRuntime({ provider: () => new LocalProvider(), prepareSources: source.prepare, state, reviewBlob: blob });
      const call = program.wrap(operatorMachines(runtime, store, op, attempt, "owner", () => true, () => {}));
      const put = (value: number) => call("operator.script.put", { data: Buffer.from(new Uint8Array(300_000).fill(value)).toString("base64") }, "block") as
        Promise<{ digest: string; size: number }>;
      const a = await put(17);
      const b = await put(42);
      const input = { programFiles: [a] };
      const invoke = (programFiles?: unknown, requestId = "read", extra = {}) =>
        call("machine.call", { machineId: service.id, input, requestId, programFiles, ...extra }, requestId);
      expect(await invoke(undefined, "legacy")).toEqual({ output: { input, files: [] } });
      const result = await invoke([a, b, a]) as { output: { files: Array<{ localPath: string }> } };
      expect(result.output.files).toMatchObject([a,b,a].map((file,i) => ({...file, path: "program-" + (i+1),
        count: 300_000, first: i === 1 ? 42 : 17, writable: false })));
      for (const file of result.output.files) expect(existsSync(file.localPath)).toBe(false);
      expect(await invoke([a,b,a])).toEqual(result);
      await expect(invoke([b,a,a])).rejects.toHaveProperty("code","AUTHORED_MACHINE_CALL_CONFLICT");
      await expect(invoke()).rejects.toHaveProperty("code","AUTHORED_MACHINE_CALL_CONFLICT");
      const foreignDigest = await blob.put(new Uint8Array([9]));
      await store.db.query("INSERT INTO operator_program_files(unit_run_id,digest,size) VALUES(?,?,?)").run("other", foreignDigest, 1);
      for (const invalid of [[], [{digest:foreignDigest,size:1}], [{...a,size:2}], [{...a,path:"../bad"}], Array(65).fill(a)]) {
        await expect(invoke(invalid,"invalid")).rejects.toHaveProperty("code","AUTHORED_MACHINE_PROGRAM_FILE");
      }
      await expect(invoke([a], "trial", { revisionId: "test" })).rejects.toHaveProperty("code","AUTHORED_MACHINE_PROGRAM_FILE");
      await Bun.write(blob.blobPath(a.digest), new Uint8Array(a.size));
      await expect(invoke([a], "corrupt")).rejects.toHaveProperty("code","AUTHORED_MACHINE_PROGRAM_FILE");
    } finally {
      await store.close();
      source.close();
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test("shared production registers only in the caller project and retry reuses the original proof", async () => {
  for (const mode of ["sync", "async"]) {
    const files = await sourceDirectory();
    const store = mode === "sync" ? new SqliteStore(":memory:", ":memory:")
      : await AsyncBusinessStore.open(AsyncProviderStateDatabase.from(new BunSqliteStateProvider({ dsn: "sqlite://:memory:" })));
    try {
      const setup = async (name: string) => {
        const system = await store.createBusinessSystem({ name });
        const project = store instanceof SqliteStore ? store.createIntake({ business_system_id: system.id, name, skip_default_units: true })
          : await store.createProject({ businessSystemId: system.id, name });
        return { businessSystemId: system.id, projectId: project.id };
      };
      const client = await setup("Client");
      const service = await setup("Service");
      const op = await store.createBusinessUnit({ ...client, id: "produce", name: "Produce", kind: "operator", status: "ready", metadata: {} });
      const definition = { sourceRef: previousRef, entrypoint: "entry.ts", access: "factory",
        tools: [{ name: "publish", entrypoint: "entry.ts", productKinds: ["note"] }, { name: "unknown", entrypoint: "entry.ts", effects: ["write"] }] };
      const serviceMachine = await store.createBusinessUnit({ ...service, id: "service", name: "Notes", kind: "machine",
        status: "ready", machineRef: previousRef, metadata: { authoredMachine: definition } });
      await store.db.query("INSERT INTO project_sources(id,project_id,kind,file_ref,metadata,created_at) VALUES(?,?,?,?,?,?)")
        .run("notes-source", service.projectId, "uploaded_file", previousRef, JSON.stringify({ format: authoredProjectSourceFormat }), now);
      const state = store instanceof SqliteStore ? syncAuthoredMachineState(store.db) : asyncAuthoredMachineState(store.db);
      let executions = 0;
      const runtime = new AuthoredMachineRuntime({ state, prepareSources: files.prepare, provider: () => fixtureProvider(async () => { executions++; }) });
      const run = store instanceof SqliteStore ? store.createBusinessRun(client.businessSystemId)!
        : await store.createBusinessRun({ businessSystemId: client.businessSystemId });
      let pending = true;
      const register: string[][] = [];
      const start = async (token: string) => {
        const attempt = (store instanceof SqliteStore
          ? store.claimUnitRun(run.id, op.id, token, { token, scope: "test", pid: process.pid })
          : await store.claimUnitRun(run.id, op.id, token))!;
        const call = operatorMachines(runtime, store, op, attempt, token, () => true, () => {}, undefined, async ({ result, products }) => {
          if (pending) { pending = false; throw new Error("simulated disconnect after Machine commit"); }
          register.push(await store.recordMachineOutputs({ runId: run.id, unitRunId: attempt.id, attempt: attempt.attempt, operatorId: op.id,
            machineId: serviceMachine.id, callId: result.callId, products }));
        })!;
        return { attempt, invoke: (args = {}) => call("machine.call", {
          machineId: serviceMachine.id, tool: "publish", requestId: "stable", input: { note: "test" }, ...args,
        }, token) };
      };
      const first = await start("one");
      await expect(first.invoke({ programFiles: [{digest: previousRef.slice(6), size: 1}] }))
        .rejects.toHaveProperty("code", "AUTHORED_MACHINE_PROGRAM_FILE");
      await expect(first.invoke({ tool: "unknown" })).rejects.toHaveProperty("code", "MACHINE_SHARED_OUTPUT_UNAUTHORIZED");
      expect(executions).toBe(0);
      await expect(first.invoke()).rejects.toHaveProperty("code", "MACHINE_OUTPUT_REGISTRATION_PENDING");
      expect(await store.listArtifacts(client.projectId)).toHaveLength(0);
      expect(await first.invoke()).toMatchObject({ replayed: true, originalAttempt: 1 });
      expect(await store.listArtifacts(service.projectId)).toHaveLength(0);
      await store.completeUnitRun(first.attempt.id, "failed", register[0], "interrupted", "one");
      await store.retryBusinessRun(run.id);
      const next = await start("two");
      expect(next.attempt.attempt).toBe(2);
      expect(await next.invoke()).toMatchObject({ replayed: true, originalAttempt: 1 });
      expect(register[1]).toEqual(register[0]);
      expect(await store.listArtifacts(client.projectId)).toMatchObject([{ producer: {
        attempt: 1, machine: serviceMachine.id, operator: op.id, sourceSystemId: service.businessSystemId, sourceRef: previousRef, tool: "publish",
      } }]);
      expect(await store.db.query("SELECT attempt,reused FROM unit_machine_products ORDER BY attempt").all())
        .toEqual([{ attempt: 1, reused: 0 }, { attempt: 2, reused: 1 }]);
      await expect(next.invoke({ input: { note: "different" } })).rejects.toHaveProperty("code", "AUTHORED_MACHINE_CALL_CONFLICT");
      await store.db.query("UPDATE business_units SET metadata=? WHERE id=?").run(JSON.stringify({ authoredMachine: {
        ...definition, tools: [{ ...definition.tools[0], productKinds: ["changed"] }],
      } }), serviceMachine.id);
      await expect(next.invoke()).rejects.toHaveProperty("code", "AUTHORED_MACHINE_CALL_CONFLICT");
      expect(executions).toBe(1);
    } finally { await store.close(); files.close(); }
  }
});

test("a scheduled projectless Script Operator calls the real Machine mailbox client", async () => {
  const files = await sourceDirectory();
  const store = new SqliteStore(":memory:", ":memory:");
  const coordinator = new OperatorCoordinator({ store, events: new EventBus(store), authoredMachines: new AuthoredMachineRuntime({
    provider: fixtureProvider, prepareSources: files.prepare, state: syncAuthoredMachineState(store.db),
  }) });
  try {
    const system = store.createBusinessSystem({ name: "Board operators" });
    const source = project.sources[0];
    const sourceProject = store.createIntake({ name: project.name, business_system_id: system.id,
      portable_sources: [{ kind: source.kind, ref: source.fileRef, metadata: source.metadata }] });
    const board = store.createBusinessUnit({ ...machine, businessSystemId: system.id, projectId: sourceProject.id,
      metadata: { authoredMachine: { sourceRef: previousRef, entrypoint: "entry.ts", access: "system" } } });
    const script = `
      import { join } from "node:path";
      import { pathToFileURL } from "node:url";
      const { request } = await import(pathToFileURL(join(process.env.MAO_PLATFORM_CONTRACT_ROOT, "machine.mjs")).href);
      const context = JSON.parse(await Bun.file(process.env.MAO_SCRIPT_INPUT_FILE).text());
      if (context.project || process.env.MAO_PROJECT_ID) throw new Error("Unexpected project scope");
      const { items } = await request("machine.list");
      if (items[0]?.id !== ${JSON.stringify(board.id)} || items[0]?.access !== "system") throw new Error("Board missing");
      const { output } = await request("machine.call", { machineId: items[0].id, requestId: context.unit.id, input: { note: context.unit.name } });
      if (!output.entries.some((entry) => entry.note === context.unit.name && entry.by === context.unit.id)) throw new Error("Board write missing");
    `;
    const writer = store.createBusinessUnit({ id: "script-developer", businessSystemId: system.id, kind: "operator", name: "Write an experience", status: "ready",
      metadata: { operator_role: "developer", operator_mode: "script", script: { source: script } } });
    store.updateBusinessSystemMetadata(system.id, { graph: { nodes: [{ id: writer.id, type: "operator" }], edges: [] } });
    const run = store.createBusinessRun(system.id)!;
    const [attempt] = store.listUnitRuns(run.id);
    await coordinator.dispatch(run.id, attempt.id);
    expect(store.getUnitRun(run.id, attempt.id)).toMatchObject({ status: "completed", outputs: [] });
    const calls = store.eventsAfter(0).filter(({ type }) => type.startsWith("operator.machine.call."));
    expect(calls.map(({ type }) => type)).toEqual(["operator.machine.call.started", "operator.machine.call.finished"]);
    expect(calls[1].data).toMatchObject({ machineId: board.id, unitId: writer.id, unitRunId: attempt.id });
  } finally {
    await coordinator.close();
    store.close();
    files.close();
  }
});

test("authored Machine pins an archived source and commits shared state and idempotent replies", async () => {
  const files = await sourceDirectory();
  const store = new SqliteStore(":memory:", ":memory:");
  try {
    await seed(store.db);
    const serviceOnlyRun = store.createBusinessRun(machine.businessSystemId);
    expect(serviceOnlyRun?.status).toBe("failed");
    expect(store.listUnitRuns(serviceOnlyRun!.id)).toEqual([]);
    const settings = { provider: fixtureProvider, prepareSources: files.prepare, state: syncAuthoredMachineState(store.db) };
    const runtime = new AuthoredMachineRuntime(settings);
    await expect(invoke(runtime, "a", "put-1", { note: note.note })).resolves.toEqual(expected([note]));
    await expect(invoke(runtime, "a", "put-1", { note: note.note })).resolves.toEqual(expected([note]));
    await expect(invoke(runtime, "a", "put-1", { note: "wrong" })).rejects.toHaveProperty("code", "AUTHORED_MACHINE_CALL_CONFLICT");
    await expect(invoke(runtime, "a", "fail", { note: "fail" })).rejects.toHaveProperty("code", "AUTHORED_MACHINE_FAILED");
    const restarted = new AuthoredMachineRuntime(settings);
    await expect(invoke(restarted, "b", "read-1", {})).resolves.toEqual(expected([note]));
    const published = await prepareAuthoredMachinePublication(project, {
      projectId: project.id, sourceId: "authored-source", entrypoint: "entry.ts", name: machine.name, unitId: machine.id,
    }, machine, files.prepare);
    expect(published).toEqual({ sourceRef: ref, entrypoint: "entry.ts", access: "factory" });
  } finally {
    store.close();
    files.close();
  }
});

test("authored Machine tools return product drafts through the receipt while the public invoke hides them", async () => {
  const files = await sourceDirectory();
  const store = new SqliteStore(":memory:", ":memory:");
  try {
    await seed(store.db);
    const toolMachine = { ...machine, metadata: { authoredMachine: { ...machine.metadata.authoredMachine as Record<string, unknown>, tools: [{ name: "write", entrypoint: "entry.ts" }] } } };
    const runtime = new AuthoredMachineRuntime({ provider: fixtureProvider, prepareSources: files.prepare, state: syncAuthoredMachineState(store.db) });
    const result = await runtime.invokeWithReceipt({ machine: toolMachine, project, caller: caller("a"), requestId: "tool-1", tool: "write", input: { note: "tool" } });
    expect(result).toMatchObject({ tool: "write", products: [{ kind: "note", record_type: "material" }] });
    await expect(runtime.invoke({ machine: toolMachine, project, caller: caller("a"), requestId: "tool-1", tool: "write", input: { note: "tool" } })).resolves.toEqual(expected([{ note: "tool", by: "operator-a" }]));
    await expect(runtime.invoke({ machine: toolMachine, project, caller: caller("a"), requestId: "tool-1", tool: "other", input: {} })).rejects.toHaveProperty("code", "AUTHORED_MACHINE_TOOL");
    await expect(runtime.invoke({ machine: toolMachine, project, caller: caller("a"), requestId: "file", tool: "entry.ts", input: {} }))
      .rejects.toMatchObject({ code: "AUTHORED_MACHINE_TOOL", message: expect.stringContaining("tools[].name") });
    const unnamed = { machine, project, caller: caller("a"), requestId: "unnamed", input: {} };
    await expect(runtime.invoke({ ...unnamed, tool: "entry.ts" }))
      .rejects.toMatchObject({ code: "AUTHORED_MACHINE_TOOL", message: expect.stringContaining("省略 tool") });
    await expect(runtime.invoke(unnamed)).resolves.toEqual(expected([{ note: "tool", by: "operator-a" }]));
  } finally {
    store.close();
    files.close();
  }
});

test("declared Machine writes survive lost replies and aliases cannot replay them on either store",async()=>{
  for (const mode of ["sync","async"]) {
    const files=await sourceDirectory();
    const store=mode==="sync"?new SqliteStore(":memory:",":memory:"):
      await AsyncBusinessStore.open(AsyncProviderStateDatabase.from(new BunSqliteStateProvider({dsn:"sqlite://:memory:"})));
    const definition={...machine.metadata.authoredMachine as object,tools:[
      {name:"export",entrypoint:"entry.ts",effects:["write"]},
      {name:"download",entrypoint:"entry.ts",effects:["export"]},
    ]};
    const request={machine:{...machine,metadata:{authoredMachine:definition}},project,caller:caller("a"),
      requestId:"order-42",tool:"export",input:{note:"orders"}};
    let calls=0;
    const runtime=()=>new AuthoredMachineRuntime({
      provider:()=>fixtureProvider(async()=>{if(++calls===1)throw new Error("lost reply");}),
      prepareSources:files.prepare,
      state:store instanceof SqliteStore?syncAuthoredMachineState(store.db):asyncAuthoredMachineState(store.db),
    });
    try {
      await seed(store.db,mode==="async");
      await expect(runtime().invoke(request)).rejects.toHaveProperty("code","AUTHORED_MACHINE_OUTCOME_UNKNOWN");
      await expect(runtime().invoke({...request,caller:{...request.caller,attempt:2}})).rejects.toHaveProperty("code","AUTHORED_MACHINE_OUTCOME_UNKNOWN");
      for(const change of [{input:{note:"changed"}},{tool:"download"},{tool:undefined},
        {machine:{...machine,metadata:{authoredMachine:{...definition,tools:[{...definition.tools[0],effects:["read"]}]}}}}]) {
        await expect(runtime().invoke({...request,...change})).rejects.toHaveProperty("code","AUTHORED_MACHINE_CALL_CONFLICT");
      }
      expect(calls).toBe(1);
      const next={...request,requestId:"order-43"};
      await runtime().invoke(next);
      expect(await runtime().invokeWithReceipt(next)).toMatchObject({replayed:true});
      expect(calls).toBe(2);
    } finally {await store.close();files.close();}
  }
});

test("a database call with uncertain output does not execute the same input again", async () => {
  const files = await sourceDirectory();
  const store = new SqliteStore(":memory:", ":memory:");
  const pgMachine = { ...machine, metadata: { authoredMachine: { ...machine.metadata.authoredMachine as object, usesPostgres: true } } };
  const database = { mode: "managed", resourceId: "orders" } as const;
  let runs = 0;
  let granted = true;
  const service = { connect: async () => ({ env: { DATABASE_URL: "postgres://fixture" }, close: async () => {} }) } as unknown as MachinePostgres;
  const runtime = new AuthoredMachineRuntime({
    provider: () => ({ ...fixtureProvider(async () => { runs++; throw new Error("connection lost after write"); }), supportsTcpForward: () => true }),
    state: syncAuthoredMachineState(store.db), prepareSources: files.prepare,
    postgres: { service, grant: () => granted ? database : undefined },
  });
  try {
    await seed(store.db);
    const invokePg = (input: unknown, requestId = "write") => runtime.invoke({ machine: pgMachine, project, caller: caller("a"), input, requestId });
    await expect(invokePg({})).rejects.toHaveProperty("code", "AUTHORED_MACHINE_DATABASE_OUTCOME_UNKNOWN");
    await expect(invokePg({})).rejects.toHaveProperty("code", "AUTHORED_MACHINE_DATABASE_OUTCOME_UNKNOWN");
    await expect(invokePg({ different: true })).rejects.toHaveProperty("code", "AUTHORED_MACHINE_CALL_CONFLICT");
    granted = false;
    await expect(invokePg({}, "after-revoke")).rejects.toHaveProperty("code", "MACHINE_POSTGRES_UNAVAILABLE");
    expect(runs).toBe(1);
  } finally { store.close(); files.close(); }
});

if (process.env.MAO_TEST_MACHINE_POSTGRES_DSN && process.env.MAO_TEST_MACHINE_POSTGRES_PODMAN === "1") {
  test("a real authored Podman Machine writes PostgreSQL through its approved loopback port", { timeout: 120_000 }, async () => {
    const files = await sourceDirectory();
    const store = new SqliteStore(":memory:", ":memory:");
    const pgMachine = { ...machine, metadata: { authoredMachine: { ...machine.metadata.authoredMachine as object, usesPostgres: true } } };
    const grant = { mode: "managed", resourceId: "experience" } as const;
    const scope = { businessSystemId: machine.businessSystemId, machineId: machine.id };
    const dsn = process.env.MAO_TEST_MACHINE_POSTGRES_DSN!;
    const env = { ...process.env, MAO_MACHINE_POSTGRES_ADMIN_DSN: dsn, MAO_MACHINE_POSTGRES_KEY: randomBytes(32).toString("base64") };
    const service = new MachinePostgres({ root: files.path, env, store });
    const provider = new PodmanProvider({ dockerhubMirror: process.env.MAO_TEST_DOCKERHUB_MIRROR });
    const runtime = new AuthoredMachineRuntime({ provider: () => provider, state: syncAuthoredMachineState(store.db), prepareSources: files.prepare,
      postgres: { service, grant: () => grant } });
    const target = await managedMachinePostgresSettings({ root: files.path, env }, scope.businessSystemId, grant.resourceId);
    const targetUrl = new URL(inlineResourceConnection(target!)!.dsn);
    const admin = new Bun.SQL(dsn, { max: 1 });
    try {
      await Bun.write(join(files.path, "entry.ts"), `export default async ({ input }) => {
        const database = new Bun.SQL(process.env.DATABASE_URL, { max: 1 });
        try {
          await database.unsafe("CREATE TABLE IF NOT EXISTS calls (id int GENERATED ALWAYS AS IDENTITY)");
          await database.unsafe("INSERT INTO calls DEFAULT VALUES");
          if (input.fail) throw Error("after external commit");
          const [{total}] = await database.unsafe("SELECT count(*)::int AS total FROM calls");
          return { output: { total } };
        } finally { await database.close(); }
      };`);
      await seed(store.db);
      const invokePg = (requestId: string, input: object) => runtime.invoke({ machine: pgMachine, project, caller: caller("a"), requestId, input });
      expect(await invokePg("first", {})).toEqual({ total: 1 });
      expect(await invokePg("first", {})).toEqual({ total: 1 });
      await expect(invokePg("undetermined", { fail: true })).rejects.toHaveProperty("code", "AUTHORED_MACHINE_DATABASE_OUTCOME_UNKNOWN");
      await expect(invokePg("undetermined", { fail: true })).rejects.toHaveProperty("code", "AUTHORED_MACHINE_DATABASE_OUTCOME_UNKNOWN");
      expect(await invokePg("third", {})).toEqual({ total: 3 });
    } finally {
      await service.revoke(machine.id);
      const db = targetUrl.pathname.slice(1);
      if (/^mao_mdb_[0-9a-f]{36}$/.test(db) && /^mao_musr_[0-9a-f]{36}$/.test(targetUrl.username)) {
        await admin.unsafe(`DROP DATABASE IF EXISTS ${db} WITH (FORCE)`);
        await admin.unsafe(`DROP ROLE IF EXISTS ${targetUrl.username}`);
      }
      await admin.close();
      store.close();
      files.close();
    }
  });
}

test("async state commits reject an Operator superseded during Bun execution", async () => {
  const files = await sourceDirectory();
  const store = await AsyncBusinessStore.open(AsyncProviderStateDatabase.from(new BunSqliteStateProvider({ dsn: "sqlite://:memory:" })));
  try {
    await seed(store.db, true);
    const serviceOnlyRun = await store.createBusinessRun({ businessSystemId: machine.businessSystemId });
    expect(serviceOnlyRun.status).toBe("failed");
    expect(await store.listUnitRuns(serviceOnlyRun.id)).toEqual([]);
    const state = asyncAuthoredMachineState(store.db);
    const runtime = new AuthoredMachineRuntime({
      provider: () => fixtureProvider(async () => {
        await store.db.query("UPDATE unit_runs SET session_id='replacement' WHERE id='unit-run-a'").run();
      }),
      prepareSources: files.prepare, state,
    });
    await expect(invoke(runtime, "a", "put", { note: note.note })).rejects.toHaveProperty("code", "AUTHORED_MACHINE_CALL_CONFLICT");
    expect(await state.read(machine.id)).toBeNull();
    const next = new AuthoredMachineRuntime({ provider: fixtureProvider, prepareSources: files.prepare, state });
    expect(await invoke(next, "b", "read", {})).toEqual(expected([]));
    await store.db.query("UPDATE unit_runs SET session_id='owner-a' WHERE id='unit-run-a'").run();
    const second = new AuthoredMachineRuntime({ provider: fixtureProvider, prepareSources: files.prepare, state });
    const otherNote = { note: "a second experience", by: "operator-b" };
    await Promise.all([
      invoke(next, "a", "concurrent-a", { note: note.note }),
      invoke(second, "b", "concurrent-b", { note: otherNote.note }),
    ]);
    const saved = await state.read(machine.id);
    const entries = JSON.parse(saved!.value) as Array<{ note: string; by: string }>;
    expect(entries.sort((a, b) => a.by.localeCompare(b.by))).toEqual([note, otherNote]);
  } finally {
    await store.close();
    files.close();
  }
});

test("two Operators share an imported Bun TypeScript Machine through the issued mailbox client", { timeout: 120_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-machine-bundle-"));
  const files = await sourceDirectory();
  const storageFor = (side: string) => {
    const factoryRoot = join(root, side);
    mkdirSync(factoryRoot);
    return createAsyncStorageProviders({ root: factoryRoot, env: {
      MAO_STORAGE_MODE: "local", FACTORY_ROOT: factoryRoot, MAO_SQLITE_DSN: `sqlite://${join(factoryRoot, "state.db")}`,
    } });
  };
  const sourceStorage = storageFor("source");
  const targetStorage = storageFor("target");
  const source = await openAsyncBusinessStore(sourceStorage);
  const target = await openAsyncBusinessStore(targetStorage);
  const mailboxes: OperatorMailbox[] = [];
  const mountSource = (storage: AsyncStorageProviders): PrepareProjectSources => (project, options) =>
    prepareProjectSources(project, async (digest) => {
      const bytes = await storage.blob.get(digest);
      const path = join(root, digest.slice(7));
      await Bun.write(path, bytes);
      return { path, size: bytes.byteLength };
    }, [], options);
  try {
    const system = await source.createBusinessSystem({ name: "经验板" });
    const snapshot = await captureAuthoredProjectSource(sourceStorage.blob, dirname(files.path), basename(files.path), false);
    const project = await source.createIntake({ businessSystemId: system.id, name: "Bun board", authoredSource: snapshot });
    const sourceId = project.sources[0].id;
    const definition = await prepareAuthoredMachinePublication(project, {
      projectId: project.id, sourceId, name: "经验板", entrypoint: "entry.ts", access: "factory",
      usage: "Pass note to record an experience",
    }, undefined, mountSource(sourceStorage));
    await source.createBusinessUnit({ ...machine, businessSystemId: system.id,
      projectId: project.id, machineRef: definition.sourceRef, metadata: { authoredMachine: definition } });
    await Bun.write(join(files.path, "name.ts"), 'export const board: string = "new project version";');
    const nextVersion = await captureAuthoredProjectSource(sourceStorage.blob, dirname(files.path), basename(files.path), false);
    await source.publishAuthoredProjectSource({ projectId: project.id, sourceId, expectedDigest: snapshot.metadata.digest }, nextVersion);
    const bundled = await exportBusinessBundle({ store: source, root: join(root, "source"), blob: sourceStorage.blob, secret: sourceStorage.secret }, [{ id: system.id }]);
    const imported = await importBusinessBundle({ store: target, root: join(root, "target"), blob: targetStorage.blob, secret: targetStorage.secret }, bundled.archive);
    const [restored] = (await target.listBusinessUnits(imported.systems[0].id)).filter((unit) => Object.hasOwn(unit.metadata, "authoredMachine"));
    expect(restored.id).not.toBe(machine.id);
    expect(restored.machineRef).toBe(snapshot.ref);
    const restoredProject = (await target.getProject(restored.projectId!))!;
    restoredProject.sources = await target.listProjectSources(restoredProject.id);
    expect(restoredProject.sources[0].fileRef).toBe(nextVersion.ref);
    const targetSystem = await target.createBusinessSystem({ name: "Developer Operators" });
    for (const unit of [caller("a"), caller("b")]) {
      await target.createBusinessUnit({ id: unit.unitId, kind: "operator", businessSystemId: targetSystem.id,
        name: unit.unitId, status: "ready", metadata: { operator_mode: "script", script: { language: "javascript", source: "export default () => {}" } } });
    }
    const run = await target.createBusinessRun({ businessSystemId: targetSystem.id });
    const claims = await Promise.all([caller("a"), caller("b")].map(async ({ unitId, ownerToken }) => {
      const claim = await target.claimUnitRun(run.id, unitId, ownerToken);
      expect(claim).toBeDefined();
      return { unit: (await target.getBusinessUnit(unitId))!, attempt: claim!, ownerToken };
    }));
    const provider = process.env.MAO_TEST_AUTHORED_MACHINE_PODMAN === "1" ? new PodmanProvider() : fixtureProvider();
    const runtime = new AuthoredMachineRuntime({ provider: () => provider, prepareSources: mountSource(targetStorage), state: asyncAuthoredMachineState(target.db) });
    const contract = writePlatformContract(join(root, "operator-contract"), "script");
    for (const { unit, attempt, ownerToken } of claims) {
      mailboxes.push(openOperatorMailbox(undefined, operatorMachines(runtime, target, unit, attempt, ownerToken,
        () => target.ownsUnitRunClaim(attempt.id, ownerToken), (event, data) => target.appendEvent(event, data))));
    }
    const request = async (index: number, op: string, args: Record<string, unknown> = {}) => {
      const result = await runCommand([Bun.argv[0], join(contract, "machine.mjs"), op, JSON.stringify(args)], {
        env: { MAO_OPERATOR_MAILBOX: mailboxes[index].root }, timeoutMs: 45_000,
      });
      const decoder = new TextDecoder();
      if (result.exitCode !== 0) throw new Error(decoder.decode(result.stderr));
      return JSON.parse(decoder.decode(result.stdout));
    };
    expect(await request(0, "machine.list")).toEqual({ items: [{
      id: restored.id, name: restored.name, systemId: restored.businessSystemId, access: "factory", usage: "Pass note to record an experience",
    }], nextCursor: null });
    const put = { machineId: restored.id, requestId: "put", input: { note: note.note } };
    expect(await request(0, "machine.call", put)).toEqual({ output: expected([note]) });
    expect(await request(0, "machine.call", put)).toEqual({ output: expected([note]) });
    expect(await request(1, "machine.call", { machineId: restored.id, requestId: "read", input: {} })).toEqual({ output: expected([note]) });
  } finally {
    await Promise.all(mailboxes.map(async (mailbox) => { await mailbox.stop(); mailbox.remove(); }));
    await Promise.all([closeAsyncStorage(sourceStorage), closeAsyncStorage(targetStorage)]);
    files.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  }
});
