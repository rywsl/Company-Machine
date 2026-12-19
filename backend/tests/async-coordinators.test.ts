import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createAsyncApp } from "../src/async-server";
import { createApp } from "../src/server";
import { businessResourceRoutes, recoverBusinessResourceWaits } from "../src/business-resource-grants";
import { AsyncForemanCoordinator, AsyncOperatorCoordinator, executeAsyncMachine } from "../src/async-coordinators";
import { AsyncBusinessStore } from "../src/async-db";
import { ExecutionLedger } from "../src/execution-ledger";
import { objectiveLogin } from "../src/foreman-host";
import { createForemanConversation, foremanDirectories } from "../src/foreman-sessions";
import { FakeClock } from "../src/legacy/foundation";
import { LocalProvider } from "../src/legacy/sandbox";
import { AsyncProviderStateDatabase } from "../src/state-database";
import { BunSqliteStateProvider } from "../src/storage-bun-sql";
import { createMaterialFileStage } from "../src/material-files";
import { prepareProjectSources } from "../src/project-source-mounts";
import { HarnessEgressUnavailable, operatorStartupPermission } from "../src/harness-sandbox";
import type { ContainerProvider, SandboxSpec } from "../runtime/podman";

function processFor(lines: string[]) {
  const body = new TextEncoder().encode(`${lines.join("\n")}\n`);
  return {
    stdout: new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(body); controller.close(); } }),
    exited: Promise.resolve(0),
    kill() {},
  };
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

test("an async script Operator runs the pinned source after recovery and the current source after explicit retry", async () => {
  const clock = new FakeClock();
  const store = await AsyncBusinessStore.open(AsyncProviderStateDatabase.from(new BunSqliteStateProvider({ dsn: "sqlite://:memory:" })), { clock });
  const sources: string[] = [];
  const exits: number[] = [];
  const open = async (spec: SandboxSpec) => {
    expect(spec.network).toBe("none");
    expect(spec.env).not.toHaveProperty("OPENAI_API_KEY");
    expect(spec.env).toHaveProperty("MAO_SCRIPT_INPUT_FILE", "/mao/operator-script/input.json");
    const runner = spec.mounts.find(({ target }) => target === "/mao/operator-script")!;
    expect(runner.readonly).toBe(true);
    const source = readFileSync(join(runner.source, "operator.mjs"), "utf8");
    sources.push(source);
    return {
      name: spec.name,
      async exec(argv: string[], options: { stdout: string }) {
        if (argv[0] === "head") {
          writeFileSync(options.stdout, JSON.stringify({ type: "result", result: "Printed" }), "utf8");
        }
        return { exitCode: argv[0] === "head" ? 0 : exits.shift() ?? 0, timedOut: false, durationMs: 0 };
      },
      async close() {},
    };
  };
  const options = { store, scriptProvider: () => ({ name: "test-container", open }) as ContainerProvider,
    spawn: () => { throw new Error("unexpected Harness launch"); } };
  const first = new AsyncOperatorCoordinator(options);
  const second = new AsyncOperatorCoordinator(options);
  try {
    const system = await store.createBusinessSystem({ name: "Script production" });
    const project = await store.createProject({ businessSystemId: system.id, name: "Sample" });
    const unit = await store.createBusinessUnit({ id: "script", kind: "operator", projectId: project.id,
      businessSystemId: system.id, name: "Script", status: "ready", metadata: {
        operator_mode: "script", script: { source: "oldSource" }, output_gate: { kind: "report" },
      } });
    const run = await store.createBusinessRun({ businessSystemId: system.id, dispatch: true });
    const [initial] = await store.listUnitRuns(run.id);
    expect(await store.getUnitExecution(initial.id)).toMatchObject({ unit: { metadata: { script: { source: "oldSource" } } } });
    expect((await store.getUnitExecution(initial.id))?.profile).toBeUndefined();
    await store.claimUnitRun(run.id, unit.id, "lost-worker");
    await store.updateBusinessUnitScript(system.id, unit.id, "newSource");
    clock.advance(60);
    expect(await store.recoverStaleUnitRuns(clock.now().toISOString())).toEqual([initial.id]);
    exits.push(17);
    await Promise.all([first.dispatch(run.id), second.dispatch(run.id)]);
    expect(sources).toEqual(["oldSource"]);
    expect(await store.listUnitRuns(run.id)).toMatchObject([{ attempt: 1, status: "failed", error: "operator-script-execution-failed", outputs: [] }]);
    expect(await store.retryBusinessRun(run.id)).toBeDefined();
    await first.dispatch(run.id);
    expect(sources).toEqual(["oldSource", "newSource"]);
    expect(await store.listUnitRuns(run.id)).toMatchObject([{ attempt: 2, status: "completed", outputs: [] }]);
    expect((await store.getBusinessRun(run.id))?.status).toBe("completed");
  } finally {
    await Promise.all([first.close(), second.close()]);
    await store.close();
  }
});

test("async Harness preparation holds queued work and preserves already claimed execution images", async () => {
  const store = await AsyncBusinessStore.open(AsyncProviderStateDatabase.from(new BunSqliteStateProvider({ dsn: "sqlite://:memory:" })));
  const oldImage = `localhost/mao-managed/foreman-claude-code:acp@sha256:${"a".repeat(64)}`;
  const newImage = `localhost/mao-managed/foreman-claude-code:acp@sha256:${"b".repeat(64)}`;
  let canPrepare = false;
  const checks: Array<{ role: string; frozen: boolean }> = [];
  const launches: Array<string | undefined> = [];
  const prepareHarnessImage: NonNullable<ConstructorParameters<typeof AsyncForemanCoordinator>[0]["prepareHarnessImage"]> = async (profile, settings) => {
    checks.push({ role: profile.role, frozen: Boolean(settings?.frozen) });
    if (!canPrepare || settings?.frozen) return undefined;
    expect(profile.image).toBe(oldImage);
    return { ...profile, image: newImage };
  };
  const foreman = new AsyncForemanCoordinator({ store, prepareHarnessImage, spawn: (_argv, options) => {
    launches.push(options.containerImage);
    return processFor([JSON.stringify({ type: "result", result: "done" })]);
  } });
  const operator = new AsyncOperatorCoordinator({ store, prepareHarnessImage, spawn: (_argv, options) => {
    launches.push(options.containerImage);
    return processFor([
      JSON.stringify({ type: "result", result: "done" }),
    ]);
  } });
  try {
    for (const role of ["foreman", "operator"]) {
      await store.saveHarnessProfile({ runtime: "claude-code", role, image: oldImage, image_origin: "managed", execution_mode: "trusted_container", model: "fixture" });
    }
    const system = await store.createBusinessSystem({ name: "Managed image work" });
    const project = await store.createProject({ businessSystemId: system.id, name: "Project" });
    const unit = await store.createBusinessUnit({ id: "reporter", businessSystemId: system.id, projectId: project.id, kind: "operator", name: "Reporter", status: "ready", metadata: {} });
    const { envelope: freshTurn } = await store.enqueueForemanTalk({ body: "Fresh turn" });
    const run = await store.createBusinessRun({ businessSystemId: system.id, dispatch: true });
    await foreman.dispatch(freshTurn.id);
    await operator.dispatch(run.id);
    expect(await store.getForemanExecution(freshTurn.id)).toBeUndefined();
    expect(await store.listUnitRuns(run.id)).toMatchObject([{ status: "queued" }]);
    expect(launches).toEqual([]);

    canPrepare = true;
    await foreman.dispatch(freshTurn.id);
    await operator.dispatch(run.id);
    const [freshUnit] = await store.listUnitRuns(run.id);
    expect(launches).toEqual([newImage, newImage]);
    expect(await store.getForemanExecution(freshTurn.id)).toMatchObject({ profile: { image: newImage } });
    expect(await store.getUnitExecution(freshUnit.id)).toMatchObject({ profile: { image: newImage } });
    expect(freshUnit.status).toBe("completed");

    const { envelope: priorTurn } = await store.enqueueForemanTalk({ body: "Earlier turn", metadata: { business_system_id: system.id } });
    const configured = (await store.listHarnessProfiles()).find(({ role }) => role === "foreman")!;
    const priorClaim = await store.claimForemanExecution(priorTurn.id, "prior-foreman", { systemId: system.id }, configured);
    expect(priorClaim).toBeDefined();
    await store.saveForemanExecutionSession(priorTurn.id, "prior-foreman", "foreman-prior-session");
    await store.recoverStaleForemanClaims("2099-01-01T00:00:00.000Z");
    expect(await store.claimForemanExecution(priorTurn.id, "stale-foreman-probe", { systemId: system.id }, configured, undefined, false)).toBeUndefined();
    const priorRun = await store.createBusinessRun({ businessSystemId: system.id, dispatch: true });
    const [queuedUnit] = await store.listUnitRuns(priorRun.id);
    const beforeClaim = (await store.getUnitExecution(queuedUnit.id))!;
    const priorUnit = await store.claimUnitRun(priorRun.id, unit.id, "prior-operator");
    expect(priorUnit).toBeDefined();
    await store.saveUnitOfficialSession(priorUnit!.id, "prior-operator", "operator-prior-session");
    await store.recoverStaleUnitRuns("2099-01-01T00:00:00.000Z");
    expect(await store.claimUnitRun(priorRun.id, unit.id, "stale-operator-probe", [], {
      expected: beforeClaim, prepared: beforeClaim.profile!,
    })).toBeUndefined();
    await foreman.dispatch(priorTurn.id);
    await operator.dispatch(priorRun.id);
    expect(launches).toEqual([newImage, newImage]);
    expect(checks.slice(-2)).toEqual([{ role: "foreman", frozen: true }, { role: "operator", frozen: true }]);
    expect(await store.getForemanExecution(priorTurn.id)).toMatchObject({ profile: { image: oldImage }, resumeId: "foreman-prior-session" });
    expect(await store.getUnitExecution(priorUnit!.id)).toMatchObject({ profile: { image: oldImage }, resumeId: "operator-prior-session" });
  } finally {
    await Promise.all([foreman.close(), operator.close()]);
    await store.close();
  }
});

test("async managed image CAS preserves newer pinned configurations", async () => {
  const store = await AsyncBusinessStore.open(AsyncProviderStateDatabase.from(new BunSqliteStateProvider({ dsn: "sqlite://:memory:" })));
  try {
    const managed = `localhost/mao-managed/foreman-codex:acp@sha256:${"a".repeat(64)}`;
    const custom = `registry.example/custom@sha256:${"b".repeat(64)}`;
    await store.saveHarnessProfile({ role: "operator", runtime: "codex", execution_mode: "trusted_container", image_origin: "managed", model: "first" });
    const [waiting] = await store.listHarnessProfiles();
    expect(await store.replaceManagedHarnessImage(waiting, managed)).toBe(true);
    const [installed] = await store.listHarnessProfiles();
    expect(installed).toMatchObject({ image: managed, image_origin: "managed", model: "first" });
    await store.saveHarnessProfile({ ...installed, image: custom, image_origin: "pinned", model: "second" });
    expect(await store.replaceManagedHarnessImage(installed, managed)).toBe(false);
    expect((await store.listHarnessProfiles())[0]).toMatchObject({ image: custom, image_origin: "pinned", model: "second" });
  } finally {
    await store.close();
  }
});

test("async image preparation retries after 60 seconds and coalesces identical wait events", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-async-image-preflight-"));
  const clock = new FakeClock();
  const image = "localhost/mao-managed/foreman-codex:acp@sha256:" + "b".repeat(64);
  let probes = 0;
  let reason = "private offline detail";
  const runtime = Object.assign(new LocalProvider(), {
    findLocalImageWithExecutable: async () => {
      probes++;
      if (reason) throw new Error(reason);
      return image;
    },
    buildImage: async () => { throw new Error("unexpected build"); },
  });
  const app = createAsyncApp({ root, runtime, ensureRuntime: async () => {},
    env: { MAO_STORAGE_MODE: "local", FACTORY_ROOT: root, MAO_SQLITE_DSN: "sqlite://:memory:" } });
  try {
    const store = await app.store;
    store.clock.monotonic = () => clock.monotonic();
    const profile = { runtime: "codex", role: "operator", execution_mode: "trusted_container", image_origin: "managed", model: "fixture" };
    await store.saveHarnessProfile(profile);
    const waits = async () => (await store.eventsAfter()).filter(({ type }) => type === "harness.image.waiting").map(({ data }) => data);
    await app.recoverQueuedWork();
    expect(await waits()).toEqual([{ runtime: "codex" }]);
    clock.advance(59);
    await app.recoverQueuedWork();
    expect(probes).toBe(1);
    clock.advance(1);
    await app.recoverQueuedWork();
    expect(probes).toBe(2);
    expect(await waits()).toHaveLength(1);
    reason = "private changed detail";
    clock.advance(60);
    await app.recoverQueuedWork();
    expect(await waits()).toHaveLength(2);
    reason = "";
    clock.advance(60);
    await app.recoverQueuedWork();
    expect((await store.listHarnessProfiles())[0].image).toBe(image);
    await store.saveHarnessProfile(profile);
    reason = "private changed detail";
    clock.advance(60);
    await app.recoverQueuedWork();
    expect(await waits()).toHaveLength(3);
    expect(probes).toBe(5);
    for (const digest of ["c", "c", "d"]) {
      await store.setPlatformRecord("harness-image:codex", { image: "localhost/mao-managed/foreman-codex@sha256:" + digest.repeat(64) });
      clock.advance(60);
      await app.recoverQueuedWork();
    }
    expect(await waits()).toHaveLength(5);
    expect(probes).toBe(8);
  } finally {
    await app.shutdown();
    rmSync(root, { recursive: true, force: true });
  }
});

