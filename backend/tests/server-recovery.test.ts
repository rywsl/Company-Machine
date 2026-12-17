import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SqliteStore } from "../src/db";
import { PodmanProvider } from "../runtime/podman";
import type { OfficialProcess } from "../src/harness";
import { createApp, startServer } from "../src/server";
import { VaultStore } from "../src/vault";

function fixtureProcess(text: string, outputRef?: string): OfficialProcess {
  const output = outputRef
    ? { type: "mao.operator_signal", kind: "artifact_produced", severity: "info", requires_action: false,
      summary: "Fixture produced an existing business output", refs: [outputRef] }
    : undefined;
  const bytes = new TextEncoder().encode([
    ...(output ? [JSON.stringify(output)] : []),
    JSON.stringify({ type: "result", text }),
    "",
  ].join("\n"));
  return {
    stdout: new ReadableStream({ start(controller) { controller.enqueue(bytes); controller.close(); } }),
    kill() {},
  };
}

async function waitFor(condition: () => boolean, timeout = 2_000) {
  const deadline = Date.now() + timeout;
  while (!condition() && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  expect(condition()).toBe(true);
}

const healthyRuntime = { available: true, platform: "linux", executable: "fixture", machine: null, rootless: true };

test("unrelated platform settings do not reissue a waiting image event", async () => {
  const previous = process.env.MAO_CONTAINER_RUNTIME;
  delete process.env.MAO_CONTAINER_RUNTIME;
  const app = createApp({ dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false });
  try {
    // LocalProvider cannot build the requested image. No container client or Harness is launched.
    app.store.saveHarnessProfile({ runtime: "codex", role: "foreman", baseUrl: "", model: "fixture", mode: "session",
      imageOrigin: "managed", executionMode: "trusted_container" });
    const { envelope } = app.store.enqueueForemanTalk({ body: "Waiting" });
    await app.foreman.dispatch(envelope.id);
    const settings = await app.fetch(new Request("http://localhost/api/v1/platform/settings", {
      method: "PATCH", body: JSON.stringify({ uiLocale: "en-US" }),
    }));
    expect(settings.status).toBe(200);
    await app.foreman.dispatch(envelope.id);
    expect(app.store.getForemanMessage(envelope.id)?.runtimeBlock?.count).toBe(2);
    expect(app.store.eventsAfter().filter(event => event.type === "harness.image.waiting")).toHaveLength(1);
  } finally {
    if (previous !== undefined) process.env.MAO_CONTAINER_RUNTIME = previous;
    await app.shutdown();
  }
});

test("image waiting keeps probing and emits only on a new wait or changed reason", async () => {
  const image = "localhost/mao-managed/foreman-codex@sha256:" + "a".repeat(64);
  let reason = "private runtime error";
  let probes = 0;
  const runtime = new class extends PodmanProvider {
    override async health() { return healthyRuntime; }
    override async ensureReady() { return healthyRuntime; }
    override async findLocalImageWithExecutable() {
      probes++;
      if (reason) throw new Error(reason);
      return image;
    }
  }();
  const app = createApp({ dbPath: ":memory:", legacyPath: ":memory:", runtime, dispatchWork: false,
    foreman: { spawn: () => fixtureProcess("Recovered") } });
  try {
    const profile = app.store.saveHarnessProfile({ runtime: "codex", role: "foreman", baseUrl: "", model: "fixture", mode: "session",
      image, imageOrigin: "pinned", executionMode: "trusted_container" });
    const { envelope } = app.store.enqueueForemanTalk({ body: "A" });
    const other = app.store.enqueueForemanTalk({ body: "B" }).envelope;
    const waits = () => app.store.eventsAfter().filter(({ type }) => type === "harness.image.waiting").map(({ data }) => data);
    for (const id of [envelope.id, envelope.id, other.id]) await app.foreman.dispatch(id);
    expect(waits()).toEqual([{ id: profile.id, runtime: "codex", role: "foreman" }]);
    expect(probes).toBe(3);
    reason = "private changed error";
    await app.foreman.dispatch(envelope.id);
    expect(waits()).toHaveLength(2);
    reason = "";
    await app.foreman.dispatch(envelope.id);
    expect(app.store.getForemanMessage(envelope.id)?.status).toBe("done");
    reason = "private changed error";
    await app.foreman.dispatch(other.id);
    expect(waits()).toHaveLength(3);
    expect(probes).toBe(6);
    app.store.saveHarnessProfile({ ...profile, image: undefined, imageOrigin: "managed" });
    for (const digest of ["b", "b", "c"]) {
      app.store.setPlatformRecord("harness-image:codex", { image: "localhost/mao-managed/foreman-codex@sha256:" + digest.repeat(64) });
      await app.foreman.dispatch(other.id);
    }
    expect(waits()).toHaveLength(5);
  } finally { await app.shutdown(); }
});

test("retries a missing local Foreman pin and runs the original turn once after exact recovery", { timeout: 12_000 }, async () => {
  const repository = "localhost/mao-managed/foreman-codex";
  const image = `${repository}@sha256:${"a".repeat(64)}`;
  const otherImage = `${repository}@sha256:${"b".repeat(64)}`;
  const checks: string[] = [];
  const launches: (string | undefined)[] = [];
  let exactReady = false;
  const runtime = new class extends PodmanProvider {
    override async health() { return healthyRuntime; }
    override async ensureReady() { return healthyRuntime; }
    override async findLocalImageWithExecutable(reference: string) {
      checks.push(reference);
      return reference === image && exactReady ? `${repository}:acp${image.slice(repository.length)}` : reference === `${repository}:acp` ? otherImage : undefined;
    }
  }();
  const app = createApp({ dbPath: ":memory:", legacyPath: ":memory:", runtime, foreman: { spawn: (_argv, options) => {
    launches.push(options.containerImage);
    return fixtureProcess("Recovered pinned image");
  } } });
  try {
    const profile = app.store.saveHarnessProfile({ runtime: "codex", role: "foreman", baseUrl: "", model: "fixture", mode: "session", image, imageOrigin: "pinned" });
    const response = await app.fetch(new Request("http://localhost/api/web/talk", { method: "POST", body: JSON.stringify({ text: "Wait for original image" }) }));
    expect(response.status).toBe(201);
    const { foremanTurn } = await response.json() as { foremanTurn: { id: string } };
    await waitFor(() => app.store.getForemanMessage(foremanTurn.id)?.businessStatus === "blocked_environment");
    expect(app.store.getForemanMessage(foremanTurn.id)?.status).toBe("queued");
    expect(app.store.listHumanActionCards()).toEqual([]);
    expect(launches).toEqual([]);
    expect(checks).toEqual([image]);
    exactReady = true;
    await waitFor(() => app.store.getForemanMessage(foremanTurn.id)?.status === "done", 7_000);
    expect(launches).toEqual([image]);
    expect(checks).toEqual([image, image]);
    expect(app.store.listHarnessProfiles()[0]).toMatchObject({ id: profile.id, image, imageOrigin: "pinned" });
    expect(app.events.after().filter(({ type }) => type === "foreman.session.failed")).toEqual([]);
  } finally { await app.shutdown(); }
});

test("resolving a managed Foreman image cannot overwrite a concurrently selected image", async () => {
  const repository = "localhost/mao-managed/foreman-codex";
  const oldImage = `${repository}@sha256:${"a".repeat(64)}`;
  const localImage = `${repository}:acp@sha256:${"b".repeat(64)}`;
  const pinnedImage = `registry.example/harness@sha256:${"c".repeat(64)}`;
  const checks: string[] = [];
  const launches: (string | undefined)[] = [];
  let reportEntered!: () => void;
  const entered = new Promise<void>((resolve) => { reportEntered = resolve; });
  let releaseLookup!: () => void;
  const ready = new Promise<void>((resolve) => { releaseLookup = resolve; });
  const runtime = new class extends PodmanProvider {
    override async health() { return healthyRuntime; }
    override async ensureReady() { return healthyRuntime; }
    override async findLocalImageWithExecutable(reference: string) {
      checks.push(reference);
      if (reference === oldImage) {
        reportEntered();
        await ready;
      }
      return reference === `${repository}:acp` ? localImage : undefined;
    }
  }();
  const app = createApp({ dbPath: ":memory:", legacyPath: ":memory:", runtime, dispatchWork: false, foreman: { spawn: (_argv, options) => {
    launches.push(options.containerImage);
    return fixtureProcess("Used selected pin");
  } } });
  try {
    app.store.saveHarnessProfile({ runtime: "codex", role: "foreman", baseUrl: "", model: "fixture", mode: "session", image: oldImage, imageOrigin: "managed" });
    const queued = app.store.queueForemanMessage("managed-concurrent", "Continue after the profile changes");
    const dispatch = app.foreman.dispatch(queued.id);
    await entered;
    const response = await app.fetch(new Request("http://localhost/api/web/harnesses/configure", { method: "POST", body: JSON.stringify({ runtime: "codex", role: "foreman", model: "updated", image: pinnedImage }) }));
    expect(response.status).toBe(200);
    releaseLookup();
    await dispatch;
    expect(app.store.getForemanMessage(queued.id)?.status).toBe("queued");
    expect(launches).toEqual([]);
    expect(checks).toEqual([oldImage, `${repository}:acp`]);
    expect(app.store.listHarnessProfiles()[0]).toMatchObject({ model: "updated", image: pinnedImage, imageOrigin: "pinned" });
    await app.foreman.dispatch(queued.id);
    expect(app.store.getForemanMessage(queued.id)?.status).toBe("done");
    expect(launches).toEqual([pinnedImage]);
    expect(checks).toEqual([oldImage, `${repository}:acp`]);
  } finally {
    releaseLookup();
    await app.shutdown();
  }
});

test("dispatches a business run queued by the separate factory CLI", { timeout: 15_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-cli-dispatch-"));
  const dbPath = join(root, "factory.db");
  const calls: string[] = [];
  const app = startServer({
    port: 0, dbPath, legacyPath: dbPath,
    operator: { spawn: (argv) => { calls.push(argv.join("\n")); return fixtureProcess("Completed queued work"); } },
  });
  try {
    app.store.saveHarnessProfile({ runtime: "codex", role: "operator", baseUrl: "", model: "fixture", mode: "session" });
    const system = app.store.createBusinessSystem({ name: "CLI dispatch" });
    app.store.createIntake({ business_system_id: system.id, name: "Project" });
    const bun = Bun as unknown as { spawn(argv: string[], options: object): { stdout: ReadableStream; stderr: ReadableStream; exited: Promise<number> } };
    const child = bun.spawn([Bun.argv[0], join(import.meta.dir, "../src/cli.ts"), "business", "run", system.id, "--input", "cas://trigger"], {
      env: { ...process.env, FACTORY_ROOT: root, FACTORY_DB_PATH: dbPath, BUSINESS_DB_PATH: dbPath }, stdout: "pipe", stderr: "pipe",
    });
    const [exit, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
    if (exit !== 0) throw new Error(stderr);
    const run = JSON.parse(stdout) as { id: string };
    await waitFor(() => app.store.getBusinessRun(run.id)?.status === "completed");
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain("cas://trigger");
  } finally {
    await app.operator.close();
    app.stop();
    await rm(root, { recursive: true, force: true });
  }
});

test("serving resumes queued work from SQLite without replaying unresolved work", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-server-recovery-"));
  const dbPath = join(root, "business.db");
  const seed = createApp({ dbPath, legacyPath: dbPath });
  let resumed: ReturnType<typeof startServer> | undefined;

  try {
    for (const role of ["foreman", "operator"] as const) {
      seed.store.saveHarnessProfile({ runtime: "codex", role, baseUrl: "", model: "fixture", mode: "session" });
    }
    const queued = seed.store.queueForemanMessage("queued-turn", "Continue queued turn");
    const claimed = seed.store.queueForemanMessage("claimed-turn", "Do not repeat claimed turn");
    seed.store.claimForemanMessage(claimed.id);

    const system = seed.store.createBusinessSystem({ name: "Single-operator system" });
    const project = seed.store.createIntake({ business_system_id: system.id, name: "Single operator" });
    const authorized = seed.store.createBusinessRun(system.id, "test", {}, ["cas://authorized"], true)!;
    const authorizedUnit = seed.store.listUnitRuns(authorized.id)[0];
    const notification = seed.store.enqueueOperatorSignal({
      runId: authorized.id, unitRunId: authorizedUnit.id, unitId: authorizedUnit.unitId, businessSystemId: system.id,
      projectId: project.id, kind: "artifact_produced", severity: "info", summary: "Retain the old notification",
      refs: ["cas://earlier-output"], source: "harness", requiresAction: false, dedupeKey: "earlier-output",
    });
    expect(notification.envelope.status).toBe("done");
    // Earlier versions recorded informational messages as runnable inbox rows.
    seed.store.db.query("UPDATE foreman_outbox SET status='queued',completed_at=NULL,last_event_at=NULL,elapsed_ms=NULL,business_status='not_started' WHERE id=?")
      .run(notification.envelope.id);
    const waiting = seed.store.createBusinessRun(system.id, "test", {}, ["cas://waiting"], true)!;
    const waitingUnit = seed.store.claimUnitRun(waiting.id, `${project.id}:operator`, "waiting-session")!;
    seed.store.completeUnitRun(waitingUnit.id, "waiting_resources");

    const deferredResponse = await seed.fetch(new Request(`http://localhost/api/v1/business-systems/${system.id}/runs`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ dispatch: false, inputs: ["cas://deferred"] }),
    }));
    expect(deferredResponse.status).toBe(201);
    const deferred = await deferredResponse.json() as { id: string };

    const dag = seed.store.createBusinessSystem({ name: "Two-operator system" });
    const upstream = seed.store.createIntake({ business_system_id: dag.id, name: "Upstream operator" });
    const downstream = seed.store.createIntake({ business_system_id: dag.id, name: "Downstream operator" });
    const source = `${upstream.id}:operator`;
    const target = `${downstream.id}:operator`;
    seed.store.updateBusinessSystemMetadata(dag.id, { graph: { edges: [{ source, target }] } });
    const interrupted = seed.store.createBusinessRun(dag.id, "test", {}, ["cas://interrupted"], true)!;
    seed.store.claimUnitRun(interrupted.id, source, "interrupted-session");
    const progressed = seed.store.createBusinessRun(dag.id, "historical")!;
    const completed = seed.store.claimUnitRun(progressed.id, source, "completed-session")!;
    seed.store.completeUnitRun(completed.id, "completed", ["cas://completed-upstream"]);

    seed.stop();
    const foremanCalls: string[] = [];
    const operatorCalls: string[] = [];
    resumed = startServer({
      port: 0, dbPath, legacyPath: dbPath,
      foreman: { spawn: (argv) => { foremanCalls.push(argv.join("\n")); return fixtureProcess("Recovered reply"); } },
      operator: { spawn: (argv) => {
        operatorCalls.push(argv.join("\n"));
        const outputRef = argv.includes("cas://authorized") ? "material://authorized-output" : "material://completed-upstream";
        return fixtureProcess("Recovered run", outputRef);
      } },
    });
    const store = resumed.store;
    expect((await fetch(new URL("/healthz", resumed.server.url))).status).toBe(200);
    await waitFor(() => store.getForemanMessage(queued.id)?.status === "done"
      && store.getBusinessRun(authorized.id)?.status === "completed"
      && store.getBusinessRun(progressed.id)?.status === "completed");

    expect(foremanCalls).toHaveLength(1);
    expect(foremanCalls[0]).toContain("Continue queued turn");
    expect(resumed.events.after().filter(({ type }) => type === "foreman.session.started")
      .map(({ data }) => (data as { inboxId: string }).inboxId)).toEqual([queued.id]);
    expect(store.getForemanMessage(claimed.id)?.status).toBe("claimed");
    expect(store.listForemanInbox().map(({ id }) => id)).toEqual([claimed.id]);
    const informational = store.db.query<{ kind: string; status: string; started_at: string | null }>(`SELECT signal.kind,inbox.status,inbox.started_at
      FROM operator_foreman_signals signal JOIN foreman_outbox inbox ON inbox.id=signal.foreman_inbox_id
      WHERE signal.requires_action=0 AND signal.run_id IN (?,?) ORDER BY signal.kind`).all(authorized.id, progressed.id);
    expect(informational.map(({ kind }) => kind)).toEqual(["artifact_produced", "artifact_produced", "artifact_produced", "completed", "completed"]);
    expect(informational.every(({ status, started_at }) => status === "done" && started_at === null)).toBe(true);
    const bootstrap = await fetch(new URL("/api/web/bootstrap", resumed.server.url));
    expect(bootstrap.status).toBe(200);
    const projection = await bootstrap.json() as { talk: Array<{ id: string }>; foremanTurns: Array<{ id: string; status: string }> };
    expect(projection.talk.map(({ id }) => id)).toContain(notification.message.id);
    expect(projection.foremanTurns.find(({ id }) => id === notification.envelope.id)).toMatchObject({ status: "done" });
    expect(operatorCalls).toHaveLength(2);
    expect(operatorCalls.some((task) => task.includes("cas://authorized"))).toBe(true);
    expect(operatorCalls.some((task) => task.includes("cas://completed-upstream"))).toBe(true);
    expect(store.listUnitRuns(interrupted.id).find(({ unitId }) => unitId === source)).toMatchObject({ status: "running", sessionId: "interrupted-session" });
    expect(store.listUnitRuns(interrupted.id).find(({ unitId }) => unitId === target)?.status).toBe("queued");
    expect(store.listUnitRuns(waiting.id)[0]?.status).toBe("waiting_resources");
    expect(store.getBusinessRun(deferred.id)?.status).toBe("queued");

    const dispatch = await fetch(new URL(`/api/v1/runs/${deferred.id}/dispatch`, resumed.server.url), { method: "POST" });
    expect(dispatch.status).toBe(202);
    await waitFor(() => store.getBusinessRun(deferred.id)?.status === "completed");
    expect(operatorCalls).toHaveLength(3);
    expect(operatorCalls[2]).toContain("cas://deferred");
  } finally {
    if (resumed) {
      await resumed.operator.close();
      await resumed.foreman.close();
      resumed.stop();
    }
    seed.stop();
    await rm(root, { recursive: true, force: true });
  }
});

