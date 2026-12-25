import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Context, CounterIds, Instances, LocalProvider, Runner, Snapshot, instanceConfig, loadSnapshot } from "../src/legacy";

import { AsyncJobRepository, FakeClock } from "../src/legacy";
import { AsyncInstanceStorage } from "../src/legacy/async-instances";
import { BunSqliteStateProvider } from "../src/storage-bun-sql";
import { AsyncProviderStateDatabase } from "../src/state-database";
import type { SandboxSpec } from "../runtime/podman";

const registry = "tests/fixtures/registry-m2";

test("instance default and explicit seconds share one conversion and reject timer overflow", () => {
  const defaults = instanceConfig({});
  expect(defaults).toMatchObject({ healthTimeoutMs:30_000, resetTimeoutMs:120_000, backoffBaseMs:5_000,
    backoffMaxMs:600_000, healthEveryMs:30_000, idleTtlMs:600_000 });
  expect(instanceConfig({runtime:{health:{timeout_s:30,every_s:30}, reset_timeout_s:120,
    backoff_base_s:5, backoff_max_s:600, idle_ttl_s:600}})).toEqual(defaults);
  expect(instanceConfig({runtime:{health:{timeout_s:0.0315}}}).healthTimeoutMs).toBe(32);
  for (const runtime of [{health:{timeout_s:2147484}}, {reset_timeout_s:2147484}, {idle_ttl_s:1e30}])
    expect(() => instanceConfig({runtime})).toThrow();
});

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


test("local reattachment requires a live supervisor for the exact generation and stops owned descendants", { timeout: 25_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-resident-"));
  const directory = join(root, "control");
  const marker = join(root, "child");
  const spec = { ...sandboxSpec(root), name: "mao-inst-test", localLaunch: { directory, generation: "generation-one" },
    command: [process.execPath, "--no-env-file", "-e", `
      const child = Bun.spawn([process.execPath, "--no-env-file", "-e", "await Bun.sleep(8000)"], {windowsHide:true});
      await Bun.write(${JSON.stringify(marker)}, String(child.pid));
      await Bun.sleep(10000);`] };
  const first = new LocalProvider();
  const next = new LocalProvider();
  const sandbox = await first.open(spec);
  try {
    for (let i = 0; i < 100 && !existsSync(marker); i++) await new Promise(resolve => setTimeout(resolve, 25));
    expect(existsSync(marker)).toBe(true);
    const attached = await next.attach(spec);
    expect(await Promise.all([attached.alive!(),sandbox.alive!()])).toEqual([true,true]);
    await expect(next.attach({ ...spec, localLaunch: undefined })).rejects.toMatchObject({ code: "INSTANCE_UNCONFIRMED" });
    const wrong = await next.attach({ ...spec, localLaunch: { directory, generation: "wrong" } });
    await expect(Promise.resolve(wrong.alive!())).rejects.toMatchObject({ code: "INSTANCE_UNCONFIRMED" });
    await expect(wrong.close()).rejects.toMatchObject({ code: "INSTANCE_UNCONFIRMED" });
    expect(await sandbox.alive!()).toBe(true);
    await attached.close();
    expect(await sandbox.alive!()).toBe(false);
    expect(attached.stopReceipt!()).toMatchObject({ generation: "generation-one", stopped: true });
    if (process.platform === "win32") {
      expect(attached.stopReceipt!()).toMatchObject({ group: "windows-job", remaining: 0 });
      const pid = Number(await Bun.file(marker).text());
      let alive = false;
      try { alive = process.kill(pid, 0); } catch {}
      expect(alive).toBe(false);
    }
    await expect(sandbox.exec(["bun", "-v"], { stdout: join(root, "out.log"), stderr: join(root, "err.log"), timeoutMs: 1000 }))
      .rejects.toMatchObject({ code: "SANDBOX_CLOSED" });
  } finally {
    await sandbox.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  }
});

