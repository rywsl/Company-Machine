import { hostname } from "node:os";
import { GitAuthorization,type Authorization,type GitHttp } from "./git-authorization";
import { GitProjection, branchName, gitOid, type GitEnv } from "./git-projection";
import { loadRepository, saveRepository, type GitGateway, type Repository } from "./git-gateway";
import { randomUuid } from "./legacy/foundation";
import { dbNow, fingerprint, rejectManagement, requiredId } from "./management-command";
import type { SecretProvider } from "./providers";
import type { AsyncStateDatabase as DB } from "./state-database";

export type Connection={
  id:string;url:string;account:string;login:"public"|"token"|"manager"|"ssh-agent"|"github-app"|"gitlab-oauth";write:boolean;expiresAt:number;
  auth?:Authorization;
  secretRef?:string;host?:string;autoFetchMinutes:number;nextAt:number;
};
type Input=Record<string,unknown>;
type Delivery={repo_id:string;connection_id:string;branch:string;expected_oid:string|null;target_oid:string;effect_id:string};
const forbidden=()=>rejectManagement("GIT_LOGIN_REQUIRED");

function parseRemote(raw:unknown,login:Connection["login"],account:string) {
  if(typeof raw!=="string" || raw.length>1000 || !/^(?:https|ssh):\/\/[a-zA-Z0-9_.:@-]+\/[a-zA-Z0-9_./-]+$/.test(raw)
    || raw.includes("..") || raw.includes("/./"))rejectManagement("GIT_REMOTE_INVALID");
  const url=new URL(raw);
  if(!url.hostname || url.password || url.search || url.hash || url.pathname==="/" || url.pathname.includes("//")
    || login==="ssh-agent" && (url.protocol!=="ssh:" || url.username!==account)
    || login!=="ssh-agent" && (url.protocol!=="https:" || url.username)) rejectManagement("GIT_REMOTE_INVALID");
  return url.href.replace(/\/$/,"");
}

export class GitConnections {
  private readonly host:string;
  readonly authorization:GitAuthorization;
  constructor(private readonly gateway:GitGateway,private readonly secret:SecretProvider,root:string,http?:GitHttp) {
    this.host=fingerprint([process.env.MAO_EXECUTION_HOST_ID??hostname(),root]);
    this.authorization=new GitAuthorization(gateway,secret,this.host,http);
  }

  private async check(db:DB,repo:Repository,expected:Connection,write=false) {
    if(!repo.remote || repo.remote.id!==expected.id || repo.remote.expiresAt<=await dbNow(db)
      || repo.remote.host && repo.remote.host!==this.host || write && !repo.remote.write) forbidden();
  }

  private async environment(id:string,remote:Connection):Promise<GitEnv> {
    const env:GitEnv={};
    if(remote.login==="token" || remote.auth) {
      const token=remote.auth ? await this.authorization.access(id,remote) : remote.secretRef && await this.secret.get(remote.secretRef);
      if(!token)forbidden();
      const account=remote.login==="github-app"?"x-access-token":remote.login==="gitlab-oauth"?"oauth2":remote.account;
      env.GIT_CONFIG_COUNT="1";
      env.GIT_CONFIG_KEY_0="http."+remote.url+".extraheader";
      env.GIT_CONFIG_VALUE_0="Authorization: Basic "+Buffer.from(account+":"+token).toString("base64");
    }
    if(remote.login==="manager") {
      env.GIT_CONFIG_COUNT="2";
      env.GIT_CONFIG_KEY_0="credential.helper";
      env.GIT_CONFIG_VALUE_0="manager";
      env.GIT_CONFIG_KEY_1="credential.username";
      env.GIT_CONFIG_VALUE_1=remote.account;
      env.GCM_INTERACTIVE="never";
      for(const key of ["HOME","USERPROFILE","APPDATA","LOCALAPPDATA","XDG_RUNTIME_DIR","DBUS_SESSION_BUS_ADDRESS"]) {
        if(process.env[key])env[key]=process.env[key]!;
      }
    }
    if(remote.login==="ssh-agent") {
      if(!process.env.SSH_AUTH_SOCK && process.platform!=="win32")forbidden();
      if(process.env.SSH_AUTH_SOCK)env.SSH_AUTH_SOCK=process.env.SSH_AUTH_SOCK;
      env.GIT_SSH_COMMAND="ssh -F none -o BatchMode=yes -o StrictHostKeyChecking=yes -o ForwardAgent=no -o IdentityFile=none -o PasswordAuthentication=no";
      env.GIT_SSH_VARIANT="ssh";
    }
    return env;
  }

