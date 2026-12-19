import { test, expect } from "bun:test";
import { mkdtemp, rm, rename } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { RuntimeRevisionStore } from "../src/runtime-revisions";
import { activeForemanProfileKey } from "../src/harness-verification";
import { localCatalog, providerCatalog } from "../src/production-releases";
import { sqlWriterIdentity } from "../src/management-writer";
import { SqliteStore } from "../src/db";
import { AsyncBusinessStore } from "../src/async-db";
import { ExecutionLedger } from "../src/execution-ledger";
import { createForemanConversation } from "../src/foreman-sessions";
import { createGitGateway,loadRepository } from "../src/git-gateway";
import { randomUuid } from "../src/legacy/foundation";
import { Context } from "../src/legacy/context";
import { ManagedDatabase } from "../src/sqlite";
import { LocalBlobProvider } from "../src/providers";
import { CommandLedger } from "../src/management-command";
import { ResourceManager } from "../src/management-resources";
import { AsyncProviderStateDatabase } from "../src/state-database";
import { createAsyncStorageProviders } from "../src/storage-factory";
import { migrateStorage,readActiveStoragePointer } from "../src/storage-migration";
import { freezeAuthority,acceptAuthority,stageCutover } from "../../tools/management-cutover";

test("a local stage rechecks the split warehouse and exact retained CAS before activation or migration",{timeout:30000},async()=>{
  const temp=await mkdtemp(join(tmpdir(),"mao-stage-split-"));
  const source=join(temp,"original"),root=join(temp,"restored");
  const file=join(source,"factory.db"),business=join(temp,"business.sqlite");
  const target=createAsyncStorageProviders({root:join(temp,"target"),env:{} as NodeJS.ProcessEnv});
  try {
    const context=Context.open(source);
    const old=new SqliteStore(business,file);
    old.createBusinessSystem({name:"workspace"});
    old.close();
    context.close();
    const warehouse=new ManagedDatabase(file);
    warehouse.exec("CREATE TABLE local_editions(id TEXT PRIMARY KEY,edition TEXT); INSERT INTO local_editions VALUES('a','one')");
    warehouse.close();
    const orphan=Buffer.from("retained but not yet classified");
    const key=await new LocalBlobProvider(join(source,"cas")).put(orphan);
    const report=await stageCutover(source,join(temp,"backup"),root,business);
    expect(report.dbPath).toBe(join(root,"business.db"));
    const staged=createAsyncStorageProviders({root,env:{BUSINESS_DB_PATH:report.dbPath} as NodeJS.ProcessEnv});
    const factory=join(root,"factory.db");
    try {
      const ledger=new CommandLedger(AsyncProviderStateDatabase.from(staged.state));
      const activate=()=>acceptAuthority(ledger,report.receipt,{oldWriterIsolated:true,continuityVerified:true},staged);
      const reject=async()=>{
        await expect(activate()).rejects.toMatchObject({code:"MANAGEMENT_RECOVERY_REQUIRED"});
        expect((await ledger.status()).phase).toBe("frozen");
        await expect(migrateStorage({root,target,asyncTarget:true})).rejects.toThrow();
        expect(readActiveStoragePointer(root)).toBeUndefined();
        expect(await target.state.query("SELECT name FROM sqlite_master WHERE type='table'")).toEqual([]);
      };
      await rm(staged.blob.blobPath(key));
      await reject();
      await staged.blob.put(orphan);
      await staged.state.execute("UPDATE business_systems SET name='modified'");
      await reject();
      await staged.state.execute("UPDATE business_systems SET name='workspace'");
      await rename(factory,join(temp,"withheld.db"));
      await reject();
      await rename(join(temp,"withheld.db"),factory);
      const active=new ManagedDatabase(factory);
      try {
        active.exec("PRAGMA journal_mode=WAL; UPDATE local_editions SET edition='two'");
        await reject();
        active.exec("UPDATE local_editions SET edition='one'");
      } finally {active.close();}
      expect((await migrateStorage({root,target,asyncTarget:true,dryRun:true})).consolidated).toBe(true);
      expect(await activate()).not.toBe(report.receipt.epoch);
      // A later migration is bound to its own snapshot, not the preceding
      // stage. Make a new write, then stage and migrate a fresh drained copy.
      await staged.blob.put(Buffer.from("new data after first activation"));
      await freezeAuthority(new CommandLedger(AsyncProviderStateDatabase.from(staged.state)));
      const next=join(temp,"second");
      await stageCutover(root,join(temp,"backup-2"),next,report.dbPath);
      const migration=await migrateStorage({root:next,target,asyncTarget:true});
      expect(migration.receipt?.format).toBe("mao.frozen-authority/2");
      expect(await target.state.query("SELECT * FROM management_fences WHERE lock_id LIKE 'stage:%'")).toEqual([]);
      const consumer=new CommandLedger(AsyncProviderStateDatabase.from(target.state));
      await acceptAuthority(consumer,migration.receipt!,{oldWriterIsolated:true,continuityVerified:true},target);
    } finally {await staged.state.close();}
  } finally {await target.state.close();await rm(temp,{recursive:true,force:true,maxRetries:4});}
});

