import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createAsyncApp } from "../src/async-server";
import { createApp } from "../src/server";
import { AsyncBusinessStore } from "../src/async-db";
import { AsyncProviderStateDatabase } from "../src/state-database";
import { BunSqliteStateProvider } from "../src/storage-bun-sql";
import { decodePinnedMachine, link, machineProductHistory, pinnedMachineSource, recordExecutionHistory, unitIdentity } from "../src/production-lineage";
import { traceLineage } from "../src/lineage-query";
import { fingerprint } from "../src/management-command";
import type { Allocation } from "../src/execution-model";
import { OperatorSkills } from "../src/operator-skills";
import { productionReleases } from "../src/production-releases";

test("explicit publication pins script, Machine and skill versions on both stores and rechecks grants on claim",async()=>{
  for(const mode of ["sync","async"]) {
    const root=mkdtempSync(join(tmpdir(),"mao-sealed-publication-"));
    const app=mode==="sync"?createApp({storageRoot:root,dbPath:":memory:",legacyPath:":memory:",dispatchWork:false}):
      createAsyncApp({root,env:{MAO_STORAGE_MODE:"local",MAO_SQLITE_DSN:"sqlite://:memory:"},dispatchers:{}});
    try {
      const store=await app.store;
      const {id:system}=await store.createBusinessSystem({name:"Pinned"});
      const project="dbPath" in store?store.createIntake({name:"project",business_system_id:system}):
        await store.createProject({name:"project",businessSystemId:system});
      const unit=await store.createBusinessUnit({id:"sealed-operator",name:"Operator",businessSystemId:system,projectId:project.id,
        kind:"operator",status:"ready",metadata:{operator_mode:"script",script:{language:"javascript",source:"// ORIGINAL"}}});
      const sourceRef="cas://"+await app.storage.blob.put(new TextEncoder().encode("original program"));
      const other="cas://"+await app.storage.blob.put(new TextEncoder().encode("later program"));
      const machine=await store.createBusinessUnit({id:"sealed-machine",name:"Machine",businessSystemId:system,projectId:project.id,
        kind:"machine",status:"ready",machineRef:sourceRef,metadata:{authoredMachine:{entrypoint:"main.ts",sourceRef,access:"system"}}});
      const skills=new OperatorSkills(store.db,app.storage.blob,()=>new Date().toISOString());
      const scope={unitId:unit.id,businessSystemId:system,runId:"source",unitRunId:"source-unit",attempt:1};
      const save=async(content:string)=>{
        const result=await skills.mailbox(scope,"operator.skill.save",{key:"render",summary:"render",applicability:"text",
          files:[{path:"main.ts",content}]},async()=>{},v=>v) as {versionId:string};
        await store.db.query("UPDATE operator_skill_heads SET version_id=?,generation=generation+1 WHERE unit_id=? AND skill_key='render'")
          .run(result.versionId,unit.id);
        return result.versionId;
      };
      const original=await save("// approved skill");
      await store.db.query("INSERT INTO business_resource_grants(unit_id,binding_name,kind,resource_id,updated_at) VALUES(?,?,?,?,?)")
        .run(unit.id,"editor","secret","private-alias","1");
      const graph={nodes:[{id:unit.id,type:"operator"}],edges:[]};
      const draft=await store.changeGraphRelease(system,{kind:"draft",graph});
      const graphId=draft.release!.id;
      expect((await store.changeGraphRelease(system,{kind:"publish",id:graphId})).release?.id).toBe(graphId);
      expect(JSON.stringify(await productionReleases(store,system))).not.toContain("ORIGINAL");
      const create=async()=>"dbPath" in store?store.createBusinessRun(system)!:store.createBusinessRun({businessSystemId:system});
      const queued=await create();
      await store.updateBusinessUnitScript(system,unit.id,"// CHANGED","foreman");
      await store.db.query("UPDATE business_units SET machine_ref=?,metadata=? WHERE id=?").run(other,
        JSON.stringify({...machine.metadata,authoredMachine:{entrypoint:"main.ts",sourceRef:other,access:"system"}}),machine.id);
      await save("// replacement skill");
      const next=await create();
      for(const run of [queued,next]) {
        const [work]=await store.listUnitRuns(run.id);
        const bound="dbPath" in store?store.publishedExecutionUnit(run.id,store.getBusinessUnit(unit.id)!):
          (await store.prepareUnitExecution(work))!.unit;
        expect(bound.metadata.script).toMatchObject({source:"// ORIGINAL"});
        const receipt=await store.db.query<{manifest:string;release_id:string}>("SELECT * FROM management_releases WHERE run_id=?").get(run.id);
        expect(receipt!.manifest).not.toContain("ORIGINAL");
        expect(decodePinnedMachine(receipt,machine.id)?.sourceRef).toBe(sourceRef);
        for(const attempt of [1,2]) {
          const selected=await skills.select({...scope,runId:run.id,unitRunId:work.id,attempt},false);
          expect(selected.map(item=>[item.version.id,item.trial])).toEqual([[original,false]]);
        }
      }
      expect((await store.claimUnitRun(queued.id,unit.id,"current"))?.status).toBe("running");
      await store.db.query("UPDATE business_resource_grants SET revoked_at='2' WHERE unit_id=?").run(unit.id);
      await expect(create()).rejects.toThrow("PRODUCTION_RELEASE_GRANT_CHANGED");
      await expect((async()=>store.claimUnitRun(next.id,unit.id,"revoked"))()).rejects.toThrow("PRODUCTION_RELEASE_GRANT_CHANGED");
      expect((await store.listUnitRuns(next.id))[0].status).toBe("queued");
      await store.db.query("UPDATE business_resource_grants SET revoked_at=NULL WHERE unit_id=?").run(unit.id);
      await store.db.query("DELETE FROM management_releases WHERE run_id=?").run(next.id);
      await expect((async()=>store.claimUnitRun(next.id,unit.id,"lost"))()).rejects.toThrow("PRODUCTION_RELEASE_UNAVAILABLE");
      await store.db.query("DELETE FROM production_release_seals WHERE graph_id=?").run(graphId);
      await expect(create()).rejects.toThrow("PRODUCTION_RELEASE_UNAVAILABLE");
      expect((await store.db.query("SELECT id FROM business_runs WHERE business_system_id=?").all(system))).toHaveLength(2);
    } finally {await app.shutdown();rmSync(root,{recursive:true,force:true,maxRetries:3});}
  }
});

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
    expect(links.some(row=>row.relation==="fulfilled")).toBe(false);
    await recordExecutionHistory(db,{...task,state:"completed",result:fingerprint("receipt")});
    const graph=await traceLineage(db,new URLSearchParams({resourceId:"task:T",depth:"4",direction:"upstream"}));
    expect(graph.edges).toContainEqual({source_id:"allocation:A2",target_id:"task:T",relation:"fulfilled"});
    expect(graph.edges).toContainEqual({source_id:"host:H",target_id:"allocation:A2",relation:"executed"});
    expect(graph.edges).toContainEqual({source_id:"allocation:A1",target_id:"checkpoint:C",relation:"sealed"});
  } finally {await store.close();}
});

