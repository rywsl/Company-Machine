import { AsyncBusinessStore } from "./async-db";
import { insertArbitrationSession } from "./foreman-sessions";
import { attachRecommendations, assignedCase, type ArbitrationOwner } from "./foreman-arbitration";
import { prioritySeconds, validPrioritySeconds, type PriorityPolicy } from "./execution-priority";
import { canonicalJson, randomUuid } from "./legacy/foundation";
import { type CommandContext, CommandLedger, dbNow, fingerprint, lockResources, lockSuffix, rejectManagement, requiredId, writeTransaction } from "./management-command";
import { patchResourceTree, readResourceTree, resourceTreeIndex, writeResourceTree } from "./resource-tree";
import type { AsyncStateDatabase as DB } from "./state-database";
import type { BlobProvider } from "./providers";
import { upsert } from "./sql";
import { providerCatalog } from "./production-releases";
import { scriptTarget, type ReviewTransaction } from "./production-coordination";

const definitions = [
  `CREATE TABLE IF NOT EXISTS management_revisions (
    revision_id VARCHAR(64) PRIMARY KEY, resource_id VARCHAR(191) NOT NULL, tree_digest VARCHAR(71) NOT NULL,
    parents TEXT NOT NULL, inputs TEXT NOT NULL, actor_id VARCHAR(191) NOT NULL, session_id VARCHAR(128),
    intent_hash VARCHAR(71) NOT NULL, created_at BIGINT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS management_refs (
    resource_id VARCHAR(191) PRIMARY KEY, head_id VARCHAR(64) NOT NULL, generation BIGINT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS management_workspaces (
    id VARCHAR(64) PRIMARY KEY, resource_id VARCHAR(191) NOT NULL, base_id VARCHAR(64), base_generation BIGINT NOT NULL,
    reads_json TEXT NOT NULL, session_id VARCHAR(128), draft_id VARCHAR(64), created_at BIGINT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS management_conflicts (
    id VARCHAR(64) PRIMARY KEY, resource_id VARCHAR(191) NOT NULL, session_id VARCHAR(128) NOT NULL,
    generation BIGINT NOT NULL, baseline TEXT NOT NULL, candidates TEXT NOT NULL, state VARCHAR(24) NOT NULL,
    owner_token VARCHAR(160), expires_at BIGINT, inbox_id VARCHAR(64), decision TEXT, updated_at BIGINT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS management_lineage (
    link_id VARCHAR(71) PRIMARY KEY, source_id VARCHAR(191) NOT NULL, target_id VARCHAR(191) NOT NULL, relation VARCHAR(40) NOT NULL)`,
];
type Conflict = {id:string; resource_id:string; generation:number; session_id:string; state:string; baseline:string;
  candidates:string; decision:string|null; owner_token:string|null; expires_at:number|null; inbox_id:string|null};
type Version = {resourceId:string; head:string|null; generation:number};
type Revision = {revision_id:string; resource_id:string; tree_digest:string; parents:string; inputs:string};
type Workspace = {id:string; resource_id:string; base_id:string|null; base_generation:number; reads_json:string;
  session_id:string|null; draft_id:string|null};
type Metadata = {requestId:string;intentId?:string;sessionId?:string};
export type ResourceFilePatch=string|{base64:string;executable?:boolean}|null;
type Write = Metadata & {workspaceId:string; expectedDraft:string|null; changes:Record<string,ResourceFilePatch>; submit:boolean};
type SavedWrite={revisionId:string;treeDigest:string;conflict:{id:string;inboxId:string|null}|null;status:string};
type Arbitration = {mergeDraft?:string;decision:"retain"|"adopt"|"merge"|"revise"|"escalate"|"prioritize"; candidate?:string; expectedGeneration:number; token:string;reuseSeconds?:number};
function reuse(input:Pick<Arbitration,"decision"|"reuseSeconds">) {
  if(input.reuseSeconds===undefined)return {};
  if(input.decision!=="prioritize"||!validPrioritySeconds(input.reuseSeconds))rejectManagement("MANAGEMENT_DECISION_INVALID");
  return {reuseSeconds:input.reuseSeconds};
}
type Options = {
  businessCatalog?:"local"|"provider";
  notify?:(inboxId:string)=>void;
  prioritize?:(resourceId:string,taskId:string,taskIds:string[],db:DB,policy:PriorityPolicy)=>Promise<number|undefined>;
};
const admin="administrator";
const resourceKey=(id:string)=>{
  if(!/^(?:project|machine|skill|contract|policy|configuration|material|business|operator|registry|harness|platform|foreman):[^/]+/.test(id))
    rejectManagement("MANAGEMENT_RESOURCE_INVALID");
  return requiredId(id);
};
const failMissing=()=>rejectManagement("MANAGEMENT_NOT_FOUND");
const publicConflict=(item:Conflict)=>({id:item.id,resourceId:item.resource_id,sessionId:item.session_id,
  generation:Number(item.generation),state:item.state,baseline:JSON.parse(item.baseline),candidates:JSON.parse(item.candidates),
  decision:item.decision?JSON.parse(item.decision):null,inboxId:item.inbox_id});

