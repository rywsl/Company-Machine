import type { Artifact, BusinessRun, BusinessUnit } from "./models";
import { canonicalJson } from "./legacy/foundation";
import { fingerprint } from "./management-command";
import { insertIgnore } from "./sql";
import type { Allocation } from "./execution-model";
import type { AsyncStateDatabase } from "./state-database";
import type { RunPublication } from "./production-releases";
import type { RegistryRelease } from "./registry-run-route";

type Dialect="sqlite"|"postgres"|"mysql";
export const productionHistorySchema=`
  CREATE TABLE IF NOT EXISTS management_releases (
    run_id VARCHAR(128) PRIMARY KEY, business_id VARCHAR(128) NOT NULL, release_id VARCHAR(71) NOT NULL,
    manifest TEXT NOT NULL, created_at VARCHAR(40) NOT NULL
  );
  CREATE TABLE IF NOT EXISTS production_publications (
    graph_id VARCHAR(128) PRIMARY KEY, business_id VARCHAR(128) NOT NULL, publication_id VARCHAR(71) NOT NULL UNIQUE,
    manifest TEXT NOT NULL, published_at VARCHAR(40) NOT NULL, request_hash VARCHAR(71) UNIQUE, input_hash VARCHAR(71)
  );
  CREATE TABLE IF NOT EXISTS production_release_inputs (
    graph_id VARCHAR(128) PRIMARY KEY, business_id VARCHAR(128) NOT NULL, input_hash VARCHAR(71) NOT NULL
  );
  CREATE TABLE IF NOT EXISTS production_release_seals (
    graph_id VARCHAR(128) PRIMARY KEY, business_id VARCHAR(128) NOT NULL, payload TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS management_lineage (
    link_id VARCHAR(71) PRIMARY KEY, source_id VARCHAR(191) NOT NULL, target_id VARCHAR(191) NOT NULL, relation VARCHAR(40) NOT NULL
  );
  CREATE INDEX IF NOT EXISTS lineage_source ON management_lineage(source_id,link_id);
  CREATE INDEX IF NOT EXISTS lineage_target ON management_lineage(target_id,link_id);`;

type Statement={sql:string;args:string[]};
export type CapturedUnit={unit:BusinessUnit;unitRunId:string;revisionId?:string;profileId?:string;contractDigest?:string};
export function link(dialect:Dialect,source:string,target:string,relation:string):Statement {
  const sql=insertIgnore(dialect,"management_lineage",["link_id","source_id","target_id","relation"],["link_id"]);
  return {sql,args:[fingerprint([source,target,relation]),source,target,relation]};
}
const digest=(data:unknown)=>fingerprint(JSON.parse(JSON.stringify(data??null)));
export function unitIdentity(unit:BusinessUnit) {
  const {id,projectId,kind,model,harnessRuntime,profileId,machineRef,metadata}=unit;
  const source=metadata.authoredMachine as {sourceRef?:unknown;entrypoint?:unknown}|undefined;
  const sourceRef=typeof source?.sourceRef==="string" && /^cas:\/\/sha256:[a-f0-9]{64}$/.test(source.sourceRef)?source.sourceRef:null;
  const pin=kind==="machine" && unit.status==="ready" && sourceRef && sourceRef===machineRef && typeof source?.entrypoint==="string"
    ? {entrypoint:source.entrypoint,definitionDigest:digest({...source,sourceRef:null})}:undefined;
  return {id,kind,projectId:projectId??null,configuration:digest({model,harnessRuntime,profileId,machineRef,metadata}),sourceRef,...pin};
}

type RunManifest={release_id:string;manifest:string};

