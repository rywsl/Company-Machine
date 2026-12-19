import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createApp } from "../src/server";
import { createAsyncApp } from "../src/async-server";
import { SqliteStore } from "../src/db";
import { captureAuthoredProjectSource } from "../src/authored-project-source";

const machineSource = [
  'export default ({input,state,caller}: {input:{fail:boolean};state:number|null;caller:{unitId:string}}) => {',
  '  if (input.fail) throw new Error("failure requested");',
  '  if (caller.unitId !== "reporter") throw new Error("wrong Operator");',
  '  const serial = (state ?? 0) + 1;',
  '  return {output:{serial}, state:serial, products:[{kind:"report",record_type:"artifact",summary:"Report " + serial}]};',
  '};',
].join("\n");

function script(fail: boolean) {
  return [
    'import { join } from "node:path";',
    'import { pathToFileURL } from "node:url";',
    'const { request } = await import(pathToFileURL(join(process.env.MAO_PLATFORM_CONTRACT_ROOT, "machine.mjs")).href);',
    'const ctx = await Bun.file(process.env.MAO_SCRIPT_INPUT_FILE).json();',
    'if (ctx.unit.id !== "reporter") throw new Error("script input unavailable");',
    'const args = {machineId:"reports", requestId:"create-report", tool:"generate", input:{fail:' + fail + '}};',
    'const first = await request("machine.call",args);',
    'const replay = await request("machine.call",args);',
    'if (first.replayed || !replay.replayed || !first.callId || first.callId !== replay.callId || replay.output.serial !== 1) throw new Error("receipt replay failed");',
  ].join("\n");
}

