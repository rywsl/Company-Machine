import { createHash, createPrivateKey, sign } from "node:crypto";
import { loadRepository, type GitGateway } from "./git-gateway";
import type { Connection } from "./git-connections";
import { limitedBytes } from "./git-projection";
import { canonicalJson,randomBearerToken,randomUuid } from "./legacy/foundation";
import { dbNow,fingerprint,rejectManagement } from "./management-command";
import type { SecretProvider } from "./providers";

type Authorization={
  clientId:string; installationId?:number; repositoryId?:number;
  callback?:string; stateHash?:string; cookieHash?:string; until?:number;
  status:"pending"|"ready"|"refreshing"|"reauthorize"; accessExpiry:number;
  lease?:string; leaseUntil?:number;
};
export type {Authorization};
type Credential={privateKey?:string;verifier?:string;access?:string;refresh?:string};
export type GitHttp=(url:string,options:RequestInit)=>Promise<Response>;
const failed=():never=>rejectManagement("GIT_LOGIN_REQUIRED");
const busy=():never=>rejectManagement("GIT_AUTH_BUSY");
const bearer=(value:unknown):string=>{
  if(typeof value!=="string" || !/^[!-~]{1,8192}$/.test(value))return failed();
  return value;
};
const base64=(data:unknown)=>Buffer.from(JSON.stringify(data)).toString("base64url");
const challenge=(verifier:string)=>createHash("sha256").update(verifier).digest("base64url");
const cookieName=(id:string)=>"mao_git_"+id;
const grantScope=(write:boolean)=>"read_user "+(write?"write_repository":"read_repository");
export const cookieHeader=(id:string,value:string,tls:boolean)=>{
  return cookieName(id)+"="+value+"; Path=/git/oauth/"+id+"/callback; Max-Age="+(value?600:0)+"; HttpOnly; SameSite=Lax"+(tls?"; Secure":"");
};

/** Provider login material stays in a versioned vault entry. The SQL row only stores the binding and its state. */
export class GitAuthorization {
  constructor(private readonly gateway:GitGateway,private readonly secret:SecretProvider,private readonly host:string,
    private readonly http:GitHttp=(url,init)=>fetch(url,init)) {}

  async prepare(id:string,remote:Connection,data:Record<string,unknown>,origin:string) {
    const clientId=data.clientId;
    if(typeof clientId!=="string" || !/^[A-Za-z0-9_-]{1,192}$/.test(clientId))return failed();
    const info:Authorization={clientId,status:"pending",accessExpiry:0};
    remote.auth=info;
    remote.host=this.host;
    const cred:Credential={};
    let url="",cookie="";
    if(remote.login==="github-app") {
      if(!/^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(remote.url)
        || new URL(remote.url).pathname.split("/")[1].toLowerCase()!==remote.account.toLowerCase())return failed();
      for(const key of ["repositoryId","installationId"] as const) {
        const value=data[key];
        if(typeof value!=="number" || !Number.isSafeInteger(value) || value<=0)return failed();
        info[key]=value;
      }
      if(typeof data.privateKey!=="string" || !/^-----BEGIN (?:RSA )?PRIVATE KEY-----/.test(data.privateKey))return failed();
      try {if(createPrivateKey(data.privateKey).asymmetricKeyType!=="rsa")return failed();}
      catch {return failed();}
      cred.privateKey=data.privateKey;
    } else {
      const callback=new URL("/git/oauth/"+id+"/callback",origin);
      if(callback.protocol!=="https:" && !["127.0.0.1","localhost","[::1]"].includes(callback.hostname))return failed();
      const state=randomBearerToken();
      cookie=randomBearerToken();
      cred.verifier=randomBearerToken();
      info.callback=callback.href;
      info.stateHash=fingerprint(state);
      info.cookieHash=fingerprint(cookie);
      info.until=await dbNow(this.gateway.db)+600_000;
      const authorize=new URL("/oauth/authorize",remote.url);
      authorize.search=new URLSearchParams({client_id:clientId,response_type:"code",scope:grantScope(remote.write),
        redirect_uri:callback.href,code_challenge:challenge(cred.verifier),code_challenge_method:"S256",state}).toString();
      url=authorize.href;
    }
    remote.secretRef="vault://secret/"+randomUuid();
    await this.secret.put(remote.secretRef,canonicalJson(cred));
    return {url,cookie};
  }

