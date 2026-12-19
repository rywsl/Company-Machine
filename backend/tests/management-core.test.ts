import { test, expect } from "bun:test";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mkdtempSync, rmSync } from "node:fs";
import { AsyncProviderStateDatabase } from "../src/state-database";
import { BunSqliteStateProvider } from "../src/storage-bun-sql";
import { CommandLedger } from "../src/management-command";

function open(path=":memory:") {
  return AsyncProviderStateDatabase.from(new BunSqliteStateProvider({dsn:"sqlite://"+path}));
}
const cmd={scope:"project:1",operation:"submit",requestId:"request1",actor:"foreman",intentId:"order:10",input:{amount:7}};
const spec={kind:"delivery",target:"order:10",payload:{revision:1}};

test("HA writer replacement suspends both commands and pending effects until verified activation",async()=>{
  const db=open();
  let identity:string|undefined="first";
  const probe=async()=>identity;
  const owner=new CommandLedger(db,probe);
  try {
    const before=await owner.status();
    expect(before.writer).toBe(true);
    const first=await owner.run(cmd,async ctx=>({result:{id:await ctx.effect(spec)}}));
    const inFlight=await owner.claimEffect(first.result.id,spec,async()=>{});
    const second=new CommandLedger(db,probe);
    expect((await second.status()).writer).toBe(true);
    identity="changed";
    let wrote=false;
    await expect(owner.run({...cmd,requestId:"next",intentId:"other"},async()=>{
      wrote=true; return {result:true};
    })).rejects.toMatchObject({code:"MANAGEMENT_FENCED"});
    expect(wrote).toBe(false);
    await expect(second.finishEffect(inFlight,"confirmed","received")).rejects.toMatchObject({code:"MANAGEMENT_FENCED"});
    for(let n=0;n<50 && (await owner.status()).phase!=="frozen";n++)await new Promise(r=>setTimeout(r,5));
    expect(await owner.status()).toMatchObject({phase:"frozen",writer:false});
    expect(await db.query("SELECT state FROM management_effects WHERE effect_id=?").get(first.result.id)).toEqual({state:"uncertain"});
    const maintenance=new CommandLedger(db,probe);
    const proof={oldWriterIsolated:true,continuityVerified:true};
    await expect(maintenance.activateNewAuthority(before.epoch,{...proof,continuityVerified:false}))
      .rejects.toMatchObject({code:"MANAGEMENT_RECOVERY_REQUIRED"});
    identity=undefined;
    await expect(maintenance.activateNewAuthority(before.epoch,proof)).rejects.toMatchObject({code:"MANAGEMENT_RECOVERY_REQUIRED"});
    expect((await maintenance.status()).phase).toBe("frozen");
    identity="changed";
    const after=await maintenance.activateNewAuthority(before.epoch,proof);
    expect(after).not.toBe(before.epoch);
    const fresh=new CommandLedger(db,probe);
    expect(await fresh.status()).toMatchObject({writer:true,epoch:after});
    expect((await fresh.run(cmd,async()=>{throw Error("unexpected replay");})).replay).toBe(true);
    expect((await owner.status()).writer).toBe(false);
    await expect(fresh.finishEffect(inFlight,"confirmed","old")).rejects.toMatchObject({code:"MANAGEMENT_FENCED"});
  } finally {await db.close();}
});

test("management intent executes once for 1000 requests and rejects identity reuse or revoked access", {timeout:30000}, async()=>{
  const db=open(), ledger=new CommandLedger(db);
  try {
    let calls=0;
    const run=async()=>{calls++;return {result:{value:calls}};};
    const outcomes=await Promise.all(Array.from({length:1000},(_,i)=>ledger.run({...cmd,requestId:"req-"+i,actor:"session-"+(i%100)},run)));
    expect(calls).toBe(1);
    expect(outcomes.filter(x=>!x.replay)).toHaveLength(1);
    expect(outcomes.every(x=>x.result.value===1)).toBe(true);
    await expect(ledger.run({...cmd,input:{amount:8}},run)).rejects.toMatchObject({code:"MANAGEMENT_INTENT_REUSED"});
    await expect(ledger.run({...cmd,requestId:"req-0",intentId:"different"},run)).rejects.toMatchObject({code:"MANAGEMENT_REQUEST_REUSED"});
    await expect(ledger.run(cmd,run,async()=>{throw Error("revoked");})).rejects.toThrow("revoked");
    expect(calls).toBe(1);
  } finally {await db.close();}
});