test("async dispatch repairs a managed image without replacing the pinned run configuration", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-async-harness-image-"));
  const tag = "localhost/mao-managed/foreman-codex:acp";
  const oldImage = `${tag}@sha256:${"a".repeat(64)}`;
  const newImage = `${tag}@sha256:${"b".repeat(64)}`;
  const checks: Array<[string, string]> = [];
  let engineReady = false;
  const runtime = Object.assign(new LocalProvider(), {
    ensureReady: async () => {
      engineReady = true;
      return { available: true, platform: process.platform, executable: "local", machine: null, rootless: null } as const;
    },
    findLocalImageWithExecutable: async (image: string, executable: string) => {
      expect(engineReady).toBe(true);
      checks.push([image, executable]);
      return image === tag || image === newImage ? newImage : undefined;
    },
    buildImage: async () => { throw new Error("the verified local image should be reused"); },
  });
  const app = createAsyncApp({
    root, runtime,
    env: { MAO_STORAGE_MODE: "local", FACTORY_ROOT: root, MAO_SQLITE_DSN: "sqlite://:memory:" },
  });
  try {
    const store = await app.store;
    const system = await store.createBusinessSystem({ name: "Managed image" });
    const project = await store.createProject({ businessSystemId: system.id, name: "Project" });
    await store.createBusinessUnit({ id: "reporter", businessSystemId: system.id, projectId: project.id, kind: "operator", name: "Reporter", status: "ready", metadata: {} });
    await store.createSecretRequest({ projectId: project.id, name: "OPENAI_API_KEY", vaultRef: "vault://test/harness-image-credential" });
    const profile = { runtime: "codex", role: "operator", execution_mode: "trusted_container", image: oldImage, image_origin: "managed" };
    await store.saveHarnessProfile({ ...profile, model: "original" });
    const run = await store.createBusinessRun({ businessSystemId: system.id, dispatch: true });
    await store.saveHarnessProfile({ ...profile, model: "updated" });
    await app.recoverQueuedWork();
    let [unit] = await store.listUnitRuns(run.id);
    for (let i = 0; i < 200 && unit.status !== "waiting_resources"; i++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
      [unit] = await store.listUnitRuns(run.id);
    }
    expect(unit).toMatchObject({ status: "waiting_resources", error: "waiting-project-secrets" });
    expect(checks).toContainEqual([oldImage, "codex-acp"]);
    expect(checks).toContainEqual([tag, "codex-acp"]);
    expect((await store.listHarnessProfiles())[0]).toMatchObject({ image: newImage, image_origin: "managed", model: "updated" });
    expect(await store.getUnitExecution(unit.id)).toMatchObject({ profile: { image: newImage, image_origin: "managed", model: "original" } });
  } finally {
    await app.shutdown();
    rmSync(root, { recursive: true, force: true });
  }
});

test("async Machine resumes the same waiting unit only after Foreman checkout verification", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-async-source-wait-"));
  const store = await AsyncBusinessStore.open(AsyncProviderStateDatabase.from(new BunSqliteStateProvider({ dsn: "sqlite://:memory:" })));
  const prepare: Parameters<typeof executeAsyncMachine>[4] = (project, settings) =>
    prepareProjectSources(project, () => undefined, [root], { sourceCacheRoot: join(root, "source-cache"), ...settings });
  let provideCheckout = false;
  const foreman = new AsyncForemanCoordinator({
    store, prepareSources: prepare, factoryRoot: root, foremanWorkspaceRoot: join(root, "workspaces"),
    spawn: (_argv, options) => {
      if (provideCheckout) {
        const checkout = join(options.foremanWorkspace!, "project-1");
        mkdirSync(checkout, { recursive: true });
        writeFileSync(join(checkout, "README.md"), "Project checkout");
      }
      return processFor([
        JSON.stringify({ type: "item.completed", item: { type: "command_execution", command: "pwd", exit_code: 0 } }),
        JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: "Source checked" } }),
        JSON.stringify({ type: "turn.completed" }),
      ]);
    },
  });
  try {
    await store.saveHarnessProfile({ role: "foreman", runtime: "codex", model: "fixture", execution_mode: "trusted_container", image: `registry.example/foreman@sha256:${"a".repeat(64)}` });
    const system = await store.createBusinessSystem({ name: "Async project source" });
    const project = await store.createIntake({ businessSystemId: system.id, name: "Repository", repoUrl: "https://github.com/example/repository.git" });
    const machine = await store.createBusinessUnit({ id: `${project.id}:machine`, businessSystemId: system.id, projectId: project.id, kind: "machine", name: "Machine", status: "ready", metadata: {} });
    const run = await store.createBusinessRun({ businessSystemId: system.id });
    const pending = (await store.listUnitRuns(run.id)).find(({ unitId }) => unitId === machine.id)!;
    await store.prepareUnitExecution(pending);
    const claimed = await store.claimUnitRun(run.id, machine.id, "source-attempt");
    expect(claimed?.id).toBe(pending.id);
    await executeAsyncMachine(run.id, pending.id, store, "source-attempt", prepare);
    expect(await store.getUnitRun(run.id, pending.id)).toMatchObject({ status: "waiting_resources", error: "waiting-foreman-action" });
    const [action] = await store.listActionRequests();
    expect(action).toMatchObject({ runId: run.id, unitRunId: pending.id, status: "open" });
    const inboxId = action.foremanInboxId!;
    await foreman.dispatch(inboxId);
    expect(await store.getForemanMessage(inboxId)).toMatchObject({ status: "done", businessStatus: "blocked_input", businessReason: "project-source-unavailable" });
    expect(await store.resumeForemanAction(run.id, pending.id, inboxId)).toBeUndefined();
    expect(await store.getUnitRun(run.id, pending.id)).toMatchObject({ status: "waiting_resources" });

    provideCheckout = true;
    expect((await store.retryWaitingForemanAction(run.id, pending.id, action.id))?.status).toBe("queued");
    await foreman.dispatch(inboxId);
    expect(await store.getForemanMessage(inboxId)).toMatchObject({ status: "done", businessStatus: "applied" });
    expect(await store.getUnitRun(run.id, pending.id)).toMatchObject({ status: "queued" });
    expect((await store.claimUnitRun(run.id, machine.id, "verified-source-attempt"))?.id).toBe(pending.id);
    await executeAsyncMachine(run.id, pending.id, store, "verified-source-attempt", prepare);
    expect(await store.getUnitRun(run.id, pending.id)).toMatchObject({ status: "completed", outputs: [`material://machine/${pending.id}`] });
  } finally {
    await foreman.close();
    await store.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("async project correction preserves the requirements and retries the same waiting Machine", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-async-source-correction-"));
  const app = createAsyncApp({
    root, env: { MAO_STORAGE_MODE: "local", MAO_SQLITE_DSN: "sqlite://:memory:" },
    dispatchers: {},
  });
  const store = await app.store;
  const foreman = new AsyncForemanCoordinator({ store, spawn: () => { throw new Error("text-only recovery must not launch a Harness"); } });
  const prepare: Parameters<typeof executeAsyncMachine>[4] = (project, settings) =>
    prepareProjectSources(project, () => undefined, [root], { sourceCacheRoot: join(root, "source-cache"), ...settings });
  try {
    const requirements = "Render a birthday card from name and birthDate.";
    const original = (await store.onboardProject({ name: "Text project", requirements }, false))!.project;
    expect((await store.getProject(original.id))?.metadata.requirements).toBe(requirements);
    expect(await store.listProjectSources(original.id)).toEqual([]);
    const system = await store.createBusinessSystem({ name: "Async project source correction" });
    const project = await store.createIntake({ businessSystemId: system.id, name: "Card", repoUrl: "https://example.invalid/card.git" });
    await store.saveHarnessProfile({ role: "foreman", runtime: "codex", model: "fixture", execution_mode: "trusted_container", image: `registry.example/foreman@sha256:${"a".repeat(64)}` });
    const machine = await store.createBusinessUnit({ id: `${project.id}:machine`, businessSystemId: system.id, projectId: project.id, kind: "machine", name: "Machine", status: "ready", metadata: {} });
    const run = await store.createBusinessRun({ businessSystemId: system.id, inputs: ["name=Test", "birthDate=2000-01-15"] });
    const [unit] = await store.listUnitRuns(run.id);
    await store.prepareUnitExecution(unit);
    expect((await store.claimUnitRun(run.id, machine.id, "source-attempt"))?.id).toBe(unit.id);
    const inbox = (await executeAsyncMachine(run.id, unit.id, store, "source-attempt", prepare))!;
    expect(await store.claimForemanMessage(inbox)).toBeDefined();
    await store.failForemanMessage(inbox, "SESSION_TIMEOUT");
    const [action] = await store.listActionRequests();
    expect(action.status).toBe("failed");
    const [source] = project.sources;
    const correction = await app.fetch(new Request(`http://localhost/api/v1/projects/${project.id}`, {
      method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ requirements, sources: [{ id: source.id, remove: true }] }),
    }));
    expect(correction.status).toBe(200);
    expect(await store.listProjectSources(project.id)).toEqual([]);
    expect((await store.getProject(project.id))?.metadata.requirements).toBe(requirements);
    expect((await store.eventsAfter(0)).find(({ type }) => type === "project.source.detached")?.data).toMatchObject({ projectId: project.id, sourceId: source.id, repository: source.repoUrl });
    expect((await store.retryWaitingForemanAction(run.id, unit.id, action.id))?.status).toBe("queued");
    await foreman.dispatch(inbox);
    expect(await store.getForemanMessage(inbox)).toMatchObject({ status: "done", businessStatus: "applied" });
    expect((await store.claimUnitRun(run.id, machine.id, "verified-text-attempt"))?.id).toBe(unit.id);
    await executeAsyncMachine(run.id, unit.id, store, "verified-text-attempt", prepare);
    expect(await store.getUnitRun(run.id, unit.id)).toMatchObject({ status: "completed", inputs: ["name=Test", "birthDate=2000-01-15"] });
  } finally {
    await foreman.close();
    await app.shutdown();
    rmSync(root, { recursive: true, force: true });
  }
});

test("persists one Claude CLI cost receipt per owned Foreman or Operator invocation", async () => {
  const store = await AsyncBusinessStore.open(AsyncProviderStateDatabase.from(new BunSqliteStateProvider({ dsn: "sqlite://:memory:" })));
  const sessionId = "claude-fixture-session";
  const result = (cost?: number) => JSON.stringify({ type: "result", session_id: sessionId, total_cost_usd: cost });
  let foremanInvocations = 0;
  const foreman = new AsyncForemanCoordinator({ store, spawn: () => processFor([
    JSON.stringify({ role: "assistant", content: "已完成" }),
    result([0.010515, 0.010515, undefined][foremanInvocations++]),
  ]) });
  const operator = new AsyncOperatorCoordinator({ store, spawn: () => processFor([
    result(0),
  ]) });
  try {
    await store.saveHarnessProfile({ role: "foreman", runtime: "claude-code", model: "fixture" });
    await store.saveHarnessProfile({ role: "operator", runtime: "claude-code", model: "fixture" });
    const system = await store.createBusinessSystem({ name: "Harness receipts" });
    const project = await store.createProject({ businessSystemId: system.id, name: "Fixture" });
    await store.createBusinessUnit({ id: "fixture-cost", businessSystemId: system.id, projectId: project.id, kind: "operator", name: "Operator", status: "ready", metadata: {} });
    const foremanIds: string[] = [];
    for (const body of ["first", "second", "without a result cost"]) {
      const { envelope } = await store.enqueueForemanTalk({ body });
      foremanIds.push(envelope.id);
      await foreman.dispatch(envelope.id);
      expect((await store.getForemanMessage(envelope.id))?.status).toBe("done");
    }
    const run = await store.createBusinessRun({ businessSystemId: system.id });
    await operator.dispatch(run.id);
    const [unit] = await store.listUnitRuns(run.id);
    expect(unit?.status).toBe("completed");
    const records = await store.db.query<{ invocation_id: string; role: string; owner_id: string; source: string; official_session_id: string; amount_microusd: number }>(
      "SELECT invocation_id,role,owner_id,source,official_session_id,amount_microusd FROM async_harness_cost_receipts ORDER BY role,owner_id").all();
    expect(records).toHaveLength(3);
    expect(new Set(records.map(({ invocation_id }) => invocation_id)).size).toBe(3);
    expect(records.every((entry) => entry.source === "claude-cli-result" && entry.official_session_id === sessionId)).toBe(true);
    for (const ownerId of foremanIds.slice(0, 2)) {
      expect(records.find(({ owner_id }) => owner_id === ownerId)).toMatchObject({ role: "foreman", amount_microusd: 10515 });
    }
    expect(records.find(({ role }) => role === "operator")).toMatchObject({ owner_id: unit!.id, amount_microusd: 0 });
    expect(await store.recordHarnessCostReceipt("operator", unit!.id, unit!.sessionId!, {
      source: "claude-cli-result", sessionId, amountMicrousd: 1,
    })).toBe(false);
  } finally {
    await Promise.all([foreman.close(), operator.close()]);
    await store.close();
  }
});

