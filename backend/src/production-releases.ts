import type { AsyncBusinessStore } from "./async-db";
import type { SqliteStore } from "./db";
import type { AsyncStateDatabase, StateDatabase } from "./state-database";
import type { SqlDialect } from "./sql";
import { hasTable } from "./legacy/schema";
import { canonicalJson, digestBytes } from "./legacy/foundation";
import { readBusinessGraphInputChanges } from "./business-graph-shadow";
import { fingerprint, lockSuffix, rejectManagement, requiredId, type CommandLedger } from "./management-command";
import { link } from "./production-lineage";
import type { BusinessUnit } from "./models";

type Store = SqliteStore | AsyncBusinessStore;
type Row = Record<string, string | null>;
type Stored = { graph_id:string; business_id:string; publication_id:string; manifest:string; input_hash:string|null; graph?:string; payload?:string|null };
type Seal = {id:string;script?:Record<string,unknown>;sourceRef?:string};
export type PublicationRequest = { requestHash:string; inputHash:string; expectedResources:string; epoch:string };
export const publicationAuthority="SELECT incarnation,generation,phase FROM management_authority WHERE id=1";
export function checkPublicationAuthority(request:PublicationRequest,authority:{incarnation:string;generation:number;phase:string}|null) {
  if (!authority || authority.phase!=="active" || request.epoch!==authority.incarnation+"."+authority.generation)
    rejectManagement("MANAGEMENT_FENCED");
}
type Action = "publish" | "rollback" | "apply" | "setup";
type Publication = {
  businessId:string; graphId:string; baseId:string|null; graph:string; at:string;
  action:Action; rollbackOf?:string; request?:PublicationRequest; shadow?:string|null; offline?:string|null;
};

// Only the graph publication transaction may create this receipt. The existing
// checked graph pointer remains the sole authority for subsequent runs.
function catalogQueries(asyncStore:boolean, revisions:boolean, lock:string) {
  const profiles=asyncStore?"async_harness_profiles":"harness_profiles";
  return [
    "SELECT id,kind,project_id,model,harness_runtime,profile_id,machine_ref,metadata FROM business_units " +
      "WHERE business_system_id=? AND status<>'archived' ORDER BY id"+lock,
    "SELECT g.unit_id,g.binding_name,g.kind,g.resource_id,g.updated_at FROM business_resource_grants g " +
      "JOIN business_units u ON u.id=g.unit_id WHERE u.business_system_id=? AND u.status<>'archived' AND g.revoked_at IS NULL ORDER BY g.unit_id,g.binding_name"+lock,
    "SELECT s.unit_id,s.skill_key,s.version_id,s.generation FROM operator_skill_heads s JOIN business_units u ON u.id=s.unit_id " +
      "WHERE u.business_system_id=? AND u.status<>'archived' AND s.version_id IS NOT NULL ORDER BY s.unit_id,s.skill_key"+lock,
    "SELECT p.id,p.runtime,p.updated_at,p.model,p.execution_mode,p.image,p.network FROM "+profiles+" p WHERE p.role='operator' AND EXISTS "+
      "(SELECT 1 FROM business_units u WHERE u.business_system_id=? AND u.status<>'archived' AND u.kind='operator' "+
      "AND (u.profile_id=p.id OR (u.profile_id IS NULL AND (u.harness_runtime=p.runtime OR u.harness_runtime IS NULL)))) ORDER BY p.id"+lock,
    ...(revisions?["SELECT id,target_id,target_kind,patch_digest FROM runtime_revisions WHERE business_system_id=? AND status='active' ORDER BY id"+lock]:[]),
  ];
}

