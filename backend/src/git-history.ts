import { GitProjection, branchName, gitOid } from "./git-projection";
import { loadRepository, saveRepository, type GitGateway, type Repository } from "./git-gateway";
import { canonicalJson, randomUuid } from "./legacy/foundation";
import { fingerprint, lockSuffix, rejectManagement, requiredId } from "./management-command";
import { recordLineage } from "./management-resources";
import type { AsyncStateDatabase as DB } from "./state-database";

export type Mapping={oid:string;revisionId:string;treeDigest:string};
type Link=Mapping & {repoId:string;workspaceId:string|null};
type Imported=Mapping & {workspaceId:string;resourceId:string;status:"draft";conflict:null;reused:boolean};
type Node={oid:string;treeDigest:string;parents:string[]};
type Input=Record<string,unknown>;

// Legacy mappings may describe a snapshot whose parents differ from the Git commit.
// Only links proven to preserve the entire parent chain are eligible for history reuse.
export const historySchema="CREATE TABLE IF NOT EXISTS management_git_history (mapping_id VARCHAR(71) PRIMARY KEY,workspace_id VARCHAR(64))";

async function history(db:DB,resource:string,repository?:string,lock=false) {
  const rows=await db.query("SELECT g.repo_id,g.git_oid,g.revision_id,g.tree_digest,h.workspace_id FROM management_git_history h "+
    "JOIN management_git_mappings g ON g.mapping_id=h.mapping_id JOIN management_revisions r ON r.revision_id=g.revision_id "+
    "AND r.tree_digest=g.tree_digest WHERE r.resource_id=?"+(repository?" AND g.repo_id=?":"")+
    " ORDER BY g.mapping_id"+(lock?lockSuffix(db):"")).all(resource,...(repository?[repository]:[]));
  return rows.map((r):Link=>({oid:r.git_oid,revisionId:r.revision_id,treeDigest:r.tree_digest,repoId:r.repo_id,workspaceId:r.workspace_id}));
}

const mappingId=(id:string,mapping:Mapping)=>fingerprint([id,mapping.oid,mapping.revisionId]);

export async function mapRevision(db:DB,id:string,mapping:Mapping,canonical=false) {
  const {oid,revisionId,treeDigest}=mapping;
  const key=mappingId(id,mapping);
  if(!await db.query("SELECT mapping_id FROM management_git_mappings WHERE mapping_id=?").get(key)) {
    await db.query("INSERT INTO management_git_mappings(mapping_id,repo_id,git_oid,revision_id,tree_digest) VALUES(?,?,?,?,?)")
      .run(key,id,oid,revisionId,treeDigest);
  }
  if(canonical && !await db.query("SELECT mapping_id FROM management_git_history WHERE mapping_id=?").get(key))
    await db.query("INSERT INTO management_git_history(mapping_id,workspace_id) VALUES(?,NULL)").run(key);
  await recordLineage(db,"git:"+id+"/"+oid,revisionId,"git-projection");
}

function command(repo:Repository,requestId:string,operation:string,input:Input) {
  return {actor:"administrator",scope:"git:"+repo.id,requestId,operation:"git."+operation,input};
}

async function prepareImport(gateway:GitGateway,repo:Repository,resourceId:string,oid:string) {
  const existing=await history(gateway.db,resourceId,repo.id);
  const known=new Map(existing.map(link=>[link.oid,link.treeDigest]));
  if(known.has(oid))return [];
  return GitProjection.with(gateway.blob,repo,async git=>{
    const additions:Node[]=[];
    const trees=new Map<string,string>();
    for(const item of await git.ancestry(oid)) {
      const {oid,tree,parents}=item;
      let treeDigest=known.get(oid)??trees.get(tree);
      if(!treeDigest) {
        const base=parents[0];
        const parent=base?{oid:base,treeDigest:known.get(base)??rejectManagement("GIT_HISTORY_INVALID")}:undefined;
        treeDigest=await git.importTree(oid,parent);
      }
      trees.set(tree,treeDigest);
      if(!known.has(oid))additions.push({oid,treeDigest,parents});
      known.set(oid,treeDigest);
    }
    return additions;
  });
}

