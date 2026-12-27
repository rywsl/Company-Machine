import { resolve } from "node:path";
import type { UpgradeServer } from "./browser-socket";
import { resolveUnitRecovery, pendingUnitRecovery } from "./unit-recovery-admin";
import { reviewEffect } from "./effect-review";
import { ExecutionPlane } from "./execution-plane";
import { configuredCapacity } from "./execution-model";
import { FactoryError } from "./legacy/errors";
import { randomUuid } from "./legacy/foundation";
import { sqlWriterIdentity } from "./management-writer";
import { bootstrapConflict, CommandLedger, managementSchema, rejectManagement, requiredId } from "./management-command";
import type { SqliteStore } from "./db";
import type { AsyncBusinessStore } from "./async-db";
import { productionReleases, promoteProductionRelease } from "./production-releases";
import { reviewFrozenDraft } from "./production-coordination";
import { recordExecutionHistory } from "./production-lineage";
import { traceLineage } from "./lineage-query";
import { ResourceManager } from "./management-resources";
import type { BlobProvider, SecretProvider } from "./providers";
import { AsyncProviderStateDatabase, type AsyncStateDatabase, type StateDatabase } from "./state-database";
import { BunSqliteStateProvider } from "./storage-bun-sql";

type Configuration = {
  releaseStore?:()=>Promise<SqliteStore|AsyncBusinessStore>;
  database:()=>Promise<AsyncStateDatabase>; ownsDatabase?:boolean; root:string; blob:BlobProvider; secret:SecretProvider;
  ledger?:()=>CommandLedger; env:NodeJS.ProcessEnv; notify:(id:string)=>void;
  onMachineHostFailure?:(machineId:string, reason:string)=>Promise<void>|void;
};
const notFound=()=>new Response(null,{status:404});
const json=(value:unknown,status=200)=>Response.json(value,{status,headers:{"cache-control":"no-store"}});
export const managementPath=/^\/api\/v1\/(?:hosts|nodes|resource-bindings|capabilities|allocations|checkpoints|resources|revisions|workspaces|conflicts|lineage|effects|releases|recovery|git)(?:\/|$)/;
// Native pack processing and delegated transfers can be idle while awaiting
// the remote receipt. Bound the idle time even before authentication completes.
export const gitRequestPath=/^\/(?:api\/v1\/git\/[a-z-]+|git\/(?:oauth\/[a-z0-9_-]+\/callback|[a-z0-9_-]+\.git\/(?:info\/refs|git-receive-pack|git-upload-pack)))$/;
export const gitIdleSeconds=255;
export const nodePath="/api/node/v1/";

export function managementTLS(env:NodeJS.ProcessEnv) {
  const cert=env.MAO_TLS_CERT, key=env.MAO_TLS_KEY;
  if(!cert&&!key)return undefined;
  if(!cert||!key) rejectManagement("MANAGEMENT_TLS_INCOMPLETE");
  return {cert:Bun.file(cert),key:Bun.file(key)};
}

/** The compatibility entrypoint must also stop dispatch and API writes across a maintenance window. */
export function localAuthorityGuard(db:StateDatabase) {
  // Pin the incarnation before any compatibility worker is started. Waiting until the first
  // request would let a process created before a switchover adopt the next writer's identity.
  const readSql="SELECT incarnation,generation,phase FROM management_authority WHERE id=1";
  const expected=db.transaction(()=>{
    if(!db.query("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='management_authority'").get()) {
      for(const sql of managementSchema)db.exec(sql);
      if(db.query(bootstrapConflict).get())return;
      db.query(`INSERT INTO management_authority(id,incarnation,generation,phase,changed_at)
        VALUES(1,?,1,'active',CAST((julianday('now')-2440587.5)*86400000 AS INTEGER))`).run(randomUuid());
    }
    const row=db.query(readSql).get();
    if(!row||row.incarnation.startsWith("ha-"))return;
    if(db.query("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='management_fences'").get()
      &&db.query("SELECT 1 FROM management_fences WHERE lock_id LIKE 'writer:%' LIMIT 1").get())return;
    return row;
  }).immediate();
  if(!expected)return ()=>false;
  const read=db.query(readSql);
  return ()=>{
    const row=read.get();
    return !!row && row.phase==="active" && row.incarnation===expected.incarnation && row.generation===expected.generation;
  };
}

