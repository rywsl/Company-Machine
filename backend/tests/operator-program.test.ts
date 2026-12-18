import { test, expect } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SqliteStore } from "../src/db";
import { AsyncBusinessStore } from "../src/async-db";
import { AsyncProviderStateDatabase } from "../src/state-database";
import { BunSqliteStateProvider } from "../src/storage-bun-sql";
import { LocalBlobProvider } from "../src/providers";
import { OperatorSkills } from "../src/operator-skills";
import { OperatorCoordinator } from "../src/operator";
import { AsyncOperatorCoordinator } from "../src/async-coordinators";
import { EventBus } from "../src/event-bus";
import type { OfficialSpawn } from "../src/harness";
import { request } from "../src/legacy/factoryctl";
import { OperatorProgram, operatorExecution } from "../src/operator-program";
import type { FrozenProduction } from "../src/production-delivery";

const imports = `
import { pathToFileURL } from "node:url";
import { join } from "node:path";
const {script,request} = await import(pathToFileURL(join(process.env.MAO_PLATFORM_CONTRACT_ROOT, "machine.mjs")).href);
const {input,checkpoint,task} = await script.readInput();
`;
const files = (code: string) => ({
  key: "workflow", applicability: "versioned work", summary: "Run the saved program",
  files: [{path:"main.ts",content:imports + code}, {path:"lib/format.ts",content:"export const format = n => n + 1;"}],
});

async function setup(mode: "sync" | "async", scripts: string[]) {
  const root = mkdtempSync(join(tmpdir(), "mao-program-test-"));
  const sync = mode === "sync" ? new SqliteStore(":memory:", ":memory:") : undefined;
  const asyncStore = sync ? undefined : await AsyncBusinessStore.open(AsyncProviderStateDatabase.from(
    new BunSqliteStateProvider({ dsn: "sqlite://:memory:" })));
  const store = sync ?? asyncStore!;
  const skills = new OperatorSkills(store.db, new LocalBlobProvider(root), () => store.clock.now().toISOString());
  const calls: unknown[] = [];
  let launches = 0;
  const spawn: OfficialSpawn = async (_argv, options) => {
    const index = launches++;
    if (index >= scripts.length) throw new Error("unexpected-agent-launch");
    const send = async (op: string, args: Record<string, unknown> = {}) => {
      const response = await request(op, args, { ctl: options.operatorMailbox!, pollIntervalMs: 5, timeoutMs: 4000 });
      calls.push(response);
      if (!response.ok) throw Error(JSON.stringify(response));
      return response.result as Record<string, unknown>;
    };
    if (!scripts[index]) return {stdout:new Response('{"type":"turn.completed"}\n').body!,kill() {}};
    const prior = index ? await send("operator.script.status") : undefined;
    const saved = await send("operator.skill.save", files(scripts[index]));
    await send("operator.script.start", {versionId:saved.versionId,requestId:"execute-"+index,
      input:{seed:41},resumeFrom:prior?.scriptId});
    return {stdout:new Response('{"type":"turn.completed"}\n').body!,kill() {}};
  };
  const coordinator = () => sync ? new OperatorCoordinator({store:sync,skills,events:new EventBus(sync),spawn})
    : new AsyncOperatorCoordinator({store:asyncStore!,skills,spawn});
  const operator = coordinator();
  const system = await store.createBusinessSystem({name:"Generic"});
  const project = sync ? sync.createIntake({business_system_id:system.id,name:"Suite"})
    : await asyncStore!.createProject({businessSystemId:system.id,name:"Suite"});
  const unit = sync ? sync.getBusinessUnit(project.id + ":operator")! : await asyncStore!.createBusinessUnit({
    id:"op",businessSystemId:system.id,projectId:project.id,kind:"operator",name:"Runner",status:"ready",metadata:{},
  });
  await store.saveHarnessProfile({runtime:"codex",role:"operator",baseUrl:"",model:"fixture",mode:"session"});
  const run = sync ? sync.createBusinessRun(system.id)! : await asyncStore!.createBusinessRun({businessSystemId:system.id});
  const id = (await store.listUnitRuns(run.id)).find(row=>row.unitId===unit.id)!.id;
  const dispatch = (worker = operator) => worker.dispatch(run.id,id);
  const row = () => store.getUnitRun(run.id,id);
  const snapshot = async () => {
    const p = await store.db.query<{snapshot:string}>("SELECT snapshot FROM operator_programs WHERE unit_run_id=?").get(id);
    return p && JSON.parse(new TextDecoder().decode(await skills.blob.get(p.snapshot)));
  };
  const scope = {businessSystemId:system.id,unitId:unit.id,runId:run.id,unitRunId:id,attempt:1};
  return {scope,skills,store,operator,coordinator,dispatch,row,snapshot,calls,launches:()=>launches,close:async()=>{
    await operator.close(); await store.close(); rmSync(root,{recursive:true,force:true});
  }};
}

