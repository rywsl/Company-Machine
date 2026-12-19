import { expect, test } from "bun:test";
import { createPrivateKey, generateKeyPairSync, sign } from "node:crypto";
import { ExecutionLedger } from "../src/execution-ledger";
import { executionProtocol, executionVersion, hash, localCapacity, requirements, type ExecutionSpec } from "../src/execution-model";
import { canonicalBytes, FakeClock } from "../src/legacy/foundation";
import { AsyncProviderStateDatabase } from "../src/state-database";
import { BunSqliteStateProvider } from "../src/storage-bun-sql";

const openDb=()=>AsyncProviderStateDatabase.from(new BunSqliteStateProvider({dsn:"sqlite://:memory:"}));

test("portable Machine declines back off independently per host until each exact retry deadline",async()=>{
  const db=openDb(),clock=new FakeClock();
  const one=new ExecutionLedger({db,clock,hostId:"one",mode:"ha"});
  const two=new ExecutionLedger({db,clock,hostId:"two",mode:"ha"});
  try {
    await one.start();await two.start();
    const pure={mode:"pure",sourceDigest:hash("source"),entrypoint:"job.ts"};
    const common={kind:"service",scope:"project-1",action:"machine.call",expiresAt:clock.now().getTime()+250_000};
    const {resourceId,version}=await one.bind({...common,hostId:"two",resourceId:"machine-replica:two",replica:{...pure,machineId:"report"}});
    const service=await one.bind({...common,hostId:"one",resourceId:"machine:report",portability:{...pure,replicas:[{resourceId,version}]}});
    const spec:ExecutionSpec={taskId:"report-job",machineId:"report",releaseId:"release",inputs:[pure.sourceDigest,hash("input")],
      action:"machine.call",scope:common.scope,serviceGrantVersion:service.version,recoveryClass:"migratable",
      operation:{kind:"machine",entrypoint:pure.entrypoint},requirements:requirements({bindings:[service.resourceId]},"machine"),
      placement:{primary:"one",...service.portability!}};
    await one.submit(spec);
    const current=async()=>(await two.task(spec.taskId))!;
    await one.dispatch();
    const a=(await current()).authority!;
    expect(a).toMatchObject({hostId:"one",attempt:1});
    await one.transition(a,"accept");
    await one.transition(a,"reject","capacity");
    clock.advance(4);
    await two.dispatch();
    const b=(await current()).authority!;
    expect(b).toMatchObject({hostId:"two",attempt:2});
    await two.transition(b,"reject","capacity");
    for(let i=0;i<10;i++){
      clock.advance(1);
      await Promise.all([one.dispatch(),two.dispatch()]);
      expect(await current()).toMatchObject({state:"queued",reason:"capacity_declined",attempt:2});
    }
    clock.advance(1);
    await two.dispatch();
    const c=(await current()).authority!;
    expect(c).toMatchObject({hostId:"one",attempt:3});
    expect(c.fencingToken).toBeGreaterThan(b.fencingToken);
    await expect(one.transition(a,"start")).rejects.toHaveProperty("code","EXECUTION_FENCED");
    await one.transition(c,"reject","capacity");
    clock.advance(3);
    await one.dispatch();
    expect(await current()).toMatchObject({state:"queued",attempt:3});
    clock.advance(1);
    await one.dispatch();
    const d=(await current()).authority!;
    expect(d).toMatchObject({hostId:"two",attempt:4});
    await two.transition(d,"accept");
    await two.transition(d,"start");
    expect((await current()).capacityDeclines).toBeUndefined();
    await expect(two.transition(d,"reject","capacity")).rejects.toHaveProperty("code","EXECUTION_FENCED");
    await two.transition(d,"failed");
    await one.dispatch();
    expect(await current()).toMatchObject({state:"result_unknown",attempt:4,hold:true});
  } finally {await db.close();}
});

test("capacity backoff follows the connection generation and keeps a sealed takeover intact",async()=>{
  const db=openDb(),clock=new FakeClock();
  const ledger=new ExecutionLedger({db,clock,mode:"distributed"});
  try {
    await ledger.start();
    const keys=generateKeyPairSync("ed25519",{publicKeyEncoding:{type:"spki",format:"pem"},privateKeyEncoding:{type:"pkcs8",format:"pem"}});
    const signed=<T extends object>(data:T)=>({...data,signature:sign(null,canonicalBytes(data),createPrivateKey(keys.privateKey)).toString("base64")});
    const {invitation}=await ledger.invite();
    const {hostId}=await ledger.enroll({...signed({invitation,publicKey:keys.publicKey,name:"worker"}),capability:localCapacity()});
    await ledger.hostAction(hostId,"approve");
    const connect=async()=>{
      const {owner}=await ledger.connect(signed({hostId,nodeId:"worker-1",version:executionVersion,protocol:executionProtocol,
        challenge:(await ledger.challenge(hostId)).challenge,capability:localCapacity()}));
      await ledger.activate(owner);
    };
    await connect();
    const taskId="verify";
    await ledger.submit({taskId,scope:"test",action:"cas.verify",releaseId:"rel",operation:{kind:"verify"},
      requirements:requirements({hostId},"verify"),recoveryClass:"checkpointable",inputs:[hash("one"),hash("two")]});
    const accept=async()=>{
      await ledger.dispatch();
      const task=(await ledger.task(taskId))!;
      expect(task.state).toBe("allocated");
      await ledger.transition(task.authority!,"accept");
      return task.authority!;
    };
    const original=await accept();
    await ledger.transition(original,"start");
    const checkpoint=(await ledger.seal(original,1)).checkpoint!;
    await connect();
    const failed=await accept();
    await ledger.adopt(failed);
    await ledger.transition(failed,"reject","capacity");
    await ledger.dispatch();
    expect(await ledger.task(taskId)).toMatchObject({state:"queued",attempt:2,checkpoint});
    await connect();
    const replacement=await accept();
    expect(replacement.nodeGeneration).toBe(failed.nodeGeneration);
    expect(replacement.connectionGeneration).toBeGreaterThan(failed.connectionGeneration);
    expect((await ledger.adopt(replacement)).checkpoint?.id).toBe(checkpoint.id);
    expect((await ledger.transition(replacement,"start")).capacityDeclines).toBeUndefined();
  } finally {await db.close();}
});