  private async response(url:string,options:RequestInit) {
    const res=await this.http(url,{...options,redirect:"error",signal:AbortSignal.timeout(12_000)});
    if(!res.ok)return failed();
    const data=JSON.parse((await limitedBytes(res.body,1024*1024)).toString("utf8"));
    if(!data || typeof data!=="object" || Array.isArray(data))return failed();
    return data as Record<string,any>;
  }

  private async issue(remote:Connection,cred:Credential,now:number,code?:string) {
    const auth=remote.auth!;
    if(remote.login==="github-app") {
      const timestamp=Math.floor(now/1000);
      const message=base64({alg:"RS256",typ:"JWT"})+"."+base64({iss:auth.clientId,iat:timestamp-60,exp:timestamp+540});
      const jwt=message+"."+sign("RSA-SHA256",Buffer.from(message),createPrivateKey(cred.privateKey!)).toString("base64url");
      const payload={repository_ids:[auth.repositoryId],permissions:{contents:remote.write?"write":"read"}};
      const data=await this.response("https://api.github.com/app/installations/"+auth.installationId+"/access_tokens",{
        method:"POST",headers:{Accept:"application/vnd.github+json",Authorization:"Bearer "+jwt,"Content-Type":"application/json","User-Agent":"MAO"},
        body:JSON.stringify(payload)});
      const name=new URL(remote.url).pathname.slice(1).replace(/\.git$/i,"");
      const items=data.repositories;
      if(!Array.isArray(items) || items.length!==1 || items[0].id!==auth.repositoryId
        || String(items[0].full_name).toLowerCase()!==name.toLowerCase() || data.permissions?.contents!==payload.permissions.contents
        || Object.entries(data.permissions).some(([key,value])=>key!=="contents" && !(key==="metadata" && value==="read")))return failed();
      return {access:bearer(data.token),expiry:Date.parse(data.expires_at)};
    }
    const body=new URLSearchParams({client_id:auth.clientId});
    if(code) {
      body.set("grant_type","authorization_code");
      body.set("code",code);
      body.set("redirect_uri",auth.callback!);
      body.set("code_verifier",cred.verifier!);
    } else {
      body.set("grant_type","refresh_token");
      body.set("refresh_token",bearer(cred.refresh));
      body.set("redirect_uri",auth.callback!);
    }
    const origin=new URL(remote.url).origin;
    const token=await this.response(origin+"/oauth/token",{method:"POST",headers:{"Content-Type":"application/x-www-form-urlencoded"},body:body.toString()});
    const access=bearer(token.access_token);
    const scopes=String(token.scope).split(" ").sort().join(" ");
    if(scopes!==grantScope(remote.write) || String(token.token_type).toLowerCase()!=="bearer")return failed();
    const account=await this.response(origin+"/api/v4/user",{method:"GET",headers:{Authorization:"Bearer "+access}});
    if(account.username!==remote.account)return failed();
    return {access,refresh:bearer(token.refresh_token),expiry:now+Number(token.expires_in)*1000};
  }

  private async read(ref:string) {
    const raw=await this.secret.get(ref);
    if(!raw)return failed();
    return JSON.parse(raw) as Credential;
  }

  async callback(id:string,request:Request) {
    const repo=await loadRepository(this.gateway.db,id);
    const remote=repo.remote;
    const auth=remote?.auth;
    const url=new URL(request.url);
    const name=cookieName(id)+"=";
    const binding=request.headers.get("cookie")?.split(";").map(s=>s.trim()).find(s=>s.startsWith(name))?.slice(name.length);
    const state=url.searchParams.get("state");
    const code=url.searchParams.get("code");
    if(request.method!=="GET" || remote?.login!=="gitlab-oauth" || auth?.status!=="pending"
      || url.origin+url.pathname!==auth.callback || !binding || !state || auth.cookieHash!==fingerprint(binding)
      || auth.stateHash!==fingerprint(state) || !code || code.length>4096 || !auth.until || auth.until<=await dbNow(this.gateway.db))return failed();
    await this.access(id,remote,code);
    return new Response(null,{status:204,headers:{"Set-Cookie":cookieHeader(id,"",url.protocol==="https:"),"Cache-Control":"no-store","Referrer-Policy":"no-referrer"}});
  }

