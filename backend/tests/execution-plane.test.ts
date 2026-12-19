import { expect, test } from "bun:test";
import { createPrivateKey, generateKeyPairSync, sign } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { AsyncBusinessStore } from "../src/async-db";
import { LocalProvider } from "../src/legacy/sandbox";
import { AuthoredMachineRuntime, asyncAuthoredMachineState } from "../src/authored-machine";
import { authoredProjectSourceFormat } from "../src/authored-project-source";
import type { BusinessUnit, Project } from "../src/models";
import { ExecutionLedger } from "../src/execution-ledger";
import { ExecutionPlane } from "../src/execution-plane";
import { ExecutionNode } from "../src/execution-node";
import { ExecutionCache, ExecutionObjects, executionChunkSize } from "../src/execution-transfer";
import { viewerWebSocket } from "../src/browser-socket";
import { LocalBlobProvider } from "../src/providers";
import { createZip } from "../src/zip";
import { executionProtocol, executionVersion, hash, localCapacity, rankHost, requirements, type Capacity, type ExecutionSpec } from "../src/execution-model";
import { canonicalBytes, FakeClock } from "../src/legacy/foundation";
import { AsyncProviderStateDatabase } from "../src/state-database";
import { BunSqliteStateProvider } from "../src/storage-bun-sql";

const openDb = () => AsyncProviderStateDatabase.from(new BunSqliteStateProvider({dsn:"sqlite://:memory:"}));
const gpuCapacity = ():Capacity => ({...localCapacity(),gpus:[{id:"gpu-1",memoryMiB:32000,backend:"cuda"}]});
const task = (id:string, req:Record<string,unknown>={}):ExecutionSpec=>({
  taskId:id,scope:"project-1",action:"cas.verify",releaseId:"release-1",inputs:[hash("first"),hash("second")],
  requirements:requirements(req,"verify"),recoveryClass:"checkpointable",operation:{kind:"verify"},
});
const keys=()=>generateKeyPairSync("ed25519",{publicKeyEncoding:{type:"spki",format:"pem"},privateKeyEncoding:{type:"pkcs8",format:"pem"}});
const signed=<T extends object>(data:T,privateKey:string)=>({...data,signature:sign(null,canonicalBytes(data),createPrivateKey(privateKey)).toString("base64")});
async function enter(ledger:ExecutionLedger,id:string) {
  await ledger.dispatch();
  const owner=(await ledger.task(id))!.authority!;
  await ledger.transition(owner,"accept");
  await ledger.transition(owner,"start");
  return owner;
}

test("execution hosts authenticate invitations once and fence replaced connections and revoked grants",async()=>{
  const db=openDb(),clock=new FakeClock();
  try {
    const ledger=new ExecutionLedger({db,clock,mode:"distributed"});
    await ledger.start();
    const {publicKey,privateKey}=keys();
    const expired=await ledger.invite();
    clock.advance(601);
    const enroll=(invitation:string)=>({...signed({invitation,publicKey,name:"runner"},privateKey),capability:gpuCapacity()});
    await expect(ledger.enroll(enroll(expired.invitation))).rejects.toHaveProperty("code","NODE_AUTH_INVALID");
    const {invitation}=await ledger.invite();
    const {hostId}=await ledger.enroll(enroll(invitation));
    await expect(ledger.enroll(enroll(invitation))).rejects.toHaveProperty("code","NODE_AUTH_INVALID");
    await expect(ledger.challenge(hostId)).rejects.toHaveProperty("code","NODE_AUTH_INVALID");
    await ledger.hostAction(hostId,"approve");
    const login=async(version=executionVersion)=>signed({hostId,nodeId:"runner-1",protocol:executionProtocol,
      challenge:(await ledger.challenge(hostId)).challenge,version,capability:gpuCapacity()},privateKey);
    expect((await ledger.connect(await login("2.0"))).state).toBe("incompatible");
    const auth=await login(),old=await ledger.connect(auth);
    await expect(ledger.connect(auth)).rejects.toHaveProperty("code","NODE_AUTH_INVALID");
    const connected=await ledger.connect(await login());
    await expect(ledger.authenticate(hostId,old.access)).rejects.toHaveProperty("code","NODE_AUTH_INVALID");
    await expect(ledger.heartbeat(old.owner)).rejects.toHaveProperty("code","EXECUTION_FENCED");
    expect(await ledger.authenticate(hostId,connected.access)).toEqual(connected.owner);
    await ledger.bind({resourceId:"browser-1",hostId,scope:"project-1",action:"cas.verify",kind:"browser",expiresAt:clock.now().getTime()+20000});
    await ledger.submit(task("task1",{bindings:["browser-1"]}));
    const owner=await enter(ledger,"task1");
    expect(owner.hostId).toBe(hostId);
    await ledger.revoke("browser-1");
    await expect(ledger.transition(owner,"renew")).rejects.toHaveProperty("code","EXECUTION_FENCED");
    expect((await ledger.task("task1"))!.state).toBe("host_bound");
    await ledger.hostAction(hostId,"revoke");
    await expect(ledger.authenticate(hostId,connected.access)).rejects.toHaveProperty("code","NODE_AUTH_INVALID");
    await expect(ledger.heartbeat(connected.owner)).rejects.toHaveProperty("code","EXECUTION_FENCED");
  } finally {await db.close();}
});

