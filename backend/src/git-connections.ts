import { hostname } from "node:os";
import { GitAuthorization,type Authorization,type GitHttp } from "./git-authorization";
import { GitProjection, gitOid, type GitEnv } from "./git-projection";
import { deliverGitPush } from "./git-delivery";
import { resolveGitBinding, transferGit, verifyGitBinding } from "./git-host-transfer";
import type { GitBinding } from "./host-git-protocol";
import { loadRepository, saveRepository, type GitGateway, type Repository } from "./git-gateway";
import { randomUuid } from "./legacy/foundation";
import { dbNow, fingerprint, rejectManagement } from "./management-command";
import type { SecretProvider } from "./providers";
import type { AsyncStateDatabase as DB } from "./state-database";

export type Connection={
  id:string;url:string;account:string;login:"public"|"token"|"manager"|"ssh-agent"|"deploy-key"|"github-app"|"gitlab-oauth";write:boolean;expiresAt:number;
  auth?:Authorization;
  hostBinding?:GitBinding;
  secretRef?:string;host?:string;autoFetchMinutes:number;nextAt:number;
};
type Input=Record<string,unknown>;
const forbidden=()=>rejectManagement("GIT_LOGIN_REQUIRED");

export function parseRemote(raw:unknown,login:Connection["login"],account:string) {
  if(typeof raw!=="string" || raw.length>1000 || !/^(?:https|ssh):\/\/[a-zA-Z0-9_.:@-]+\/[a-zA-Z0-9_./-]+$/.test(raw)
    || raw.includes("..") || raw.includes("/./"))rejectManagement("GIT_REMOTE_INVALID");
  const url=new URL(raw);
  const ssh=login==="ssh-agent"||login==="deploy-key";
  if(!url.hostname || url.password || url.search || url.hash || url.pathname==="/" || url.pathname.includes("//")
    || ssh && (url.protocol!=="ssh:" || url.username!==account)
    || !ssh && (url.protocol!=="https:" || url.username)) rejectManagement("GIT_REMOTE_INVALID");
  return url.href.replace(/\/$/,"");
}

/** Used only by explicitly bound Git operations on the account's host. */
export function hostGitEnv(login:"manager"|"ssh-agent",account:string):GitEnv {
  const env:GitEnv={};
  if(login==="manager") {
    env.GIT_CONFIG_COUNT="2";
    env.GIT_CONFIG_KEY_0="credential.helper";
    env.GIT_CONFIG_VALUE_0="manager";
    env.GIT_CONFIG_KEY_1="credential.username";
    env.GIT_CONFIG_VALUE_1=account;
    env.GCM_INTERACTIVE="never";
    for(const key of ["HOME","USERPROFILE","APPDATA","LOCALAPPDATA","XDG_RUNTIME_DIR","DBUS_SESSION_BUS_ADDRESS"]) {
      if(process.env[key])env[key]=process.env[key]!;
    }
  }
  if(login==="ssh-agent") {
    if(!process.env.SSH_AUTH_SOCK && process.platform!=="win32")forbidden();
    if(process.env.SSH_AUTH_SOCK)env.SSH_AUTH_SOCK=process.env.SSH_AUTH_SOCK;
    env.GIT_SSH_COMMAND="ssh -F none -o BatchMode=yes -o StrictHostKeyChecking=yes -o ForwardAgent=no -o IdentityFile=none -o PasswordAuthentication=no";
    env.GIT_SSH_VARIANT="ssh";
  }
  return env;
}

export class GitConnections {
  private readonly host:string;
  readonly authorization:GitAuthorization;
  constructor(private readonly gateway:GitGateway,private readonly secret:SecretProvider,root:string,http?:GitHttp) {
    this.host=fingerprint([process.env.MAO_EXECUTION_HOST_ID??hostname(),root]);
    this.authorization=new GitAuthorization(gateway,secret,this.host,http);
  }

  private async check(db:DB,repo:Repository,expected:Connection,write=false,locked=false) {
    // Host service renewals take the host lock before the repository lock.
    await verifyGitBinding(this.gateway,db,repo.id,expected);
    if(locked)repo=await loadRepository(db,repo.id,true);
    if(!repo.remote || repo.remote.id!==expected.id || repo.remote.expiresAt<=await dbNow(db)
      || expected.login==="deploy-key"&&!expected.hostBinding?.deploy
      || repo.remote.host && repo.remote.host!==this.host || write && !repo.remote.write) forbidden();
    return repo;
  }

  private async httpAuthorization(id:string,remote:Connection) {
    const token=remote.auth ? await this.authorization.access(id,remote) : remote.secretRef && await this.secret.get(remote.secretRef);
    if(!token)return forbidden();
    const account=remote.login==="github-app"?"x-access-token":remote.login==="gitlab-oauth"?"oauth2":remote.account;
    return "Basic "+Buffer.from(account+":"+token).toString("base64");
  }

