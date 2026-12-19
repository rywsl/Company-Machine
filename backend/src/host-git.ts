import { lstat, readFile, realpath } from "node:fs/promises";
import { join } from "node:path";
import { hostGitEnv, parseRemote } from "./git-connections";
import { branchName, gitOid, GitProjection } from "./git-projection";
import { record, requireExecution } from "./execution-model";
import type { HostServiceContext } from "./host-service";
import { LocalBlobProvider } from "./providers";
import { deployIdentity } from "./host-git-deploy";
import { gitDestination,gitTarget } from "./host-git-protocol";

type Lookup = (args:string[],login:"manager"|"ssh-agent",account:string)=>Promise<string>;

export function approvedGit(binding:unknown,context:HostServiceContext) {
  requireExecution(record(binding)&&binding.enabled===true&&binding.hostId===context.hostId&&binding.scope===context.scope
    &&Object.keys(binding).every(key=>["hostId","scope","enabled","account","login","url","branch","repoId","action"].includes(key))
    &&typeof binding.account==="string"&&/^[a-zA-Z0-9][a-zA-Z0-9_.@+-]{0,127}$/.test(binding.account)
    &&(binding.login==="manager"||binding.login==="ssh-agent"||binding.login==="deploy-key"),"GIT_LOGIN_REQUIRED","该仓库未获本机授权");
  const url=parseRemote(binding.url,binding.login,binding.account);
  const ref=branchName(binding.branch);
  const action=binding.action===undefined?"git.read":binding.action;
  requireExecution(action==="git.read"||(action==="git.fetch"||action==="git.push")&&
    typeof binding.repoId==="string"&&/^[a-z0-9][a-z0-9_-]{0,95}$/.test(binding.repoId));
  const login=binding.login as "manager"|"ssh-agent"|"deploy-key";
  const identity=login==="deploy-key"?(()=>{
    requireExecution(typeof binding.repoId==="string"&&(action==="git.fetch"||action==="git.push"));
    const key=deployIdentity(context.root,binding.repoId);
    const destination=gitDestination(url,binding.account as string,ref);
    const target=gitTarget(binding.repoId,action,login,binding.account as string,url,ref);
    return {...key,deploy:{target,branchId:destination.target,accountId:destination.account}};
  })():undefined;
  return {url,ref,identity,account:binding.account,login,
    action:action as "git.read"|"git.fetch"|"git.push",repoId:binding.repoId as string|undefined};
}

/** All Git arguments and credentials are resolved on the owner's device. */
export async function executeHostGit(input:unknown,signal:AbortSignal,context:HostServiceContext,lookup?:Lookup,
  network?:import("./host-git-pack").GitNetwork) {
  requireExecution(record(input));
  const directory=await realpath(context.root);
  const policy=join(directory,"git.json");
  const info=await lstat(policy);
  requireExecution(info.isFile()&&info.size<=64*1024&&await realpath(policy)===policy);
  const list:unknown=JSON.parse(await readFile(policy,"utf8"));
  requireExecution(record(list)&&Object.hasOwn(list,context.resourceId));
  const binding=approvedGit(list[context.resourceId],context);
  if(binding.action!=="git.read"){
    const {hostTransfer}=await import("./host-git-pack");
    return hostTransfer(directory,binding,input,signal,context,network);
  }
  requireExecution(!context.gitStep&&Object.keys(input).length===1&&input.operation==="git.read");
  requireExecution(binding.login!=="deploy-key");
  const {url,ref}=binding;
  const run:Lookup=lookup??(async (args,login,account)=>{
    const env=hostGitEnv(login,account);
    const blob=new LocalBlobProvider(join(directory,"git-cache"));
    return GitProjection.with(blob,{bundleRef:null,refs:{}},async git=>(await git.run(args,{env,signal})).toString("utf8"));
  });
  signal.throwIfAborted();
  const result=(await run(["ls-remote","--refs",url,ref],binding.login,binding.account)).trim();
  signal.throwIfAborted();
  if(!result)return {oid:null};
  const [oid,name,...other]=result.split("\t");
  requireExecution(!other.length&&name===ref&&gitOid.test(oid),"GIT_REF_INVALID","远端引用与授权目标不符");
  return {oid};
}
