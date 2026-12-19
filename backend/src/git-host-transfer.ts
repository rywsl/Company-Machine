import { compatible, ownerMatches, record, staleMs, type Binding, type Host } from "./execution-model";
import { digestBytes, randomUuid } from "./legacy/foundation";
import { dbNow, fingerprint, lockSuffix, rejectManagement, type EffectClaim } from "./management-command";
import type { AsyncStateDatabase as DB } from "./state-database";
import type { Connection } from "./git-connections";
import { deliverGitPush } from "./git-delivery";
import { loadRepository, saveRepository, type GitGateway, type Repository } from "./git-gateway";
import { branchName, gitOid, type GitProjection } from "./git-projection";
import { gitChunk, gitLimit, gitTarget, type GitBinding } from "./host-git-protocol";

const denied=()=>rejectManagement("GIT_HOST_GRANT_INVALID");

function bound(host:Host|undefined,grant:Binding,now:number) {
  if(!host||host.state!=="ready"||!compatible(host.version)||host.lastSeen+staleMs<=now||grant.kind!=="git"
    ||!grant.ownerVersion||grant.revoked||grant.expiresAt<=now||!ownerMatches(host,grant)
    ||grant.action!=="git.fetch"&&grant.action!=="git.push")return;
  const git=host.capability.ownerResources?.find(r=>r.resourceId===grant.resourceId&&r.ownerVersion===grant.ownerVersion
    &&r.scope===grant.scope&&r.action===grant.action)?.git;
  if(!git||(git.login==="deploy-key")!==!!git.deploy)return;
  const binding:GitBinding={hostId:host.hostId,resourceId:grant.resourceId,scope:grant.scope,expectedVersion:grant.version,
    ownerVersion:grant.ownerVersion,branch:git.branch,action:grant.action,...(git.deploy&&{deploy:git.deploy})};
  return {binding,repoId:git.repoId,login:git.login,name:host.name};
}

export async function gitHostChoices(gateway:GitGateway) {
  const choices=new Map<string,unknown[]>();
  if(!gateway.plane)return choices;
  const {ledger}=gateway.plane;
  const hosts=new Map((await ledger.hosts()).map(h=>[h.hostId,h]));
  const now=await dbNow(gateway.db);
  for(const grant of await ledger.bindings()) {
    const entry=bound(hosts.get(grant.hostId),grant,now);
    if(!entry)continue;
    const {expectedVersion,ownerVersion,deploy,...rest}=entry.binding;
    const items=choices.get(entry.repoId)??[];
    items.push({...rest,name:entry.name,version:expectedVersion,login:entry.login});
    choices.set(entry.repoId,items);
  }
  return choices;
}

export async function resolveGitBinding(gateway:GitGateway,id:string,remote:Connection,input:unknown) {
  if(!gateway.plane||!record(input)||Object.keys(input).sort().join(",")!=="branch,expectedVersion,resourceId,scope"
    ||remote.write&&remote.autoFetchMinutes)return denied();
  const {ledger}=gateway.plane;
  const grant=(await ledger.bindings()).find(g=>g.resourceId===input.resourceId);
  if(!grant||grant.version!==input.expectedVersion||grant.scope!==input.scope)return denied();
  const entry=bound((await ledger.hosts()).find(h=>h.hostId===grant.hostId),grant,await dbNow(gateway.db));
  if(!entry||entry.login!==remote.login||entry.repoId!==id||entry.binding.branch!==input.branch
    ||entry.binding.action!==(remote.write?"git.push":"git.fetch"))return denied();
  return entry.binding;
}

/** Check the current host generation's approval and grant inside the same transaction as the Git ref update. */
export async function verifyGitBinding(gateway:GitGateway,db:DB,id:string,remote:Connection) {
  const b=remote.hostBinding;
  if(!b)return;
  if(!gateway.plane)return denied();
  const epoch=await gateway.ledger.authority(db);
  const hostRow=await db.query(`SELECT body FROM execution_hosts WHERE host_id=?${lockSuffix(db)}`).get(b.hostId);
  const grantRow=await db.query(`SELECT body FROM execution_bindings WHERE host_id=? AND resource_id=?${lockSuffix(db)}`).get(b.hostId,b.resourceId);
  if(!hostRow||!grantRow)return denied();
  const current=JSON.parse(hostRow.body);
  const entry=bound(current.host,JSON.parse(grantRow.body),await dbNow(db));
  if(!entry||current.epoch!==epoch||entry.login!==remote.login||entry.repoId!==id||
    fingerprint(entry.binding)!==fingerprint(b))return denied();
}