test("effect and command commit together and uncertain delivery cannot be blindly reclaimed",async()=>{
  const db=open(), ledger=new CommandLedger(db);
  try {
    await expect(ledger.run(cmd,async ctx=>{await ctx.effect(spec);throw Error("rollback");})).rejects.toThrow("rollback");
    expect(await db.query("SELECT * FROM management_effects").all()).toHaveLength(0);
    expect(await db.query("SELECT * FROM management_commands").all()).toHaveLength(0);
    const {result:id}=await ledger.run(cmd,async ctx=>({result:await ctx.effect(spec)}));
    const permit=async()=>{};
    const claim=await ledger.claimEffect(id,spec,permit);
    await db.query("UPDATE management_effects SET expires_at=0 WHERE effect_id=?").run(id);
    expect(await ledger.recoverEffects()).toBe(1);
    await expect(ledger.finishEffect(claim,"confirmed")).rejects.toMatchObject({code:"MANAGEMENT_FENCED"});
    await expect(ledger.claimEffect(id,spec,permit)).rejects.toMatchObject({code:"MANAGEMENT_EFFECT_NOT_DISPATCHABLE"});
    await ledger.reconcileEffect(id,"confirmed","receipt:123");
    await expect(ledger.reconcileEffect(id,"failed","receipt:stale")).rejects.toMatchObject({code:"MANAGEMENT_EFFECT_NOT_UNCERTAIN"});
    expect(await db.query("SELECT state,result_ref FROM management_effects").get()).toEqual({state:"confirmed",result_ref:"receipt:123"});
  } finally {await db.close();}
});

test("only unsent effects survive a continuous authority handoff and still require current authorization",async()=>{
  const db=open(),ledger=new CommandLedger(db);
  try {
    const {result:id}=await ledger.run(cmd,async ctx=>({result:await ctx.effect(spec)}));
    const {epoch}=await ledger.status();
    await ledger.freeze(epoch);
    const next=await ledger.activateNewAuthority(epoch,{oldWriterIsolated:true,continuityVerified:true});
    await expect(ledger.claimEffect(id,spec,async()=>{})).rejects.toMatchObject({code:"MANAGEMENT_FENCED"});
    const active=new CommandLedger(db);
    await expect(active.claimEffect(id,spec,async()=>{throw Error("revoked");})).rejects.toThrow("revoked");
    const claim=await active.claimEffect(id,spec,async()=>{});
    expect(claim).toMatchObject({epoch:next,fence:1});
    await active.finishEffect(claim,"confirmed","receipt:fixture");
  } finally {await db.close();}
});

test("three control instances refuse stale authority after a failover or lost dispatch acknowledgement",async()=>{
  const tmp=mkdtempSync(join(tmpdir(),"mao-epoch-"));
  const stores=Array.from({length:3},()=>open(join(tmp,"state.db")));
  try {
    const [one,two,three]=stores.map(db=>new CommandLedger(db));
    for(const ledger of [one,two,three]) await ledger.open();
    const {result:id}=await one.run(cmd,async ctx=>({result:await ctx.effect(spec)}));
    const claim=await two.claimEffect(id,spec,async()=>{});
    const current=await three.status();
    await three.freeze(current.epoch);
    await expect(three.activateNewAuthority(current.epoch,{oldWriterIsolated:true,continuityVerified:false})).rejects.toMatchObject({code:"MANAGEMENT_RECOVERY_REQUIRED"});
    expect((await one.status()).writer).toBe(false);
    const next=await three.activateNewAuthority(current.epoch,{oldWriterIsolated:true,continuityVerified:true});
    expect(next).not.toBe(current.epoch);
    await expect(two.finishEffect(claim,"confirmed")).rejects.toMatchObject({code:"MANAGEMENT_FENCED"});
    await expect(one.run(cmd,async()=>({result:"stale"}))).rejects.toMatchObject({code:"MANAGEMENT_FENCED"});
    const fresh=new CommandLedger(stores[2]);
    expect((await fresh.status()).writer).toBe(true);
    expect((await fresh.run(cmd,async()=>({result:"wrong"}))).result).toBe(id);
    expect((await stores[2].query("SELECT state FROM management_effects").get())!.state).toBe("uncertain");
  } finally {for(const db of stores)await db.close();rmSync(tmp,{recursive:true,force:true});}
});

import { ResourceManager } from "../src/management-resources";
import { arbitrationMailbox } from "../src/foreman-arbitration";
import { createForemanConversation } from "../src/foreman-sessions";
import { AsyncBusinessStore } from "../src/async-db";
import { LocalBlobProvider } from "../src/providers";

async function withResources(test:(resources:ResourceManager,db:ReturnType<typeof open>)=>Promise<void>) {
  const root=mkdtempSync(join(tmpdir(),"mao-resources-"));
  const db=open();
  try {
    await AsyncBusinessStore.open(db);
    await test(new ResourceManager(new CommandLedger(db),new LocalBlobProvider(root)),db);
  } finally {await db.close();rmSync(root,{force:true,recursive:true});}
}