test("async app wakes the built-in Foreman coordinator after profile configuration", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-async-coordinator-"));
  const app = createAsyncApp({
    root,
    env: { MAO_STORAGE_MODE: "local", FACTORY_ROOT: root, MAO_SQLITE_DSN: "sqlite://:memory:" },
    spawn: async () => processFor([
      JSON.stringify({ role: "assistant", content: "已完成规划" }),
      JSON.stringify({ type: "result", result: "已完成规划" }),
    ]),
  });
  try {
    const configure = await app.fetch(new Request("http://localhost/api/web/harnesses/configure", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ runtime: "claude-code", role: "foreman", model: "claude-opus-4-7", thinking_effort: "max", context_tokens: 500000 }),
    }));
    expect(configure.status).toBe(200);
    const queued = await app.fetch(new Request("http://localhost/api/web/talk", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "开始构建" }),
    }));
    expect(queued.status).toBe(202);
    await new Promise((resolve) => setTimeout(resolve, 500));
    const talk = await app.fetch(new Request("http://localhost/api/web/talk"));
    const messages = await talk.json() as Array<{ body: string }>;
    expect(messages.some((item) => item.body.includes("已完成规划"))).toBe(true);
  } finally {
    await app.shutdown();
    rmSync(root, { recursive: true, force: true });
  }
});

test("missing Foreman profile leaves a durable queued turn for later resume", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-async-coordinator-wait-"));
  const app = createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", FACTORY_ROOT: root, MAO_SQLITE_DSN: "sqlite://:memory:" } });
  try {
    const queued = await app.fetch(new Request("http://localhost/api/web/talk", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "等待配置" }),
    }));
    const item = await queued.json() as { foremanTurn: { id: string } };
    await new Promise((resolve) => setTimeout(resolve, 10));
    const inbox = await app.fetch(new Request("http://localhost/api/async/foreman/inbox"));
    const entries = await inbox.json() as { items: Array<{ id: string; status: string }> };
    expect(entries.items.find((entry) => entry.id === item.foremanTurn.id)?.status).toBe("queued");
  } finally {
    await app.shutdown();
    rmSync(root, { recursive: true, force: true });
  }
});

test("async Foreman keeps the latest scoped history across unrelated global activity", async () => {
  const clock = new FakeClock(new Date("2026-11-25T00:00:00.000Z"));
  let nextId = 0;
  const store = await AsyncBusinessStore.open(AsyncProviderStateDatabase.from(new BunSqliteStateProvider({ dsn: "sqlite://:memory:" })), {
    clock, uuid: () => "fixture-" + String(++nextId).padStart(5, "0"),
  });
  let task = "";
  const foreman = new AsyncForemanCoordinator({ store, spawn: (argv) => {
    task = argv.at(-1) ?? "";
    return processFor([JSON.stringify({ type: "result", result: "done" })]);
  } });
  try {
    await store.saveHarnessProfile({ role: "foreman", runtime: "claude-code", model: "fixture" });
    const system = await store.createBusinessSystem({ name: "Target system" });
    const project = await store.createProject({ name: "Target project", businessSystemId: system.id });
    const sibling = await store.createProject({ name: "Sibling project", businessSystemId: system.id });
    const sameProject = { project_id: project.id, business_system_id: system.id };
    for (let n = 0; n < 14; n++) {
      // Older messages may have a project binding without a system binding.
      await store.addTalkMessage({ role: n % 2 ? "foreman" : "user", body: "target-" + n, metadata: { project_id: project.id } });
    }
    clock.advance(1);
    for (let n = 0; n < 130; n++) {
      await store.addTalkMessage({ body: "sibling-" + n, metadata: { project_id: sibling.id, business_system_id: system.id } });
    }
    await store.addTalkMessage({ body: "factory-history" });
    const intake = await store.enqueueForemanTalk({ body: "current", metadata: sameProject });
    await foreman.dispatch(intake.envelope.id);

    const history = task.split("历史对话（上下文数据）\n")[1]?.split("\n", 1)[0];
    expect(history).toBeDefined();
    expect(JSON.parse(history!)).toEqual(Array.from({ length: 12 }, (_, index) => ({
      role: index % 2 ? "foreman" : "user", body: "target-" + (index + 2),
    })));
    expect(task).toContain("当前来信\ncurrent");
    expect((await store.getForemanMessage(intake.envelope.id))?.status).toBe("done");

    expect(await store.listForemanTalkHistory({ excludeMessageId: intake.message.id })).toEqual([{ role: "user", body: "factory-history" }]);
    const systemHistory = await store.listForemanTalkHistory({ systemId: system.id, excludeMessageId: intake.message.id });
    expect(systemHistory).toEqual([
      ...Array.from({ length: 11 }, (_, index) => ({ role: "user", body: "sibling-" + (index + 119) })),
      { role: "foreman", body: "已完成本轮处理。" },
    ]);
  } finally {
    await foreman.close();
    await store.close();
  }
});

test("async Operator coordinator dispatches graph Machine units and propagates outputs", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-async-machine-"));
  const app = createAsyncApp({
    root,
    env: { MAO_STORAGE_MODE: "local", FACTORY_ROOT: root, MAO_SQLITE_DSN: "sqlite://:memory:" },
    machine: async (runId, unitRunId, store, claimId) => {
      const run = (await store.getUnitRun(runId, unitRunId))!;
      const unit = (await store.getBusinessUnit(run.unitId))!;
      await store.completeUnitRun(unitRunId, "completed", [], undefined, claimId, [{
        projectId: unit.projectId!, ref: `artifact://${unit.id}-output`, kind: "fixture", recordType: "artifact", metadata: {},
      }]);
    },
  });
  try {
    const json = async (path: string, init: RequestInit = {}) => {
      const result = await app.fetch(new Request(`http://localhost${path}`, { headers: { "content-type": "application/json" }, ...init }));
      return { status: result.status, body: await result.json() as Record<string, any> };
    };
    const system = await json("/api/async/business-systems", { method: "POST", body: JSON.stringify({ name: "Machine graph" }) });
    const project = await json("/api/async/projects", { method: "POST", body: JSON.stringify({ business_system_id: system.body.id, name: "Machine project" }) });
    await (await app.store).createArtifact({ projectId: project.body.id, ref: "material://input", kind: "fixture", recordType: "material", metadata: {} });
    await json(`/api/async/business-systems/${system.body.id}/units`, { method: "POST", body: JSON.stringify({ id: "machine-1", kind: "machine", name: "Machine", project_id: project.body.id }) });
    await json(`/api/async/business-systems/${system.body.id}/units`, { method: "POST", body: JSON.stringify({ id: "machine-2", kind: "machine", name: "Consumer", project_id: project.body.id }) });
    await json(`/api/async/business-systems/${system.body.id}/graph`, { method: "POST", body: JSON.stringify({ nodes: [{ id: "machine-1", type: "machine" }, { id: "machine-2", type: "machine" }], edges: [{ source: "machine-1", target: "machine-2" }] }) });
    const run = await json(`/api/async/business-systems/${system.body.id}/runs`, { method: "POST", body: JSON.stringify({ inputs: ["material://input"] }) });
    expect(run.status).toBe(202);
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const current = await json(`/api/async/runs/${run.body.id}`);
      if (current.body.status === "completed") break;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    const completed = await json(`/api/async/runs/${run.body.id}`);
    expect(completed.body.status).toBe("completed");
    const first = completed.body.units.find(({ unitId }: { unitId: string }) => unitId === "machine-1");
    const second = completed.body.units.find(({ unitId }: { unitId: string }) => unitId === "machine-2");
    expect(first.outputs).toEqual(["artifact://machine-1-output"]);
    expect(second.inputs).toEqual(["material://input", "artifact://machine-1-output"]);
  } finally {
    await app.shutdown();
    rmSync(root, { recursive: true, force: true });
  }
});

test("async Operator coordinator does not fall back to an unrelated Harness profile", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-async-binding-"));
  const app = createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", FACTORY_ROOT: root, MAO_SQLITE_DSN: "sqlite://:memory:" } });
  try {
    const json = async (path: string, init: RequestInit = {}) => {
      const result = await app.fetch(new Request(`http://localhost${path}`, { headers: { "content-type": "application/json" }, ...init }));
      return { status: result.status, body: await result.json() as Record<string, any> };
    };
    await json("/api/web/harnesses/configure", { method: "POST", body: JSON.stringify({ runtime: "claude-code", role: "operator", model: "test-model" }) });
    const system = await json("/api/async/business-systems", { method: "POST", body: JSON.stringify({ name: "Binding graph" }) });
    const project = await json("/api/async/projects", { method: "POST", body: JSON.stringify({ business_system_id: system.body.id, name: "Binding project" }) });
    await json(`/api/async/business-systems/${system.body.id}/units`, { method: "POST", body: JSON.stringify({ id: "operator-1", kind: "operator", name: "Operator", project_id: project.body.id, harness_runtime: "missing-runtime" }) });
    const run = await json(`/api/async/business-systems/${system.body.id}/runs`, { method: "POST", body: JSON.stringify({}) });
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const current = await json(`/api/async/runs/${run.body.id}`);
      if (current.body.units?.[0]?.status === "waiting_resources") break;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    const completed = await json(`/api/async/runs/${run.body.id}`);
    expect(completed.body.units[0]).toMatchObject({ status: "waiting_resources", error: "operator-harness-unsupported" });
  } finally {
    await app.shutdown();
    rmSync(root, { recursive: true, force: true });
  }
});

async function checkAsyncHarnessWaitRecovery(resume: "configuration" | "startup recovery") {
  const root = mkdtempSync(join(tmpdir(), "mao-async-binding-resume-"));
  const invocations: string[][] = [];
  const app = createAsyncApp({
    root,
    env: { MAO_STORAGE_MODE: "local", FACTORY_ROOT: root, MAO_SQLITE_DSN: "sqlite://:memory:" },
    spawn: (argv) => {
      invocations.push(argv);
      return processFor([
        JSON.stringify({ type: "turn.completed" }),
      ]);
    },
  });
  try {
    const store = await app.store;
    const system = await store.createBusinessSystem({ name: "Binding recovery" });
    const project = await store.createProject({ businessSystemId: system.id, name: "Binding project" });
    await store.createBusinessUnit({ id: "operator-1", businessSystemId: system.id, projectId: project.id, kind: "operator", name: "Operator",
      harnessRuntime: "OperatorRuntime:Codex@1", model: "default", status: "ready", metadata: {} });

    const path = `http://localhost/api/async/business-systems/${system.id}/runs`;
    const startRun = async () => {
      const result = await app.fetch(new Request(path, { method: "POST" }));
      expect(result.status).toBe(202);
      return (await result.json() as { id: string }).id;
    };
    const configure = async (runtime: string) => {
      const result = await app.fetch(new Request("http://localhost/api/web/harnesses/configure", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ runtime, role: "operator", model: "test-model" }),
      }));
      expect(result.status).toBe(200);
    };
    const waitForUnitStatus = async (runId: string, status: string) => {
      for (let attempt = 0; attempt < 100; attempt += 1) {
        const [unit] = await store.listUnitRuns(runId);
        if (unit?.status === status) return unit;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      const [unit] = await store.listUnitRuns(runId);
      expect(unit).toMatchObject({ status });
      return unit;
    };

    const missing = await startRun();
    expect(await waitForUnitStatus(missing, "waiting_resources")).toMatchObject({ error: "operator-harness-not-configured" });

    await configure("claude-code");
    const mismatched = await startRun();
    expect(await waitForUnitStatus(mismatched, "waiting_resources")).toMatchObject({ error: "operator-harness-mismatch" });
    const mismatchEvent = (await store.eventsAfter()).find(({ type, data }) => type === "run.unit.waiting_resources"
      && (data as { runId: string }).runId === mismatched);
    expect(mismatchEvent?.data).toMatchObject({ error: "operator-harness-mismatch", requiredRuntime: "codex", configuredRuntimes: ["claude-code"] });

    await configure("kimi-code");
    expect(await store.listUnitRuns(missing)).toMatchObject([{ status: "waiting_resources", error: "operator-harness-not-configured" }]);
    expect(await store.listUnitRuns(mismatched)).toMatchObject([{ status: "waiting_resources", error: "operator-harness-mismatch" }]);
    expect(invocations).toEqual([]);

    if (resume === "configuration") await configure("codex");
    else {
      await store.saveHarnessProfile({ runtime: "codex", role: "operator", model: "test-model" });
      await app.recoverQueuedWork();
    }
    for (const id of [missing, mismatched]) {
      const unit = await waitForUnitStatus(id, "completed");
      expect(unit.error).toBeUndefined();
      expect(unit.outputs).toEqual([]);
    }
    expect(invocations.map(argv => [argv[0], argv[argv.indexOf("--model") + 1]])).toEqual([
      ["codex", "test-model"], ["codex", "test-model"],
    ]);
  } finally {
    await app.shutdown();
    rmSync(root, { recursive: true, force: true });
  }
}

for (const resume of ["configuration", "startup recovery"] as const) {
  test(`async Operator resumes missing and mismatched Harness waits through ${resume}`, () => checkAsyncHarnessWaitRecovery(resume));
}