test("local reaping is scoped to the owned job attempt and is idempotent", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-reap-"));
  const provider = new LocalProvider();
  const spec = sandboxSpec(root);
  const current = await provider.open({ ...spec, name: "mao-work-1", command: [process.execPath, "-e", "await Bun.sleep(10000)"] });
  const other = await provider.open({ ...spec, name: "mao-work-2" });
  try {
    expect(await provider.reap("work", 1)).toBe(1);
    expect(await current.alive!()).toBe(false);
    expect(await other.alive!()).toBe(true);
    expect(await provider.reap("work", 1)).toBe(0);
  } finally {
    await Promise.all([other.close(), current.close()]);
    rmSync(root, { recursive: true, force: true });
  }
});

const residentStation = "Station:upper@1";
async function residentSnapshot(command: string[]) {
  const base = await loadSnapshot("tests/fixtures/registry-m1");
  const docs = structuredClone(base.docs);
  delete docs["Station:writer@1"];
  Object.assign(docs["Machine:toolbox@1"].spec.runtime, { instance: "resident", command, restart: { max: 2 }, backoff_base_s: 1 });
  return new Snapshot(base.root, base.epoch, docs, base.result);
}

test("resident intent fences concurrent launches and manual stops survive recovery on both stores", { timeout: 30_000 }, async () => {
  for (const asyncStorage of [false, true]) {
    const root = mkdtempSync(join(tmpdir(), "mao-resident-store-"));
    const clock = new FakeClock();
    const context = Context.open(root, { clock });
    const db = AsyncProviderStateDatabase.from(new BunSqliteStateProvider({ dsn: "sqlite://:memory:" }));
    const storage = new AsyncInstanceStorage(root, db, clock, context.ids);
    await new AsyncJobRepository(db, clock, context.ids).init();
    await storage.init();
    const snapshot = await residentSnapshot([process.execPath, "-e", "await Bun.sleep(60000)"]);
    const store = asyncStorage ? storage : context;
    const make = () => new Instances(store, snapshot, new LocalProvider());
    const first = make(), second = make(), last = make();
    try {
      const results = await Promise.all([first.reconcile(), second.reconcile()]);
      expect(results.flatMap(item => item.started)).toEqual([residentStation]);
      const [initial] = await first.listAsync();
      expect(initial).toMatchObject({ desired: "running", state: "ready" });
      await Promise.all([first.close(), second.close()]);
      await last.recover();
      expect(last.ready(residentStation)).toBe(true);
      expect((await last.listAsync())[0].id).toBe(initial.id);
      expect(await last.stop(initial.id)).toMatchObject({ desired: "stopped", state: "stopped" });
      clock.advance(1200);
      expect((await last.reconcile()).started).toEqual([]);
      expect((await first.reconcile()).started).toEqual([]);
      await first.restart(residentStation);
      expect((await first.reconcile()).started).toEqual([residentStation]);
      const [next] = await first.listAsync();
      expect(next.id).not.toBe(initial.id);
      expect(next.sandbox).not.toBe(initial.sandbox);
      expect(next.revision).toBeGreaterThan(initial.revision!);
      await first.stop(next.id);
    } finally {
      await Promise.all([first.close(), second.close(), last.close()]);
      await make().stop(residentStation);
      context.close();
      await db.close();
      rmSync(root, { recursive: true, force: true, maxRetries: 5 });
    }
  }
});

