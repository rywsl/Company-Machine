import type { AsyncBusinessStore } from "./async-db";
import type { SqliteStore } from "./db";
import type { ResourceManager } from "./management-resources";
import type { AsyncStateDatabase } from "./state-database";
import { fingerprint, rejectManagement } from "./management-command";
import { localCatalog, providerCatalog, readReleaseInputs } from "./production-releases";
import { setupRevision } from "./production-setup";
import { sanitizePortableValue } from "./portable-sanitizer";
import { redactForemanText } from "./foreman-credentials";
import type { BusinessUnit } from "./models";
import { FactoryError } from "./legacy/errors";
import { graphRevision } from "./business-graph-authority";

type Store=SqliteStore|AsyncBusinessStore;
export type GraphOwner={sessionId?:string;claimToken:string;inboxId:string;requestId:string};
type Observation={architecture:string;graph:string;releaseId:string|null;resources:string};
export type GraphGuard={owner:GraphOwner;read:Observation};
const cursor=(owner:GraphOwner,systemId:string)=>"graph-read:"+fingerprint([owner.sessionId??owner.inboxId,systemId]);
export const graphReadRequired={code:"BUSINESS_GRAPH_READ_REQUIRED",message:"请先通过 business.architecture 读取当前业务及其依赖，再基于该版本提交。",
  field:"expectedRevision",nextAction:"business.architecture"};

export const graphOwnerQuery=`SELECT t.id FROM foreman_outbox t LEFT JOIN foreman_conversations s ON t.conversation_id=s.id
  WHERE t.id=? AND t.claim_token=? AND t.status='claimed' AND COALESCE(t.conversation_id,'')=?
  AND (t.conversation_id IS NULL OR (s.kind='chat' AND s.status='active'
    AND (s.business_system_id IS NULL OR s.business_system_id=?)))`;
export const graphOwnerParams=(owner:GraphOwner,systemId:string)=>[owner.inboxId,owner.claimToken,owner.sessionId??"",systemId];
export const pendingProduction="SELECT id FROM management_conflicts WHERE resource_id=? AND state IN ('open','escalated')";
export async function pendingProductionReview(db:AsyncStateDatabase,systemId:string,target="production:"+systemId) {
  // Older stores can start and write their first graph before management has
  // been initialized. Do not start another connection from a mailbox write.
  const table=db.dialect==="mysql"?"SELECT 1 FROM information_schema.tables WHERE table_schema=DATABASE() AND table_name='management_conflicts'":
    db.dialect==="postgres"?"SELECT 1 FROM information_schema.tables WHERE table_schema=current_schema() AND table_name='management_conflicts'":
      "SELECT 1 FROM sqlite_schema WHERE type='table' AND name='management_conflicts'";
  return !!(await db.query(table).get()&&await db.query(pendingProduction).get(target));
}

// This cursor is scoped by the authenticated chat, never by a model-selected
// session id. Neither a stale explicit base nor an omitted one advances it.
export async function observeProduction(store:Store,owner:GraphOwner,systemId:string,expected?:unknown,ownRelease?:string) {
  const system=await store.getBusinessSystem(systemId);
  if(!system||expected!==undefined&&setupRevision(system)!==expected)return;
  const release=await store.listGraphReleases(systemId,false);
  if(!release||release.activeReleaseId!==(system.metadata.graphReleaseId??null)||ownRelease&&release.activeReleaseId!==ownRelease)return;
  const resources="dbPath" in store?localCatalog(store.db,systemId):await providerCatalog(store.db,systemId,false);
  if(!await store.db.query(graphOwnerQuery).get(...graphOwnerParams(owner,systemId)))rejectManagement("FOREMAN_CLAIM_INACTIVE");
  const read:Observation={architecture:setupRevision(system),graph:release.baseRevision,
    releaseId:typeof release.activeReleaseId==="string"?release.activeReleaseId:null,resources:resources.resourcesDigest};
  await store.setPlatformRecord(cursor(owner,systemId),read);
  return read;
}

export async function graphGuard(store:Store,owner:GraphOwner,systemId:string,expected:unknown,architecture:boolean) {
  let value=(await store.getPlatformRecord(cursor(owner,systemId)))?.value;
  if(!value&&!owner.sessionId) {
    // Legacy first writes may target a new business. Existing production
    // architectures still require the original read/validation contract.
    if(architecture&&expected===undefined&&(await store.getBusinessSystem(systemId))?.productionArchitecture)return;
    value=await observeProduction(store,owner,systemId);
  }
  if(!value||typeof value.architecture!=="string"||typeof value.graph!=="string"||typeof value.resources!=="string"||
    expected!==undefined&&expected!==(architecture?value.architecture:value.graph))return;
  return {owner,read:value as Observation};
}

