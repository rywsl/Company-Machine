import { GitProjection, branchName, gitOid, limitedBytes, type Projection } from "./git-projection";
import { FactoryError } from "./legacy/errors";
import { canonicalJson, digestBytes, randomBearerToken, randomUuid } from "./legacy/foundation";
import { CommandLedger, dbNow, fingerprint, lockResources, lockSuffix, rejectManagement, requiredId } from "./management-command";
import { ResourceManager, recordLineage, type ResourceFilePatch } from "./management-resources";
import type { BlobProvider, SecretProvider } from "./providers";
import type { AsyncStateDatabase as DB } from "./state-database";
import { GitConnections, type Connection } from "./git-connections";
import { cookieHeader,type GitHttp } from "./git-authorization";
import { promoteGitCandidate } from "./git-promotion";

const schema=[
  "CREATE TABLE IF NOT EXISTS management_git_destinations (effect_id VARCHAR(71) PRIMARY KEY,destination_id VARCHAR(71) NOT NULL,account_hash VARCHAR(71) NOT NULL)",
  "CREATE TABLE IF NOT EXISTS management_git_deliveries (effect_id VARCHAR(71) PRIMARY KEY,repo_id VARCHAR(100) NOT NULL,connection_id VARCHAR(64) NOT NULL,branch VARCHAR(191) NOT NULL,expected_oid VARCHAR(40),target_oid VARCHAR(40) NOT NULL)",
  "CREATE TABLE IF NOT EXISTS management_git_repositories (repo_id VARCHAR(100) PRIMARY KEY,generation BIGINT NOT NULL,bundle_ref VARCHAR(80),refs_json TEXT NOT NULL,grants_json TEXT NOT NULL,remote_json TEXT)",
  "CREATE TABLE IF NOT EXISTS management_git_mappings (mapping_id VARCHAR(71) PRIMARY KEY,repo_id VARCHAR(100) NOT NULL,git_oid VARCHAR(40) NOT NULL,revision_id VARCHAR(64) NOT NULL,tree_digest VARCHAR(71) NOT NULL)",
];
type Grant={id:string;digest:string;write:boolean;expiresAt:number};
export type Repository=Projection & {id:string;generation:number;grants:Grant[];remote:Connection|null};
type Mapping={oid:string;revisionId:string;treeDigest:string};
type Data=Record<string,unknown>;
const admin="administrator";
const scope=(repo:string)=>"git:"+repo;
const headers={"Cache-Control":"no-store"};
const json=(data:unknown,status=200)=>Response.json(data,{status,headers});
const repoName=(key:unknown)=>{
  if(typeof key!=="string" || !/^[a-z0-9][a-z0-9_-]{0,95}$/.test(key))rejectManagement("GIT_REPOSITORY_INVALID");
  return key;
};
const projection=(r:Repository):Projection=>({bundleRef:r.bundleRef,refs:r.refs});
const asPublic=(repo:Repository)=>({
  repoId:repo.id,generation:repo.generation,refs:repo.refs,
  tokens:repo.grants.map(({id,write,expiresAt})=>({id,write,expiresAt})),
  remote:repo.remote && {id:repo.remote.id,url:repo.remote.url,account:repo.remote.account,login:repo.remote.login,
    write:repo.remote.write,autoFetchMinutes:repo.remote.autoFetchMinutes,expiresAt:repo.remote.expiresAt,
    authorization:repo.remote.auth?.status,accessExpiry:repo.remote.auth?.accessExpiry},
});

export async function loadRepository(db:DB,id:string,locked=false):Promise<Repository> {
  const row=await db.query("SELECT * FROM management_git_repositories WHERE repo_id=?"+(locked?lockSuffix(db):"")).get(repoName(id));
  if(!row)rejectManagement("GIT_REPOSITORY_UNKNOWN");
  return {id,generation:Number(row.generation),bundleRef:row.bundle_ref,refs:JSON.parse(row.refs_json),
    grants:JSON.parse(row.grants_json),remote:row.remote_json?JSON.parse(row.remote_json):null};
}