test("split migration preserves distinct typed rows and refuses conflicting schemas, keys and constraints",{timeout:30000},async()=>{
  const root=await mkdtemp(join(tmpdir(),"mao-split-"));
  const old=new ManagedDatabase(join(root,"factory.db"),{create:true});
  const current=new ManagedDatabase(join(root,"business.db"),{create:true});
  const target=createAsyncStorageProviders({root:join(root,"target"),env:{} as NodeJS.ProcessEnv});
  const source=createAsyncStorageProviders({root,env:{BUSINESS_DB_PATH:join(root,"business.db")} as NodeJS.ProcessEnv});
  const options={root,asyncTarget:true as const,target};
  const refuses=async(reason:string)=>{
    await expect(migrateStorage(options)).rejects.toMatchObject({code:"MIGRATE_UNSUPPORTED",detail:{reason}});
    expect(readActiveStoragePointer(root)).toBeUndefined();
    expect(await target.state.query("SELECT name FROM sqlite_master WHERE type='table'")).toEqual([]);
  };
  try {
    const schema="CREATE TABLE migrants (id TEXT PRIMARY KEY, alias TEXT UNIQUE, amount INTEGER)";
    current.exec(schema);
    current.exec("INSERT INTO migrants VALUES('01','business',1),('03','common',3)");
    old.exec("CREATE TABLE migrants(id TEXT)");
    const ledger=new CommandLedger(AsyncProviderStateDatabase.from(source.state));
    await ledger.freeze((await ledger.status()).epoch);
    await refuses("split_schema_conflict");
    old.exec("DROP TABLE migrants");
    old.exec(schema);
    old.exec("INSERT INTO migrants VALUES('01','legacy',2),('03','common',3)");
    await refuses("split_row_conflict");
    old.exec("UPDATE migrants SET id='02',alias='business' WHERE id='01'");
    await refuses("split_constraint_conflict");
    old.exec("UPDATE migrants SET alias='legacy' WHERE id='02'");
    const copy=await migrateStorage({...options,dryRun:true});
    expect(copy.consolidated).toBe(true);
    expect(copy.tables.find(t=>t.name==="migrants")?.rows).toBe(3);
    const result=await migrateStorage(options);
    expect(result.consolidated).toBe(true);
    const received=await target.state.query("SELECT id,alias,amount FROM migrants ORDER BY id");
    expect(received.map(r=>[r.id,r.alias,r.amount])).toEqual([["01","business",1],["02","legacy",2],["03","common",3]]);
    expect(old.query("SELECT count(*) AS count FROM migrants").get()?.count).toBe(2);
    expect(current.query("SELECT count(*) AS count FROM migrants").get()?.count).toBe(2);
  }finally{
    old.close();current.close();await source.state.close();await target.state.close();
    await rm(root,{recursive:true,force:true,maxRetries:4});
  }
});

