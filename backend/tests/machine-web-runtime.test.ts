import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { machineBaseImage } from "../runtime/machine-service-ports";
import { createAsyncApp } from "../src/async-server";
import { SqliteStore } from "../src/db";
import { FakeClock } from "../src/legacy/foundation";
import type { MachineDevelopmentRecord, MachineScope } from "../src/machine-development";
import { MachineWebPlatform } from "../src/machine-web-platform";
import { LocalBlobProvider } from "../src/providers";
import { createApp, startServer } from "../src/server";
import { LocalProvider } from "../src/legacy/sandbox";
import { selectedContainerProvider } from "../runtime/selected";
import { startMachineWebInstance } from "../src/machine-web-instance";
import { reapWebInstances, requireWebCleanup } from "../src/machine-web-ownership";
import { MachinePostgres } from "../src/machine-postgres";
import { createZip } from "../src/zip";

test("Web Machine manual stops survive controller restart and stale requests cannot restart the replacement",{timeout:30_000},async()=>{
  const root=mkdtempSync(join(tmpdir(),"mao-web-intent-"));
  const workspace={root:join(root,"workspace"),container:false};
  const options={storageRoot:root,dbPath:join(root,"state.db"),legacyPath:join(root,"legacy.db"),
    runtime:new LocalProvider(),port:0,dispatchWork:false};
  let app=startServer(options);
  try {
    const system=app.store.createBusinessSystem({name:"Intent"});
    const actor={role:"foreman" as const,id:"foreman",businessSystemId:system.id};
    const {machineId}=await app.machineWeb.development.execute("machine.dev.create",{name:"Orders"},actor) as MachineDevelopmentRecord;
    const run=(op:string,args:Record<string,unknown>={})=>app.machineWeb.development.execute("machine."+op,{machineId,...args},actor,workspace);
    const inspect=()=>run("instance.inspect") as Promise<{generation:string;instanceId?:string;instanceRef?:string;observed:string}>;
    const status=()=>fetch(new URL("/orders/test",app.server.url),{headers:{accept:"application/json"}}).then(async r=>{
      await r.body?.cancel();return r.status;
    });
    await mkdir(workspace.root);
    await writeFile(join(workspace.root,"main.ts"),'Bun.serve({port:3000,fetch:()=>new Response("ok")})');
    await run("dev.commit",{workspaceDir:".",expectedHead:null,message:"Serve orders"});
    const request=await run("dev.request",{reason:"Orders",scope:{path:"/orders",onManagementPort:true,access:"machine",publishers:[]}}) as MachineDevelopmentRecord;
    await run("dev.decide",{decision:"approve",requestId:request.state.pending!.id,reason:"Approved"});
    await run("dev.publish");
    const first=await inspect();
    expect(first).toMatchObject({desired:"running",observed:"ready",provider:"local"});
    expect(first.instanceRef).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(await status()).toBe(200);
    const stop={requestId:"stop",expectedGeneration:first.generation};
    const stopped=await run("instance.stop",stop) as Awaited<ReturnType<typeof inspect>>;
    expect(stopped).toMatchObject({desired:"stopped",observed:"stopped"});
    expect(await status()).toBe(503);
    await expect(run("dev.publish")).rejects.toHaveProperty("code","MACHINE_STOPPED");
    await app.shutdown();
    app=startServer(options);
    await app.machineWeb.reconcile();
    expect(await run("instance.stop",stop)).toEqual(stopped);
    expect(await status()).toBe(503);
    const start={requestId:"start",expectedGeneration:stopped.generation};
    const next=await run("instance.start",start) as Awaited<ReturnType<typeof inspect>>;
    expect(next.observed).toBe("ready");
    expect(next.instanceId).not.toBe(first.instanceId);
    expect(next.instanceRef).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(next.instanceRef).not.toBe(first.instanceRef);
    const restart={requestId:"restart",expectedGeneration:next.generation};
    const replacement=await run("instance.restart",restart) as Awaited<ReturnType<typeof inspect>>;
    expect(replacement.observed).toBe("ready");
    expect(replacement.instanceId).not.toBe(next.instanceId);
    expect(replacement.instanceRef).not.toBe(next.instanceRef);
    expect(await run("instance.restart",restart)).toEqual(replacement);
    await expect(run("instance.stop",stop)).rejects.toHaveProperty("code","MACHINE_DEVELOPMENT_CONFLICT");
    expect(await status()).toBe(200);
    expect(readdirSync(join(root,"machine-web-instances"))).toHaveLength(1);
  } finally {
    await app.shutdown();
    await rm(root,{recursive:true,force:true,maxRetries:5});
  }
});