export async function saveRepository(db:DB,repo:Repository) {
  const result=await db.query("UPDATE management_git_repositories SET generation=generation+1,bundle_ref=?,refs_json=?,grants_json=?,remote_json=? WHERE repo_id=? AND generation=?")
    .run(repo.bundleRef,canonicalJson(repo.refs),canonicalJson(repo.grants),repo.remote?canonicalJson(repo.remote):null,repo.id,repo.generation);
  if(!result.changes)rejectManagement("GIT_REF_MOVED");
}

async function grant(db:DB,repo:Repository,token:string,write:boolean) {
  const now=await dbNow(db);
  const digest=fingerprint(token);
  const current=repo.grants.find(g=>g.digest===digest && g.expiresAt>now);
  if(!current || write && !current.write)rejectManagement("GIT_FORBIDDEN");
  return current;
}

async function mapRevision(db:DB,id:string,mapping:Mapping) {
  const {oid,revisionId,treeDigest}=mapping;
  const key=fingerprint([id,oid,revisionId]);
  if(!await db.query("SELECT mapping_id FROM management_git_mappings WHERE mapping_id=?").get(key)) {
    await db.query("INSERT INTO management_git_mappings(mapping_id,repo_id,git_oid,revision_id,tree_digest) VALUES(?,?,?,?,?)")
      .run(key,id,oid,revisionId,treeDigest);
  }
  await recordLineage(db,"git:"+id+"/"+oid,revisionId,"git-projection");
}

export async function createGitGateway(db:DB,blob:BlobProvider,secret:SecretProvider,root:string,ledger:CommandLedger,resources:ResourceManager,http?:GitHttp) {
  await ledger.open();
  await resources.open();
  for(const ddl of schema)await db.exec(ddl);
  return new GitGateway(db,blob,secret,root,ledger,resources,http);
}

export class GitGateway {
  private readonly connections:GitConnections;
  constructor(readonly db:DB,readonly blob:BlobProvider,secret:SecretProvider,readonly root:string,readonly ledger:CommandLedger,readonly resources:ResourceManager,http?:GitHttp) {
    this.connections=new GitConnections(this,secret,root,http);
  }

  async syncDue() {return this.connections.syncDue();}

  async handle(request:Request,administrator:boolean):Promise<Response|undefined> {
    const url=new URL(request.url);
    try {
      const callback=/^\/git\/oauth\/([a-z0-9_-]+)\/callback$/.exec(url.pathname);
      if(callback)return await this.connections.authorization.callback(callback[1],request);
      if(url.pathname.startsWith("/git/"))return await this.smart(request,url);
      const match=/^\/api\/v1\/git\/([a-z-]+)$/.exec(url.pathname);
      if(!match)return;
      if(!administrator)return json({code:"GIT_FORBIDDEN"},403);
      if(request.method==="GET" && match[1]==="repositories") {
        const rows=await this.db.query("SELECT repo_id FROM management_git_repositories ORDER BY repo_id").all();
        return json({gitAvailable:Boolean(Bun.which("git")),repositories:await Promise.all(rows.map(async r=>asPublic(await loadRepository(this.db,r.repo_id))))});
      }
      if(request.method!=="POST" || !request.headers.get("content-type")?.toLowerCase().startsWith("application/json"))return json({code:"GIT_JSON_REQUIRED"},400);
      const data=JSON.parse((await limitedBytes(request.body,64*1024)).toString("utf8"));
      if(!data || Array.isArray(data) || typeof data!=="object")return json({code:"GIT_JSON_REQUIRED"},400);
      const result=await this.manage(match[1],data,url.origin);
      if("cookie" in result && typeof result.cookie==="string") {
        const {cookie,...body}=result;
        const response=json(body);
        response.headers.set("Set-Cookie",cookieHeader(data.repoId,cookie,url.protocol==="https:"));
        return response;
      }
      return json(result);
    } catch(error) {
      const code=error instanceof FactoryError?error.code:"GIT_OPERATION_FAILED";
      if(url.pathname.startsWith("/git/oauth/"))return json({code:"GIT_LOGIN_REQUIRED"},401);
      if(url.pathname.startsWith("/git/") && ["GIT_FORBIDDEN","GIT_REPOSITORY_UNKNOWN"].includes(code))
        return new Response(null,{status:401,headers:{...headers,"WWW-Authenticate":'Basic realm="MAO Git"'}});
      return json({code},code==="GIT_TOOL_REQUIRED"?503:code==="GIT_SIZE_LIMIT"?413:
        ["GIT_REF_MOVED","GIT_REF_PROTECTED","MANAGEMENT_FENCED","GIT_RESULT_UNKNOWN","GIT_AUTH_BUSY"].includes(code)?409:400);
    }
  }