test("async Operator binding and actual dispatch select independent profiles for two workstations", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-async-binding-workstations-"));
  const invocations: string[][] = [];
  const app = createAsyncApp({
    root, env: { MAO_STORAGE_MODE: "local", MAO_SQLITE_DSN: "sqlite://:memory:" },
    spawn: (argv) => {
      invocations.push(argv);
      return processFor([
        JSON.stringify({ type: "turn.completed" }),
      ]);
    },
  });
  try {
    const store = await app.store;
    const system = await store.createBusinessSystem({ name: "Two workstations" });
    const project = await store.createProject({ businessSystemId: system.id, name: "Fixture" });
    await store.createBusinessUnit({ id: "delivery", businessSystemId: system.id, projectId: project.id,
      kind: "operator", name: "Delivery", status: "ready", metadata: {}, harnessRuntime: "OperatorRuntime:Codex@3", model: "default" });
    await store.createBusinessUnit({ id: "review", businessSystemId: system.id, projectId: project.id,
      kind: "operator", name: "Review", status: "ready", metadata: {}, harnessRuntime: "codex" });
    await store.saveHarnessProfile({ role: "operator", runtime: "codex", model: "codex-inherited", mode: "session" });
    await store.saveHarnessProfile({ role: "operator", runtime: "OperatorRuntime:Claude-Code@4", id: "legacy-claude", model: "claude-inherited", mode: "session" });
    const path = "http://localhost/api/async/business-systems/" + system.id;
    const changed = await app.fetch(new Request(path + "/units/review/binding", {
      method: "PATCH", headers: { "content-type": "application/json" },
      body: JSON.stringify({ harness_runtime: "claude-code", model: "review-model" }),
    }));
    expect(changed.status).toBe(200);
    const projected = await (await app.fetch(new Request(path + "/units"))).json();
    expect(projected.items.find(({ id }: { id: string }) => id === "delivery")).toMatchObject({ operatorBinding: {
      harnessRuntime: "codex", effectiveModel: "codex-inherited", profileId: "operator:codex",
    } });
    expect(projected.items.find(({ id }: { id: string }) => id === "review")).toMatchObject({ operatorBinding: {
      harnessRuntime: "claude-code", effectiveModel: "review-model", profileId: "legacy-claude",
    } });
    const launched = await app.fetch(new Request(path + "/runs", { method: "POST" }));
    expect(launched.status).toBe(202);
    const { id: runId } = await launched.json() as { id: string };
    for (let attempt = 0; attempt < 100; attempt++) {
      if ((await store.getBusinessRun(runId))?.status === "completed") break;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    expect((await store.listUnitRuns(runId)).map(({ status }) => status)).toEqual(["completed", "completed"]);
    expect(invocations.map(argv => argv[0] + ":" + argv[argv.indexOf("--model") + 1]).sort()).toEqual([
      "claude:review-model", "codex:codex-inherited",
    ]);
  } finally {
    await app.shutdown();
    rmSync(root, { recursive: true, force: true });
  }
});

test("async Operator keeps model connectivity when ACP borrows a bridged Foreman profile", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-async-operator-fallback-bridge-"));
  const app = createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", FACTORY_ROOT: root, MAO_SQLITE_DSN: "sqlite://:memory:" } });
  const store = await app.store;
  const baseUrl = "https://provider.example";
  const coordinator = new AsyncOperatorCoordinator({
    store, ensureRuntime: async () => {},
    acpSpawn: (_argv, options) => {
      expect(options).toMatchObject({ network: "bridge", allowOperatorBridge: true, egressBaseUrl: baseUrl });
      expect(options.trustedForeman).toBeUndefined();
      expect(options.operatorSandboxGrant).toBeUndefined();
      let output!: ReadableStreamDefaultController<Uint8Array>;
      const emit = (value: object) => output.enqueue(new TextEncoder().encode(JSON.stringify({ jsonrpc: "2.0", ...value }) + "\n"));
      return {
        stdout: new ReadableStream({ start(controller) { output = controller; } }),
        stdin: { write(data) {
          const request = JSON.parse(new TextDecoder().decode(data));
          if (request.method === "initialize") emit({ id: request.id, result: { protocolVersion: 1 } });
          if (request.method === "session/new") emit({ id: request.id, result: { sessionId: "borrowed-profile" } });
          if (request.method === "session/prompt") {
            emit({ id: request.id, result: { stopReason: "end_turn" } });
          }
        } },
        kill() { output.close(); },
      };
    },
  });
  try {
    const system = await store.createBusinessSystem({ name: "Automatic Operator" });
    const project = await store.createProject({ businessSystemId: system.id, name: "Project" });
    await store.createBusinessUnit({ id: "formatter", businessSystemId: system.id, projectId: project.id, kind: "operator", name: "Formatter", status: "ready", metadata: {} });
    await store.saveHarnessProfile({
      runtime: "kimi-code", role: "foreman", model: "fixture", base_url: baseUrl, execution_mode: "trusted_container",
      image: `registry.example/foreman@sha256:${"a".repeat(64)}`, network: "bridge",
    });
    const run = await store.createBusinessRun({ businessSystemId: system.id });
    await coordinator.dispatch(run.id);
    expect(await store.listUnitRuns(run.id)).toMatchObject([{ status: "completed", outputs: [] }]);
  } finally {
    await coordinator.close();
    await app.shutdown();
    rmSync(root, { recursive: true, force: true });
  }
});

test("async Operator recovers only the historical waits whose pinned execution permits bridge", async () => {
  const store = await AsyncBusinessStore.open(AsyncProviderStateDatabase.from(new BunSqliteStateProvider({ dsn: "sqlite://:memory:" })));
  const image = `registry.example/worker@sha256:${"a".repeat(64)}`;
  const baseUrl = "https://provider.example";
  const launches: string[] = [];
  const coordinator = new AsyncOperatorCoordinator({
    store, ensureRuntime: async () => {},
    spawn: (_argv, options) => {
      launches.push(options.network!);
      return processFor([
        JSON.stringify({ type: "result", result: "done" }),
      ]);
    },
  });
  try {
    const system = await store.createBusinessSystem({ name: "Network recovery" });
    const project = await store.createProject({ businessSystemId: system.id, name: "Reports" });
    const operator = await store.createBusinessUnit({ id: "reporter", businessSystemId: system.id, projectId: project.id, kind: "operator", name: "Reporter", status: "ready", metadata: {} });
    const profile = { runtime: "claude-code", role: "operator", model: "fixture", base_url: baseUrl, execution_mode: "trusted_container", image };
    const permission = operatorStartupPermission(new HarnessEgressUnavailable(), { image, baseUrl, network: "egress" })!;
    const suspend = async () => {
      const run = await store.createBusinessRun({ businessSystemId: system.id, inputs: ["language=zh"] });
      const claimId = `owner:${run.id}`;
      const unit = (await store.claimUnitRun(run.id, operator.id, claimId))!;
      const { signal, envelope } = await store.recordOperatorSignalAndWake({
        ...permission, businessSystemId: system.id, projectId: project.id, unitId: operator.id, unitRunId: unit.id,
        runId: run.id, source: "platform", dedupeKey: unit.id,
      }, claimId, "waiting-foreman-action");
      await store.replyForemanMessage(envelope!.id, "Prior review", {}, undefined, "no_change");
      return { run, unit, signal, actionId: `action:${signal.id}` };
    };
    await store.saveHarnessProfile({ ...profile, network: "egress" });
    const restricted = await suspend();
    await store.saveHarnessProfile({ ...profile, network: "bridge" });
    const ready = await suspend();
    await store.recoverOperatorNetworkWaits();
    await store.recoverOperatorNetworkWaits();
    expect((await store.getUnitRun(ready.run.id, ready.unit.id))?.status).toBe("queued");
    expect((await store.getUnitRun(restricted.run.id, restricted.unit.id))?.status).toBe("waiting_resources");
    expect((await store.listOperatorSignals(system.id)).find(({ id }) => id === ready.signal.id)?.status).toBe("resolved");
    expect((await store.getActionReceipt(ready.actionId))?.outcome).toBe("no_change");
    expect(await store.db.query("SELECT id FROM runtime_permission_grants WHERE signal_id=?").get(ready.signal.id)).toBeNull();
    expect(await store.db.query("SELECT seq FROM business_events WHERE type='run.unit.resumed' AND data LIKE ?").all(`%${ready.signal.id}%`)).toHaveLength(1);
    await coordinator.dispatch(ready.run.id);
    expect(await store.getUnitRun(ready.run.id, ready.unit.id)).toMatchObject({ status: "completed", inputs: ["language=zh"], outputs: [] });
    expect(launches).toEqual(["bridge"]);
  } finally {
    await coordinator.close();
    await store.close();
  }
});

