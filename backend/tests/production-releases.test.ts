import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createAsyncApp } from "../src/async-server";
import { createApp } from "../src/server";
import { AsyncBusinessStore } from "../src/async-db";
import { AsyncProviderStateDatabase } from "../src/state-database";
import { BunSqliteStateProvider } from "../src/storage-bun-sql";
import { decodePinnedMachine, pinnedMachineSource, recordExecutionHistory, unitIdentity } from "../src/production-lineage";
import { fingerprint } from "../src/management-command";
import type { Allocation } from "../src/execution-model";

test("production publication and rollback fence graph and resources and preserve running versions on both stores", {timeout:30000}, async()=>{
  for(const mode of ["sync","async"]) {
    const root=mkdtempSync(join(tmpdir(),"mao-publication-"));
    const app=mode==="sync"?createApp({storageRoot:root,dbPath:":memory:",legacyPath:":memory:",dispatchWork:false}):
      createAsyncApp({root,env:{MAO_STORAGE_MODE:"local",MAO_SQLITE_DSN:"sqlite://:memory:"},dispatchers:{}});
    try {
      const store=await app.store;
      const system=await store.createBusinessSystem({name:"Offline"});
      const businessId=system.id;
      const project="dbPath" in store?store.createIntake({name:"project",business_system_id:businessId}):
        await store.createProject({name:"project",businessSystemId:businessId});
      const unit=await store.createBusinessUnit({id:"release-operator",name:"Operator",businessSystemId:businessId,projectId:project.id,
        kind:"operator",status:"ready",metadata:{privateNote:"DO-NOT-COPY"}});
      const api=async(suffix:string,body?:object)=>{
        const response=await app.fetch(new Request("http://localhost/api/v1/releases"+suffix,
          body?{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)}:{}));
        return {status:response.status,data:await response.json()};
      };
      const view=async()=>{
        const response=await api("?businessId="+businessId);
        expect(response.status).toBe(200);
        expect(JSON.stringify(response.data)).not.toContain("DO-NOT-COPY");
        return response.data;
      };
      const request=async(requestId:string)=>{
        const state=await view();
        return {businessId,requestId,expectedRevision:state.baseRevision,expectedResources:state.resourcesDigest};
      };
      const draft=async(label:string)=>{
        const graph={nodes:[{id:unit.id,type:"operator",label}],edges:[]};
        const result=await store.changeGraphRelease(businessId,{kind:"draft",graph});
        return result.release!.id;
      };
      const first=await draft("A"),command=await request("publish-A");
      const published=await api("/"+first+"/publish",command);
      expect(published).toMatchObject({status:200,data:{replay:false,publication:{action:"publish",graphId:first}}});
      expect(await api("/"+first+"/publish",command)).toMatchObject({status:200,data:{replay:true}});
      expect(await api("/"+first+"/rollback",command)).toMatchObject({status:409,data:{code:"MANAGEMENT_REQUEST_REUSED"}});
      const second=await draft("B");
      const next=await request("publish-B");
      const run=async()=>"dbPath" in store?store.createBusinessRun(businessId)!:store.createBusinessRun({businessSystemId:businessId});
      const before=await run();
      const history=async(id:string)=>JSON.parse((await store.db.query("SELECT manifest FROM management_releases WHERE run_id=?").get(id))!.manifest);
      expect((await history(before.id)).publicationId).toBe(published.data.publication.publicationId);
      // An interrupted insert must not advance either the real graph pointer or a derived view.
      await store.db.exec("CREATE TRIGGER reject_publication BEFORE INSERT ON production_publications BEGIN SELECT RAISE(ABORT,'interrupted'); END");
      expect((await api("/"+second+"/publish",next)).status).toBeGreaterThanOrEqual(400);
      expect((await view()).active.graphId).toBe(first);
      expect((await store.listGraphReleases(businessId))?.items.find(item=>item.id===second)?.status).toBe("draft");
      await store.db.exec("DROP TRIGGER reject_publication");
      expect((await api("/"+second+"/publish",next)).status).toBe(200);
      expect(await api("/"+first+"/rollback",{...next,requestId:"stale"})).toMatchObject({status:409,data:{code:"GRAPH_RELEASE_STALE"}});
      const middle=await run();
      expect((await history(middle.id)).graphRelease).toBe(second);
      const rollback=await request("rollback-A");
      const staleDraft=await draft("C");
      await store.db.query("INSERT INTO operator_skill_heads(unit_id,skill_key,version_id,generation) VALUES(?,?,?,?)")
        .run(unit.id,"a",fingerprint("new-skill"),1);
      expect((await view()).resourcesChanged).toBe(true);
      expect(await api("/"+first+"/rollback",rollback)).toMatchObject({status:409,data:{code:"PRODUCTION_RESOURCES_MOVED"}});
      expect(await api("/"+first+"/rollback",await request("rollback-A2")))
        .toMatchObject({status:409,data:{code:"PRODUCTION_ROLLBACK_REVALIDATION_REQUIRED"}});
      for (const [id,action] of [[first,"rollback"],[staleDraft,"publish"]]) {
        const path="http://localhost/api/v1/business-systems/"+businessId+"/graph/releases/"+id+"/"+action;
        const result=await app.fetch(new Request(path,{method:"POST",headers:{"content-type":"application/json"},body:"{}"}));
        expect(result.status).toBe(409);
        expect(await result.json()).toMatchObject({code:"GRAPH_RELEASE_STALE"});
      }
      await store.db.query("DELETE FROM operator_skill_heads WHERE unit_id=?").run(unit.id);
      const restored=await api("/"+first+"/rollback",rollback);
      expect(restored).toMatchObject({status:200,data:{publication:{action:"rollback",rollbackOf:first,baseId:second}}});
      const after=await run();
      expect((await history(after.id)).publicationId).toBe(restored.data.publication.publicationId);
      expect((await history(middle.id)).graphRelease).toBe(second);
      expect((await history(before.id)).graphRelease).toBe(first);
      expect((await view()).publications).toHaveLength(3);
      expect((await api("/"+second+"/publish",next)).data.replay).toBe(true);
      expect((await view()).active.publicationId).toBe(restored.data.publication.publicationId);
    } finally {await app.shutdown();rmSync(root,{recursive:true,force:true,maxRetries:3});}
  }
});

