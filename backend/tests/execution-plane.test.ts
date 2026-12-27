import { expect, test } from "bun:test";
import { createPrivateKey, generateKeyPairSync, sign } from "node:crypto";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { AsyncBusinessStore } from "../src/async-db";
import { createBackup, restoreBackup, verifyBackup } from "../src/backup";
import { LocalProvider } from "../src/legacy/sandbox";
import { AuthoredMachineRuntime, asyncAuthoredMachineState, syncAuthoredMachineState } from "../src/authored-machine";
import { SqliteStore } from "../src/db";
import { ManagementPlane, managementDatabase } from "../src/management-plane";
import { UnavailableVaultStore } from "../src/vault";
import { authoredProjectSourceFormat } from "../src/authored-project-source";
import type { BusinessUnit, Project } from "../src/models";
import { ExecutionLedger } from "../src/execution-ledger";
import { ExecutionPlane } from "../src/execution-plane";
import { ExecutionNode } from "../src/execution-node";
import { darwinAvailableMiB, darwinMemorySnapshot, ExecutionWorker } from "../src/execution-worker";
import { startOwnedLocal } from "../runtime/local-supervision";
import { offlineCapability, offlineLimit, OfflineWindow, offlineProof } from "../src/execution-offline";
import { ExecutionUploads, readSeal, sealResponse, sealStream, snapshotSpec, uploadSnapshot } from "../src/execution-upload";
import { ExecutionCache, ExecutionObjects, executionChunkSize } from "../src/execution-transfer";
import { viewerWebSocket } from "../src/browser-socket";
import { LocalBlobProvider, LocalSecretProvider } from "../src/providers";
import { createZip } from "../src/zip";
import { executionProtocol, executionVersion, hash, localCapacity, rankHost, requirements, type Capacity, type ExecutionSpec } from "../src/execution-model";
import { canonicalBytes, digestFile, FakeClock } from "../src/legacy/foundation";
import { AsyncProviderStateDatabase } from "../src/state-database";
import { BunMysqlStateProvider, BunPostgresStateProvider, BunSqliteStateProvider } from "../src/storage-bun-sql";
import { CommandLedger } from "../src/management-command";
import { ResourceManager } from "../src/management-resources";
import { arbitrationMailbox } from "../src/foreman-arbitration";
import { createForemanConversation } from "../src/foreman-sessions";
import { executeHostGit } from "../src/host-git";
import { delegatedHarness } from "../src/host-service";
import { unitIdentity } from "../src/production-lineage";
import { verifyRegistration } from "../src/machine-call-receipt";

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

test("placement scores readiness of the actual Machine package and cost of missing content only",()=>{
  const cap={...localCapacity(),cpu:4,memoryMiB:1024,speed:0.8,bandwidth:0.4};
  const first=hash("package"),second=hash("input");
  const spec:ExecutionSpec={...task("scoring"),action:"machine.call",operation:{kind:"machine",entrypoint:"index.ts"},
    requirements:requirements({},"machine"),inputs:[first,second,second]};
  function score(cache:string[],bandwidth=cap.bandwidth,capabilities=cap.capabilities) {
    return rankHost({hostId:"peer",name:"peer",local:false,version:executionVersion,state:"ready",nodeId:"n",
      nodeGeneration:1,connectionGeneration:1,grantVersion:1,lastSeen:1,capability:{...cap,cache,bandwidth,capabilities}},
      spec,[],[],1)?.score;
  }
  expect(score([first],1,[])).toBeUndefined();
  expect(score([first,second],0)).toBe(score([first,second],1));
  expect(score([first,second],0)).toBe(96);
  // Same fraction of distinct objects, only one host has the executable.
  expect(score([first])!-score([second])!).toBeCloseTo(15);
  expect(score([],1)!-score([],0)!).toBeCloseTo(10);
  expect(score([first],1)!-score([first],0)!).toBeCloseTo(5);
  expect(score([second],1)!-score([],1)!).toBeCloseTo(15);
});

test("execution hosts authenticate invitations once and fence replaced connections and revoked grants",async()=>{
  const db=openDb(),clock=new FakeClock();
  const failures:string[]=[];
  try {
    const ledger=new ExecutionLedger({db,clock,mode:"distributed",
      onMachineHostFailure:(machineId,reason)=>{ failures.push(`${machineId}:${reason}`); }});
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
    const previousVersion=await ledger.connect(await login("1.0"));
    expect(previousVersion.state).toBe("authorized");
    expect(await ledger.activate(previousVersion.owner)).toBe("ready");
    const auth=await login(),old=await ledger.connect(auth);
    await expect(ledger.connect(auth)).rejects.toHaveProperty("code","NODE_AUTH_INVALID");
    const connected=await ledger.connect(await login());
    await expect(ledger.authenticate(hostId,old.access)).rejects.toHaveProperty("code","NODE_AUTH_INVALID");
    await expect(ledger.heartbeat(old.owner)).rejects.toHaveProperty("code","EXECUTION_FENCED");
    expect(await ledger.authenticate(hostId,connected.access)).toEqual(connected.owner);
    await expect(ledger.heartbeat(connected.owner)).rejects.toHaveProperty("code","EXECUTION_FENCED");
    const unregistered={resourceId:"browser-1",hostId,scope:"project-1",action:"cas.verify",kind:"browser",expiresAt:clock.now().getTime()+20000};
    await expect(ledger.bind(unregistered)).rejects.toHaveProperty("code","HOST_OWNER_REQUIRED");
    await ledger.bind({...unregistered,kind:"account"});
    await ledger.bind({...unregistered,resourceId:"machine:remote",kind:"service",action:"machine.call"});
    await ledger.submit(task("task1",{bindings:["browser-1"]}));
    await ledger.dispatch();
    expect((await ledger.task("task1"))?.state).toBe("queued");
    expect(await ledger.activate(connected.owner)).toBe("ready");
    await expect(ledger.activate(connected.owner)).rejects.toHaveProperty("code","EXECUTION_FENCED");
    const owner=await enter(ledger,"task1");
    expect(owner.hostId).toBe(hostId);
    await ledger.revoke("browser-1");
    await expect(ledger.transition(owner,"renew")).rejects.toHaveProperty("code","EXECUTION_FENCED");
    expect((await ledger.task("task1"))!.state).toBe("host_bound");
    await ledger.disconnect(connected.owner);
    expect(failures).toEqual(["remote:execution_host_disconnected"]);
    await ledger.hostAction(hostId,"revoke");
    expect(failures).toEqual(["remote:execution_host_disconnected","remote:execution_host_revoked"]);
    await expect(ledger.authenticate(hostId,connected.access)).rejects.toHaveProperty("code","NODE_AUTH_INVALID");
    await expect(ledger.heartbeat(connected.owner)).rejects.toHaveProperty("code","EXECUTION_FENCED");
  } finally {await db.close();}
});

test("capacity shrink and draining return unstarted offers without releasing running work",async()=>{
  const db=openDb(),clock=new FakeClock(),cap={...gpuCapacity(),cpu:2,memoryMiB:128};
  try {
    const ledger=new ExecutionLedger({db,clock,localCapacity:cap});
    await ledger.start();
    await ledger.submit(task("first"));
    const first=await enter(ledger,"first");
    await ledger.submit(task("next"));
    const prepare=async()=>{
      await ledger.dispatch();
      const owner=(await ledger.task("next"))!.authority!;
      await ledger.transition(owner,"accept");
      return owner;
    };
    for(const change of [{cpu:1},{memoryMiB:64},{capabilities:[]}]) {
      const old=await prepare();
      await ledger.heartbeat(ledger.localOwner,{...cap,...change});
      await expect(ledger.transition(old,"start")).rejects.toHaveProperty("code","EXECUTION_FENCED");
      await ledger.dispatch();
      expect(await ledger.task("next")).toMatchObject({state:"queued",reason:"capacity_changed"});
      expect((await ledger.transition(first,"renew")).state).toBe("running");
      await ledger.heartbeat(ledger.localOwner,cap);
    }
    const drained=await prepare();
    await ledger.hostAction("local","drain");
    await expect(ledger.transition(drained,"start")).rejects.toHaveProperty("code","EXECUTION_FENCED");
    expect((await ledger.transition(first,"renew")).state).toBe("running");
    await ledger.dispatch();
    expect((await ledger.task("next"))?.state).toBe("queued");
    await ledger.hostAction("local","resume");
    const replacement=await prepare();
    expect(replacement.fencingToken).toBeGreaterThan(drained.fencingToken);
    expect((await ledger.transition(replacement,"start")).state).toBe("running");
  } finally {await db.close();}
});

test("node memory checks distinguish reclaimable macOS pages from exhausted or invalid samples",async()=>{
  const report=(page=16384,free=1024,inactive=15360,file=20000)=>[
    "Mach Virtual Memory Statistics: (page size of "+page+" bytes)",
    "Pages free:                            "+free+".",
    "Pages active:                          10000.",
    "Pages inactive:                        "+inactive+".",
    "Pages speculative:                      4500.",
    "Pages purgeable:                        4000.",
    "File-backed pages:                     "+file+".",
  ].join("\n");
  const total=2**30;
  expect(darwinAvailableMiB(report(),total)).toBe(256);
  expect(darwinAvailableMiB(report(4096),total)).toBe(64);
  expect(darwinAvailableMiB(report(16384,1024,15360,512),total)).toBe(24);
  expect(darwinAvailableMiB(report(16384,0,0,0),total)).toBe(0);
  for(const invalid of ["",report(1),report(16384,-1),report(16384,65535),report(16384,1,2,2**53),
    report().replace("Pages inactive","Pages wired down"),report().replace("20000.","20x.")]) {
    expect(darwinAvailableMiB(invalid,total)).toBeUndefined();
  }
  // Exercise the real system binary with the same restricted PATH as a Bun-only installation.
  if(process.platform==="darwin") expect(await darwinMemorySnapshot()).toBeGreaterThanOrEqual(0);
});

test("node memory checks enforce both the live estimate and the configured limit before starting",async()=>{
  for(const phase of ["offer","preparation","budget","cancel"]) {
    const db=openDb(),clock=new FakeClock(),cap={...localCapacity(),memoryMiB:512},events:string[]=[];
    try {
      const ledger=new ExecutionLedger({db,clock,localCapacity:cap});
      await ledger.start();
      await ledger.submit(task(phase,{memoryMiB:256}));
      await ledger.dispatch();
      const allocation=(await ledger.task(phase))!;
      let probes=0;
      const worker=new ExecutionWorker(".",{
        update:async(event,authority,detail)=>{
          events.push(event);
          if(event==="accept"&&phase==="budget") cap.memoryMiB=255;
          if(event==="accept"||event==="reject") return ledger.transition(authority,event,detail as string);
          throw new Error("unexpected "+event);
        },
        input:async()=>{throw new Error("unexpected input");},
        output:async()=>{throw new Error("unexpected output");},
        checkpoint:async()=>{throw new Error("unexpected checkpoint");},
      },()=>cap,async required=>{
        expect(required).toBe(256);
        probes++;
        return phase==="offer"||(phase==="preparation"&&probes===2)?255:256;
      });
      const work=worker.offer(allocation);
      if(phase==="cancel") {
        await worker.close();
        await expect(work).rejects.toHaveProperty("name","AbortError");
        expect(events).toEqual([]);
        continue;
      }
      if(phase==="offer") await work;
      else await expect(work).rejects.toHaveProperty("code","EXECUTION_CAPACITY_CHANGED");
      expect(probes).toBe(phase==="offer"?1:2);
      expect(events).toEqual(phase==="offer"?["reject"]:["accept","reject"]);
      expect(await ledger.task(phase)).toMatchObject({state:"queued",reason:"capacity_declined",attempt:1});
    } finally {await db.close();}
  }
});

