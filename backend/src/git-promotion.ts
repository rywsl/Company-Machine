import { loadRepository,type GitGateway,type Repository } from "./git-gateway";
import { branchName,gitOid } from "./git-projection";
import { canonicalJson,randomUuid } from "./legacy/foundation";
import { parseManifest,machineIdentifier,machineOwnershipDigest,type MachineCodeChangeRequest,type MachineDevelopmentState } from "./machine-development";
import { MachineGit } from "./machine-git";
import { lockSuffix,rejectManagement,requiredId } from "./management-command";
import { recordLineage } from "./management-resources";
import type { AsyncStateDatabase } from "./state-database";

type Candidate={machineId:string;codeRequestId:string;targetCommit:string;changedPaths:string[];status:"pending"};

/** An admin proposes a validated whole-tree change. Only Machine approval can move main and production. */
export async function promoteGitCandidate(gateway:GitGateway,repo:Repository,requestId:string,data:Record<string,unknown>) {
  const {machineId,systemId,expectedHead:base,expectedOid:oid}=data;
  const revisionId=requiredId(data.revisionId,64);
  if(!machineIdentifier(machineId)||!machineIdentifier(systemId)||typeof oid!=="string"||!gitOid.test(oid)
    || base!==null && (typeof base!=="string" || !gitOid.test(base)))rejectManagement("GIT_PROMOTION_INVALID");
  const name=branchName(data.branch??"main");
  const ref=data.tracking===true?name.replace("refs/heads/","refs/remotes/origin/"):name;
  const key="machine:"+machineId;
  const command={actor:"administrator",operation:"git.promote",scope:"git:"+repo.id,requestId,input:{systemId,machineId,revisionId,ref,oid,base}};
  const lookup=async(db:AsyncStateDatabase,lock:boolean)=>{
    const row=await db.query(
      "SELECT m.revision,m.state FROM machine_development m JOIN business_units u ON u.id=m.machine_id JOIN business_systems b ON b.id=m.business_system_id WHERE m.machine_id=? AND m.business_system_id=? AND u.business_system_id=b.id AND u.kind='machine' AND u.status<>'archived' AND b.status='active'"+(lock?lockSuffix(db):""))
      .get(machineId,systemId);
    if(!row)rejectManagement("GIT_RESOURCE_FORBIDDEN");
    const linked=await db.query("SELECT r.tree_digest FROM management_git_mappings g JOIN management_revisions r ON r.revision_id=g.revision_id AND r.tree_digest=g.tree_digest WHERE g.repo_id=? AND g.git_oid=? AND r.revision_id=? AND r.resource_id=?"+(lock?lockSuffix(db):""))
      .get(repo.id,oid,revisionId,key);
    if(!linked)rejectManagement("GIT_RESOURCE_FORBIDDEN");
    return {revision:row.revision,state:row.state,treeDigest:linked.tree_digest};
  };
  const replay=await gateway.ledger.replay<Candidate>(command,async db=>{await lookup(db,false);});
  if(replay)return replay;
  if(repo.refs[ref]!==oid)rejectManagement("GIT_REF_MOVED");
  const initial=await lookup(gateway.db,false);
  const state=JSON.parse(initial.state) as MachineDevelopmentState;
  if(!state.versions)rejectManagement("GIT_MIGRATION_REQUIRED");
  const git=new MachineGit(gateway.root,machineId,gateway.blob,false);
  await git.openVersions(state);
  if((await git.head())!==base)rejectManagement("MACHINE_DEVELOPMENT_CONFLICT");
  const reason="Review Git "+repo.id+" "+oid;
  const branch="git-review-"+randomUuid();
  const {draft,target,manifest:raw}=await git.stageRevision(initial.treeDigest,branch,base,reason);
  const manifest=parseManifest(target,raw);
  if(draft.status!=="committed")rejectManagement("MACHINE_DEVELOPMENT_CONFLICT");
  const codeRequestId="mcr-"+randomUuid();
  await git.seal(state);
  const receipt=await gateway.ledger.run<Candidate>(command,async({db,now})=>{
    const current=await loadRepository(db,repo.id,true);
    if(current.refs[ref]!==oid)rejectManagement("GIT_REF_MOVED");
    const latest=await lookup(db,true);
    if(Number(latest.revision)!==Number(initial.revision)||latest.treeDigest!==draft.rootTreeDigest)rejectManagement("MACHINE_DEVELOPMENT_CONFLICT");
    const request:MachineCodeChangeRequest={id:codeRequestId,status:"pending",requestedBy:"administrator",
      requestedAt:new Date(now).toISOString(),reason,baseCommit:base,targetCommit:draft.commit,changedPaths:draft.changedPaths,
      ownershipDigest:machineOwnershipDigest(manifest),gitSource:{repoId:repo.id,ref,oid,revisionId}};
    state.codeChangeRequests=[...(state.codeChangeRequests??[]),request];
    const changed=await db.query("UPDATE machine_development SET state=?,revision=revision+1 WHERE machine_id=? AND revision=?")
      .run(canonicalJson(state),machineId,initial.revision);
    if(!changed.changes)rejectManagement("MACHINE_DEVELOPMENT_CONFLICT");
    await recordLineage(db,revisionId,"machine-commit:"+draft.commit,"proposed");
    return {result:{machineId,codeRequestId,targetCommit:draft.commit,changedPaths:draft.changedPaths,status:"pending"},
      evidence:{source:request.gitSource,base,tree:draft.rootTreeDigest}};
  });
  if(!receipt.replay)await git.project(async()=>Number((await lookup(gateway.db,false)).revision)===Number(initial.revision)+1);
  return receipt;
}