function catalog([units,grants,skills,profiles,revisions=[]]:Row[][]) {
  const seals:Seal[]=[];
  // No prompt, credential value, local path, account name or skill body
  // belongs in a public manifest. Keep a digest of each checked binding.
  const resources={
    units:units.map(row=>{
      const metadata=JSON.parse(row.metadata!);
      // Saving a legacy default binding makes the implicit Harness mode explicit.
      if (row.kind==="operator") metadata.operator_mode??="harness";
      if (row.kind==="operator" && metadata.operator_mode==="script" && typeof metadata.script?.source==="string")
        seals.push({id:row.id!,script:metadata.script});
      if (row.kind==="machine" && row.machine_ref && /^cas:\/\/sha256:[a-f0-9]{64}$/.test(row.machine_ref)
        && metadata.authoredMachine?.sourceRef===row.machine_ref && typeof metadata.authoredMachine.entrypoint==="string")
        seals.push({id:row.id!,sourceRef:row.machine_ref});
      return {id:row.id,kind:row.kind,configuration:fingerprint({...row,metadata})};
    }),
    grants:grants.map(row=>({unit:row.unit_id,kind:row.kind,binding:fingerprint(row)})),
    skills:skills.map(row=>({unit:row.unit_id,revision:row.version_id,generation:Number(row.generation)})),
    profiles:profiles.map(row=>({id:row.id,configuration:fingerprint(row)})),
    revisions:revisions.map(row=>({id:row.id,target:row.target_id,kind:row.target_kind,digest:row.patch_digest})),
  };
  return {resources,resourcesDigest:fingerprint(resources),seals};
}
export type ReleaseCatalog = ReturnType<typeof catalog>;
export const recordReleaseInputs="INSERT INTO production_release_inputs(graph_id,business_id,input_hash) VALUES(?,?,?)";
export const readReleaseInputs="SELECT input_hash FROM production_release_inputs WHERE graph_id=? AND business_id=?";
export function releaseInputDigest(graph:string,snapshot:ReleaseCatalog) {
  return fingerprint([JSON.parse(graph),snapshot.resourcesDigest]);
}
export function localCatalog(db:StateDatabase,system:string) {
  const queries=catalogQueries(false,hasTable(db,"runtime_revisions"),"");
  return catalog(queries.map(sql=>db.query<Row>(sql).all(system)));
}
export async function providerCatalog(db:AsyncStateDatabase,system:string,lock=true,source:"provider"|"local"="provider") {
  // A compatibility SQLite store has a different profile table and gains
  // runtime_revisions only when its runtime repository has been initialized.
  const provider=source==="provider";
  const revisions=provider || !!await db.query("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='runtime_revisions'").get();
  const result:Row[][]=[];
  for (const sql of catalogQueries(provider,revisions,lock?lockSuffix(db):"")) result.push(await db.query<Row>(sql).all(system));
  return catalog(result);
}

function evidence(text:string) {
  try {return JSON.parse(text);}
  catch {return rejectManagement("PRODUCTION_RELEASE_CORRUPT");}
}
function readPublication(row:Stored) {
  const manifest=evidence(row.manifest);
  if (manifest?.format!=="mao.production-publication/1" || row.publication_id!==fingerprint(manifest) ||
    row.graph_id!==manifest.graphId || row.business_id!==manifest.businessId ||
    row.graph!==undefined && fingerprint(evidence(row.graph))!==manifest.graphDigest)
    rejectManagement("PRODUCTION_RELEASE_CORRUPT");
  return {publicationId:row.publication_id,...manifest};
}

export function assertPublicationResources(snapshot:ReleaseCatalog, request:PublicationRequest, previous?:Stored|null) {
  if (snapshot.resourcesDigest!==request.expectedResources) rejectManagement("PRODUCTION_RESOURCES_MOVED");
  // Graph rollback cannot silently roll back a revoked credential, a Machine
  // approval or runtime policy. Revalidate a new draft if those have changed.
  if (previous!==undefined && (!previous || readPublication(previous).resourcesDigest!==snapshot.resourcesDigest))
    rejectManagement("PRODUCTION_ROLLBACK_REVALIDATION_REQUIRED");
}
export const previousPublication=`SELECT p.*,g.graph,s.payload FROM production_publications p
  JOIN business_graph_releases g ON g.id=p.graph_id AND g.business_system_id=p.business_id AND g.published_at IS NOT NULL
  LEFT JOIN production_release_seals s ON s.graph_id=p.graph_id AND s.business_id=p.business_id
  WHERE p.business_id=? AND p.graph_id=?`;
export type RunPublication=ReleaseCatalog & {publicationId:string|null;strict:boolean};
const unavailable=():never=>rejectManagement("PRODUCTION_RELEASE_UNAVAILABLE");

