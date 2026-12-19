import type { Artifact, BusinessRun, BusinessUnit } from "./models";
import { canonicalJson } from "./legacy/foundation";
import { fingerprint } from "./management-command";
import { insertIgnore } from "./sql";

type Dialect="sqlite"|"postgres"|"mysql";
export const productionHistorySchema=`
  CREATE TABLE IF NOT EXISTS management_releases (
    run_id VARCHAR(128) PRIMARY KEY, business_id VARCHAR(128) NOT NULL, release_id VARCHAR(71) NOT NULL,
    manifest TEXT NOT NULL, created_at VARCHAR(40) NOT NULL
  );
  CREATE TABLE IF NOT EXISTS management_lineage (
    link_id VARCHAR(71) PRIMARY KEY, source_id VARCHAR(191) NOT NULL, target_id VARCHAR(191) NOT NULL, relation VARCHAR(40) NOT NULL
  );`;

type Statement={sql:string;args:string[]};
export type CapturedUnit={unit:BusinessUnit;unitRunId:string;revisionId?:string;profileId?:string;contractDigest?:string};
function link(dialect:Dialect,source:string,target:string,relation:string):Statement {
  const sql=insertIgnore(dialect,"management_lineage",["link_id","source_id","target_id","relation"],["link_id"]);
  return {sql,args:[fingerprint([source,target,relation]),source,target,relation]};
}
const digest=(data:unknown)=>fingerprint(JSON.parse(JSON.stringify(data??null)));
function unitIdentity(unit:BusinessUnit) {
  const {id,projectId,kind,model,harnessRuntime,profileId,machineRef,metadata}=unit;
  const source=metadata.authoredMachine as {sourceRef?:unknown}|undefined;
  const sourceRef=typeof source?.sourceRef==="string" && /^cas:\/\/sha256:[a-f0-9]{64}$/.test(source.sourceRef)?source.sourceRef:null;
  return {id,kind,projectId:projectId??null,configuration:digest({model,harnessRuntime,profileId,machineRef,metadata}),sourceRef};
}

// Build a single write set for both repositories. No credentials, prompts or input values enter history.
export function freezeRunHistory(dialect:Dialect,run:BusinessRun,edges:unknown,units:CapturedUnit[],machines:BusinessUnit[],inputs:string[],architecture:unknown) {
  const graph=typeof run.metadata.graphReleaseId==="string"?run.metadata.graphReleaseId:null;
  const descriptors=units.map(({unit,revisionId,profileId,contractDigest})=>({
    ...unitIdentity(unit),runtimeRevision:revisionId??null,profileId:profileId??unit.profileId??null,contract:contractDigest??null
  })).sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0);
  const manifest={format:"mao.run-release/1",businessId:run.businessSystemId,graphRelease:graph,graphDigest:digest(edges),
    architectureDigest:digest(architecture),units:descriptors,machines:machines.map(unitIdentity).sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0)};
  const release=fingerprint(manifest);
  const runRef="run:"+run.id;
  const releaseRef="release:"+release;
  const writes:Statement[]=[{sql:"INSERT INTO management_releases(run_id,business_id,release_id,manifest,created_at) VALUES(?,?,?,?,?)",
    args:[run.id,run.businessSystemId,release,canonicalJson(manifest),run.createdAt]},
    link(dialect,"business:"+run.businessSystemId,releaseRef,"defined"),
    link(dialect,releaseRef,runRef,"frozen")];
  if(graph) writes.push(link(dialect,"graph:"+graph,releaseRef,"graph"));
  const projects=new Set<string>();
  for(const {unit,unitRunId,revisionId} of units) {
    const ref="unit-run:"+unitRunId;
    writes.push(link(dialect,runRef,ref,"executes"),link(dialect,unit.kind+":"+unit.id,ref,"implementation"));
    if(revisionId)writes.push(link(dialect,"revision:"+revisionId,releaseRef,"runtime"));
    if(unit.projectId)projects.add(unit.projectId);
  }
  for(const machine of manifest.machines) {
    writes.push(link(dialect,"machine:"+machine.id,releaseRef,"uses"));
    if(machine.sourceRef)writes.push(link(dialect,machine.sourceRef,releaseRef,"source"));
  }
  for(const project of projects)writes.push(link(dialect,"project:"+project,runRef,"runs"));
  for(const input of new Set(inputs)) {
    const match=typeof input==="string" && /^(?:material|artifact):\/\/([a-zA-Z0-9._-]{1,128})$/.exec(input);
    if(match)writes.push(link(dialect,"artifact:"+match[1],runRef,"consumed"));
  }
  return writes;
}

export function artifactHistory(dialect:Dialect,value:Artifact,originRun?:string) {
  const target="artifact:"+value.id;
  const writes=[link(dialect,"project:"+value.projectId,target,"owns")];
  const producer=value.producer;
  const run=originRun??producer?.runId;
  if(run)writes.push(link(dialect,"run:"+run,target,"produced"));
  if(producer?.unitRunId)writes.push(link(dialect,"unit-run:"+producer.unitRunId,target,"output"));
  if(producer?.callId)writes.push(link(dialect,"task:machine:"+producer.callId,target,"call"));
  if(producer?.revisionId)writes.push(link(dialect,"revision:"+producer.revisionId,target,"implementation"));
  if(value.supersedes)writes.push(link(dialect,"artifact:"+value.supersedes,target,"superseded"));
  return writes;
}

import type { Allocation } from "./execution-model";
import type { AsyncStateDatabase } from "./state-database";

export async function recordExecutionHistory(db:AsyncStateDatabase,task:Allocation) {
  const {spec,authority}=task;
  if(!authority||task.state!=="completed"||spec.operation.kind!=="machine"||!spec.runId||!spec.unitRunId)return;
  const id="task:"+spec.taskId;
  const allocation="allocation:"+authority.allocationId;
  const edges=[
    ["run:"+spec.runId,id,"dispatch"],["unit-run:"+spec.unitRunId,id,"dispatch"],
    [id,allocation,"allocated"],["host:"+authority.hostId,allocation,"executed"],
    ["node:"+authority.nodeId,allocation,"executed"],["run:"+spec.runId,"host:"+authority.hostId,"location"],
  ];
  if(task.result) edges.push([allocation,"cas://"+task.result,"receipt"]);
  for(const digest of spec.inputs)edges.push(["cas://"+digest,id,"consumed"]);
  for(const [source,target,relation] of edges) {
    const write=link(db.dialect??"sqlite",source,target,relation);
    await db.query(write.sql).run(...write.args);
  }
}