test("managed programs release one Agent, checkpoint large chunks and resume after a rate limit on both stores", {timeout:30000},async()=>{
  for (const mode of ["sync","async"] as const) {
    const f = await setup(mode,[`
      import {format} from "./lib/format.ts";
      if (!checkpoint) {
        const refs = await script.writeChunks(new Uint8Array(600000).fill(input.seed));
        await script.checkpoint({refs});
        await script.progress({stage:1});
        script.finish({status:"waiting",reason:"rate_limit",resumeAt:new Date(Date.now()+450).toISOString()});
      } else {
        const b = await script.readChunks(checkpoint.refs);
        script.finish({status:"completed",result:{n:format(b[b.length-1]),length:b.length,unit:task.unitRunId}});
      }
    `]);
    try {
      await f.dispatch();
      const saved = await f.snapshot();
      expect({mode,row:(await f.row())?.error,calls:f.calls,status:saved?.status,diagnostics:saved?.diagnostics}).toMatchObject({status:"completed"});
      expect(saved).toMatchObject({executions:2,waitCount:1,interventions:0,progress:{stage:1},
        result:{n:42,length:600000,unit:f.scope.unitRunId}});
      expect(f.launches()).toBe(1);
      expect((await f.store.listHumanActionCards())).toHaveLength(0);
      expect(saved.history.map((r:{event:string})=>r.event)).toEqual(["queued","started","checkpoint","progress","waiting","resumed","completed"]);
      expect((await f.row())?.status).toBe("completed");
    } finally {await f.close();}
  }
});

test("an unexpected fault wakes the Operator once and the repaired draft inherits the confirmed checkpoint", {timeout:30000},async()=>{
  for (const mode of ["sync","async"] as const) {
    const f=await setup(mode,[
      'await script.checkpoint({n:input.seed}); script.finish({status:"needs_agent",reason:"unexpected_state",diagnostics:{step:2}});',
      'script.finish({status:"completed",result:checkpoint.n+1});',
    ]);
    try {
      await f.dispatch();
      if (mode==="sync") await f.dispatch();
      expect(f.launches()).toBe(2);
      expect(f.calls[2]).toMatchObject({ok:true,result:{status:"needs_agent",reason:"unexpected_state",checkpoint:{n:41},diagnostics:{step:2}}});
      expect(await f.snapshot()).toMatchObject({status:"completed",result:42,interventions:1});
      expect((await f.row())?.status).toBe("completed");
      expect(await f.store.listHumanActionCards()).toHaveLength(0);
    } finally {await f.close();}
  }
});

test("a lost worker is fenced and a new supervisor resumes its persisted program without another Agent", {timeout:30000},async()=>{
  for (const mode of ["sync","async"] as const) {
    const f = await setup(mode,[`
      if (!checkpoint) {
        await script.checkpoint({cursor:input.seed});
        script.finish({status:"waiting",reason:"temporary_unavailable",resumeAt:new Date(Date.now()+1400).toISOString()});
      } else script.finish({status:"completed",result:checkpoint.cursor+1});
    `]);
    const next = f.coordinator();
    try {
      const running = f.dispatch();
      for (let i=0; i<300 && (await f.snapshot())?.status!=="waiting"; i++) {
        await new Promise(resolve=>setTimeout(resolve,20));
      }
      expect((await f.snapshot())?.status).toBe("waiting");
      if (next instanceof OperatorCoordinator) {
        await f.store.db.query("UPDATE unit_run_owners SET pid=2147483647 WHERE unit_run_id=?").run(f.scope.unitRunId);
        next.reconcileInterruptedRuns();
      } else {
        const store = f.store as AsyncBusinessStore;
        await store.recoverStaleUnitRuns(new Date(Date.now()+30_000).toISOString());
      }
      await f.operator.close();
      await running;
      expect((await f.row())?.status).toBe("queued");
      await f.dispatch(next);
      expect(await f.snapshot()).toMatchObject({status:"completed",executions:2,result:42});
      expect(f.launches()).toBe(1);
      expect((await f.row())?.status).toBe("completed");
      expect(await f.store.db.query("SELECT * FROM operator_faults WHERE unit_run_id=?").all(f.scope.unitRunId)).toHaveLength(0);
    } finally { await next.close(); await f.close(); }
  }
});

