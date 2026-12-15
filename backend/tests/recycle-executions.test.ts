import { expect, test } from "bun:test";
import { existsSync, mkdtempSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { LocalProvider, Warehouse } from "../src/legacy";
import { RandomIds } from "../src/legacy/foundation";
import { RunStore } from "../src/legacy/runs";
import { createApp } from "../src/server";
import type { ExecResult, Sandbox, SandboxSpec } from "../runtime/podman";

const request = async (app: ReturnType<typeof createApp>, path: string, method: string, body?: object): Promise<Response> => app.fetch(new Request(`http://localhost/api/v1${path}`, {
  method, ...(body ? { headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}),
}));

const delay = (milliseconds: number) => new Promise<void>(resolve => setTimeout(resolve, milliseconds));

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(finish => { resolve = finish; });
  return { promise, resolve };
}

async function within<T>(work: PromiseLike<T>): Promise<T> {
  let timeout: ReturnType<typeof setTimeout>;
  try {
    return await Promise.race([work, new Promise<never>((_, reject) => {
      timeout = setTimeout(() => reject(new Error("expected execution to finish promptly")), 2000);
    })]);
  } finally { clearTimeout(timeout!); }
}

test("recycling a production unit terminates its running Bun script Operator", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-recycle-script-"));
  const app = createApp({ storageRoot: root, dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false });
  try {
    const system = app.store.createBusinessSystem({ name: "Running Script" });
    const project = app.store.createIntake({ name: "Script project", business_system_id: system.id, skip_default_units: true });
    const unit = app.store.createBusinessUnit({ id: "running-script", businessSystemId: system.id, projectId: project.id, kind: "operator", name: "Script", metadata: {}, status: "ready" });
    const marker = join(root, "running");
    app.store.updateBusinessUnitScript(system.id, unit.id, `await Bun.write(${JSON.stringify(marker)}, "running"); setInterval(() => {}, 1000);`);
    const run = app.store.createBusinessRun(system.id)!;
    const unitRun = app.store.listUnitRuns(run.id)[0];
    const running = app.operator.dispatch(run.id, unitRun.id);
    for (let attempt = 0; attempt < 200 && !existsSync(marker); attempt++) await delay(10);
    expect(existsSync(marker)).toBe(true);
    expect(app.store.getUnitRun(run.id, unitRun.id)?.status).toBe("running");
    const endpoint = `/business-systems/${system.id}`;
    const deleted = await within(request(app, endpoint, "DELETE", { confirmation: "Confirm delete Running Script", scope: "unit_only" }));
    expect(deleted.status).toBe(200);
    expect(await deleted.json()).toMatchObject({ stoppedRuns: 1 });
    await within(running);
    expect((await request(app, `${endpoint}/restore`, "POST")).status).toBe(200);
    expect(app.store.getBusinessRun(run.id)?.status).toBe("cancelled");
    expect(app.store.getUnitRun(run.id, unitRun.id)?.status).toBe("cancelled");
  } finally {
    await app.shutdown();
    await rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 50 });
  }
});

test("recycling a production unit closes its running Registry Machine sandbox", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-recycle-kernel-"));
  const started = deferred<void>();
  const released = deferred<ExecResult>();
  let closed = 0;
  const provider = new class extends LocalProvider {
    override async open(spec: SandboxSpec): Promise<Sandbox> {
      return {
        name: spec.name,
        exec: () => { started.resolve(); return released.promise; },
        close: async () => { closed += 1; released.resolve({ exitCode: null, timedOut: false, durationMs: 0 }); },
      };
    }
  }();
  const dbPath = join(root, "business.db");
  const app = createApp({ storageRoot: root, dbPath, legacyPath: dbPath, runtime: provider });
  try {
    const system = app.store.createBusinessSystem({ name: "Running Machine" });
    const project = app.store.createIntake({ name: "Registry project", business_system_id: system.id, skip_default_units: true });
    const warehouse = new Warehouse(root, app.store.db, app.store.clock);
    const registry = resolve("tests/fixtures/registry-m2");
    const input = await warehouse.add({ type: "agent.task@1.0", files: { "task.json": join(registry, "fixtures", "task", "ok.json") } });
    warehouse.sealMany([[input.id, { steps: 2 }]], null, "sha256:" + "a".repeat(64));
    app.store.updateBusinessSystemMetadata(system.id, { kernel: { registry_root: registry, line: "note-pipeline@1", factory_root: root, inputs: { task: input.id } } });
    app.store.createBusinessUnit({ id: "registry-machine", businessSystemId: system.id, projectId: project.id, kind: "machine", name: "Registry Machine", machineRef: "studio@1", metadata: {}, status: "ready" });
    const endpoint = `/business-systems/${system.id}`;
    const response = await request(app, `${endpoint}/runs`, "POST", {});
    expect(response.status).toBe(201);
    const run = await response.json() as { id: string };
    await within(started.promise);
    expect(closed).toBe(0);
    const legacyId = app.store.getBusinessRun(run.id)?.metadata.legacy_run_id;
    expect(typeof legacyId).toBe("string");
    const deleted = await within(request(app, endpoint, "DELETE", { confirmation: "Confirm delete Running Machine", scope: "unit_only" }));
    expect(deleted.status).toBe(200);
    expect(await deleted.json()).toMatchObject({ stoppedRuns: 1 });
    expect(closed).toBe(1);
    expect(new RunStore(app.store.db, app.store.clock, new RandomIds()).get(String(legacyId)).state).toBe("CANCELLED");
    expect((await request(app, `${endpoint}/restore`, "POST")).status).toBe(200);
    expect(app.store.getBusinessRun(run.id)?.status).toBe("cancelled");
  } finally {
    released.resolve({ exitCode: null, timedOut: false, durationMs: 0 });
    await app.shutdown();
    await rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 50 });
  }
});