test("execution allocations serialize GPU inventory and yield only from a sealed safe point",async()=>{
  const db=openDb(),clock=new FakeClock();
  const conflicts:string[][]=[];
  try {
    const ledger=new ExecutionLedger({db,clock,localCapacity:gpuCapacity(),onConflict:async(resource,ids)=>{conflicts.push([resource,...ids]);}});
    await ledger.start();
    const req={gpu:{count:1,minimumMemoryMiB:16000,backend:"cuda"}};
    const spec=task("first",req);
    expect(rankHost((await ledger.hosts())[0],task("missing",{gpu:{count:2,minimumMemoryMiB:1}}),[],[],clock.now().getTime())).toBeUndefined();
    await ledger.submit(spec);
    await expect(ledger.submit({...spec,inputs:[]})).rejects.toHaveProperty("code","EXECUTION_INTENT_CONFLICT");
    const first=await enter(ledger,"first");
    await ledger.submit(task("second",req));
    await Promise.all([ledger.dispatch(),ledger.dispatch()]);
    expect(conflicts).toEqual([["execution:local","first","second"]]);
    await ledger.prioritize("execution:local","second",["first","second"]);
    expect((await ledger.task("first"))?.state).toBe("pausing");
    await expect(ledger.transition(first,"pause")).rejects.toHaveProperty("code","EXECUTION_FENCED");
    await ledger.dispatch();
    expect((await ledger.task("second"))?.state).toBe("queued");
    await ledger.seal(first,1);
    await ledger.transition(first,"pause");
    const winner=await enter(ledger,"second");
    await ledger.transition(winner,"commit");
    await expect(ledger.transition(winner,"complete",hash("verified"))).rejects.toHaveProperty("code","EXECUTION_FENCED");
    await ledger.transition(winner,"stage",hash("verified"));
    await ledger.transition(winner,"complete",hash("verified"));
    expect((await ledger.transition(winner,"complete",hash("verified"))).state).toBe("completed");
    await expect(ledger.transition(winner,"complete",hash("changed"))).rejects.toHaveProperty("code","EXECUTION_FENCED");
    await ledger.control("first","resume");
    await ledger.dispatch();
    const next=(await ledger.task("first"))!.authority!;
    await ledger.transition(next,"accept");
    expect((await ledger.adopt(next)).checkpoint?.completed).toBe(1);
    await expect(ledger.adopt(next)).rejects.toHaveProperty("code","EXECUTION_FENCED");
    await expect(ledger.transition(first,"commit")).rejects.toHaveProperty("code","EXECUTION_FENCED");
  } finally {await db.close();}
});