test("program controls enforce ownership, idempotent starts, scoped bytes and bounded retries", async()=>{
  const f = await setup("sync",[]);
  const store = f.store as SqliteStore;
  const {scope,skills} = f;
  let time = Date.now();
  const owner = {token:"claim",scope:null,pid:process.pid};
  try {
    expect(store.claimUnitRun(scope.runId,scope.unitId,"session",owner)).toBeDefined();
    await skills.select(scope,false);
    const saved = await skills.mailbox(scope,"operator.skill.save",files("script.finish({status:'completed'});"),async()=>{},v=>v) as {versionId:string};
    const options = {scope,skills,db:store.db,claim:{owner:owner.token},verify:async()=>{},redact:(v:unknown)=>v,
      now:()=>new Date(time+=61_000),event:()=>{}};
    const engine = new OperatorProgram(options);
    const call = (op:string,args:Record<string,unknown>={})=>engine.wrap(undefined)("operator.script."+op,args,"test");
    const params = {versionId:saved.versionId,input:{n:1},requestId:"start"};
    const launch = await call("start",params) as {scriptId:string};
    expect(await call("start",params)).toMatchObject({scriptId:launch.scriptId,replayed:true});
    await expect(call("start",{...params,input:{n:2}})).rejects.toThrow();
    expect(await call("pause")).toMatchObject({status:"paused"});
    expect(await call("resume")).toMatchObject({accepted:true});
    const digest = await skills.blob.put(Buffer.from("private"));
    await expect(call("get",{digest})).rejects.toThrow();
    const wrote = await call("put",{data:Buffer.from("public").toString("base64")}) as {digest:string};
    expect(await call("get",wrote)).toMatchObject({data:Buffer.from("public").toString("base64")});
    const stale = new OperatorProgram({...options,claim:{owner:"other"}});
    await stale.restore();
    await expect(stale.wrap(undefined)("operator.script.stop",{},"test")).rejects.toThrow();
    let count=0;
    const result = await engine.run(async()=>{
      count++;
      return JSON.stringify({status:"failed",reason:"rate_limit",resumeAt:new Date(time+70_000).toISOString()});
    },new AbortController().signal);
    expect(result).toBe("needs_agent");
    expect(count).toBe(6);
    expect(await call("status")).toMatchObject({reason:"rate_limit",waitCount:5,interventions:1});
    expect(await call("resume")).toMatchObject({accepted:true});
    expect(await call("stop")).toMatchObject({status:"stopped"});
    expect(engine.ready).toBe(false);
    await expect(call("resume")).rejects.toThrow();
  } finally {await f.close();}
});

test("an unresolved Agent repair goes to the Foreman even if the Harness ends silently", {timeout:15000},async()=>{
  for (const mode of ["sync","async"] as const) {
    const f=await setup(mode,['script.finish({status:"needs_agent",reason:"rate_limit",checkpoint:{n:2}});',""]);
    try {
      await f.dispatch();
      if (mode==="sync") await f.dispatch();
      expect(f.launches()).toBe(2);
      expect(await f.row()).toMatchObject({status:"waiting_resources",error:"operator-execution-fault"});
      const fault = await f.store.db.query<{details:string}>("SELECT details FROM operator_faults WHERE unit_run_id=?").get(f.scope.unitRunId);
      expect(JSON.parse(fault!.details)).toMatchObject({execution:{cause:"rate_limit"}});
      expect(await f.store.listHumanActionCards()).toHaveLength(0);
    } finally {await f.close();}
  }
});

test("script-first routing respects frozen intent, judgment work and prior execution evidence", () => {
  const base = { outputs: [{ required: true }], automation: { preferredMode: "hybrid", deterministicInput: true,
    replacementMode: "script", replaceable: true } } as FrozenProduction;
  for (const preferredMode of ["hybrid", "script", "program"] as const) {
    expect(operatorExecution({ ...base, automation: { ...base.automation!, preferredMode } })).toEqual({
      nextAction: "prepare_script", deliveryBy: "script",
    });
  }
  for (const contract of [undefined, { ...base, automation: undefined }, { ...base, outputs: [] },
    { ...base, automation: { ...base.automation!, deterministicInput: false } },
    { ...base, automation: { ...base.automation!, agentOnlyReason: "judgment" } },
    { ...base, automation: { ...base.automation!, preferredMode: "agent" as const } }]) {
    expect(operatorExecution(contract)).toEqual({ nextAction: "choose", deliveryBy: "operator" });
  }
  expect(operatorExecution(base, { status: "needs_agent", reason: "rate_limit" }).nextAction).toBe("diagnose");
  expect(operatorExecution(base, { status: "needs_agent", reason: "delivery_incomplete" }).nextAction).toBe("repair_script");
  expect(operatorExecution(base, { status: "needs_agent", reason: "script_failed" }, true).nextAction).toBe("finish");
});

test("repeated execution faults stop the repair loop and reach the Foreman without a user card", { timeout: 30_000 }, async () => {
  for (const mode of ["sync","async"] as const) {
    const f = await setup(mode, [1,2,3].map(n =>
      'script.finish({status:"needs_agent",reason:"script_failed",checkpoint:{round:' + n + '}});'));
    try {
      await f.dispatch();
      if (mode === "sync") { await f.dispatch(); await f.dispatch(); }
      expect(f.launches()).toBe(3);
      expect(await f.snapshot()).toMatchObject({ interventions: 3, checkpoint: { round: 3 }, lastFault: { reason: "script_failed", count: 3 } });
      expect(await f.row()).toMatchObject({ status: "waiting_resources", error: "operator-execution-fault" });
      expect(await f.store.db.query("SELECT * FROM operator_faults WHERE unit_run_id=?").all(f.scope.unitRunId)).toHaveLength(1);
      expect(await f.store.listHumanActionCards()).toHaveLength(0);
    } finally { await f.close(); }
  }
});