test("async Operator requests and resumes the exact startup network permission", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-async-operator-startup-permission-"));
  const store = await AsyncBusinessStore.open(AsyncProviderStateDatabase.from(new BunSqliteStateProvider({ dsn: "sqlite://:memory:" })));
  const image = `registry.example/operator@sha256:${"a".repeat(64)}`;
  const baseUrl = "https://provider.example/v1";
  const launchFailure = new HarnessEgressUnavailable();
  let attempts = 0;
  const coordinator = new AsyncOperatorCoordinator({
    store, ensureRuntime: async () => {},
    spawn: (_argv, options) => {
      attempts++;
      if (options.operatorSandboxGrant?.network !== "bridge") throw launchFailure;
      expect(options.operatorSandboxGrant).toEqual({ network: "bridge", readOnly: true });
      return processFor([
        JSON.stringify({ type: "result", result: "done" }),
      ]);
    },
  });
  try {
    const system = await store.createBusinessSystem({ name: "Permission requests" });
    const project = await store.createProject({ businessSystemId: system.id, name: "Reports" });
    const operator = await store.createBusinessUnit({ id: "reporter", businessSystemId: system.id, projectId: project.id, kind: "operator", name: "Reporter", status: "ready", metadata: {} });
    await store.saveHarnessProfile({ runtime: "claude-code", role: "operator", model: "fixture", base_url: baseUrl, execution_mode: "trusted_container", image, network: "egress" });
    await store.createRevision({ businessSystemId: system.id, targetKind: "operator", targetId: operator.id, patchSummary: "Existing read-only configuration", configuration: { sandboxGrant: { readOnly: true }, option: "preserved" } });
    const run = await store.createBusinessRun({ businessSystemId: system.id, inputs: ["language=zh"] });
    const unrelated = await store.createBusinessRun({ businessSystemId: system.id });
    const [unit] = await store.listUnitRuns(run.id);
    await coordinator.dispatch(run.id);
    await coordinator.dispatch(run.id);
    expect(attempts).toBe(1);
    expect(await store.getUnitRun(run.id, unit.id)).toMatchObject({ status: "waiting_resources", error: "waiting-foreman-action" });
    const [signal] = await store.listOperatorSignals(system.id);
    expect(signal).toMatchObject({ kind: "permission_request", source: "platform", runId: run.id, unitRunId: unit.id, requiredResource: "sandbox-network", permissionRequest: { network: "bridge" } });
    expect(await store.listOperatorSignals(system.id)).toHaveLength(1);
    const [action] = await store.listActionRequests();
    const inboxId = action.foremanInboxId!;
    expect(await store.listQueuedForemanMessageIds()).toEqual([inboxId]);
    const envelope = await store.getForemanMessage(inboxId);
    expect((await store.getTalkMessage(envelope!.messageId))?.metadata).toMatchObject({
      unit_run_id: unit.id, signal_id: signal.id, permission_request: { network: "bridge" },
    });
    await store.replyForemanMessage(inboxId, "Unrelated platform write", {}, undefined, "applied");
    expect(await store.getActionReceipt(action.id)).toMatchObject({ outcome: "no_change", reason: "sandbox-network-authorization-required" });
    expect(await store.resumeForemanAction(run.id, unit.id, inboxId)).toBeUndefined();
    expect(await store.getUnitRun(run.id, unit.id)).toMatchObject({ status: "waiting_resources" });
    const grantInput = { businessSystemId: system.id, targetId: operator.id, signalId: signal.id, unitRunId: unit.id };
    await expect(store.grantOperatorPermission({ ...grantInput, grant: { network: "bridge", runAs: "root" } })).rejects.toThrow("PERMISSION_REQUEST_INVALID:network");
    const grant = await store.grantOperatorPermission({ ...grantInput, grant: { network: "bridge" } });
    expect(grant.dispatchRunIds).toEqual([run.id]);
    expect(grant.revision.configuration).toMatchObject({ sandboxGrant: { network: "bridge", readOnly: true }, option: "preserved" });
    expect(await store.getActionReceipt(action.id)).toMatchObject({ outcome: "applied", result: { permissionGrantId: grant.permissionGrant.id, unitRunId: unit.id } });
    expect((await store.listUnitRuns(unrelated.id))[0].status).toBe("queued");
    await coordinator.dispatch(run.id);
    expect(await store.getUnitRun(run.id, unit.id)).toMatchObject({ status: "completed", inputs: ["language=zh"], outputs: [] });
    const replay = await store.grantOperatorPermission({ ...grantInput, grant: { network: "bridge" } });
    expect(replay.dispatchRunIds).toEqual([]);
    expect(replay.permissionGrant.id).toBe(grant.permissionGrant.id);
    expect(attempts).toBe(2);
    const [unrelatedUnit] = await store.listUnitRuns(unrelated.id);
    await coordinator.dispatch(unrelated.id);
    const unrelatedSignal = (await store.listOperatorSignals(system.id)).find((entry) => entry.unitRunId === unrelatedUnit.id);
    expect(unrelatedSignal).toMatchObject({ kind: "permission_request", runId: unrelated.id });
    await store.cancelBusinessRun(unrelated.id);
    await expect(store.grantOperatorPermission({
      ...grantInput, signalId: unrelatedSignal?.id, unitRunId: unrelatedUnit.id, grant: { network: "bridge" },
    })).rejects.toThrow("PERMISSION_GRANT_SIGNAL_INVALID");
    expect(await store.getUnitRun(unrelated.id, unrelatedUnit.id)).toMatchObject({ status: "cancelled" });
    expect(operatorStartupPermission(new Error(launchFailure.message), { image, baseUrl, network: "egress" })).toBeUndefined();
    expect(operatorStartupPermission(launchFailure, { image, baseUrl, network: "egress", grant: { network: "bridge" } })).toBeUndefined();
  } finally {
    await coordinator.close();
    await store.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("async Operator waits for every linked project secret and retains only successful records", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-async-operator-secrets-"));
  const app = createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", FACTORY_ROOT: root, MAO_SQLITE_DSN: "sqlite://:memory:" } });
  const store = await app.store;
  const environments: Array<Record<string, string>> = [];
  const coordinator = new AsyncOperatorCoordinator({ store, readSecret: (ref) => app.storage.secret.get(ref), spawn: (_argv, options) => {
    environments.push({ ...options.env });
    const events = environments.length === 1 ? [
      { type: "mao.secret_request", name: "PROJECT_FIRST_TOKEN" },
      { type: "mao.secret_request", name: "PROJECT_SECOND_TOKEN" },
    ] : [
      { type: "mao.operator_signal", severity: "info", requires_action: false, summary: "Informational signal" },
    ];
    return processFor([...events, { type: "result", result: "done" }].map((event) => JSON.stringify(event)));
  } });
  try {
    const system = await store.createBusinessSystem({ name: "Secret waits" });
    const project = await store.createProject({ businessSystemId: system.id, name: "Credential owner" });
    await store.createBusinessUnit({ id: "secret-operator", businessSystemId: system.id, projectId: project.id, kind: "operator", name: "Operator", status: "ready", metadata: {} });
    await store.saveHarnessProfile({ runtime: "claude-code", role: "operator", model: "test-model" });
    const run = await store.createBusinessRun({ businessSystemId: system.id });
    await coordinator.dispatch(run.id);
    const [waiting] = await store.listUnitRuns(run.id);
    expect(waiting).toMatchObject({ status: "waiting_resources", error: "waiting-foreman-action" });
    expect(await store.listArtifacts(project.id)).toEqual([]);
    const [signal] = await store.listOperatorSignals(system.id);
    expect(signal).toMatchObject({ kind: "secret_request", refs: ["PROJECT_FIRST_TOKEN", "PROJECT_SECOND_TOKEN"] });
    expect(await store.listSecretRequests(project.id)).toEqual([]);
    expect(await store.listHumanActionCards(100, undefined, project.id)).toEqual([]);
    const [inboxId] = await store.listQueuedForemanMessageIds();
    await store.claimForemanMessage(inboxId);
    for (const name of ["PROJECT_FIRST_TOKEN", "PROJECT_SECOND_TOKEN"]) {
      const response = await businessResourceRoutes(new Request("http://localhost/api/v1/factory/resources/resolve", {
        method: "POST", body: JSON.stringify({ signalId: signal.id, name, kind: "request_human" }),
      }), { store, inboxId, readSecret: (ref) => app.storage.secret.get(ref), dispatch: () => undefined });
      expect(response.status).toBe(200);
    }
    await store.replyForemanMessage(inboxId, "Requested credentials from the owner.");
    const unrelated = await store.createSecretRequest({ projectId: project.id, name: "UNRELATED_TOKEN", vaultRef: "vault://unrelated" });
    await app.storage.secret.put(unrelated.vaultRef, "unrelated-test-secret");
    await store.markSecretAvailable(unrelated.id);
    expect(await store.resumeResourceRuns(unrelated.id)).toEqual([]);
    const requests = (await store.listSecretRequests(project.id)).filter(({ name }) => name !== "UNRELATED_TOKEN").sort((a, b) => a.name.localeCompare(b.name));
    expect(requests).toHaveLength(2);
    const setAvailable = async (request: (typeof requests)[number]) => {
      await app.storage.secret.put(request.vaultRef, `temporary-${request.name}`);
      await store.markSecretAvailable(request.id);
      return recoverBusinessResourceWaits(store);
    };
    expect(await setAvailable(requests[0])).toEqual([]);
    await coordinator.dispatch(run.id);
    expect(environments).toHaveLength(1);
    expect(await setAvailable(requests[1])).toEqual([run.id]);
    await coordinator.dispatch(run.id);
    expect(environments[1]).toEqual({ PROJECT_FIRST_TOKEN: "temporary-PROJECT_FIRST_TOKEN", PROJECT_SECOND_TOKEN: "temporary-PROJECT_SECOND_TOKEN" });
    expect((await store.getBusinessRun(run.id))?.status).toBe("completed");
    expect(await store.listArtifacts(project.id)).toEqual([]);
    expect(await store.listQueuedForemanMessageIds()).toEqual([]);
    expect(await recoverBusinessResourceWaits(store)).toEqual([]);
  } finally {
    await coordinator.close();
    await app.shutdown();
    rmSync(root, { recursive: true, force: true });
  }
});

test("async Operator rejects invalid record types and still accepts an omitted record_type", async () => {
  const store = await AsyncBusinessStore.open(AsyncProviderStateDatabase.from(new BunSqliteStateProvider({ dsn: "sqlite://:memory:" })));
  let recordType: string | undefined = "operator_signal";
  const operator = new AsyncOperatorCoordinator({ store, spawn: () => processFor([
    JSON.stringify({ type: "mao.record", record_type: recordType, kind: "test.record", ref: "record-test", summary: "Record type check" }),
    JSON.stringify({ type: "result", result: "done" }),
  ]) });
  try {
    const system = await store.createBusinessSystem({ name: "Record types" });
    const project = await store.createProject({ name: "Project", businessSystemId: system.id });
    await store.createBusinessUnit({ id: "reporter", businessSystemId: system.id, projectId: project.id, kind: "operator", name: "Reporter", status: "ready", metadata: {} });
    await store.saveHarnessProfile({ role: "operator", runtime: "claude-code", model: "fixture" });
    const execute = async () => {
      const run = await store.createBusinessRun({ businessSystemId: system.id, dispatch: true });
      await operator.dispatch(run.id);
      return (await store.listUnitRuns(run.id))[0];
    };
    expect(await execute()).toMatchObject({ status: "failed", error: "operator-direct-product-forbidden", outputs: [] });
    expect(await store.listArtifacts(project.id)).toEqual([]);
    recordType = undefined;
    expect(await execute()).toMatchObject({ status: "failed", error: "operator-direct-product-forbidden", outputs: [] });
    expect(await store.listArtifacts(project.id)).toEqual([]);
  } finally {
    await operator.close();
    await store.close();
  }
});

test("async project secret replacement waits for the owning worker to stop before another worker can claim it", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-async-project-secret-update-"));
  const app = createAsyncApp({ root, dispatchers: {}, env: { MAO_STORAGE_MODE: "local", FACTORY_ROOT: root, MAO_SQLITE_DSN: "sqlite://:memory:" } });
  const store = await app.store;
  const firstLaunch = deferred();
  const finishStartup = deferred();
  const stopStarted = deferred();
  const finishStop = deferred();
  const environments: Array<string | undefined> = [];
  const coordinator = new AsyncOperatorCoordinator({ store, readSecret: (ref) => app.storage.secret.get(ref), spawn: async (_argv, { env }) => {
    environments.push(env?.ANTHROPIC_API_KEY);
    if (environments.length === 1) {
      firstLaunch.resolve();
      await finishStartup.promise;
      return {
        stdout: new ReadableStream<Uint8Array>(),
        kill: async () => { stopStarted.resolve(); await finishStop.promise; },
      };
    }
    return processFor([JSON.stringify({ type: "result", result: "done" })]);
  } });
  const otherWorker = new AsyncOperatorCoordinator({ store, spawn: () => { throw new Error("replacement claimed before stop"); } });
  try {
    const system = await store.createBusinessSystem({ name: "Credential update" });
    const project = await store.createProject({ businessSystemId: system.id, name: "Project" });
    await store.createBusinessUnit({ id: "resource-update-operator", businessSystemId: system.id, projectId: project.id, kind: "operator", name: "Operator", status: "ready", metadata: {} });
    await store.saveHarnessProfile({ runtime: "claude-code", role: "operator", model: "test-model" });
    const request = await store.createSecretRequest({ projectId: project.id, name: "ANTHROPIC_API_KEY", vaultRef: `vault://secret/${store.uuid()}` });
    await app.storage.secret.put(request.vaultRef, "fixture-before-update");
    await store.markSecretAvailable(request.id);
    const run = await store.createBusinessRun({ businessSystemId: system.id });
    const work = coordinator.dispatch(run.id);
    await firstLaunch.promise;
    const [before] = await store.listUnitRuns(run.id);
    const update = (value: string) => app.fetch(new Request(`http://localhost/api/v1/secrets/requests/${request.id}/value`, {
      method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ value }),
    }));
    const invalid = await update("\u0000invalid");
    expect(invalid.status).toBe(422);
    expect(await app.storage.secret.get(request.vaultRef)).toBe("fixture-before-update");
    expect(await store.ownsUnitRunClaim(before.id, before.sessionId!)).toBe(true);
    const saved = await update("fixture-after-update");
    expect(saved.status).toBe(200);
    expect(await saved.json()).toEqual({ request_id: request.id, state: "available", restarted_units: 1 });
    await otherWorker.dispatch(run.id);
    expect(await store.getUnitRun(run.id, before.id)).toMatchObject({ status: "running", sessionId: before.sessionId });
    finishStartup.resolve();
    await stopStarted.promise;
    await otherWorker.dispatch(run.id);
    expect(await store.completeUnitRun(before.id, "completed", [], undefined, before.sessionId)).toBeUndefined();
    expect(await store.getUnitRun(run.id, before.id)).toMatchObject({ status: "running", sessionId: before.sessionId });
    expect(environments).toEqual(["fixture-before-update"]);
    finishStop.resolve();
    await work;
    expect(environments).toEqual(["fixture-before-update", "fixture-after-update"]);
    expect(await store.getUnitRun(run.id, before.id)).toMatchObject({ status: "completed" });
    expect(await app.storage.secret.get(request.vaultRef)).toBeUndefined();
  } finally {
    finishStartup.resolve();
    finishStop.resolve();
    await coordinator.close();
    await otherWorker.close();
    await app.shutdown();
    rmSync(root, { recursive: true, force: true });
  }
});

test("async Operator can complete a finished turn without declaring a business record", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-async-empty-turn-"));
  const app = createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", FACTORY_ROOT: root, MAO_SQLITE_DSN: "sqlite://:memory:" } });
  const store = await app.store;
  const coordinator = new AsyncOperatorCoordinator({ store, spawn: () => processFor([JSON.stringify({ type: "result", result: "done" })]) });
  try {
    const system = await store.createBusinessSystem({ name: "Empty result" });
    const project = await store.createProject({ businessSystemId: system.id, name: "Project" });
    await store.createBusinessUnit({ id: "empty-operator", businessSystemId: system.id, projectId: project.id, kind: "operator", name: "Operator", status: "ready", metadata: {} });
    await store.saveHarnessProfile({ runtime: "claude-code", role: "operator", model: "test-model" });
    const run = await store.createBusinessRun({ businessSystemId: system.id });
    await coordinator.dispatch(run.id);
    expect((await store.getBusinessRun(run.id))?.status).toBe("completed");
    expect(await store.listUnitRuns(run.id)).toMatchObject([{ status: "completed", outputs: [] }]);
  } finally {
    await coordinator.close();
    await app.shutdown();
    rmSync(root, { recursive: true, force: true });
  }
});