test("execution expiry and authority epochs fence old workers before retry or outcome review",async()=>{
  const db=openDb(),clock=new FakeClock();
  let epoch="first";
  try {
    const ledger=new ExecutionLedger({db,clock,authorityEpoch:async()=>epoch,localCapacity:{...localCapacity(),cpu:4}});
    await ledger.start();
    await ledger.submit(task("resumable"));
    const prior=await enter(ledger,"resumable");
    await ledger.submit({...task("native"),operation:{kind:"machine",entrypoint:"app.ts"},recoveryClass:"host_bound"});
    const native=await enter(ledger,"native");
    clock.advance(61);
    await expect(ledger.transition(prior,"commit")).rejects.toHaveProperty("code","EXECUTION_FENCED");
    await ledger.recover();
    expect((await ledger.task("native"))?.state).toBe("result_unknown");
    await expect(ledger.control("native","resume")).rejects.toHaveProperty("code","EXECUTION_STATE_INVALID");
    await expect(ledger.transition(native,"renew")).rejects.toHaveProperty("code","EXECUTION_FENCED");
    const next=await enter(ledger,"resumable");
    expect(next.fencingToken).toBeGreaterThan(prior.fencingToken);
    epoch="new-authority";
    await expect(ledger.transition(next,"commit")).rejects.toHaveProperty("code","EXECUTION_FENCED");
    await ledger.recover();
    expect((await ledger.task("resumable"))?.state).toBe("queued");
  } finally {await db.close();}
});

async function setup() {
  const db=openDb(),root=await mkdtemp(join(tmpdir(),"mao-execution-")),blob=new LocalBlobProvider(join(root,"cas"));
  const plane=new ExecutionPlane({db,blob,root,mode:"distributed"});
  await plane.start();
  const server=Bun.serve({hostname:"127.0.0.1",port:0,websocket:{...viewerWebSocket,maxPayloadLength:256*1024},
    async fetch(request,listener) {
      if(new URL(request.url).pathname==="/api/node/v1/socket") return plane.upgrade(request,listener);
      if(new URL(request.url).pathname.startsWith("/api/node/v1/")) return plane.node(request);
      return (await plane.admin(request))??new Response(null,{status:404});
    }});
  const nodes:ExecutionNode[]=[];
  const admin=async (path:string,value?:unknown)=>{
    const res=await fetch(new URL("/api/v1/"+path,server.url),value?{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(value)}:{});
    if (!res.ok) throw new Error("admin "+path+": "+await res.text());
    return await res.json() as any;
  };
  const addNode=async (name:string)=>{
    const node=new ExecutionNode({root:join(root,name),address:server.url.origin,name});
    nodes.push(node);
    const {invitation}=await admin("hosts/invitations",{});
    const {hostId}=await node.pair(invitation);
    await admin("hosts/"+hostId+"/approve",{});
    const owner=await node.start();
    expect(owner.hostId).toBe(hostId);
    return owner;
  };
  const children:Array<ReturnType<typeof Bun.spawn>>=[];
  const addProcess=async(name:string)=>{
    const {invitation}=await admin("hosts/invitations",{});
    const env={MAO_NODE_ROOT:join(root,name),MAO_NODE_NAME:name,PATH:process.env.PATH,SystemRoot:process.env.SystemRoot,
      TEMP:root,TMP:root};
    const tool=join(import.meta.dir,"../../tools/execution-node.ts");
    const pair=Bun.spawn([process.execPath,"--no-env-file",tool,"pair",server.url.origin],
      {env:{...env,MAO_NODE_INVITATION:invitation},stdin:"ignore",stdout:"pipe",stderr:"inherit"});
    const identity=await new Response(pair.stdout).text();
    expect(await pair.exited).toBe(0);
    const {hostId}=JSON.parse(identity);
    await admin("hosts/"+hostId+"/approve",{});
    const child=Bun.spawn([process.execPath,"--no-env-file",tool,"run",server.url.origin],
      {env,stdin:"ignore",stdout:"ignore",stderr:"inherit"});
    children.push(child);
    for(let n=0;n<200&&child.exitCode===null;n++){
      if((await plane.ledger.hosts()).some(item=>item.hostId===hostId&&item.state==="ready")) return {hostId};
      await new Promise(resolve=>setTimeout(resolve,100));
    }
    throw new Error("worker process did not connect");
  };
  const close=async()=>{
    for(const child of children) if(child.exitCode===null) child.kill();
    await Promise.all(children.map(child=>child.exited));
    await Promise.all(nodes.map(node=>node.close()));
    await plane.close();
    server.stop(true);
    await db.close();
    await rm(root,{recursive:true,force:true,maxRetries:4});
  };
  return {db,root,blob,plane,server,admin,addNode,addProcess,close};
}