test("remote migration blocks unstaged history, missing objects, vault collisions and concurrent source changes",{timeout:30000},async()=>{
  const root=await mkdtemp(join(tmpdir(),"mao-stale-"));
  const source=createAsyncStorageProviders({root,env:{} as NodeJS.ProcessEnv});
  const target=createAsyncStorageProviders({root:join(root,"target"),env:{} as NodeJS.ProcessEnv});
  const options={root,asyncTarget:true as const,target};
  const refuses=async(reason:string)=>{
    await expect(migrateStorage(options)).rejects.toMatchObject({code:"MIGRATE_UNSUPPORTED",detail:{reason}});
    expect(readActiveStoragePointer(root)).toBeUndefined();
  };
  try {
    const db=AsyncProviderStateDatabase.from(source.state);
    const ledger=new CommandLedger(db);
    const resources=new ResourceManager(ledger,source.blob);
    const {result:ws}=await resources.checkout({requestId:"ws",resourceId:"project:test"});
    const {result:revision}=await resources.write({requestId:"save",workspaceId:ws.workspaceId,expectedDraft:null,submit:true,changes:{"one.txt":"1"}});
    await db.exec("CREATE TABLE machine_development(machine_id TEXT PRIMARY KEY,state TEXT)");
    await db.exec("INSERT INTO machine_development VALUES('machine','{}')");
    await ledger.freeze((await ledger.status()).epoch);
    await refuses("machine_history_not_staged");
    await db.exec("DELETE FROM machine_development");
    const tree=await source.blob.get(revision.treeDigest);
    await rm((source.blob as LocalBlobProvider).blobPath(revision.treeDigest));
    await refuses("source_cas_invalid");
    await source.blob.put(tree);
    const ref="vault://secret/test";
    await source.secret.put(ref,"synthetic-source");
    await target.secret.put(ref,"synthetic-target");
    await refuses("target_secret_conflict");
    expect(await target.secret.get(ref)).toBe("synthetic-target");
    await target.secret.delete(ref);
    const verify=target.state.verify.bind(target.state);
    target.state.verify=async()=>{
      await db.exec("INSERT INTO machine_development VALUES('changed','{}')");
      return verify();
    };
    await refuses("source_changed");
    expect((await target.state.query("SELECT phase FROM management_authority"))[0]?.phase).toBe("frozen");
  }finally{
    await source.state.close();await target.state.close();
    await rm(root,{recursive:true,force:true,maxRetries:4});
  }
});

test("activation binds the actual store location and rejects same-sized corruption after restart",async()=>{
  const root=await mkdtemp(join(tmpdir(),"mao-activation-"));
  const targetRoot=join(root,"target");
  const source=createAsyncStorageProviders({root,env:{} as NodeJS.ProcessEnv});
  const open=(env:NodeJS.ProcessEnv)=>createAsyncStorageProviders({root:targetRoot,env});
  const target=open({} as NodeJS.ProcessEnv);
  try{
    const db=AsyncProviderStateDatabase.from(source.state);
    const ledger=new CommandLedger(db);
    const digest=await source.blob.put(new TextEncoder().encode("original"));
    await ledger.freeze((await ledger.status()).epoch);
    const result=await migrateStorage({root,target,asyncTarget:true});
    await target.state.close();
    const reopened=open({} as NodeJS.ProcessEnv);
    const other=open({MAO_VAULT_PATH:join(root,"other.json")} as NodeJS.ProcessEnv);
    try{
      const next=new CommandLedger(AsyncProviderStateDatabase.from(reopened.state));
      const proof={oldWriterIsolated:true,continuityVerified:true};
      const activate=()=>acceptAuthority(next,result.receipt!,proof,reopened);
      expect(other.locationDigest).not.toBe(reopened.locationDigest);
      await expect(acceptAuthority(next,result.receipt!,proof,other)).rejects.toMatchObject({code:"MANAGEMENT_RECOVERY_REQUIRED"});
      const path=reopened.blob.blobPath(digest);
      await Bun.write(path,"modified");
      await expect(activate()).rejects.toMatchObject({code:"MANAGEMENT_RECOVERY_REQUIRED"});
      expect((await next.status()).phase).toBe("frozen");
      await Bun.write(path,"original");
      expect(await activate()).not.toBe(result.receipt!.epoch);
    }finally{await reopened.state.close();await other.state.close();}
  }finally{
    await source.state.close();await target.state.close();
    await rm(root,{recursive:true,force:true,maxRetries:4});
  }
});