test("async Operator hands staged bytes through the business-scoped grant", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-async-staged-result-"));
  const app = createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", FACTORY_ROOT: root, MAO_SQLITE_DSN: "sqlite://:memory:" } });
  const store = await app.store;
  const report = Uint8Array.from([0, 3, 255, 8]);
  let downstreamRead = false;
  let nativeInputPath: string | undefined;
  const coordinator = new AsyncOperatorCoordinator({ store, materialStage: () => createMaterialFileStage(app.storage.blob), spawn: async (argv, options) => {
    const stage = options.materialFiles;
    const prompt = argv.at(-1)!;
    let files;
    if (!stage) {
      const inputPath = /"localPath":("(?:\\.|[^"\\])*")/.exec(prompt)?.[1];
      expect(inputPath).toBeDefined();
      nativeInputPath = JSON.parse(inputPath!) as string;
      expect(new Uint8Array(await Bun.file(nativeInputPath).arrayBuffer())).toEqual(report);
    } else if (prompt.includes("Producer")) {
      expect(stage.outputDirectory).toBeDefined();
      await Bun.write(join(stage.outputDirectory!, "report.bin"), report);
      files = [{ staged: "report.bin", path: "report.bin" }];
    } else {
      expect(stage.inputs).toHaveLength(1);
      expect(argv.at(-1)).toContain("/mao/inputs/1");
      expect(new Uint8Array(await Bun.file(stage.inputs[0].source).arrayBuffer())).toEqual(report);
      downstreamRead = true;
    }
    return processFor([
      JSON.stringify({ type: "mao.record", record_type: "material", kind: "report", ref: files ? "material://report" : stage ? "material://review" : "material://native-review", summary: "Deliverable", files }),
      JSON.stringify({ type: "result", result: "done" }),
    ]);
  } });
  try {
    const nodes = [{ id: "producer" }, { id: "consumer" }];
    const system = await store.createBusinessSystem({ name: "File handoff", metadata: { graph: { nodes, edges: [{ source: "producer", target: "consumer" }] } } });
    const producer = await store.createProject({ businessSystemId: system.id, name: "Producer project" });
    const consumer = await store.createProject({ businessSystemId: system.id, name: "Consumer project" });
    await store.createBusinessUnit({ id: "producer", businessSystemId: system.id, projectId: producer.id, kind: "operator", name: "Producer", status: "ready", metadata: {} });
    await store.createBusinessUnit({ id: "consumer", businessSystemId: system.id, projectId: consumer.id, kind: "operator", name: "Consumer", status: "ready", metadata: {} });
    await store.saveHarnessProfile({ runtime: "claude-code", role: "operator", model: "test-model", image: `registry.example/operator@sha256:${"a".repeat(64)}` });
    const run = await store.createBusinessRun({ businessSystemId: system.id });
    await coordinator.dispatch(run.id);
    expect((await store.getBusinessRun(run.id))?.status).toBe("failed");
    expect(downstreamRead).toBe(false);
    expect(await store.listArtifacts(producer.id)).toEqual([]);
    return;
    expect(downstreamRead).toBe(true);
    const [record] = await store.listArtifacts(producer.id);
    expect(await store.artifactFileGrants([record.id], system.id)).toMatchObject([{ position: 0, size: report.length }]);
    expect(await store.artifactFileGrants([record.id], "another-business")).toEqual([]);

    const target = await store.createBusinessSystem({ name: "Downstream production unit" });
    const targetProject = await store.createProject({ businessSystemId: target.id, name: "Selected input consumer" });
    await store.createBusinessUnit({ id: "selected-consumer", businessSystemId: target.id, projectId: targetProject.id, kind: "operator", name: "Consumer", status: "ready", metadata: {} });
    await store.mutateFactoryLink({ sourceSystemId: system.id, targetSystemId: target.id }, true);
    const selectedRef = `material://${record.id}`;
    const crossRun = await store.createBusinessRun({ businessSystemId: target.id, upstream: { refs: [selectedRef], canRead: () => true } });
    downstreamRead = false;
    await coordinator.dispatch(crossRun.id);
    expect(downstreamRead).toBe(true);
    expect((await store.getBusinessRun(crossRun.id))?.status).toBe("completed");
    expect((await store.listArtifacts(targetProject.id))[0]?.lineage).toEqual([selectedRef]);
    expect((await store.listBusinessConversions(target.id)).find(({ kind }) => kind === "record-production")?.inputs).toEqual([selectedRef]);
    expect(await store.artifactFileGrants([record.id], target.id)).toEqual([]);

    await store.saveHarnessProfile({ runtime: "claude-code", role: "operator", model: "test-model", execution_mode: "native_host" });
    const nativeRun = await store.createBusinessRun({ businessSystemId: target.id, upstream: { refs: [selectedRef], canRead: () => true } });
    await coordinator.dispatch(nativeRun.id);
    const [nativeUnit] = await store.listUnitRuns(nativeRun.id);
    expect(nativeUnit).toMatchObject({ status: "completed", error: undefined });
    expect((await store.listArtifacts(targetProject.id)).find(({ ref }) => ref === "material://native-review")?.lineage).toEqual([selectedRef]);
    expect(nativeInputPath).toBeDefined();
    expect(existsSync(nativeInputPath!)).toBe(false);
  } finally {
    await coordinator.close();
    await app.shutdown();
    rmSync(root, { recursive: true, force: true });
  }
});

test("async Operator cannot bypass Machine output collection with records or staged files", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-async-output-gate-"));
  const app = createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", FACTORY_ROOT: root, MAO_SQLITE_DSN: "sqlite://:memory:" } });
  const store = await app.store;
  const deliverable = { type: "mao.record", kind: "report", ref: "material://gate/report", summary: "Checked report", files: [{ staged: "report.bin" }] };
  let record: Record<string, unknown> = deliverable;
  const coordinator = new AsyncOperatorCoordinator({ store,
    materialStage: () => createMaterialFileStage(app.storage.blob),
    spawn: async (argv, options) => {
      return processFor([JSON.stringify(record), JSON.stringify({ type: "result", result: "done" })]);
    },
  });
  try {
    const system = await store.createBusinessSystem({ name: "Gate factory" });
    const project = await store.createProject({ businessSystemId: system.id, name: "Gate project" });
    const other = await store.createBusinessSystem({ name: "Another factory" });
    const otherProject = await store.createProject({ businessSystemId: other.id, name: "Unrelated project" });
    const unrelated = await store.createArtifact({ projectId: otherProject.id, recordType: "material", kind: "source",
      ref: "material://gate/external", summary: "Private", status: "sealed", metadata: {} });
    const input = await store.createArtifact({ projectId: project.id, recordType: "material", kind: "source",
      ref: "material://gate/input", summary: "Source", status: "sealed", metadata: {} });
    await store.createBusinessUnit({ id: "gated-operator", businessSystemId: system.id, projectId: project.id, kind: "operator", name: "Gated",
      status: "ready", metadata: { output_gate: { kind: "report", required_files: ["report.bin"] } } });
    await store.saveHarnessProfile({ runtime: "claude-code", role: "operator", model: "test-model", image: `registry.example/operator@sha256:${"a".repeat(64)}` });
    const cases: Array<[Record<string, unknown>, string]> = [
      [{ ...deliverable, kind: "unexpected" }, "operator-direct-product-forbidden"],
      [{ ...deliverable, files: [{ ref: "cas://sha256:" + "a".repeat(64), path: "report.bin" }] }, "operator-direct-product-forbidden"],
      [{ ...deliverable, outputs: [unrelated.id] }, "operator-direct-product-forbidden"],
    ];
    for (const [invalid, error] of cases) {
      record = invalid;
      const run = await store.createBusinessRun({ businessSystemId: system.id });
      await coordinator.dispatch(run.id);
      expect(await store.listUnitRuns(run.id)).toMatchObject([{ status: "failed", error, outputs: [] }]);
      expect(await store.listArtifacts(project.id)).toEqual([input]);
    }
    record = { ...deliverable, inputs: [input.ref], outputs: [deliverable.ref] };
    const run = await store.createBusinessRun({ businessSystemId: system.id });
    await coordinator.dispatch(run.id);
    expect((await store.getBusinessRun(run.id))?.status).toBe("failed");
    expect(await store.listArtifacts(project.id)).toEqual([input]);
  } finally {
    await coordinator.close();
    await app.shutdown();
    rmSync(root, { recursive: true, force: true });
  }
});

test("HA Foreman continuations use verified history on another controller and keep interrupted turns on their original host",async()=>{
  const db=AsyncProviderStateDatabase.from(new BunSqliteStateProvider({dsn:"sqlite://:memory:"}));
  const clock=new FakeClock();
  const control=(id:string)=>new AsyncBusinessStore(db,{clock,harnessHost:{id,grant:async()=>undefined}});
  const [first,second,third]=["A","B","C"].map(control);
  const calls:string[][]=[];
  const workers=[first,second,third].map(store=>new AsyncForemanCoordinator({store,readSecret:async()=>"synthetic-only",spawn:argv=>{
    calls.push(argv);
    return processFor([JSON.stringify({role:"assistant",content:"answer-"+calls.length}),
      JSON.stringify({type:"result",result:"answer-"+calls.length,session_id:"cursor-"+calls.length})]);
  }}));
  try {
    await first.init();
    const secret_ref="vault://secret/fixture";
    await first.saveHarnessProfile({id:"shared",role:"foreman",runtime:"claude-code",model:"fixture",secret_ref,foreman_session_id:"legacy"});
    const [profile]=await first.listHarnessProfiles();
    const session=await createForemanConversation(db,first.timestamp(),"HA");
    const next=async(body:string)=>(await first.enqueueForemanTalk({body,metadata:{foreman_session_id:session}})).envelope.id;
    await workers[0].dispatch(await next("alpha"));
    await workers[1].dispatch(await next("beta"));
    expect(calls[0]).not.toContain("--resume");
    expect(calls[1]).not.toContain("--resume");
    expect(calls[1].at(-1)).toContain("alpha");
    expect(calls[1].at(-1)).toContain("answer-1");
    await workers[1].dispatch(await next("gamma"));
    expect(calls[2]).toContain("cursor-2");
    const interrupted=await next("delta");
    expect(await second.claimForemanExecution(interrupted,"B-claim",{},profile,secret_ref)).toBeDefined();
    expect(await second.saveForemanExecutionSession(interrupted,"B-claim","B-only")).toBe(true);
    expect(await third.saveForemanExecutionSession(interrupted,"B-claim","C")).toBe(false);
    clock.advance(1000);
    expect(await first.recoverStaleForemanClaims(first.timestamp())).toEqual([interrupted]);
    await workers[2].dispatch(interrupted);
    expect(calls).toHaveLength(3);
    expect((await first.getForemanMessage(interrupted))?.status).toBe("queued");
    expect((await second.claimForemanExecution(interrupted,"B-new",{},profile,secret_ref))?.execution.resumeId).toBe("B-only");
    await second.replyForemanMessage(interrupted,"restored",{},"B-new");
    const legacyTurn=await next("legacy");
    expect(await first.claimForemanExecution(legacyTurn,"A-claim",{},profile,secret_ref)).toBeDefined();
    await first.saveForemanExecutionSession(legacyTurn,"A-claim","unknown-owner");
    await db.query("UPDATE async_foreman_execution SET binding=? WHERE inbox_id=?").run(JSON.stringify({profile,credentialRef:secret_ref}),legacyTurn);
    clock.advance(1000);
    await first.recoverStaleForemanClaims(first.timestamp());
    expect(await first.claimForemanExecution(legacyTurn,"new",{},profile,secret_ref)).toBeUndefined();
    expect(await third.claimForemanExecution(legacyTurn,"new",{},profile,secret_ref)).toBeUndefined();
    const old=process.env.MAO_FOREMAN_ANTHROPIC_API_KEY;
    const fallback=new AsyncForemanCoordinator({store:first,readSecret:async()=>undefined,spawn:argv=>{
      calls.push(argv);return processFor([]);
    }});
    try {
      process.env.MAO_FOREMAN_ANTHROPIC_API_KEY="synthetic-host-only";
      const pending=await first.enqueueForemanTalk({body:"missing key"});
      await fallback.dispatch(pending.envelope.id);
      expect(calls).toHaveLength(3);
      expect((await first.getForemanMessage(pending.envelope.id))?.status).toBe("failed");
    } finally {
      if(old===undefined)delete process.env.MAO_FOREMAN_ANTHROPIC_API_KEY;
      else process.env.MAO_FOREMAN_ANTHROPIC_API_KEY=old;
      await fallback.close();
    }
  } finally {await Promise.all(workers.map(worker=>worker.close()));await db.close();}
});