test("execution plane runs the same Bun machine locally and on three outbound WebSocket workers", {timeout:60_000},async()=>{
  const {plane,admin,addProcess,close,blob,server}=await setup();
  try {
    const zip=await createZip(new Map([["machine.ts",canonicalBytes("ignored")],["work.ts",new TextEncoder().encode(
      "export default ({input,state,caller})=>({output:[input.value*2,caller.businessSystemId],state:state+1,products:[]});")]]));
    const sourceRef="cas://"+await blob.put(zip);
    const calls=await Promise.all(["A","B","C"].map(addProcess));
    const run=(hostId:string)=>plane.runMachine({sourceRef,callId:"call:"+hostId,releaseId:"rel",hostId,entrypoint:"work.ts",
      request:{caller:{businessSystemId:"test"},state:7,input:{value:9}}});
    await Promise.all(["local",...calls.map(c=>c.hostId)].map(async hostId=>{
      const expected={output:[18,"test"],state:8,products:[]};
      expect(await run(hostId)).toEqual(expected);
      expect(await run(hostId)).toEqual(expected);
      const items=(await admin("allocations?resourceId=execution:"+hostId+"&state=completed")).items;
      expect(items).toHaveLength(1);
      expect(items[0].authority.hostId).toBe(hostId);
      expect(items[0].attempt).toBe(1);
    }));
    await admin("hosts/"+calls[0].hostId+"/drain",{});
    expect((await admin("hosts")).items.find((item:any)=>item.hostId===calls[0].hostId).state).toBe("draining");
    expect((await fetch(new URL("/api/node/v1/objects/"+sourceRef.slice(6),server.url))).status).toBe(401);
  } finally {await close();}
});

test("execution cache resumes verified chunks, checks ranges and never publishes a corrupt input", {timeout:60_000},async()=>{
  const root=await mkdtemp(join(tmpdir(),"mao-cache-"));
  try {
    const blob=new LocalBlobProvider(join(root,"cas")),objects=new ExecutionObjects(blob,join(root,"source"));
    const bytes=new Uint8Array(executionChunkSize*2+100);bytes[executionChunkSize]=1;
    const id=await blob.put(bytes);
    const range=await objects.fetch(id,1,"bytes=0-9");
    expect(range.status).toBe(206);
    expect(new Uint8Array(await range.arrayBuffer())).toEqual(bytes.slice(executionChunkSize,executionChunkSize+10));
    let corrupt=true;
    const fetched:number[]=[];
    const get=async(index?:number)=>{
      const response=await objects.fetch(id,index);
      if(index===undefined) return response;
      fetched.push(index);
      if(corrupt&&index===1) return new Response(new Uint8Array(executionChunkSize),{headers:response.headers});
      return response;
    };
    const fresh=()=>new ExecutionCache(join(root,"cache"));
    await expect(fresh().obtain(id,get)).rejects.toHaveProperty("code","TRANSFER_CORRUPT");
    expect(fetched.sort()).toEqual([0,1,2]);
    corrupt=false;fetched.length=0;
    const path=await fresh().obtain(id,get);
    expect(fetched).toEqual([1]);
    fetched.length=0;
    expect(await fresh().obtain(id,get)).toBe(path);
    expect(fetched).toEqual([]);
  } finally {await rm(root,{recursive:true,force:true,maxRetries:3});}
});