export async function importGitHistory(gateway:GitGateway,repo:Repository,requestId:string,data:Input) {
  const branch=branchName(data.branch??"main");
  const ref=data.tracking===true?branch.replace("refs/heads/","refs/remotes/origin/"):branch;
  const resourceId=requiredId(data.resourceId);
  const oid=data.expectedOid;
  if(typeof oid!=="string"||!gitOid.test(oid))rejectManagement("GIT_REF_MOVED");
  const cmd=command(repo,requestId,"import",{oid,resourceId,ref});
  const replay=await gateway.ledger.replay<Imported>(cmd);
  if(replay)return replay;
  if(repo.refs[ref]!==oid)rejectManagement("GIT_REF_MOVED");
  const additions=await prepareImport(gateway,repo,resourceId,oid);
  return gateway.ledger.run<Imported>(cmd,async ctx=>{
    const {db,now,intentHash}=ctx;
    if((await loadRepository(db,repo.id,true)).refs[ref]!==oid)rejectManagement("GIT_REF_MOVED");
    const links=await history(db,resourceId,repo.id,true);
    const prior=links.find(link=>link.oid===oid&&link.workspaceId);
    const saved=(link:Mapping,workspaceId:string,reused:boolean):Imported=>({
      resourceId,workspaceId,oid,revisionId:link.revisionId,treeDigest:link.treeDigest,status:"draft",conflict:null,reused
    });
    if(prior)return {result:saved(prior,prior.workspaceId!,true)};
    const {result:ws}=await gateway.resources.openWorkspace(ctx,resourceId);
    const known=new Map<string,Mapping>(links.map(link=>[link.oid,link]));
    for(const node of additions) {
      if(known.has(node.oid))continue;
      const parents=node.parents.map(key=>known.get(key)?.revisionId??rejectManagement("GIT_HISTORY_INVALID"));
      const revisionId=randomUuid();
      const mapping={oid:node.oid,revisionId,treeDigest:node.treeDigest};
      await db.query("INSERT INTO management_revisions(revision_id,resource_id,tree_digest,parents,inputs,actor_id,session_id,intent_hash,created_at) "+
        "VALUES(?,?,?,?,?,?,NULL,?,?)").run(revisionId,resourceId,node.treeDigest,canonicalJson(parents),canonicalJson(ws.reads),"administrator",intentHash,now);
      for(const parent of parents)await recordLineage(db,parent,revisionId,"parent");
      for(const read of ws.reads)if(read.head)await recordLineage(db,read.head,revisionId,"uses");
      await mapRevision(db,repo.id,mapping,true);
      known.set(node.oid,mapping);
    }
    const head=known.get(oid)??rejectManagement("GIT_HISTORY_INVALID");
    await db.query("UPDATE management_workspaces SET draft_id=? WHERE id=?").run(head.revisionId,ws.workspaceId);
    await db.query("UPDATE management_git_history SET workspace_id=? WHERE mapping_id=?").run(ws.workspaceId,mappingId(repo.id,head));
    return {result:saved(head,ws.workspaceId,false),evidence:{readSet:[ws.baseline,...ws.reads],ref,oid}};
  });
}

type Revision={revision_id:string;tree_digest:string;parents:string;operation:string|null;outcome:string|null};
type Exported={repoId:string;refs:Record<string,string>;generation:number;mapping:Mapping;history:"complete"|"snapshot";commits:number};

function parentsOf(row:Revision) {
  const parents:unknown=JSON.parse(row.parents);
  if(!Array.isArray(parents)||parents.some(id=>typeof id!=="string"))rejectManagement("GIT_HISTORY_INVALID");
  return parents as string[];
}

function sharedAncestor(row:Revision) {
  if(!row.outcome)return false;
  const receipt=JSON.parse(row.outcome);
  // A workspace may have moved on. Check the immutable receipt, not its current draft pointer.
  if(row.operation==="workspace.write")return receipt.status==="committed" && receipt.revisionId===row.revision_id;
  if(row.operation==="git.import")return receipt.revisionId!==row.revision_id;
  if(row.operation==="conflict.resolve")return receipt.head===row.revision_id;
  return false;
}

/** Parent-first traversal, independent of timestamps. A mapped destination commit is a proven boundary. */
function exportOrder(tip:string,rows:Map<string,Revision>,local:Map<string,Link>,approved:Set<string>) {
  const visiting=new Set<string>(),done=new Set<string>(),ordered:Revision[]=[];
  const pending=[{id:tip,close:false}];
  while(pending.length) {
    const {id,close}=pending.pop()!;
    if(done.has(id)||local.has(id))continue;
    const row=rows.get(id)??rejectManagement("GIT_HISTORY_INVALID");
    if(close) {
      visiting.delete(id);
      done.add(id);
      ordered.push(row);
      continue;
    }
    if(visiting.has(id))rejectManagement("GIT_HISTORY_INVALID");
    // Being a descendant of a private or pending revision never makes it public.
    if(id!==tip && !approved.has(id) && !sharedAncestor(row))rejectManagement("GIT_ANCESTOR_APPROVAL_REQUIRED");
    visiting.add(id);
    pending.push({id,close:true});
    for(const parent of parentsOf(row).reverse())pending.push({id:parent,close:false});
  }
  return ordered;
}