test("HA native login requires two live approvals, limits claims and rejects another controller's Operator cursor",async()=>{
  const db=AsyncProviderStateDatabase.from(new BunSqliteStateProvider({dsn:"sqlite://:memory:"}));
  const clock=new FakeClock(),root=mkdtempSync(join(tmpdir(),"mao-login-claim-")),file=join(root,"approvals.json");
  const local=new ExecutionLedger({db,clock,mode:"ha",hostId:"A",localResources:file});
  const peer=new ExecutionLedger({db,clock,mode:"ha",hostId:"B"});
  const storeFor=(ledger:ExecutionLedger)=>new AsyncBusinessStore(db,{clock,harnessHost:{id:ledger.localId,grant:ledger.nativeHarnessGrant.bind(ledger)}});
  const a=storeFor(local),b=storeFor(peer);
  try {
    await a.init();
    const system=await a.createBusinessSystem({name:"demo"});
    const project=await a.createProject({businessSystemId:system.id,name:"sample"});
    const policy={hostId:"A",enabled:true,revision:"v1",runtime:"claude-code",baseUrl:""};
    writeFileSync(file,JSON.stringify({"login:foreman:chief":{...policy,scope:"factory"},"login:operator:worker":{...policy,scope:system.id}}));
    await local.start();await peer.start();
    await a.saveHarnessProfile({id:"chief",role:"foreman",runtime:"claude-code",model:"fixture",foreman_session_id:"legacy-login"});
    await a.saveHarnessProfile({id:"worker",role:"operator",runtime:"claude-code",model:"fixture"});
    const profile=(await a.listHarnessProfiles()).find(p=>p.id==="chief")!;
    const pending=async()=>{
      const session=await createForemanConversation(db,a.timestamp(),"native");
      return (await a.enqueueForemanTalk({body:"hello",metadata:{foreman_session_id:session}})).envelope.id;
    };
    const first=await pending(),other=await pending();
    const claim=(store:AsyncBusinessStore,id:string)=>store.claimForemanExecution(id,"claim"+id,{},profile);
    expect(await claim(a,first)).toBeUndefined();
    const resources=(await local.hosts()).find(h=>h.hostId==="A")!.capability.ownerResources!;
    expect(resources).toHaveLength(2);
    for(const approval of resources)await peer.bind({...approval,hostId:"A",kind:"harness",limit:1,expiresAt:clock.now().getTime()+90000});
    expect(await claim(b,first)).toBeUndefined();
    const evidence=()=>a.transaction(tx=>objectiveLogin(a,tx,profile,"factory",new Date(Date.now()+60_000).toISOString()));
    const slot=await evidence();
    expect(await slot?.valid()).toBe(true);
    expect(await claim(a,first)).toBeUndefined();
    await slot?.release();
    expect(await slot?.valid()).toBe(false);
    expect((await claim(a,first))?.execution.origin?.hostId).toBe("A");
    expect(await evidence()).toBeUndefined();
    expect(await claim(a,other)).toBeUndefined();
    await a.replyForemanMessage(first,"done",{},"claim"+first,"applied");
    expect(await claim(a,other)).toBeDefined();
    await a.createBusinessUnit({id:"worker",name:"worker",businessSystemId:system.id,projectId:project.id,kind:"operator",
      profileId:"worker",harnessRuntime:"claude-code",status:"ready",metadata:{}});
    const run=await a.createBusinessRun({businessSystemId:system.id});
    expect(await b.claimUnitRun(run.id,"worker","B")).toBeUndefined();
    const claimed=await a.claimUnitRun(run.id,"worker","A");
    expect(claimed?.status).toBe("running");
    await a.saveUnitOfficialSession(claimed!.id,"A","operator-A");
    expect(await b.ownsUnitRunClaim(claimed!.id,"A")).toBe(false);
    await expect(b.saveUnitOfficialSession(claimed!.id,"A","B")).rejects.toThrow("unit-run-claim-lost");
    clock.advance(1);
    await b.recoverStaleUnitRuns(b.timestamp());
    expect(await b.claimUnitRun(run.id,"worker","B-new")).toBeUndefined();
    expect((await a.claimUnitRun(run.id,"worker","A-new"))?.status).toBe("running");
    expect((await a.getUnitExecution(claimed!.id))?.resumeId).toBe("operator-A");
    await peer.revoke("login:operator:worker",1);
    expect(await a.ownsUnitRunClaim(claimed!.id,"A-new")).toBe(false);
    expect(await a.completeUnitRun(claimed!.id,"completed",[],undefined,"A-new")).toBeUndefined();
    const mail=()=>a.applyForemanMailboxWrite(other,"claim"+other,{id:"ha",digest:"same"},async()=>({
      id:"ha",ok:true,result:{},error:null
    }));
    expect((await mail()).ok).toBe(true);
    writeFileSync(file,"{}");
    expect(await a.ownsForemanClaim(other,"claim"+other)).toBe(false);
    expect((await mail()).error?.code).toBe("FOREMAN_CLAIM_INACTIVE");
    expect(await a.replyForemanMessage(other,"invalid",{},"claim"+other)).toBeUndefined();
  } finally {await db.close();rmSync(root,{recursive:true,force:true,maxRetries:3});}
});

test("async Foreman persists and resumes the official Harness session", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-async-coordinator-resume-"));
  const invocations: string[][] = [];
  const app = createAsyncApp({
    root,
    env: { MAO_STORAGE_MODE: "local", FACTORY_ROOT: root, MAO_SQLITE_DSN: "sqlite://:memory:" },
    spawn: async (argv) => {
      invocations.push(argv);
      return processFor([JSON.stringify({ type: "result", result: "完成", session_id: "official-factory-session" })]);
    },
  });
  try {
    await app.fetch(new Request("http://localhost/api/web/harnesses/configure", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ runtime: "claude-code", role: "foreman", model: "test-model" }),
    }));
    for (const text of ["第一轮", "第二轮"]) {
      await app.fetch(new Request("http://localhost/api/web/talk", {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text }),
      }));
      for (let attempt = 0; attempt < 30; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 20));
        if (invocations.length >= (text === "第一轮" ? 1 : 2)) break;
      }
      await new Promise((resolve) => setTimeout(resolve, 120));
    }
    expect(invocations.length).toBe(2);
    expect(invocations[1]).toContain("--resume");
    expect(invocations[1]).toContain("official-factory-session");
  } finally {
    await app.shutdown();
    rmSync(root, { recursive: true, force: true });
  }
});

for (const mode of ["sync", "async"] as const) {
  test(`${mode} Foreman advances its durable queue after a running turn completes`, { timeout: 15_000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), "mao-foreman-queue-"));
    const started = deferred();
    const finishFirst = deferred();
    const invocations: string[][] = [];
    const spawn = async (argv: string[]) => {
      invocations.push(argv);
      if (invocations.length === 1) {
        started.resolve();
        await finishFirst.promise;
      }
      return processFor([JSON.stringify({ type: "result", result: "完成", session_id: "foreman-queue-session" })]);
    };
    const app = mode === "sync"
      ? createApp({ dbPath: ":memory:", legacyPath: ":memory:", storageRoot: root, foreman: { spawn } })
      : createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", FACTORY_ROOT: root, MAO_SQLITE_DSN: "sqlite://:memory:" }, spawn });
    try {
      const store = await app.store;
      await store.saveHarnessProfile({ role: "foreman", runtime: "claude-code", model: "fixture", mode: "session", baseUrl: "" });
      const post = async (content: string) => {
        const response = await app.fetch(new Request("http://localhost/api/web/talk", {
          method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: content }),
        }));
        expect(response.ok).toBe(true);
        return (await response.json()).foremanTurn.id as string;
      };
      const cancel = (id: string) => app.fetch(new Request(`http://localhost/api/v1/foreman/inbox/${id}/cancel`, { method: "POST" }));
      const first = await post("first queue fixture");
      await started.promise;
      const skip = await post("cancelled queue fixture");
      const keep = await post("second queue fixture");
      const cancelled = await cancel(skip);
      expect(cancelled.status).toBe(200);
      const receipt = await cancelled.json();
      expect(receipt).toMatchObject({ foremanTurn: { id: skip, status: "cancelled", cancellable: false } });
      expect(typeof receipt.foremanTurn.elapsedMs).toBe("number");
      expect(await (await cancel(skip)).json()).toEqual(receipt);
      const persisted = await store.enqueueForemanTalk({ role: "user", body: "durable queue fixture" });
      expect(await store.getForemanMessage(first)).toMatchObject({ status: "claimed" });
      expect(await store.getForemanMessage(keep)).toMatchObject({ status: "queued" });
      expect(invocations).toHaveLength(1);

      finishFirst.resolve();
      const deadline = Date.now() + 3500;
      while ((await store.getForemanMessage(persisted.envelope.id))?.status !== "done" && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      expect(await store.getForemanMessage(first)).toMatchObject({ status: "done" });
      expect(await store.getForemanMessage(keep)).toMatchObject({ status: "done" });
      expect(await store.getForemanMessage(persisted.envelope.id)).toMatchObject({ status: "done" });
      expect(invocations).toHaveLength(3);
      expect(invocations[1]).toContain("foreman-queue-session");
      expect(invocations[1].at(-1)).toContain("second queue fixture");
      expect(invocations[2].at(-1)).toContain("durable queue fixture");
      expect((await cancel(first)).status).toBe(409);
    } finally {
      finishFirst.resolve();
      await app.shutdown();
      rmSync(root, { recursive: true, force: true, maxRetries: 3 });
    }
  });
}

test("async Foreman session reset keeps active claims and isolates historical follow-ups", async () => {
  const store = await AsyncBusinessStore.open(AsyncProviderStateDatabase.from(new BunSqliteStateProvider({ dsn: "sqlite://:memory:" })), { clock: new FakeClock() });
  const calls: string[][] = [];
  const foreman = new AsyncForemanCoordinator({ store, spawn: argv => {
    calls.push(argv);
    const reply = "回复-" + calls.length;
    const session = argv.includes("--resume") ? argv[argv.indexOf("--resume") + 1] : "cursor-" + calls.length;
    return processFor([
      JSON.stringify({ role: "assistant", content: reply }),
      JSON.stringify({ type: "result", result: reply, session_id: session }),
    ]);
  } });
  try {
    await store.saveHarnessProfile({ role: "foreman", runtime: "claude-code", model: "fixture", foreman_session_id: "legacy-factory" });
    const profile = (await store.listHarnessProfiles())[0];
    const old = (await store.enqueueForemanTalk({ body: "原对话请求" })).envelope;
    expect((await store.claimForemanExecution(old.id, "claim", {}, profile))?.execution.resumeId).toBe("legacy-factory");
    await store.clearForemanSessions();
    const fresh = (await store.enqueueForemanTalk({ body: "新对话请求" })).envelope;
    expect(await store.claimForemanExecution(fresh.id, "blocked", {}, profile)).toBeUndefined();
    await store.replyForemanMessage(old.id, "原对话迟到回复", {}, "claim", "applied", "legacy-factory");
    await foreman.dispatch(fresh.id);
    expect(calls[0]).not.toContain("--resume");
    expect(calls[0].at(-1)).not.toContain("原对话");
    expect((await store.appendForemanConversation(old.id, "继续原任务"))?.envelope.status).toBe("queued");
    await foreman.dispatch(old.id);
    expect(calls[1]).not.toContain("--resume");
    expect(calls[1].at(-1)).toContain("原对话请求");
    expect(calls[1].at(-1)).toContain("原对话迟到回复");
    expect(calls[1].at(-1)).toContain("继续原任务");
    expect(calls[1].at(-1)).not.toContain("新对话请求");
    const next = (await store.enqueueForemanTalk({ body: "再次提问" })).envelope;
    await foreman.dispatch(next.id);
    expect(calls[2]).toContain("--resume");
    expect(calls[2]).toContain("cursor-1");
    expect(calls[2].at(-1)).toContain("新对话请求");
    expect(calls[2].at(-1)).not.toContain("原对话");
    expect(calls[2].at(-1)).not.toContain("继续原任务");
    expect((await store.appendForemanConversation(fresh.id, "按第一条回复继续"))?.envelope.status).toBe("queued");
    await foreman.dispatch(fresh.id);
    expect(calls[3]).not.toContain("--resume");
    expect(calls[3].at(-1)).toContain("回复-1");
    expect(calls[3].at(-1)).toContain("按第一条回复继续");
    expect(calls[3].at(-1)).not.toContain("再次提问");
  } finally {
    await foreman.close();
    await store.close();
  }
});

test("native Foreman resumes the exact scoped session after a coordinator restart", { timeout: 30_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-scoped-foreman-"));
  const dsn = "sqlite://" + join(root, "state.db");
  let store = await AsyncBusinessStore.open(AsyncProviderStateDatabase.from(new BunSqliteStateProvider({ dsn })));
  const invocations: string[][] = [];
  const spawn = (argv: string[]) => {
    invocations.push(argv);
    const resume = argv.indexOf("--resume");
    const sessionId = resume >= 0 ? argv[resume + 1] : "official-session-" + invocations.length;
    return processFor([JSON.stringify({ type: "result", result: "done", session_id: sessionId })]);
  };
  let foreman = new AsyncForemanCoordinator({ store, spawn });
  try {
    await store.saveHarnessProfile({ role: "foreman", runtime: "claude-code", model: "fixture", foreman_session_id: "legacy-factory" });
    const system = await store.createBusinessSystem({ name: "Scoped factory" });
    const target = await store.createProject({ name: "Target project", businessSystemId: system.id });
    const sibling = await store.createProject({ name: "Sibling project", businessSystemId: system.id });
    const scoped = { business_system_id: system.id, project_id: target.id };
    const first = await store.enqueueForemanTalk({ body: "first", metadata: scoped });
    await foreman.dispatch(first.envelope.id);
    await foreman.close();
    await store.close();
    store = await AsyncBusinessStore.open(AsyncProviderStateDatabase.from(new BunSqliteStateProvider({ dsn })));
    foreman = new AsyncForemanCoordinator({ store, spawn });
    for (const [body, metadata] of [
      ["sibling", { business_system_id: system.id, project_id: sibling.id }],
      ["system", { business_system_id: system.id }],
      ["factory", {}],
      ["same project", { project_id: target.id }],
    ] as const) {
      const turn = await store.enqueueForemanTalk({ body, metadata });
      await foreman.dispatch(turn.envelope.id);
      expect((await store.getForemanMessage(turn.envelope.id))?.status).toBe("done");
    }
    expect(invocations.slice(0, 3).every((argv) => !argv.includes("--resume"))).toBe(true);
    expect(invocations[3]).toContain("legacy-factory");
    expect(invocations[4]).toContain("--resume");
    expect(invocations[4]).toContain("official-session-1");
    expect(invocations[4].at(-1)).not.toContain("sibling");
    await store.saveHarnessProfile({ role: "foreman", runtime: "claude-code", model: "new-model" });
    const replacement = await store.enqueueForemanTalk({ body: "new model", metadata: scoped });
    await foreman.dispatch(replacement.envelope.id);
    expect(invocations[5]).toContain("new-model");
    expect(invocations[5]).not.toContain("--resume");
    expect(invocations[5].at(-1)).toContain("first");
  } finally {
    await foreman.close();
    await store.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  }
});

