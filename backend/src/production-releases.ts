import type { AsyncBusinessStore } from "./async-db";
import type { SqliteStore } from "./db";
import type { AsyncStateDatabase, StateDatabase } from "./state-database";
import type { SqlDialect } from "./sql";
import { hasTable } from "./legacy/schema";
import { canonicalJson } from "./legacy/foundation";
import { readBusinessGraphInputChanges } from "./business-graph-shadow";
import { fingerprint, lockSuffix, rejectManagement, requiredId, type CommandLedger } from "./management-command";
import { link } from "./production-lineage";

type Store = SqliteStore | AsyncBusinessStore;
type Row = Record<string, string | null>;
type Stored = { graph_id:string; business_id:string; publication_id:string; manifest:string; input_hash:string|null; graph?:string };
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
  // No prompt, credential value, local path, account name or skill body
  // belongs in a public manifest. Keep a digest of each checked binding.
  const resources={
    units:units.map(row=>{
      const metadata=JSON.parse(row.metadata!);
      // Saving a legacy default binding makes the implicit Harness mode explicit.
      if (row.kind==="operator") metadata.operator_mode??="harness";
      return {id:row.id,kind:row.kind,configuration:fingerprint({...row,metadata})};
    }),
    grants:grants.map(row=>({unit:row.unit_id,kind:row.kind,binding:fingerprint(row)})),
    skills:skills.map(row=>({unit:row.unit_id,revision:row.version_id,generation:Number(row.generation)})),
    profiles:profiles.map(row=>({id:row.id,configuration:fingerprint(row)})),
    revisions:revisions.map(row=>({id:row.id,target:row.target_id,kind:row.target_kind,digest:row.patch_digest})),
  };
  return {resources,resourcesDigest:fingerprint(resources)};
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

function readPublication(row:Stored) {
  const manifest=JSON.parse(row.manifest);
  if (row.publication_id!==fingerprint(manifest) || row.graph_id!==manifest.graphId || row.business_id!==manifest.businessId ||
    row.graph!==undefined && fingerprint(JSON.parse(row.graph))!==manifest.graphDigest)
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
export const previousPublication=`SELECT p.*,g.graph FROM production_publications p
  JOIN business_graph_releases g ON g.id=p.graph_id AND g.business_system_id=p.business_id AND g.published_at IS NOT NULL
  WHERE p.business_id=? AND p.graph_id=?`;
export function publicationForRun(row:Stored|null,resources:ReleaseCatalog) {
  return {publicationId:row?readPublication(row).publicationId as string:null,...resources};
}

export function publicationWrites(dialect:SqlDialect, p:Publication,snapshot:ReleaseCatalog) {
  const graph=JSON.parse(p.graph);
  const manifest={format:"mao.production-publication/1",businessId:p.businessId,graphId:p.graphId,baseId:p.baseId,
    graphDigest:fingerprint(graph),architectureDigest:graph.productionArchitecture?fingerprint(graph.productionArchitecture):null,
    action:p.action,rollbackOf:p.rollbackOf??null,publishedAt:p.at,...snapshot,
    validation:{shadow:p.shadow?fingerprint(JSON.parse(p.shadow)):null,offline:p.offline?fingerprint(JSON.parse(p.offline)):null}};
  const publicationId=fingerprint(manifest);
  const ref="publication:"+publicationId;
  return [
    {sql:"INSERT INTO production_publications(graph_id,business_id,publication_id,manifest,published_at,request_hash,input_hash) VALUES(?,?,?,?,?,?,?)",
      args:[p.graphId,p.businessId,publicationId,canonicalJson(manifest),p.at,p.request?.requestHash??null,p.request?.inputHash??null]},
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