test("provider projection rejects conflicting profiles, missing credentials and unproven run plans before import",async()=>{
  const root=await mkdtemp(join(tmpdir(),"mao-projection-"));
  const source=createAsyncStorageProviders({root,env:{} as NodeJS.ProcessEnv});
  const target=createAsyncStorageProviders({root:join(root,"target"),env:{} as NodeJS.ProcessEnv});
  const local=new SqliteStore(join(root,"factory.db"),join(root,"factory.db"));
  try{
    const system=local.createBusinessSystem({name:"Migration"});
    const profile=local.saveHarnessProfile({role:"operator",runtime:"codex",id:"operator:source",model:"model-a",
      mode:"session",baseUrl:"",secretRef:"vault://secret/test"});
    local.createBusinessUnit({id:"work",name:"Work",kind:"operator",status:"ready",profileId:profile.id,businessSystemId:system.id,metadata:{}});
    const run=local.createBusinessRun(system.id)!;
    const db=AsyncProviderStateDatabase.from(source.state);
    const provider=await AsyncBusinessStore.open(db);
    await provider.saveHarnessProfile({id:profile.id,runtime:profile.runtime,role:profile.role,model:"model-b"});
    await freezeAuthority(new CommandLedger(db));
    const reject=async(reason:string)=>{
      await expect(migrateStorage({root,asyncTarget:true,target})).rejects.toMatchObject({code:"MIGRATE_UNSUPPORTED",detail:{reason}});
      expect(await target.state.query("SELECT name FROM sqlite_schema WHERE type='table' AND name='management_authority'")).toEqual([]);
      expect(readActiveStoragePointer(root)).toBeUndefined();
    };
    await reject("provider_profile_conflict");
    await db.exec("DELETE FROM async_harness_profiles");
    await reject("source_secret_missing");
    await source.secret.put("vault://secret/test","synthetic");
    await db.query("INSERT INTO async_business_run_plans VALUES(?, '[]',1)").run(run.id);
    await reject("provider_plan_conflict");
    await db.exec("DELETE FROM async_business_run_plans");
    await db.query("UPDATE business_run_graphs SET edges=? WHERE run_id=?").run('[{"source":"work","target":"work"}]',run.id);
    await reject("run_graph_invalid");
    await db.exec("DELETE FROM business_run_graphs");
    await reject("run_graph_missing");
    expect(local.listHarnessProfiles()[0].model).toBe("model-a");
  }finally{
    local.close();
    await source.state.close();await target.state.close();
    await rm(root,{recursive:true,force:true,maxRetries:4});
  }
});

