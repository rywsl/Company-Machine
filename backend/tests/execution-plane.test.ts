import { expect, test } from "bun:test";
import { createPrivateKey, generateKeyPairSync, sign } from "node:crypto";
import { ExecutionLedger } from "../src/execution-ledger";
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