test("a lost launch receipt recovers the same process and a failed cleanup cannot certify stopped", { timeout: 20_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-resident-lost-"));
  const context = Context.open(root);
  const snapshot = await residentSnapshot([process.execPath, "-e", "await Bun.sleep(60000)"]);
  let launches = 0, failClose = true;
  class LostReceipt extends LocalProvider {
    async open(spec: SandboxSpec) {
      expect(context.db.query("SELECT state FROM instances WHERE sandbox=?").get(spec.name)).toMatchObject({ state: "starting" });
      const sandbox = await super.open(spec);
      if (++launches === 1) throw new Error("lost launch reply");
      return sandbox;
    }
    async attach(spec: SandboxSpec) {
      const sandbox = await super.attach(spec);
      const close = sandbox.close.bind(sandbox);
      sandbox.close = async () => {
        if (failClose) throw new Error("cleanup not confirmed");
        return close();
      };
      return sandbox;
    }
  }
  const provider = new LostReceipt();
  const first = new Instances(context, snapshot, provider);
  const second = new Instances(context, snapshot, provider);
  try {
    expect((await first.reconcile()).failed).toEqual([residentStation]);
    const [initial] = first.list();
    expect(initial.state).toBe("reconciling");
    await second.recover();
    expect(second.list()).toMatchObject([{ id: initial.id, state: "ready" }]);
    await expect(second.stop(initial.id)).rejects.toThrow("cleanup not confirmed");
    expect(second.list()).toMatchObject([{ desired: "stopped", state: "reconciling" }]);
    expect(context.db.query("SELECT type FROM business_events WHERE type='instance.stopped'").all()).toEqual([]);
    failClose = false;
    await first.reconcile();
    expect(first.list(undefined, { includeStopped: true })).toMatchObject([{ desired: "stopped", state: "stopped" }]);
    expect(launches).toBe(1);
  } finally {
    failClose = false;
    await Promise.all([first.close(), second.close()]);
    await new Instances(context, snapshot, provider).stop(residentStation);
    context.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

test("a legacy local row without process identity cannot attach, restart or report a successful stop", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-resident-legacy-"));
  const context = Context.open(root);
  const snapshot = await residentSnapshot(["missing-command"]);
  const instances = new Instances(context, snapshot, new LocalProvider());
  try {
    context.db.query("INSERT INTO instances (id,station,mode,digest,state,sandbox,started_at,updated_at) VALUES (?,?,?,?,?,?,?,?)")
      .run("inst-old", residentStation, "resident", "legacy", "ready", "mao-inst-old", "then", "then");
    await instances.recover();
    expect(instances.ready(residentStation)).toBe(false);
    expect((await instances.reconcile()).started).toEqual([]);
    expect((await instances.reconcile()).started).toEqual([]);
    expect(await instances.stop(residentStation)).toMatchObject({ desired: "stopped", state: "reconciling" });
    await expect(instances.restart(residentStation)).rejects.toMatchObject({ code: "INSTANCE_UNCONFIRMED" });
    expect(instances.list()).toHaveLength(1);
  } finally {
    await instances.close();
    context.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("unstable residents retain their retry budget across generations and controller restarts", { timeout: 20_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-resident-crash-"));
  const clock = new FakeClock();
  const context = Context.open(root, { clock });
  const snapshot = await residentSnapshot([process.execPath, "-e", "await Bun.sleep(60000)"]);
  const runtime = snapshot.docs["Machine:toolbox@1"].spec.runtime;
  runtime.health = { run: [process.execPath, "-e", "process.exit(1)"] };
  const first = new Instances(context, snapshot, new LocalProvider());
  const next = new Instances(context, snapshot, new LocalProvider());
  try {
    expect((await first.reconcile()).failed).toEqual([residentStation]);
    expect(first.list()).toMatchObject([{ state: "failed", failures: 1, error:{ check:{stage:"health",reason:"exit",exitCode:1} } }]);
    await first.close();
    expect((await next.reconcile()).started).toEqual([]);
    clock.advance(2);
    expect((await next.reconcile()).failed).toEqual([residentStation]);
    expect(next.list()).toMatchObject([{ state: "crashed", failures: 2 }]);
    clock.advance(1000);
    expect((await next.reconcile()).started).toEqual([]);
    expect(next.list(undefined, { includeStopped: true })).toHaveLength(2);
    await next.stop(residentStation);
  } finally {
    await Promise.all([first.close(), next.close()]);
    context.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

import { compileResidentPolicy, residentRevision } from "../src/machine-lifecycle";

const customPolicy = (facts:string) => ({mode:"custom",baseRef:residentRevision,mrl:
  "module project.\nrel step(stage:string, hook:string, target:string, seconds:int).\n"+facts});

test("resident MRL rejects missing, ambiguous, cyclic and over-budget checks before starting", async () => {
  const hooks={ health:["health"] };
  const start='step("attached","health","check_document",10).\n';
  const end='step("check_document","health","probe",10).\n';
  const policy=compileResidentPolicy(customPolicy(start+end),hooks);
  expect(policy.revision).not.toBe(residentRevision);
  expect(compileResidentPolicy({mode:"default"}).revision).toBe(residentRevision);
  for(const facts of [start, end, start+start+end, start+'step("attached","health","probe",3).'+end,
    start+'step("check_document","health","check_document",1).',
    start+end+'step("check_unreachable","health","probe",1).',start+end.replace(",10",",0"),
    start+end.replace(",10",",61"),start+end.replace("health","exec"),start+end.replace("probe","admit"),
    start+end.replace(",10",",2+1"),start+end+'step("probe","health","ready",1).']) {
    expect(()=>compileResidentPolicy(customPolicy(facts),hooks)).toThrow();
  }
  expect(()=>compileResidentPolicy({...customPolicy(start+end),baseRef:"unpublished"},hooks)).toThrow();
  expect(await policy.run(async()=>true,async()=>false)).toMatchObject({action:"drain"});
  expect(await policy.run(async()=>false,async()=>true)).toMatchObject({action:"drain"});
  expect(policy.outcome("check_document","unknown")).toMatchObject({action:"inspect",owner:"foreman"});
  expect(policy.disposition("stopped","unknown",false)).toMatchObject({action:"inspect",owner:"foreman"});
  expect(policy.disposition("stopped","absent",false).action).toBe("retire");
  expect(policy.disposition("running","absent",true).action).toBe("quarantine");
});

test("custom resident probes run before mandatory health and the policy revision is recorded", {timeout:30_000}, async()=>{
  const root=mkdtempSync(join(tmpdir(),"mao-resident-policy-"));
  const marker=join(root,"checks.txt");
  const context=Context.open(root);
  const snapshot=await residentSnapshot([process.execPath,"-e","await Bun.sleep(60000)"]);
  const runtime=snapshot.docs["Machine:toolbox@1"].spec.runtime;
  const check=(stage:string)=>[process.execPath,"--no-env-file","-e",
    "import {appendFileSync} from 'node:fs';appendFileSync("+JSON.stringify(marker)+","+JSON.stringify(stage)+")"];
  runtime.health={probes:{document:check("doc "),tools:check("mcp ")},run:check("healthy")};
  runtime.lifecycle=customPolicy('step("attached","document","check_tools",5).\nstep("check_tools","tools","probe",5).');
  const instances=new Instances(context,snapshot,new LocalProvider());
  try{
    const result=await instances.reconcile();
    if (!result.started.length) {
      const row=instances.list()[0];
      const logs=join(root,"instances",row.id,"logs");
      const detail=await Promise.all(["attached","check_tools","health"].map(key=>Bun.file(join(logs,key+".stderr")).text().catch(()=>"absent")));
      const event=context.db.query("SELECT data FROM business_events WHERE type='instance.failed'").get();
      throw Error(JSON.stringify([result,row.error,detail,event,await Bun.file(marker).text().catch(()=>"absent")]));
    }
    expect(result.started).toEqual([residentStation]);
    expect(await Bun.file(marker).text()).toBe("doc mcp healthy");
    const row=context.db.query("SELECT data FROM business_events WHERE type='instance.starting'").get();
    expect(JSON.parse(row.data).policy).toBe(compileResidentPolicy(runtime.lifecycle,runtime.health.probes).revision);
    expect(instances.ready(residentStation)).toBe(true);
  }finally{
    await instances.stop(residentStation);
    await instances.close();
    context.close();
    rmSync(root,{recursive:true,force:true,maxRetries:5});
  }
});
