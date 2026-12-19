import { GitProjection, branchName, gitOid } from "./git-projection";
import { loadRepository, type GitGateway, type Repository } from "./git-gateway";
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