test("frozen publication conflicts preserve one sanitized draft across legacy and management requests",async()=>{
  for(const mode of ["sync","async"]) {
    const root=mkdtempSync(join(tmpdir(),"mao-stale-publication-"));
    const app=mode==="sync"?createApp({storageRoot:root,dbPath:":memory:",legacyPath:":memory:",dispatchWork:false}):
      createAsyncApp({root,env:{MAO_STORAGE_MODE:"local",MAO_SQLITE_DSN:"sqlite://:memory:"},dispatchers:{}});
    try {
      const store=await app.store;
      const businessId=(await store.createBusinessSystem({name:"Review"})).id;
      const unit=await store.createBusinessUnit({id:"operator",kind:"operator",name:"Worker",businessSystemId:businessId,
        status:"ready",metadata:{}});
      const api=async(path:string,data?:object)=>{
        const r=await app.fetch(new Request("http://localhost/api/v1/"+path,data?{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(data)}:{}));
        return {status:r.status,data:await r.json() as any};
      };
      const base="business-systems/"+businessId+"/graph/releases";
      const graph=(label:string)=>({graph:{nodes:[{id:unit.id,type:"operator",label}],edges:[],accountId:"PRIVATE-ACCOUNT",
        note:"Bearer synthetic-private-value"}});
      const a=(await api(base,graph("A"))).data.id;
      const b=(await api(base,graph("B"))).data.id;
      const current=(await api("releases?businessId="+businessId)).data;
      const command={businessId,requestId:"publish",expectedRevision:current.baseRevision,expectedResources:current.resourcesDigest};
      expect((await api("releases/"+a+"/publish",{...command,requestId:"bad",expectedRevision:"invented"})).status).toBe(409);
      expect((await api("conflicts")).data.conflicts).toHaveLength(0);
      expect((await api("releases/"+a+"/publish",command)).status).toBe(200);
      const conflict=await api("releases/"+b+"/publish",{...command,requestId:"another"});
      expect(conflict).toMatchObject({status:409,data:{code:"GRAPH_RELEASE_STALE",status:"conflict"}});
      const {conflictId,candidate}=conflict.data;
      expect(await api(base+"/"+b+"/publish",{})).toMatchObject({status:409,data:{conflictId,candidate}});
      expect((await api("conflicts")).data.conflicts).toMatchObject([{id:conflictId,candidates:[candidate],generation:1}]);
      const proposal=JSON.parse((await api("revisions/"+candidate+"?path=proposal.json")).data.files["proposal.json"]);
      expect(proposal).toMatchObject({operation:"publish",read:{draft:b},proposal:{nodes:[{label:"B"}]}});
      expect(JSON.stringify(proposal)).not.toContain("PRIVATE-ACCOUNT");
      expect(JSON.stringify(proposal)).not.toContain("synthetic-private-value");
      const another=(await api(base,graph("C"))).data.id;
      expect(await api(base+"/"+another+"/publish",{})).toMatchObject({status:409,data:{conflictId}});
      expect((await api("conflicts")).data.conflicts[0].candidates).toHaveLength(2);
      expect((await api("business-systems/"+businessId+"/graph",graph("D"))).status).toBe(409);
      expect((await store.listGraphReleases(businessId))?.activeReleaseId).toBe(a);
      expect((await store.listGraphReleases(businessId))?.items.find(row=>row.id===b)?.status).toBe("draft");
    } finally {await app.shutdown();rmSync(root,{recursive:true,force:true,maxRetries:3});}
  }
});

