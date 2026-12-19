import { test, expect } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { SqliteStore } from "../src/db";
import { AsyncBusinessStore } from "../src/async-db";
import { ExecutionLedger } from "../src/execution-ledger";
import { createForemanConversation } from "../src/foreman-sessions";
import { createGitGateway,loadRepository } from "../src/git-gateway";
import { randomUuid } from "../src/legacy/foundation";
import { CommandLedger } from "../src/management-command";
import { ResourceManager } from "../src/management-resources";
import { AsyncProviderStateDatabase } from "../src/state-database";
import { createAsyncStorageProviders } from "../src/storage-factory";
import { migrateStorage,readActiveStoragePointer } from "../src/storage-migration";

test("frozen storage cutover preserves Foreman history and CAS, renews authority and invalidates host and Git grants", {timeout:120_000}, async()=>{
  const sourceRoot=await mkdtemp(join(tmpdir(),"mao-cutover-src-"));
  const targetRoot=await mkdtemp(join(tmpdir(),"mao-cutover-dst-"));
  const dbPath=join(sourceRoot,"factory.db");
  const legacy=new SqliteStore(dbPath,dbPath);
  const system=legacy.createBusinessSystem({name:"Cutover"});
  const session=await createForemanConversation(legacy.db,legacy.timestamp(),"History",{businessSystemId:system.id});
  legacy.close();
  const source=createAsyncStorageProviders({root:sourceRoot,env:{} as NodeJS.ProcessEnv});
  const live=process.env.MAO_MIGRATION_FIXTURE;
  const env=live?process.env:{} as NodeJS.ProcessEnv;
  if(live) {
    if(!["postgres","mysql"].includes(live) || live!==env.MAO_STATE_PROVIDER)throw Error("migration fixture provider mismatch");
    const url=new URL(live==="postgres"?env.MAO_POSTGRES_DSN!:env.MAO_MYSQL_DSN!);
    if(!["localhost","127.0.0.1"].includes(url.hostname)||!/^\/mao_migration_test\w*$/.test(url.pathname))throw Error("only an empty local migration fixture is permitted");
    for(const endpoint of [env.MAO_S3_ENDPOINT,env.MAO_OPENBAO_ADDR]) {
      if(endpoint && !["localhost","127.0.0.1"].includes(new URL(endpoint).hostname))throw Error("only local fixtures are permitted");
    }
  }
  const target=createAsyncStorageProviders({root:targetRoot,env});
  try {
    const db=AsyncProviderStateDatabase.from(source.state);
    const ledger=new CommandLedger(db);
    const resources=new ResourceManager(ledger,source.blob);
    const gateway=await createGitGateway(db,source.blob,source.secret,sourceRoot,ledger,resources);
    const run=async(op:string)=>gateway.handle(new Request("http://localhost/api/v1/git/"+op,{method:"POST",
      headers:{"content-type":"application/json"},body:JSON.stringify({requestId:randomUuid(),repoId:"fixture"})}),true);
    expect((await run("repositories"))?.status).toBe(200);
    expect((await run("tokens"))?.status).toBe(200);
    const execution=new ExecutionLedger({db,authorityEpoch:tx=>ledger.authority(tx)});
    await execution.start();
    await execution.invite();
    await execution.bind({hostId:execution.localId,resourceId:"account",kind:"account",scope:"orders",action:"read",expiresAt:Date.now()+60_000});
    const checkout=(await resources.checkout({requestId:"ws",resourceId:"project:orders"})).result;
    const revision=(await resources.write({requestId:"save",workspaceId:checkout.workspaceId,expectedDraft:null,submit:true,
      changes:{"main.ts":"export const orders = 1;"}})).result;
    const ref="vault://secret/"+randomUuid();
    await source.secret.put(ref,"synthetic-cutover");
    const authority=await ledger.status();
    const options={root:sourceRoot,target,asyncTarget:true as const};
    await expect(migrateStorage(options)).rejects.toMatchObject({code:"MIGRATE_UNSUPPORTED",detail:{reason:"management_not_frozen"}});
    expect(readActiveStoragePointer(sourceRoot)).toBeUndefined();
    await ledger.freeze(authority.epoch);
    await source.state.close();
    const result=await migrateStorage(options);
    expect(result.switched).toBe(true);
    expect(result.blobs.count).toBeGreaterThanOrEqual(2);
    const dst=AsyncProviderStateDatabase.from(target.state);
    const next=new CommandLedger(dst);
    const status=await next.status();
    expect(status.phase).toBe("frozen");
    expect(status.epoch).not.toBe(authority.epoch);
    expect(await dst.query("SELECT name FROM foreman_conversations WHERE id=?").get(session)).toMatchObject({name:"History"});
    expect(await dst.query("SELECT name FROM business_systems WHERE id=?").get(system.id)).toMatchObject({name:"Cutover"});
    expect((await loadRepository(dst,"fixture")).grants).toEqual([]);
    expect(Number((await dst.query("SELECT expires_at FROM execution_invites").get())!.expires_at)).toBe(0);
    const transferred=new ResourceManager(next,target.blob);
    expect(new TextDecoder().decode((await transferred.files(revision.revisionId)).get("main.ts"))).toBe("export const orders = 1;");
    expect(await target.secret.get(ref)).toBe("synthetic-cutover");
    expect(JSON.stringify(result)).not.toContain("synthetic-cutover");
    await next.activateNewAuthority(status.epoch,{oldWriterIsolated:true,continuityVerified:true});
    const business=await AsyncBusinessStore.open(dst);
    expect((await business.getBusinessSystem(system.id))?.name).toBe("Cutover");
    expect((await business.createBusinessSystem({name:"New production"})).name).toBe("New production");
    const active=new CommandLedger(dst);
    await active.open();
    const worker=new ExecutionLedger({db:dst,authorityEpoch:tx=>active.authority(tx)});
    await worker.start();
    expect((await worker.bindings())[0]).toMatchObject({resourceId:"account",version:2,revoked:true});
    expect(worker.localOwner.grantVersion).toBeGreaterThan(execution.localOwner.grantVersion);
    expect(worker.localOwner.authorityEpoch).not.toBe(execution.localOwner.authorityEpoch);
    const peers=[0,1].map(()=>createAsyncStorageProviders({root:targetRoot,env}));
    try {
      const other=peers.map(p=>new CommandLedger(AsyncProviderStateDatabase.from(p.state)));
      await Promise.all(other.map(p=>p.open()));
      const command={scope:"project:orders",operation:"verify",actor:"foreman",requestId:"failover",input:{revision:revision.revisionId}};
      const receipt=await other[0].run(command,async()=>({result:{receipt:randomUuid()}}));
      await peers[0].state.close();
      const replay=await other[1].run(command,async()=>{throw Error("receipt must survive loss of first connection");});
      expect(replay.replay).toBe(true);
      expect(replay.result).toEqual(receipt.result);
      const current=await active.status();
      await other[1].freeze(current.epoch);
      await other[1].activateNewAuthority(current.epoch,{oldWriterIsolated:true,continuityVerified:true});
      await expect(active.run(command,async()=>({result:{}}))).rejects.toHaveProperty("code","MANAGEMENT_FENCED");
    } finally {for(const peer of peers)await peer.state.close();}
  } finally {
    await source.state.close();
    await target.state.close();
    await rm(sourceRoot,{recursive:true,force:true,maxRetries:4});
    await rm(targetRoot,{recursive:true,force:true,maxRetries:4});
  }
});