async function runLocal(asynchronous: boolean, published = false) {
  const root = await mkdtemp(join(tmpdir(),"mao-local-business-"));
  const app = asynchronous
    ? createAsyncApp({ root, env: { MAO_STORAGE_MODE:"local", FACTORY_ROOT:root, MAO_SQLITE_DSN:"sqlite://:memory:", MAO_CONTAINER_RUNTIME:"local" } })
    : createApp({ storageRoot:root, dbPath:":memory:", legacyPath:":memory:" });
  try {
    const store = await app.store;
    const ready = await app.fetch(new Request("http://localhost/readyz"));
    expect(ready.status).toBe(200);
    expect(await ready.json()).toMatchObject({runtime: asynchronous ? "local" : {available:true,executable:process.execPath}});
    const system = await store.createBusinessSystem({name:"Reports"});
    const businessSystemId = system.id;
    await mkdir(join(root,"source"));
    await writeFile(join(root,"source","main.ts"),machineSource,"utf8");
    const snapshot = await captureAuthoredProjectSource(app.storage.blob,root,"source",false);
    if (store instanceof SqliteStore) store.recordIntakeUpload(snapshot.metadata.digest,snapshot.size);
    const project = store instanceof SqliteStore
      ? store.createIntake({business_system_id:businessSystemId,name:"Reports",portable_sources:[snapshot],skip_default_units:true})
      : await store.createIntake({businessSystemId,name:"Reports",authoredSource:snapshot});
    const context = {businessSystemId,projectId:project.id,status:"ready" as const};
    const definition = {sourceRef:snapshot.ref,entrypoint:"main.ts",access:"system",
      tools:[{name:"generate",entrypoint:"main.ts",productKinds:["report"]}]};
    await store.createBusinessUnit({...context,id:"reports",name:"Reports",kind:"machine",
      machineRef:snapshot.ref,metadata:{authoredMachine:definition}});
    await store.createBusinessUnit({...context,id:"reporter",name:"Reporter",kind:"operator",
      metadata:{operator_mode:"script",script:{source:script(false),language:"javascript"}}});
    await store.updateBusinessSystemMetadata(system.id,{graph:{nodes:[{id:"reporter",type:"operator"}],edges:[]}});
    if (published) {
      const draft=await store.changeGraphRelease(system.id,{kind:"draft",graph:{nodes:[{id:"reporter",type:"operator"}],edges:[]}});
      const release=await store.changeGraphRelease(system.id,{kind:"publish",id:draft.release!.id});
      expect(release.release?.id).toBe(draft.release!.id);
      await store.updateBusinessUnitScript(system.id,"reporter",'throw Error("unpublished Operator ran")');
      await writeFile(join(root,"source","main.ts"),'throw Error("unpublished Machine ran")',"utf8");
      const newer=await captureAuthoredProjectSource(app.storage.blob,root,"source",false);
      await store.db.query("UPDATE business_units SET machine_ref=?,metadata=? WHERE id=?")
        .run(newer.ref,JSON.stringify({authoredMachine:{...definition,sourceRef:newer.ref}}),"reports");
    }
    const run = async () => {
      const response = await app.fetch(new Request("http://localhost/api/v1/business-systems/"+system.id+"/runs",
        {method:"POST",body:JSON.stringify({dispatch:true})}));
      expect(response.status).toBe(asynchronous ? 202 : 201);
      const {id} = await response.json() as {id:string};
      for (let i=0; i<400; i++) {
        const status = (await store.getBusinessRun(id))?.status;
        if (status === "completed" || status === "failed") return {id,status,units:await store.listUnitRuns(id)};
        await new Promise(resolve=>setTimeout(resolve,50));
      }
      throw new Error("Local business did not finish: " + JSON.stringify(await store.listUnitRuns(id)));
    };
    const success = await run();
    expect(success).toMatchObject({status:"completed",units:[{unitId:"reporter",status:"completed"}]});
    const artifacts = await store.listArtifacts(project.id);
    expect(artifacts).toHaveLength(1);
    const [report] = artifacts;
    expect(report).toMatchObject({kind:"report",summary:"Report 1",producer:{machine:"reports",operator:"reporter",
      runId:success.id,unitRunId:success.units[0].id,attempt:1}});
    const outputs = ["artifact://"+report.id];
    expect(success.units[0].outputs).toEqual(outputs);
    const rows = () => store.db.query<{id:string;output:string}>("SELECT id,output FROM authored_machine_calls").all();
    const receipts = await rows();
    expect(receipts).toHaveLength(1);
    expect(receipts[0].id).toBe(report.producer?.callId);
    expect(JSON.parse(receipts[0].output)).toMatchObject({output:{serial:1},registered:outputs});
    if(published)return;
    await store.updateBusinessUnitScript(system.id,"reporter",script(true));
    const failure = await run();
    expect(failure).toMatchObject({status:"failed",units:[{unitId:"reporter",status:"failed",outputs:[]}]});
    const calls = (await store.eventsAfter(0)).filter(event => event.type === "operator.machine.call.finished");
    expect(calls.map(event=>event.data)).toMatchObject([
      {runId:success.id,machineId:"reports",status:"completed"},
      {runId:success.id,machineId:"reports",status:"completed"},
      {runId:failure.id,machineId:"reports",status:"failed",error:"AUTHORED_MACHINE_FAILED"},
    ]);
    await store.updateBusinessUnitScript(system.id,"reporter",'console.log(JSON.stringify({type:"mao.record",kind:"report",summary:"invalid product"}));');
    expect(await run()).toMatchObject({status:"failed",units:[{
      unitId:"reporter",status:"failed",outputs:[],error:"operator-direct-product-forbidden",
    }]});
    expect(await store.listArtifacts(project.id)).toEqual(artifacts);
    expect(await rows()).toEqual(receipts);
    expect(await store.db.query("SELECT revision,value FROM authored_machine_state WHERE unit_id=?").get("reports")).toMatchObject({revision:1,value:"1"});
  } finally {
    await app.shutdown();
    await rm(root,{recursive:true,force:true,maxRetries:5});
  }
}

test("both stores run the published script and Machine after both live sources change", {timeout:60_000}, async () => {
  const previous=process.env.MAO_CONTAINER_RUNTIME;
  try {
    process.env.MAO_CONTAINER_RUNTIME="local";
    await runLocal(false,true);
    await runLocal(true,true);
  } finally {
    if(previous===undefined)delete process.env.MAO_CONTAINER_RUNTIME;
    else process.env.MAO_CONTAINER_RUNTIME=previous;
  }
});

test("local business runs a script Operator and a Bun Machine with real receipts and product validation on both stores", {timeout:60_000}, async () => {
  const previous = process.env.MAO_CONTAINER_RUNTIME;
  try {
    delete process.env.MAO_CONTAINER_RUNTIME;
    await runLocal(false);
    await runLocal(true);
  } finally {
    if (previous !== undefined) process.env.MAO_CONTAINER_RUNTIME = previous;
  }
});