  private async smart(request:Request,url:URL) {
    const match=/^\/git\/([a-z0-9_-]+)\.git\/(info\/refs|git-receive-pack|git-upload-pack)$/.exec(url.pathname);
    if(!match)return new Response(null,{status:404});
    const advertise=match[2]==="info/refs";
    const service=advertise?url.searchParams.get("service"):match[2];
    if((service!=="git-upload-pack" && service!=="git-receive-pack") || request.method!==(advertise?"GET":"POST"))return new Response(null,{status:400});
    const write=service==="git-receive-pack";
    const auth=request.headers.get("authorization")??"";
    const basic=/^Basic ([a-zA-Z0-9+/=]+)$/i.exec(auth);
    const token=basic?Buffer.from(basic[1],"base64").toString().replace(/^[^:]*:/,""):auth.match(/^Bearer (\S+)$/i)?.[1];
    if(!token || !/^mao_git_[0-9a-f]{64}$/.test(token))rejectManagement("GIT_FORBIDDEN");
    const repo=await loadRepository(this.db,match[1]);
    const principal=await grant(this.db,repo,token,write);
    if(!advertise && request.headers.get("content-type")!=="application/x-"+service+"-request")return new Response(null,{status:415});
    let body=request.body;
    const encoding=request.headers.get("content-encoding");
    if(encoding && encoding!=="gzip")return new Response(null,{status:415});
    if (body && encoding)body=body.pipeThrough(new DecompressionStream("gzip"));
    const bytes=advertise?undefined:await limitedBytes(body);
    const output=await GitProjection.with(this.blob,projection(repo),async git=>{
      const data=await git.service(service,advertise,bytes);
      if(write && bytes) {
        const candidate=await git.snapshot("push");
        // Only return receive-pack's successful status after the authoritative SQL commit.
        await this.publish(repo,candidate,"git.receive",fingerprint([repo.generation,digestBytes(bytes)]),principal.id,
          async(db,current)=>{await grant(db,current,token,true);});
      } else await grant(this.db,await loadRepository(this.db,repo.id),token,write);
      return data;
    });
    return new Response(output,{headers:{...headers,"Content-Type":"application/x-"+service+(advertise?"-advertisement":"-result")}});
  }

  async publish(repo:Repository,candidate:Projection,op:string,requestId:string,actor:string,
    authorize:(db:DB,current:Repository)=>Promise<void>,mapping?:Mapping) {
    return this.ledger.run({actor,scope:scope(repo.id),operation:op,requestId,
      input:{generation:repo.generation,refs:candidate.refs,mapping:mapping??null}},async({db})=>{
      const current=await loadRepository(db,repo.id,true);
      if(current.generation!==repo.generation)rejectManagement("GIT_REF_MOVED");
      if(mapping)await mapRevision(db,repo.id,mapping);
      await saveRepository(db,{...current,...candidate});
      return {result:{repoId:repo.id,refs:candidate.refs,generation:repo.generation+1,mapping:mapping??null},
        evidence:{readSet:repo.refs,writeSet:candidate.refs,bundleRef:candidate.bundleRef}};
    },async db=>authorize(db,await loadRepository(db,repo.id,true)));
  }