test("fresh submissions join an open case and the assigned Foreman must inspect every competing candidate",()=>withResources(async(r,db)=>{
  const resourceId="project:shared";
  const open=async(requestId:string)=>(await r.checkout({resourceId,requestId})).result.workspaceId;
  const submit=async(workspaceId:string,requestId:string)=>(await r.write({workspaceId,requestId,expectedDraft:null,
    changes:{"main":requestId},submit:true})).result;
  const a=await open("a"),b=await open("b");
  const original=await submit(a,"first");
  const old=await submit(b,"second");
  const fresh=await submit(await open("c"),"third");
  expect(fresh.status).toBe("conflict");
  expect(fresh.conflict?.id).toBe(old.conflict!.id);
  expect((await r.resources())[0].head_id).toBe(original.revisionId);
  const [item]=await r.conflicts();
  const owner={inboxId:item.inboxId!,sessionId:item.sessionId,claimToken:"review"};
  expect(await new AsyncBusinessStore(db).claimForemanMessage(owner.inboxId,owner.claimToken)).toBeDefined();
  const mailbox=arbitrationMailbox(owner,async()=>r,r.blob);
  const ask=(op:string,args:Record<string,unknown>)=>mailbox({id:crypto.randomUUID(),op,args},value=>value);
  const decision={expectedGeneration:item.generation,decision:"adopt",candidate:fresh.revisionId,reason:"Review both"};
  expect((await ask("conflict.inspect",{candidate:fresh.revisionId})).ok).toBe(true);
  expect((await ask("conflict.resolve",decision)).error).toMatchObject({code:"MANAGEMENT_CANDIDATE_UNREVIEWED"});
  expect((await ask("conflict.inspect",{candidate:old.revisionId})).ok).toBe(true);
  expect((await ask("conflict.resolve",decision)).result).toMatchObject({state:"resolved"});
  expect(await r.files((await r.resources())[0].head_id)).toEqual(await r.files(fresh.revisionId));
}));

test("assigned arbitration refreshes a changed dependency and refuses incomplete content without losing the case",()=>withResources(async(r,db)=>{
  const dep="contract:external";
  const upstream=(await r.checkout({resourceId:dep,requestId:"source"})).result.workspaceId;
  const change=async(requestId:string)=>r.write({requestId,workspaceId:upstream,expectedDraft:null,changes:{"contract":requestId},submit:true});
  await change("v1");
  const {workspaceId}=(await r.checkout({requestId:"workspace",resourceId:"business:target",dependencies:[dep]})).result;
  await change("v2");
  const {result}=await r.write({requestId:"candidate",workspaceId,expectedDraft:null,changes:{"opaque":"a".repeat(24577)},submit:true});
  const [item]=await r.conflicts();
  const owner={inboxId:item.inboxId!,sessionId:item.sessionId,claimToken:"claim"};
  expect(await new AsyncBusinessStore(db).claimForemanMessage(owner.inboxId,owner.claimToken)).toBeDefined();
  const mailbox=arbitrationMailbox(owner,async()=>r,r.blob);
  const ask=(op:string,args:Record<string,unknown>)=>mailbox({id:crypto.randomUUID(),op,args},value=>value);
  const candidate=result.revisionId;
  expect((await ask("conflict.inspect",{candidate})).result).toMatchObject({generation:1});
  await change("v3");
  const escalate={decision:"escalate",reason:"Needs review",expectedGeneration:1};
  expect((await ask("conflict.resolve",escalate)).error).toMatchObject({code:"MANAGEMENT_CONFLICT_MOVED"});
  expect((await ask("conflict.inspect",{candidate})).result).toMatchObject({generation:2,details:{complete:false}});
  expect((await ask("conflict.resolve",{...escalate,decision:"adopt",candidate,expectedGeneration:2})).error)
    .toMatchObject({code:"MANAGEMENT_CANDIDATE_UNREVIEWED"});
  expect((await ask("conflict.resolve",{...escalate,expectedGeneration:2})).result).toMatchObject({state:"escalated"});
  expect((await r.resources()).map(item=>item.resource_id)).toEqual([dep]);
}));