export async function exportGitHistory(gateway:GitGateway,repo:Repository,requestId:string,data:Input) {
  const ref=branchName(data.branch??"main"),revisionId=requiredId(data.revisionId,64),resourceId=requiredId(data.resourceId);
  const before=data.expectedOid;
  if(before!==null && (typeof before!=="string"||!gitOid.test(before)))rejectManagement("GIT_REF_MOVED");
  const includeHistory=data.includeHistory??false;
  const grants=data.approvedAncestors??[];
  if(typeof includeHistory!=="boolean"||!Array.isArray(grants)||grants.length&&!includeHistory)rejectManagement("GIT_REQUEST_INVALID");
  const approved=new Set(grants.map(id=>requiredId(id,64)));
  const cmd=command(repo,requestId,"export",{ref,resourceId,revisionId,before,includeHistory,approved:[...approved].sort()});
  const check=async(db:DB)=>{
    if(!await db.query("SELECT 1 FROM management_revisions WHERE revision_id=? AND resource_id=?").get(revisionId,resourceId))
      rejectManagement("GIT_RESOURCE_FORBIDDEN");
  };
  const replay=await gateway.ledger.replay<Exported>(cmd,check);
  if(replay)return replay;
  if((repo.refs[ref]??null)!==before)rejectManagement("GIT_REF_MOVED");
  const records=await gateway.db.query<Revision>("SELECT r.revision_id,r.tree_digest,r.parents,i.operation,i.outcome "+
    "FROM management_revisions r LEFT JOIN management_intents i ON i.intent_hash=r.intent_hash "+
    "WHERE r.resource_id=?"+(includeHistory?"":" AND r.revision_id=?"))
    .all(resourceId,...(includeHistory?[]:[revisionId]));
  const rows=new Map(records.map(row=>[row.revision_id,row]));
  const tip=rows.get(revisionId)??rejectManagement("GIT_RESOURCE_FORBIDDEN");
  const links=await history(gateway.db,resourceId,includeHistory?undefined:repo.id);
  const local=new Map(links.filter(r=>r.repoId===repo.id).map(r=>[r.revisionId,r]));
  const origins=new Map(links.map(r=>[r.revisionId,r]));
  const ordered=includeHistory?exportOrder(revisionId,rows,local,approved):local.has(revisionId)?[]:[tip];
  const objects=new Map<string,Mapping>(local);
  const transfers=new Map<string,string[]>();
  if(includeHistory)for(const row of ordered) {
    const origin=origins.get(row.revision_id);
    if(!origin)continue;
    const ids=transfers.get(origin.repoId)??[];
    ids.push(origin.oid);
    transfers.set(origin.repoId,ids);
  }
  const prepared=await GitProjection.with(gateway.blob,repo,async git=>{
    for(const [id,oids] of transfers) {
      const source=await loadRepository(gateway.db,id);
      await GitProjection.with(gateway.blob,source,other=>git.copyHistory(other,oids));
    }
    let complete=true;
    const published:Array<{mapping:Mapping;canonical:boolean}>=[];
    const rawParents=new Map<string,string[]>();
    for(const row of ordered) {
      const id=row.revision_id;
      const parents=parentsOf(row);
      const canonical=parents.every(key=>objects.has(key)) && (includeHistory||parents.length>0||before===null);
      if(!canonical&&includeHistory)rejectManagement("GIT_HISTORY_INVALID");
      const parentOids=canonical?parents.map(key=>objects.get(key)!.oid):before?[before]:[];
      const origin=includeHistory?origins.get(id):undefined;
      let oid:string;
      if(origin) {
        oid=origin.oid;
        rawParents.set(oid,parentOids);
      } else {
        const modes=new Map<string,boolean>(),gitlinks=new Map<string,string>();
        const files=await gateway.resources.files(id,undefined,modes,gitlinks);
        oid=await git.exportRevision(files,id,parentOids,modes,gitlinks);
      }
      const mapping={oid,revisionId:id,treeDigest:row.tree_digest};
      objects.set(id,mapping);
      published.push({mapping,canonical});
      if(!canonical)complete=false;
    }
    const mapping=objects.get(revisionId)??rejectManagement("GIT_HISTORY_INVALID");
    if(rawParents.size) {
      for(const item of await git.ancestry(mapping.oid)) {
        const parents=rawParents.get(item.oid);
        if(!parents)continue;
        if(canonicalJson(parents)!==canonicalJson(item.parents))rejectManagement("GIT_HISTORY_INVALID");
        rawParents.delete(item.oid);
      }
      if(rawParents.size)rejectManagement("GIT_HISTORY_INVALID");
    }
    await git.run(["update-ref",ref,mapping.oid,before??"0".repeat(40)]);
    const candidate=await git.snapshot("export");
    return {mapping,published,candidate,complete};
  });
  return gateway.ledger.run<Exported>(cmd,async({db})=>{
    const current=await loadRepository(db,repo.id,true);
    if(current.generation!==repo.generation || (current.refs[ref]??null)!==before)rejectManagement("GIT_REF_MOVED");
    for(const {mapping,canonical} of prepared.published)await mapRevision(db,repo.id,mapping,canonical);
    const {candidate,complete,mapping:{oid,treeDigest}}=prepared;
    if(oid!==before)await saveRepository(db,{...current,...candidate});
    return {result:{repoId:repo.id,refs:candidate.refs,generation:repo.generation+Number(oid!==before),
      mapping:{oid,treeDigest,revisionId},history:complete?"complete":"snapshot",commits:prepared.published.length},
      evidence:{readSet:repo.refs,writeSet:candidate.refs,bundleRef:candidate.bundleRef,includeHistory,approved:[...approved].sort()}};
  },check);
}