  private async environment(id:string,remote:Connection):Promise<GitEnv> {
    const env:GitEnv={};
    if(remote.login==="token" || remote.auth) {
      env.GIT_CONFIG_COUNT="1";
      env.GIT_CONFIG_KEY_0="http."+remote.url+".extraheader";
      env.GIT_CONFIG_VALUE_0="Authorization: "+await this.httpAuthorization(id,remote);
    }
    if(remote.login==="manager"||remote.login==="ssh-agent")return hostGitEnv(remote.login,remote.account);
    return env;
  }

  // Use only the repository's own HTTPS connection. A paired workstation's
  // credential manager, SSH agent and deploy keys never authorize an LFS origin.
  async lfsBatch(target:Repository,pointer:{oid:string;size:number},authorize:()=>Promise<void>) {
    const expected=target.remote;
    if(!expected || expected.hostBinding || !["public","token","github-app","gitlab-oauth"].includes(expected.login))
      return forbidden();
    await authorize();
    const current=await this.check(this.gateway.db,await loadRepository(this.gateway.db,target.id),expected);
    const remote=current.remote!;
    const repo=parseRemote(remote.url,remote.login,remote.account);
    if(remote.hostBinding || remote.login!==expected.login || repo!==expected.url || remote.account!==expected.account)return forbidden();
    const endpoint=repo+(repo.endsWith(".git")?"":".git")+"/info/lfs/objects/batch";
    const headers=new Headers({accept:"application/vnd.git-lfs+json","content-type":"application/vnd.git-lfs+json"});
    if(remote.login!=="public")headers.set("authorization",await this.httpAuthorization(target.id,remote));
    await authorize();
    await this.check(this.gateway.db,await loadRepository(this.gateway.db,target.id),remote);
    const request=this.gateway.http??((url:string,init:RequestInit)=>fetch(url,init));
    return request(endpoint,{method:"POST",headers,redirect:"error",credentials:"omit",signal:AbortSignal.timeout(30_000),
      body:JSON.stringify({operation:"download",transfers:["basic"],objects:[{oid:pointer.oid,size:pointer.size}],hash_algo:"sha256"})});
  }

  private async configure(repo:Repository,requestId:string,data:Input,origin:string,disconnect=false) {
    const now=await dbNow(this.gateway.db);
    let next:Connection|null=null;
    let loginFlow:{url:string;cookie:string}|undefined;
    if(!disconnect) {
      const login=data.login;
      if(login!=="public" && login!=="token" && login!=="manager" && login!=="ssh-agent"&&login!=="deploy-key"
        && login!=="github-app" && login!=="gitlab-oauth")rejectManagement("GIT_LOGIN_INVALID");
      const deploy=login==="deploy-key";
      if(deploy&&(!data.hostBinding||Object.keys(data).some(k=>!["repoId","requestId","login","write","hostBinding","ttlSeconds","autoFetchMinutes"].includes(k))))
        rejectManagement("GIT_HOST_GRANT_INVALID");
      const account=deploy?"":login==="public"?"public":data.account;
      if(typeof account!=="string" || !deploy&&!/^[a-zA-Z0-9][a-zA-Z0-9_.@+-]{0,127}$/.test(account))rejectManagement("GIT_LOGIN_INVALID");
      const url=deploy?"":parseRemote(data.url,login,account);
      const autoFetchMinutes=Number(data.autoFetchMinutes??0);
      const ttl=Number(data.ttlSeconds??86400);
      if(!Number.isInteger(autoFetchMinutes)||autoFetchMinutes<0||autoFetchMinutes>10080
        || !Number.isInteger(ttl) || ttl<60 || ttl>31_536_000)rejectManagement("GIT_GRANT_INVALID");
      const host=data.hostBinding===undefined&&(login==="manager"||login==="ssh-agent")?this.host:null;
      next={id:randomUuid(),url,login,account,write:data.write===true && login!=="public",autoFetchMinutes,
        nextAt:now+autoFetchMinutes*60_000,expiresAt:now+ttl*1000,...(host && {host})};
      if(data.hostBinding!==undefined)next.hostBinding=await resolveGitBinding(this.gateway,repo.id,next,data.hostBinding);
      if(login==="token") {
        if(typeof data.token!=="string" || !/^[!-~]{1,8192}$/.test(data.token))rejectManagement("GIT_LOGIN_INVALID");
        next.secretRef="vault://secret/"+randomUuid();
        await this.secret.put(next.secretRef,data.token);
      }
      if(login==="github-app" || login==="gitlab-oauth")loginFlow=await this.authorization.prepare(repo.id,next,data,origin);
    }
    const outcome=await this.gateway.ledger.run({actor:"administrator",operation:disconnect?"git.disconnect":"git.connect",
      scope:"git:"+repo.id,requestId,input:{account:next?.account??null,url:next?.url??null,login:next?.login??null,
        write:next?.write??false,minutes:next?.autoFetchMinutes??0,ttl:data.ttlSeconds??86400,
        ...(next?.hostBinding&&{hostBinding:next.hostBinding}),
        credential:fingerprint([data.token??null,data.clientId??null,data.privateKey??null,data.installationId??null,data.repositoryId??null,next?.host??null])}},
      async({db})=>{
        const current=await loadRepository(db,repo.id,true);
        if(current.generation!==repo.generation)rejectManagement("GIT_REF_MOVED");
        await saveRepository(db,{...current,remote:next});
        return {result:{connectionId:next?.id??null}};
      },async tx=>{if(next?.hostBinding)await verifyGitBinding(this.gateway,tx,repo.id,next);});
    const old=outcome.replay?next?.secretRef:repo.remote?.secretRef;
    if(old)await this.secret.delete(old).catch(()=>false);
    return loginFlow?.url && !outcome.replay ? {...outcome,authorizeUrl:loginFlow.url,cookie:loginFlow.cookie} : outcome;
  }