export async function transferGit(gateway:GitGateway,git:GitProjection,repo:Repository,remote:Connection,
  op:string,requestId:string,data:Record<string,unknown>,verify:(tx:DB)=>Promise<void>) {
  const b=remote.hostBinding;
  const plane=gateway.plane;
  if(!b||!plane||b.action!==(op==="fetch"?"git.fetch":"git.push"))return denied();
  const {resourceId,scope,expectedVersion,action}=b;
  const ref=branchName(b.branch);
  if(data.branch!==undefined&&branchName(data.branch)!==ref)return denied();
  const target=b.deploy?.target??gitTarget(repo.id,action,remote.login,remote.account,remote.url,ref);
  const invoke=(gitStep:"observe"|"fetch"|"download"|"stage"|"push",payload:Record<string,unknown>={},effect?:EffectClaim)=>
    plane.invoke({service:{service:"git",gitAction:action,gitStep,repoId:repo.id,connectionId:remote.id,...(effect&&{effect})},
      resourceId,scope,expectedVersion,requestId:effect?.effectId??randomUuid(),payload:{operation:"git."+gitStep,target,...payload}});
  if(op==="fetch"){
    const cmd={actor:"administrator",scope:"git:"+repo.id,operation:"git.fetch",requestId,input:{connectionId:remote.id,target}};
    const done=await gateway.ledger.replay(cmd,verify);
    if(done)return done;
    const {oid,digest,size}=await invoke("fetch");
    if(typeof oid!=="string"||!gitOid.test(oid)||typeof size!=="number"||size<1||size>gitLimit||typeof digest!=="string")return denied();
    const bytes=Buffer.alloc(size);
    for(let index=0;index*gitChunk<size;index++) {
      const part=await invoke("download",{oid,digest,size,index});
      if(part.digest!==digest||part.index!==index||typeof part.chunk!=="string")return denied();
      const chunk=Buffer.from(part.chunk,"base64");
      if(chunk.length!==Math.min(gitChunk,size-index*gitChunk)||chunk.toString("base64")!==part.chunk)return denied();
      chunk.copy(bytes,index*gitChunk);
    }
    if(digestBytes(bytes)!==digest)return denied();
    const tracking="refs/remotes/origin/"+b.branch;
    await git.run(["index-pack","--stdin","--strict"],{input:bytes});
    await git.run(["update-ref",tracking,oid,repo.refs[tracking]??"0".repeat(40)]);
    const candidate=await git.snapshot("fetch");
    return gateway.ledger.run(cmd,async({db})=>{
      const current=await loadRepository(db,repo.id,true);
      if(current.generation!==repo.generation)rejectManagement("GIT_REF_MOVED");
      await saveRepository(db,{...current,...candidate});
      return {result:{repoId:repo.id,refs:candidate.refs,generation:repo.generation+1,mapping:null},
        evidence:{readSet:repo.refs,writeSet:candidate.refs,bundleRef:candidate.bundleRef,hostId:b.hostId}};
    },verify);
  }
  return deliverGitPush(gateway.resources,repo,remote,op==="push"?"push":"reconcile",requestId,data,verify,{
    observe:async branch=>{
      if(branch!==ref)return denied();
      const result=await invoke("observe");
      if(result.oid!==null&&typeof result.oid!=="string")return denied();
      return result.oid;
    },
    includes:async(ancestor,id)=>Boolean(await git.run(["merge-base","--is-ancestor",ancestor,id],{allowedFailure:true})),
    prepare:async(branch,oid)=>{
      if(branch!==ref)return denied();
      const bytes=await git.run(["pack-objects","--stdout","--revs"],{input:Buffer.from(oid+"\n")});
      const size=bytes.length,digest=digestBytes(bytes);
      for(let index=0;index*gitChunk<size;index++) {
        const chunk=bytes.subarray(index*gitChunk,(index+1)*gitChunk).toString("base64");
        const result=await invoke("stage",{oid,digest,size,index,chunk});
        if(result.digest!==digest||result.index!==index)return denied();
      }
    },
    send:async(branch,oid,expectedRemoteOid,claim)=>{
      if(branch!==ref)return denied();
      const result=await invoke("push",{oid,expectedRemoteOid},claim);
      if(result.oid!==oid)return denied();
    },
  });
}
