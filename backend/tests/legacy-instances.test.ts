import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Context, CounterIds, Instances, LocalProvider, Runner, Snapshot, instanceConfig, loadSnapshot } from "../src/legacy";

const registry = "tests/fixtures/registry-m2";

function sandboxSpec(root: string) {
  const paths = ["in", "out", "ctl", "workspace"].map((name) => join(root, name));
  for (const path of paths) mkdirSync(path, { recursive: true });
  return {
    name: "unused",
    image: "local",
    mounts: [
      { source: paths[0], target: "/factory/in", readonly: true },
      { source: paths[1], target: "/factory/out", readonly: false },
      { source: paths[2], target: "/factory/ctl", readonly: false },
      { source: paths[3], target: "/workspace", readonly: false },
    ],
  };
}

test("pooled Instances reuse one sandbox, reset it, and isolate job directories", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-instances-"));
  const marker = join(root, "reset.log");
  const reset = [Bun.argv[0], "-e", `const p=${JSON.stringify(marker)}; const old=await Bun.file(p).text().catch(() => ""); await Bun.write(p, old + "x");`];
  const context = Context.open(join(root, "factory"), { ids: new CounterIds() });
  try {
    const snapshot = await loadSnapshot(registry);
    const instances = new Instances(context, snapshot, new LocalProvider({ reset }));
    const machine = { runtime: { instance: "pooled", pool_size: 1, reset: ["reset"] } };
    const firstRoot = join(root, "first");
    const secondRoot = join(root, "second");
    for (const path of [firstRoot, secondRoot]) for (const name of ["in", "out", "ctl", "workspace"]) mkdirSync(join(path, name), { recursive: true });
    const spec = sandboxSpec(join(root, "base"));
    const first = await instances.acquire({ id: "job-1", station: "Station:test@1" } as any, "Station:test@1", machine, spec);
    await Bun.write(join(firstRoot, "in", "input.txt"), "first");
    first.stageIn(firstRoot);
    await Bun.write(join(first.outDir, "old.txt"), "old");
    first.stageOut(firstRoot);
    await instances.release(first);
    expect(await Bun.file(marker).text()).toBe("x");

    const second = await instances.acquire({ id: "job-2", station: "Station:test@1" } as any, "Station:test@1", machine, spec);
    expect(second.record.id).toBe(first.record.id);
    expect(existsSync(join(second.inDir, "input.txt"))).toBe(false);
    expect(existsSync(join(second.outDir, "old.txt"))).toBe(false);
    await instances.release(second, true);
    expect(instances.list()).toEqual([]);
    expect(await Bun.file(marker).text()).toBe("x");
  } finally {
    await context.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("instanceConfig rejects unsafe pooled and resident declarations", () => {
  expect(instanceConfig({ runtime: { instance: "pooled", reset: ["reset"] } })).toMatchObject({ mode: "pooled", poolSize: 1 });
  expect(() => instanceConfig({ runtime: { instance: "pooled" } })).toThrow("机器实例配置不合法");
  expect(() => instanceConfig({ runtime: { instance: "pooled", reset: "sh -c 'bad'" } })).toThrow("机器实例配置不合法");
  expect(() => instanceConfig({ runtime: { instance: "resident", reset: ["reset"] } })).toThrow("机器实例配置不合法");
  expect(() => instanceConfig({ runtime: { instance: "unknown" } })).toThrow("机器实例配置不合法");
});

test("LocalProvider starts and stops an instance command", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-local-command-"));
  const provider = new LocalProvider();
  const spec = sandboxSpec(root);
  try {
    const sandbox = await provider.open({ ...spec, name: "command", command: [Bun.argv[0], "-e", "await Bun.sleep(5000)"] });
    expect(await sandbox.alive?.()).toBe(true);
    await sandbox.close();
    expect(await sandbox.alive?.()).toBe(false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("Runner stages pooled attempts and reuses the instance across jobs", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-runner-instances-"));
  const context = Context.open(join(root, "factory"), { ids: new CounterIds() });
  const marker = join(root, "reset.log");
  try {
    const base = await loadSnapshot("tests/fixtures/registry-m1");
    const docs = structuredClone(base.docs);
    docs["Machine:toolbox@1"].spec.runtime.instance = "pooled";
    docs["Machine:toolbox@1"].spec.runtime.reset = ["reset"];
    const snapshot = new Snapshot(base.root, base.epoch, docs, base.result);
    const commands = {
      "upper-text": [Bun.argv[0], join(import.meta.dir, "../../tests/fakes/tools/upper_text.ts")],
      "count-text": [Bun.argv[0], join(import.meta.dir, "../../tests/fakes/tools/count_text.ts")],
      reset: [Bun.argv[0], "-e", `const p=${JSON.stringify(marker)}; const old=await Bun.file(p).text().catch(() => ""); await Bun.write(p, old + "x");`],
    };
    const runner = new Runner(context, snapshot, new LocalProvider(commands));
    const input = join(root, "input.txt");
    await Bun.write(input, "hello\n");
    const bean = await context.warehouse.add({ type: "note.text@1.0", files: { "note.txt": input } });
    context.warehouse.sealMany([[bean.id, { chars: 5 }]], null, "sha256:" + "a".repeat(64));
    const first = await runner.run(runner.submit("upper@1", { note: bean.id }, {}).id);
    const second = await runner.run(runner.submit("upper@1", { note: bean.id }, {}).id);
    expect(first.state).toBe("SEALED");
    expect(second.state).toBe("SEALED");
    expect(runner.instances.list()).toHaveLength(1);
    expect(await Bun.file(marker).text()).toBe("xx");
    await runner.instances.close();
  } finally {
    context.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("Instances persist lifecycle records and events", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-instance-db-"));
  const context = Context.open(join(root, "factory"), { ids: new CounterIds() });
  try {
    const snapshot = await loadSnapshot(registry);
    const instances = new Instances(context, snapshot, new LocalProvider());
    const spec = sandboxSpec(join(root, "base"));
    const lease = await instances.acquire({ id: "job-persist", station: "Station:test@1" } as any, "Station:test@1", { runtime: { instance: "pooled", reset: [Bun.argv[0], "-e", "process.exit(0)"] } }, spec);
    const row = context.db.query<any>("SELECT state, job, jobs_served FROM instances WHERE id=?").get(lease.record.id);
    expect(row).toMatchObject({ state: "busy", job: "job-persist", jobs_served: 0 });
    await instances.release(lease);
    const released = context.db.query<any>("SELECT state, job, jobs_served FROM instances WHERE id=?").get(lease.record.id);
    expect(released).toMatchObject({ state: "ready", job: null, jobs_served: 1 });
    const events = context.db.query<any>("SELECT type FROM business_events ORDER BY seq").all().map((event) => event.type);
    expect(events).toEqual(["instance.started", "instance.leased", "instance.released"]);
  } finally {
    context.close();
    rmSync(root, { recursive: true, force: true });
  }
});