test("authored Machine dispatch binds the approved host, keeps caller ownership private and rejects stale calls", {timeout:60_000},async()=>{
  const {db,plane,admin,addNode,close,blob}=await setup();
  try {
    await AsyncBusinessStore.open(db);
    const now="2026-01-02T00:00:00.000Z";
    const sourceRef="cas://"+await blob.put(await createZip(new Map([["entry.ts",new TextEncoder().encode(
      "export default ({input,state,caller})=>({output:[input,caller.unitRunId,Object.hasOwn(caller,'ownerToken')],state:(state??0)+1});")]])));
    const project:Project={id:"p",businessSystemId:"business",name:"Project",metadata:{},secretRequests:[],createdAt:now,updatedAt:now,
      sources:[{id:"source",projectId:"p",kind:"uploaded_file",fileRef:sourceRef,createdAt:now,
        metadata:{format:authoredProjectSourceFormat,digest:sourceRef.slice(6)}}]};
    const machine:BusinessUnit={id:"counter",kind:"machine",projectId:"p",businessSystemId:"business",name:"Counter",status:"ready",
      machineRef:sourceRef,createdAt:now,updatedAt:now,metadata:{authoredMachine:{sourceRef,entrypoint:"entry.ts",access:"factory"}}};
    await db.query("INSERT INTO business_systems(id,name,status,created_at,updated_at) VALUES ('business','A','active',?,?)").run(now,now);
    await db.query("INSERT INTO business_units(id,business_system_id,project_id,kind,name,machine_ref,status,metadata,created_at,updated_at) VALUES ('counter','business','p','machine','Counter',?,'ready',?,?,?)")
      .run(sourceRef,JSON.stringify(machine.metadata),now,now);
    await db.query("INSERT INTO business_runs(id,business_system_id,status,trigger,created_at,updated_at) VALUES ('run','business','running','manual',?,?)").run(now,now);
    await db.query("INSERT INTO unit_runs(id,run_id,unit_id,status,session_id,created_at,updated_at) VALUES ('unit-run','run','operator','running','synthetic-owner',?,?)").run(now,now);
    const runtime=new AuthoredMachineRuntime({provider:()=>new LocalProvider(),execution:async()=>plane,state:asyncAuthoredMachineState(db),
      prepareSources:async()=>{throw new Error("unexpected legacy execution");}});
    const caller={unitId:"operator",unitRunId:"unit-run",runId:"run",ownerToken:"synthetic-owner",businessSystemId:"business"};
    const invoke=(requestId:string)=>runtime.invokeWithReceipt({project,machine,caller,requestId,input:42});
    const {hostId}=await addNode("delegated");
    expect((await admin("hosts")).remote).toBe(true);
    await admin("resource-bindings",{kind:"service",resourceId:"machine:counter",hostId,scope:"business",action:"machine.call",expiresAt:Date.now()+60000});
    const result=await invoke("call-1");
    expect(result.output).toEqual([42,"unit-run",false]);
    expect(result.state).toBe(1);
    expect((await invoke("call-1")).replayed).toBe(true);
    const task=(await plane.ledger.tasks())[0];
    expect(task.authority?.hostId).toBe(hostId);
    expect(task.spec.runId).toBe("run");
    expect((await admin("allocations?runId=run")).items).toHaveLength(1);
    expect((await admin("allocations?runId=other")).items).toHaveLength(0);
    expect(JSON.stringify(task)).not.toContain("synthetic-owner");
    expect(new TextDecoder().decode(await blob.get(task.spec.inputs[1]))).not.toContain("synthetic-owner");
    await db.query("UPDATE unit_runs SET session_id='other' WHERE id='unit-run'").run();
    await expect(invoke("call-2")).rejects.toHaveProperty("code","AUTHORED_MACHINE_CALL_ENDED");
    await admin("resource-bindings/machine:counter/revoke",{});
    await expect(invoke("call-3")).rejects.toHaveProperty("code","EXECUTION_FENCED");
    expect(await plane.ledger.tasks()).toHaveLength(1);
  } finally {await close();}
});