test("frozen Machine sources and failed attempts retain verified checkpoint and reconciliation lineage", async()=>{
  const db=AsyncProviderStateDatabase.from(new BunSqliteStateProvider({dsn:"sqlite://:memory:"}));
  const store=await AsyncBusinessStore.open(db);
  try {
    const sourceRef="cas://"+fingerprint("source");
    const definition={entrypoint:"index.ts",sourceRef,access:"system"};
    const machine=unitIdentity({id:"M",name:"Machine",status:"ready",kind:"machine",businessSystemId:"B",
      metadata:{authoredMachine:definition},machineRef:sourceRef,createdAt:"",updatedAt:""});
    const value={format:"mao.run-release/1",machines:[machine]};
    const row={release_id:fingerprint(value),manifest:JSON.stringify(value)};
    await db.query("INSERT INTO management_releases(run_id,business_id,release_id,manifest,created_at) VALUES(?,?,?,?,?)")
      .run("R","B",row.release_id,row.manifest,"now");
    expect(await pinnedMachineSource(db,"R","M")).toBe(sourceRef);
    expect(await pinnedMachineSource(db,"R","missing")).toBeUndefined();
    expect(decodePinnedMachine(row,"M")).toMatchObject({definitionDigest:fingerprint({...definition,sourceRef:null})});
    expect(()=>decodePinnedMachine({...row,manifest:row.manifest.replace("index.ts","other.ts")},"M")).toThrow("PRODUCTION_RELEASE_CORRUPT");
    const task:Allocation={
      attempt:2,createdAt:0,updatedAt:5,state:"failed",spec:{runId:"R",unitRunId:"U",scope:"B",machineId:"M",
        taskId:"T",action:"machine.call",releaseId:"V",inputs:[],recoveryClass:"checkpointable",requirements:{cpu:1,memoryMiB:64,
          capabilities:[],bindings:[]},operation:{kind:"machine",entrypoint:"index.ts"}},
      authority:{hostId:"H",nodeId:"N",nodeGeneration:1,connectionGeneration:1,authorityEpoch:"E",grantVersion:1,
        allocationId:"A2",fencingToken:42,attempt:2,taskId:"T",grants:{}},
      checkpoint:{id:"C",taskId:"T",releaseId:"V",format:"mao.machine/1",inputs:[],stateDigest:fingerprint("state"),
        completed:1,sourceAllocationId:"A1",sourceGeneration:1,sealedAt:3,digest:fingerprint("cp"),status:"adopted",adoptedBy:"A2"},
      reconciliation:{allocationId:"A1",checkpointId:"C",evidenceRef:"proof-1",confirmedAt:4}
    };
    for(let n=0;n<2;n++) await recordExecutionHistory(db,task);
    const links=await db.query("SELECT source_id,target_id,relation FROM management_lineage").all();
    expect(links).toContainEqual({source_id:"allocation:A1",target_id:"checkpoint:C",relation:"sealed"});
    expect(links).toContainEqual({source_id:"checkpoint:C",target_id:"allocation:A2",relation:"adopted"});
    expect(links).toContainEqual({source_id:"allocation:A1",target_id:"proof-1",relation:"reconciled"});
    expect(links.filter(row=>row.relation==="failed")).toHaveLength(1);
    expect(links.some(row=>row.relation==="receipt")).toBe(false);
  } finally {await store.close();}
});