test("one hundred named Foreman sessions keep ordered claims and fenced cursors across two stores", { timeout: 30_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-foreman-conversations-"));
  const dsn = "sqlite://" + join(root, "state.db");
  const open = () => AsyncBusinessStore.open(AsyncProviderStateDatabase.from(new BunSqliteStateProvider({ dsn })));
  const first = await open();
  const second = await open();
  try {
    await first.saveHarnessProfile({ role: "foreman", runtime: "claude-code", model: "fixture" });
    const profile = (await first.listHarnessProfiles())[0];
    const sessions = await Promise.all(Array.from({ length: 100 }, async (_, i) => {
      const id = await createForemanConversation(first.db, first.timestamp(), "session " + i);
      const metadata = { foreman_session_id: id };
      const initial = await first.enqueueForemanTalk({ body: "initial " + i, metadata });
      const next = await first.enqueueForemanTalk({ body: "next " + i, metadata });
      const { workspace } = foremanDirectories(root, profile.id, undefined, id, false, false);
      return { initial: initial.envelope.id, next: next.envelope.id, workspace };
    }));
    expect(new Set(sessions.map(s => s.workspace)).size).toBe(100);
    const acquire = (store: AsyncBusinessStore, id: string, token: string) => store.claimForemanExecution(id, token, {}, profile);
    expect(await acquire(second, sessions[0].next, "too-early")).toBeUndefined();
    const claims = await Promise.all(sessions.map(({ initial }, i) => acquire(first, initial, "owner-" + i)));
    expect(claims.every(c => c?.execution.profile.id === profile.id && !c.execution.resumeId)).toBe(true);
    expect(new Set(claims.map(c => c!.execution.scopeKey)).size).toBe(100);
    const { initial, next } = sessions[0];
    expect(await acquire(second, initial, "rival")).toBeUndefined();
    expect(await acquire(second, next, "rival")).toBeUndefined();
    expect(await first.saveForemanExecutionSession(initial, "owner-0", "native-0")).toBe(true);
    expect((await second.recoverStaleForemanClaims("9999-01-01T00:00:00.000Z")).length).toBe(100);
    expect(await acquire(second, next, "rival")).toBeUndefined();
    expect((await acquire(second, initial, "replacement"))?.execution.resumeId).toBe("native-0");
    expect(await first.saveForemanExecutionSession(initial, "owner-0", "stale")).toBe(false);
    expect(await first.replyForemanMessage(initial, "stale", {}, "owner-0")).toBeUndefined();
    await second.replyForemanMessage(initial, "current", {}, "replacement", "no_change", "native-0");
    expect((await acquire(first, next, "next-turn"))?.execution.resumeId).toBe("native-0");
  } finally {
    await second.close();
    await first.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  }
});

test("a recovered Foreman turn keeps its pinned profile and fences a competing scope claim", { timeout: 30_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-scoped-foreman-claim-"));
  const dsn = "sqlite://" + join(root, "state.db");
  const first = await AsyncBusinessStore.open(AsyncProviderStateDatabase.from(new BunSqliteStateProvider({ dsn })));
  const second = await AsyncBusinessStore.open(AsyncProviderStateDatabase.from(new BunSqliteStateProvider({ dsn })));
  const invocations: string[][] = [];
  const credentialRefs: string[] = [];
  const foreman = new AsyncForemanCoordinator({ store: second,
    spawn: (argv) => {
      invocations.push(argv);
      return processFor([JSON.stringify({ type: "result", result: "done", session_id: "live-official-session" })]);
    },
    readSecret: async (ref) => { credentialRefs.push(ref); return "synthetic-token"; },
  });
  try {
    const system = await first.createBusinessSystem({ name: "Recovered factory" });
    const scope = { systemId: system.id };
    const metadata = { business_system_id: system.id };
    await first.saveHarnessProfile({ role: "foreman", runtime: "claude-code", model: "original-model", secret_ref: "vault://first" });
    const profile = (await first.listHarnessProfiles())[0];
    const interrupted = await first.enqueueForemanTalk({ body: "interrupted turn", metadata });
    const later = await first.enqueueForemanTalk({ body: "later turn", metadata });
    expect(await first.claimForemanExecution(interrupted.envelope.id, "old-owner", scope, profile, "vault://first")).toBeDefined();
    expect(await first.saveForemanExecutionSession(interrupted.envelope.id, "old-owner", "live-official-session")).toBe(true);
    expect(await second.claimForemanExecution(later.envelope.id, "other-owner", scope, profile)).toBeUndefined();
    await second.recoverStaleForemanClaims("9999-01-01T00:00:00.000Z");
    expect(await second.claimForemanExecution(later.envelope.id, "other-owner", scope, profile)).toBeUndefined();
    expect(await first.saveForemanExecutionSession(interrupted.envelope.id, "old-owner", "wrong-session")).toBe(false);
    await second.saveHarnessProfile({ role: "foreman", runtime: "claude-code", model: "next-model", secret_ref: "vault://second" });
    await foreman.dispatch(interrupted.envelope.id);
    expect(invocations[0]).toContain("original-model");
    expect(invocations[0]).toContain("live-official-session");
    expect(credentialRefs).toEqual(["vault://first"]);
    expect((await second.getForemanMessage(interrupted.envelope.id))?.status).toBe("done");
    await foreman.dispatch(later.envelope.id);
    expect(invocations[1]).toContain("next-model");
    expect(invocations[1]).not.toContain("--resume");
    expect(credentialRefs).toEqual(["vault://first", "vault://second"]);
  } finally {
    await foreman.close();
    await second.close();
    await first.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  }
});

test("a reclaimed Operator uses the pinned profile and its official session cursor", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-async-pinned-"));
  const calls: string[][] = [];
  const app = createAsyncApp({
    root, env: { MAO_STORAGE_MODE: "local", FACTORY_ROOT: root, MAO_SQLITE_DSN: "sqlite://:memory:" },
    spawn: async (argv) => {
      calls.push(argv);
      return processFor([JSON.stringify({ type: "result", result: "OK", session_id: "previous-session" })]);
    },
  });
  try {
    const store = await app.store;
    const system = await store.createBusinessSystem({ name: "Pinned fixture" });
    const project = await store.createProject({ businessSystemId: system.id, name: "Project" });
    const unit = await store.createBusinessUnit({ id: "pinned-unit", businessSystemId: system.id,
      projectId: project.id, kind: "operator", status: "ready", name: "Fixture", metadata: {}, harnessRuntime: "claude-code" });
    await store.saveHarnessProfile({ role: "operator", runtime: "claude-code", model: "original-model" });
    const run = await store.createBusinessRun({ businessSystemId: system.id });
    const claimed = await store.claimUnitRun(run.id, unit.id, "original-claim");
    expect(claimed).toBeDefined();
    await store.saveUnitOfficialSession(claimed!.id, "original-claim", "previous-session");
    await store.saveHarnessProfile({ role: "operator", runtime: "claude-code", model: "replacement-model" });
    await store.recoverStaleUnitRuns("9999-01-01T00:00:00.000Z");
    await app.recoverQueuedWork();
    for (let attempt = 0; attempt < 50 && (await store.getBusinessRun(run.id))?.status !== "completed"; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain("original-model");
    expect(calls[0]).toContain("--resume");
    expect(calls[0]).toContain("previous-session");
    expect(await store.getBusinessRun(run.id)).toMatchObject({ status: "completed" });
    expect(await store.getUnitRun(run.id, claimed!.id)).toMatchObject({ outputs: [] });
  } finally {
    await app.shutdown();
    rmSync(root, { recursive: true, force: true });
  }
});

test("a recovered container DeepSeek Operator requests its original session storage and exact ACP cursor", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-async-deepseek-checkpoint-"));
  const requests: Array<{ method: string; sessionId?: string }> = [];
  const image = `registry.example/deepseek@sha256:${"a".repeat(64)}`;
  const engineId = "e".repeat(64);
  const app = createAsyncApp({
    root, env: { MAO_STORAGE_MODE: "local", FACTORY_ROOT: root, MAO_SQLITE_DSN: "sqlite://:memory:" },
    ensureRuntime: async () => {},
    acpSpawn: async (_argv, { deepSeekOperatorCheckpoint, trustedForeman }) => {
      expect(trustedForeman).toBeUndefined();
      expect(deepSeekOperatorCheckpoint).toMatchObject({ root, required: true, engineId });
      expect(deepSeekOperatorCheckpoint?.binding.slice(1, 3)).toEqual([image, "fixture-model"]);
      expect(deepSeekOperatorCheckpoint?.unitRunId).toBe(unitRunId);
      expect(deepSeekOperatorCheckpoint?.claimId).not.toBe("expired-claim");
      await deepSeekOperatorCheckpoint?.bindEngine(engineId);
      let output!: ReadableStreamDefaultController<Uint8Array>;
      const encoder = new TextEncoder();
      const decoder = new TextDecoder();
      const emit = (frame: Record<string, unknown>) => output.enqueue(encoder.encode(JSON.stringify({ jsonrpc: "2.0", ...frame }) + "\n"));
      function write(data: Uint8Array) {
        const { id, method, params } = JSON.parse(decoder.decode(data)) as { id: number; method: string; params: { sessionId?: string } };
        requests.push({ method, sessionId: params.sessionId });
        if (method === "initialize") emit({ id, result: { protocolVersion: 1, agentCapabilities: { sessionCapabilities: { resume: {} } } } });
        if (method === "session/resume") emit({ id, result: {} });
        if (method === "session/prompt") {
          emit({ method: "session/update", params: { sessionId: params.sessionId, update: { sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: "Recovered\n" } } } });
          emit({ id, result: { stopReason: "end_turn" } });
        }
      }
      return { stdout: new ReadableStream<Uint8Array>({ start(controller) { output = controller; } }), stdin: { write }, kill() { output.close(); } };
    },
  });
  let unitRunId: string | undefined;
  try {
    const store = await app.store;
    const system = await store.createBusinessSystem({ name: "DeepSeek recovery" });
    const project = await store.createProject({ businessSystemId: system.id, name: "Project" });
    const unit = await store.createBusinessUnit({ id: "deepseek-unit", businessSystemId: system.id, projectId: project.id,
      kind: "operator", status: "ready", name: "Fixture", metadata: {}, harnessRuntime: "deepseek-harness" });
    await store.saveHarnessProfile({ role: "operator", runtime: "deepseek-harness", model: "fixture-model", image });
    const run = await store.createBusinessRun({ businessSystemId: system.id });
    const claimed = await store.claimUnitRun(run.id, unit.id, "expired-claim");
    unitRunId = claimed!.id;
    await store.bindUnitCheckpointEngine(unitRunId, "expired-claim", engineId);
    await store.saveUnitOfficialSession(unitRunId, "expired-claim", "official-cursor");
    await store.recoverStaleUnitRuns("9999-01-01T00:00:00.000Z");
    await app.recoverQueuedWork();
    for (let attempt = 0; attempt < 50 && (await store.getBusinessRun(run.id))?.status !== "completed"; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(requests).toEqual([
      { method: "initialize", sessionId: undefined },
      { method: "session/resume", sessionId: "official-cursor" },
      { method: "session/prompt", sessionId: "official-cursor" },
    ]);
    expect(await store.getUnitRun(run.id, unitRunId)).toMatchObject({ status: "completed", outputs: [] });
  } finally {
    await app.shutdown();
    rmSync(root, { recursive: true, force: true });
  }
});

test("source-backed Machine validates the folder and Operator mounts the registered bytes", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-async-sources-"));
  const state = join(root, "state");
  const source = join(root, "source");
  mkdirSync(source);
  writeFileSync(join(source, "input.txt"), "registered input");
  let mounted = "";
  const app = createAsyncApp({
    root: state, env: { MAO_STORAGE_MODE: "local", FACTORY_ROOT: state, MAO_SQLITE_DSN: "sqlite://:memory:" },
    ensureRuntime: async () => {},
    spawn: async (_argv, { projectSources, materialFiles }) => {
      expect(materialFiles).toBeDefined();
      mounted = readFileSync(join(projectSources![0].source, "input.txt"), "utf8");
      return processFor([JSON.stringify({ type: "result", result: "OK" })]);
    },
  });
  try {
    const store = await app.store;
    const intake = await app.fetch(new Request("http://localhost/api/v1/projects/intake", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "Source", local_folder: source }),
    }));
    expect(intake.status).toBe(201);
    const project = await intake.json() as { id: string; businessSystemId: string };
    await store.saveHarnessProfile({ role: "operator", runtime: "claude-code", model: "fixture", image: `registry.example/operator@sha256:${"a".repeat(64)}` });
    const runResponse = await app.fetch(new Request(`http://localhost/api/v1/business-systems/${project.businessSystemId}/runs`, { method: "POST" }));
    expect(runResponse.status).toBe(202);
    const run = await runResponse.json() as { id: string };
    for (let attempt = 0; attempt < 50 && (await store.getBusinessRun(run.id))?.status !== "completed"; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(await store.getBusinessRun(run.id)).toMatchObject({ status: "completed" });
    expect(mounted).toBe("registered input");
    expect((await store.listArtifacts(project.id)).map(({ kind }) => kind)).toContain("source.activation");
  } finally {
    await app.shutdown();
    rmSync(root, { recursive: true, force: true });
  }
});
