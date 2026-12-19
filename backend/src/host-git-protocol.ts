import { digest, hash, positive, requireExecution, type ExecutionSpec } from "./execution-model";
import type { AsyncStateDatabase } from "./state-database";

export type GitAction="git.fetch"|"git.push";
export type DeployTarget={target:string;branchId:string;accountId:string};
export type GitBinding={hostId:string;scope:string;resourceId:string;expectedVersion:number;ownerVersion:string;branch:string;action:GitAction;deploy?:DeployTarget};
export const gitChunk=512*1024;
export const gitLimit=128*1024*1024;
const oid=/^[a-f0-9]{40}$/;
export const gitTarget=(repoId:string,action:GitAction,login:string,account:string,url:string,ref:string)=>
  hash(["mao.git-host/1",repoId,action,login,account,url,ref]);

export function gitDestination(remote:string,account:string,branch:string) {
  const url=new URL(remote);
  const path=url.pathname.replace(/\.git$/i,"");
  const target=hash([url.hostname,url.port||null,url.hostname==="github.com"?path.toLowerCase():path,branch]);
  return {target,account:hash([target,account])};
}

export function validateHostGitResult(value:Record<string,unknown>,action:GitAction) {
  const fields=Object.keys(value).sort().join(",");
  if(fields==="oid")return requireExecution(value.oid===null||typeof value.oid==="string"&&oid.test(value.oid));
  digest(value.digest);
  if(action==="git.fetch"&&fields==="digest,oid,size"){
    positive(value.size,gitLimit);
    return requireExecution(typeof value.oid==="string"&&oid.test(value.oid));
  }
  requireExecution(typeof value.index==="number"&&Number.isInteger(value.index)&&value.index>=0&&value.index<gitLimit/gitChunk);
  if(action==="git.push")return requireExecution(fields==="digest,index");
  requireExecution(fields==="chunk,digest,index"&&typeof value.chunk==="string"&&value.chunk.length<=Math.ceil(gitChunk/3)*4);
}

/** Host claims additionally depend on the current repository connection and the exact approved push. */
export async function liveGitConnection(db:AsyncStateDatabase,spec:ExecutionSpec) {
  const op=spec.operation;
  if(op.kind!=="host"||op.service!=="git"||!op.gitStep||!op.repoId||!op.connectionId)return false;
  const {dbNow,lockSuffix}=await import("./management-command");
  const row=await db.query(`SELECT remote_json,refs_json FROM management_git_repositories WHERE repo_id=?${lockSuffix(db)}`).get(op.repoId);
  if(!row?.remote_json)return false;
  const remote=JSON.parse(row.remote_json);
  const binding=remote.hostBinding as GitBinding|undefined;
  if(!binding||remote.id!==op.connectionId||remote.expiresAt<=await dbNow(db)||binding.scope!==spec.scope||
    binding.action!==spec.action||binding.resourceId!==op.resourceId||binding.expectedVersion!==op.grantVersion||
    binding.hostId!==spec.requirements.hostId||binding.ownerVersion!==op.ownerVersion)return false;
  if(op.gitStep==="observe")return true;
  if(binding.action==="git.fetch")return op.gitStep==="fetch"||op.gitStep==="download";
  if(binding.action!=="git.push"||!remote.write)return false;
  if(op.gitStep==="stage")return true;
  if(op.gitStep!=="push"||!op.effect)return false;
  const ref="refs/heads/"+binding.branch;
  const item=await db.query("SELECT expected_oid,target_oid FROM management_git_deliveries WHERE effect_id=? AND repo_id=? AND connection_id=? AND branch=?")
    .get(op.effect.effectId,op.repoId,op.connectionId,ref);
  const target=binding.deploy?.target??gitTarget(op.repoId,binding.action,remote.login,remote.account,remote.url,ref);
  return !!item&&JSON.parse(row.refs_json)[ref]===item.target_oid &&
    spec.inputs[0]===hash({operation:"git.push",target,oid:item.target_oid,expectedRemoteOid:item.expected_oid});
}