  private async manage(op:string,data:Data,origin:string) {
    const id=repoName(data.repoId);
    const requestId=requiredId(data.requestId);
    const cmd={scope:scope(id),requestId,actor:admin,operation:"git."+op};
    if(op==="repositories") {
      return this.ledger.run({...cmd,input:{id}},async({db})=>{
        await lockResources(db,[scope(id)]);
        if(await db.query("SELECT repo_id FROM management_git_repositories WHERE repo_id=?").get(id))rejectManagement("GIT_REPOSITORY_EXISTS");
        await db.query("INSERT INTO management_git_repositories(repo_id,generation,bundle_ref,refs_json,grants_json) VALUES(?,1,NULL,'{}','[]')").run(id);
        return {result:{repoId:id,path:"/git/"+id+".git"}};
      });
    }
    if(op==="tokens" || op==="revoke") {
      const write=data.write===true;
      const token="mao_git_"+randomBearerToken();
      const ttl=Number(data.ttlSeconds??86400);
      if(!Number.isSafeInteger(ttl) || ttl<60 || ttl>31_536_000)rejectManagement("GIT_GRANT_INVALID");
      const tokenId=op==="revoke"?requiredId(data.tokenId):null;
      const receipt=await this.ledger.run({...cmd,input:{write,ttl,tokenId}},async({db,now})=>{
        const repo=await loadRepository(db,id,true);
        const key=tokenId??randomUuid();
        repo.grants=repo.grants.filter(g=>g.expiresAt>now && g.id!==key);
        if(op==="tokens") {
          if(repo.grants.length>=100)rejectManagement("GIT_GRANT_LIMIT");
          repo.grants.push({id:key,digest:fingerprint(token),write,expiresAt:now+ttl*1000});
        }
        await saveRepository(db,repo);
        return {result:{repoId:id,tokenId:key}};
      });
      return {...receipt,...(op==="tokens" && !receipt.replay?{token}:{})};
    }
    const repo=await loadRepository(this.db,id);
    if(op==="promote")return promoteGitCandidate(this,repo,requestId,data);
    if(op==="export") {
      const revisionId=requiredId(data.revisionId),ref=branchName(data.branch??"main");
      const parent=repo.refs[ref]??null;
      if(data.expectedOid!==parent)rejectManagement("GIT_REF_MOVED");
      const row=await this.db.query("SELECT resource_id,tree_digest FROM management_revisions WHERE revision_id=?").get(revisionId);
      if(!row || row.resource_id!==data.resourceId)rejectManagement("GIT_RESOURCE_FORBIDDEN");
      const modes=new Map<string,boolean>();
      const files=await this.resources.files(revisionId,undefined,modes);
      return GitProjection.with(this.blob,projection(repo),async git=>{
        const oid=await git.exportRevision(files,revisionId,ref,parent,modes);
        return this.publish(repo,await git.snapshot("export"),cmd.operation,requestId,admin,
          async()=>{},{oid,revisionId,treeDigest:row.tree_digest});
      });
    }
    if(op==="import") {
      const name=branchName(data.branch??"main");
      const ref=data.tracking===true?name.replace("refs/heads/","refs/remotes/origin/"):name;
      const oid=repo.refs[ref];
      if(!oid || oid!==data.expectedOid || !gitOid.test(oid))rejectManagement("GIT_REF_MOVED");
      const resourceId=requiredId(data.resourceId);
      const modes=new Map<string,boolean>();
      const files=await GitProjection.with(this.blob,projection(repo),git=>git.files(oid,modes));
      const ws=(await this.resources.checkout({requestId:fingerprint([id,"checkout",requestId,oid]),resourceId})).result;
      const changes:Record<string,ResourceFilePatch>=Object.create(null);
      if(ws.baseline.head)for(const path of Object.keys(await this.resources.index(ws.baseline.head)))changes[path]=null;
      for(const [path,bytes] of files)changes[path]={base64:Buffer.from(bytes).toString("base64"),executable:modes.get(path)!};
      // Imported history stays available for Git clients. Promotion uses the usual version and dependency checks.
      const written=await this.resources.write({requestId:fingerprint([id,"draft",requestId,oid]),workspaceId:ws.workspaceId,changes,expectedDraft:null,submit:false});
      return this.ledger.run({...cmd,input:{oid,resourceId}},async({db})=>{
        if((await loadRepository(db,id,true)).refs[ref]!==oid)rejectManagement("GIT_REF_MOVED");
        await mapRevision(db,id,{oid,revisionId:written.result.revisionId,treeDigest:written.result.treeDigest});
        return {result:{...written.result,workspaceId:ws.workspaceId,oid,resourceId}};
      });
    }
    return this.connections.manage(op,repo,requestId,data,origin);
  }
}