test("both lineage APIs page directed paths, stop at shared hosts and bound cycles without inventing producers",async()=>{
  for(const mode of ["sync","async"]) {
    const root=mkdtempSync(join(tmpdir(),"mao-lineage-"));
    const app=mode==="sync"?createApp({storageRoot:root,dbPath:":memory:",legacyPath:":memory:",dispatchWork:false}):
      createAsyncApp({root,env:{MAO_STORAGE_MODE:"local",MAO_SQLITE_DSN:"sqlite://:memory:"},dispatchers:{}});
    try {
      const store=await app.store;
      const put=async(source:string,target:string,kind:string)=>{
        const write=link("sqlite",source,target,kind);
        await store.db.query(write.sql).run(...write.args);
      };
      const path="http://localhost/api/v1/lineage?resourceId=";
      const get=async(id:string,query="")=>{
        const response=await app.fetch(new Request(path+encodeURIComponent(id)+query));
        expect(response.status).toBe(200);
        return response.json();
      };
      const business=await store.createBusinessSystem({name:"trace"});
      const project="dbPath" in store?store.createIntake({name:"project",business_system_id:business.id}):
        await store.createProject({name:"project",businessSystemId:business.id});
      await store.createBusinessUnit({id:"unit",businessSystemId:business.id,projectId:project.id,kind:"operator",name:"unit",status:"ready",metadata:{}});
      const input={projectId:project.id,kind:"sample",ref:"material://business-alias",recordType:"material" as const,metadata:{},status:"sealed"};
      const material="dbPath" in store?store.recordBusinessArtifact(input):await store.createArtifact(input);
      const run="dbPath" in store?store.createBusinessRun(business.id,"manual",{},[material.ref])!:
        await store.createBusinessRun({businessSystemId:business.id,inputs:[material.ref]});
      const node="run:"+run.id;
      expect((await get(node)).edges).toContainEqual({source_id:"artifact:"+material.id,target_id:node,relation:"consumed"});
      expect(JSON.stringify(await get(node))).not.toContain("business-alias");
      const digest=fingerprint("file");
      for(const write of machineProductHistory("sqlite",{...material,id:"product",files:[{digest,ref:"cas://"+digest},
        {digest,ref:"cas://"+fingerprint("forged")}]},[{record:material},{record:material},{}]))
        await store.db.query(write.sql).run(...write.args);
      await put(node,"artifact:product","produced");
      await put(node,"host:shared","location");
      await put("host:shared","allocation:unrelated","executed");
      await put("run:unrelated","host:shared","location");
      await put(node,"artifact:sibling","produced");
      const direct=await get("artifact:product");
      expect(direct.edges).toHaveLength(3);
      expect(direct.boundary).toBe("depth");
      const upstream=await get("artifact:product","&direction=upstream&depth=4");
      expect(upstream.edges).toContainEqual({source_id:"artifact:"+material.id,target_id:"artifact:product",relation:"derived"});
      expect(JSON.stringify(upstream)).not.toContain("sibling");
      expect(JSON.stringify(upstream)).not.toContain("cas://");
      expect((await get("artifact:product","&direction=downstream&depth=4")).edges).toEqual([
        {source_id:"artifact:product",target_id:"cas://"+digest,relation:"file"}]);
      expect(JSON.stringify(await get(node,"&depth=8"))).not.toContain("unrelated");
      await put("A","B","parent");await put("B","C","parent");await put("C","A","parent");
      const all=await get("A","&depth=8");
      expect(all.edges).toHaveLength(3);
      expect(all.truncated).toBe(false);
      const page=await get("A","&depth=8&limit=2");
      expect(page.truncated).toBe(true);
      const more="A&depth=8&limit=2&cursor="+encodeURIComponent(page.nextCursor);
      const last=await (await app.fetch(new Request(path+more))).json();
      expect([...page.edges,...last.edges]).toEqual(all.edges);
      expect(last.nextCursor).toBeNull();
      await put("C","D","parent");
      for(const query of [more,"A&depth=9","A&depth=-1","A&direction=all","A&limit=257","A&cursor=bad","A&depth=2&depth=3"])
        expect((await app.fetch(new Request(path+query))).status).toBe(409);
      expect((await app.fetch(new Request(path+"A",{headers:{"x-mao-host":"worker"}}))).status).toBe(403);
      expect((await app.fetch(new Request("http://outside.invalid/api/v1/lineage?resourceId=A"))).status).toBe(401);
    } finally {await app.shutdown();rmSync(root,{recursive:true,force:true,maxRetries:3});}
  }
});

test("a high fanout lineage query limits the whole walk across pages",async()=>{
  const db=AsyncProviderStateDatabase.from(new BunSqliteStateProvider({dsn:"sqlite://:memory:"}));
  const store=await AsyncBusinessStore.open(db);
  try {
    await db.transaction(async tx=>{
      for(let i=0;i<520;i++) {
        const write=link("sqlite","host:H","allocation:"+i,"executed");
        await tx.query(write.sql).run(...write.args);
      }
    });
    const params=new URLSearchParams({resourceId:"host:H",depth:"8",limit:"256"});
    const first=await traceLineage(db,params);
    expect(first.boundary).toBe("capacity");
    params.set("cursor",first.nextCursor!);
    const second=await traceLineage(db,params);
    expect(second.nextCursor).toBeNull();
    expect(second.truncated).toBe(true);
    expect(new Set([...first.edges,...second.edges].map(row=>row.target_id)).size).toBe(512);
  } finally {await store.close();}
});