// A frozen source is evidence only. The caller must check live authorization,
// the unchanged tool definition and the requesting UnitRun before using it.
export function decodePinnedMachine(row:RunManifest|null|undefined,machineId:string) {
  if (!row) return;
  const value=JSON.parse(row.manifest);
  if (value?.format!=="mao.run-release/1" || fingerprint(value)!==row.release_id || !Array.isArray(value.machines))
    throw new Error("PRODUCTION_RELEASE_CORRUPT");
  const pin=value.machines.find((machine:{id:string})=>machine.id===machineId);
  if (!pin || typeof pin.entrypoint!=="string" || typeof pin.definitionDigest!=="string"
      || typeof pin.sourceRef!=="string" || !/^cas:\/\/sha256:[a-f0-9]{64}$/.test(pin.sourceRef)) return;
  return {releaseId:row.release_id,sourceRef:pin.sourceRef as string,entrypoint:pin.entrypoint as string,definitionDigest:pin.definitionDigest as string};
}
export function decodeMachineSource(row:RunManifest|null|undefined,machineId:string) {
  return decodePinnedMachine(row,machineId)?.sourceRef;
}
export async function pinnedMachineSource(db:AsyncStateDatabase,runId:string,machineId:string) {
  const row=await db.query<RunManifest>("SELECT release_id,manifest FROM management_releases WHERE run_id=?").get(runId);
  return decodeMachineSource(row,machineId);
}

// Build a single write set for both repositories. No credentials, prompts or input values enter history.
export function freezeRunHistory(dialect:Dialect,run:BusinessRun,edges:unknown,units:CapturedUnit[],machines:BusinessUnit[],inputs:{record?:Artifact}[],architecture:unknown,
  publication?:RunPublication,registry?:RegistryRelease) {
  const graph=typeof run.metadata.graphReleaseId==="string"?run.metadata.graphReleaseId:null;
  const descriptors=units.map(({unit,revisionId,profileId,contractDigest})=>({
    ...unitIdentity(unit),runtimeRevision:revisionId??null,profileId:profileId??unit.profileId??null,contract:contractDigest??null
  })).sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0);
  const manifest={format:"mao.run-release/1",businessId:run.businessSystemId,graphRelease:graph,graphDigest:digest(edges),
    architectureDigest:digest(architecture),units:descriptors,machines:machines.map(unitIdentity).sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0),
    ...(registry&&{registry}),...(publication?.strict&&{published:true}),
    ...(publication&&{publicationId:publication.publicationId,resourcesDigest:publication.resourcesDigest,
      grants:publication.resources.grants,skills:publication.resources.skills,profiles:publication.resources.profiles})};
  const release=fingerprint(manifest);
  const runRef="run:"+run.id;
  const releaseRef="release:"+release;
  const writes:Statement[]=[{sql:"INSERT INTO management_releases(run_id,business_id,release_id,manifest,created_at) VALUES(?,?,?,?,?)",
    args:[run.id,run.businessSystemId,release,canonicalJson(manifest),run.createdAt]},
    link(dialect,"business:"+run.businessSystemId,releaseRef,"defined"),
    link(dialect,releaseRef,runRef,"frozen")];
  if(graph) writes.push(link(dialect,"graph:"+graph,releaseRef,"graph"));
  if(registry) {
    const line=/^[a-zA-Z0-9_.:@/-]{1,176}$/.test(registry.line)?registry.line:fingerprint(registry.line);
    writes.push(link(dialect,"registry:"+registry.epoch,releaseRef,registry.mode==="execution"?"registry-execution":"registry-validation"),
      link(dialect,"registry-line:"+line,releaseRef,"recipe"));
    if(registry.source)writes.push(link(dialect,"registry-commit:"+registry.source.commit,releaseRef,registry.source.channel));
  }
  if(publication?.publicationId) writes.push(link(dialect,"publication:"+publication.publicationId,releaseRef,"basis"));
  for(const skill of publication?.resources.skills??[])writes.push(link(dialect,"skill:"+skill.revision,releaseRef,"available"));
  for(const grant of publication?.resources.grants??[])writes.push(link(dialect,"grant:"+grant.binding,releaseRef,"authorized"));
  const projects=new Set<string>();
  const machineIds=new Set(machines.map(machine=>machine.id));
  for(const {unit,unitRunId,revisionId,contractDigest} of units) {
    const ref="unit-run:"+unitRunId;
    const definition=unit.kind+":"+unit.id;
    writes.push(link(dialect,runRef,ref,"executes"),link(dialect,definition,ref,"implementation"));
    // The frozen manifest names these definitions. Keep that direct dependency
    // so tracing the run never needs to reverse direction at a descendant.
    if(unit.kind!=="machine"||!machineIds.has(unit.id))
      writes.push(link(dialect,definition,releaseRef,"uses"));
    if(revisionId)writes.push(link(dialect,"revision:"+revisionId,releaseRef,"runtime"),link(dialect,"revision:"+revisionId,ref,"runtime"));
    if(contractDigest)writes.push(link(dialect,"contract:"+contractDigest,ref,"contract"));
    if(unit.projectId)projects.add(unit.projectId);
  }
  for(const machine of manifest.machines) {
    writes.push(link(dialect,"machine:"+machine.id,releaseRef,"uses"));
    if(machine.sourceRef)writes.push(link(dialect,machine.sourceRef,releaseRef,"source"));
  }
  for(const project of projects)writes.push(link(dialect,"project:"+project,runRef,"runs"));
  for(const id of inputIds(inputs))writes.push(link(dialect,"artifact:"+id,runRef,"consumed"));
  return writes;
}