// Only the CAS review copy may contain a proposal. SQL command evidence,
// conversation bodies and receipts carry opaque references and digests.
export function proposalCopy(value:unknown) {
  const safe=sanitizePortableValue(value,[]);
  return JSON.parse(JSON.stringify(safe,(key,item)=>{
    if(/account|login|cookie|private.?key|session|credential|access.?key|authorization|token|password|secret|vault/i.test(key))return undefined;
    if(typeof item==="string")return redactForemanText(item)
      .replace(/\b(?:Bearer|Basic)\s+[a-z0-9_+/.-]{6,}|\b(?:sk-|gh[pousr]_|github_pat_|xox[baprs]-)[a-z0-9_.-]{8,}|\beyJ[\w-]+\.[\w-]+\.[\w-]+/gi,"[REDACTED]")
      .replace(/-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?-----END [^-]*PRIVATE KEY-----/g,"[REDACTED]");
    return item;
  }));
}

export type ReviewTransaction={store:AsyncBusinessStore;afterCommit:Array<()=>Promise<void>|void>};
export async function submitGraphCompetition(resources:ResourceManager,systemId:string,guard:GraphGuard,
  operation:"architecture"|"graph"|"rollback",proposal:unknown,transaction?:ReviewTransaction) {
  const {owner,read}=guard;
  const authorize=async(db:AsyncStateDatabase)=>{
    if(!await db.query(graphOwnerQuery).get(...graphOwnerParams(owner,systemId)))rejectManagement("FOREMAN_CLAIM_INACTIVE");
  };
  return resources.productionCompetition({systemId,operation,proposal:proposalCopy(proposal),read,
    foreman:true,sessionId:owner.sessionId,request:fingerprint([owner.inboxId,owner.requestId])},authorize,transaction);
}

export async function reviewLegacyMove(store:Store,resources:ResourceManager,systemId:string,
  operation:"graph"|"rollback",expected:unknown,atStart:string|undefined,proposal:unknown,guard?:GraphGuard,transaction?:ReviewTransaction) {
  const history=await store.listGraphReleases(systemId);
  if(!history||history.architectureManaged||typeof expected!=="string")return;
  if(operation==="rollback"&&!history.items.some(item=>item.id===proposal&&item.status==="published"))return;
  const value=operation==="rollback"?{rollbackOf:proposal}:proposal;
  if(guard)return submitGraphCompetition(resources,systemId,guard,operation,value,transaction);
  if(history.baseRevision===expected)return;
  if(atStart!==expected){
    const original=history.items.find(item=>item.status==="published"&&graphRevision(item.id,JSON.stringify(item.graph))===expected);
    // A stale editor sending back its unchanged view (or targeting that
    // exact revision) has no independently authored candidate to arbitrate.
    if(!original||(operation==="rollback"?original.id===proposal:fingerprint(original.graph)===fingerprint(proposal)))return;
  }
  const copy=proposalCopy(value);
  return resources.productionCompetition({systemId,operation,read:{graph:expected},proposal:copy,
    request:fingerprint([operation,systemId,expected,copy])},async db=>{
      if(!await db.query("SELECT id FROM business_systems WHERE id=?").get(systemId))rejectManagement("MANAGEMENT_NOT_FOUND");
    },transaction);
}