test("the node rechecks assigned devices between acceptance and actual start",async()=>{
  const db=openDb(),clock=new FakeClock(),cap=gpuCapacity(),events:string[]=[];
  try {
    const ledger=new ExecutionLedger({db,clock,localCapacity:cap});
    await ledger.start();
    await ledger.submit(task("changed",{platform:cap.platform,arch:cap.arch,gpu:{count:1,backend:"cuda",minimumMemoryMiB:1024}}));
    await ledger.dispatch();
    const worker=new ExecutionWorker(".",{
      update:async(event,authority,detail)=>{
        events.push(event);
        if(event==="accept") cap.gpus[0].id="replacement";
        if(event==="accept"||event==="reject")return ledger.transition(authority,event,detail as string);
        throw new Error("unexpected event");
      },
      input:async()=>{throw new Error("unexpected input");},
      output:async()=>{throw new Error("unexpected output");},
      checkpoint:async()=>{throw new Error("unexpected checkpoint");},
    },()=>cap);
    await expect(worker.offer((await ledger.task("changed"))!)).rejects.toHaveProperty("code","EXECUTION_CAPACITY_CHANGED");
    expect(events).toEqual(["accept","reject"]);
    await ledger.dispatch();
    expect(await ledger.task("changed")).toMatchObject({state:"queued",reason:"capacity_declined",attempt:1});
    clock.advance(16);
    await ledger.dispatch();
    expect(await ledger.task("changed")).toMatchObject({state:"allocated",attempt:2});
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

test("stale heartbeats cannot extend an allocation and a live worker adopts its sealed progress",async()=>{
  const db=openDb(),clock=new FakeClock();
  try {
    const ledger=new ExecutionLedger({db,clock});
    await ledger.start();
    const {privateKey,publicKey}=keys();
    const {invitation}=await ledger.invite();
    const {hostId}=await ledger.enroll({...signed({invitation,publicKey,name:"stale"},privateKey),capability:localCapacity()});
    await ledger.hostAction(hostId,"approve");
    const {owner}=await ledger.connect(signed({hostId,nodeId:"first",protocol:executionProtocol,version:executionVersion,
      challenge:(await ledger.challenge(hostId)).challenge,capability:localCapacity()},privateKey));
    await ledger.activate(owner);
    await ledger.hostAction("local","drain");
    await ledger.submit(task("resume-verified"));
    const old=await enter(ledger,"resume-verified");
    const prior=(await ledger.seal(old,1)).checkpoint!;
    expect(old.hostId).toBe(hostId);
    clock.advance(46);
    await expect(ledger.transition(old,"renew")).rejects.toHaveProperty("code","EXECUTION_FENCED");
    await expect(ledger.heartbeat(owner)).rejects.toHaveProperty("code","EXECUTION_FENCED");
    await expect(ledger.inspect(old)).rejects.toHaveProperty("code","EXECUTION_FENCED");
    await ledger.hostAction("local","resume");
    await ledger.recover();
    expect((await ledger.task(old.taskId))?.state).toBe("running");
    clock.advance(15);
    await ledger.recover();
    await ledger.dispatch();
    const fresh=(await ledger.task(old.taskId))!.authority!;
    expect(fresh).toMatchObject({hostId:"local",attempt:2});
    expect(fresh.fencingToken).toBeGreaterThan(old.fencingToken);
    await ledger.transition(fresh,"accept");
    expect((await ledger.adopt(fresh)).checkpoint).toMatchObject({id:prior.id,completed:1,adoptedBy:fresh.allocationId});
    await expect(ledger.transition(old,"commit")).rejects.toHaveProperty("code","EXECUTION_FENCED");
  } finally {await db.close();}
});

test("local startup and host resume wake queued checks without an unrelated request",{timeout:20_000},async()=>{
  const db=openDb(),root=await mkdtemp(join(tmpdir(),"mao-resume-check-")),blob=new LocalBlobProvider(join(root,"blob"));
  const plane=new ExecutionPlane({db,blob,root});
  try {
    const previous=new ExecutionLedger({db});
    await previous.start();
    for(const input of ["first","second"]) await blob.put(canonicalBytes(input));
    await previous.submit(task("restart"));
    const old=await enter(previous,"restart");
    await previous.seal(old,1);
    const finished=async(id:string)=>{
      for(let i=0;i<200;i++) {
        const item=await plane.ledger.task(id);
        if(item?.state==="completed")return item;
        await new Promise(resolve=>setTimeout(resolve,20));
      }
    };
    await plane.start();
    expect(await finished("restart")).toMatchObject({attempt:2,state:"completed",authority:{nodeGeneration:2}});
    await expect(previous.transition(old,"renew")).rejects.toHaveProperty("code","EXECUTION_FENCED");
    await plane.ledger.hostAction("local","drain");
    await plane.ledger.submit(task("wake"));
    await plane.tick();
    expect((await plane.ledger.task("wake"))?.state).toBe("queued");
    const response=await plane.admin(new Request("http://localhost/api/v1/hosts/local/resume",{
      method:"POST",headers:{"content-type":"application/json"},body:"{}"}));
    expect(response?.status).toBe(200);
    expect(await finished("wake")).toMatchObject({attempt:1,state:"completed"});
  } finally {await plane.close();await db.close();await rm(root,{recursive:true,force:true,maxRetries:3});}
});

test("historical backups retire queued and active executions only after a fresh administrator review",{timeout:60_000},async()=>{
  const root=await mkdtemp(join(tmpdir(),"mao-historical-execution-"));
  const source=join(root,"source"),backup=join(root,"backup"),restored=join(root,"restored");
  const path=join(source,"factory.db"),store=new SqliteStore(path,path),db=managementDatabase(store);
  const blob=new LocalBlobProvider(join(source,"cas"));
  const commands=new CommandLedger(db);
  try {
    await commands.open();
    const original=new ExecutionLedger({db,authorityEpoch:tx=>commands.authority(tx)});
    await original.start();
    for(const input of ["first","second"])await blob.put(canonicalBytes(input));
    await original.submit(task("inflight"));
    const previous=await enter(original,"inflight");
    await original.submit(task("unassigned"));
    await createBackup({root:source},backup);
    await restoreBackup(backup,restored);
    const restoredDb=AsyncProviderStateDatabase.from(new BunSqliteStateProvider({dsn:"sqlite://"+join(restored,"factory.db")}));
    const restoredBlob=new LocalBlobProvider(join(restored,"cas"));
    const frozen=new CommandLedger(restoredDb);
    const current=new CommandLedger(restoredDb);
    const plane=new ExecutionPlane({db:restoredDb,root:restored,blob:restoredBlob,commands:current,authorityEpoch:tx=>current.authority(tx)});
    try {
      const before=await frozen.status();
      expect(before.phase).toBe("frozen");
      await frozen.activateNewAuthority(before.epoch,{oldWriterIsolated:true,continuityVerified:true});
      await current.open();
      await plane.start();
      await plane.tick();
      const api=async(path:string,body?:object)=>(await plane.admin(new Request("http://localhost/api/v1/allocations"+path,body?
        {method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)}:{})))!;
      const rows=await (await api("?state=result_unknown")).json();
      expect(rows.items).toHaveLength(2);
      await expect(plane.ledger.transition(previous,"renew")).rejects.toHaveProperty("code","EXECUTION_FENCED");
      const history=()=>restoredDb.query("SELECT body FROM execution_allocations WHERE allocation_id=?").get(previous.allocationId);
      const prior=await history();
      const decisions=[];
      for(const row of rows.items) {
        const taskId=row.spec.taskId,route="/"+taskId+"/reconcile";
        expect(row.reason).toBe("restore-review");
        expect(row.reviewId).toMatch(/^sha256:/);
        expect((await api("/"+taskId+"/resume",{})).status).toBe(409);
        const decision={requestId:"confirm",reviewId:row.reviewId,stopped:true,outcome:taskId==="inflight"?"applied":"not_applied",
          evidence:{reference:"review-1",conclusion:"The old runtime is stopped and its receipt was checked."}};
        expect((await api(route,{...decision,stopped:false})).status).toBe(409);
        expect((await api(route,{...decision,evidence:{}})).status).toBe(409);
        expect((await api(route,{...decision,reviewId:hash("stale")})).status).toBe(409);
        const result=await (await api(route,decision)).json();
        expect(result).toMatchObject({taskId,state:"cancelled",action:taskId==="inflight"?"do_not_replay":"rebuild_required",replay:false});
        expect(await restoredBlob.head(result.evidenceRef.slice(6))).toBeTruthy();
        decisions.push(result);
        expect((await (await api(route,decision)).json()).replay).toBe(true);
        expect((await api(route,{...decision,requestId:"rival"})).status).toBe(409);
        expect((await api("/"+taskId+"/resume",{})).status).toBe(409);
      }
      await plane.tick();
      expect(await history()).toEqual(prior);
      expect(await plane.ledger.tasks("cancelled")).toHaveLength(2);
      const next=join(root,"reviewed");
      await createBackup({root:restored},next);
      expect((await verifyBackup(next)).ok).toBe(true);
      await rm(restoredBlob.blobPath(decisions[0].evidenceRef.slice(6)));
      await expect(createBackup({root:restored},join(root,"missing-proof"))).rejects.toThrow();
    } finally {await plane.close();await restoredDb.close();}
  } finally {await db.close();store.close();await rm(root,{recursive:true,force:true,maxRetries:3});}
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

async function setup(dropResult=false,uploads?:string[],breakAfterStart:boolean|"silent"=false,interruptDownload=false) {
  let silent=false;
  const downloads:string[]=[];
  const db=openDb(),root=await mkdtemp(join(tmpdir(),"mao-execution-")),blob=new LocalBlobProvider(join(root,"cas"));
  const plane=new ExecutionPlane({db,blob,root,mode:"distributed"});
  await plane.start();
  const cert=process.env.MAO_EXECUTION_TEST_CERT,key=process.env.MAO_EXECUTION_TEST_KEY;
  const server=Bun.serve({hostname:"127.0.0.1",port:0,...(cert&&key&&{tls:{cert:Bun.file(cert),key:Bun.file(key)}}),
    websocket:{...viewerWebSocket,maxPayloadLength:256*1024,message(socket,message) {
      if(silent)return;
      if (breakAfterStart&&typeof message==="string"&&JSON.parse(message).type==="task.seal") {
        if(breakAfterStart==="silent"){silent=true;return;}
        breakAfterStart=false;
        socket.close(1012,"interrupted");
        return;
      }
      viewerWebSocket.message(socket,message);
    }},
    async fetch(request,listener) {
      if(new URL(request.url).pathname==="/api/node/v1/socket") return plane.upgrade(request,listener);
      if(new URL(request.url).pathname.startsWith("/api/node/v1/")) {
        if(new URL(request.url).pathname.startsWith("/api/node/v1/objects/")) downloads.push(request.url);
        const response=await plane.node(request);
        if(interruptDownload&&response.ok&&/\/objects\/sha256:[a-f0-9]+\/1$/.test(request.url)) {
          interruptDownload=false;
          return new Response(null,{status:503});
        }
        const part=/^\/api\/node\/v1\/uploads\/(.+)$/.exec(new URL(request.url).pathname);
        if(uploads&&part&&response.ok) {
          uploads.push(part[1]);
          if(part[1]==="0"&&uploads.filter(step=>step==="0").length===1) return new Response(null,{status:503});
        }
        if(dropResult&&new URL(request.url).pathname==="/api/node/v1/result"&&response.ok) return new Response(null,{status:503});
        return response;
      }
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
      TEMP:root,TMP:root,...(cert&&{NODE_EXTRA_CA_CERTS:cert})};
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
  return {db,root,blob,plane,server,admin,addNode,addProcess,close,nodes,downloads};
}

test("host checks use local approved targets and return only validated Git or browser evidence",{timeout:35_000},async()=>{
  const {root,admin,server,nodes,close}=await setup();
  try {
    const folder=join(root,"trusted");
    const oid="f".repeat(40);
    const seen:string[][]=[];
    const node=new ExecutionNode({root:folder,address:server.url.origin,services:{
      git:(data,signal,context)=>executeHostGit(data,signal,context,async args=>{
        seen.push(args);return oid+"\trefs/heads/main\n";
      }),
      browser:async data=>{
        expect(data).toEqual({operation:"browser.check"});
        return {state:"verified"};
      },
    }});
    nodes.push(node);
    const {hostId}=await node.pair((await admin("hosts/invitations",{})).invitation);
    await admin("hosts/"+hostId+"/approve",{});
    const policy={hostId,enabled:true,scope:"biz",account:"git",login:"ssh-agent",branch:"main",url:"ssh://git@forge.invalid/team/repo.git"};
    await Bun.write(join(folder,"git.json"),JSON.stringify({repository:policy}));
    await Bun.write(join(folder,"browser.json"),JSON.stringify({account:{hostId,scope:"biz",accountId:"owner",
      target:"https://example.test/shop",marker:{selector:"#owner",text:"Only owner"}}}));
    const context={root:folder,resourceId:"repository",hostId,scope:"biz"};
    const inspect=(input:unknown)=>executeHostGit(input,new AbortController().signal,context,async()=>{throw Error("must not be called");});
    await expect(inspect({operation:"git.read",url:"https://other.invalid/team/repo"})).rejects.toHaveProperty("code","EXECUTION_INVALID");
    await node.start();
    for(const kind of ["git","browser"]) {
      const resourceId=kind==="git"?"repository":"account";
      const action=kind==="git"?"git.read":"browser.check";
      const host=(await admin("hosts")).items.find((h:{hostId:string})=>h.hostId===hostId);
      const owner=host.capability.ownerResources.find((r:{resourceId:string})=>r.resourceId===resourceId);
      expect(Object.keys(owner).sort()).toEqual(["action","ownerVersion","resourceId","scope"]);
      const bind={hostId,scope:"biz",resourceId,kind,action,expiresAt:Date.now()+60000,ownerVersion:owner.ownerVersion};
      for(const bad of [{ownerVersion:undefined},{ownerVersion:hash("stale")},{scope:"other"},{resourceId:"other"},{action:"other"}])
        await expect(admin("resource-bindings",{...bind,...bad})).rejects.toThrow("HOST_OWNER_REQUIRED");
      const grant=await admin("resource-bindings",bind);
      await expect(admin("resource-bindings",bind)).rejects.toThrow("BINDING_CONFLICT");
      const call=(input:object)=>admin("resource-bindings/"+resourceId+"/check",{scope:"biz",requestId:"check1",expectedVersion:grant.version,...input});
      await expect(call({scope:"other"})).rejects.toThrow();
      await expect(call({expectedVersion:grant.version+1})).rejects.toThrow();
      await expect(call({account:"another"})).rejects.toThrow();
      expect(await call({})).toEqual(kind==="git"?{oid}:{state:"verified"});
      expect(await call({})).toEqual(kind==="git"?{oid}:{state:"verified"});
      await admin("resource-bindings/"+resourceId+"/revoke",{expectedVersion:grant.version});
      await expect(call({})).rejects.toThrow();
    }
    expect(seen).toEqual([["ls-remote","--refs",policy.url,"refs/heads/main"]]);
    await Bun.write(join(folder,"git.json"),JSON.stringify({repository:{...policy,enabled:false}}));
    await expect(inspect({operation:"git.read"})).rejects.toHaveProperty("code","GIT_LOGIN_REQUIRED");
  } finally {await close();}
});

test("a delegated Foreman turn follows its original host and claim through the outbound worker protocol",{timeout:35_000},async()=>{
  const {db,plane,root,admin,server,nodes,close,downloads}=await setup();
  try {
    const store=await AsyncBusinessStore.open(db);
    const sessionId=await createForemanConversation(db,store.timestamp(),"Remote");
    const resourceId="harness:"+sessionId;
    const result:{calls:number;payload?:unknown}={calls:0};
    const node=new ExecutionNode({root:join(root,"trusted"),address:server.url.origin,
      services:{harness:async (payload,_signal,context)=>{
        expect(context.resourceId).toBe(resourceId);
        expect(context.scope).toBe("factory");
        result.payload=payload;
        result.calls++;
        return {text:"accepted"};
      }}});
    nodes.push(node);
    const {hostId}=await node.pair((await admin("hosts/invitations",{})).invitation);
    await admin("hosts/"+hostId+"/approve",{});
    const folder=join(root,"trusted"),profile=join(folder,"harness-profiles","dedicated");
    await mkdir(profile,{recursive:true});
    await writeFile(join(profile,".credentials.json"),"synthetic",{mode:0o600});
    const localPolicy=(enabled:boolean)=>Bun.write(join(folder,"harness.json"),JSON.stringify({[resourceId]:{
      hostId,enabled,scope:"factory",profile:"dedicated",model:"synthetic",runtime:"claude-code"}}));
    await localPolicy(true);
    await node.start();
    const {hasRemoteHarness,remoteHarness}=delegatedHarness(async()=>plane);
    expect(await hasRemoteHarness(sessionId)).toBe(false);
    const host=(await plane.ledger.hosts()).find(h=>h.hostId===hostId)!;
    const [{ownerVersion}]=host.capability.ownerResources!;
    const grant=await admin("resource-bindings",{kind:"harness",resourceId,hostId,scope:"factory",action:"harness.chat",ownerVersion,
      limit:1,expiresAt:Date.now()+300_000});
    const turnId=(await store.enqueueForemanTalk({body:"requested",metadata:{foreman_session_id:sessionId}})).envelope.id;
    const claimToken="private-turn-claim";
    await store.claimForemanMessage(turnId,claimToken);
    const request={turnId,role:"foreman" as const,sessionId,claimToken,runtime:"claude-code",model:"synthetic",prompt:"requested",
      signal:new AbortController().signal};
    expect(await hasRemoteHarness(sessionId)).toBe(true);
    await expect(remoteHarness({...request,claimToken:"stale"})).rejects.toHaveProperty("code","EXECUTION_FENCED");
    expect(await remoteHarness(request)).toEqual({text:"accepted"});
    expect(await remoteHarness(request)).toEqual({text:"accepted"});
    expect(result.calls).toBe(1);
    expect(JSON.stringify(result.payload)).not.toContain(claimToken);
    expect((await plane.ledger.tasks())[0].authority?.hostId).toBe(hostId);
    expect(JSON.stringify(await plane.ledger.tasks())).not.toContain(claimToken);
    await expect(remoteHarness({...request,prompt:"other"})).rejects.toHaveProperty("code","EXECUTION_INTENT_CONFLICT");
    const count=downloads.length;
    await localPolicy(false);
    await store.replyForemanMessage(turnId,"done",{},claimToken,"no_change");
    const next=(await store.enqueueForemanTalk({body:"private",metadata:{foreman_session_id:sessionId}})).envelope.id;
    await store.claimForemanMessage(next,claimToken);
    await expect(remoteHarness({...request,turnId:next,prompt:"private"})).rejects.toHaveProperty("code","HOST_SERVICE_INCOMPLETE");
    expect(downloads.length).toBe(count);
    await admin("resource-bindings/"+encodeURIComponent(resourceId)+"/revoke",{expectedVersion:grant.version});
    expect(await hasRemoteHarness(sessionId)).toBe(true);
    await expect(remoteHarness(request)).rejects.toHaveProperty("code","EXECUTION_FENCED");
    expect(result.calls).toBe(1);
  } finally {await close();}
});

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

test("a connected worker retries missing HTTP blocks and a warm repeat transfers no file content",{timeout:45_000},async()=>{
  const {plane,admin,addNode,downloads,close,blob}=await setup(false,undefined,false,true);
  try {
    const {hostId}=await addNode("downloader");
    const bytes=new Uint8Array(executionChunkSize+13);
    bytes[executionChunkSize]=19;
    const id=await blob.put(bytes);
    const run=async(taskId:string)=>{
      await admin("allocations",{taskId,scope:"studio",releaseId:"r",inputs:[id],requirements:{hostId}});
      for(let i=0;i<250;i++) {
        const current=await plane.ledger.task("verify:"+taskId);
        if(current?.state==="completed"||current?.state==="failed")return current;
        await new Promise(resolve=>setTimeout(resolve,40));
      }
    };
    expect(await run("cold")).toMatchObject({state:"completed",attempt:1,result:hash({verified:[id]})});
    const parts=()=>downloads.filter(url=>/\/\d+$/.test(url)).map(url=>url.split("/").at(-1)).sort();
    expect(parts()).toEqual(["0","1","1"]);
    downloads.length=0;
    expect(await run("warm")).toMatchObject({state:"completed",attempt:1});
    expect(parts()).toEqual([]);
    expect(downloads.length).toBeGreaterThanOrEqual(2);
  } finally {await close();}
});

test("cache leaders reauthorize on delivery and concurrent files share four node slots",async()=>{
  const root=await mkdtemp(join(tmpdir(),"mao-cache-quota-"));
  let release!:()=>void;
  const blocked=new Promise<void>(resolve=>{release=resolve;});
  try {
    const blob=new LocalBlobProvider(join(root,"blob")),objects=new ExecutionObjects(blob,join(root,"source"));
    const cache=new ExecutionCache(join(root,"cache"));
    const ids=await Promise.all(Array.from({length:8},(_,i)=>blob.put(canonicalBytes(i))));
    let active=0,peak=0;
    const jobs=ids.map(id=>cache.obtain(id,async index=>{
      if(index===undefined) return objects.fetch(id);
      peak=Math.max(peak,++active);
      await blocked;
      active--;
      return objects.fetch(id,index);
    }));
    for(let i=0;i<200&&peak<4;i++) await new Promise(resolve=>setTimeout(resolve,5));
    await new Promise(resolve=>setTimeout(resolve,30));
    release();
    await Promise.all(jobs);
    expect(peak).toBe(4);
    for(const id of [ids[0],await blob.put(canonicalBytes("cold"))]) {
      let requests=0;
      await expect(cache.obtain(id,async index=>{
        if(index===undefined&&++requests>1)return new Response(null,{status:403});
        return objects.fetch(id,index);
      })).rejects.toHaveProperty("code","TRANSFER_DENIED");
      expect(requests).toBe(2);
    }
  } finally {release();await rm(root,{recursive:true,force:true,maxRetries:3});}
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
    const hosts=await admin("hosts");
    expect(hosts.remote).toBe(true);
    expect(hosts.items.filter((row:{current:boolean})=>row.current)).toMatchObject([{hostId:plane.ledger.localId}]);
    await admin("resource-bindings",{kind:"service",resourceId:"machine:counter",hostId,scope:"business",action:"machine.call",expiresAt:Date.now()+60000});
    await expect(runtime.execTerminal({project,machine,caller,requestId:"terminal",argv:["bun","--version"]})).rejects.toHaveProperty("code","EXECUTION_BOUND_UNSUPPORTED");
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
    await expect(admin("resource-bindings/machine:counter/revoke",{expectedVersion:99})).rejects.toThrow("BINDING_CONFLICT");
    expect((await admin("resource-bindings/machine:counter/revoke",{expectedVersion:1})).revoked).toBe(true);
    await expect(invoke("call-3")).rejects.toHaveProperty("code","EXECUTION_FENCED");
    expect(await plane.ledger.tasks()).toHaveLength(1);
  } finally {await close();}
});

test("three execution controllers share allocations and fence interrupted checkpoint handoff across authority epochs",{timeout:60_000},async()=>{
  const dsn=process.env.MAO_EXECUTION_TEST_DSN;
  if (dsn&&!/^(postgres|mysql):\/\/[^/]+@127\.0\.0\.1:\d+\/mao_execution_test$/.test(dsn)) throw new Error("Use an isolated loopback test database");
  const memory=dsn?undefined:openDb();
  const stores=Array.from({length:3},()=>memory??AsyncProviderStateDatabase.from(
    dsn!.startsWith("mysql:")?new BunMysqlStateProvider({dsn}):new BunPostgresStateProvider({dsn})));
  const clock=new FakeClock();
  const commands=stores.map(db=>new CommandLedger(db));
  let rejectReceipt=false;
  const create=(i:number,ledger:CommandLedger)=>new ExecutionLedger({db:stores[i],mode:"ha",hostId:"control-"+i,clock,localCapacity:gpuCapacity(),
    authorityEpoch:tx=>ledger.authority(tx), recordReceipt:async(db,record)=>{
      await db.query("INSERT INTO receipt_test(id) VALUES(?)").run(record.spec.taskId);
      if (rejectReceipt) throw new Error("simulated receipt failure");
    }});
  try {
    const controllers=commands.map((item,i)=>create(i,item));
    for(const [i,command] of commands.entries()) {await command.open();await controllers[i].start();}
    const [first,second,third]=controllers;
    let decisions=0;
    const responses=await Promise.all(Array.from({length:1000},(_,index)=>commands[index%3].run({
      requestId:"request-"+index,actor:"session-"+(index%100),scope:"factory",operation:"allocate",
      input:{releaseId:"release-1"},intentId:"task-handoff",
    },async context=>{
      decisions++;
      const result=await context.effect({kind:"delivery",target:"order-1",payload:{id:"task-handoff"}});
      return {result};
    })));
    expect(decisions).toBe(1);
    expect(responses.filter(r=>!r.replay)).toHaveLength(1);
    expect(new Set(responses.map(r=>r.result)).size).toBe(1);
    expect(await stores[0].query("SELECT effect_id FROM management_effects").all()).toHaveLength(1);
    await stores[0].exec("CREATE TABLE receipt_test(id VARCHAR(192) PRIMARY KEY)");
    const spec=task("handoff",{gpu:{count:1,minimumMemoryMiB:1}});
    await Promise.all(controllers.map(controller=>controller.submit(spec)));
    await Promise.all(controllers.map(controller=>controller.dispatch()));
    expect(await first.tasks("allocated")).toHaveLength(1);
    const initial=(await third.task(spec.taskId))!.authority!;
    expect(initial.attempt).toBe(1);
    await first.transition(initial,"accept");
    await second.transition(initial,"start");
    await third.seal(initial,1);
    clock.advance(61);
    await second.heartbeat(second.localOwner);
    await third.heartbeat(third.localOwner);
    await second.recover();
    await second.dispatch();
    const replacement=(await third.task(spec.taskId))!.authority!;
    expect(replacement.hostId).not.toBe(initial.hostId);
    expect(replacement.fencingToken).toBeGreaterThan(initial.fencingToken);
    await expect(first.transition(initial,"renew")).rejects.toHaveProperty("code","EXECUTION_FENCED");
    await second.transition(replacement,"accept");
    await second.adopt(replacement);
    await second.transition(replacement,"start");
    const epoch=(await commands[2].status()).epoch;
    await commands[2].freeze(epoch);
    await expect(first.transition(replacement,"commit")).rejects.toHaveProperty("code","MANAGEMENT_FENCED");
    await commands[2].activateNewAuthority(epoch,{continuityVerified:true,oldWriterIsolated:true});
    const reboot=new CommandLedger(stores[2]);
    await reboot.open();
    const fresh=create(2,reboot);
    await fresh.start();
    await fresh.recover();
    expect((await fresh.hosts()).filter(item=>item.state==="ready").map(item=>item.hostId)).toEqual(["control-2"]);
    await expect(second.dispatch()).rejects.toHaveProperty("code","MANAGEMENT_FENCED");
    await fresh.dispatch();
    const final=(await fresh.task(spec.taskId))!.authority!;
    expect(final.authorityEpoch).not.toBe(epoch);
    expect(final.fencingToken).toBeGreaterThan(replacement.fencingToken);
    await expect(fresh.transition(replacement,"complete",hash("receipt"))).rejects.toHaveProperty("code","EXECUTION_FENCED");
    await fresh.transition(final,"accept");
    expect((await fresh.adopt(final)).checkpoint?.completed).toBe(1);
    await fresh.transition(final,"start");
    await fresh.transition(final,"commit");
    await fresh.transition(final,"stage",hash("receipt"));
    rejectReceipt=true;
    await expect(fresh.transition(final,"complete",hash("receipt"))).rejects.toThrow("simulated receipt failure");
    expect((await fresh.task(spec.taskId))!.state).toBe("committing");
    expect(await stores[2].query("SELECT * FROM receipt_test").all()).toHaveLength(0);
    rejectReceipt=false;
    await fresh.transition(final,"complete",hash("receipt"));
    await fresh.transition(final,"complete",hash("receipt"));
    expect(await stores[2].query("SELECT * FROM receipt_test").all()).toHaveLength(1);
  } finally {for(const db of new Set(stores)) await db.close();}
});

test("cancellation reserves exclusive slots until the assigned worker acknowledges shutdown",async()=>{
  const db=openDb();
  try {
    const ledger=new ExecutionLedger({db,localCapacity:gpuCapacity()});
    await ledger.start();
    const gpu={count:1,minimumMemoryMiB:1000};
    await ledger.submit(task("first",{gpu}));
    const first=await enter(ledger,"first");
    expect((await ledger.control("first","cancel")).state).toBe("cancelling");
    await expect(ledger.transition(first,"commit")).rejects.toHaveProperty("code","EXECUTION_FENCED");
    await ledger.submit(task("other",{gpu}));
    await ledger.dispatch();
    expect((await ledger.task("other"))?.state).toBe("queued");
    expect((await ledger.stopped(first)).state).toBe("cancelled");
    const other=await enter(ledger,"other");
    expect(other.fencingToken).toBeGreaterThan(first.fencingToken);
    await expect(ledger.stopped({...other,allocationId:first.allocationId})).rejects.toHaveProperty("code","EXECUTION_FENCED");
  } finally {await db.close();}
});

test("a restarted worker cannot acknowledge cancellation until the allocated process has stopped",{timeout:15_000},async()=>{
  const root=await mkdtemp(join(tmpdir(),"mao-worker-stop-"));
  const db=openDb();
  let child:ReturnType<typeof startOwnedLocal>|undefined;
  try {
    const cap={...localCapacity(),cpu:1};
    const ledger=new ExecutionLedger({db,localCapacity:cap});
    await ledger.start();
    await ledger.submit({...task("old",{cpu:1}),operation:{kind:"machine",entrypoint:"job.ts"},recoveryClass:"host_bound"});
    const owner=await enter(ledger,"old");
    const work=join(root,"machine-"+hash(owner.allocationId).slice(7));
    await mkdir(work);
    child=startOwnedLocal({directory:join(work,"supervisor"),generation:hash(owner),cwd:root,env:{},
      command:[process.execPath,"--no-env-file","-e","await Bun.sleep(10000)"]});
    await child.ready();
    await ledger.transition(owner,"failed","stop_unconfirmed");
    const worker=new ExecutionWorker(root,{
      update:(event,authority)=>{expect(event).toBe("stopped");return ledger.stopped(authority);},
      input:async()=>{throw Error("unexpected input");},output:async()=>{throw Error("unexpected output");},
      checkpoint:async()=>{throw Error("unexpected checkpoint");},
    },()=>cap);
    await expect(worker.cancel(owner)).rejects.toHaveProperty("code","INSTANCE_UNCONFIRMED");
    await ledger.submit(task("new",{cpu:1}));
    await ledger.dispatch();
    expect(await ledger.task("old")).toMatchObject({state:"result_unknown",reason:"stop_unconfirmed",hold:true});
    expect((await ledger.task("new"))?.state).toBe("queued");
    child.stop();
    await child.wait();
    await expect(worker.cancel({...owner,fencingToken:owner.fencingToken+1})).rejects.toHaveProperty("code","INSTANCE_UNCONFIRMED");
    await worker.cancel(owner);
    await ledger.dispatch();
    expect((await ledger.task("old"))?.state).toBe("result_unknown");
    expect((await ledger.task("new"))?.state).toBe("allocated");
  } finally {
    child?.stop();
    await child?.wait();
    await db.close();
    await rm(root,{recursive:true,force:true,maxRetries:4});
  }
});

test("a witnessed Machine exit fails once while loss of the running worker requires reconciliation",{timeout:60_000},async()=>{
  const {plane,addNode,nodes,close,blob}=await setup();
  try {
    const {hostId}=await addNode("external-runner");
    const sourceRef="cas://"+await blob.put(await createZip(new Map([["entry.ts",new TextEncoder().encode(
      "export default async ({input})=>{ if (input.fail) throw Error('failure'); await Bun.sleep(20000); return {output:42,state:null}; };")]])));
    const run=(fail:boolean)=>plane.runMachine({sourceRef,callId:fail?"failed":"disconnected",releaseId:"release",hostId,
      entrypoint:"entry.ts",request:{caller:{businessSystemId:"business"},input:{fail},state:null}});
    await expect(run(true)).rejects.toHaveProperty("code","AUTHORED_MACHINE_FAILED");
    expect((await plane.ledger.task("machine:failed"))?.reason).toBe("exit_1");
    const failure=run(false).catch(error=>error.code);
    for(let n=0;n<200;n++) {
      if ((await plane.ledger.task("machine:disconnected"))?.state==="running") break;
      await new Promise(resolve=>setTimeout(resolve,50));
    }
    expect((await plane.ledger.task("machine:disconnected"))?.state).toBe("running");
    await nodes[0].close();
    expect(await failure).toBe("AUTHORED_MACHINE_OUTCOME_UNKNOWN");
    expect((await plane.ledger.task("machine:disconnected"))?.state).toBe("result_unknown");
    await expect(plane.ledger.control("machine:disconnected","resume")).rejects.toHaveProperty("code","EXECUTION_STATE_INVALID");
    expect((await plane.ledger.task("machine:disconnected"))?.attempt).toBe(1);
  } finally {await close();}
});

test("node update verifies a Bun bundle, requires drain and preserves its rollback target",{timeout:60_000},async()=>{
  const {root,server,admin,plane,close}=await setup();
  try {
    const address=server.url.origin;
    const directory=join(root,"worker");
    const node=new ExecutionNode({root:directory,address,name:"upgrade"});
    const {hostId}=await node.pair((await admin("hosts/invitations",{})).invitation);
    await admin("hosts/"+hostId+"/approve",{});
    const owner=await node.start();
    const tool=join(import.meta.dir,"../../tools/execution-node.ts");
    const candidate=join(root,"candidate.js");
    const builder=Bun.spawn([process.execPath,"build",tool,"--target","bun","--outfile",candidate],{stdin:"ignore",stdout:"ignore",stderr:"inherit"});
    expect(await builder.exited).toBe(0);
    const id=await digestFile(candidate);
    const invoke=async (...args:string[])=>{
      const env={MAO_NODE_ROOT:directory,NODE_EXTRA_CA_CERTS:process.env.MAO_EXECUTION_TEST_CERT,
        PATH:process.env.PATH,SystemRoot:process.env.SystemRoot,TEMP:root,TMP:root};
      const child=Bun.spawn([process.execPath,"--no-env-file",tool,args[0],address,...args.slice(1)],{
        env,stdin:"ignore",stdout:"pipe",stderr:"ignore",timeout:30_000,
      });
      const output=await new Response(child.stdout).text();
      return await child.exited===0?JSON.parse(output):null;
    };
    expect(await invoke("activate",candidate,hash("wrong"))).toBeNull();
    expect(await invoke("activate",candidate,id)).toBeNull();
    expect((await plane.ledger.hosts()).find(h=>h.hostId===hostId)?.nodeGeneration).toBe(owner.nodeGeneration);
    await admin("hosts/"+hostId+"/drain",{});
    await node.close();
    const activated=await invoke("activate",candidate,id);
    expect(activated).toMatchObject({hostId,active:id,previous:"builtin"});
    expect((await plane.ledger.hosts()).find(h=>h.hostId===hostId)?.state).toBe("draining");
    expect(await invoke("rollback")).toMatchObject({hostId,active:"builtin",previous:id});
    const replacement=new ExecutionNode({root:directory,address});
    try {
      const newer=await replacement.start();
      expect(newer.nodeGeneration).toBeGreaterThan(owner.nodeGeneration);
      await admin("hosts/"+hostId+"/resume",{});
      await expect(plane.ledger.heartbeat(owner)).rejects.toHaveProperty("code","EXECUTION_FENCED");
      expect((await plane.ledger.hosts()).find(h=>h.hostId===hostId)?.state).toBe("ready");
    } finally {await replacement.close();}
  } finally {await close();}
});

test("cache hits reauthorize every consumer and eviction retains active input leases",async()=>{
  const root=await mkdtemp(join(tmpdir(),"mao-cache-limits-"));
  try {
    const blob=new LocalBlobProvider(join(root,"blob"));
    const objects=new ExecutionObjects(blob,join(root,"source"));
    const cache=new ExecutionCache(join(root,"cache"),3);
    const first=await blob.put(new Uint8Array([1,2,3]));
    const second=await blob.put(new Uint8Array([4,5,6]));
    const acquire=(id:string)=>cache.obtain(id,index=>objects.fetch(id,index));
    const releaseA=cache.retain([first]),releaseB=cache.retain([second]);
    const inFlight=acquire(first);
    await expect(cache.obtain(first,async()=>new Response(null,{status:401}))).rejects.toHaveProperty("code","TRANSFER_DENIED");
    const path=await inFlight;
    await acquire(second);
    await releaseB();
    expect(cache.cached()).toEqual([first]);
    expect(await digestFile(path)).toBe(first);
    await releaseA();
    await acquire(second);
    await acquire(first);
    await cache.retain([])();
    expect(cache.cached()).toEqual([first]);
  } finally {await rm(root,{recursive:true,force:true,maxRetries:3});}
});

test("an explicitly approved Machine hands sealed work to a second worker when the first drains",{timeout:45_000},async()=>{
  const {plane,admin,addNode,close,blob,db}=await setup();
  try {
    const primary=await addNode("primary"),replacement=await addNode("replacement");
    const sourceRef="cas://"+await blob.put(await createZip(new Map([["job.ts",new TextEncoder().encode([
      "export default async ({input,resume})=>{",
      " if(!resume){await Bun.sleep(1200);return {checkpoint:{step:1,state:{sum:input.first}}};}",
      " return {output:resume.state.sum+input.second,state:resume.step};",
      "};",
    ].join("\n"))]])));
    const pure={mode:"pure",sourceDigest:sourceRef.slice(6),entrypoint:"job.ts"};
    const grant={kind:"service",scope:"business",action:"machine.call",expiresAt:Date.now()+120_000};
    const {resourceId,version}=await admin("resource-bindings",{...grant,hostId:replacement.hostId,
      resourceId:"machine-replica:second",replica:{machineId:"sum",...pure}});
    await admin("resource-bindings",{...grant,hostId:primary.hostId,resourceId:"machine:sum",
      checkpoint:{...pure,format:"mao.machine/1"},portability:{...pure,replicas:[{resourceId,version}]}});
    const input={sourceRef,machineId:"sum",callId:"sum",releaseId:"v1",entrypoint:"job.ts",
      requirements:{memoryMiB:64},
      request:{state:null,caller:{businessSystemId:"business"},input:{first:17,second:9}}};
    await expect(plane.runMachine({...input,machineId:"undelegated",hostId:primary.hostId,callId:"without-grant"}))
      .rejects.toHaveProperty("code","EXECUTION_FENCED");
    expect(await plane.ledger.task("machine:without-grant")).toBeUndefined();
    const result=plane.runMachine(input);
    void result.catch(()=>undefined);
    for(let i=0;i<250&&(await plane.ledger.task("machine:sum"))?.state!=="running";i++) await new Promise(resolve=>setTimeout(resolve,40));
    const first=(await plane.ledger.task("machine:sum"))!;
    expect(first).toMatchObject({state:"running",attempt:1,authority:{hostId:primary.hostId}});
    await admin("hosts/"+primary.hostId+"/drain",{});
    expect(await result).toEqual({output:26,state:1,products:[]});
    const last=(await plane.ledger.task("machine:sum"))!;
    expect(last).toMatchObject({state:"completed",attempt:2,authority:{hostId:replacement.hostId,
      grants:{"machine:sum":1,[resourceId]:version}},spec:{recoveryClass:"checkpointable"},
      checkpoint:{sourceAllocationId:first.authority!.allocationId,adoptedBy:last.authority!.allocationId}});
    expect(last.authority!.fencingToken).toBeGreaterThan(first.authority!.fencingToken);
    expect(await db.query("SELECT task_id FROM execution_allocations WHERE task_id=?").all(first.spec.taskId)).toHaveLength(2);
    await expect(plane.ledger.transition(first.authority!,"commit")).rejects.toHaveProperty("code","EXECUTION_FENCED");
    await expect(plane.runMachine({...input,hostId:primary.hostId,callId:"pinned"})).rejects.toHaveProperty("code","EXECUTION_WAITING");
    await expect(plane.runMachine({...input,callId:"external",effects:["read"]})).rejects.toHaveProperty("code","EXECUTION_FENCED");
    await expect(plane.runMachine({...input,callId:"account",requirements:{bindings:["login"]}})).rejects.toHaveProperty("code","EXECUTION_FENCED");
    await expect(plane.runMachine({...input,callId:"other",entrypoint:"other.ts"})).rejects.toHaveProperty("code","EXECUTION_FENCED");
  } finally {await close();}
});

test("a pure Machine changes hosts before start and retries a lost run only after explicit evidence",{timeout:45_000},async()=>{
  const {plane,admin,addNode,nodes,close,blob}=await setup();
  try {
    const origin=await addNode("origin"),peer=await addNode("peer");
    const sourceRef="cas://"+await blob.put(await createZip(new Map([["job.ts",new TextEncoder().encode(
      "export default async ({input})=>{await Bun.sleep(1200);return {output:input*3}};")]])));
    const pure={mode:"pure",sourceDigest:sourceRef.slice(6),entrypoint:"job.ts"};
    const grant={kind:"service",scope:"business",action:"machine.call",expiresAt:Date.now()+120_000};
    const replica={...grant,hostId:peer.hostId,resourceId:"machine-replica:peer",replica:{machineId:"product",...pure}};
    const {resourceId,version}=await admin("resource-bindings",replica);
    const service={...grant,hostId:origin.hostId,resourceId:"machine:product",
      portability:{...pure,replicas:[{resourceId,version}]}};
    await expect(admin("resource-bindings",{...service,scope:"unrelated"})).rejects.toThrow("BINDING_CONFLICT");
    await expect(admin("resource-bindings",{...service,reservation:{hostId:origin.hostId}})).rejects.toThrow("BINDING_CONFLICT");
    await expect(admin("resource-bindings",{...service,portability:{...pure,replicas:[{resourceId,version:9}]}})).rejects.toThrow("BINDING_CONFLICT");
    await expect(admin("resource-bindings",{...service,resourceId:"machine:other"})).rejects.toThrow("BINDING_CONFLICT");
    await admin("resource-bindings",service);
    const input={sourceRef,machineId:"product",callId:"three",releaseId:"v1",entrypoint:"job.ts",
      request:{state:null,caller:{businessSystemId:"business"},input:3}};
    const taskId="machine:three";
    const result=plane.runMachine(input);
    void result.catch(()=>undefined);
    for(let i=0;i<250&&(await plane.ledger.task(taskId))?.state!=="running";i++) await new Promise(resolve=>setTimeout(resolve,40));
    const first=(await plane.ledger.task(taskId))!;
    expect(first).toMatchObject({state:"running",authority:{hostId:origin.hostId},spec:{recoveryClass:"migratable"}});
    await nodes[0].close();
    for(let i=0;i<250&&(await plane.ledger.task(taskId))?.state!=="result_unknown";i++) await new Promise(resolve=>setTimeout(resolve,40));
    await plane.tick();
    expect(await plane.ledger.task(taskId)).toMatchObject({state:"result_unknown",hold:true,attempt:1});
    const allocationId=first.authority!.allocationId;
    const proof={allocationId,outcome:"not_applied",evidenceRef:"cas://"+await blob.put(canonicalBytes({allocationId,effects:"none"}))};
    const path="allocations/"+taskId;
    await expect(admin(path+"/reconcile",proof)).rejects.toThrow("EXECUTION_FENCED");
    await admin(path+"/release",{allocationId,outcome:"stopped",evidenceRef:"cas://"+await blob.put(canonicalBytes({allocationId,stopped:true}))});
    await plane.tick();
    expect((await plane.ledger.task(taskId))?.state).toBe("result_unknown");
    await admin(path+"/reconcile",proof);
    expect(await result).toEqual({output:9,state:null,products:[]});
    expect(await plane.ledger.task(taskId)).toMatchObject({state:"completed",attempt:2,authority:{hostId:peer.hostId},
      reconciliation:{allocationId,evidenceRef:proof.evidenceRef}});
    await expect(admin(path+"/reconcile",proof)).rejects.toThrow("EXECUTION_FENCED");
    const next=await plane.runMachine({...input,callId:"direct"});
    expect(next.output).toBe(9);
    expect(await plane.ledger.task("machine:direct")).toMatchObject({authority:{hostId:peer.hostId},attempt:1});
  } finally {await close();}
});

test("portable Machine permits fence stale replicas, enforce a global limit and retain prepared takeover rights",async()=>{
  const db=openDb(),clock=new FakeClock();
  const local=new ExecutionLedger({db,clock,hostId:"one",mode:"ha"});
  const peer=new ExecutionLedger({db,clock,hostId:"two",mode:"ha"});
  try {
    await local.start();await peer.start();
    const pure={mode:"pure",sourceDigest:hash("first"),entrypoint:"job.ts"};
    const common={kind:"service",scope:"project-1",action:"machine.call",expiresAt:clock.now().getTime()+250_000};
    const remote={...common,hostId:"two",resourceId:"machine-replica:two",replica:{...pure,machineId:"report"}};
    const {resourceId,version}=await local.bind(remote);
    const grant={...common,hostId:"one",resourceId:"machine:report",portability:{...pure,replicas:[{resourceId,version}]}};
    const service=await local.bind(grant);
    const portable=(id:string):ExecutionSpec=>({...task(id),machineId:"report",action:"machine.call",serviceGrantVersion:service.version,
      operation:{kind:"machine",entrypoint:pure.entrypoint},recoveryClass:"migratable",
      requirements:requirements({bindings:[service.resourceId]},"machine"),placement:{primary:"one",...service.portability!}});
    await local.submit(portable("first"));
    await local.dispatch();
    const old=(await local.task("first"))!.authority!;
    expect(old.hostId).toBe("one");
    await local.transition(old,"accept");
    await local.submit(portable("next"));
    await local.dispatch();
    expect((await local.task("next"))?.state).toBe("queued");
    await local.hostAction("one","drain");
    clock.advance(61);
    await peer.heartbeat(peer.localOwner);
    await peer.recover();
    await peer.dispatch();
    const current=(await local.task("first"))!.authority!;
    expect(current).toMatchObject({hostId:"two",attempt:2});
    expect(current.fencingToken).toBeGreaterThan(old.fencingToken);
    await expect(local.transition(old,"start")).rejects.toHaveProperty("code","EXECUTION_FENCED");
    await peer.transition(current,"accept");
    await peer.transition(current,"start");
    await expect(local.bind({...grant,expectedVersion:1})).rejects.toHaveProperty("code","BINDING_BUSY");
    await expect(local.bind({...remote,expectedVersion:1})).rejects.toHaveProperty("code","BINDING_BUSY");
    await local.revoke(resourceId,1);
    expect(await local.task("first")).toMatchObject({state:"result_unknown",hold:true});
    await expect(peer.transition(current,"commit")).rejects.toHaveProperty("code","EXECUTION_FENCED");
    await peer.stopped(current);
    await local.bind({...remote,expectedVersion:2});
    await peer.dispatch();
    expect((await local.task("next"))?.state).toBe("queued");
    const fresh=await local.bind({...grant,expectedVersion:1,portability:{...pure,replicas:[{resourceId,version:3}]}});
    await local.dispatch();
    expect((await local.task("next"))?.state).toBe("host_bound");
    const approved={...portable("fresh"),serviceGrantVersion:fresh.version,placement:{primary:"one",...fresh.portability!}};
    await local.submit(approved);
    const owner=await enter(peer,"fresh");
    expect(owner.hostId).toBe("two");
    await local.revoke(service.resourceId,2);
    await expect(peer.transition(owner,"commit")).rejects.toHaveProperty("code","EXECUTION_FENCED");
    expect(await local.task("fresh")).toMatchObject({state:"result_unknown",hold:true});
  }finally{await db.close();}
});

test("a Bun Machine resumes its sealed application state after worker loss only with explicit reconciliation",{timeout:60_000},async()=>{
  const {plane,admin,root,server,nodes,addNode,close,blob}=await setup();
  const taskId="machine:resume";
  const wait=async(state:string,attempt:number)=>{
    for(let i=0;i<500;i++){
      const item=await plane.ledger.task(taskId);
      if (item?.state===state&&item.attempt===attempt) return item;
      await new Promise(resolve=>setTimeout(resolve,40));
    }
    throw Error("Expected "+state+" at "+attempt+" but saw "+JSON.stringify(await plane.ledger.task(taskId)));
  };
  try {
    const {hostId}=await addNode("resumable");
    const sourceRef="cas://"+await blob.put(await createZip(new Map([["job.ts",new TextEncoder().encode([
      "export default async ({input,resume})=>{",
      "  if(!resume) {await Bun.sleep(600); return {checkpoint:{step:1,state:{sum:input.first}}};}",
      "  await Bun.sleep(1100);",
      "  return {output:resume.state.sum+input.second,state:resume.step};",
      "};",
    ].join("\n"))]])));
    await admin("resource-bindings",{kind:"service",hostId,resourceId:"machine:worker",scope:"business",action:"machine.call",
      expiresAt:Date.now()+120000,checkpoint:{mode:"pure",format:"mao.machine/1",sourceDigest:sourceRef.slice(6),entrypoint:"job.ts"}});
    const result=plane.runMachine({sourceRef,machineId:"worker",releaseId:"release-1",callId:"resume",entrypoint:"job.ts",
      request:{state:null,caller:{businessSystemId:"business"},input:{first:7,second:8}}});
    void result.catch(()=>undefined);
    await wait("running",1);
    await admin("allocations/"+taskId+"/pause",{});
    const sealed=await wait("paused",1);
    expect(sealed.checkpoint).toMatchObject({status:"sealed",format:"mao.machine/1",releaseId:"release-1",completed:1,inputs:sealed.spec.inputs});
    expect(JSON.parse(new TextDecoder().decode(await blob.get(sealed.checkpoint!.stateDigest!)))).toEqual({step:1,state:{sum:7}});
    await admin("allocations/"+taskId+"/resume",{});
    const interrupted=await wait("running",2);
    expect(interrupted.checkpoint?.adoptedBy).toBe(interrupted.authority!.allocationId);
    await nodes[0].close();
    await wait("result_unknown",2);
    const recovered=new ExecutionNode({root:join(root,"resumable"),address:server.url.origin});
    nodes.push(recovered);
    await recovered.start();
    await plane.tick();
    expect((await plane.ledger.task(taskId))?.state).toBe("result_unknown");
    await expect(plane.ledger.control(taskId,"resume")).rejects.toHaveProperty("code","EXECUTION_STATE_INVALID");
    const proof="cas://"+await blob.put(canonicalBytes({scope:"test",stopped:true,effect:"none"}));
    const request={outcome:"not_applied",allocationId:interrupted.authority!.allocationId,checkpointId:sealed.checkpoint!.id,evidenceRef:proof};
    await expect(admin("allocations/"+taskId+"/reconcile",request)).rejects.toThrow("EXECUTION_FENCED");
    expect((await plane.ledger.task(taskId))?.hold).toBe(true);
    const stopEvidence="cas://"+await blob.put(canonicalBytes({allocationId:request.allocationId,stopped:true}));
    await admin("allocations/"+taskId+"/release",{outcome:"stopped",allocationId:request.allocationId,evidenceRef:stopEvidence});
    expect((await plane.ledger.task(taskId))?.state).toBe("result_unknown");
    await expect(admin("allocations/"+taskId+"/reconcile",{...request,checkpointId:"wrong"})).rejects.toThrow("EXECUTION_FENCED");
    await admin("allocations/"+taskId+"/reconcile",request);
    expect(await result).toEqual({output:15,state:1,products:[]});
    const final=await wait("completed",3);
    expect(final.reconciliation?.evidenceRef).toBe(proof);
    expect(final.authority!.nodeGeneration).toBeGreaterThan(interrupted.authority!.nodeGeneration);
    expect(final.authority!.fencingToken).toBeGreaterThan(interrupted.authority!.fencingToken);
    await expect(plane.ledger.transition(interrupted.authority!,"complete",final.result)).rejects.toHaveProperty("code","EXECUTION_FENCED");
    await expect(admin("allocations/"+taskId+"/reconcile",request)).rejects.toThrow("EXECUTION_FENCED");
  } finally {await close();}
});

test("an unacknowledged native result survives node restart as evidence without completing the business",{timeout:60_000},async()=>{
  const {plane,root,server,nodes,addNode,close,blob}=await setup(true);
  try {
    const {hostId}=await addNode("journal");
    const sourceRef="cas://"+await blob.put(await createZip(new Map([["job.ts",new TextEncoder().encode(
      "export default ()=>({output:123,state:null})")]])));
    const taskId="machine:unacknowledged";
    await expect(plane.runMachine({sourceRef,hostId,callId:"unacknowledged",entrypoint:"job.ts",releaseId:"r",
      request:{state:null,caller:{businessSystemId:"business"}}})).rejects.toHaveProperty("code","AUTHORED_MACHINE_OUTCOME_UNKNOWN");
    const first=await plane.ledger.task(taskId);
    expect(first?.provisionalReceipt).toBeUndefined();
    const directory=join(root,"journal","receipts");
    expect(await readdir(directory)).toEqual([first!.authority!.allocationId+".json"]);
    await nodes[0].close();
    const replacement=new ExecutionNode({root:join(root,"journal"),address:server.url.origin});
    nodes.push(replacement);
    const owner=await replacement.start();
    const task=await plane.ledger.task(taskId);
    expect(task?.state).toBe("result_unknown");
    expect(task?.attempt).toBe(1);
    expect(task?.provisionalReceipt).toMatchObject({allocationId:first!.authority!.allocationId,digest:first!.result});
    expect(await readdir(directory)).toEqual([]);
    await expect(plane.ledger.observeReceipt(owner,taskId,first!.authority!.allocationId,hash("different"))).rejects.toHaveProperty("code","EXECUTION_FENCED");
    await expect(plane.ledger.control(taskId,"resume")).rejects.toHaveProperty("code","EXECUTION_STATE_INVALID");
  } finally {await close();}
});

test("rejecting a prepared takeover returns the same checkpoint and fences the old allocation",async()=>{
  const db=openDb(),clock=new FakeClock();
  try {
    const ledger=new ExecutionLedger({db,clock});
    await ledger.start();
    const checkpoint={format:"mao.machine/1" as const,mode:"pure" as const,entrypoint:"job.ts",sourceDigest:hash("first")};
    const service=await ledger.bind({resourceId:"machine:worker",hostId:"local",scope:"project-1",kind:"service",
      action:"machine.call",expiresAt:clock.now().getTime()+100000,checkpoint});
    const spec:ExecutionSpec={...task("reject-takeover",{hostId:"local",bindings:[service.resourceId]}),machineId:"worker",
      action:"machine.call",serviceGrantVersion:service.version,operation:{kind:"machine",entrypoint:"job.ts",checkpoint}};
    await ledger.submit(spec);
    const first=await enter(ledger,spec.taskId);
    const sealed=(await ledger.sealMachine(first,1,hash({step:1,state:{}}))).checkpoint;
    const prepare=async()=>{
      await ledger.dispatch();
      const owner=(await ledger.task(spec.taskId))!.authority!;
      await ledger.transition(owner,"accept");
      expect((await ledger.adopt(owner)).checkpoint).toMatchObject({id:sealed!.id,adoptedBy:owner.allocationId});
      return owner;
    };
    const rejected=await prepare();
    const returned=await ledger.transition(rejected,"reject");
    expect(returned.state).toBe("queued");
    expect(returned.checkpoint).toEqual(sealed);
    const next=await prepare();
    expect(next.fencingToken).toBeGreaterThan(rejected.fencingToken);
    await expect(ledger.transition(rejected,"start")).rejects.toHaveProperty("code","EXECUTION_FENCED");
    expect((await ledger.transition(next,"start")).state).toBe("running");
    await expect(ledger.transition(next,"reject")).rejects.toHaveProperty("code","EXECUTION_FENCED");
  } finally {await db.close();}
});

test("single-host checkpoint reconciliation cannot discard staged or late receipts or revive an earlier authority",async()=>{
  for(const variant of ["staged","late","epoch"]) {
    const db=openDb(),clock=new FakeClock();
    let epoch="original";
    const options={db,clock,authorityEpoch:async()=>epoch};
    try {
      const ledger=new ExecutionLedger(options);
      await ledger.start();
      const checkpoint={format:"mao.machine/1" as const,mode:"pure" as const,entrypoint:"job.ts",sourceDigest:hash("first")};
      const service=await ledger.bind({resourceId:"machine:worker",hostId:"local",scope:"project-1",kind:"service",
        action:"machine.call",expiresAt:clock.now().getTime()+180000,checkpoint});
      const spec:ExecutionSpec={...task("pending",{hostId:"local",bindings:[service.resourceId]}),machineId:"worker",
        action:"machine.call",serviceGrantVersion:service.version,operation:{kind:"machine",entrypoint:"job.ts",checkpoint}};
      await ledger.submit(spec);
      const first=await enter(ledger,spec.taskId);
      const cp=(await ledger.sealMachine(first,1,hash({step:1,state:{}}))).checkpoint!;
      await ledger.dispatch();
      const owner=(await ledger.task(spec.taskId))!.authority!;
      await ledger.transition(owner,"accept");
      await ledger.adopt(owner);
      await ledger.transition(owner,"start");
      const receipt=hash({output:123});
      if(variant==="staged") {
        await ledger.transition(owner,"commit");
        await ledger.transition(owner,"stage",receipt);
      }
      clock.advance(61);
      await ledger.recover();
      await ledger.releaseStopped(spec.taskId,owner.allocationId,"proof");
      if(variant==="late")await ledger.observeReceipt(ledger.localOwner,spec.taskId,owner.allocationId,receipt);
      if(variant==="epoch")epoch="replacement";
      const next=new ExecutionLedger(options);
      await next.start();
      await expect(next.reconcile(spec.taskId,owner.allocationId,cp.id,"not-applied")).rejects.toHaveProperty("code","EXECUTION_FENCED");
      await next.dispatch();
      expect(await next.task(spec.taskId)).toMatchObject({state:"result_unknown",attempt:2});
    } finally {await db.close();}
  }
});

test("machine checkpoints reject a changed runtime, authorization, release or immutable input",async()=>{
  const db=openDb(),clock=new FakeClock();
  const ledger=new ExecutionLedger({db,clock});
  try {
    await ledger.start();
    const contract={format:"mao.machine/1" as const,mode:"pure" as const,entrypoint:"job.ts",sourceDigest:hash("first")};
    const binding={resourceId:"machine:worker",hostId:"local",scope:"project-1",kind:"service",action:"machine.call",
      expiresAt:clock.now().getTime()+100000,checkpoint:contract};
    await ledger.bind(binding);
    const spec:ExecutionSpec={...task("checkpoint-test",{hostId:"local",bindings:[binding.resourceId]}),machineId:"worker",
      action:"machine.call",operation:{kind:"machine",entrypoint:"job.ts",checkpoint:contract}};
    await ledger.submit(spec);
    const first=await enter(ledger,spec.taskId);
    await ledger.control(spec.taskId,"pause");
    await ledger.sealMachine(first,1,hash({step:1,state:{}}));
    const original=(await ledger.task(spec.taskId))!;
    const restore=async(body:typeof original)=>{
      await db.query("UPDATE execution_tasks SET state=?,body=? WHERE task_id=?").run(body.state,JSON.stringify(body),spec.taskId);
    };
    for (const change of [{releaseId:"changed"},{inputs:[hash("first"),hash("other")]}]) {
      await restore({...original,spec:{...spec,...change}});
      await ledger.control(spec.taskId,"resume");
      await ledger.dispatch();
      expect((await ledger.task(spec.taskId))?.reason).toBe("checkpoint_incompatible");
    }
    await restore(original);
    await ledger.heartbeat(ledger.localOwner,{...localCapacity(),bun:"other"});
    await ledger.control(spec.taskId,"resume");
    await ledger.dispatch();
    expect((await ledger.task(spec.taskId))?.state).toBe("host_bound");
    await ledger.heartbeat(ledger.localOwner,localCapacity());
    await ledger.bind({...binding,expectedVersion:1});
    await ledger.control(spec.taskId,"resume");
    await ledger.dispatch();
    expect((await ledger.task(spec.taskId))?.reason).toBe("checkpoint_incompatible");
    expect((await ledger.task(spec.taskId))?.attempt).toBe(1);
  } finally {await db.close();}
});

test("shared execution requires a matching grant and retains the scope while a revoked Machine may still run",async()=>{
  const db=openDb(),clock=new FakeClock(),hostId="local";
  try {
    const ledger=new ExecutionLedger({db,clock,localCapacity:{...localCapacity(),cpu:4}});
    await ledger.start();
    await ledger.submit(task("unbound",{hostId}));
    const first=await enter(ledger,"unbound");
    const scope={homeScope:"home",expectedScope:null};
    await expect(ledger.setHomeScope(hostId,scope)).rejects.toHaveProperty("code","BINDING_BUSY");
    await ledger.transition(first,"failed");
    await ledger.setHomeScope(hostId,scope);
    const shared={hostId,kind:"service",action:"machine.call",scope:"guest",expiresAt:clock.now().getTime()+60_000};
    const service=await ledger.bind({...shared,resourceId:"machine:job"});
    const account=await ledger.bind({...shared,resourceId:"account:job",kind:"account"});
    const verify=await ledger.bind({...shared,resourceId:"verify:guest",action:"cas.verify",limit:1});
    for(const [id,caller,bindings] of [["third","untrusted",[verify.resourceId]],["implicit","guest",[]],
      ["unrelated","guest",[account.resourceId]],["foreign","untrusted",[]]] as const)
      await ledger.submit({...task(id,{hostId,bindings}),scope:caller});
    for(const id of ["authorized","waiting"]) await ledger.submit({...task(id,{hostId,bindings:[verify.resourceId]}),scope:"guest"});
    await Promise.all([ledger.dispatch(),ledger.dispatch()]);
    for(const id of ["third","implicit","unrelated","foreign"])
      expect((await ledger.task(id))?.authority).toBeUndefined();
    const offers=await ledger.offers(ledger.localOwner);
    expect(offers).toHaveLength(1);
    expect(["authorized","waiting"]).toContain(offers[0].spec.taskId);
    await ledger.revoke(verify.resourceId);
    await expect(ledger.inspect(offers[0].authority!)).rejects.toHaveProperty("code","EXECUTION_FENCED");
    const program=(bindings:string[]):ExecutionSpec=>({...task("job"),scope:"guest",action:"machine.call",machineId:"job",
      serviceGrantVersion:service.version,requirements:requirements({bindings,hostId},"machine"),
      operation:{kind:"machine",entrypoint:"main.ts"},recoveryClass:"host_bound"});
    await expect(ledger.submit(program([account.resourceId]))).rejects.toHaveProperty("code","EXECUTION_WAITING");
    await ledger.revoke(account.resourceId);
    await ledger.submit(program([service.resourceId]));
    const owner=await enter(ledger,"job");
    await ledger.revoke(service.resourceId);
    expect(await ledger.task("job")).toMatchObject({hold:true,state:"result_unknown"});
    const next={...shared,scope:"next",resourceId:"machine:next"};
    await expect(ledger.bind(next)).rejects.toHaveProperty("code","EXECUTION_SHARED_SCOPE");
    await expect(ledger.transition(owner,"renew")).rejects.toHaveProperty("code","EXECUTION_FENCED");
    await ledger.stopped(owner);
    expect(await ledger.bind(next)).toMatchObject({scope:"next",shared:true});
  } finally {await db.close();}
});

test("a host accepts one shared business scope alongside local grants and fences changed Machine reservations",async()=>{
  const db=openDb(),clock=new FakeClock();
  try {
    const ledger=new ExecutionLedger({db,clock,localCapacity:gpuCapacity()});
    await ledger.start();
    const hostId=ledger.localId;
    const gpu={hostId,kind:"gpu",scope:"space-a",action:"machine.call",shared:true,resourceId:"gpu-one",deviceId:"gpu-1",expiresAt:clock.now().getTime()+60_000};
    const grant={hostId,kind:"service",scope:"space-a",action:"machine.call",shared:true,resourceId:"machine:one",
      expiresAt:gpu.expiresAt,reservation:{cpu:1,bindings:[gpu.resourceId],gpu:{count:1,minimumMemoryMiB:1000,backend:"cuda"}}};
    await ledger.bind(gpu);
    const first=await ledger.bind(grant);
    await ledger.bind({...grant,shared:false,scope:"local",resourceId:"machine:local",reservation:{cpu:1}});
    await expect(ledger.bind({...grant,scope:"space-b",resourceId:"machine:two"})).rejects.toMatchObject({code:"EXECUTION_SHARED_SCOPE"});
    const spec:ExecutionSpec={...task("machine:one-call"),action:"machine.call",machineId:"one",scope:"space-a",
      requirements:{...first.reservation!,hostId,bindings:[first.resourceId,gpu.resourceId]},serviceGrantVersion:first.version,
      operation:{kind:"machine",entrypoint:"index.ts"},recoveryClass:"host_bound"};
    await ledger.submit(spec);
    await ledger.bind({...grant,expectedVersion:first.version});
    await ledger.dispatch();
    expect((await ledger.task(spec.taskId))?.authority).toBeUndefined();
    expect((await ledger.task(spec.taskId))?.state).toBe("host_bound");
    await ledger.revoke(first.resourceId);
    const revoked=await ledger.revoke(gpu.resourceId);
    await ledger.bind({...gpu,expectedVersion:revoked.version,scope:"space-b"});
    expect((await ledger.bind({...grant,scope:"space-b",resourceId:"machine:two"})).scope).toBe("space-b");
    await expect(ledger.bind({kind:"browser",hostId,scope:"space-b",action:"browser.open",limit:2,resourceId:"profile",expiresAt:grant.expiresAt})).rejects.toThrow();
  }finally{await db.close();}
});

test("host scope limits survive omitted flags and revoked resources move only after the old reservation is released",async()=>{
  const db=openDb(),clock=new FakeClock();
  const first=new ExecutionLedger({db,clock,hostId:"A",mode:"ha",localCapacity:gpuCapacity()});
  const second=new ExecutionLedger({db,clock,hostId:"B",mode:"ha",localCapacity:gpuCapacity()});
  try {
    await first.start();await second.start();
    await first.setHomeScope("A",{homeScope:"project-1",expectedScope:null});
    const service={scope:"project-1",kind:"service",resourceId:"machine:app",hostId:"A",action:"machine.call",expiresAt:clock.now().getTime()+300000};
    const grant=await first.bind(service);
    expect((await first.bind({...service,resourceId:"machine:other",scope:"space-2"})).shared).toBe(true);
    await expect(first.bind({...service,resourceId:"machine:third",scope:"space-3",shared:false})).rejects.toHaveProperty("code","EXECUTION_SHARED_SCOPE");
    await expect(first.setHomeScope("A",{homeScope:"space-3",expectedScope:"project-1"})).rejects.toHaveProperty("code","BINDING_BUSY");
    await expect(first.bind({...service,hostId:"B",expectedVersion:1})).rejects.toHaveProperty("code","BINDING_CONFLICT");
    await first.submit({...task("native",{hostId:"A",bindings:[grant.resourceId]}),machineId:"app",action:"machine.call",
      operation:{kind:"machine",entrypoint:"job.ts"},serviceGrantVersion:grant.version,recoveryClass:"host_bound"});
    const owner=await enter(first,"native");
    const revoked=await first.revoke(grant.resourceId);
    await expect(first.transition(owner,"complete",hash("old"))).rejects.toHaveProperty("code","EXECUTION_FENCED");
    expect((await first.task("native"))?.hold).toBe(true);
    await expect(first.bind({...service,hostId:"B",expectedVersion:revoked.version})).rejects.toHaveProperty("code","BINDING_BUSY");
    await first.stopped(owner);
    expect((await first.task("native"))?.state).toBe("result_unknown");
    await expect(first.bind({...service,hostId:"B",expectedVersion:1})).rejects.toHaveProperty("code","BINDING_CONFLICT");
    expect(await first.bind({...service,hostId:"B",expectedVersion:revoked.version})).toMatchObject({version:3,hostId:"B"});
    await expect(first.revoke(grant.resourceId,revoked.version)).rejects.toHaveProperty("code","BINDING_CONFLICT");
    await expect(first.requireUnbound("app")).rejects.toHaveProperty("code","EXECUTION_BOUND_UNSUPPORTED");
  } finally {await db.close();}
});

test("GPU bindings reserve the approved physical ID and an arbitration rollback leaves no orphan",async()=>{
  const db=openDb(),clock=new FakeClock();
  let fail=true,notified=false;
  const cap=gpuCapacity();cap.cpu=8;
  cap.gpus.push({id:"gpu-2",memoryMiB:32000,backend:"cuda"});
  const ledger=new ExecutionLedger({db,clock,localCapacity:cap,onConflict:async(_target,ids,tx)=>{
    expect(ids).toEqual(["first","winner"]);
    await tx.query("INSERT INTO test_contention(id) VALUES(?)").run("winner");
    if (fail) throw new Error("no case");
    return ()=>{notified=true;};
  }});
  try {
    await ledger.start();
    await db.exec("CREATE TABLE test_contention(id TEXT PRIMARY KEY)");
    await ledger.bind({kind:"gpu",deviceId:"gpu-2",resourceId:"exclusive",hostId:"local",scope:"project-1",action:"cas.verify",expiresAt:clock.now().getTime()+60000});
    const req={gpu:{count:1,minimumMemoryMiB:1024},bindings:["exclusive"]};
    await ledger.submit(task("first",req));
    const first=await enter(ledger,"first");
    expect((await ledger.task("first"))?.devices).toEqual(["gpu-2"]);
    await ledger.submit(task("unrelated",{gpu:req.gpu}));
    await enter(ledger,"unrelated");
    expect((await ledger.task("unrelated"))?.devices).toEqual(["gpu-1"]);
    await ledger.submit(task("winner",req));
    await expect(ledger.dispatch()).rejects.toThrow("no case");
    expect((await ledger.task("winner"))?.state).toBe("queued");
    expect(await db.query("SELECT id FROM test_contention").all()).toHaveLength(0);
    fail=false;await ledger.dispatch();
    expect(notified).toBe(true);
    await ledger.prioritize("execution:local","winner",["first","winner"]);
    expect((await ledger.task("unrelated"))?.state).toBe("running");
    await ledger.seal(first,1);
    await ledger.transition(first,"pause");
    await ledger.control("first","resume");
    await ledger.dispatch();
    expect((await ledger.task("winner"))?.state).toBe("allocated");
  } finally {await db.close();}
});

test("cancelling a pausing native task survives lease loss and cannot be reconciled back into execution",async()=>{
  const db=openDb(),clock=new FakeClock();
  try {
    const ledger=new ExecutionLedger({db,clock});await ledger.start();
    const contract={format:"mao.machine/1" as const,mode:"pure" as const,entrypoint:"job.ts",sourceDigest:hash("first")};
    await ledger.bind({resourceId:"machine:m",hostId:"local",scope:"project-1",kind:"service",action:"machine.call",
      expiresAt:clock.now().getTime()+300000,checkpoint:contract});
    await ledger.submit({...task("cancel-safe",{bindings:["machine:m"],hostId:"local"}),machineId:"m",action:"machine.call",
      operation:{kind:"machine",entrypoint:"job.ts",checkpoint:contract}});
    const original=await enter(ledger,"cancel-safe");
    const cp=(await ledger.sealMachine(original,1,hash("state"))).checkpoint!;
    await ledger.dispatch();
    const owner=(await ledger.task("cancel-safe"))!.authority!;
    await ledger.transition(owner,"accept");await ledger.adopt(owner);await ledger.transition(owner,"start");
    await ledger.control("cancel-safe","pause");
    await ledger.control("cancel-safe","cancel");
    clock.advance(61);await ledger.recover();
    expect(await ledger.task("cancel-safe")).toMatchObject({state:"result_unknown",cancelRequested:true,hold:true});
    await expect(ledger.reconcile("cancel-safe",owner.allocationId,cp.id,"proof")).rejects.toHaveProperty("code","EXECUTION_FENCED");
    await ledger.releaseStopped("cancel-safe",owner.allocationId,"proof");
    expect((await ledger.task("cancel-safe"))?.hold).toBeUndefined();
    await expect(ledger.control("cancel-safe","resume")).rejects.toHaveProperty("code","EXECUTION_STATE_INVALID");
  } finally {await db.close();}
});

test("frozen Machine sources survive republication while caller grants and tool definitions remain live", {timeout:60_000},async()=>{
  const {db,plane,close,blob}=await setup();
  try {
    await AsyncBusinessStore.open(db);
    const now="2026-01-02T00:00:00.000Z";
    const file=async(value:string)=>"cas://"+await blob.put(await createZip(new Map([["entry.ts",new TextEncoder().encode(
      "export default ()=>({output:"+JSON.stringify(value)+",state:42});")]])));
    const frozen=await file("approved"),current=await file("newer");
    const project:Project={id:"p",businessSystemId:"business",name:"Project",metadata:{},secretRequests:[],createdAt:now,updatedAt:now,
      sources:[{id:"source",projectId:"p",kind:"uploaded_file",fileRef:current,createdAt:now,metadata:{format:authoredProjectSourceFormat}}]};
    const at=(sourceRef:string,entrypoint="entry.ts"):BusinessUnit=>({id:"tool",kind:"machine",projectId:"p",businessSystemId:"business",name:"Tool",
      status:"ready",machineRef:sourceRef,createdAt:now,updatedAt:now,metadata:{authoredMachine:{sourceRef,entrypoint,access:"system"}}});
    const machine=at(current);
    await db.query("INSERT INTO business_systems(id,name,status,created_at,updated_at) VALUES ('business','A','active',?,?)").run(now,now);
    await db.query("INSERT INTO business_units(id,business_system_id,project_id,kind,name,machine_ref,status,metadata,created_at,updated_at) VALUES ('tool','business','p','machine','Tool',?,'ready',?,?,?)")
      .run(current,JSON.stringify(machine.metadata),now,now);
    await db.query("INSERT INTO business_runs(id,business_system_id,status,trigger,created_at,updated_at) VALUES ('run','business','running','manual',?,?)").run(now,now);
    await db.query("INSERT INTO unit_runs(id,run_id,unit_id,status,session_id,created_at,updated_at) VALUES ('unit-run','run','operator','running','synthetic-owner',?,?)").run(now,now);
    const manifest={format:"mao.run-release/1",businessId:"business",machines:[unitIdentity(at(frozen))]};
    const row={release_id:hash(manifest),manifest:JSON.stringify(manifest)};
    await db.query("INSERT INTO management_releases(run_id,business_id,release_id,manifest,created_at) VALUES ('run','business',?,?,?)")
      .run(row.release_id,row.manifest,now);
    const state=asyncAuthoredMachineState(db);
    const runtime=new AuthoredMachineRuntime({provider:()=>new LocalProvider(),execution:async()=>plane,state,
      prepareSources:async()=>{throw new Error("unexpected legacy execution");}});
    const caller={unitId:"operator",unitRunId:"unit-run",runId:"run",ownerToken:"synthetic-owner",businessSystemId:"business"};
    const request={project,machine,caller,requestId:"frozen",input:42};
    const result=await runtime.invokeWithReceipt(request);
    expect(result).toMatchObject({sourceRef:frozen,output:"approved",state:42});
    expect((await runtime.invokeWithReceipt(request)).replayed).toBe(true);
    const {spec}=(await plane.ledger.tasks())[0];
    expect(spec.releaseId).toBe(row.release_id);
    expect(spec.inputs[0]).toBe(frozen.slice(6));
    expect((await state.read("tool"))?.revision).toBe(1);
    const proof={machine:"tool",operator:caller.unitId,runId:caller.runId,unitRunId:caller.unitRunId,attempt:1,callId:result.callId};
    const unit={...proof,id:caller.unitRunId,unitId:caller.unitId,inputs:[],outputs:[],status:"running" as const,createdAt:now,updatedAt:now};
    const saved=(await state.replay(result.callId))!;
    expect(verifyRegistration({...row,production_contract:null,caller_project:null,granted:0,output:saved.output},machine,unit,"business",proof,[]).proof.sourceRef)
      .toBe(frozen);
    await expect(runtime.invokeWithReceipt({...request,sourceRef:current})).rejects.toHaveProperty("code","MACHINE_REVISION_FORBIDDEN");
    await expect(runtime.invokeWithReceipt({...request,machine:at(current,"new.ts")})).rejects.toHaveProperty("code","MACHINE_RELEASE_INCOMPATIBLE");
    await db.query("INSERT INTO business_resource_grants(unit_id,binding_name,kind,resource_id,updated_at) VALUES ('operator','service','machine','tool',?)").run(now);
    const delegated={...spec,taskId:"delegation",callerGuard:{...spec.callerGuard!,requiresMachineGrant:true}};
    await plane.ledger.submit(delegated);
    const authority=await enter(plane.ledger,delegated.taskId);
    await db.query("UPDATE business_resource_grants SET revoked_at=? WHERE unit_id='operator'").run(now);
    await expect(plane.ledger.inspect(authority)).rejects.toHaveProperty("code","EXECUTION_FENCED");
    await expect(plane.ledger.transition(authority,"commit")).rejects.toHaveProperty("code","EXECUTION_FENCED");
  } finally {await close();}
});

test("node serve exits on a missing identity or revoked grant and the HTTP proof alone cannot claim work",async()=>{
  const {admin,server,root,close}=await setup();
  const node=new ExecutionNode({root:join(root,"client"),address:server.url.origin});
  try {
    await expect(node.serve()).rejects.toHaveProperty("code","NODE_IDENTITY_INVALID");
    const {invitation}=await admin("hosts/invitations",{});
    const {hostId}=await node.pair(invitation);
    await expect(node.serve()).rejects.toHaveProperty("code","NODE_AUTH_INVALID");
    await admin("hosts/"+hostId+"/approve",{});
    await node.start();
    await admin("hosts/"+hostId+"/revoke",{});
    const next=new ExecutionNode({root:join(root,"client"),address:server.url.origin});
    await expect(next.serve()).rejects.toHaveProperty("code","NODE_AUTH_INVALID");
  } finally {await node.close();await close();}
});

test("shared inputs survive cancellation of either consumer and the follower reauthorizes at handoff", async()=>{
  const root=await mkdtemp(join(tmpdir(),"mao-cache-handoff-"));
  try {
    const blob=new LocalBlobProvider(join(root,"objects"));
    const store=new ExecutionObjects(blob,join(root,"source"));
    const id=await blob.put(new Uint8Array([4,5,6]));
    for (const cancel of ["owner","follower","revoked"]) {
      const cache=new ExecutionCache(join(root,cancel));
      const first=new AbortController(),other=new AbortController();
      let done!:()=>void,started!:()=>void;
      const waiting=new Promise<void>(resolve=>{started=resolve;});
      const gate=new Promise<void>(resolve=>{done=resolve;});
      const owner=cache.obtain(id,async index=>{
        if (index!==undefined) {started();await gate;first.signal.throwIfAborted();}
        return store.fetch(id,index);
      },first.signal);
      await waiting;
      let authorizations=0,blocks=0;
      const follower=cache.obtain(id,async index=>{
        if (index===undefined) {
          authorizations++;
          if (authorizations>1&&cancel==="revoked") return new Response(null,{status:401});
        } else blocks++;
        return store.fetch(id,index);
      },other.signal);
      await new Promise(resolve=>setTimeout(resolve,10));
      if(cancel==="follower") {
        other.abort();
        await expect(follower).rejects.toThrow();
        done();
        expect(await digestFile(await owner)).toBe(id);
      } else if(cancel==="owner") {
        first.abort();
        done();
        await expect(owner).rejects.toThrow();
        expect(await digestFile(await follower)).toBe(id);
      } else {
        done();
        await expect(follower).rejects.toHaveProperty("code","TRANSFER_DENIED");
        expect(await digestFile(await owner)).toBe(id);
      }
      expect(blocks).toBe(cancel==="owner"?1:0);
    }
  } finally {await rm(root,{recursive:true,force:true,maxRetries:3});}
});

test("preparation failure cancels and settles distinct Machine downloads before releasing reservations",async()=>{
  const db=openDb(),clock=new FakeClock(),events:string[]=[];
  try {
    const ledger=new ExecutionLedger({db,clock});
    await ledger.start();
    const spec:ExecutionSpec={...task("inputs"),requirements:requirements({},"machine"),action:"machine.call",
      operation:{kind:"machine",entrypoint:"entry.ts"},recoveryClass:"host_bound"};
    await ledger.submit(spec);
    await ledger.dispatch();
    const worker=new ExecutionWorker(".",{
      update:async(event,authority)=>{
        events.push(event);
        if (event==="accept"||event==="failed") return ledger.transition(authority,event);
        throw new Error("unexpected event");
      },
      input:async(_,id,signal)=>{
        if (id===spec.inputs[0]) throw new Error("stream closed");
        await new Promise<void>(resolve=>signal.addEventListener("abort",()=>resolve(),{once:true}));
        await new Promise(resolve=>setTimeout(resolve,10));
        events.push("settled");
        throw new Error("aborted");
      },
      checkpoint:async()=>{throw new Error("unexpected checkpoint");},
      output:async()=>{throw new Error("unexpected output");},
    },localCapacity);
    await expect(worker.offer((await ledger.task(spec.taskId))!)).rejects.toHaveProperty("code","EXECUTION_INCOMPLETE");
    expect(events).toEqual(["accept","settled","failed"]);
    expect((await ledger.task(spec.taskId))!.state).toBe("failed");
  } finally {await db.close();}
});

test("independent account contention on one host has separate cases and preempts only current blockers",async()=>{
  const db=openDb(),clock=new FakeClock(),root=await mkdtemp(join(tmpdir(),"mao-competition-"));
  try {
    await AsyncBusinessStore.open(db);
    const ledger:ExecutionLedger=new ExecutionLedger({db,clock,localCapacity:{...localCapacity(),cpu:12,memoryMiB:8192},
      onConflict:async(target,ids,tx)=>{await resources.contention(target,ids,tx);}});
    const resources=new ResourceManager(new CommandLedger(db),new LocalBlobProvider(root),{
      prioritize:(...args)=>ledger.prioritize(...args)});
    await resources.open();
    await ledger.start();
    for(const key of ["a","b"]) {
      await ledger.bind({resourceId:key,kind:"account",scope:"project-1",action:"cas.verify",limit:1,
        hostId:"local",expiresAt:clock.now().getTime()+600000});
      await ledger.submit(task(key+"1",{bindings:[key]}));
      await enter(ledger,key+"1");
    }
    for(const id of ["a2","b2","a3"]) await ledger.submit(task(id,{bindings:[id[0]]}));
    await ledger.dispatch();
    const cases=await resources.conflicts();
    expect(cases).toHaveLength(2);
    const a=cases.find(item=>item.candidates.includes("a1"))!,b=cases.find(item=>item.candidates.includes("b1"))!;
    expect(a.candidates.sort()).toEqual(["a1","a2","a3"]);
    expect(b.candidates.sort()).toEqual(["b1","b2"]);
    expect(a.sessionId).not.toBe(b.sessionId);
    const claim=(await resources.claim(a.id,"claim-a")).result;
    const decision={requestId:"decide-a",decision:"prioritize" as const,candidate:"a2",expectedGeneration:claim.generation,token:claim.token};
    await expect(resources.decide(a.id,{...decision,reuseSeconds:901})).rejects.toHaveProperty("code","MANAGEMENT_DECISION_INVALID");
    expect((await resources.decide(a.id,decision)).result).toMatchObject({reuseUntil:null});
    expect((await ledger.task("a1"))?.state).toBe("pausing");
    expect((await ledger.task("a2"))?.state).toBe("queued");
    expect((await ledger.task("b1"))?.state).toBe("running");
    expect((await ledger.task("b2"))?.state).toBe("conflict");
    // A historical case can contain stale blockers. A task that currently
    // needs no extra CPU must not preempt another account on that evidence.
    await ledger.submit(task("c1"));
    await enter(ledger,"c1");
    await ledger.prioritize("execution:local","b2",["b1","b2","c1"]);
    expect((await ledger.task("b1"))?.state).toBe("pausing");
    expect((await ledger.task("c1"))?.state).toBe("running");
  } finally {await db.close();await rm(root,{recursive:true,force:true});}
});

test("Foreman precedence is reusable only for unique live matches and expires without renewal",{timeout:30000},async()=>{
  const scenarios=["repeat","incumbent","short","once","expired","release","capacity","grant","epoch","restart","phase","ambiguous","changed-before-decision"];
  for(const scenario of scenarios) {
    const db=openDb(),clock=new FakeClock(),root=await mkdtemp(join(tmpdir(),"mao-priority-"));
    try {
      await AsyncBusinessStore.open(db);
      const capacity={...localCapacity(),cpu:12,memoryMiB:8192};
      let epoch="epoch-1";
      const create=():ExecutionLedger=>new ExecutionLedger({db,clock,localCapacity:capacity,authorityEpoch:async()=>epoch,
        onConflict:async(target,ids,tx)=>{await resources.contention(target,ids,tx);}});
      let ledger=create();
      const resources:ResourceManager=new ResourceManager(new CommandLedger(db),new LocalBlobProvider(root),{
        prioritize:(...args)=>ledger.prioritize(...args)});
      await resources.open();
      await ledger.start();
      const grant={resourceId:"account",kind:"account",scope:"project-1",action:"cas.verify",limit:1,
        hostId:"local",expiresAt:clock.now().getTime()+3_600_000};
      await ledger.bind(grant);
      const work=(id:string,releaseId:string)=>({...task(id,{bindings:["account"]}),releaseId});
      const second=scenario==="ambiguous"?"alpha":"beta";
      await ledger.submit(work("old-holder","alpha"));
      const first=await enter(ledger,"old-holder");
      await ledger.submit(work("old-waiter",second));
      await ledger.dispatch();
      const [item]=await resources.conflicts();
      const owner={inboxId:item.inboxId!,sessionId:item.sessionId,claimToken:"review"};
      expect(await new AsyncBusinessStore(db).claimForemanMessage(owner.inboxId,owner.claimToken)).toBeDefined();
      const mailbox=arbitrationMailbox(owner,async()=>resources,resources.blob);
      const ask=(op:string,args:Record<string,unknown>)=>mailbox({id:crypto.randomUUID(),op,args},value=>value);
      for(const candidate of item.candidates)expect((await ask("conflict.inspect",{candidate})).result)
        .toMatchObject({details:{action:"cas.verify",releaseId:candidate==="old-holder"?"alpha":second}});
      const decision={decision:"prioritize",candidate:scenario==="incumbent"?"old-holder":"old-waiter",
        expectedGeneration:item.generation,reason:"Staged test"};
      for(const reuseSeconds of [-1,901,1.5,"60",null])expect((await ask("conflict.resolve",{...decision,reuseSeconds})).error)
        .toMatchObject({code:"MANAGEMENT_DECISION_INVALID"});
      const ttl=scenario==="once"?0:scenario==="short"?3:900;
      const options=ttl===900?{}:{reuseSeconds:ttl};
      if(scenario==="short") {
        expect((await ask("conflict.recommend",{...decision,...options})).result).toMatchObject({recommendation:options});
        expect(await db.query("SELECT 1 FROM execution_priorities").get()).toBeFalsy();
        expect((await ledger.task("old-holder"))?.state).toBe("running");
      }
      if(scenario==="changed-before-decision") await ledger.heartbeat(ledger.localOwner,{...capacity,cpu:10});
      const resolved=await ask("conflict.resolve",{...decision,...options});
      const reusable=ttl>0&&scenario!=="ambiguous"&&scenario!=="changed-before-decision";
      expect(resolved.result).toMatchObject({state:"resolved",reuseSeconds:ttl,
        reuseUntil:reusable?clock.now().getTime()+ttl*1000:null});
      await ledger.control("old-waiter","cancel");
      await ledger.transition(first,"failed");
      if(scenario==="expired"||scenario==="short")clock.advance(ttl);
      if(scenario==="repeat")clock.advance(899);
      if(scenario==="grant")await ledger.bind({...grant,expectedVersion:1});
      if(scenario==="capacity")await ledger.heartbeat(ledger.localOwner,{...capacity,cpu:8});
      if(scenario==="epoch"||scenario==="restart"){
        if(scenario==="epoch")epoch="epoch-2";
        ledger=create();await ledger.start();
      }
      await ledger.submit(work("new-holder","alpha"));
      if(scenario==="phase")await ledger.dispatch();
      else await enter(ledger,"new-holder");
      await ledger.submit(work("new-waiter",scenario==="release"?"gamma":second));
      await ledger.dispatch();
      const reused=["repeat","incumbent"].includes(scenario);
      const pending=await ledger.task("new-waiter");
      expect({scenario,state:pending?.state}).toEqual({scenario,state:reused?"queued":"conflict"});
      expect((await ledger.task("new-holder"))?.state).toBe(scenario==="repeat"?"pausing":scenario==="phase"?"allocated":"running");
      expect((await resources.conflicts()).length).toBe(reused?1:2);
      if(reused)expect(pending?.reusedPriority).toEqual({caseId:item.id,expiresAt:clock.now().getTime()+(scenario==="repeat"?1000:900000)});
      else expect(pending?.reusedPriority).toBeUndefined();
    } finally {await db.close();await rm(root,{recursive:true,force:true});}
  }
});

test("arbitration releases live waiters when another contender fails or is cancelled without replaying departed work",async()=>{
  const db=openDb(),clock=new FakeClock();
  try {
    const ledger=new ExecutionLedger({db,clock,localCapacity:gpuCapacity(),onConflict:async()=>{}});
    await ledger.start();
    const req={gpu:{count:1,minimumMemoryMiB:1,backend:"cuda"}};
    for (const action of ["cancel","failed","unknown"]) {
      const ids=[action+"-first",action+"-second",action+"-third"];
      if (action==="unknown") await ledger.bind({resourceId:"card",kind:"gpu",deviceId:"gpu-1",hostId:"local",
        scope:"project-1",action:"machine.call",expiresAt:clock.now().getTime()+60000});
      const candidate=(id:string):ExecutionSpec=>action==="unknown"?{...task(id),action:"machine.call",recoveryClass:"host_bound",
        operation:{kind:"machine",entrypoint:"main.ts"},requirements:requirements({...req,bindings:["card"]},"machine")}:task(id,req);
      await ledger.submit(candidate(ids[0]));
      const owner=await enter(ledger,ids[0]);
      for(const id of ids.slice(1)) await ledger.submit(candidate(id));
      await ledger.dispatch();
      expect((await ledger.task(ids[2]))?.state).toBe("conflict");
      await ledger.control(ids[1],"cancel");
      if(action==="cancel") {
        await ledger.control(ids[0],"cancel");
        await ledger.stopped(owner);
      } else await ledger.transition(owner,"failed");
      await expect(ledger.prioritize("execution:local",ids[1],ids)).rejects.toHaveProperty("code","EXECUTION_CONFLICT_CHANGED");
      await ledger.prioritize("execution:local",ids[2],[...ids,"removed-contender"]);
      await ledger.dispatch();
      expect((await ledger.task(ids[0]))?.state).toBe(action==="cancel"?"cancelled":action==="failed"?"failed":"result_unknown");
      expect((await ledger.task(ids[1]))?.state).toBe("cancelled");
      expect((await ledger.task(ids[2]))?.state).toBe("allocated");
      await ledger.control(ids[2],"cancel");
      await ledger.prioritize("execution:local",ids[2],ids);
      expect((await ledger.task(ids[2]))?.state).toBe("cancelled");
    }
  } finally {await db.close();}
});

test("snapshot progress is not a receipt and an interrupted seal stream cannot complete the task",async()=>{
  const ack={sealed:hash("output"),manifest:hash("manifest"),confirmed:[0]};
  let finish!:()=>void;
  const gate=new Promise<void>(resolve=>{finish=resolve;});
  const response=sealResponse(async()=>{await gate;return ack;});
  expect(response.status).toBe(202);
  expect(response.headers.get("content-type")).toBe(sealStream);
  let settled=false;
  const received=readSeal(response).then(result=>{settled=true;return result;});
  await new Promise(resolve=>setTimeout(resolve,15));
  expect(settled).toBe(false);
  finish();
  expect(await received).toEqual(ack);
  await expect(readSeal(sealResponse(async()=>{throw new Error("private SQL detail");}))).rejects.toHaveProperty("code","TRANSFER_DENIED");
  const truncated=new Response(JSON.stringify({state:"sealing"})+"\n",{headers:{"content-type":sealStream}});
  await expect(readSeal(truncated)).rejects.toThrow("upload confirmation interrupted");
});

test("HTTP snapshot uploads resume missing confirmations and verify the authorized node-local file before sealing",{timeout:60_000},async()=>{
  const uploads:string[]=[];
  const {plane,admin,server,root,close,blob,nodes}=await setup(false,uploads);
  try {
    const path=join(root,"approved.bin");
    const bytes=new Uint8Array(executionChunkSize*2+9);
    bytes[bytes.length-1]=7;
    await Bun.write(path,bytes);
    const digest=await digestFile(path);
    const files={dataset:{scope:"studio",path}};
    const node=new ExecutionNode({root:join(root,"node"),address:server.url.origin,files});
    nodes.push(node);
    const {hostId}=await node.pair((await admin("hosts/invitations",{})).invitation);
    await admin("hosts/"+hostId+"/approve",{});
    await node.start();
    const grant=await admin("resource-bindings",{hostId,kind:"directory",resourceId:"dataset",scope:"studio",action:"cas.snapshot",expiresAt:Date.now()+60000});
    const spec={operation:"snapshot",scope:"studio",hostId,resourceId:"dataset",expectedVersion:grant.version,
      taskId:"file",releaseId:"approved",digest,size:bytes.length};
    await expect(admin("allocations",{...spec,expectedVersion:2})).rejects.toThrow("EXECUTION_FENCED");
    await expect(admin("allocations",{...spec,scope:"other"})).rejects.toThrow("EXECUTION_FENCED");
    await admin("allocations",spec);
    for(let i=0;i<300;i++) {
      const t=await plane.ledger.task("snapshot:file");
      if(t?.state==="completed"||t?.state==="host_bound"||t?.state==="failed") break;
      await new Promise(resolve=>setTimeout(resolve,50));
    }
    const task=await plane.ledger.task("snapshot:file");
    expect(task).toMatchObject({state:"completed",attempt:1,upload:{confirmed:[0,1,2],sealed:digest}});
    expect(await digestFile(blob.blobPath(digest))).toBe(digest);
    expect(uploads.filter(step=>step==="prepare")).toHaveLength(2);
    expect(uploads.filter(step=>/^\d+$/.test(step)).sort()).toEqual(["0","2"]);
    expect(JSON.stringify(task)).not.toContain(path);
  } finally {await close();}
});

test("local snapshot seals into one CAS staging file and rejects incomplete or corrupt publication",{timeout:30_000},async()=>{
  const root=await mkdtemp(join(tmpdir(),"mao-snapshot-stream-")),db=openDb(),clock=new FakeClock();
  let assemblies=0;
  class DirectBlob extends LocalBlobProvider {
    override async putFile():Promise<string> {throw new Error("Snapshots cannot make a second file copy");}
    override async putChunks(chunks:AsyncIterable<Uint8Array>,expected:string) {
      assemblies++;
      return super.putChunks(chunks,expected);
    }
  }
  try {
    const ledger=new ExecutionLedger({db,clock,localCapacity:{...localCapacity(),capabilities:["cas.snapshot","cas.verify"]}});
    await ledger.start();
    const directory=join(root,"cas"),blob=new DirectBlob(directory);
    const uploads=new ExecutionUploads(ledger,blob,join(root,"unexpected"));
    const grant=await ledger.bind({kind:"directory",resourceId:"source",scope:"studio",hostId:"local",action:"cas.snapshot",
      expiresAt:clock.now().getTime()+240000});
    const path=join(root,"file"),bytes=new Uint8Array(executionChunkSize+7);
    bytes[executionChunkSize]=1;
    await Bun.write(path,bytes);
    const digest=await digestFile(path);
    const spec=snapshotSpec({taskId:"direct",releaseId:"r",resourceId:"source",scope:"studio",hostId:"local",
      expectedVersion:grant.version,size:bytes.length,digest});
    await ledger.submit(spec);
    const owner=await enter(ledger,spec.taskId);
    await uploadSnapshot((await ledger.task(spec.taskId))!,new AbortController().signal,
      (step,content)=>uploads.receive(owner,step,content),{source:{scope:"studio",path}});
    expect(assemblies).toBe(1);
    expect(await digestFile(blob.blobPath(digest))).toBe(digest);
    expect((await ledger.task(spec.taskId))?.upload).toMatchObject({sealed:digest,confirmed:[0,1]});
    expect(await readdir(root)).not.toContain("unexpected");
    const incomplete=async function*(){yield bytes.slice(-2);throw new Error("interrupted");};
    const corrupt=async function*(){yield bytes.slice(-1);};
    const bad=hash("unpublished");
    await expect(blob.putChunks(incomplete(),bad)).rejects.toThrow("interrupted");
    await expect(blob.putChunks(corrupt(),bad)).rejects.toHaveProperty("code","CAS_CONFLICT");
    expect(await blob.head(bad)).toBeUndefined();
    expect((await readdir(directory)).filter(name=>name.endsWith(".part"))).toEqual([]);
  } finally {await db.close();await rm(root,{recursive:true,force:true,maxRetries:3});}
});

test("snapshot grants fence corrupt bytes, wrong digests and old owners after a resumed transfer",async()=>{
  const db=openDb(),clock=new FakeClock(),root=await mkdtemp(join(tmpdir(),"mao-snapshot-"));
  try {
    const ledger=new ExecutionLedger({db,clock,localCapacity:{...localCapacity(),capabilities:["cas.snapshot","cas.verify"]}});
    await ledger.start();
    const blob=new LocalBlobProvider(join(root,"cas")),uploads=new ExecutionUploads(ledger,blob,root);
    const grant=await ledger.bind({kind:"directory",resourceId:"file",scope:"studio",hostId:"local",action:"cas.snapshot",expiresAt:clock.now().getTime()+600000});
    const bytes=canonicalBytes("approved"),digest=hash("approved");
    const spec=snapshotSpec({resourceId:"file",scope:"studio",hostId:"local",expectedVersion:grant.version,size:bytes.length,digest,taskId:"one",releaseId:"release"});
    await ledger.submit(spec);
    const owner=await enter(ledger,spec.taskId);
    const plan=canonicalBytes({size:bytes.length,digest,chunks:[digest]});
    const path=join(root,"input");
    await Bun.write(path,bytes);
    const files={file:{scope:"studio",path}};
    const sent:(string|number)[]=[];
    await expect(uploadSnapshot((await ledger.task(spec.taskId))!,new AbortController().signal,async(step,data)=>{
      sent.push(step);
      const ack=await uploads.receive(owner,step,data);
      if(step==="prepare")files.file.scope="different";
      return ack;
    },files)).rejects.toHaveProperty("code","TRANSFER_DENIED");
    expect(sent).toEqual(["prepare"]);
    await uploads.receive(owner,"prepare",plan);
    await expect(uploads.receive(owner,0,new Uint8Array(bytes.length))).rejects.toHaveProperty("code","TRANSFER_CORRUPT");
    await expect(uploads.receive(owner,"seal",new Uint8Array())).rejects.toHaveProperty("code","TRANSFER_INCOMPLETE");
    await expect(ledger.transition(owner,"commit")).rejects.toHaveProperty("code","EXECUTION_FENCED");
    await uploads.receive(owner,0,bytes);
    clock.advance(61);
    await ledger.recover();
    await ledger.control(spec.taskId,"resume");
    const next=await enter(ledger,spec.taskId);
    expect((await uploads.receive(next,"prepare",plan)).confirmed).toEqual([0]);
    await expect(uploads.receive(owner,"seal",new Uint8Array())).rejects.toHaveProperty("code","EXECUTION_FENCED");
    await ledger.revoke(grant.resourceId);
    await expect(uploads.receive(next,"seal",new Uint8Array())).rejects.toHaveProperty("code","EXECUTION_FENCED");
    expect((await ledger.task(spec.taskId))?.upload?.sealed).toBeUndefined();
  } finally {await db.close();await rm(root,{recursive:true,force:true,maxRetries:3});}
});

test("offline verification requires an explicit bounded grant and excludes scripts, devices and account bindings",async()=>{
  expect(offlineLimit(undefined)).toBeUndefined();
  expect(offlineLimit(false)).toBeUndefined();
  expect(offlineLimit(true)).toBe(1800);
  expect(offlineLimit({seconds:90})).toBe(90);
  for(const value of [{seconds:0},{seconds:1.5},{seconds:1801},{seconds:10,extra:1},"true"]) expect(()=>offlineLimit(value)).toThrow();
  const db=openDb(),clock=new FakeClock();
  try {
    const ledger=new ExecutionLedger({db,clock});
    await ledger.start();
    const spec={...task("check",{capabilities:[offlineCapability]}),offlineSeconds:2};
    for(const requirements of [{bindings:["secret"]},{gpu:{count:1,minimumMemoryMiB:1}},{capabilities:["machine.bun"]}]) {
      await expect(ledger.submit({...spec,requirements:{...spec.requirements,...requirements}})).rejects.toHaveProperty("code","EXECUTION_OFFLINE_FORBIDDEN");
    }
    await expect(ledger.submit({...spec,operation:{kind:"machine",entrypoint:"program.ts"}})).rejects.toHaveProperty("code","EXECUTION_OFFLINE_FORBIDDEN");
    const window=new OfflineWindow(new AbortController(),clock);
    expect(window.detach()).toBe(false);
    window.arm({spec,state:"running",offlineStarted:true,createdAt:0,updatedAt:0,attempt:1});
    expect(window.detach()).toBe(true);
    clock.advance(1);
    expect(window.elapsed()).toBe(1000);
    expect(window.detach()).toBe(true);
    clock.advance(2);
    expect(()=>window.elapsed()).toThrow();
    window.finish();
  } finally {await db.close();}
});

test("an unacknowledged checkpoint detaches an authorized verifier before rejecting the timed out control call",{timeout:45_000},async()=>{
  const {plane,admin,addNode,root,blob,close}=await setup(false,undefined,"silent");
  try {
    const {hostId}=await addNode("silent");
    const inputs=await Promise.all(["first","second"].map(value=>blob.put(canonicalBytes(value))));
    await admin("allocations",{taskId:"no-ack",releaseId:"release",scope:"test",inputs,requirements:{hostId},offline:{seconds:5}});
    const journal=join(root,"silent","offline-evidence");
    for(let i=0;i<350;i++) {
      const files=await readdir(journal).catch(()=>[] as string[]);
      if(files.some(file=>file.endsWith(".json")))break;
      await new Promise(resolve=>setTimeout(resolve,100));
    }
    const task=await plane.ledger.task("verify:no-ack");
    expect(task?.result).toBeUndefined();
    expect(task?.checkpoint).toBeUndefined();
    const file=join(journal,task!.authority!.allocationId+".json");
    const item=await Bun.file(file).json() as {proof:ReturnType<typeof offlineProof>};
    expect(item.proof.result).toBe(hash({verified:inputs}));
    expect(item.proof.elapsedMs).toBeLessThanOrEqual(5000);
    expect(await plane.ledger.offlineHistory("verify:no-ack")).toEqual([]);
  } finally {await close();}
});

test("a disconnected pure verification journals local evidence and only the new owner may complete after reconnect",{timeout:45_000},async()=>{
  const {plane,admin,addNode,root,server,nodes,blob,close}=await setup(false,undefined,true);
  const wait=async(predicate:()=>Promise<boolean>)=>{
    for(let i=0;i<300;i++) {
      if(await predicate()) return;
      await new Promise(resolve=>setTimeout(resolve,50));
    }
    throw Error("expected verification state not observed");
  };
  try {
    const {hostId}=await addNode("bounded");
    const inputs=await Promise.all(["first","last"].map(value=>blob.put(canonicalBytes(value))));
    const request={taskId:"offline",releaseId:"release",scope:"test",inputs,requirements:{hostId},offline:true};
    await expect(admin("allocations",{...request,operation:"snapshot"})).rejects.toThrow("EXECUTION_OFFLINE_FORBIDDEN");
    await admin("allocations",request);
    const taskId="verify:offline";
    const directory=join(root,"bounded"),journal=join(directory,"offline-evidence");
    const files=()=>readdir(journal).catch(()=>[] as string[]);
    await wait(async()=>!!(await files()).find(file=>file.endsWith(".json"))&&(await plane.ledger.task(taskId))?.state==="queued");
    const prior=(await plane.ledger.task(taskId))!;
    expect(prior.spec.offlineSeconds).toBe(1800);
    expect(prior.attempt).toBe(1);
    expect(prior.offlineStarted).toBe(true);
    expect(prior.result).toBeUndefined();
    expect(prior.checkpoint).toBeUndefined();
    expect(await plane.ledger.offlineHistory(taskId)).toEqual([]);
    const pending=await Bun.file(join(journal,(await files())[0])).json() as {proof:ReturnType<typeof offlineProof>};
    const next=new ExecutionNode({root:directory,address:server.url.origin});
    nodes.push(next);
    const replacement=await next.start();
    await wait(async()=>!(await files()).length&&(await plane.ledger.offlineHistory(taskId)).length===1);
    const history=await admin("allocations?taskId="+taskId+"&offline=true");
    expect(history.items[0].proof).toEqual(pending.proof);
    expect(pending.proof.result).toBe(hash({verified:inputs}));
    expect(pending.proof.claim).toBe(hash(prior.authority));
    await plane.ledger.observeOffline(replacement,pending.proof);
    expect(await plane.ledger.offlineHistory(taskId)).toHaveLength(1);
    for(const change of [{elapsedMs:1800001},{result:hash("wrong")},{request:hash("wrong")},{claim:hash("wrong")},{hostId:"other"}]) {
      await expect(plane.ledger.observeOffline(replacement,{...pending.proof,...change})).rejects.toThrow();
    }
    await expect(plane.ledger.transition(prior.authority!,"complete",pending.proof.result)).rejects.toHaveProperty("code","EXECUTION_FENCED");
    await wait(async()=>(await plane.ledger.task(taskId))?.state==="completed");
    const completed=(await plane.ledger.task(taskId))!;
    expect(completed.attempt).toBe(2);
    expect(completed.authority?.fencingToken).toBeGreaterThan(prior.authority!.fencingToken);
    expect(completed.authority?.connectionGeneration).toBe(replacement.connectionGeneration);
    expect(completed.result).toBe(hash({verified:inputs}));
  } finally {await close();}
});

test("GPU masks and Machine grants follow the approved host, device backend, scope and nested binding version",{timeout:60_000},async()=>{
  const root=await mkdtemp(join(tmpdir(),"mao-gpu-masks-"));
  const db=openDb(),blob=new LocalBlobProvider(join(root,"cas"));
  const cap=localCapacity();
  cap.gpus=[{id:"0",backend:"cuda",memoryMiB:8192},{id:"1",backend:"rocm",memoryMiB:8192},{id:"2",backend:"other",memoryMiB:8192}];
  const path=join(root,"capabilities.json");
  const management=new ManagementPlane({database:async()=>db,root,blob,secret:new LocalSecretProvider(new UnavailableVaultStore()),
    env:{MAO_NODE_CAPABILITIES:path},notify:()=>{}});
  try {
    await writeFile(path,JSON.stringify(cap));
    const plane=await management.execution();
    expect((await plane.ledger.hosts())[0].capability.gpus).toEqual(cap.gpus);
    const sourceRef="cas://"+await blob.put(await createZip(new Map([["job.ts",new TextEncoder().encode(
      "export default ()=>({output:['MAO_GPU_DEVICES','CUDA_VISIBLE_DEVICES','ROCR_VISIBLE_DEVICES','HIP_VISIBLE_DEVICES'].map(k=>process.env[k])});")]])));
    const grant={hostId:"local",scope:"studio",action:"machine.call",expiresAt:Date.now()+120000};
    const bind=(deviceId:string)=>plane.ledger.bind({...grant,kind:"gpu",resourceId:"card-"+deviceId,deviceId});
    const cuda=await bind("0"),rocm=await bind("1");
    await expect(bind("2")).rejects.toHaveProperty("code","BINDING_CONFLICT");
    const spec={...grant,kind:"service",resourceId:"machine:cuda"};
    const reserve=(bindings:string[],count=1,backend?:string)=>({bindings,gpu:{count,backend,minimumMemoryMiB:4096}});
    const run=(machineId:string,callId=machineId)=>plane.runMachine({machineId,callId,sourceRef,entrypoint:"job.ts",releaseId:"approved",
      request:{input:null,state:null,caller:{businessSystemId:"studio"}}});
    for(const reservation of [reserve([]),reserve([cuda.resourceId],2),reserve([cuda.resourceId],1,"rocm"),
      reserve([cuda.resourceId,rocm.resourceId],2),reserve(["missing"])]) {
      await expect(plane.ledger.bind({...spec,reservation})).rejects.toHaveProperty("code","BINDING_CONFLICT");
    }
    const request={...spec,reservation:reserve([cuda.resourceId])};
    await expect(plane.ledger.bind({...request,scope:"other"})).rejects.toHaveProperty("code","BINDING_CONFLICT");
    const approval=await plane.ledger.bind(request);
    expect(approval.reservation?.gpu?.backend).toBe("cuda");
    expect(approval.reservationVersions).toEqual({[cuda.resourceId]:cuda.version});
    await plane.ledger.bind({...spec,resourceId:"machine:rocm",reservation:reserve([rocm.resourceId])});
    expect((await run("cpu")).output).toEqual(["","","",""]);
    expect((await run("cuda")).output).toEqual(["0","0","",""]);
    expect((await run("rocm")).output).toEqual(["1","","1","1"]);
    await plane.ledger.bind({...cuda,expectedVersion:cuda.version});
    await expect(run("cuda","stale")).rejects.toHaveProperty("code","EXECUTION_WAITING");
    expect(await plane.ledger.task("machine:stale")).toBeUndefined();
    await plane.ledger.bind({...request,expectedVersion:approval.version});
    expect((await run("cuda","renewed")).output).toEqual(["0","0","",""]);
  } finally {await management.close();await db.close();await rm(root,{recursive:true,force:true,maxRetries:3});}
});

test("both Machine entrypoints recheck completed allocations and atomically apply business state and receipts",{timeout:120_000},async()=>{
  for(const kind of ["sync","async"]) {
    const root=await mkdtemp(join(tmpdir(),"mao-machine-fence-"));
    const sync=kind==="sync"?new SqliteStore(":memory:",":memory:"):undefined;
    const db=sync?managementDatabase(sync):openDb();
    if(!sync) await AsyncBusinessStore.open(db);
    const blob=new LocalBlobProvider(join(root,"cas"));
    let epoch="active";
    const plane=new ExecutionPlane({db,blob,root,authorityEpoch:async()=>epoch});
    try {
      await plane.start();
      const now="2026-01-02T00:00:00.000Z";
      const sourceRef="cas://"+await blob.put(await createZip(new Map([["entry.ts",new TextEncoder().encode(
        "export default ({state})=>({state:(state??0)+1,output:'ready'});")]])));
      const machine:BusinessUnit={id:"counter",kind:"machine",projectId:"p",businessSystemId:"studio",name:"Counter",status:"ready",
        machineRef:sourceRef,createdAt:now,updatedAt:now,metadata:{authoredMachine:{sourceRef,entrypoint:"entry.ts",access:"system"}}};
      const project:Project={id:"p",businessSystemId:"studio",name:"Project",metadata:{},secretRequests:[],createdAt:now,updatedAt:now,
        sources:[{id:"entry",projectId:"p",kind:"uploaded_file",fileRef:sourceRef,createdAt:now,metadata:{format:authoredProjectSourceFormat}}]};
      await db.query("INSERT INTO business_systems(id,name,status,created_at,updated_at) VALUES ('studio','A','active',?,?)").run(now,now);
      await db.query("INSERT INTO business_units(id,business_system_id,project_id,kind,name,machine_ref,status,metadata,created_at,updated_at) VALUES ('counter','studio','p','machine','Counter',?,'ready',?,?,?)")
        .run(sourceRef,JSON.stringify(machine.metadata),now,now);
      await db.query("INSERT INTO business_runs(id,business_system_id,status,trigger,created_at,updated_at) VALUES ('run','studio','running','manual',?,?)").run(now,now);
      await db.query("INSERT INTO unit_runs(id,run_id,unit_id,status,session_id,created_at,updated_at) VALUES ('unit','run','operator','running',?,?,?)")
        .run(sync?"not-the-owner":"synthetic",now,now);
      if(sync) await db.query("INSERT INTO unit_run_owners(unit_run_id,token,pid) VALUES ('unit','synthetic',1)").run();
      const grant={kind:"service",resourceId:"machine:counter",hostId:"local",scope:"studio",action:"machine.call",expiresAt:Date.now()+240000};
      await plane.ledger.bind(grant);
      const state=sync?syncAuthoredMachineState(sync.db):asyncAuthoredMachineState(db);
      let fault="",callId="";
      const runtime=new AuthoredMachineRuntime({provider:()=>new LocalProvider(),execution:async()=>plane,
        prepareSources:async()=>{throw Error("unexpected native fallback");},
        state:{...state,commit:async input=>{
          callId=input.callId;
          const taskId="machine:"+callId;
          const current=(await plane.ledger.task(taskId))!;
          expect(current).toMatchObject({state:"completed",businessReceipt:"pending",attempt:1});
          if(fault==="revocation") await plane.ledger.revoke(grant.resourceId);
          if(fault==="cutover") epoch="new";
          if(fault==="result"||fault==="expiry") {
            if(fault==="result") current.result=hash("replaced");
            else current.expiresAt=0;
            await db.query("UPDATE execution_tasks SET body=? WHERE task_id=?").run(JSON.stringify(current),taskId);
          }
          if(fault==="rollback") return state.commit({...input,applyExecution:work=>input.applyExecution!(async tx=>{
            expect(await work(tx)).toBe(true);
            throw Error("interrupted receipt transaction");
          })});
          return state.commit(input);
        }}});
      const invoke=(requestId:string)=>runtime.invokeWithReceipt({machine,project,requestId,input:42,caller:{
        unitId:"operator",unitRunId:"unit",runId:"run",businessSystemId:"studio",ownerToken:"synthetic"}});
      for(fault of ["revocation","result","expiry","rollback"]) {
        if(fault==="rollback") await expect(invoke(fault)).rejects.toThrow("interrupted receipt transaction");
        else await expect(invoke(fault)).rejects.toHaveProperty("code","EXECUTION_FENCED");
        expect(await state.read(machine.id)).toBeNull();
        expect(await state.replay(callId)).toBeNull();
        expect((await plane.ledger.task("machine:"+callId))?.businessReceipt).toBe("pending");
        if(fault==="revocation") await plane.ledger.bind({...grant,expectedVersion:2});
      }
      fault="";
      expect((await invoke("rollback")).state).toBe(1);
      expect((await plane.ledger.task("machine:"+callId))).toMatchObject({state:"completed",businessReceipt:"applied",attempt:1});
      expect((await invoke("rollback")).replayed).toBe(true);
      fault="cutover";
      await expect(invoke("new")).rejects.toHaveProperty("code","EXECUTION_FENCED");
      expect((await state.read(machine.id))?.revision).toBe(1);
      expect(await state.replay(callId)).toBeNull();
    } finally {
      await plane.close();await db.close();sync?.close();await rm(root,{recursive:true,force:true,maxRetries:3});
    }
  }
});

test("HA native logins require matching host policy, local identity and a live administrator binding",async()=>{
  const root=await mkdtemp(join(tmpdir(),"mao-native-login-")),file=join(root,"local-resources.json");
  const db=openDb(),clock=new FakeClock(),hostId="control-a";
  const policy={enabled:true,hostId,scope:"factory",runtime:"codex",baseUrl:"https://local.invalid/model",revision:"owner-1"};
  const resourceId="login:foreman:principal",operatorId="login:operator:reader";
  const profile={id:"principal",role:"foreman",runtime:"codex",base_url:policy.baseUrl};
  const local=new ExecutionLedger({db,clock,hostId,mode:"ha",localResources:file});
  const peer=new ExecutionLedger({db,clock,hostId:"control-b",mode:"ha",localResources:file});
  const save=(revision:string)=>writeFile(file,JSON.stringify({
    [resourceId]:{...policy,revision},[operatorId]:{...policy,scope:"production",baseUrl:""},
    "login:operator:global":policy,"login:foreman:cross":{...policy,scope:"production"},
    "login:foreman:extra":{...policy,credential:"synthetic"},"login:foreman:disabled":{...policy,enabled:false},
  }));
  try {
    await save("owner-1");
    await local.start();await peer.start();
    const report=async()=>(await local.hosts()).find(item=>item.hostId===hostId)!.capability.ownerResources!;
    const initial=await report();
    expect(initial.map(item=>item.resourceId)).toEqual([resourceId,operatorId]);
    expect(JSON.stringify(await local.hosts())).not.toContain(policy.baseUrl);
    expect(JSON.stringify(initial)).not.toContain("owner-1");
    const grant={...initial[0],hostId,kind:"harness",expiresAt:clock.now().getTime()+90_000,limit:2};
    const check=()=>local.nativeHarnessGrant(null,profile,"factory");
    expect(await check()).toBeUndefined();
    await expect(peer.bind({...grant,hostId:"control-b"})).rejects.toHaveProperty("code","HOST_OWNER_REQUIRED");
    await expect(local.bind({...grant,action:"harness.chat"})).rejects.toHaveProperty("code","HOST_OWNER_REQUIRED");
    await expect(local.bind({...grant,ownerVersion:hash("fake")})).rejects.toHaveProperty("code","HOST_OWNER_REQUIRED");
    const binding=await peer.bind(grant);
    expect((await local.hosts()).find(host=>host.hostId===hostId)?.homeScope).toBeUndefined();
    const approved=(await check())!;
    expect(approved).toEqual({version:binding.version,ownerVersion:binding.ownerVersion,hostId,limit:2});
    expect(await db.transaction(tx=>local.nativeHarnessGrant(tx,profile,"factory",approved))).toEqual(approved);
    expect(await peer.nativeHarnessGrant(null,profile,"factory",approved)).toBeUndefined();
    expect(await local.nativeHarnessGrant(null,profile,"production")).toBeUndefined();
    for(const changed of [{role:"operator"},{runtime:"other"},{base_url:"https://different.invalid"},{id:"other"}])
      expect(await local.nativeHarnessGrant(null,{...profile,...changed},"factory")).toBeUndefined();
    const operator={id:"reader",role:"operator",runtime:"codex",baseUrl:""};
    await local.bind({...grant,...initial[1]});
    expect(await local.nativeHarnessGrant(null,operator,"factory")).toBeUndefined();
    expect(await local.nativeHarnessGrant(null,operator,"production")).toMatchObject({hostId,limit:2});
    await local.hostAction(hostId,"drain");
    expect(await check()).toBeUndefined();
    await local.hostAction(hostId,"resume");
    await save("owner-2");
    expect(await check()).toBeUndefined();
    await local.heartbeat(local.localOwner);
    const withdrawn=(await local.binding(resourceId))!;
    expect(withdrawn.revoked).toBe(true);
    await local.bind({...grant,...(await report())[0],expectedVersion:withdrawn.version});
    expect(await local.nativeHarnessGrant(null,profile,"factory",approved)).toBeUndefined();
    expect(await check()).toMatchObject({hostId,version:withdrawn.version+1});
    await local.revoke(resourceId);
    expect(await check()).toBeUndefined();
    clock.advance(91);
    await local.heartbeat(local.localOwner);
    expect(await local.nativeHarnessGrant(null,operator,"production")).toBeUndefined();
  } finally {await db.close();await rm(root,{recursive:true,force:true,maxRetries:3});}
});

test("Registry worker login is pinned to its Objective, Agent key and native runtime",async()=>{
  const root=await mkdtemp(join(tmpdir(),"mao-objective-login-")),file=join(root,"owners.json");
  const db=openDb(),clock=new FakeClock(),hostId="objective-host",scope="objective-101";
  const profile={role:"worker",id:"Agent:text-worker@1",runtime:"claude",base_url:""};
  const resourceId="login:worker:"+profile.id;
  const entry={enabled:true,revision:"v1",baseUrl:"",runtime:profile.runtime,hostId,scope};
  const ledger=new ExecutionLedger({db,clock,mode:"ha",hostId,localResources:file});
  try {
    await writeFile(file,JSON.stringify({[resourceId]:entry,"login:worker:Agent:invalid@1":{...entry,scope:"factory"},
      "login:worker:Agent:external@1":{...entry,baseUrl:"https://example.invalid"},"login:worker:Agent:missing-version":entry}));
    await ledger.start();
    const resources=(await ledger.hosts())[0].capability.ownerResources!;
    expect(resources.map(r=>r.resourceId)).toEqual([resourceId]);
    await ledger.bind({...resources[0],hostId,kind:"harness",expiresAt:clock.now().getTime()+60_000});
    expect((await ledger.hosts())[0].homeScope).toBeUndefined();
    await ledger.setHomeScope(hostId,{expectedScope:null,homeScope:"business"});
    await ledger.bind({hostId,kind:"service",resourceId:"machine:guest",action:"machine.call",scope:"guest",
      expiresAt:clock.now().getTime()+60_000});
    const valid=await ledger.nativeHarnessGrant(null,profile,scope);
    expect(valid).toMatchObject({hostId,version:1,limit:1});
    for(const other of ["factory","business","guest","objective-102"])
      expect(await ledger.nativeHarnessGrant(null,profile,other)).toBeUndefined();
    for(const changed of [{id:"Agent:text-worker@2"},{runtime:"codex"},{role:"operator"},{role:"foreman"},{base_url:"https://other.invalid"}])
      expect(await ledger.nativeHarnessGrant(null,{...profile,...changed},scope)).toBeUndefined();
    await writeFile(file,"{}");
    expect(await ledger.nativeHarnessGrant(null,profile,scope,valid)).toBeUndefined();
    await ledger.heartbeat(ledger.localOwner);
    expect((await ledger.binding(resourceId))?.revoked).toBe(true);
  } finally {await db.close();await rm(root,{recursive:true,force:true,maxRetries:3});}
});

test("embedded and standalone nodes validate capacity files without importing delegated owner logins",{timeout:60_000},async()=>{
  const root=await mkdtemp(join(tmpdir(),"mao-capacity-"));
  const db=openDb(),path=join(root,"node.json"),env={MAO_NODE_CAPABILITIES:path};
  const create=()=>new ManagementPlane({database:async()=>db,root,blob:new LocalBlobProvider(join(root,"cas")),
    secret:new LocalSecretProvider(new UnavailableVaultStore()),env,notify:()=>{}});
  const standalone=async()=>{
    const child=Bun.spawn([process.execPath,"--no-env-file",join(import.meta.dir,"../../tools/execution-node.ts"),"check","https://example.test"],
      {stdin:"ignore",stdout:"ignore",stderr:"ignore",env:{...env,MAO_NODE_ROOT:join(root,"node"),PATH:process.env.PATH,SystemRoot:process.env.SystemRoot}});
    return await child.exited;
  };
  const management=create();
  try {
    const cap=gpuCapacity();
    await writeFile(path,JSON.stringify({...cap,gpus:[...cap.gpus,...cap.gpus]}));
    await expect(management.execution()).rejects.toHaveProperty("code","NODE_CAPACITY_INVALID");
    expect(await standalone()).not.toBe(0);
    const resourceId="harness:test",ownerVersion=hash("untrusted"),scope="studio";
    await writeFile(path,JSON.stringify({...cap,cpu:2,capabilities:["machine.bun","cas.verify","host.browser.1","host.harness.1","host.git.1",offlineCapability],
      ownerResources:[{resourceId,ownerVersion,scope,action:"harness.chat"}]}));
    expect(await standalone()).toBe(0);
    const plane=await management.execution();
    const [host]=await plane.ledger.hosts();
    expect(host.capability.gpus).toEqual(cap.gpus);
    expect(host.capability.cpu).toBe(2);
    expect(host.capability.ownerResources).toBeUndefined();
    expect(host.capability.capabilities).toEqual(["cas.verify","machine.bun"]);
    await expect(plane.ledger.bind({hostId:host.hostId,scope,action:"harness.chat",kind:"harness",resourceId,ownerVersion,
      expiresAt:Date.now()+60000})).rejects.toHaveProperty("code","HOST_OWNER_REQUIRED");
  } finally {await management.close();await db.close();await rm(root,{recursive:true,force:true,maxRetries:3});}
});