// Reference suffixes can be business aliases. Only the scoped resolver can
// identify the stored record, including explicitly shared upstream inputs.
function inputIds(inputs:{record?:Artifact}[]) {
  return new Set(inputs.flatMap(({record})=>record?[record.id]:[]));
}

export function machineProductHistory(dialect:Dialect,value:Artifact,inputs:{record?:Artifact}[]) {
  const target="artifact:"+value.id;
  const writes=[...inputIds(inputs)].map(id=>link(dialect,"artifact:"+id,target,"derived"));
  for(const file of value.files??[]) {
    if(file.digest&&/^sha256:[a-f0-9]{64}$/.test(file.digest)&&file.ref==="cas://"+file.digest)
      writes.push(link(dialect,target,file.ref,"file"));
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

export async function recordExecutionHistory(db:AsyncStateDatabase,task:Allocation) {
  const {spec,authority}=task;
  const operator=spec.operation.kind==="host"&&spec.operation.service!=="git"&&spec.operation.operator;
  if(!authority||(!operator&&spec.operation.kind!=="machine")||!spec.runId||!spec.unitRunId)return;
  const id="task:"+spec.taskId;
  const allocation="allocation:"+authority.allocationId;
  const edges=[
    ["run:"+spec.runId,id,"dispatch"],["unit-run:"+spec.unitRunId,id,"dispatch"],
    [id,allocation,"allocated"],["host:"+authority.hostId,allocation,"executed"],
    ["node:"+authority.nodeId,allocation,"executed"],["run:"+spec.runId,"host:"+authority.hostId,"location"],
    [allocation,"attempt:"+fingerprint([spec.taskId,authority.attempt]),task.state],
  ];
  if(task.state==="completed"&&task.result) {
    edges.push([allocation,"cas://"+task.result,"receipt"],[allocation,id,"fulfilled"]);
  }
  if(spec.operation.kind==="host"&&spec.operation.service==="browser"&&spec.operation.effect) {
    const effect="effect:"+spec.operation.effect.effectId;
    edges.push([id,effect,"dispatched"]);
    if(task.state==="completed"&&task.result)edges.push([effect,"cas://"+task.result,"receipt"]);
  }
  if(task.checkpoint) {
    const checkpoint="checkpoint:"+task.checkpoint.id;
    edges.push(["allocation:"+task.checkpoint.sourceAllocationId,checkpoint,"sealed"]);
    if(task.checkpoint.stateDigest) edges.push([checkpoint,"cas://"+task.checkpoint.stateDigest,"state"]);
    if(task.checkpoint.adoptedBy) edges.push([checkpoint,"allocation:"+task.checkpoint.adoptedBy,"adopted"]);
  }
  if(task.reconciliation) {
    const proof=task.reconciliation;
    edges.push(["allocation:"+proof.allocationId,proof.evidenceRef,"reconciled"]);
  }
  for(const digest of spec.inputs)edges.push(["cas://"+digest,id,"consumed"]);
  for(const [source,target,relation] of edges) {
    const write=link(db.dialect??"sqlite",source,target,relation);
    await db.query(write.sql).run(...write.args);
  }
}