test("recovers only authorized resource waiters with fully available project requests", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-resource-recovery-"));
  const dbPath = join(root, "factory.db");
  const vaultPath = join(root, "vault.json");
  const keyPath = join(root, "vault.key");
  const vault = new VaultStore(vaultPath, keyPath);
  const seed = new SqliteStore(dbPath, dbPath);
  let resumed: ReturnType<typeof startServer> | undefined;
  try {
    seed.saveHarnessProfile({ runtime: "codex", role: "operator", baseUrl: "", model: "fixture", mode: "session" });
    const system = seed.createBusinessSystem({ name: "Resource recovery" });
    const project = seed.createIntake({ business_system_id: system.id, name: "Waiting project" });
    const other = seed.createIntake({ name: "Unrelated project" });
    const available = seed.createSecretRequest({ projectId: project.id, name: "PROJECT_API_KEY", vaultRef: "vault://fixture/project" });
    const unrelated = seed.createSecretRequest({ projectId: other.id, name: available.name, vaultRef: "vault://fixture/unrelated" });
    for (const resource of [available, unrelated]) {
      vault.put(resource.vaultRef, resource === available ? "only-this-project" : "unrelated-value");
      seed.markSecretAvailable(resource.id);
    }
    const requested = seed.createSecretRequest({ projectId: project.id, name: "SECOND_API_KEY", vaultRef: "vault://fixture/pending" });
    vault.put(requested.vaultRef, "submitted-without-sqlite-commit");
    function waiter(requestIds: string[], authorized = true, reason = "previous-error") {
      const run = seed.createBusinessRun(system.id, "test", {}, [], authorized)!;
      const unit = seed.claimUnitRun(run.id, `${project.id}:operator`, "previous-session")!;
      for (const requestId of requestIds) seed.linkUnitSecret(unit.id, requestId);
      seed.completeUnitRun(unit.id, "waiting_resources", ["material://previous-output"], reason);
      return { runId: run.id, unitId: unit.id };
    }
    const ready = waiter([available.id]);
    const stillWaiting = [
      waiter([]), waiter([available.id, requested.id]), waiter([available.id, "missing-request"]),
      waiter([available.id, unrelated.id]), waiter([available.id], false),
      waiter([available.id], true, "waiting-foreman-action"), waiter([available.id], true, "SANDBOX_GRANT_UNSUPPORTED"),
      waiter([available.id], true, "operator-harness-not-configured"),
    ];
    seed.close();

    const launches: Record<string, string>[] = [];
    resumed = startServer({
      port: 0, dbPath, legacyPath: dbPath, storageRoot: root,
      vault: new VaultStore(vaultPath, keyPath),
      operator: { spawn: (_argv, { env }) => { launches.push(env); return fixtureProcess("Recovered resource waiter", "material://previous-output"); } },
    });
    const app = resumed;
    await waitFor(() => app.store.getBusinessRun(ready.runId)?.status === "completed");
    expect(launches).toEqual([{ PROJECT_API_KEY: "only-this-project" }]);
    expect(app.store.getUnitRun(ready.runId, ready.unitId)).toMatchObject({ status: "completed", outputs: ["material://previous-output"] });
    expect(app.store.getUnitRun(ready.runId, ready.unitId)?.error).toBeUndefined();
    expect(app.store.getSecretRequest(requested.id)?.status).toBe("requested");
    for (const { runId, unitId } of stillWaiting) {
      expect(app.store.getUnitRun(runId, unitId)).toMatchObject({ status: "waiting_resources", sessionId: "previous-session" });
    }
    app.recoverQueuedWork();
    await Promise.resolve();
    expect(launches).toHaveLength(1);
    expect(app.events.after().filter(({ type }) => type === "secret.available")).toEqual([]);
  } finally {
    if (resumed) {
      await resumed.operator.close();
      await resumed.foreman.close();
      resumed.stop();
    }
    seed.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("stopping during startup readiness leaves the pending work durable", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-server-stop-"));
  const dbPath = join(root, "business.db");
  const seed = new SqliteStore(dbPath, dbPath);
  const image = `registry.example/harness@sha256:${"a".repeat(64)}`;
  for (const role of ["foreman", "operator"] as const) {
    seed.saveHarnessProfile({ runtime: "codex", role, baseUrl: "", model: "fixture", mode: "session", image });
  }
  const envelope = seed.queueForemanMessage("queued", "Wait for container runtime");
  const system = seed.createBusinessSystem({ name: "Stopping system" });
  seed.createIntake({ business_system_id: system.id, name: "Wait for container runtime" });
  const run = seed.createBusinessRun(system.id, "test", {}, [], true)!;
  seed.close();

  const health = { available: true, platform: "linux", executable: "kiri", machine: "linux-host", rootless: null };
  let releaseRuntime = () => {};
  const readiness = new Promise<void>((resolve) => { releaseRuntime = resolve; });
  let ensures = 0;
  let launches = 0;
  const app = startServer({
    port: 0, dbPath, legacyPath: dbPath,
    runtime: {
      health: async () => health,
      ensureReady: async () => { ensures += 1; await readiness; return health; },
    },
    foreman: { spawn: () => { launches += 1; return fixtureProcess("Unexpected Foreman session"); } },
    operator: { spawn: () => { launches += 1; return fixtureProcess("Unexpected Operator session"); } },
  });
  try {
    await waitFor(() => ensures === 1);
    await Promise.resolve();
    app.stop();
    releaseRuntime();
    await Promise.all([app.foreman.close(), app.operator.close()]);
    expect(launches).toBe(0);
    const reopened = new SqliteStore(dbPath, dbPath);
    try {
      expect(reopened.getForemanMessage(envelope.id)?.status).toBe("queued");
      expect(reopened.listUnitRuns(run.id)[0]?.status).toBe("queued");
    } finally {
      reopened.close();
    }
  } finally {
    releaseRuntime();
    app.stop();
    await rm(root, { recursive: true, force: true });
  }
});

test("keeps containerized Operators queued offline and resumes their DAG once after explicit readiness", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-runtime-recovery-"));
  const dbPath = join(root, "factory.db");
  const seed = new SqliteStore(dbPath, dbPath);
  let app: ReturnType<typeof startServer> | undefined;
  let settleNative = () => {};
  const image = `registry.example/harness@sha256:${"a".repeat(64)}`;
  try {
    seed.saveHarnessProfile({ runtime: "codex", role: "operator", baseUrl: "", model: "fixture", mode: "session", image });
    seed.saveHarnessProfile({ runtime: "claude-code", role: "operator", baseUrl: "", model: "fixture", mode: "session" });
    const system = seed.createBusinessSystem({ name: "Runtime recovery" });
    const source = seed.createIntake({ business_system_id: system.id, name: "Container source" });
    const target = seed.createIntake({ business_system_id: system.id, name: "Container downstream" });
    const independent = seed.createIntake({ business_system_id: system.id, name: "Native branch" });
    const sourceId = `${source.id}:operator`, targetId = `${target.id}:operator`, independentId = `${independent.id}:operator`;
    seed.updateOperatorBinding(system.id, sourceId, { harnessRuntime: "codex" });
    seed.updateOperatorBinding(system.id, targetId, { harnessRuntime: "codex" });
    seed.updateOperatorBinding(system.id, independentId, { harnessRuntime: "claude-code" });
    seed.updateBusinessSystemMetadata(system.id, { graph: { edges: [{ source: sourceId, target: targetId }] } });
    const run = seed.createBusinessRun(system.id, "test", {}, [], true)!;
    const deferred = seed.createBusinessRun(system.id, "manual", {}, [], false)!;
    seed.close();

    let online = false;
    let readinessChecks = 0;
    let containerLaunches = 0;
    const health = () => ({ available: online, platform: "linux", executable: "kiri", machine: "linux-host", rootless: null, reason: online ? undefined : "offline" });
    app = startServer({
      port: 0, dbPath, legacyPath: dbPath,
      runtime: { health: async () => health(), ensureReady: async () => { readinessChecks++; return health(); } },
      operator: { spawn: (_argv, options) => {
        if (options.containerImage) {
          containerLaunches++;
          return fixtureProcess("Container turn completed");
        }
        return {
          stdout: new ReadableStream<Uint8Array>({ start(controller) {
            settleNative = () => {
              controller.enqueue(new TextEncoder().encode([
                JSON.stringify({ type: "result", text: "Native turn completed" }),
                "",
              ].join("\n")));
              controller.close();
            };
          } }),
          kill() {},
        };
      } },
    });
    const { store } = app;
    const statusOf = (unitId: string) => store.listUnitRuns(run.id).find(({ unitId: id }) => id === unitId)?.status;
    await waitFor(() => readinessChecks === 1 && statusOf(independentId) === "running");
    await new Promise((resolve) => setTimeout(resolve, 35));
    expect(readinessChecks).toBe(1);
    expect(containerLaunches).toBe(0);
    expect(statusOf(sourceId)).toBe("queued");
    expect(statusOf(targetId)).toBe("queued");
    expect(app.events.after().filter(({ type }) => type === "operator.run.failed")).toEqual([]);

    online = true;
    const readinessUrl = new URL("/api/v1/runtime/ensure-ready", app.server.url);
    const checks = await Promise.all([fetch(readinessUrl, { method: "POST" }), fetch(readinessUrl, { method: "POST" })]);
    expect(checks.map(({ status }) => status)).toEqual([200, 200]);
    await waitFor(() => statusOf(sourceId) === "completed" && statusOf(targetId) === "completed");
    expect(containerLaunches).toBe(2);
    expect(statusOf(independentId)).toBe("running");
    expect(store.listUnitRuns(deferred.id).every(({ status }) => status === "queued")).toBe(true);
    settleNative();
    settleNative = () => {};
    await waitFor(() => store.getBusinessRun(run.id)?.status === "completed");
  } finally {
    settleNative();
    if (app) { await app.operator.close(); app.stop(); }
    seed.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("keeps an Operator queued until runtime readiness completes", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-runtime-deadline-"));
  const dbPath = join(root, "factory.db");
  const seed = new SqliteStore(dbPath, dbPath);
  let app: ReturnType<typeof startServer> | undefined;
  let resolveReady = () => {};
  try {
    seed.saveHarnessProfile({ runtime: "codex", role: "operator", baseUrl: "", model: "fixture", mode: "session",
      image: `registry.example/harness@sha256:${"a".repeat(64)}` });
    const system = seed.createBusinessSystem({ name: "Startup deadline" });
    seed.createIntake({ business_system_id: system.id, name: "Queued Operator" });
    const run = seed.createBusinessRun(system.id, "test", {}, [], true)!;
    seed.close();

    const health = { available: true, platform: "linux", executable: "kiri", machine: "linux-host", rootless: null };
    const ready = new Promise<void>((resolve) => { resolveReady = resolve; });
    let checks = 0;
    let launches = 0;
    app = startServer({
      port: 0, dbPath, legacyPath: dbPath,
      runtime: { health: async () => health, ensureReady: async () => { checks++; await ready; return health; } },
      operator: { spawn: () => { launches++; return fixtureProcess("Container turn completed"); } },
    });
    await waitFor(() => checks === 1);
    const dispatch = app.operator.dispatch(run.id);
    await waitFor(() => app!.store.listUnitRuns(run.id)[0]?.status === "waiting_resources" || app!.store.listUnitRuns(run.id)[0]?.status === "queued");
    expect(app.store.listUnitRuns(run.id)[0]?.status).toBe("queued");
    resolveReady();
    await dispatch;
    await new Promise((resolve) => setTimeout(resolve, 15));
    expect(launches).toBe(1);
    expect((await fetch(new URL("/api/v1/runtime/ensure-ready", app.server.url), { method: "POST" })).status).toBe(200);
    const store = app.store;
    await waitFor(() => store.getBusinessRun(run.id)?.status === "completed");
    expect(launches).toBe(1);
  } finally {
    resolveReady();
    if (app) { await app.operator.close(); app.stop(); }
    seed.close();
    await rm(root, { recursive: true, force: true });
  }
});