// Replay only executable content. Projects, policy, credentials, runtime and
// grants come from the locked live catalog and must still match the approval.
function restoreRow(row:Row,seal:Seal|undefined):Row {
  if(!seal)return row;
  const metadata=JSON.parse(row.metadata!);
  if(seal.script && row.kind==="operator" && metadata.operator_mode==="script")
    return {...row,metadata:canonicalJson({...metadata,script:seal.script})};
  if(seal.sourceRef && row.kind==="machine" && metadata.authoredMachine?.sourceRef===row.machine_ref)
    return {...row,machine_ref:seal.sourceRef,metadata:canonicalJson({...metadata,
      authoredMachine:{...metadata.authoredMachine,sourceRef:seal.sourceRef}})};
  return unavailable();
}
export function publishedUnit(publication:RunPublication|undefined,unit:BusinessUnit):BusinessUnit {
  if(!publication?.strict)return unit;
  const seal=publication.seals.find(item=>item.id===unit.id);
  const row=restoreRow({id:unit.id,kind:unit.kind,project_id:unit.projectId??null,model:unit.model??null,
    harness_runtime:unit.harnessRuntime??null,profile_id:unit.profileId??null,machine_ref:unit.machineRef??null,
    metadata:canonicalJson(unit.metadata)},seal);
  if(unit.status==="archived" || seal?.sourceRef && unit.status!=="ready" ||
    catalog([[row],[],[],[]]).resources.units[0].configuration!==publication.resources.units.find(item=>item.id===unit.id)?.configuration)
    return unavailable();
  return {...unit,machineRef:row.machine_ref??undefined,metadata:JSON.parse(row.metadata!)};
}
function publicationForRun(row:Stored|null,rows:Row[][]):RunPublication {
  const published=row&&readPublication(row);
  if(!published || !["publish","rollback"].includes(published.action))
    return {publicationId:published?.publicationId??null,strict:false,...catalog(rows)};
  // An old receipt may have only a digest. In that case only a byte-equivalent
  // live definition can supply its missing content.
  const seals:Seal[]=row?.payload?evidence(row.payload):[];
  if(!Array.isArray(seals)||published.sealDigest && (!row?.payload||fingerprint(seals)!==published.sealDigest) ||
    !published.sealDigest && seals.length) return unavailable();
  const byId=new Map(seals.map(item=>[item.id,item]));
  rows[0]=rows[0].map(unit=>restoreRow(unit,byId.get(unit.id!)));
  const restored=catalog(rows);
  if(fingerprint(restored.resources.grants)!==fingerprint(published.resources.grants))
    rejectManagement("PRODUCTION_RELEASE_GRANT_CHANGED");
  const resources={...restored.resources,skills:published.resources.skills};
  if(fingerprint(resources)!==published.resourcesDigest || fingerprint(published.resources)!==published.resourcesDigest)
    return unavailable();
  return {publicationId:published.publicationId,strict:true,resources,resourcesDigest:published.resourcesDigest,seals};
}

const hasSeal="SELECT 1 FROM production_release_seals WHERE business_id=? AND graph_id=?";
const readSkill="SELECT skill_key,document FROM operator_skill_versions WHERE business_system_id=? AND unit_id=? AND id=?";
function verifySkill(businessSystemId:string,skill:ReleaseCatalog["resources"]["skills"][number],row:Row|null) {
  if(!row?.document||!row.skill_key)return unavailable();
  const body={businessSystemId,unitId:skill.unit,key:row.skill_key,document:evidence(row.document)};
  if(digestBytes(new TextEncoder().encode(JSON.stringify(body)))!==skill.revision)return unavailable();
}
export function localPublication(db:StateDatabase,system:string,graph:string) {
  const row=db.query<Stored>(previousPublication).get(system,graph);
  if(!row && db.query(hasSeal).get(system,graph))return unavailable();
  const rows=catalogQueries(false,hasTable(db,"runtime_revisions"),"").map(sql=>db.query<Row>(sql).all(system));
  const publication=publicationForRun(row,rows);
  if(publication.strict)for(const skill of publication.resources.skills)
    verifySkill(system,skill,db.query<Row>(readSkill).get(system,skill.unit,skill.revision));
  return publication;
}
export async function providerPublication(db:AsyncStateDatabase,system:string,graph:string) {
  const row=await db.query<Stored>(previousPublication).get(system,graph);
  if(!row && await db.query(hasSeal).get(system,graph))return unavailable();
  const rows:Row[][]=[];
  for(const sql of catalogQueries(true,true,lockSuffix(db)))rows.push(await db.query<Row>(sql).all(system));
  const publication=publicationForRun(row,rows);
  if(publication.strict)for(const skill of publication.resources.skills)
    verifySkill(system,skill,await db.query<Row>(readSkill).get(system,skill.unit,skill.revision));
  return publication;
}