test("Web Machine supervisor binds runtime lifecycle to start, stop and restart", { timeout: 30_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-web-runtime-lifecycle-"));
  const workspace = { root: join(root, "workspace"), container: false };
  const app = startServer({ storageRoot: root, dbPath: join(root, "state.db"), legacyPath: join(root, "legacy.db"),
    runtime: new LocalProvider(), port: 0, dispatchWork: false });
  try {
    const system = app.store.createBusinessSystem({ name: "Lifecycle" });
    const actor = { role: "foreman" as const, id: "foreman", businessSystemId: system.id };
    const { machineId } = await app.machineWeb.development.execute("machine.dev.create", { name: "Orders" }, actor) as MachineDevelopmentRecord;
    const run = (op: string, args: Record<string, unknown> = {}) => app.machineWeb.development.execute("machine." + op, { machineId, ...args }, actor, workspace);
    await mkdir(workspace.root);
    await writeFile(join(workspace.root, "main.ts"), 'Bun.serve({port:3000,fetch:()=>new Response("ok")})');
    await run("dev.commit", { workspaceDir: ".", expectedHead: null, message: "Serve orders" });
    const request = await run("dev.request", { reason: "Orders", scope: { path: "/orders", onManagementPort: true, access: "machine", publishers: [] } }) as MachineDevelopmentRecord;
    await run("dev.decide", { decision: "approve", requestId: request.state.pending!.id, reason: "Approved" });
    const deadline = new Date(Date.now() + 60_000).toISOString();
    await run("runtime.create", { runtimeId: "web-runtime", kind: "web", totalDeadline: deadline });
    await run("dev.publish");
    const inspect = () => run("runtime.inspect") as Promise<{ runtime?: { status: string; configurationRef?: string; generation: number } }>;
    expect(await inspect()).toMatchObject({ runtime: { status: "ready", generation: 0 } });
    expect((await inspect()).runtime?.configurationRef).toMatch(/^sha256:[0-9a-f]{64}$/);
    const instance = await run("instance.inspect") as { generation: string };
    await run("instance.stop", { requestId: "stop", expectedGeneration: instance.generation });
    expect(await inspect()).toMatchObject({ runtime: { status: "stopped", generation: 0 } });
    const stopped = await run("instance.inspect") as { generation: string };
    await run("instance.start", { requestId: "start", expectedGeneration: stopped.generation });
    expect(await inspect()).toMatchObject({ runtime: { status: "ready", generation: 1 } });
  } finally {
    await app.shutdown();
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

test("Foreman validates, simulates and publishes pinned Web Machine probes before admission and rollback",{timeout:30_000},async()=>{
  const root=mkdtempSync(join(tmpdir(),"mao-web-policy-"));
  const workspace={root:join(root,"workspace"),container:false};
  const app=startServer({storageRoot:root,dbPath:join(root,"state.db"),legacyPath:join(root,"legacy.db"),
    runtime:new LocalProvider(),port:0,dispatchWork:false});
  try {
    const system=app.store.createBusinessSystem({name:"Checks"});
    const actor={role:"foreman" as const,id:"foreman",businessSystemId:system.id};
    const service=app.machineWeb.development;
    const {machineId}=await service.execute("machine.dev.create",{name:"Orders"},actor) as MachineDevelopmentRecord;
    const run=(op:string,args:Record<string,unknown>={})=>service.execute("machine."+op,{machineId,...args},actor,workspace);
    await mkdir(workspace.root);
    await writeFile(join(workspace.root,"machine.web.json"),JSON.stringify({internalPort:3010,healthPath:"/live",
      entrypoint:"main.ts",healthProbes:{document:"/document",tools:"/tools",invalid:"/wrong"}}));
    await writeFile(join(workspace.root,"main.ts"),`
      const calls=[];
      Bun.serve({port:3010,fetch(req){
        const path=new URL(req.url).pathname;
        if (path==="/calls") return Response.json(calls);
        calls.push(path);
        return path==="/wrong"?new Response(null,{status:302,headers:{location:"/live"}}):new Response("ok");
      }});
    `);
    const {commit}=await run("dev.commit",{workspaceDir:".",expectedHead:null,message:"Add health routes"}) as {commit:string};
    const request=await run("dev.request",{reason:"Orders",scope:{path:"/orders",onManagementPort:true,access:"machine",publishers:[]}}) as MachineDevelopmentRecord;
    await run("dev.decide",{decision:"approve",requestId:request.state.pending!.id,reason:"Approved"});
    const baseline=await run("policy.validate",{commit}) as {lifecycle:{baseRef:string}};
    const custom={mode:"custom",baseRef:baseline.lifecycle.baseRef,mrl:
      'module orders.\nrel step(stage:string, hook:string, target:string, seconds:int).\n'+
      'step("attached","document","check_tools",1).\nstep("check_tools","tools","probe",1).'};
    await expect(run("policy.validate",{commit,lifecycle:{...custom,baseRef:"old"}})).rejects.toHaveProperty("code","MACHINE_POLICY_INVALID");
    await expect(run("policy.validate",{commit,lifecycle:{...custom,mrl:custom.mrl.replace('"tools"','"unapproved"')}})).rejects.toHaveProperty("code","MACHINE_POLICY_INVALID");
    await expect(run("policy.simulate",{commit,lifecycle:custom,frame:{stage:"check_tools",outcome:"unknown"}}))
      .resolves.toMatchObject({decision:{action:"inspect",owner:"foreman"}});
    const draft=await run("policy.draft",{commit,lifecycle:custom}) as {lifecycle:{revision:string}};
    expect(await run("policy.diff")).toMatchObject({changed:true,proposed:{mandatory:"/live",
      steps:[{path:"/document"},{path:"/tools"}]}});
    expect(existsSync(join(root,"machine-web-instances"))).toBe(false);
    await expect(run("policy.publish",{commit,revision:"old"})).rejects.toHaveProperty("code","MACHINE_DEVELOPMENT_CONFLICT");
    const release=await run("policy.publish",{commit,revision:draft.lifecycle.revision}) as MachineDevelopmentRecord;
    const calls=()=>fetch(new URL("/orders/calls",app.server.url),{headers:{accept:"application/json"}}).then(r=>r.json()) as Promise<string[]>;
    expect((await calls()).slice(0,3)).toEqual(["/document","/tools","/live"]);
    expect(await run("policy.explain")).toMatchObject({lifecycle:draft.lifecycle,commit});
    await expect(run("dev.publish",{commit,lifecycle:{...custom,mrl:custom.mrl.replace('"tools"','"invalid"')}}))
      .rejects.toHaveProperty("code","MACHINE_HEALTH_FAILED");
    expect((await calls()).slice(0,3)).toEqual(["/document","/tools","/live"]);
    await run("dev.publish",{commit,lifecycle:{mode:"default"}});
    expect((await calls())[0]).toBe("/live");
    await run("policy.rollback",{releaseId:release.state.active!.id});
    expect((await calls()).slice(0,3)).toEqual(["/document","/tools","/live"]);
    expect((await service.get(machineId))!.state.active!.lifecycle).toEqual(draft.lifecycle);
  } finally {
    await app.shutdown();
    await rm(root,{recursive:true,force:true,maxRetries:5});
  }
});

test("Web Machine controller loss stops owned work and recovery requires the original exit receipt", {timeout:15_000}, async()=>{
  const root = mkdtempSync(join(tmpdir(),"mao-web-owner-"));
  const parent = join(root,"machine-web-instances");
  const provider = () => new LocalProvider();
  const controller = Bun.spawn([process.execPath,"--no-env-file","--no-install","-e",`
    import {allocateWebInstance} from "./backend/src/machine-web-ownership";
    import {startOwnedLocal} from "./backend/runtime/local-supervision";
    const allocation = allocateWebInstance(${JSON.stringify(root)},{name:"local"},"orders");
    const marker = allocation.workspace + "/ready";
    const child = startOwnedLocal({...allocation.launch,cwd:allocation.workspace,env:{SystemRoot:process.env.SystemRoot},
      command:[process.execPath,"--no-env-file","-e","await Bun.write('ready','ready'); await Bun.sleep(10000)"]});
    while (child.alive() && !await Bun.file(marker).exists()) await Bun.sleep(20);
    process.exit(child.alive()?0:1);
  `],{stdin:"ignore",stdout:"ignore",stderr:"inherit",timeout:8000});
  try {
    expect(await controller.exited).toBe(0);
    const directory = join(parent,readdirSync(parent)[0]);
    const exit = join(directory,"supervisor","exit");
    for(let i=0;i<120 && !existsSync(exit);i++) await new Promise(resolve=>setTimeout(resolve,25));
    const proof = await Bun.file(exit).json() as Record<string,unknown>;
    expect(proof).toMatchObject({stopped:true,...(process.platform==="win32" && {group:"windows-job",remaining:0})});
    await writeFile(exit,JSON.stringify({...proof,generation:"stale"}));
    await expect(requireWebCleanup(root,provider,"orders")).rejects.toHaveProperty("code","INSTANCE_UNCONFIRMED");
    await requireWebCleanup(root,provider,"unrelated");
    expect(existsSync(directory)).toBe(true);
    await writeFile(exit,JSON.stringify(proof));
    await requireWebCleanup(root,provider,"orders");
    expect(existsSync(directory)).toBe(false);
  } finally {
    await reapWebInstances(root,provider);
    await rm(root,{recursive:true,force:true,maxRetries:5});
  }
});

test("lost container launch replies keep the Web Machine fenced and route a single cleanup incident to Foreman",async()=>{
  const root = mkdtempSync(join(tmpdir(),"mao-web-uncertain-"));
  const clock = new FakeClock();
  const store = new SqliteStore(":memory:",":memory:",{clock});
  const blob = new LocalBlobProvider(join(root,"cas"));
  const launches:string[]=[],removals:string[]=[];
  let offline=true;
  const engine = Object.assign(new LocalProvider(),{
    supportsTcpForward:()=>true,
    open:async ({name}:{name:string})=>{launches.push(name);throw new Error("lost reply");},
    removeWebInstance:async (name:string)=>{removals.push(name);if(offline)throw new Error("offline");},
  });
  Object.defineProperty(engine,"name",{value:"kiri"});
  const provider=()=>engine;
  const platform=new MachineWebPlatform({root,store,blob,provider});
  try {
    const system=store.createBusinessSystem({name:"Orders"});
    const record=await platform.development.execute("machine.dev.create",{name:"Orders",systemId:system.id},
      {role:"foreman",id:"f",businessSystemId:system.id}) as MachineDevelopmentRecord;
    const start=startMachineWebInstance({root,blob,provider,postgres:platform.postgres});
    const candidate={sourceRef:"cas://"+await blob.put(await createZip(new Map([["main.ts",Buffer.from("export {}")]]))),
      machineId:record.machineId,businessSystemId:system.id,commit:"1".repeat(40),
      scope:{path:"/orders",onManagementPort:true,access:"machine" as const,publishers:[]},
      runtime:{internalPort:3000,healthPath:"/"}};
    await expect(start(candidate)).rejects.toHaveProperty("code","INSTANCE_UNCONFIRMED");
    await expect(start(candidate)).rejects.toHaveProperty("code","INSTANCE_UNCONFIRMED");
    expect(launches).toHaveLength(1);
    const directory=join(root,"machine-web-instances");
    expect(readdirSync(directory)).toHaveLength(1);
    await platform.attach(3000);
    await platform.reconcile();
    clock.advance(65);
    await platform.reconcile();
    await platform.close();
    const alerts=store.db.query("SELECT metadata FROM business_talk_messages WHERE metadata LIKE '%machine_runtime_fault%'").all();
    expect(alerts).toHaveLength(1);
    expect(JSON.parse(alerts[0].metadata)).toMatchObject({owner:"foreman",machineId:record.machineId,generations:launches});
    offline=false;
    await requireWebCleanup(root,provider,record.machineId);
    expect(readdirSync(directory)).toHaveLength(0);
    expect([...new Set(removals)]).toEqual(launches);
  } finally {
    offline=false;
    await platform.close();
    await reapWebInstances(root,provider);
    store.close();
    await rm(root,{recursive:true,force:true,maxRetries:5});
  }
});

test("local Web Machines serve pinned Bun and Node sources on distinct loopback ports and stop on close", { timeout: 30_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-web-local-"));
  const blob = new LocalBlobProvider(join(root, "cas"));
  const start = startMachineWebInstance({ root, blob, provider: () => new LocalProvider(), postgres: new MachinePostgres({ root }) });
  const files = new Map([
    ["main.ts", Buffer.from(`
      if (await Bun.file("../../../factory-marker").exists()) throw new Error("Machine is nested under the factory");
      const server = Bun.serve({hostname:"0.0.0.0",port:3000,routes:{"/static":new Response("static")},fetch:r=>Response.json({
        host:server.hostname, base:process.env.MACHINE_BASE_PATH, secret:process.env.MAO_WEB_TEST_SECRET,
        leaked:process.env.MAO_INSTANCE_PROOF || r.headers.get("x-mao-instance") || undefined,
      })});
    `)],
    ["node.js", Buffer.from(`#!/usr/bin/env node
      import {createServer} from "node:http";
      if (!process.versions.bun) throw new Error("Expected the local Bun runtime");
      const server = createServer((req,res)=>res.end(
        req.headers["x-mao-instance"] || req.rawHeaders.some(h=>h.toLowerCase()==="x-mao-instance") ? "internal header" : "node app"
      )).listen(3000, "0.0.0.0");
    `)],
  ]);
  const previous = process.env.MAO_WEB_TEST_SECRET;
  const running: Awaited<ReturnType<typeof start>>[] = [];
  try {
    process.env.MAO_WEB_TEST_SECRET = "private";
    await writeFile(join(root,"factory-marker"),"private");
    const sourceRef = "cas://" + await blob.put(await createZip(files));
    const candidate = { sourceRef, machineId: "app", businessSystemId: "company", commit: "1".repeat(40),
      scope: { path: "/app", onManagementPort: true, access: "machine" as const, publishers: [] },
      runtime: { internalPort: 3000, healthPath: "/", entrypoint: "main.ts" } };
    const first = await start(candidate);
    running.push(first);
    const url = "http://127.0.0.1:" + first.upstreamPort;
    expect((await fetch(url)).status).toBe(403);
    expect((await fetch(url + "/static")).status).toBe(403);
    const headers = new Headers();
    expect(first.authorizeUpstream?.(headers)).toBe(true);
    expect(await fetch(url,{headers}).then(response => response.json())).toEqual({ host: "127.0.0.1", base: "/app/" });
    expect(await fetch(url + "/static",{headers}).then(response => response.text())).toBe("static");
    const second = await start({ ...candidate, runtime: { ...candidate.runtime, command: ["node", "node.js"] } });
    running.push(second);
    expect(second.upstreamPort).not.toBe(first.upstreamPort);
    const secondUrl = "http://127.0.0.1:" + second.upstreamPort;
    expect((await fetch(secondUrl,{headers})).status).toBe(403);
    expect(second.authorizeUpstream?.(headers)).toBe(true);
    expect(await fetch(secondUrl,{headers}).then(response => response.text())).toBe("node app");
    await expect(start({ ...candidate, expectedImageDigest: second.imageDigest })).rejects.toHaveProperty("code", "MACHINE_IMAGE_MISMATCH");
    await expect(start({ ...candidate, runtime: { ...candidate.runtime, image: machineBaseImage } })).rejects.toHaveProperty("code", "MACHINE_LOCAL_ENTRY_REQUIRED");
    await first.close();
    expect(first.authorizeUpstream?.(headers)).toBe(false);
    expect(await first.alive()).toBe(false);
    expect(await second.alive()).toBe(true);
  } finally {
    if (previous === undefined) delete process.env.MAO_WEB_TEST_SECRET;
    else process.env.MAO_WEB_TEST_SECRET = previous;
    await Promise.all(running.map(worker => worker.close()));
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

test("management settings and development requests use the same scoped control plane for both stores", {timeout:30_000}, async () => {
  const root = mkdtempSync(join(tmpdir(),"mao-web-management-"));
  const sync = createApp({storageRoot:root, dbPath:":memory:",legacyPath:":memory:",dispatchWork:false});
  const async = createAsyncApp({root,env:{MAO_STORAGE_MODE:"local", MAO_SQLITE_DSN:"sqlite://:memory:"}, dispatchers:{}});
  try {
    for (const [app, system] of [
      [sync, sync.store.createBusinessSystem({name:"Web apps"})],
      [async, await (await async.store).createBusinessSystem({name:"Async web apps"})],
    ] as const) {
      const url = "http://localhost/api/v1/business-systems/" + system.id + "/machine-development";
      const create = await app.fetch(new Request(url,{method:"POST",body:JSON.stringify({
        op:"machine.dev.create",args:{name:"Order review",systemId:"different-system"},
      })}));
      expect(create.status).toBe(200);
      const record = await create.json() as MachineDevelopmentRecord;
      expect(record.businessSystemId).toBe(system.id);
      const settingsUrl = "http://localhost/api/v1/machine-web/settings";
      const settings = await app.fetch(new Request(settingsUrl));
      expect(await settings.json()).toMatchObject({
        sharedPort:null, items:[{machineId:record.machineId,addresses:[],mappingAddresses:{path:[],port:[]}}],
      });

      const listener = Bun.serve({port:0,hostname:"127.0.0.1",fetch:() => new Response(null)});
      const port = listener.port;
      await listener.stop(true);
      const scope: MachineScope = {onManagementPort:false,onSharedPort:false,port,access:"machine",publishers:[]};
      const dispatch = async (op:string, args:Record<string, unknown>) => app.fetch(new Request(url,{
        method:"POST",body:JSON.stringify({op,args:{machineId:record.machineId,...args}}),
      }));
      const invalid = await dispatch("machine.dev.request",{scope:{...scope,onSharedPort:true},reason:"Path is missing"});
      expect(invalid.status).toBe(400);
      expect(await invalid.json()).toHaveProperty("code","MACHINE_SCOPE_INVALID");
      const reserved = await dispatch("machine.dev.request",{
        scope:{...scope,path:"/readyz",onManagementPort:true},reason:"Reserved readiness path",
      });
      expect(reserved.status).toBe(400);
      expect(await reserved.json()).toHaveProperty("code","MACHINE_SCOPE_INVALID");
      const requested = await (await dispatch("machine.dev.request",{scope,reason:"Use an independent listener"})).json() as MachineDevelopmentRecord;
      const approved = await dispatch("machine.dev.decide",{requestId:requested.state.pending!.id,decision:"approve",reason:"Approve listener"});
      expect(approved.status).toBe(200);
      expect((await approved.json() as MachineDevelopmentRecord).state.approval?.scope).toEqual(scope);
      expect(await (await app.fetch(new Request(settingsUrl))).json()).toMatchObject({items:[{
        machineId:record.machineId,addresses:["http://localhost:" + port + "/"],
        mappingAddresses:{path:[],port:["http://localhost:" + port + "/"]},
      }]});
      expect((await fetch("http://127.0.0.1:" + port + "/sample")).status).toBe(503);
    }
  } finally {
    await Promise.all([sync.shutdown(),async.shutdown()]);
    await rm(root,{recursive:true,force:true,maxRetries:5});
  }
});

test("startup keeps approved paths reserved and management accessible when the shared port is occupied", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-gateway-recovery-"));
  const occupied = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("occupied") });
  const port = occupied.port;
  const clock = new FakeClock();
  const options = { storageRoot: root, dbPath: join(root, "state.db"), legacyPath: join(root, "legacy.db"), dispatchWork: false, clock };
  const seed = createApp(options);
  let restarted: ReturnType<typeof startServer> | undefined;
  try {
    const system = seed.store.createBusinessSystem({ name: "Web recovery" });
    const actor = { role: "foreman" as const, id: "foreman-recovery", businessSystemId: system.id };
    const development = seed.machineWeb.development;
    const machine = await development.execute("machine.dev.create", { systemId: system.id, name: "Orders" }, actor) as MachineDevelopmentRecord;
    const args = { systemId: system.id, machineId: machine.machineId };
    const request = await development.execute("machine.dev.request", {
      ...args, scope: { path: "/orders", onManagementPort: true, access: "machine", publishers: [] }, reason: "Orders app",
    }, actor) as MachineDevelopmentRecord;
    await development.execute("machine.dev.decide", {
      ...args, requestId: request.state.pending!.id, decision: "approve", reason: "Open orders",
    }, actor);
    seed.store.setPlatformRecord("machine_web_gateway", { sharedPort: port });
    await seed.shutdown();

    restarted = startServer({ ...options, hostname: "127.0.0.1", port: 0 });
    const settingsUrl = new URL("/api/v1/machine-web/settings", restarted.server.url);
    const before = await fetch(settingsUrl).then(response => response.json());
    expect(before.sharedPort).toBe(port);
    expect(before.sharedPortError).toContain(String(port));
    expect((await fetch(new URL("/orders/data", restarted.server.url))).status).toBe(503);
    expect(await fetch("http://127.0.0.1:" + port + "/orders").then(response => response.text())).toBe("occupied");

    await occupied.stop(true);
    await restarted.machineWeb.reconcile();
    expect(await fetch(settingsUrl).then(response => response.json())).toHaveProperty("sharedPortError");
    clock.advance(5);
    await restarted.machineWeb.reconcile();
    expect(await fetch(settingsUrl).then(response => response.json())).not.toHaveProperty("sharedPortError");
    expect((await fetch("http://127.0.0.1:" + port + "/orders")).status).toBe(503);

    const disabled = await fetch(settingsUrl, { method: "PATCH", body: JSON.stringify({ sharedPort: null }) });
    expect(await disabled.json()).toMatchObject({ sharedPort: null, items: [{ serving: false }] });
    expect((await fetch(new URL("/orders/data", restarted.server.url))).status).toBe(503);
  } finally {
    void occupied.stop(true);
    await Promise.all([seed.shutdown(), restarted?.shutdown()]);
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

test("recovery discards a candidate when its final state read fails and retries without blocking the gateway", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-gateway-recovery-read-"));
  const clock = new FakeClock();
  const store = new SqliteStore(":memory:", ":memory:", { clock });
  const id = "machine-orders";
  const scope = { path: "/orders", onManagementPort: true, access: "machine", publishers: [] };
  const approval = { id: "approval-orders", scope };
  const active = { id: "release-orders", scope, imageDigest: "sha256:" + "a".repeat(64) };
  const upstream = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("orders") });
  const reservation = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response(null) });
  let reads = 0, starts = 0, closes = 0;
  const platform = new MachineWebPlatform({
    root, store, blob: new LocalBlobProvider(join(root, "cas")), env: {},
    provider: () => { throw new Error("recovery fixture has no container runtime"); },
    start: async () => {
      starts++;
      return { upstreamPort: upstream.port, imageDigest: active.imageDigest, alive: async () => true,
        close: async () => { closes++; } };
    },
  });
  const get = platform.development.get.bind(platform.development);
  platform.development.get = async id => {
    if (++reads === 2) throw new Error("temporary database read failure");
    return get(id);
  };
  const settles = async (work: Promise<unknown>) => {
    const deadline = AbortSignal.timeout(1000);
    expect(await Promise.race([
      work.then(() => "done"),
      new Promise(resolve => deadline.addEventListener("abort", () => resolve("timed out"), { once: true })),
    ])).toBe("done");
  };
  try {
    const system = store.createBusinessSystem({ name: "Orders" });
    store.createBusinessUnit({ id, businessSystemId: system.id, name: "Orders", kind: "machine", status: "ready", metadata: {} });
    store.db.query("INSERT INTO machine_development(machine_id,business_system_id,revision,state) VALUES(?,?,?,?)")
      .run(id, system.id, 1, JSON.stringify({ approval, active, editors: [], releases: [], decisions: [] }));
    await platform.attach(reservation.port);
    await settles(platform.reconcile());
    expect([reads, starts, closes]).toEqual([2, 1, 1]);
    expect((await platform.settings("http://localhost", () => true)).items[0]).toMatchObject({ serving: false });
    await settles(platform.configure(null));
    clock.advance(5);
    await settles(platform.reconcile());
    expect([starts, closes]).toEqual([2, 1]);
    expect((await platform.settings("http://localhost", () => true)).items[0]).toMatchObject({ serving: true });
  } finally {
    await Promise.all([settles(platform.close()), reservation.stop(true), upstream.stop(true)]);
    store.close();
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

test("published local Bun revisions install dependencies and survive remapping, restart and rollback", { timeout: 90_000 },
  async () => verifyPublishedWebMachine(true));

if (process.env.MAO_TEST_WEB_RUNTIME === "1") test("published OCI revisions preserve their data plane through remapping, restart and rollback", {timeout:240_000},
  async () => verifyPublishedWebMachine(false));

async function verifyPublishedWebMachine(local: boolean) {
  const root = mkdtempSync(join(tmpdir(),"mao-web-release-"));
  const workspace = {root:join(root,"workspace"),container:false};
  const source = join(workspace.root,"orders");
  const options = {storageRoot:root,dbPath:join(root,"business.db"),legacyPath:join(root,"legacy.db"),port:0,dispatchWork:false,
    runtime:local ? new LocalProvider() : selectedContainerProvider(process.env.MAO_CONTAINER_RUNTIME === "kiri" ? "kiri" : "podman")};
  let app = startServer(options);
  try {
    const systemId = app.store.createBusinessSystem({name:"Local OCI verification"}).id;
    const actor = {role:"foreman" as const,id:"web-foreman",businessSystemId:systemId};
    const created = await app.machineWeb.development.execute("machine.dev.create",{systemId,name:"Orders"},actor) as MachineDevelopmentRecord;
    const dispatch = (op:string, args: Record<string, unknown>) =>
      app.machineWeb.development.execute("machine.dev." + op,{systemId,machineId:created.machineId,...args},actor,workspace);
    const scope: MachineScope = {path:"/orders",onManagementPort:true,access:"machine",publishers:[]};
    const ask = await dispatch("request",{scope,reason:"Open the local orders app"}) as MachineDevelopmentRecord;
    await dispatch("decide",{requestId:ask.state.pending!.id,decision:"approve",reason:"Approved for the orders app"});
    await mkdir(source,{recursive:true});
    if (local) {
      await mkdir(join(source,"library"));
      await writeFile(join(source,"library","package.json"),JSON.stringify({name:"orders-lib",version:"1.0.0",main:"index.ts"}));
      await writeFile(join(source,"library","index.ts"),"export const ok = 200;");
      await writeFile(join(source,"package.json"),JSON.stringify({ dependencies:{"orders-lib":"file:./library"},scripts:{postinstall:"exit 1"} }));
    } else await writeFile(join(source,"Containerfile"),"FROM " + machineBaseImage + "\nWORKDIR /service\nCOPY app.ts /service/app.ts\nCMD [\"bun\",\"run\",\"app.ts\"]\n");
    await writeFile(join(source,"machine.web.json"),JSON.stringify({internalPort:3444,healthPath:"/ready",
      ...(local ? {entrypoint:"app.ts"} : {containerfile:"Containerfile"})}));
    const commit = async (label:string, expectedHead:string|null, healthy = true) => {
      await writeFile(join(source,"app.ts"), (local ? 'import {ok} from "orders-lib";' : 'const ok = 200;')
        + 'Bun.serve({port:Number(process.env.PORT),fetch:r=>new URL(r.url).pathname==="/ready"?new Response(null,{status:'
        + (healthy ? "ok" : 503) + '}):Response.json({version:' + JSON.stringify(label) + ', basePath:process.env.MACHINE_BASE_PATH})});');
      const result = await dispatch("commit",{workspaceDir:"orders",expectedHead,branch:"main",message:label}) as {commit:string};
      return result.commit;
    };
    const read = () => fetch(new URL("/orders/data",app.server.url),{headers:{accept:"application/json"}}).then(r => r.json());
    const first = await commit("v1",null);
    const released = await dispatch("publish",{commit:first}) as MachineDevelopmentRecord;
    expect(await read()).toEqual({version:"v1",basePath:"/orders/"});
    const second = await commit("v2",first);
    const current = await dispatch("publish",{commit:second}) as MachineDevelopmentRecord;
    expect(await read()).toEqual({version:"v2",basePath:"/orders/"});
    const failed = await commit("bad",second,false);
    await expect(dispatch("publish",{commit:failed})).rejects.toHaveProperty("code","MACHINE_HEALTH_FAILED");
    expect(await read()).toEqual({version:"v2",basePath:"/orders/"});

    const listener = Bun.serve({port:0,hostname:"127.0.0.1",fetch:() => new Response(null)});
    const port = listener.port;
    await listener.stop(true);
    const portRequest = await dispatch("request",{
      scope:{onManagementPort:false,onSharedPort:false,port,access:"machine",publishers:[]},
      reason:"Use a dedicated port",
    }) as MachineDevelopmentRecord;
    const remapped = await dispatch("decide",{
      requestId:portRequest.state.pending!.id,decision:"approve",reason:"Approve dedicated listener",
    }) as MachineDevelopmentRecord;
    expect(remapped.state.active?.id).toBe(current.state.active?.id);
    const dataUrl = "http://127.0.0.1:" + port + "/data";
    const readIndependent = () => fetch(dataUrl).then(response => response.json());
    expect(await readIndependent()).toEqual({version:"v2",basePath:"/"});
    await app.shutdown();
    app = startServer(options);
    for (let attempt = 0; attempt < 240; attempt++) {
      const response = await fetch(dataUrl).catch(() => undefined);
      if (response?.ok) { await response.body?.cancel(); break; }
      if (response) {
        expect(response.status).toBe(503);
        await response.body?.cancel();
      }
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    expect(await readIndependent()).toEqual({version:"v2",basePath:"/"});
    const pathRequest = await dispatch("request",{scope,reason:"Restore path mapping"}) as MachineDevelopmentRecord;
    await dispatch("decide",{requestId:pathRequest.state.pending!.id,decision:"approve",reason:"Restore original path"});
    await dispatch("rollback",{releaseId:released.state.active!.id});
    expect(await read()).toEqual({version:"v1",basePath:"/orders/"});
  } finally {
    await app.shutdown();
    await rm(root,{recursive:true,force:true,maxRetries:5});
  }
}