test("scoped sessions recheck inherited dependencies before checkout, write and replay",()=>withResources(async(r,db)=>{
  const store=new AsyncBusinessStore(db);
  const system=await store.createBusinessSystem({name:"scope"});
  const project=await store.createProject({name:"mine",businessSystemId:system.id});
  const other=await store.createProject({name:"other",businessSystemId:system.id});
  const unit=await store.createBusinessUnit({id:"mine",businessSystemId:system.id,projectId:project.id,kind:"operator",
    name:"mine",status:"ready",metadata:{}});
  const sessionId=await createForemanConversation(db,new Date().toISOString(),"mine",{businessSystemId:system.id,projectId:project.id});
  const scoped=new ResourceManager(r.ledger,r.blob,{businessCatalog:"provider"});
  const resourceId="project:"+project.id;
  const source={resourceId,sessionId,requestId:"checkout",dependencies:["operator:"+unit.id]};
  const first=await scoped.checkout(source);
  const command={workspaceId:first.result.workspaceId,sessionId,requestId:"edit",changes:{"content":"approved"},submit:true,expectedDraft:null};
  await scoped.write(command);
  const inherited={resourceId,sessionId,requestId:"inherited"};
  const another=await scoped.checkout(inherited);
  await db.query("UPDATE business_units SET project_id=? WHERE id=?").run(other.id,unit.id);
  const denied={code:"FOREMAN_SESSION_NOT_AVAILABLE"};
  await expect(scoped.checkout({...inherited,requestId:"again"})).rejects.toMatchObject(denied);
  await expect(scoped.checkout(inherited)).rejects.toMatchObject(denied);
  await expect(scoped.write(command)).rejects.toMatchObject(denied);
  await expect(scoped.write({...command,workspaceId:another.result.workspaceId,requestId:"write-new"})).rejects.toMatchObject(denied);
  expect(await scoped.conflicts()).toEqual([]);
}));

test("100 competing workspaces retain every candidate with one arbitration inbox and one valid claim",{timeout:30000},()=>withResources(async(r,db)=>{
  const resourceId="project:shared";
  const drafts=await Promise.all(Array.from({length:100},(_,i)=>r.checkout({resourceId,requestId:"checkout"+i})));
  const commands=drafts.map(({result},i)=>({requestId:"write"+i,workspaceId:result.workspaceId,expectedDraft:null,
    changes:{"src/main.ts":String(i)},submit:true}));
  const results=await Promise.all(commands.map(command=>r.write(command)));
  const accepted=results.findIndex(row=>row.result.status==="committed");
  expect(results.filter(row=>row.result.status==="committed")).toHaveLength(1);
  expect(await r.write(commands[accepted])).toEqual({...results[accepted],replay:true});
  const cases=await r.conflicts();
  expect(cases).toHaveLength(1);
  const item=cases[0];
  expect(item.candidates).toHaveLength(99);
  expect(await db.query("SELECT * FROM foreman_outbox WHERE conversation_id=?").all(item.sessionId)).toHaveLength(1);
  const claims=await Promise.allSettled([r.claim(item.id,"claim1"),r.claim(item.id,"claim2")]);
  expect(claims.filter(claim=>claim.status==="fulfilled")).toHaveLength(1);
  const claim=claims.find(x=>x.status==="fulfilled")!;
  if(claim.status!=="fulfilled") throw Error("missing claim");
  const {token,generation}=claim.value.result;
  const decision={requestId:"choose",decision:"adopt" as const,token,expectedGeneration:generation,candidate:item.candidates[0]};
  await expect(r.decide(item.id,{...decision,token:"wrong"})).rejects.toMatchObject({code:"MANAGEMENT_CONFLICT_MOVED"});
  const {result}=await r.decide(item.id,decision);
  expect(result.state).toBe("resolved");
  expect((await r.decide(item.id,decision)).replay).toBe(true);
  expect(await r.files(result.head!)).toEqual(await r.files(item.candidates[0]));
  expect((await r.lineage(result.head!)).filter(edge=>edge.relation==="parent")).toHaveLength(2);
}));

test("arbitration preserves administrator claims, renews changed reviews and keeps escalated decisions human",()=>withResources(async(r,db)=>{
  const resourceId="project:human";
  const ws=await Promise.all(["a","b","c","d"].map(async requestId=>(await r.checkout({requestId,resourceId})).result.workspaceId));
  const write=async (i:number)=>(await r.write({requestId:"submit"+i,workspaceId:ws[i],expectedDraft:null,submit:true,changes:{"main":String(i)}})).result;
  const original=await write(0);
  await write(1);
  const [item]=await r.conflicts();
  const store=new AsyncBusinessStore(db);
  const owner={inboxId:item.inboxId!,sessionId:item.sessionId,claimToken:"first"};
  expect(await store.claimForemanMessage(owner.inboxId,owner.claimToken)).toBeDefined();
  const input={requestId:"escalation",expectedGeneration:1,decision:"escalate" as const,reason:"Requires original release approval"};
  await r.claim(item.id,"admin");
  await expect(r.resolveAssigned(owner,item.id,input)).rejects.toMatchObject({code:"MANAGEMENT_ALREADY_CLAIMED"});
  const next=(await write(2)).conflict!;
  expect(next.id).toBe(item.id);
  expect(next.inboxId).toBeTruthy();
  expect(next.inboxId).not.toBe(owner.inboxId);
  await expect(r.resolveAssigned(owner,item.id,input)).rejects.toMatchObject({code:"FOREMAN_ARBITRATION_UNAVAILABLE"});
  await store.completeForemanMessage(owner.inboxId,owner.claimToken);
  const replacement={...owner,inboxId:next.inboxId!,claimToken:"second"};
  expect(await store.claimForemanMessage(replacement.inboxId,replacement.claimToken)).toBeDefined();
  const decision=await r.resolveAssigned(replacement,item.id,{...input,expectedGeneration:2});
  expect(decision.result.state).toBe("escalated");
  expect((await write(3)).conflict!.inboxId).toBeNull();
  const [current]=await r.conflicts();
  expect(current.state).toBe("escalated");
  expect(current.candidates).toHaveLength(3);
  expect((await r.resources())[0].head_id).toBe(original.revisionId);
  const claim=(await r.claim(item.id,"human")).result;
  await r.decide(item.id,{requestId:"keep",decision:"retain",token:claim.token,expectedGeneration:claim.generation});
  expect((await r.conflicts())[0].state).toBe("resolved");
}));