// A client-supplied stale string is not evidence of a race. Only a saved,
// unpublished draft tied to a frozen input receipt may create a review.
export async function reviewFrozenDraft(store:Store,resources:ResourceManager,systemId:string,id:string,
  owner?:GraphOwner,transaction?:ReviewTransaction) {
  const release=await store.listGraphReleases(systemId);
  const draft=release?.items.find(row=>row.id===id&&row.status==="draft");
  if(!release||!draft||release.architectureManaged)return;
  const receipt=await store.db.query<{input_hash:string}>(readReleaseInputs).get(id,systemId);
  if(!receipt)return;
  const current="dbPath" in store?localCatalog(store.db,systemId):await providerCatalog(store.db,systemId,false);
  if(draft.baseRevision===release.baseRevision&&receipt.input_hash===fingerprint([draft.graph,current.resourcesDigest])
    &&!await store.db.query(pendingProduction).get("production:"+systemId))return;
  const read={draft:id,baseRevision:draft.baseRevision,baseId:draft.baseReleaseId,inputs:receipt.input_hash};
  return resources.productionCompetition({systemId,operation:"publish",read,proposal:proposalCopy(draft.graph),
    ...(owner&&{sessionId:owner.sessionId,foreman:true}),request:fingerprint(["publish-conflict",systemId,read])},async db=>{
    if(owner&&!await db.query(graphOwnerQuery).get(...graphOwnerParams(owner,systemId)))rejectManagement("FOREMAN_CLAIM_INACTIVE");
    const immutable=await db.query("SELECT graph FROM business_graph_releases WHERE business_system_id=? AND id=? AND published_at IS NULL")
      .get(systemId,id);
    if(!immutable||fingerprint(JSON.parse(immutable.graph))!==fingerprint(draft.graph))rejectManagement("GRAPH_RELEASE_STALE");
  },transaction);
}

export const scriptTarget=(system:string,id:string)=>"production:script:"+fingerprint([system,id]);
export const priorScriptKey=(unit:BusinessUnit)=>"script-prior:"+fingerprint([unit.businessSystemId,unit.id]);
export function scriptRevision(unit:BusinessUnit) {
  return fingerprint([unit.businessSystemId,unit.id,unit.projectId??null,unit.metadata.operator_mode??"harness",unit.metadata.script??null]);
}
export type ScriptGuard={expected:string;owner?:GraphOwner;projectId?:string};
const scriptCursor=(owner:GraphOwner,unit:BusinessUnit)=>"script-read:"+fingerprint([owner.sessionId??owner.inboxId,unit.businessSystemId,unit.id]);
export async function observeScript(store:Store,unit:BusinessUnit,owner?:GraphOwner) {
  const baseRevision=scriptRevision(unit);
  if(owner) {
    if(!await store.db.query(graphOwnerQuery).get(...graphOwnerParams(owner,unit.businessSystemId)))rejectManagement("FOREMAN_CLAIM_INACTIVE");
    await store.setPlatformRecord(scriptCursor(owner,unit),{baseRevision});
  }
  return baseRevision;
}
export async function writeScript(store:Store,unit:BusinessUnit,source:string,expectedRevision:unknown,
  resources:()=>Promise<ResourceManager>,scope?:{graphOwner?:GraphOwner;projectId?:string},transaction?:ReviewTransaction) {
  const owner=scope?.graphOwner;
  const seen=owner&&(await store.getPlatformRecord(scriptCursor(owner,unit)))?.value.baseRevision;
  let expected=typeof seen==="string"?seen:scriptRevision(unit);
  if(expectedRevision!==undefined&&expectedRevision!==expected){
    if(owner||typeof expectedRevision!=="string"||(await store.getPlatformRecord(priorScriptKey(unit)))?.value.baseRevision!==expectedRevision)
      return {stale:true};
    expected=expectedRevision;
  }
  const systemId=unit.businessSystemId;
  try {
    const updated=await store.updateBusinessUnitScript(systemId,unit.id,source,"foreman",{expected,owner,projectId:scope?.projectId});
    if(updated&&owner)await observeScript(store,updated,owner);
    return {updated};
  } catch(error) {
    if(!(error instanceof FactoryError)||error.code!=="BUSINESS_SCRIPT_REVISION_CONFLICT")throw error;
  }
  const read={operator:unit.id,baseRevision:expected};
  const proposal=proposalCopy({unitId:unit.id,source});
  const review=await (await resources()).productionCompetition({systemId,operation:"script",proposal,read,
    operator:unit.id,foreman:!!owner,sessionId:owner?.sessionId,
    request:owner?fingerprint([owner.inboxId,owner.requestId]):fingerprint([systemId,read,proposal])},async db=>{
      if(owner&&!await db.query(graphOwnerQuery).get(...graphOwnerParams(owner,systemId)))rejectManagement("FOREMAN_CLAIM_INACTIVE");
      const active=await db.query("SELECT project_id FROM business_units WHERE id=? AND business_system_id=? AND kind='operator'")
        .get(unit.id,systemId);
      if(!active||active.project_id!==(unit.projectId??null))rejectManagement("FORBIDDEN_SCOPE");
    },transaction);
  return {review};
}