  private async configure(repo:Repository,requestId:string,data:Input,origin:string,disconnect=false) {
    const now=await dbNow(this.gateway.db);
    let next:Connection|null=null;
    let loginFlow:{url:string;cookie:string}|undefined;
    if(!disconnect) {
      const login=data.login;
      if(login!=="public" && login!=="token" && login!=="manager" && login!=="ssh-agent"
        && login!=="github-app" && login!=="gitlab-oauth")rejectManagement("GIT_LOGIN_INVALID");
      const account=login==="public"?"public":data.account;
      if(typeof account!=="string" || !/^[a-zA-Z0-9][a-zA-Z0-9_.@+-]{0,127}$/.test(account))rejectManagement("GIT_LOGIN_INVALID");
      const url=parseRemote(data.url,login,account);
      const autoFetchMinutes=Number(data.autoFetchMinutes??0);
      const ttl=Number(data.ttlSeconds??86400);
      if(!Number.isInteger(autoFetchMinutes)||autoFetchMinutes<0||autoFetchMinutes>10080
        || !Number.isInteger(ttl) || ttl<60 || ttl>31_536_000)rejectManagement("GIT_GRANT_INVALID");
      const host=login==="manager"||login==="ssh-agent"?this.host:null;
      next={id:randomUuid(),url,login,account,write:data.write===true && login!=="public",autoFetchMinutes,
        nextAt:now+autoFetchMinutes*60_000,expiresAt:now+ttl*1000,...(host && {host})};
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
        credential:fingerprint([data.token??null,data.clientId??null,data.privateKey??null,data.installationId??null,data.repositoryId??null,next?.host??null])}},
      async({db})=>{
        const current=await loadRepository(db,repo.id,true);
        if(current.generation!==repo.generation)rejectManagement("GIT_REF_MOVED");
        await saveRepository(db,{...current,remote:next});
        return {result:{connectionId:next?.id??null}};
      });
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
    const verify=async(tx:DB)=>this.check(tx,await loadRepository(tx,repo.id,true),connection,op==="push");
    if(op==="authorize") {
      if(!connection.auth)return forbidden();
      await this.authorization.access(repo.id,connection);
      const current=await loadRepository(db,repo.id);
      await this.check(db,current,connection);
      return {connectionId:connection.id,status:current.remote!.auth!.status,accessExpiry:current.remote!.auth!.accessExpiry};
    }
    const env=await this.environment(repo.id,connection);
    return GitProjection.with(blob,{bundleRef:repo.bundleRef,refs:repo.refs},async git=>{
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
      if(op==="reconcile") {
        const item=await db.query<Delivery>("SELECT * FROM management_git_deliveries WHERE effect_id=?").get(requiredId(data.effectId));
        if(!item || item.connection_id!==connection.id || item.repo_id!==repo.id)rejectManagement("GIT_RESULT_UNKNOWN");
        const actual=await observed(item.branch);
        if(actual!==item.target_oid)rejectManagement("GIT_RESULT_UNKNOWN");
        await verify(db);
        await ledger.reconcileEffect(item.effect_id,"confirmed",actual);
        return {effectId:item.effect_id,status:"confirmed",oid:actual};
      }
      const ref=branchName(data.branch??"main");
      const id=repo.refs[ref];
      const prior=data.expectedRemoteOid;
      if(!id || id!==data.oid || !(prior===null || typeof prior==="string" && gitOid.test(prior)))rejectManagement("GIT_REF_INVALID");
      const spec={kind:"git.push",target:repo.id,payload:{connectionId:connection.id,ref,id,prior}};
      const receipt=await ledger.run({actor:"administrator",operation:spec.kind,scope:"git:"+repo.id,
        requestId,intentId:fingerprint(spec.payload),input:spec.payload},async ctx=>{
        const effectId=await ctx.effect(spec);
        await ctx.db.query("INSERT INTO management_git_deliveries(effect_id,repo_id,connection_id,branch,expected_oid,target_oid) VALUES(?,?,?,?,?,?)")
          .run(effectId,repo.id,connection.id,ref,prior,id);
        return {result:{effectId}};
      },verify);
      const effectId=receipt.result.effectId;
      if(receipt.replay) {
        const effect=await db.query("SELECT state FROM management_effects WHERE effect_id=?").get(effectId);
        if(effect?.state!=="authorized")return {effectId,status:effect?.state,replay:true};
      }
      const actual=await observed(ref);
      if(actual!==prior && actual!==id)rejectManagement("GIT_REF_MOVED");
      if(actual && actual!==id && !await git.run(["merge-base","--is-ancestor",actual,id],{allowedFailure:true}))rejectManagement("GIT_REF_MOVED");
      const claim=await ledger.claimEffect(effectId,spec,async tx=>{
        const current=await loadRepository(tx,repo.id,true);
        await this.check(tx,current,connection,true);
        if(current.refs[ref]!==id)rejectManagement("GIT_REF_MOVED");
      },120_000);
      try {
        if(actual!==id)await git.run(["push","--porcelain","--force-with-lease="+ref+":"+(prior??""),connection.url,id+":"+ref],{env});
        if(await observed(ref)!==id)rejectManagement("GIT_RESULT_UNKNOWN");
      } catch {
        await ledger.finishEffect(claim,"uncertain");
        return {effectId,status:"uncertain"};
      }
      await ledger.finishEffect(claim,"confirmed",id);
      return {effectId,status:"confirmed",oid:id};
    });
  }

  async syncDue() {
    const {db,ledger}=this.gateway;
    for(const row of await db.query("SELECT repo_id FROM management_git_repositories WHERE remote_json IS NOT NULL").all()) {
      const repo=await loadRepository(db,row.repo_id);
      const remote=repo.remote;
      const now=await dbNow(db);
      if(!remote?.autoFetchMinutes || remote.nextAt>now || remote.expiresAt<=now || remote.host && remote.host!==this.host)continue;
      const request=fingerprint([remote.id,remote.nextAt]);
      const claimed=await ledger.run({actor:"scheduler",operation:"git.poll",scope:"git:"+repo.id,requestId:request,input:{id:remote.id}},
        async ctx=>{
          const current=await loadRepository(ctx.db,repo.id,true);
          await this.check(ctx.db,current,remote);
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