  /** Claim before network I/O. An interrupted rotating refresh requires a new login, never a second refresh with stale material. */
  async access(id:string,expected:Connection,code?:string):Promise<string> {
    const ledger=this.gateway.ledger;
    const claim=randomUuid();
    const check=(remote:Connection|null,now:number)=>{
      if(!remote?.auth || remote.id!==expected.id || remote.host!==this.host || remote.expiresAt<=now || !remote.secretRef)return failed();
      return remote;
    };
    const cmd={actor:"administrator",scope:"git:"+id,input:{connection:expected.id,claim}};
    const receipt=await ledger.run({...cmd,operation:"git.authorize",requestId:claim},async({db,now})=>{
      const current=check((await loadRepository(db,id,true)).remote,now);
      const auth=current.auth!;
      const ref=current.secretRef!;
      if(auth.status==="refreshing")return (auth.leaseUntil??0)>now?busy():failed();
      if(auth.status==="reauthorize" || code && (auth.status!=="pending" || !auth.until || auth.until<=now))return failed();
      if(auth.status==="ready" && auth.accessExpiry>now+60_000)return {result:{cached:true,ref}};
      if(current.login==="gitlab-oauth" && auth.status==="pending" && !code)return failed();
      auth.status="refreshing";auth.lease=claim;auth.leaseUntil=now+45_000;
      await db.query("UPDATE management_git_repositories SET remote_json=? WHERE repo_id=?").run(canonicalJson(current),id);
      return {result:{cached:false,ref}};
    });
    if(receipt.result.cached)return bearer((await this.read(receipt.result.ref)).access);
    let replacement:string|undefined;
    let access="",expiry=0;
    try {
      const cred=await this.read(receipt.result.ref);
      const now=await dbNow(this.gateway.db);
      const next=await this.issue(expected,cred,now,code);
      if(!Number.isSafeInteger(next.expiry) || next.expiry<=now+60_000)failed();
      expiry=next.expiry;
      access=next.access;
      const ref="vault://secret/"+randomUuid();
      await this.secret.put(ref,canonicalJson({access,...(cred.privateKey && {privateKey:cred.privateKey}),...(next.refresh && {refresh:next.refresh})}));
      replacement=ref;
    } catch {
      // Stale or unknown provider outcomes are terminal for this authorization.
    }
    await ledger.run({...cmd,operation:"git.authorize-finish",requestId:claim+"-finish"},async({db,now})=>{
      const current=check((await loadRepository(db,id,true)).remote,now);
      const auth=current.auth!;
      if(auth.status!=="refreshing" || auth.lease!==claim || !auth.leaseUntil || auth.leaseUntil<=now || current.secretRef!==receipt.result.ref)return failed();
      auth.status=replacement?"ready":"reauthorize";
      auth.accessExpiry=expiry;
      delete auth.lease;delete auth.leaseUntil;delete auth.stateHash;delete auth.cookieHash;delete auth.until;
      if(replacement)current.secretRef=replacement;
      await db.query("UPDATE management_git_repositories SET remote_json=? WHERE repo_id=?").run(canonicalJson(current),id);
      return {result:{status:auth.status}};
    }).catch(async error=>{
      // A late refresh must not recreate a revoked grant. Keep an indeterminate commit's vault entry for reconciliation.
      const latest=await loadRepository(this.gateway.db,id).catch(()=>undefined);
      if(replacement && latest && latest.remote?.id!==expected.id)await this.secret.delete(replacement).catch(()=>false);
      throw error;
    });
    if(!replacement)return failed();
    await this.secret.delete(receipt.result.ref).catch(()=>false);
    return access;
  }
}
