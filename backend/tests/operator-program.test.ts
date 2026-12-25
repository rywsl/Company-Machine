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

test("managed script decisions cover every frame and reject missing, overlapping and unsafe branches", async () => {
  const { compileScriptBoundary, scriptBoundary, decideScriptExit } = await import("../src/script-boundary");
  const text = await Bun.file("spec/mrl/machine/script-boundary.mrl").text();
  expect(scriptBoundary.size).toBe(48);
  expect(compileScriptBoundary(text.replaceAll("\r\n","\n")).revision).toBe(scriptBoundary.revision);
  for (const candidate of [
    text.replace(/decision\("dispatch".+/, ""),
    text + '\ndecision("repair","author",300).',
    text.replace('decision("reconcile","author",60)', 'decision("retry","author",0)'),
    text.replace('decision("foreman","author",60)', 'decision("repair","author",300)'),
    text.replace('decision("repair","author",300)', 'decision("repair","author",0)'),
  ]) expect(() => compileScriptBoundary(candidate)).toThrow("SCRIPT_BOUNDARY_COUNTEREXAMPLE");
  const ctx = { businessSystemId:"business", unitId:"op", runId:"r", unitRunId:"u", attempt:1 };
  const origin = { context:ctx, entry:"a.ts", codeDigest:"d", entryDigest:"e", contextRef:"c", sourceVersion:"v", originId:"o" };
  expect(decideScriptExit(ctx,origin,"fault",0,0).action).toBe("repair");
  expect(decideScriptExit({...ctx,businessSystemId:"foreign"},origin,"fault",0,0)).toMatchObject({action:"hold",responsible:"foreman"});
  expect(decideScriptExit({...ctx, attempt:2},origin,"fault",0,0).action).toBe("dispatch");
  expect(decideScriptExit({...ctx, unitId:"op-B"},origin,"fault",0,0).action).toBe("dispatch");
  expect(decideScriptExit(ctx,undefined,"transient",0,0).action).toBe("hold");
  expect(decideScriptExit(ctx,origin,"unknown",5,3).action).toBe("reconcile");
  expect(decideScriptExit(ctx,origin,"transient",1,2).action).toBe("escalate");
  expect(() => decideScriptExit(ctx,origin,"transient",-1,0)).toThrow("SCRIPT_BOUNDARY_INVALID_COUNTER");
});

test("script supervision persists the author and evidence atomically and escalates once per deadline", {timeout:30000}, async () => {
  const { recoverLocalRepairs } = await import("../src/machine-supervision");
  for (const mode of ["sync","async"] as const) {
    const f=await setup(mode,[
      'script.finish({status:"needs_agent",reason:"unknown_dialog"});',
      'script.finish({status:"completed",result:123});',
    ]);
    try {
      await f.dispatch();
      if (mode==="sync") await f.dispatch();
      const db=f.store.db;
      const read = () => db.query("SELECT * FROM supervised_work WHERE unit_run_id=?").get(f.scope.unitRunId);
      const work = await read();
      expect(work).toMatchObject({ phase:"verifying", revision:2, owner_role:"operator", owner_ref:f.scope.unitId });
      expect(JSON.parse(work.evidence)).toMatchObject({ execution:f.scope, origin:{ context:f.scope, entry:"main.ts" }, reason:"unknown_dialog" });
      expect((await f.row())?.status).toBe("completed");
      expect(await db.query("SELECT event_type FROM supervision_events WHERE work_id=? ORDER BY revision").all(work.id))
        .toEqual([{event_type:"boundary_exit"},{event_type:"replacement"}]);
      const expire = async () => {
        await db.query("UPDATE supervised_work SET next_wake_at=? WHERE id=?").run("2020-01-01T00:00:00.000Z",work.id);
        const tick = () => {
          const store = f.store;
          if (store instanceof SqliteStore) recoverLocalRepairs(store.db, store.timestamp(), input=>store.enqueueForemanTalk(input).envelope.id);
          else return store.recoverScriptRepairs();
        };
        await tick();
        await tick();
      };
      await expire();
      expect(await read()).toMatchObject({phase:"escalated",owner_role:"foreman",revision:3});
      await expire();
      expect(await read()).toMatchObject({phase:"quarantined",owner_role:"foreman",revision:4});
      await expire();
      expect(await read()).toMatchObject({phase:"quarantined",revision:5});
      const messages = await db.query<{metadata:string}>("SELECT metadata FROM business_talk_messages WHERE role='system'").all();
      expect(messages.filter(m=>JSON.parse(m.metadata).work_id===work.id)).toHaveLength(2);
    } finally { await f.close(); }
  }
});

test("a managed program cannot replay an unresolved Machine effect or acknowledge a missing exit record", async () => {
  const f = await setup("sync",[]);
  const store = f.store as SqliteStore;
  const {scope,skills} = f;
  try {
    const owner = {token:"claim",scope:null,pid:process.pid};
    store.claimUnitRun(scope.runId,scope.unitId,"session",owner);
    await skills.select(scope,false);
    const saved = await skills.mailbox(scope,"operator.skill.save",files("script.finish({status:'completed'});"),async()=>{},v=>v) as {versionId:string};
    const engine = new OperatorProgram({scope,skills,db:store.db,claim:{owner:owner.token},verify:async()=>{},redact:v=>v,
      now:()=>store.clock.now(),event:()=>{}});
    const call = engine.wrap(undefined);
    await call("operator.script.start",{versionId:saved.versionId,requestId:"start"},"test");
    store.db.query("INSERT INTO unit_recovery_calls(unit_run_id,attempt,call_id,kind) VALUES(?,1,'lost','native')").run(scope.unitRunId);
    let calls=0;
    const execute=async()=>{calls++; return JSON.stringify({status:"completed"});};
    store.db.exec("CREATE TRIGGER refuse_work BEFORE INSERT ON supervision_events BEGIN SELECT RAISE(ABORT,'refused'); END");
    await expect(engine.run(execute,new AbortController().signal)).rejects.toThrow();
    expect((await f.snapshot()).status).toBe("queued");
    expect(store.db.query("SELECT * FROM supervised_work").all()).toHaveLength(0);
    store.db.exec("DROP TRIGGER refuse_work");
    expect(await engine.run(execute,new AbortController().signal)).toBe("needs_agent");
    expect(calls).toBe(0);
    expect(store.db.query("SELECT disposition FROM supervised_work").get()).toEqual({disposition:"reconcile"});
    await expect(call("operator.script.resume",{},"test")).rejects.toThrow("SUPERVISION_REVISION_CONFLICT");
    expect((await f.snapshot()).status).toBe("needs_agent");
  } finally { await f.close(); }
});

test("an independent promoted trial discharges only the matching script repair on both stores", {timeout:30000}, async () => {
  const { recoverLocalRepairs } = await import("../src/machine-supervision");
  for (const mode of ["sync","async"] as const) {
    const f=await setup(mode,[
      'script.finish({status:"needs_agent",reason:"unknown_dialog"});',
      'script.finish({status:"completed",result:234});',
    ]);
    try {
      await f.dispatch();
      if (mode==="sync") await f.dispatch();
      const db=f.store.db;
      const revision=(await f.snapshot()).versionId;
      const independent={...f.scope,runId:"trial",unitRunId:"trial"};
      const now=f.store.timestamp();
      await db.query("INSERT INTO unit_runs(id,run_id,unit_id,status,attempt,created_at,updated_at) VALUES(?,?,?,'running',1,?,?)")
        .run(independent.unitRunId,independent.runId,independent.unitId,now,now);
      const trial=await f.skills.select(independent,false);
      expect(trial).toMatchObject([{trial:true,version:{id:revision}}]);
      await f.skills.recordScriptUse(independent,revision,"main.ts",true);
      await db.query("INSERT INTO operator_programs(unit_run_id,attempt,revision,status,updated_at,snapshot) VALUES(?,1,1,'completed',?,?)")
        .run(independent.unitRunId,now,"trial");
      await db.query("UPDATE unit_runs SET status='completed',outputs=?,accepted_output_contract=? WHERE id=?")
        .run('["artifact://trial-product"]',"accepted",independent.unitRunId);
      await f.skills.finish(independent);
      expect((await f.skills.list(independent)).heads[0].versionId).toBe(revision);
      await db.query("UPDATE supervised_work SET next_wake_at=? WHERE unit_run_id=?").run(now,f.scope.unitRunId);
      const store=f.store;
      if (store instanceof SqliteStore) recoverLocalRepairs(store.db,store.timestamp(),()=>{throw Error("unexpected escalation");});
      else await store.recoverScriptRepairs();
      expect(await db.query("SELECT phase,next_wake_at FROM supervised_work WHERE unit_run_id=?").get(f.scope.unitRunId))
        .toEqual({phase:"resolved",next_wake_at:null});
      const evidence=await db.query<{evidence:string}>("SELECT evidence FROM supervision_events WHERE event_type='verified'").get();
      expect(JSON.parse(evidence!.evidence)).toMatchObject({versionId:revision,trial:independent.unitRunId});
    } finally {await f.close();}
  }
});

async function reuseProgram(mode:"sync"|"async", outcome:"submit"|"decline"|"expired"|"revoked",adopt=false) {
  const f=await setup(mode,['if(input.seed===41) script.finish({status:"completed",result:1}); else script.finish({status:"needs_agent",reason:"unknown_dialog"});']);
  const {store,skills}=f;
  const db=store.db;
  let worker:OperatorCoordinator|AsyncOperatorCoordinator|undefined;
  try {
    await f.dispatch();
    const original=await f.snapshot();
    const historical=await f.row();
    const origin=await skills.scriptOrigin(f.scope,original.versionId,"main.ts");
    expect(origin?.context).toEqual(f.scope);
    let consumerId=f.scope.unitId;
    if(adopt) {
      const originalUnit=(await store.getBusinessUnit(f.scope.unitId))!;
      const target=await store.createBusinessUnit({id:"consumer",businessSystemId:f.scope.businessSystemId,
        projectId:originalUnit.projectId,kind:"operator",name:"Consumer",status:"ready",metadata:{}});
      consumerId=target.id;
      const now=store.timestamp();
      const independent={...f.scope,runId:"first-review",unitRunId:"first-review"};
      await db.query("INSERT INTO unit_runs(id,run_id,unit_id,status,attempt,created_at,updated_at) VALUES(?,?,?,'running',1,?,?)")
        .run(independent.unitRunId,independent.runId,independent.unitId,now,now);
      await skills.select(independent,false);
      await skills.recordScriptUse(independent,original.versionId,"main.ts",true);
      await db.query("INSERT INTO operator_programs(unit_run_id,attempt,revision,status,updated_at,snapshot) VALUES(?,1,1,'completed',?,?)")
        .run(independent.unitRunId,now,"first-review");
      await db.query("UPDATE unit_runs SET status='completed',outputs=?,accepted_output_contract=? WHERE id=?")
        .run('["artifact://first-trial"]',"accepted",independent.unitRunId);
      await skills.finish(independent);
      await skills.publish(f.scope,original.versionId,f.scope.businessSystemId);
    }
    const run=store instanceof SqliteStore ? store.createBusinessRun(f.scope.businessSystemId)! :
      await store.createBusinessRun({businessSystemId:f.scope.businessSystemId});
    const unit=(await store.listUnitRuns(run.id)).find(u=>u.unitId===consumerId)!;
    if(adopt) await db.query("UPDATE unit_runs SET status='completed' WHERE run_id=? AND unit_id=?").run(run.id,f.scope.unitId);
    let attempts=0;
    const observations:unknown[]=[];
    const spawn:OfficialSpawn=async(argv,options)=>{
      const index=attempts++;
      const send=(op:string,args:Record<string,unknown>)=>request(op,args,{ctl:options.operatorMailbox!,pollIntervalMs:5,timeoutMs:4000});
      if (!index) {
        if (outcome==="revoked") {
          const remove=store instanceof SqliteStore ? "DELETE FROM operator_binding_snapshots WHERE unit_run_id=?" :
            "DELETE FROM async_unit_execution WHERE unit_run_id=?";
          await db.query(remove).run(f.scope.unitRunId);
        }
        const versionId=adopt ? ((await send("operator.skill.adopt",{versionId:original.versionId})).result as {versionId:string}).versionId : original.versionId;
        const result=await send("operator.script.start",{requestId:"reuse",versionId,input:{seed:99,private:"never-copy-this"}});
        observations.push(result.ok);
      } else {
        observations.push(argv.join(" ").includes(origin!.contextRef),argv.join(" ").includes("never-copy-this"));
        observations.push((await send("machine.call",{})).ok,(await send("operator.script.start",{})).ok);
        if(outcome==="expired") {
          await db.query("UPDATE supervised_work SET next_wake_at='2000-01-01T00:00:00.000Z' WHERE unit_run_id=?").run(unit.id);
          const {recoverLocalRepairs}=await import("../src/machine-supervision");
          if(store instanceof SqliteStore)recoverLocalRepairs(store.db,store.timestamp(),msg=>store.enqueueForemanTalk(msg).envelope.id);
          else await store.recoverScriptRepairs();
        }
        const result=outcome==="decline" ? await send("operator.signal",{kind:"blocked",summary:"unable to repair"}) :
          await send("operator.skill.save",files('script.finish({status:"completed",result:2});'));
        observations.push(result.ok);
      }
      return {stdout:new Response('{"type":"turn.completed"}\n').body!,kill(){}};
    };
    worker=store instanceof SqliteStore?new OperatorCoordinator({store,skills,events:new EventBus(store),spawn}):
      new AsyncOperatorCoordinator({store,skills,spawn});
    await worker.dispatch(run.id,unit.id);
    const work=await db.query("SELECT * FROM supervised_work WHERE unit_run_id=?").get(unit.id);
    const events=await db.query<{event_type:string,evidence:string}>("SELECT event_type,evidence FROM supervision_events WHERE unit_run_id=? ORDER BY revision").all(unit.id);
    const current=await store.getUnitRun(run.id,unit.id);
    expect({mode,outcome,attempts,observations,events,current,work}).toMatchObject({
      attempts:outcome==="revoked"?1:2,
      observations:outcome==="revoked"?[true]:[true,true,false,false,false,outcome!=="expired"],
      work:outcome==="submit"?{phase:"verifying",owner_role:"operator",context_ref:origin!.contextRef}:{phase:"escalated",owner_role:"foreman"},
      current:{status:"waiting_resources"},
    });
    expect(await db.query("SELECT * FROM script_repair_claims").all()).toHaveLength(0);
    expect(await f.row()).toEqual(historical);
    expect((await f.snapshot()).versionId).toBe(original.versionId);
    if(outcome==="submit") {
      expect(current?.error).toBe("waiting-script-repair");
      expect(events.map(e=>e.event_type)).toEqual(["boundary_exit","author_claimed","author_started","replacement"]);
      const revision=JSON.parse(events.at(-1)!.evidence).replacement;
      const repaired=await db.query("SELECT source_unit_run_id,source_attempt FROM operator_skill_versions WHERE id=?").get(revision);
      expect(repaired).toEqual({source_unit_run_id:f.scope.unitRunId,source_attempt:1});
      expect(await db.query("SELECT * FROM operator_foreman_signals WHERE unit_run_id=?").all(unit.id)).toHaveLength(0);
      expect((await skills.list(f.scope)).versions.find(v=>v.id===revision)?.document.authorship).toMatchObject({context:origin!.contextRef,repair:work.id});
      const independent={...f.scope,runId:"review",unitRunId:"review"};
      const now=store.timestamp();
      await db.query("INSERT INTO unit_runs(id,run_id,unit_id,status,attempt,created_at,updated_at) VALUES(?,?,?,'running',1,?,?)")
        .run(independent.unitRunId,independent.runId,independent.unitId,now,now);
      expect(await skills.select(independent,false)).toMatchObject([{trial:true,version:{id:revision}}]);
      await skills.recordScriptUse(independent,revision,"main.ts",true);
      await db.query("INSERT INTO operator_programs(unit_run_id,attempt,revision,status,updated_at,snapshot) VALUES(?,1,1,'completed',?,?)")
        .run(independent.unitRunId,now,"review");
      await db.query("UPDATE unit_runs SET status='completed',outputs=?,accepted_output_contract=? WHERE id=?")
        .run('["artifact://trial-product"]',"accepted",independent.unitRunId);
      await skills.finish(independent);
      if (adopt) {
        const consumer={...f.scope,unitId:consumerId,runId:run.id,unitRunId:unit.id};
        await expect(skills.scriptOrigin(consumer,revision,"main.ts")).rejects.toThrow("OPERATOR_SKILL_VERSION_UNAVAILABLE");
        await skills.publish(f.scope,revision,f.scope.businessSystemId);
      }
      await db.query("UPDATE supervised_work SET next_wake_at=? WHERE unit_run_id=?").run(now,unit.id);
      const { recoverLocalRepairs }=await import("../src/machine-supervision");
      if (store instanceof SqliteStore) recoverLocalRepairs(store.db,store.timestamp(),()=>{throw Error("unexpected escalation");});
      else await store.recoverScriptRepairs();
      expect(await store.getUnitRun(run.id,unit.id)).toMatchObject({status:"queued",attempt:1});
      await worker.dispatch(run.id,unit.id);
      const p=await db.query<{snapshot:string}>("SELECT snapshot FROM operator_programs WHERE unit_run_id=?").get(unit.id);
      const result=JSON.parse(new TextDecoder().decode(await skills.blob.get(p!.snapshot)));
      expect({mode,result,current:await store.getUnitRun(run.id,unit.id),attempts}).toMatchObject({attempts:2,
        result:{status:"completed",...(!adopt && {versionId:revision}),interventions:1,result:2,input:{seed:99}},current:{status:"completed",attempt:1}});
      const consumer={...f.scope,unitId:consumerId,runId:run.id,unitRunId:unit.id};
      expect(await skills.scriptOrigin(consumer,result.versionId,"main.ts")).toMatchObject({context:f.scope,sourceVersion:revision});
      expect(await f.row()).toEqual(historical);
    } else {
      expect((await skills.list(f.scope)).versions).toHaveLength(1);
      if (outcome!=="expired") expect(events.at(-1)?.event_type).toBe("author_unavailable");
    }
    return events;
  } finally {await worker?.close();await f.close();}
}

test("reused scripts rebuild the exact author context without consumer powers on both stores",{timeout:40000},async()=>{
  for(const mode of ["sync","async"] as const) await reuseProgram(mode,"submit");
});
test("a declined, expired or unprovable author escalates once and cannot publish a late repair",{timeout:80000},async()=>{
  for(const mode of ["sync","async"] as const) for(const outcome of ["decline","expired","revoked"] as const) {
    const events=await reuseProgram(mode,outcome);
    if (outcome==="decline") expect(JSON.parse(events.at(-1)!.evidence).reason).toBe("author_declined");
  }
});

test("an adopting Operator returns to its own attempt after the actual author repairs and republishes",{timeout:40000},async()=>{
  for(const mode of ["sync","async"] as const) await reuseProgram(mode,"submit",true);
});