test("draft heads keep their shared baseline and changed contracts invalidate a pending decision",()=>withResources(async(r)=>{
  const create=async (target:string,requestId:string)=> (await r.checkout({requestId,resourceId:target})).result.workspaceId;
  const write=async (workspaceId:string,requestId:string,submit=true,expectedDraft:string|null=null)=>
    (await r.write({requestId,workspaceId,expectedDraft,changes:{"main.ts":requestId},submit})).result;
  const contract=await create("contract:upstream","c");
  await write(contract,"v1");
  const {workspaceId}= (await r.checkout({resourceId:"business:downstream",dependencies:["contract:upstream"],requestId:"b"})).result;
  const draft=await write(workspaceId,"draft",false);
  await write(contract,"v2");
  const pending=await write(workspaceId,"final",true,draft.revisionId);
  expect(pending.status).toBe("conflict");
  const id=pending.conflict!.id;
  const {result}=await r.claim(id,"claim");
  await write(contract,"v3");
  await expect(r.decide(id,{requestId:"move",decision:"adopt",candidate:pending.revisionId,expectedGeneration:result.generation,token:result.token}))
    .rejects.toMatchObject({code:"MANAGEMENT_CONFLICT_MOVED"});
  await expect(r.write({workspaceId,requestId:"credentials",expectedDraft:null,changes:{".env":"SECRET=123"},submit:true}))
    .rejects.toMatchObject({code:"MANAGEMENT_SECRET_FORBIDDEN"});
}));

import { createApp } from "../src/server";
import { createAsyncApp } from "../src/async-server";

test("both control entrypoints share business SQL with host registration and independently reject node credentials",async()=>{
  for(const mode of ["sync","async"]) {
    const root=mkdtempSync(join(tmpdir(),"mao-plane-"));
    const app=mode==="sync"?createApp({dbPath:join(root,"factory.db"),legacyPath:join(root,"factory.db"),storageRoot:root,dispatchWork:false}):
      createAsyncApp({root,env:{MAO_STORAGE_MODE:"local",MAO_SQLITE_DSN:"sqlite://:memory:"},dispatchers:{}});
    const call=(name:string,data?:unknown)=>app.fetch(new Request("http://127.0.0.1/api/"+name,
      data?{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(data)}:{}));
    try {
      expect((await call("node/v1/pair",{})).status).toBe(404);
      const hosts=await call("v1/hosts");
      expect(hosts.status).toBe(200);
      expect((await hosts.json()).items).toHaveLength(1);
      const result=await call("v1/workspaces",{requestId:"request",resourceId:"project:demo"});
      expect(result.status).toBe(200);
      const {workspaceId}=(await result.json()).result;
      const write=await call("v1/revisions",{requestId:"save",workspaceId,expectedDraft:null,changes:{"README.md":"one"},submit:true});
      expect(write.status).toBe(200);
      expect((await write.json()).result.status).toBe("committed");
      expect(await (await app.store).db.query("SELECT resource_id FROM management_refs").get()).toEqual({resource_id:"project:demo"});
      expect((await app.fetch(new Request("http://remote.invalid/api/v1/hosts",{headers:{authorization:"Bearer node-only"}}))).status).toBe(401);
    } finally {await app.shutdown();rmSync(root,{recursive:true,force:true});}
  }
});