export async function recordLineage(db:DB,source:string,target:string,relation:string) {
  const sql=upsert(db.dialect??"sqlite","management_lineage",
    ["link_id","source_id","target_id","relation"],["link_id"],["relation"]);
  await db.query(sql).run(fingerprint([source,target,relation]),source,target,relation);
}

async function ownership(db:DB,key:string,lock=false) {
  const [kind,id]=key.split(/:(.*)/);
  const suffix=lock?lockSuffix(db):"";
  if(kind==="business")return {business_system_id:id,project_id:null};
  if(kind==="project") return db.query(`SELECT id AS project_id,business_system_id FROM projects WHERE id=?${suffix}`).get(id);
  if(kind==="operator"||kind==="machine")return db.query(`SELECT project_id,business_system_id FROM business_units WHERE id=? AND kind=?${suffix}`).get(id,kind);
  return null;
}
async function implicitReads(db:DB,keys:string[]) {
  const derived=new Set<string>();
  for(const key of keys) {
    const owner=await ownership(db,key);
    if(!owner?.business_system_id)continue;
    const id=owner.business_system_id;
    derived.add("catalog:"+id);
    if(key!=="business:"+id)derived.add("business:"+id);
  }
  return [...derived];
}
async function version(db:DB,id:string,lock=false,source?:Options["businessCatalog"]):Promise<Version> {
  if(id.startsWith("catalog:")) {
    const system=id.slice(8);
    const suffix=lock?lockSuffix(db):"";
    const row=await db.query(`SELECT id,status,metadata FROM business_systems WHERE id=?${suffix}`).get(system);
    if(!row)return {resourceId:id,head:null,generation:0};
    const {resourcesDigest}=await providerCatalog(db,system,lock,source);
    const metadata=JSON.parse(row.metadata);
    // Include the collection, even when it is empty. Ignore transient worker status and progress.
    const head=fingerprint([row.status,metadata.graphReleaseId??null,metadata.graph??null,
      metadata.productionArchitecture??metadata.production_architecture??null,
      resourcesDigest]);
    return {resourceId:id,head,generation:1};
  }
  const row=await db.query("SELECT head_id,generation FROM management_refs WHERE resource_id=?"+(lock?lockSuffix(db):"")).get(id);
  return {resourceId:id,head:row?.head_id??null,generation:Number(row?.generation??0)};
}
async function revision(db:DB,id:string,resource?:string) {
  const row=await db.query<Revision>("SELECT * FROM management_revisions WHERE revision_id=?").get(id);
  if(!row || resource && row.resource_id!==resource) return failMissing();
  return row;
}
async function workspace(db:DB,id:string,lock=false) {
  return await db.query<Workspace>("SELECT * FROM management_workspaces WHERE id=?"+(lock?lockSuffix(db):"")).get(id)??failMissing();
}
async function advance(db:DB,base:Version,head:string) {
  const updated=base.head===null
    ? await db.query("INSERT INTO management_refs(resource_id,head_id,generation) VALUES(?,?,1)").run(base.resourceId,head)
    : await db.query("UPDATE management_refs SET head_id=?,generation=generation+1 WHERE resource_id=? AND head_id=? AND generation=?")
      .run(head,base.resourceId,base.head,base.generation);
  if (!updated.changes) rejectManagement("MANAGEMENT_REF_MOVED");
}
async function assertSession(db:DB,id?:string,resources:string[]=[]) {
  if (id===undefined) return;
  const session=await db.query(`SELECT status,kind,business_system_id,project_id FROM foreman_conversations WHERE id=?${lockSuffix(db)}`).get(requiredId(id,128));
  if (!session || session.status!=="active" || session.kind!=="chat") rejectManagement("FOREMAN_SESSION_NOT_AVAILABLE");
  if(session.business_system_id || session.project_id) for(const resource of [...new Set(resources)].sort()){
    const owner=await ownership(db,resource,true);
    if(!owner || session.business_system_id && session.business_system_id!==owner.business_system_id ||
      session.project_id && session.project_id!==owner.project_id) rejectManagement("FOREMAN_SESSION_NOT_AVAILABLE");
  }
}
async function assertWorkspaceScope(db:DB,sessionId:string|undefined,target:string,reads:Version[]) {
  if(!sessionId)return;
  // A project-scoped editor may observe the owning catalog's digest, never a
  // foreign project or dependency inherited from another editor's revision.
  const derived=await implicitReads(db,[target]);
  await assertSession(db,sessionId,[target,...reads.map(v=>v.resourceId).filter(key=>!derived.includes(key))]);
}
export class ResourceManager {
  private async readVersions(db:DB,ids:string[]) {
    const reads:Version[]=[];
    for(const id of [...new Set(ids)].sort()) reads.push(await version(db,id,true,this.options.businessCatalog));
    return reads;
  }
  private opening?:Promise<void>;
  constructor(readonly ledger:CommandLedger, readonly blob:BlobProvider, readonly options:Options={}) {}
  get db(){return this.ledger.db;}
  open() {return this.opening??=this.init().catch(err=>{this.opening=undefined;throw err;});}
  private async init() {
    await this.ledger.open();
    const create=async(db:DB)=>{for(const ddl of definitions) await db.exec(ddl);};
    if(this.db.dialect==="sqlite")await this.db.transaction(create);
    else await create(this.db);
  }
  async checkout(input:Metadata & {resourceId:string;dependencies?:string[]}) {
    await this.open();
    const target=resourceKey(input.resourceId);
    if(input.dependencies!==undefined && (!Array.isArray(input.dependencies)||input.dependencies.length>128))
      rejectManagement("MANAGEMENT_DEPENDENCIES_INVALID");
    const dependencies=(input.dependencies??[]).map(resourceKey);
    return this.ledger.run({...input,operation:"workspace.create",actor:admin,scope:target,
      input:{target,dependencies,session:input.sessionId??null}},ctx=>this.openWorkspace(ctx,target,dependencies,input.sessionId),
      async db=>{
        await assertSession(db,input.sessionId,[target,...dependencies]);
        if(!input.sessionId)return;
        const hash=fingerprint([target,"workspace.create",input.intentId??input.requestId]);
        const prior=await db.query<{outcome:string|null}>("SELECT outcome FROM management_intents WHERE intent_hash=?").get(hash);
        if(prior?.outcome)await assertWorkspaceScope(db,input.sessionId,target,JSON.parse(prior.outcome).reads);
      });
  }