test("frozen storage cutover preserves Foreman history and CAS, renews authority and invalidates host and Git grants", {timeout:120_000}, async()=>{
  const sourceRoot=await mkdtemp(join(tmpdir(),"mao-cutover-src-"));
  const targetRoot=await mkdtemp(join(tmpdir(),"mao-cutover-dst-"));
  const split=process.env.MAO_MIGRATION_SPLIT==="1";
  const dbPath=join(sourceRoot,split?"business.db":"factory.db");
  const warehouse=Context.open(sourceRoot);
  await Bun.write(join(sourceRoot,"material.txt"),"frozen warehouse bytes");
  const bean=await warehouse.warehouse.add({type:"note.text@1.0",files:{"note.txt":join(sourceRoot,"material.txt")}});
  warehouse.warehouse.sealMany([[bean.id,{chars:22}]],null,"sha256:"+"a".repeat(64));
  warehouse.close();
  const legacy=new SqliteStore(dbPath,join(sourceRoot,"factory.db"));
  const system=legacy.createBusinessSystem({name:"Cutover"});
  const session=await createForemanConversation(legacy.db,legacy.timestamp(),"History",{businessSystemId:system.id});
  const ref="vault://secret/"+randomUuid();
  const profile={runtime:"claude-code",mode:"session",model:"fixture-only",interfaceType:"anthropic" as const,
    baseUrl:"https://example.invalid",executionMode:"trusted_container" as const,image:"fixture-image",
    imageOrigin:"pinned" as const,contextTokens:54321,maxTurns:7,network:"none",secretRef:ref};
  legacy.saveHarnessProfile({...profile,role:"foreman",id:"foreman:first"});
  const activeProfile=legacy.saveHarnessProfile({...profile,role:"foreman",id:"foreman:release"});
  const operator=legacy.saveHarnessProfile({...profile,role:"operator",id:"operator:release"});
  legacy.setPlatformRecord(activeForemanProfileKey,{id:activeProfile.id});
  legacy.clearForemanSessions();
  const reset=legacy.db.query("SELECT value FROM business_sequences WHERE name='foreman_session_reset'").get()!;
  new RuntimeRevisionStore(legacy);
  legacy.db.query("INSERT INTO runtime_permission_grants VALUES (?,?,?,?,?,?,?,?,?,?,?,?)")
    .run("g","s","r","c",system.id,"first","u",'{"scope":"verified"}',"digest","test","admin",legacy.timestamp());
  for(const id of ["first","last"])legacy.createBusinessUnit({id,businessSystemId:system.id,name:id,kind:"operator",
    profileId:operator.id,status:"ready",metadata:{}});
  const edges=[{source:"first",target:"last"}];
  legacy.updateBusinessSystemMetadata(system.id,{graph:{edges}});
  const paused=legacy.createBusinessRun(system.id,"manual",{},[],false)!;
  const queued=legacy.createBusinessRun(system.id,"manual",{},[],true)!;
  legacy.updateBusinessSystemMetadata(system.id,{graph:{edges:[]}});
  const catalog=localCatalog(legacy.db,system.id);
  const pinned=legacy.createBusinessSystem({name:"Pinned"});
  const project=legacy.createIntake({name:"Before conversion",business_system_id:pinned.id});
  const station=legacy.createBusinessUnit({id:"sealed",businessSystemId:pinned.id,projectId:project.id,
    name:"Order",kind:"operator",status:"ready",metadata:{operator_mode:"script",script:{language:"javascript",source:"// PUBLISHED"}}});
  const draft=legacy.changeGraphRelease(pinned.id,{kind:"draft",graph:{nodes:[{id:station.id,type:"operator"}],edges:[]}});
  expect(legacy.changeGraphRelease(pinned.id,{kind:"publish",id:draft.release!.id}).release?.id).toBe(draft.release!.id);
  const frozenRun=legacy.createBusinessRun(pinned.id)!;
  legacy.updateBusinessUnitScript(pinned.id,station.id,"// LATER","foreman");
  legacy.close();
  const source=createAsyncStorageProviders({root:sourceRoot,env:{BUSINESS_DB_PATH:dbPath} as NodeJS.ProcessEnv});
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
    await source.secret.put(ref,"synthetic-cutover");
    const authority=await ledger.status();
    const pending=await ledger.run({scope:"orders",operation:"test",actor:"foreman",requestId:"first",input:{}},
      async ctx=>({result:await ctx.effect({kind:"delivery",target:"test",payload:{}})}));
    const push=async(requestId:string)=> (await ledger.run({scope:"git:fixture",operation:"git.push",actor:"administrator",requestId,input:{}},
      async ctx=>({result:await ctx.effect({kind:"git.push",target:"fixture",payload:{requestId}})}))).result;
    const unsent=await push("unsent"),historical=await push("historical"),sent=await push("sent");
    await db.query("UPDATE management_effects SET authority_epoch='old' WHERE effect_id=?").run(historical);
    await ledger.claimEffect(sent,{kind:"git.push",target:"fixture",payload:{requestId:"sent"}},async()=>{});
    const options={root:sourceRoot,target,asyncTarget:true as const};
    await expect(migrateStorage(options)).rejects.toMatchObject({code:"MIGRATE_UNSUPPORTED",detail:{reason:"management_not_frozen"}});
    expect(readActiveStoragePointer(sourceRoot)).toBeUndefined();
    await ledger.freeze(authority.epoch);
    await source.state.close();
    const result=await migrateStorage(options);
    expect(result.switched).toBe(true);
    expect(result.requiresActivation).toBe(true);
    expect(result.consolidated).toBe(split);
    expect(result.blobs.count).toBeGreaterThanOrEqual(2);
    const dst=AsyncProviderStateDatabase.from(target.state);
    const probe=live?sqlWriterIdentity:undefined;
    const next=new CommandLedger(dst,probe);
    const status=await next.status();
    expect(status.phase).toBe("frozen");
    expect(status.epoch).not.toBe(authority.epoch);
    expect(await dst.query("SELECT name FROM foreman_conversations WHERE id=?").get(session)).toMatchObject({name:"History"});
    expect(await dst.query("SELECT name FROM business_systems WHERE id=?").get(system.id)).toMatchObject({name:"Cutover"});
    expect((await loadRepository(dst,"fixture")).grants).toEqual([]);
    expect(await dst.query("SELECT state FROM management_effects WHERE effect_id=?").get(pending.result)).toMatchObject({state:"uncertain"});
    expect(await dst.query("SELECT state FROM management_effects WHERE effect_id=?").get(unsent)).toMatchObject({state:"cancelled"});
    for(const id of [historical,sent])expect(await dst.query("SELECT state FROM management_effects WHERE effect_id=?").get(id)).toMatchObject({state:"uncertain"});
    expect(await dst.query("SELECT digest FROM payload_files WHERE bean_id=?").get(bean.id)).toMatchObject({digest:bean.payload[0].digest});
    expect(new TextDecoder().decode(await target.blob.get(bean.payload[0].digest))).toBe("frozen warehouse bytes");
    expect(Number((await dst.query("SELECT expires_at FROM execution_invites").get())!.expires_at)).toBe(0);
    const transferred=new ResourceManager(next,target.blob);
    expect(new TextDecoder().decode((await transferred.files(revision.revisionId)).get("main.ts"))).toBe("export const orders = 1;");
    expect(await target.secret.get(ref)).toBe("synthetic-cutover");
    expect(JSON.stringify(result)).not.toContain("synthetic-cutover");
    const receipt=await freezeAuthority(next);
    expect(result.receipt).toEqual(receipt);
    expect(receipt.format).toBe("mao.frozen-authority/2");
    expect(JSON.stringify(result)).not.toContain(ref);
    const proof={oldWriterIsolated:true,continuityVerified:true};
    const activate=()=>acceptAuthority(next,result.receipt!,proof,target);
    const blocked=async(work=activate)=>{
      await expect(work()).rejects.toMatchObject({code:"MANAGEMENT_RECOVERY_REQUIRED"});
      expect((await next.status()).phase).toBe("frozen");
    };
    await blocked(()=>acceptAuthority(next,receipt,proof));
    await blocked(()=>acceptAuthority(next,{...receipt,format:"mao.frozen-authority/1"},proof,target));
    await blocked(()=>acceptAuthority(next,receipt,proof,{...target,locationDigest:"different"}));
    await target.secret.put(ref,"changed-after-copy");
    await blocked();
    await target.secret.delete(ref);
    await blocked();
    await target.secret.put(ref,"synthetic-cutover");
    const saved=await target.blob.get(revision.treeDigest);
    await target.blob.remove!(revision.treeDigest);
    await blocked();
    await target.blob.put(saved);
    await activate();
    const business=await AsyncBusinessStore.open(dst);
    expect((await business.getBusinessSystem(system.id))?.name).toBe("Cutover");
    expect((await business.createBusinessSystem({name:"New production"})).name).toBe("New production");
    const profiles=await business.listHarnessProfiles(dst,false);
    expect(profiles.map(p=>p.id)).toEqual([activeProfile.id,"foreman:first",operator.id]);
    expect(profiles[0]).toMatchObject({model:"fixture-only",execution_mode:"trusted_container",image_origin:"pinned",
      context_tokens:54321,max_turns:7,api_key_configured:true,updated_at:activeProfile.updatedAt});
    expect(await business.getHarnessProfileSecretRef(operator.id)).toBe(ref);
    expect((await providerCatalog(dst,system.id,false)).resourcesDigest).toBe(catalog.resourcesDigest);
    expect((await business.getPlatformRecord("foreman_session_reset"))?.value.queueSeq).toBe(reset.value);
    expect(await business.getBusinessRunPlan(paused.id)).toEqual({edges,dispatchAllowed:false});
    expect(await business.getBusinessRunPlan(queued.id)).toEqual({edges,dispatchAllowed:true});
    expect(await business.listRecoverableBusinessRunIds()).toEqual([queued.id]);
    expect(await dst.query("SELECT grant_json FROM runtime_permission_grants WHERE id='g'").get())
      .toEqual({grant_json:'{"scope":"verified"}'});
    const afterCutover=await business.createBusinessRun({businessSystemId:pinned.id,dispatch:false});
    for(const run of [frozenRun,afterCutover!]){
      const [work]=await business.listUnitRuns(run.id);
      const bound=await business.prepareUnitExecution(work);
      expect(bound?.unit.metadata.script).toMatchObject({source:"// PUBLISHED"});
      expect(run.metadata.publishedReleaseId).toBe(frozenRun.metadata.publishedReleaseId);
    }
    const active=new CommandLedger(dst,probe);
    await active.open();
    const worker=new ExecutionLedger({db:dst,authorityEpoch:tx=>active.authority(tx)});
    await worker.start();
    expect((await worker.bindings())[0]).toMatchObject({resourceId:"account",version:2,revoked:true});
    expect(worker.localOwner.grantVersion).toBeGreaterThan(execution.localOwner.grantVersion);
    expect(worker.localOwner.authorityEpoch).not.toBe(execution.localOwner.authorityEpoch);
    const peers=[0,1].map(()=>createAsyncStorageProviders({root:targetRoot,env}));
    try {
      const other=peers.map(p=>new CommandLedger(AsyncProviderStateDatabase.from(p.state),probe));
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