export const runReceiptQuery=`SELECT m.release_id,m.manifest,r.metadata FROM business_runs r
  LEFT JOIN management_releases m ON m.run_id=r.id AND m.business_id=r.business_system_id
  WHERE r.id=? AND r.business_system_id=?`;
export type RunReceipt={release_id:string;manifest:string;metadata:string};
export function publishedRun(row:RunReceipt|null|undefined,system:string) {
  if(!row)return;
  const metadata=evidence(row.metadata);
  if(!row.manifest && metadata.publishedReleaseId)return unavailable();
  if(!row.manifest)return;
  const manifest=evidence(row.manifest);
  if(manifest.format!=="mao.run-release/1" || manifest.businessId!==system || fingerprint(manifest)!==row.release_id)
    return unavailable();
  if(metadata.publishedReleaseId && (manifest.published!==true || metadata.publishedReleaseId!==manifest.publicationId
    || metadata.graphReleaseId!==manifest.graphRelease))return unavailable();
  if(manifest.published!==true)return;
  if(!manifest.graphRelease||!manifest.publicationId||!Array.isArray(manifest.skills))return unavailable();
  return manifest as {graphRelease:string;publicationId:string;resourcesDigest:string;skills:ReleaseCatalog["resources"]["skills"]};
}
export function checkRunPublication(receipt:NonNullable<ReturnType<typeof publishedRun>>,publication:RunPublication) {
  if(!publication.strict || receipt.publicationId!==publication.publicationId ||
    receipt.resourcesDigest!==publication.resourcesDigest || fingerprint(receipt.skills)!==fingerprint(publication.resources.skills))
    return unavailable();
  return publication;
}
export function localRunPublication(db:StateDatabase,system:string,runId:string) {
  const receipt=publishedRun(db.query<RunReceipt>(runReceiptQuery).get(runId,system),system);
  if(receipt)return checkRunPublication(receipt,localPublication(db,system,receipt.graphRelease));
}
export async function providerRunPublication(db:AsyncStateDatabase,system:string,runId:string) {
  const receipt=publishedRun(await db.query<RunReceipt>(runReceiptQuery).get(runId,system),system);
  if(receipt)return checkRunPublication(receipt,await providerPublication(db,system,receipt.graphRelease));
}

export function publicationWrites(dialect:SqlDialect, p:Publication,snapshot:ReleaseCatalog) {
  const graph=JSON.parse(p.graph);
  const sealed=p.action==="publish"||p.action==="rollback";
  const manifest={format:"mao.production-publication/1",businessId:p.businessId,graphId:p.graphId,baseId:p.baseId,
    graphDigest:fingerprint(graph),architectureDigest:graph.productionArchitecture?fingerprint(graph.productionArchitecture):null,
    action:p.action,rollbackOf:p.rollbackOf??null,publishedAt:p.at,resources:snapshot.resources,resourcesDigest:snapshot.resourcesDigest,
    ...(sealed&&{sealDigest:fingerprint(snapshot.seals)}),
    validation:{shadow:p.shadow?fingerprint(JSON.parse(p.shadow)):null,offline:p.offline?fingerprint(JSON.parse(p.offline)):null}};
  const publicationId=fingerprint(manifest);
  const ref="publication:"+publicationId;
  return [
    {sql:"INSERT INTO production_publications(graph_id,business_id,publication_id,manifest,published_at,request_hash,input_hash) VALUES(?,?,?,?,?,?,?)",
      args:[p.graphId,p.businessId,publicationId,canonicalJson(manifest),p.at,p.request?.requestHash??null,p.request?.inputHash??null]},
    ...(sealed?[{sql:"INSERT INTO production_release_seals(graph_id,business_id,payload) VALUES(?,?,?)",
      args:[p.graphId,p.businessId,canonicalJson(snapshot.seals)]}]:[]),
    ...(sealed?snapshot.seals.flatMap(item=>item.sourceRef?[link(dialect,item.sourceRef,ref,"source")]:[]):[]),
    link(dialect,"business:"+p.businessId,ref,"published"),
    link(dialect,ref,"graph:"+p.graphId,"activates"),
    ...(p.baseId?[link(dialect,"graph:"+p.baseId,ref,"previous")]:[]),
    ...(p.rollbackOf?[link(dialect,"graph:"+p.rollbackOf,ref,"rollback")]:[]),
    ...snapshot.resources.skills.map(skill=>link(dialect,"skill:"+skill.revision,ref,"skill")),
    ...snapshot.resources.revisions.map(row=>link(dialect,"revision:"+row.id,ref,"runtime")),
  ];
}