  /** Git imports use the same locked baseline and dependency snapshot as an interactive checkout. */
  async openWorkspace({db,now}:CommandContext,resourceId:string,dependencies:string[]=[],sessionId?:string) {
      const target=resourceKey(resourceId);
      const derived=this.options.businessCatalog?await implicitReads(db,[target,...dependencies]):[];
      await lockResources(db,[target,...dependencies,...derived]);
      const baseline=await version(db,target,true);
      // Previously declared edges always participate in the next edit, even if a client omits them.
      const previous:Version[]=baseline.head?JSON.parse((await revision(db,baseline.head,target)).inputs):[];
      await assertWorkspaceScope(db,sessionId,target,previous);
      const reads=await this.readVersions(db,[...derived,...dependencies,...previous.map(r=>r.resourceId)].filter(id=>id!==target));
      const id=randomUuid();
      await db.query("INSERT INTO management_workspaces(id,resource_id,base_id,base_generation,reads_json,session_id,draft_id,created_at) VALUES (?,?,?,?,?,?,NULL,?)")
        .run(id,target,baseline.head,baseline.generation,canonicalJson(reads),sessionId??null,now);
      return {result:{workspaceId:id,baseline,reads,draft:null},evidence:{reads:[baseline,...reads]}};
  }

  async write(input:Write) {
    await this.open();
    const ws=await workspace(this.db,requiredId(input.workspaceId));
    const target=ws.resource_id;
    if ((input.sessionId??null)!==ws.session_id) rejectManagement("MANAGEMENT_WORKSPACE_OWNER");
    if(!input.changes || typeof input.changes!=="object" || Array.isArray(input.changes) ||
       typeof input.submit!=="boolean" || input.expectedDraft!==null && typeof input.expectedDraft!=="string")
      rejectManagement("MANAGEMENT_PATCH_INVALID");
    const command={requestId:input.requestId,intentId:input.intentId,operation:"workspace.write",scope:target,actor:admin,
      input:{workspace:ws.id,draft:input.expectedDraft,changes:input.changes,submit:input.submit}};
    const reads:Version[]=JSON.parse(ws.reads_json);
    const authorize=(db:DB)=>assertWorkspaceScope(db,input.sessionId,target,reads);
    const replay=await this.ledger.replay<SavedWrite>(command,authorize);
    if(replay)return replay;
    const changes=new Map<string,Uint8Array|null>();
    const modes=new Map<string,boolean>();
    for(const [name,data] of Object.entries(input.changes)) {
      let bytes:Uint8Array|null=null;
      if(typeof data==="string")bytes=new TextEncoder().encode(data);
      else if(data!==null) {
        if(!data || typeof data!=="object" || Object.keys(data).some(key=>key!=="base64"&&key!=="executable") ||
          typeof data.base64!=="string" || data.executable!==undefined && typeof data.executable!=="boolean")
          rejectManagement("MANAGEMENT_PATCH_INVALID");
        if(data.executable!==undefined)modes.set(name,data.executable);
        const decoded=Buffer.from(data.base64,"base64");
        if(decoded.toString("base64")!==data.base64)rejectManagement("MANAGEMENT_PATCH_INVALID");
        bytes=decoded;
      }
      if (/(^|\/)(?:\.env(?:\..*)?|\.ssh|\.git|\.npmrc|credentials(?:\.json)?|cookies?(?:\.json)?|[^/]+\.(?:pem|key|pfx))($|\/)/i.test(name)
        || bytes && /-----BEGIN [A-Z ]*PRIVATE KEY-----|(?:password|access_token|api_key|authorization)["']?\s*[:=]\s*["']?[^\s${]{6}/i.test(new TextDecoder().decode(bytes)))
        rejectManagement("MANAGEMENT_SECRET_FORBIDDEN");
      changes.set(name,bytes);
    }
    if (ws.draft_id!==input.expectedDraft) rejectManagement("MANAGEMENT_DRAFT_MOVED");
    const parent=input.expectedDraft??ws.base_id;
    const original=parent?await revision(this.db,parent,target):null;
    const root=original?await patchResourceTree(this.blob,original.tree_digest,changes,modes)
      :await writeResourceTree(this.blob,new Map([...changes].flatMap(([key,value])=>value?[[key,value] as const]:[])),modes);
    const outcome=await this.ledger.run(command,async ({db,now,intentHash})=>{
      await lockResources(db,[target,...reads.map(r=>r.resourceId)]);
      const current=await workspace(db,ws.id,true);
      if(current.draft_id!==input.expectedDraft || current.base_id!==ws.base_id || current.base_generation!==ws.base_generation) rejectManagement("MANAGEMENT_DRAFT_MOVED");
      const id=randomUuid();
      const parents=parent?[parent]:[];
      await db.query(`INSERT INTO management_revisions(revision_id,resource_id,tree_digest,parents,inputs,actor_id,session_id,intent_hash,created_at)
        VALUES(?,?,?,?,?,?,?,?,?)`).run(id,target,root,canonicalJson(parents),ws.reads_json,admin,ws.session_id,intentHash,now);
      await db.query("UPDATE management_workspaces SET draft_id=? WHERE id=?").run(id,ws.id);
      for(const p of parents) await recordLineage(db,p,id,"parent");
      for(const r of reads) if(r.head) await recordLineage(db,r.head,id,"uses");
      const actual=await version(db,target,true);
      const observed=await this.readVersions(db,reads.map(r=>r.resourceId));
      const changed=actual.head!==ws.base_id||actual.generation!==Number(ws.base_generation)||canonicalJson(observed)!==canonicalJson(reads)
        || input.submit && !!await db.query(`SELECT id FROM management_conflicts WHERE resource_id=? AND state IN ('open','escalated')${lockSuffix(db)}`).get(target);
      const evidence={readSet:reads,writeSet:[{resourceId:target,expectedHead:ws.base_id,generation:ws.base_generation}],observed,actual};
      let conflict:{id:string;inboxId:string|null}|null=null;
      if(input.submit && changed) conflict=await this.newConflict(db,target,[id],[actual,...observed],now);
      if(input.submit && !changed) {
        await advance(db,actual,id);
        await db.query("UPDATE management_workspaces SET base_id=?,base_generation=?,draft_id=NULL WHERE id=?").run(id,actual.generation+1,ws.id);
      }
      return {result:{revisionId:id,treeDigest:root,conflict,status:conflict?"conflict":input.submit?"committed":"draft"},evidence};
    },authorize);
    if(!outcome.replay && outcome.result.conflict?.inboxId)this.options.notify?.(outcome.result.conflict.inboxId);
    return outcome;
  }

  private async newConflict(db:DB,target:string,ids:string[],baseline:Version[],now:number) {
    const cases=db.query<Conflict>("SELECT * FROM management_conflicts WHERE resource_id=? AND state IN ('open','escalated') ORDER BY id"+lockSuffix(db));
    // A host may have several independent queues. Only overlapping contenders
    // can extend an existing execution case. Revisions still share one head.
    const prior=target.startsWith("execution:")?(await cases.all(target)).find(item=>
      (JSON.parse(item.candidates) as string[]).some(id=>ids.includes(id))):await cases.get(target);
    const id=prior?.id??randomUuid();
    const candidates:string[]=prior?JSON.parse(prior.candidates):[];
    const added=ids.filter(key=>!candidates.includes(key));
    if (!added.length) return {id,inboxId:null};
    const session=prior?.session_id??await insertArbitrationSession(db,id,new Date(now).toISOString());
    const versions:Version[]=prior?JSON.parse(prior.baseline):[];
    const deps=[...new Set([...versions,...baseline].map(v=>v.resourceId))].filter(key=>key!==target);
    const snapshot=target.startsWith("execution:")?[]:[await version(db,target,true),...await this.readVersions(db,deps)];
    const next=canonicalJson([...candidates,...added]);
    // Coalesce bursts into the queued review. A claimed or completed turn may have
    // already inspected an earlier generation, so schedule its successor in the same session.
    const previous=prior?.inbox_id && await db.query(`SELECT status FROM foreman_outbox WHERE id=?${lockSuffix(db)}`).get(prior.inbox_id);
    const enqueue=!prior || prior.state==="open" && (!previous || !["queued","paused"].includes(previous.status));
    const inboxId=enqueue?(await new AsyncBusinessStore(db).enqueueForemanTalk({
      role:"system",body:"请核对案件 "+id+" 的竞争变更。通过邮箱 conflict.inspect {} 读取案件，再用 conflict.inspect {candidate} 核对各候选的证据。"
        +"通过 conflict.resolve {expectedGeneration,decision,reason,candidate?} 在现有权限和预算内直接裁决。"
        +"版本变更可选 retain、adopt、revise、escalate，执行资源可选 prioritize、escalate。仅 adopt 和 prioritize 携带 candidate。"
        +(target.startsWith("execution:")?"prioritize 仅对可唯一匹配的相同竞争默认复用 900 秒，可传整数 reuseSeconds 设为 0 至 900 秒，0 表示仅本次生效。":"")
        +(target.startsWith("git-ref:")?"Git 远端分支竞争仅允许 retain、revise 或 escalate。结案后需要重新授权并核对远端才能推送。":"")
        +(target.startsWith("production:")?"生产变更采用候选只确认拟议方案。必须重新读取业务、检查依赖并通过原有审批、回放和发布验证，不能直接改变生产。":"")
        +"证据不足、需要原有审批或超出权限时用 escalate 转人工。仅需提出建议时用 conflict.recommend，参数相同。不得增加授权或预算。",
      metadata:{kind:"conflict_review",foreman_session_id:session,conflict_id:id,resource_id:target}
    })).envelope.id:null;
    if(prior) {
      await db.query(`UPDATE management_conflicts SET generation=generation+1,candidates=?,baseline=?,owner_token=NULL,expires_at=NULL,
        inbox_id=?,updated_at=? WHERE id=?`).run(next,canonicalJson(snapshot),inboxId??prior.inbox_id,now,id);
      return {id,inboxId};
    }
    await db.query(`INSERT INTO management_conflicts(id,resource_id,session_id,generation,baseline,candidates,state,inbox_id,updated_at)
      VALUES(?,?,?,1,?,?,'open',?,?)`).run(id,target,session,canonicalJson(snapshot),next,inboxId,now);
    return {id,inboxId};
  }

  async productionCompetition(change:{systemId:string;operation:"architecture"|"graph"|"publish"|"rollback"|"script";
    operator?:string;foreman?:boolean;
    sessionId?:string;request:string;proposal:unknown;read:Record<string,unknown>},
    authorize:(db:DB)=>Promise<void>,transaction?:ReviewTransaction) {
    await this.open();
    const {systemId,operation,read,request,sessionId,proposal}=change;
    const target=change.operator?scriptTarget(systemId,change.operator):"production:"+requiredId(systemId,128);
    const catalogId="catalog:"+systemId;
    const actor=change.foreman?"foreman":admin;
    const document={systemId,operation,read,proposal};
    const tree=await writeResourceTree(this.blob,new Map([["proposal.json",new TextEncoder().encode(canonicalJson(document))]]));
    // A frozen proposal has one business identity across sessions and clients.
    const input={tree};
    const result=await this.ledger.run({actor,scope:target,operation:"production.competition",
      requestId:request,intentId:fingerprint(input),input},async({db,now,intentHash})=>{
      await lockResources(db,[target,catalogId]);
      const observed=await this.readVersions(db,[catalogId]);
      if(!observed[0].head)failMissing();
      const candidate=randomUuid();
      await db.query(`INSERT INTO management_revisions(revision_id,resource_id,tree_digest,parents,inputs,actor_id,session_id,intent_hash,created_at)
        VALUES(?,?,?,?,?,?,?,?,?)`).run(candidate,target,tree,"[]",canonicalJson(observed),actor,sessionId??null,intentHash,now);
      await recordLineage(db,"business:"+systemId,candidate,"proposed");
      const item=await this.newConflict(db,target,[candidate],observed,now);
      return {result:{conflictId:item.id,candidate,inboxId:item.inboxId},evidence:{readSet:read,observed,writeSet:[target]}};
    },authorize,transaction?.store.db);
    const {conflictId,candidate,inboxId}=result.result;
    if(!result.replay&&inboxId) {
      const notify=()=>this.options.notify?.(inboxId);
      if(transaction)transaction.afterCommit.push(notify);
      else notify();
    }
    return {status:"conflict",conflictId,candidate};
  }

  /** Preserve the two ref observations for review. No remote URL, login or
   * credential is included. A decision never grants the right to push. */
  async gitCompetition(destination:string,change:{repository:string;branch:string;expected:string|null;remote:string|null;proposed:string},
    authorize:(db:DB)=>Promise<void>) {
    await this.open();
    const target="git-ref:"+requiredId(destination,71);
    const command={actor:admin,scope:target,operation:"git.competition",requestId:fingerprint(change),input:change};
    const replay=await this.ledger.replay(command,authorize);
    if(replay)return;
    const tree=await writeResourceTree(this.blob,new Map([["git-ref.json",new TextEncoder().encode(canonicalJson(change))]]));
    const result=await this.ledger.run(command,async({db,now,intentHash})=>{
      await lockResources(db,[target]);
      const revisionId=randomUuid();
      await db.query(`INSERT INTO management_revisions(revision_id,resource_id,tree_digest,parents,inputs,actor_id,session_id,intent_hash,created_at)
        VALUES(?,?,?,?,?,?,?,?,?)`).run(revisionId,target,tree,"[]","[]",admin,null,intentHash,now);
      await recordLineage(db,"git:"+change.repository+"/"+change.proposed,revisionId,"proposed");
      const item=await this.newConflict(db,target,[revisionId],[],now);
      return {result:item,evidence:{revisionId}};
    },authorize);
    if(!result.replay && result.result.inboxId)this.options.notify?.(result.result.inboxId);
  }

  async contention(target:string,taskIds:string[],tx?:DB) {
    await this.open();
    if (!requiredId(target).startsWith("execution:") || new Set(taskIds).size<2) rejectManagement("MANAGEMENT_CONFLICT_INVALID");
    const create=async(db:DB)=>{
      await this.ledger.authority(db);
      await lockResources(db,[target]);
      return this.newConflict(db,target,taskIds.map(id=>requiredId(id)),[],await dbNow(db));
    };
    // For a scheduler transaction, the caller sends the notification only after COMMIT.
    if(tx)return create(tx);
    const result=await writeTransaction(this.db,create);
    if(result.inboxId) this.options.notify?.(result.inboxId);
    return result;
  }

  private async lockedCase(db:DB,id:string) {
    const ref=await db.query<Conflict>("SELECT * FROM management_conflicts WHERE id=?").get(id)??failMissing();
    const baseline:Version[]=JSON.parse(ref.baseline);
    await lockResources(db,[ref.resource_id,...baseline.map(v=>v.resourceId)]);
    const current=await db.query<Conflict>("SELECT * FROM management_conflicts WHERE id=?"+lockSuffix(db)).get(id)??failMissing();
    if (Number(current.generation)!==Number(ref.generation) || !["open","escalated"].includes(current.state))
      rejectManagement("MANAGEMENT_CONFLICT_MOVED");
    return current;
  }

  private async currentBaseline(db:DB,item:Conflict) {
    const reads:Version[]=JSON.parse(item.baseline);
    return reads.length?[await version(db,item.resource_id,true),...await this.readVersions(db,reads.slice(1).map(r=>r.resourceId))]:[];
  }

  async inspectAssigned(owner:ArbitrationOwner) {
    await this.open();
    return writeTransaction(this.db,async db=>{
      const epoch=await this.ledger.authority(db);
      const assigned=await assignedCase(db,owner,false);
      const item=await this.lockedCase(db,assigned.id);
      const current=await assignedCase(db,owner,true);
      const now=await dbNow(db);
      if(item.owner_token?.startsWith(epoch+"/")&&Number(item.expires_at)>now)return current;
      const baseline=await this.currentBaseline(db,item);
      if(canonicalJson(baseline)===item.baseline)return current;
      // Re-reading changed inputs invalidates every earlier preview and recommendation.
      await db.query("UPDATE management_conflicts SET baseline=?,generation=generation+1,owner_token=NULL,expires_at=NULL,updated_at=? WHERE id=?")
        .run(canonicalJson(baseline),now,item.id);
      return {...current,baseline,generation:current.generation+1};
    });
  }

  async claim(id:string,requestId:string) {
    await this.open();
    return this.ledger.run({requestId,actor:admin,scope:"case:"+requiredId(id,64),operation:"case.claim",input:{id}},
      async ({db,epoch,now})=>{
        const item=await this.lockedCase(db,id);
        if (item.owner_token?.startsWith(epoch+"/") && Number(item.expires_at)>now) rejectManagement("MANAGEMENT_ALREADY_CLAIMED");
        const token=epoch+"/"+randomUuid();
        const actual=await this.currentBaseline(db,item);
        const generation=Number(item.generation)+Number(canonicalJson(actual)!==item.baseline);
        await db.query("UPDATE management_conflicts SET owner_token=?,expires_at=?,generation=?,baseline=?,updated_at=? WHERE id=?")
          .run(token,now+60_000,generation,canonicalJson(actual),now,id);
        return {result:{token,generation,baseline:actual,expiresAt:now+60_000}};
      });
  }

  async decide(id:string,input:Arbitration & Metadata) {
    await this.open();
    if(!["retain","adopt","merge","revise","escalate","prioritize"].includes(input.decision))
      rejectManagement("MANAGEMENT_DECISION_INVALID");
    const decision={decision:input.decision,candidate:input.candidate??null,mergeDraft:input.mergeDraft??null,...reuse(input)};
    return this.ledger.run({requestId:input.requestId,actor:admin,scope:"case:"+requiredId(id,64),operation:"case.decide",
      input:{...decision,generation:input.expectedGeneration,token:input.token}},async ctx=>{
      const {db,now,epoch}=ctx;
      const item=await this.lockedCase(db,id);
      if(!item.owner_token || item.owner_token!==input.token || !item.owner_token.startsWith(epoch+"/") ||
        Number(item.expires_at)<=now || Number(item.generation)!==input.expectedGeneration)
        rejectManagement("MANAGEMENT_CONFLICT_MOVED");
      return this.applyDecision(ctx,item,input,admin);
    });
  }

  async resolveAssigned(owner:ArbitrationOwner,id:string,input:Omit<Arbitration,"token"|"mergeDraft"> & {requestId:string;reason:string}) {
    await this.open();
    const {expectedGeneration,decision,candidate,reason}=input;
    if(decision==="merge" || !reason.trim())rejectManagement("MANAGEMENT_DECISION_INVALID");
    return this.ledger.run({actor:"foreman",operation:"conflict.resolve",scope:"case:"+requiredId(id,64),
      requestId:input.requestId,intentId:"decision-"+expectedGeneration,
      input:{expectedGeneration,decision,candidate:candidate??null,reason,session:owner.sessionId,inbox:owner.inboxId,...reuse(input)}},
      async ctx=>{
        const item=await this.lockedCase(ctx.db,id);
        const current=await assignedCase(ctx.db,owner,true);
        if(current.id!==id || current.generation!==expectedGeneration)rejectManagement("MANAGEMENT_CONFLICT_MOVED");
        if(item.owner_token?.startsWith(ctx.epoch+"/") && Number(item.expires_at)>ctx.now)
          rejectManagement("MANAGEMENT_ALREADY_CLAIMED");
        return this.applyDecision(ctx,item,input,"foreman",reason);
      },async db=>{
        // Replays can outlive the case, never the owning turn or the writer epoch.
        const turn=await db.query("SELECT id FROM foreman_outbox WHERE id=? AND conversation_id=? AND claim_token=? AND status='claimed'")
          .get(owner.inboxId,owner.sessionId,owner.claimToken);
        if(!turn)rejectManagement("FOREMAN_ARBITRATION_UNAVAILABLE");
      });
  }

  private async applyDecision({db,now,intentHash}:CommandContext,item:Conflict,input:Omit<Arbitration,"token">,
    actor:"foreman"|"administrator",reason?:string) {
      const id=item.id;
      let rule:{reuseSeconds:number;reuseUntil:number|null}|undefined;
      const decision={decision:input.decision,candidate:input.candidate??null,mergeDraft:input.mergeDraft??null,
        actor,...(reason?{reason}:{})};
      const conflict=publicConflict(item);
      const {resourceId,candidates,baseline}=conflict as {resourceId:string;candidates:string[];baseline:Version[]};
      const {candidate,decision:action}=input;
      if(action==="prioritize" || action==="adopt" || action==="merge") {
        if(!candidate || !candidates.includes(candidate)) rejectManagement("MANAGEMENT_CANDIDATE_REQUIRED");
      }
      let head:string|null=null;
      if(resourceId.startsWith("execution:")) {
        if (action==="prioritize" && this.options.prioritize) {
          const reuseSeconds=input.reuseSeconds??prioritySeconds;
          const until=await this.options.prioritize(resourceId,candidate!,candidates,db,{caseId:id,reuseSeconds});
          rule={reuseSeconds,reuseUntil:until??null};
          Object.assign(decision,rule);
        }
        else if (action!=="escalate") rejectManagement("MANAGEMENT_DECISION_INVALID");
      } else {
        const actual=await version(db,resourceId,true);
        const reads=await this.readVersions(db,baseline.slice(1).map(r=>r.resourceId));
        if(canonicalJson([actual,...reads])!==item.baseline) rejectManagement("MANAGEMENT_CONFLICT_MOVED");
        if(action==="prioritize" || resourceId.startsWith("git-ref:") && !["retain","revise","escalate"].includes(action))
          rejectManagement("MANAGEMENT_DECISION_INVALID");
        head=actual.head;
        if(resourceId.startsWith("production:")) {
          // A production decision records a preferred proposal only. It may
          // not advance a release, rotate a binding, or mutate a live graph.
          if(action==="merge")rejectManagement("MANAGEMENT_DECISION_INVALID");
          if(action==="adopt")await revision(db,candidate!,resourceId);
        } else if(action==="adopt"||action==="merge") {
          let selected=await revision(db,candidate!,resourceId);
          if(actor==="foreman") {
            // Only advance a submitted catalog revision. Publishing, changing policy, granting access,
            // or charging a budget remain separate operations behind their original checks.
            const source=await db.query("SELECT session_id FROM management_revisions WHERE revision_id=?").get(selected.revision_id);
            if(source?.session_id)await assertWorkspaceScope(db,source.session_id,resourceId,JSON.parse(selected.inputs));
            if(!await db.query("SELECT 1 FROM management_workspaces WHERE resource_id=? AND draft_id=?").get(resourceId,selected.revision_id))
              rejectManagement("MANAGEMENT_DRAFT_MOVED");
          }
          const parents=[...new Set([...(actual.head?[actual.head]:[]),selected.revision_id])];
          if (action==="merge") {
            const draft=requiredId(input.mergeDraft,64);
            const owner=await db.query<Workspace>(`SELECT * FROM management_workspaces WHERE resource_id=? AND draft_id=?${lockSuffix(db)}`).get(resourceId,draft);
            if(!owner || !actual.head || owner.base_id!==actual.head || Number(owner.base_generation)!==actual.generation
              || owner.reads_json!==canonicalJson(reads) || candidates.includes(draft)) rejectManagement("MANAGEMENT_DECISION_INVALID");
            await assertWorkspaceScope(db,owner.session_id??undefined,resourceId,reads);
            selected=await revision(db,draft,resourceId);
            parents.push(draft);
          }
          head=randomUuid();
          await db.query(`INSERT INTO management_revisions(revision_id,resource_id,tree_digest,parents,inputs,actor_id,session_id,intent_hash,created_at)
            VALUES(?,?,?,?,?,?,?,?,?)`).run(head,resourceId,selected.tree_digest,canonicalJson(parents),canonicalJson(reads),actor,item.session_id,intentHash,now);
          for(const p of parents) await recordLineage(db,p,head,"parent");
          for(const r of reads) if(r.head) await recordLineage(db,r.head,head,"uses");
          await advance(db,actual,head);
        }
      }
      const state=action==="escalate"?"escalated":"resolved";
      await db.query(`UPDATE management_conflicts SET state=?,decision=?,generation=generation+1,owner_token=NULL,expires_at=NULL,updated_at=? WHERE id=?`)
        .run(state,canonicalJson(decision),now,id);
      if(state==="resolved") {
        await db.query("UPDATE foreman_outbox SET status='cancelled',business_status='no_change',business_reason='conflict-resolved',completed_at=? WHERE conversation_id=? AND status IN ('queued','paused')")
          .run(new Date(now).toISOString(),item.session_id);
        await db.query("UPDATE foreman_conversations SET status='closed' WHERE id=? AND kind='arbitration'").run(item.session_id);
      }
      return {result:{id,state,head,...rule},evidence:{...conflict,...decision}};
  }

  async conflicts() {
    await this.open();
    return attachRecommendations(this.db,
      (await this.db.query<Conflict>("SELECT * FROM management_conflicts ORDER BY updated_at DESC LIMIT 500").all()).map(publicConflict));
  }
  async resources() {
    await this.open();
    return this.db.query("SELECT * FROM management_refs ORDER BY resource_id").all();
  }
  async history(resource:string) {
    await this.open();
    return this.db.query<Revision>("SELECT * FROM management_revisions WHERE resource_id=? ORDER BY created_at DESC,revision_id").all(resourceKey(resource));
  }
  async files(id:string,paths?:string[],modes?:Map<string,boolean>,gitlinks=new Map<string,string>()) {
    await this.open();
    return readResourceTree(this.blob,(await revision(this.db,requiredId(id))).tree_digest,paths,modes,gitlinks);
  }
  async index(id:string) {
    await this.open();
    return Object.fromEntries(await resourceTreeIndex(this.blob,(await revision(this.db,requiredId(id))).tree_digest));
  }
  async lineage(id:string) {
    await this.open();
    return this.db.query("SELECT source_id,target_id,relation FROM management_lineage WHERE source_id=? OR target_id=? ORDER BY link_id").all(requiredId(id),id);
  }
}