import { SqliteStore } from "../src/db";
test("run creation freezes release identities and links only recorded producers on both repositories",async()=>{
  for(const asyncMode of [false,true]){
    const store=asyncMode?await AsyncBusinessStore.open(open()):new SqliteStore(":memory:",":memory:");
    try{
      const business=await store.createBusinessSystem({name:"trace"});
      const project=store instanceof SqliteStore?store.createIntake({name:"job",business_system_id:business.id,repo_url:"https://example.invalid/a"}):
        await store.createProject({name:"job",businessSystemId:business.id});
      const unit=await store.createBusinessUnit({id:"station",name:"one",businessSystemId:business.id,projectId:project.id,
        kind:"operator",status:"ready",metadata:{description:"old",privateNote:"hidden-value"}});
      const create=async()=>store instanceof SqliteStore?store.createBusinessRun(business.id)!:await store.createBusinessRun({businessSystemId:business.id});
      const run=await create();
      const snapshot=async(id:string)=> (await store.db.query("SELECT * FROM management_releases WHERE run_id=?").get(id))!;
      const first=await snapshot(run.id);
      expect(first.manifest).not.toContain("hidden-value");
      expect(JSON.parse(first.manifest).units.some((u:{id:string})=>u.id===unit.id)).toBe(true);
      await store.db.query("UPDATE business_units SET metadata=? WHERE id=?").run('{"description":"new"}',unit.id);
      const second=await create();
      expect((await snapshot(second.id)).release_id).not.toBe(first.release_id);
      expect(await snapshot(run.id)).toEqual(first);
      const edges=await store.db.query("SELECT target_id,relation FROM management_lineage WHERE source_id=?").all("run:"+run.id);
      expect(edges.some(edge=>edge.relation==="executes"&&edge.target_id.startsWith("unit-run:"))).toBe(true);
    }finally{await store.close();}
  }
});

import { sendWebhook, type DeliveryWebhookSubscription } from "../src/delivery-webhooks";

test("lost webhook acknowledgements block retries until reconciliation and reuse confirmed results",()=>withResources(async(r,db)=>{
  const now="2026-10-10T12:00:00.000Z";
  const subscription:DeliveryWebhookSubscription={id:"destination",businessSystemId:"business",eventTypes:["run.created"],authKind:"bearer",
    enabled:true,targetUrl:"https://receiver.invalid/events",secretRef:"secret://fixture",createdAt:now,updatedAt:now,maxAttempts:5,backoffSeconds:1,timeoutSeconds:5};
  await db.query("INSERT INTO delivery_webhooks(id,business_system_id,target_url,event_types,secret_ref,auth_kind,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)")
    .run(subscription.id,subscription.businessSystemId,subscription.targetUrl,"[]",subscription.secretRef,subscription.authKind,now,now);
  await db.query("INSERT INTO deliveries(id,subscription_id,event_id,event_type,payload,status,attempts,created_at,updated_at,claim_token,claim_until) VALUES(?,?,?,?,?,?,?,?,?,?,?)")
    .run("item",subscription.id,"evt","run.created","{}","delivering",1,now,now,"first","2099-10-10T12:00:00.000Z");
  let calls=0;
  const send=(token:string)=>sendWebhook(async()=>r.ledger,async()=>{calls++;throw Error("lost response");},
    subscription,"item",token,{body:"fixture",method:"POST"});
  await expect(send("first")).rejects.toThrow();
  const effect=await db.query("SELECT * FROM management_effects WHERE operation='webhook'").get();
  expect(effect.state).toBe("uncertain");
  await db.query("UPDATE deliveries SET claim_token=? WHERE id=?").run("next","item");
  await expect(send("next")).rejects.toThrow();
  expect(calls).toBe(1);
  await r.ledger.reconcileEffect(effect.effect_id,"confirmed","proof:evt");
  expect((await send("next")).status).toBe(204);
  expect(calls).toBe(1);
  await db.query("UPDATE delivery_webhooks SET enabled=0 WHERE id=?").run(subscription.id);
  await expect(send("next")).rejects.toMatchObject({code:"MANAGEMENT_WEBHOOK_REVOKED"});
}));

