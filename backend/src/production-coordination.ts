import type { AsyncBusinessStore } from "./async-db";
import type { SqliteStore } from "./db";
import type { ResourceManager } from "./management-resources";
import type { AsyncStateDatabase } from "./state-database";
import { fingerprint, rejectManagement } from "./management-command";
import { localCatalog, providerCatalog } from "./production-releases";
import { setupRevision } from "./production-setup";
import { sanitizePortableValue } from "./portable-sanitizer";
import { redactForemanText } from "./foreman-credentials";

type Store=SqliteStore|AsyncBusinessStore;
export type GraphOwner={sessionId:string;claimToken:string;inboxId:string;requestId:string};
type Observation={architecture:string;graph:string;releaseId:string|null;resources:string};
export type GraphGuard={owner:GraphOwner;read:Observation};
const cursor=(owner:GraphOwner,systemId:string)=>"graph-read:"+fingerprint([owner.sessionId,systemId]);
export const graphReadRequired={code:"BUSINESS_GRAPH_READ_REQUIRED",message:"请先通过 business.architecture 读取当前业务及其依赖，再基于该版本提交。",
  field:"expectedRevision",nextAction:"business.architecture"};

export const graphOwnerQuery=`SELECT t.id FROM foreman_outbox t JOIN foreman_conversations s ON t.conversation_id=s.id
  WHERE t.id=? AND t.claim_token=? AND t.status='claimed' AND s.kind='chat' AND s.status='active' AND s.id=?
  AND (s.business_system_id IS NULL OR s.business_system_id=?)`;
export const graphOwnerParams=(owner:GraphOwner,systemId:string)=>[owner.inboxId,owner.claimToken,owner.sessionId,systemId];
export const pendingProduction="SELECT id FROM management_conflicts WHERE resource_id=? AND state IN ('open','escalated')";

// This cursor is scoped by the authenticated chat, never by a model-selected
// session id. Neither a stale explicit base nor an omitted one advances it.
export async function observeProduction(store:Store,owner:GraphOwner,systemId:string,expected:unknown) {
  const system=await store.getBusinessSystem(systemId);
  if(!system||setupRevision(system)!==expected)return;
  const release=await store.listGraphReleases(systemId);
  if(!release||release.activeReleaseId!==(system.metadata.graphReleaseId??null))return;
  const resources="dbPath" in store?localCatalog(store.db,systemId):await providerCatalog(store.db,systemId,false);
  if(!await store.db.query(graphOwnerQuery).get(...graphOwnerParams(owner,systemId)))rejectManagement("FOREMAN_CLAIM_INACTIVE");
  const read:Observation={architecture:setupRevision(system),graph:release.baseRevision,
    releaseId:typeof release.activeReleaseId==="string"?release.activeReleaseId:null,resources:resources.resourcesDigest};
  await store.setPlatformRecord(cursor(owner,systemId),read);
  return read;
}

export async function graphGuard(store:Store,owner:GraphOwner,systemId:string,expected:unknown,architecture:boolean) {
  const value=(await store.getPlatformRecord(cursor(owner,systemId)))?.value;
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
      .replace(/-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?-----END [^-]*PRIVATE KEY-----/g,"[REDACTED]");
    return item;
  }));
}

export type ReviewTransaction={store:AsyncBusinessStore;afterCommit:Array<()=>Promise<void>|void>};
export async function submitGraphCompetition(resources:ResourceManager,systemId:string,guard:GraphGuard,
  operation:"architecture"|"graph",proposal:unknown,transaction?:ReviewTransaction) {
  const {owner,read}=guard;
  const authorize=async(db:AsyncStateDatabase)=>{
    if(!await db.query(graphOwnerQuery).get(...graphOwnerParams(owner,systemId)))rejectManagement("FOREMAN_CLAIM_INACTIVE");
  };
  return resources.productionCompetition({systemId,operation,proposal:proposalCopy(proposal),read,
    sessionId:owner.sessionId,request:fingerprint([owner.inboxId,owner.requestId])},authorize,transaction);
}