  async manage(op:string,repo:Repository,requestId:string,data:Input,origin:string) {
    if(op==="connect"||op==="disconnect")return this.configure(repo,requestId,data,origin,op==="disconnect");
    if(!["fetch","push","reconcile","authorize"].includes(op))rejectManagement("GIT_REQUEST_INVALID");
    const connection=repo.remote;
    if(!connection)return forbidden();
    const {ledger,db,blob}=this.gateway;
    await this.check(db,repo,connection,op==="push");
    const verify=async(tx:DB)=>{await this.check(tx,repo,connection,op==="push",true);};
    if(op==="authorize") {
      if(!connection.auth)return forbidden();
      await this.authorization.access(repo.id,connection);
      const current=await loadRepository(db,repo.id);
      await this.check(db,current,connection);
      return {connectionId:connection.id,status:current.remote!.auth!.status,accessExpiry:current.remote!.auth!.accessExpiry};
    }
    return GitProjection.with(blob,{bundleRef:repo.bundleRef,refs:repo.refs},async git=>{
      if(connection.hostBinding)return transferGit(this.gateway,git,repo,connection,op,requestId,data,verify);
      const env=await this.environment(repo.id,connection);
      if(op==="fetch") {
        await verify(db);
        await git.run(["fetch","--no-tags","--no-write-fetch-head",connection.url,"refs/heads/*:refs/remotes/origin/*"],{env});
        return this.gateway.publish(repo,await git.snapshot("fetch"),"git.fetch",requestId,"administrator",verify);
      }
      const observed=async(ref:string):Promise<string|null>=>{
        const raw:string=(await git.run(["ls-remote","--refs",connection.url,ref],{env})).toString().trim();
        if(!raw)return null;
        const [id,name]=raw.split("\t");
        if(name!==ref || !gitOid.test(id)) rejectManagement("GIT_REF_INVALID");
        return id;
      };
      return deliverGitPush(this.gateway.resources,repo,connection,op==="push"?"push":"reconcile",requestId,data,verify,{
        observe:observed,
        includes:async(ancestor,id)=>Boolean(await git.run(["merge-base","--is-ancestor",ancestor,id],{allowedFailure:true})),
        send:async(ref,id,prior)=>{
          await git.run(["push","--porcelain","--force-with-lease="+ref+":"+(prior??""),connection.url,id+":"+ref],{env});
        },
      });
    });
  }

  async syncDue() {
    const {db,ledger}=this.gateway;
    for(const row of await db.query("SELECT repo_id FROM management_git_repositories WHERE remote_json IS NOT NULL").all()) {
      const repo=await loadRepository(db,row.repo_id);
      const remote=repo.remote;
      const now=await dbNow(db);
      if(!remote?.autoFetchMinutes || remote.nextAt>now || remote.expiresAt<=now || remote.host && remote.host!==this.host)continue;
      if(remote.hostBinding&&!await verifyGitBinding(this.gateway,db,repo.id,remote).then(()=>true,()=>false))continue;
      const request=fingerprint([remote.id,remote.nextAt]);
      const claimed=await ledger.run({actor:"scheduler",operation:"git.poll",scope:"git:"+repo.id,requestId:request,input:{id:remote.id}},
        async ctx=>{
          const current=await this.check(ctx.db,repo,remote,false,true);
          if(current.remote!.nextAt!==remote.nextAt)return {result:false};
          current.remote!.nextAt=ctx.now+remote.autoFetchMinutes*60_000;
          await saveRepository(ctx.db,current);
          return {result:true};
        });
      if(!claimed.replay && claimed.result)await this.manage("fetch",await loadRepository(db,repo.id),request+"-fetch",{},"").catch(()=>{
        console.warn("Git tracking fetch failed for repository",repo.id);
      });
    }
  }
}
