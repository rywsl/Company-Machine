import { mkdtemp, open, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { validateFileNames } from "./authored-project-source";
import { loadRepository, type GitGateway, type Repository } from "./git-gateway";
import { gitLfsOrigins, parseGitLfsPointer, resolveGitLfs } from "./git-lfs";
import { branchName, GitProjection } from "./git-projection";
import { canonicalJson, digestBytes, SystemClock } from "./legacy/foundation";
import { dbNow, fingerprint, lockResources, lockSuffix, rejectManagement, requiredId } from "./management-command";
import { recordLineage } from "./management-resources";
import { resourceTreeIndex, writeResourceTree } from "./resource-tree";
import type { AsyncStateDatabase as DB } from "./state-database";

export const referenceSchema=[
  "CREATE TABLE IF NOT EXISTS management_git_reference_grants (grant_id VARCHAR(71) PRIMARY KEY,version BIGINT NOT NULL,authority_epoch VARCHAR(96) NOT NULL,expires_at BIGINT NOT NULL,policy TEXT NOT NULL)",
  "CREATE TABLE IF NOT EXISTS management_git_reference_objects (reference_id VARCHAR(71) PRIMARY KEY,kind VARCHAR(8) NOT NULL,digest VARCHAR(71) NOT NULL,size_bytes BIGINT NOT NULL)",
];
type Data=Record<string,unknown>;
type Policy={repoId:string;resourceId:string;revisionId:string;path:string;scope:string;action:"git.lfs.read"|"git.submodule.read";
  oid:string;targetRepoId:string;targetBranch:string|null;targetConnectionId:string|null;downloadOrigins:string[]};
type Grant={version:number;expires_at:number;authority_epoch:string;policy:string};
const denied=():never=>rejectManagement("GIT_REFERENCE_FORBIDDEN");
const invalid=():never=>rejectManagement("GIT_REFERENCE_INVALID");
const validPath=(path:unknown)=>{
  if(typeof path!=="string"||path.length>4096)return invalid();
  try {validateFileNames([path]);}catch{return invalid();}
  return path;
};

async function lookup(db:DB,id:string,lock=false) {
  return db.query<Grant>("SELECT version,authority_epoch,expires_at,policy FROM management_git_reference_grants WHERE grant_id=?"+
    (lock?lockSuffix(db):"")).get(id);
}

/** Require a mapped immutable parent. Repository configuration and Git filters
 * never nominate a server, a credential or a new grant. */
async function reference(gateway:GitGateway,owner:{repoId:string;resourceId:string;revisionId:string;path:string}) {
  const row=await gateway.db.query("SELECT r.tree_digest FROM management_revisions r JOIN management_git_mappings g "+
    "ON g.revision_id=r.revision_id AND g.tree_digest=r.tree_digest WHERE g.repo_id=? AND r.resource_id=? AND r.revision_id=?")
    .get(owner.repoId,owner.resourceId,owner.revisionId);
  if(!row)return denied();
  const file=(await resourceTreeIndex(gateway.blob,row.tree_digest,[owner.path])).get(owner.path);
  if(!file||file.size>1024)return invalid();
  const bytes=await gateway.blob.get(file.digest);
  if(bytes.length!==file.size||digestBytes(bytes)!==file.digest)return invalid();
  if(file.gitlink)return {action:"git.submodule.read" as const,oid:file.gitlink};
  const pointer=parseGitLfsPointer(bytes);
  if(!pointer)return invalid();
  return {action:"git.lfs.read" as const,...pointer};
}

async function approvedTarget(db:DB,policy:Policy,lock=false) {
  const target=await loadRepository(db,policy.targetRepoId,lock);
  if(policy.action==="git.lfs.read") {
    const remote=target.remote;
    if(!remote||remote.id!==policy.targetConnectionId||remote.expiresAt<=await dbNow(db)||remote.hostBinding
      ||!["public","token","github-app","gitlab-oauth"].includes(remote.login)
      ||remote.auth&&remote.auth.status!=="ready")return denied();
  } else if(!policy.targetBranch||!target.refs[policy.targetBranch]||target.id===policy.repoId)return denied();
  return target;
}

/** Only the explicitly registered child repository supplies data. Never follow
 * .gitmodules or recurse into another gitlink. Diff against an empty tree even
 * for non-root commits, so unchanged child files survive. */
async function submodule(gateway:GitGateway,target:Repository,policy:Policy) {
  const tip=target.refs[policy.targetBranch!];
  return GitProjection.with(gateway.blob,target,async git=>{
    const oid=policy.oid;
    const type=await git.run(["cat-file","-t",oid],{allowedFailure:true});
    if(type?.toString().trim()!=="commit"||!await git.run(["merge-base","--is-ancestor",oid,tip],{allowedFailure:true}))return denied();
    const empty=(await git.run(["mktree"],{input:Buffer.alloc(0)})).toString().trim();
    return git.importTree(oid,{oid:empty,treeDigest:await writeResourceTree(gateway.blob,new Map())});
  });
}

export async function gitReference(gateway:GitGateway,repo:Repository,requestId:string,op:string,data:Data) {
  const owner={repoId:repo.id,resourceId:requiredId(data.resourceId),revisionId:requiredId(data.revisionId,64),
    path:validPath(data.path),scope:requiredId(data.scope)};
  const id=fingerprint(owner);
  const cmd={actor:"administrator",scope:"git:"+repo.id,requestId,operation:"git."+op};
  const fields=(...extra:string[])=>{
    const allowed=new Set([...Object.keys(owner),"requestId",...extra]);
    if(Object.keys(data).some(k=>!allowed.has(k)))invalid();
  };
  if(op==="reference") {
    fields();
    const ref=await reference(gateway,owner);
    const grant=await lookup(gateway.db,id);
    const active=grant&&grant.authority_epoch===await gateway.ledger.authority(gateway.db)&&Number(grant.expires_at)>await dbNow(gateway.db);
    const policy:Policy|undefined=active?JSON.parse(grant.policy):undefined;
    const target=policy?.targetBranch?{targetBranch:policy.targetBranch.replace(/^refs\/(?:heads|remotes\/origin)\//,""),
      targetTracking:policy.targetBranch.startsWith("refs/remotes/")}:policy&&{targetConnectionId:policy.targetConnectionId,downloadOrigins:policy.downloadOrigins};
    return {result:{...ref,version:Number(grant?.version??0),grant:policy?{targetRepoId:policy.targetRepoId,...target,expiresAt:Number(grant!.expires_at)}:null}};
  }
  const version=data.expectedVersion;
  if(typeof version!=="number"||!Number.isSafeInteger(version)||version<0)return invalid();
  const update=async(db:DB)=>{
    await lockResources(db,["git-reference:"+id]);
    const prior=await lookup(db,id,true);
    if(Number(prior?.version??0)!==version)return denied();
    return prior;
  };
  if(op==="reference-revoke") {
    fields("expectedVersion");
    return gateway.ledger.run({...cmd,input:{id,version}},async({db})=>{
      if(!await update(db))return denied();
      await db.query("UPDATE management_git_reference_grants SET version=version+1,expires_at=0 WHERE grant_id=?").run(id);
      return {result:{version:version+1,revoked:true}};
    });
  }
  if(!["reference-grant","reference-resolve","reference-read"].includes(op))return invalid();
  const ref=await reference(gateway,owner);
  if(data.action!==ref.action||data.oid!==ref.oid)return denied();
  const lfs=ref.action==="git.lfs.read";
  const granting=op==="reference-grant",reading=op==="reference-read";
  fields("expectedVersion","targetRepoId","action","oid",...(lfs?["targetConnectionId"]:["targetBranch","targetTracking"]),
    ...(granting?["ttlSeconds",...(lfs?["downloadOrigins"]:[])]:reading&&!lfs?["file"]:[]));
  if(data.targetTracking!==undefined&&typeof data.targetTracking!=="boolean")return invalid();
  const targetBranch=lfs?null:branchName(data.targetBranch).replace("refs/heads/",data.targetTracking?"refs/remotes/origin/":"refs/heads/");
  const request={...owner,action:ref.action,oid:ref.oid,targetRepoId:requiredId(data.targetRepoId,96),targetBranch,
    targetConnectionId:lfs?requiredId(data.targetConnectionId,64):null};
  if(granting) {
    const ttl=data.ttlSeconds??86400;
    if(typeof ttl!=="number"||!Number.isInteger(ttl)||ttl<60||ttl>31536000)return invalid();
    const policy:Policy={...request,downloadOrigins:lfs?gitLfsOrigins(data.downloadOrigins):[]};
    return gateway.ledger.run({...cmd,input:{version,ttl,policy}},async({db,epoch,now})=>{
      const prior=await update(db);
      await approvedTarget(db,policy,true);
      const expiresAt=now+ttl*1000;
      const values=[version+1,epoch,expiresAt,canonicalJson(policy),id];
      if(prior)await db.query("UPDATE management_git_reference_grants SET version=?,authority_epoch=?,expires_at=?,policy=? WHERE grant_id=?").run(...values);
      else await db.query("INSERT INTO management_git_reference_grants(version,authority_epoch,expires_at,policy,grant_id) VALUES(?,?,?,?,?)").run(...values);
      return {result:{version:version+1,expiresAt},evidence:policy};
    });
  }
  const authorize=async(db:DB,lock=false)=>{
    const epoch=await gateway.ledger.authority(db);
    const grant=await lookup(db,id,lock);
    if(!grant||grant.authority_epoch!==epoch||Number(grant.version)!==version||Number(grant.expires_at)<=await dbNow(db))return denied();
    const policy=JSON.parse(grant.policy) as Policy;
    if(canonicalJson({...request,downloadOrigins:policy.downloadOrigins})!==canonicalJson(policy))return denied();
    return {policy,target:await approvedTarget(db,policy,lock)};
  };
  const {policy,target}=await authorize(gateway.db);
  const tip=targetBranch?target.refs[targetBranch]:null;
  const verify=async(db:DB)=>{
    const latest=await authorize(db,true);
    if(targetBranch&&latest.target.refs[targetBranch]!==tip)return denied();
  };
  const recheck=async()=>{await verify(gateway.db);};
  const file=reading&&!lfs?validPath(data.file):null;
  const referenceId=fingerprint([id,version,policy,tip]);
  const command={...cmd,input:{request,version,file,referenceId}};
  const cache=await gateway.db.query("SELECT kind,digest,size_bytes FROM management_git_reference_objects WHERE reference_id=?").get(referenceId);
  if(reading&&!cache)return rejectManagement("GIT_REFERENCE_UNRESOLVED");
  const object=cache?{digest:String(cache.digest),size:Number(cache.size_bytes)}:ref.action==="git.lfs.read"
    ?await resolveGitLfs(gateway,target,{oid:ref.oid,size:ref.size},recheck,policy.downloadOrigins)
    :{digest:await submodule(gateway,target,policy),size:0};
  if(ref.action==="git.lfs.read"&&(object.digest!=="sha256:"+ref.oid||object.size!==ref.size))return invalid();
  const kind=lfs?"lfs":"tree";
  if(cache&&cache.kind!==kind)return invalid();
  if(lfs) {
    const actual=await gateway.blob.head(object.digest);
    if(!actual||actual.digest!==object.digest||actual.size!==object.size)return invalid();
  }
  const tree=lfs?undefined:await resourceTreeIndex(gateway.blob,object.digest,file?[file]:undefined);
  const selected=tree&&file?tree.get(file):undefined;
  if(file&&(!selected||selected.gitlink))return denied();
  const result={referenceId,kind,digest:object.digest,size:lfs?object.size:null,version};
  const record=()=>gateway.ledger.run(command,async({db})=>{
    const current=await db.query(`SELECT digest,kind,size_bytes FROM management_git_reference_objects WHERE reference_id=?${lockSuffix(db)}`).get(referenceId);
    if(!current)await db.query("INSERT INTO management_git_reference_objects(reference_id,kind,digest,size_bytes) VALUES(?,?,?,?)")
      .run(referenceId,kind,object.digest,object.size);
    else if(current.digest!==object.digest||current.kind!==kind||Number(current.size_bytes)!==object.size)return invalid();
    await recordLineage(db,"git:"+target.id+"/"+ref.oid,referenceId,"resolves");
    await recordLineage(db,referenceId,owner.revisionId,"external-reference");
    return {result,evidence:{...request,version,tip,file}};
  },verify);
  if(reading)return readReference(gateway,selected??object,async()=>{await record();},recheck);
  const receipt=await record();
  return {...receipt,...(tree&&{files:Object.fromEntries(tree)})};
}

async function readReference(gateway:GitGateway,object:{digest:string;size:number},authorize:()=>Promise<void>,recheck:()=>Promise<void>) {
  const dir=await mkdtemp(join(tmpdir(),"mao-reference-"));
  const path=join(dir,"object");
  const clear=()=>rm(dir,{recursive:true,force:true,maxRetries:4});
  try {
    // All providers verify the full digest before making the destination visible.
    await gateway.blob.getFile(object.digest,path);
    const handle=await open(path,"r");
    let disposed:Promise<void>|undefined;
    const done=()=>disposed??=handle.close().finally(clear);
    try {
      if((await handle.stat()).size!==object.size)invalid();
      await authorize();
      const clock=new SystemClock();
      let remaining=object.size,untilCheck=8*1024*1024,checkAt=clock.now().getTime()+15_000;
      const stream=new ReadableStream<Uint8Array>({
        async pull(controller){
          try {
            if(untilCheck<=0||clock.now().getTime()>=checkAt) {
              await recheck();
              untilCheck=8*1024*1024;
              checkAt=clock.now().getTime()+15_000;
            }
            if(remaining) {
              const chunk=new Uint8Array(Math.min(remaining,256*1024));
              const {bytesRead}=await handle.read(chunk,0,chunk.length,null);
              if(!bytesRead)return invalid();
              remaining-=bytesRead;
              untilCheck-=bytesRead;
              controller.enqueue(chunk.subarray(0,bytesRead));
              if(remaining)return;
            }
            await done();
            controller.close();
          }catch(e){await done();controller.error(e);}
        },
        cancel:done,
      });
      return new Response(stream,{headers:{"Cache-Control":"no-store","Content-Type":"application/octet-stream",
        "Content-Length":String(object.size),"Content-Disposition":"attachment","X-Content-Type-Options":"nosniff"}});
    }catch(e){await handle.close();throw e;}
  }catch(e){await clear();throw e;}
}