export function managementDatabase(store:{dbPath:string;db:StateDatabase}) {
  if (store.dbPath!==":memory:") {
    return AsyncProviderStateDatabase.from(new BunSqliteStateProvider({dsn:"sqlite://"+resolve(store.dbPath)}));
  }
  // Embedded tests use a private SQLite connection. Reopening :memory: would split the authority.
  let tail=Promise.resolve();
  const tx:AsyncStateDatabase={
    dialect:"sqlite",exec:async sql=>store.db.exec(sql),query:<T>(sql:string)=>{
      const stmt=store.db.query<T>(sql);
      return {all:async(...args:any[])=>stmt.all(...args),get:async(...args:any[])=>stmt.get(...args),
        run:async(...args:any[])=>({changes:stmt.run(...args).changes})};
    },transaction:async work=>work(tx),close:async()=>{}
  };
  return {...tx,transaction<T>(work:(db:AsyncStateDatabase)=>Promise<T>) {
    const job=tail.then(async()=>{
      store.db.exec("BEGIN IMMEDIATE");
      try {const result=await work(tx);store.db.exec("COMMIT");return result;}
      catch (error) {store.db.exec("ROLLBACK");throw error;}
    });
    tail=job.then(()=>undefined,()=>undefined);
    return job;
  }};
}

async function payload(request:Request) {
  if(!request.body || !request.headers.get("content-type")?.startsWith("application/json")) rejectManagement("MANAGEMENT_JSON_REQUIRED");
  const reader=request.body.getReader();
  const chunks:Uint8Array[]=[];
  let total=0;
  for (;;) {
    const item=await reader.read();
    if (item.done) break;
    if ((total+=item.value.byteLength)>8*1024*1024) {await reader.cancel();rejectManagement("MANAGEMENT_REQUEST_TOO_LARGE");}
    chunks.push(item.value);
  }
  const data=JSON.parse(new TextDecoder().decode(Buffer.concat(chunks)));
  if(!data || typeof data!=="object" || Array.isArray(data)) rejectManagement("MANAGEMENT_JSON_REQUIRED");
  return data;
}