test("manual effect review binds the delivery and immutable proof and cannot settle Git or send again",async()=>{
  const root=mkdtempSync(join(tmpdir(),"mao-effect-"));
  const app=createApp({dbPath:":memory:",legacyPath:":memory:",storageRoot:root,dispatchWork:false});
  try {
    const {ledger,db,resources}=await app.management.start();
    const now=new Date().toISOString();
    await db.query("INSERT INTO deliveries(id,subscription_id,event_id,event_type,payload,status,attempts,created_at,updated_at,last_error) VALUES(?,?,?,?,?,?,?,?,?,?)")
      .run("unit","sink","evt","run.created","{}","failed",1,now,now,"result_unknown");
    const target="delivery:unit";
    const effect=async(kind:string)=>{
      const send={kind,target,payload:{event:"one"}};
      const {result}=await ledger.run({...cmd,operation:kind,requestId:kind},async tx=>({result:await tx.effect(send)}));
      const claim=await ledger.claimEffect(result,send,async()=>{});
      await ledger.finishEffect(claim,"uncertain");
      return (await db.query("SELECT * FROM management_effects WHERE effect_id=?").get(result))!;
    };
    const hook=await effect("webhook"),git=await effect("git.push");
    const review=(id:string,data:unknown)=>app.fetch(new Request("http://localhost/api/v1/effects/"+id+"/reconcile",{
      method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(data)}));
    const input={state:"confirmed",requestId:"attest",target,specHash:hook.spec_hash,fence:hook.fence,
      evidence:{reference:"receiver-42",conclusion:"Delivery seen in the recipient log"}};
    for(const invalid of [{target:"delivery:other"},{fence:0},{specHash:"other"},{evidence:null,evidenceRef:"receipt:123"}])
      expect((await review(hook.effect_id,{...input,...invalid})).status).toBe(409);
    expect((await review(git.effect_id,input)).status).toBe(409);
    const result=await (await review(hook.effect_id,input)).json() as {state:string;evidenceRef:string;replay:boolean};
    expect(result).toMatchObject({state:"confirmed",replay:false});
    expect(JSON.parse(new TextDecoder().decode(await resources.blob.get(result.evidenceRef.slice(6)))))
      .toMatchObject({effectId:hook.effect_id,target,reference:"receiver-42",state:"confirmed"});
    expect(await (await review(hook.effect_id,input)).json()).toMatchObject({replay:true,evidenceRef:result.evidenceRef});
    expect((await review(hook.effect_id,{...input,requestId:"different",state:"failed"})).status).toBe(409);
    expect(await db.query("SELECT status,attempts FROM deliveries WHERE id='unit'").get()).toEqual({status:"delivered",attempts:1});
    expect(await db.query("SELECT state FROM management_effects WHERE effect_id=?").get(git.effect_id)).toMatchObject({state:"uncertain"});
  } finally {await app.shutdown();rmSync(root,{recursive:true,force:true});}
});

test("a dormant SQLite compatibility writer cannot acquire the next authority on its first request",async()=>{
  const root=mkdtempSync(join(tmpdir(),"mao-dormant-"));
  const path=join(root,"factory.db");
  const app=createApp({dbPath:path,legacyPath:path,storageRoot:root,dispatchWork:false});
  const db=open(path);
  try {
    const other=new CommandLedger(db);
    const status=await other.status();
    await other.freeze(status.epoch);
    await other.activateNewAuthority(status.epoch,{oldWriterIsolated:true,continuityVerified:true});
    expect(()=>app.store.enqueueForemanTalk({body:"old controller"})).toThrow();
    const response=await app.fetch(new Request("http://localhost/api/v1/foreman/sessions",{
      method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({name:"new session"})}));
    expect(response.status).toBe(503);
    expect(await db.query("SELECT id FROM foreman_conversations").all()).toHaveLength(0);
  } finally {await db.close();await app.shutdown();rmSync(root,{recursive:true,force:true});}
});

test("maintenance freeze stops writes through both existing HTTP entrypoints",async()=>{
  for(const asyncMode of [false,true]){
    const root=mkdtempSync(join(tmpdir(),"mao-maintenance-"));
    const app=asyncMode?createAsyncApp({root,env:{MAO_STORAGE_MODE:"local",MAO_SQLITE_DSN:"sqlite://:memory:"},dispatchers:{}}):
      createApp({dbPath:":memory:",legacyPath:":memory:",storageRoot:root,dispatchWork:false});
    try {
      const {ledger}=await app.management.start();
      const epoch=(await ledger.status()).epoch;
      const create=()=>app.fetch(new Request("http://localhost/api/v1/foreman/sessions",{
        method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({name:"review"})}));
      expect((await create()).ok).toBe(true);
      await ledger.freeze(epoch);
      expect((await create()).status).toBe(503);
      await ledger.activateNewAuthority(epoch,{oldWriterIsolated:true,continuityVerified:true});
      expect((await create()).status).toBe(503);
      expect(await (await app.store).db.query("SELECT id FROM foreman_conversations").all()).toHaveLength(1);
    } finally {await app.shutdown();rmSync(root,{recursive:true,force:true});}
  }
});

test("registered project ownership captures catalog changes without relying on caller supplied dependencies",()=>withResources(async(r,db)=>{
  const store=new AsyncBusinessStore(db);
  const system=await store.createBusinessSystem({name:"line"});
  const project=await store.createProject({name:"design",businessSystemId:system.id});
  const scoped=new ResourceManager(r.ledger,r.blob,{businessCatalog:"provider"});
  const {result:ws}=await scoped.checkout({requestId:"scope",resourceId:"project:"+project.id});
  expect(ws.reads.some(v=>v.resourceId==="catalog:"+system.id)).toBe(true);
  await store.createBusinessUnit({id:"new-unit",businessSystemId:system.id,projectId:project.id,
    kind:"operator",name:"new",status:"ready",metadata:{}});
  const write=await scoped.write({workspaceId:ws.workspaceId,requestId:"write",expectedDraft:null,changes:{"app.ts":"one"},submit:true});
  expect(write.result.status).toBe("conflict");
  expect(await scoped.resources()).toHaveLength(0);
}));