export async function productionReleases(store:Store,businessId:string) {
  const graph=await store.listGraphReleases(businessId);
  if (!graph) rejectManagement("MANAGEMENT_NOT_FOUND");
  const {resourcesDigest}="dbPath" in store?localCatalog(store.db,businessId):await providerCatalog(store.db,businessId,false);
  const rows=await store.db.query<Stored>("SELECT * FROM production_publications WHERE business_id=? ORDER BY published_at DESC,graph_id DESC LIMIT 500").all(businessId);
  const publications=rows.map(readPublication);
  const activeId=graph.activeReleaseId;
  const current=activeId && await store.db.query<Stored>(previousPublication).get(businessId,activeId);
  const active=current?readPublication(current):null;
  return {resourcesDigest,baseRevision:graph.baseRevision,architectureManaged:graph.architectureManaged,active,publications,
    activeGraphId:activeId,resourcesChanged:active?active.resourcesDigest!==resourcesDigest:null};
}

export async function promoteProductionRelease(store:Store,id:string,action:"publish"|"rollback",data:Record<string,unknown>,ledger:CommandLedger) {
  const businessId=requiredId(data.businessId,128);
  const requestId=requiredId(data.requestId);
  const expectedRevision=requiredId(data.expectedRevision);
  const expectedResources=requiredId(data.expectedResources);
  const changes=readBusinessGraphInputChanges(data.expectedInputChanges);
  if (!changes || action==="rollback" && changes.length || !["publish","rollback"].includes(action) ||
    Object.keys(data).some(key=>!["businessId","requestId","expectedRevision","expectedResources","expectedInputChanges"].includes(key)))
    rejectManagement("PRODUCTION_RELEASE_INVALID");
  if (!await store.getBusinessSystem(businessId)) rejectManagement("MANAGEMENT_NOT_FOUND");
  const authority=await ledger.status();
  if(!authority.writer) rejectManagement("MANAGEMENT_FENCED");
  const request={requestHash:fingerprint([businessId,requestId]),inputHash:fingerprint([action,id,expectedRevision,expectedResources,changes]),
    expectedResources,epoch:authority.epoch};
  const receipt=async()=>{
    const row=await store.db.query<Stored>("SELECT * FROM production_publications WHERE request_hash=?").get(request.requestHash);
    if (!row) return;
    if (row.input_hash!==request.inputHash || row.business_id!==businessId) rejectManagement("MANAGEMENT_REQUEST_REUSED");
    return readPublication(row);
  };
  const prior=await receipt();
  if (prior) return {replay:true,publication:prior};
  const result=await store.changeGraphRelease(businessId, action==="publish"
    ? {kind:"publish",id,expectedRevision,expectedInputChanges:changes,request}
    : {kind:"rollback",id,expectedRevision,request});
  const publication=await receipt();
  if (publication) return {replay:!result.release,publication};
  if (result.error==="shadow") return {error:"GRAPH_SHADOW_FAILED",shadow:result.shadow};
  const reasons:Record<string,string>={stale:"GRAPH_RELEASE_STALE",architecture:"GRAPH_MANAGED_BY_ARCHITECTURE",
    shadow:"GRAPH_SHADOW_FAILED","offline-required":"GRAPH_OFFLINE_SHADOW_REQUIRED",units:"GRAPH_UNITS_INVALID",
    release:"MANAGEMENT_NOT_FOUND",system:"MANAGEMENT_NOT_FOUND"};
  return rejectManagement(reasons[result.error??""]??"PRODUCTION_RELEASE_NOT_ACTIVATED");
}