export class ManagementPlane {
  readonly mode:"distributed"|"ha"|"local";
  private pending?:ReturnType<ManagementPlane["initialize"]>;
  private gitTimer?:ReturnType<typeof setInterval>;
  private fetching?:Promise<void>;
  private stopped=false;
  private closing?:Promise<void>;
  constructor(private options:Configuration) {
    const mode=options.env.MAO_DEPLOYMENT_MODE??"local";
    if(mode!=="distributed" && mode!=="ha" && mode!=="local") rejectManagement("MANAGEMENT_MODE_INVALID");
    this.mode=mode;
    if(mode!=="local" && !managementTLS(options.env) && options.env.MAO_TRUST_TLS_PROXY!=="1")
      rejectManagement("MANAGEMENT_TLS_REQUIRED");
    if(mode!=="local" && !process.env.MAO_AUTH_TOKEN?.trim() && !process.env.MAO_AUTH_SCOPES_JSON?.trim())
      rejectManagement("MANAGEMENT_ADMIN_AUTH_REQUIRED");
  }
  private async initialize() {
    const {database,env,root,blob,secret,notify}=this.options;
    const db=await database();
    try {
      if(this.mode==="ha" && (db.dialect==="sqlite"||blob.kind==="local"||secret.kind==="local"))
        rejectManagement("MANAGEMENT_HA_PROVIDERS_REQUIRED");
      const ledger=this.options.ledger?.()??new CommandLedger(db,this.mode==="ha"?sqlWriterIdentity:undefined);
      if(db.dialect!=="sqlite" && !(await ledger.status()).writer)rejectManagement("MANAGEMENT_FENCED");
      const resources=new ResourceManager(ledger,blob,{businessCatalog:this.options.ledger?"provider":"local",notify,prioritize:(...args)=>plane.prioritize(...args)});
      const plane:ExecutionPlane=new ExecutionPlane({db,blob,root,commands:ledger,mode:this.mode,hostId:env.MAO_EXECUTION_HOST_ID,
        localCapacity:await configuredCapacity(env.MAO_NODE_CAPABILITIES),localResources:env.MAO_NODE_RESOURCES,
        recordReceipt:recordExecutionHistory,recordProgress:recordExecutionHistory,authorityEpoch:tx=>ledger.authority(tx),
        onMachineHostFailure:this.options.onMachineHostFailure,
        onConflict:async(target,ids,tx)=>{
          const item=await resources.contention(target,ids,tx);
          if(item.inboxId)return ()=>notify(item.inboxId!);
        }});
      await resources.open();
      await ledger.recoverEffects();
      let gateway:Promise<import("./git-gateway").GitGateway>|undefined;
      const git=()=>gateway??=import("./git-gateway").then(module=>module.createGitGateway(db,blob,secret,root,ledger,resources,undefined,plane))
        .catch(error=>{gateway=undefined;throw error;});
      const syncGit=async()=>{
        if(!gateway && db.dialect==="sqlite" && !await db.query("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='management_git_repositories'").get())return;
        await (await git()).syncDue();
      };
      await plane.start();
      if(!this.stopped) this.gitTimer=setInterval(()=>{
        this.fetching??=syncGit().catch(()=>undefined).finally(()=>{this.fetching=undefined;});
      },60_000);
      return {db,ledger,resources,plane,git};
    } catch (error) {if(this.options.ownsDatabase) await db.close();throw error;}
  }
  start() {
    if(this.stopped) rejectManagement("MANAGEMENT_CLOSED");
    return this.pending??=this.initialize().catch(error=>{this.pending=undefined;throw error;});
  }
  close() {
    this.stopped=true;
    return this.closing??=(async()=>{
      const value=await this.pending?.catch(()=>undefined);
      if(!value) return;
      clearInterval(this.gitTimer);
      await Promise.all([value.plane.close(),this.fetching]);
      if(this.options.ownsDatabase) await value.db.close();
    })();
  }
  async execution(){return (await this.start()).plane;}
  async smartGit(request:Request) {
    if (!new URL(request.url).pathname.startsWith("/git/")) return notFound();
    const {git}=await this.start();
    return await (await git()).handle(request,false)??notFound();
  }
  async node(request:Request,transferAuthorized?:()=>void) {
    if(this.mode==="local") return notFound();
    return (await this.execution()).node(request,transferAuthorized);
  }
  async upgrade(request:Request,server:UpgradeServer) {
    if(this.mode==="local") return notFound();
    return (await this.execution()).upgrade(request,server);
  }
  async admin(request:Request,allowed:boolean) {
    if(!allowed || request.headers.has("x-mao-host") || /^Node /i.test(request.headers.get("authorization")??""))return json({code:"FORBIDDEN_ROLE"},403);
    try {
      const {resources,db,ledger,plane,git}=await this.start();
      if(new URL(request.url).pathname.startsWith("/api/v1/git/"))return await (await git()).handle(request,true)??notFound();
      const nodeResponse=await plane.admin(request);
      if(nodeResponse)return nodeResponse;
      const url=new URL(request.url);
      const [,group,raw,action]=/^\/api\/v1\/([a-z-]+)(?:\/([^/]+))?(?:\/([^/]+))?$/.exec(url.pathname)??[];
      const id=raw?requiredId(decodeURIComponent(raw)):undefined;
      if(request.method==="GET"&&!action) {
        if(group==="recovery"&&!id)return json({items:await pendingUnitRecovery(db)});
        if(group==="releases"&&!id) {
          const businessId=requiredId(url.searchParams.get("businessId"));
          const rows=await db.query("SELECT * FROM management_releases WHERE business_id=? ORDER BY created_at DESC,run_id LIMIT 500").all(businessId);
          const production=this.options.releaseStore?await productionReleases(await this.options.releaseStore(),businessId):{};
          return json({...production,releases:rows.map(row=>({...row,manifest:JSON.parse(row.manifest)}))});
        }
        if(group==="resources"&&!id)return json({resources:await resources.resources()});
        if(group==="conflicts"&&!id)return json({conflicts:await resources.conflicts()});
        if(group==="effects"&&!id) {
          await ledger.recoverEffects();
          const pending=url.searchParams.get("state")==="uncertain";
          const effects=pending?await db.query("SELECT * FROM management_effects WHERE state='uncertain' ORDER BY updated_at,effect_id").all()
            :await db.query("SELECT * FROM management_effects ORDER BY updated_at DESC LIMIT 500").all();
          return json({effects});
        }
        if(group==="lineage"&&!id)return json(await traceLineage(db,url.searchParams));
        if(group==="revisions"&&!id)return json({revisions:await resources.history(requiredId(url.searchParams.get("resourceId")))});
        if(group==="revisions"&&id) {
          const paths=url.searchParams.getAll("path");
          if(!paths.length)return json({files:await resources.index(id)});
          const files=await resources.files(id,paths);
          return json({files:Object.fromEntries([...files].map(([name,data])=>{
            try {return [name,new TextDecoder("utf-8",{fatal:true,ignoreBOM:true}).decode(data)];}
            catch {return [name,{base64:Buffer.from(data).toString("base64")}];}
          }))});
        }
      }
      if(request.method==="POST") {
        const data=await payload(request);
        if(group==="releases"&&id&&(action==="publish"||action==="rollback")&&this.options.releaseStore) {
          const store=await this.options.releaseStore();
          try {
            const result=await promoteProductionRelease(store,id,action,data,ledger);
            if(result.error)return json({code:result.error,shadow:result.shadow},409);
            return json(result);
          } catch(error) {
            if(action==="publish"&&error instanceof FactoryError&&["GRAPH_RELEASE_STALE","PRODUCTION_RESOURCES_MOVED"].includes(error.code)) {
              const conflict=await reviewFrozenDraft(store,resources,data.businessId,id);
              if(conflict)return json({code:error.code,...conflict},409);
            }
            throw error;
          }
        }
        if(group==="recovery"&&id&&(action==="claim"||action==="resolve"))
          return json(await resolveUnitRecovery(ledger,this.options.blob,id,action,data));
        if(group==="workspaces"&&!id)return json(await resources.checkout(data));
        if(group==="revisions"&&!id)return json(await resources.write(data));
        if(group==="conflicts"&&id&&action==="claim")return json(await resources.claim(id,data.requestId));
        if(group==="conflicts"&&id&&action==="decide")return json(await resources.decide(id,data));
        if(group==="effects"&&id&&action==="reconcile") {
          const receipt=await reviewEffect(ledger,this.options.blob,id,data);
          return json({...receipt.result,replay:receipt.replay});
        }
      }
      return notFound();
    } catch (error) {
      if(error instanceof FactoryError) return json({code:error.code},error.code==="MANAGEMENT_NOT_FOUND"?404:409);
      if(error instanceof SyntaxError || error instanceof URIError)return json({code:"MANAGEMENT_JSON_INVALID"},400);
      return json({code:"MANAGEMENT_UNAVAILABLE"},503);
    }
  }
}