test("both catalog readers detect changed grants and invalidate arbitration after a skill change",async()=>{
  for(const mode of ["sync","async"]){
    const root=mkdtempSync(join(tmpdir(),"mao-catalog-"));
    const app=mode==="sync"?createApp({dbPath:":memory:",legacyPath:":memory:",storageRoot:root,dispatchWork:false}):
      createAsyncApp({root,env:{MAO_STORAGE_MODE:"local",MAO_SQLITE_DSN:"sqlite://:memory:"},dispatchers:{}});
    try{
      const store=await app.store;
      const {resources,db}=await app.management.start();
      const system=await store.createBusinessSystem({name:"scope"});
      const project=store instanceof SqliteStore?store.createIntake({name:"job",business_system_id:system.id}):
        await store.createProject({name:"job",businessSystemId:system.id});
      await store.createBusinessUnit({id:"operator-a",name:"one",businessSystemId:system.id,projectId:project.id,
        kind:"operator",status:"ready",metadata:{}});
      const resourceId="project:"+project.id;
      const {result:ws}=await resources.checkout({resourceId,requestId:"checkout"});
      await db.exec("INSERT INTO business_resource_grants(unit_id,binding_name,kind,resource_id,updated_at) VALUES('operator-a','editor','secret','private-alias','1')");
      const {result}=await resources.write({requestId:"submit",workspaceId:ws.workspaceId,expectedDraft:null,changes:{"a.ts":"one"},submit:true});
      expect(result.status).toBe("conflict");
      const id=result.conflict!.id;
      const {result:claim}=await resources.claim(id,"claim");
      expect(JSON.stringify(claim.baseline)).not.toContain("private-alias");
      await db.exec("INSERT INTO operator_skill_heads(unit_id,skill_key,version_id,generation) VALUES('operator-a','editor','new',1)");
      await expect(resources.decide(id,{requestId:"review",decision:"adopt",candidate:result.revisionId,
        expectedGeneration:claim.generation,token:claim.token})).rejects.toMatchObject({code:"MANAGEMENT_CONFLICT_MOVED"});
      expect(await resources.resources()).toHaveLength(0);
    }finally{await app.shutdown();rmSync(root,{recursive:true,force:true,maxRetries:4});}
  }
});

test("a retried delete returns its prior receipt and a merge needs a separately authored draft",()=>withResources(async r=>{
  const open=async(requestId:string)=>(await r.checkout({requestId,resourceId:"project:deletes"})).result.workspaceId;
  const a=await open("a"),b=await open("b");
  await r.write({workspaceId:a,requestId:"initial",expectedDraft:null,changes:{"keep":"one","remove":"two"},submit:true});
  const remove={workspaceId:a,requestId:"delete",expectedDraft:null,changes:{"remove":null},submit:true};
  const before=await r.write(remove);
  expect(await r.write(remove)).toEqual({...before,replay:true});
  const conflict=await r.write({workspaceId:b,requestId:"other",expectedDraft:null,changes:{"other":"three"},submit:true});
  const id=conflict.result.conflict!.id;
  const {result:claim}=await r.claim(id,"claim");
  const decision={decision:"merge" as const,candidate:conflict.result.revisionId,expectedGeneration:claim.generation,token:claim.token,requestId:"merge"};
  await expect(r.decide(id,decision)).rejects.toThrow();
  const draft=await r.write({workspaceId:await open("merge-ws"),requestId:"author",expectedDraft:null,changes:{"other":"three"},submit:false});
  const merged=await r.decide(id,{...decision,mergeDraft:draft.result.revisionId});
  expect([...(await r.files(merged.result.head!)).keys()].sort()).toEqual(["keep","other"]);
}));

test("independent SQLite controllers initialize concurrently and never replay a busy command callback",{timeout:30000},async()=>{
  const root=mkdtempSync(join(tmpdir(),"mao-sqlite-contention-"));
  const stores=Array.from({length:3},()=>open(join(root,"factory.db")));
  try{
    const controllers=stores.map(db=>new CommandLedger(db));
    const statuses=await Promise.all(controllers.map(ledger=>ledger.status()));
    expect(new Set(statuses.map(s=>s.epoch)).size).toBe(1);
    let calls=0;
    const attempts=await Promise.all(Array.from({length:90},(_,i)=>controllers[i%3].run({...cmd,requestId:"worker-"+i},async()=>{
      calls++;
      await new Promise(resolve=>setTimeout(resolve,10));
      return {result:{id:calls}};
    })));
    expect(calls).toBe(1);
    expect(attempts.filter(row=>!row.replay)).toHaveLength(1);
    expect(attempts.every(row=>row.result.id===1)).toBe(true);
  }finally{for(const db of stores)await db.close();rmSync(root,{recursive:true,force:true});}
});
