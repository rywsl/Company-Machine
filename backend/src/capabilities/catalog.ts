import {type Action,type Obj,type Provider,type Source,type Grant,type Resource,type Prompt,type SurfaceRoute,type InvocationContext,Fault,check,own,validate,validateSources,routeSurface,routeAllow} from "./common";
import {digestBytes} from "../legacy/foundation";
import {mcp} from "./mcp";
import {openapi,graphql} from "./api";
import { Mcp2CliCatalogBridge, type Mcp2CliPrincipalRole } from "../mcp2cli-ledger";
export type Entry={id:string;source:Source;grant:Grant;action:Action;revision:string};
const digest=(x:unknown)=>digestBytes(new TextEncoder().encode(JSON.stringify(x)));
type Surface=Grant["surface"];
export type Loader=(s:Source)=>Promise<Provider>;
export type CatalogExecutionBoundary = {
  bridge: Mcp2CliCatalogBridge;
  owner: string;
  role?: Mcp2CliPrincipalRole;
  sourceGeneration?: string | ((entry: Entry) => string | undefined);
  /** Reviewed CrossDesk application providers own their finer-grained
   * generation and reconciliation boundary. They opt out here so the
   * applicationProvider bridge can fence the actual host call once. */
  shouldLedger?: (entry: Entry) => boolean;
};
const loaders:Record<Source["protocol"],Loader>={mcp,openapi,graphql};
const routeFor=(source:Source,kind:"resources"|"prompts")=>source.surfaces?.[kind];
const isAllowed=(route:SurfaceRoute|undefined,item:Obj)=>{
  if(!route)return true;
  const allow=routeAllow(route);
  if(!allow)return true;
  return [item.uri,item.name].some(value=>typeof value==="string"&&allow.includes(value));
};

export const loadSource:Loader=s=>loaders[s.protocol](s);

export class Catalog{
  private entries=new Map<string,Entry>();
  private active:{source:Source;provider:Provider}[]=[];
  private opened=false;
  private lifecycle:"closed"|"opening"|"ready"|"reconnecting"|"failed"="closed";
  private handshakeEpoch=0;
  private reconnecting?:Promise<void>;
  constructor(private readonly sources:Source[],private load:Loader=loadSource,
    private readonly execution?: CatalogExecutionBoundary){
    validateSources(sources);
  }
  async open(only?:Surface){
    check(!this.opened && this.active.length===0,"CATALOG_ALREADY_OPEN");
    this.lifecycle="opening";
    try{
      for(const s of this.sources){
        const grants=Object.entries(s.allow).filter(([,g])=>!only||g.surface===only);
        const surfaceResources = s.surfaces?.resources !== undefined && (only === undefined || routeSurface(s.surfaces.resources) === only);
        const surfacePrompts = s.surfaces?.prompts !== undefined && (only === undefined || routeSurface(s.surfaces.prompts) === only);
        if(!grants.length && !surfaceResources && !surfacePrompts)continue;
        const projection={...s,allow:Object.fromEntries(grants)};
        const provider=await this.load(projection);
        if (s.surfaces?.resources !== undefined)
          check(Array.isArray(provider.resources) && typeof provider.readResource === "function", "RESOURCE_SURFACE_UNAVAILABLE");
        if (s.surfaces?.prompts !== undefined)
          check(Array.isArray(provider.prompts) && typeof provider.getPrompt === "function", "PROMPT_SURFACE_UNAVAILABLE");
        this.active.push({source:s,provider});
        for(const a of provider.actions){
          if(!own(projection.allow,a.name))continue;
          const grant=projection.allow[a.name],id=s.id+"."+a.name;
          check(!this.entries.has(id),"DUPLICATE_ACTION",id);
          const revision=digest([id,s.machine,s.protocol,s.url,s.argv,s.surfaces,grant,a.input,a.binding]);
          this.entries.set(id,{id,source:s,grant,action:a,revision});
        }
        for(const [name] of grants)check(this.entries.has(s.id+"."+name),"GRANT_NOT_FOUND",s.id+"."+name);
      }
      this.opened=true;
      this.lifecycle="ready";
      this.handshakeEpoch+=1;
      return this;
    }catch(e){await this.close();this.lifecycle="failed";throw e}
  }
  /** Close stale providers and build a fresh catalog. This only re-discovers
   * capabilities. It never replays a pending write or changes its ledger. */
  async reopen(only?:Surface){
    await this.reconnect(only);
    return this;
  }
  /** Re-establish protocol sessions without replaying an external write.
   * Concurrent callers share one handshake and observe the same result. */
  async reconnect(only?:Surface):Promise<void>{
    if(this.reconnecting)return this.reconnecting;
    this.reconnecting=(async()=>{
      this.lifecycle="reconnecting";
      await this.close();
      try{await this.open(only)}
      catch(error){this.lifecycle="failed";throw error}
    })();
    try{await this.reconnecting}finally{this.reconnecting=undefined}
  }
  connectionStatus(){
    return {state:this.lifecycle,epoch:this.handshakeEpoch,open:this.opened,actions:this.entries.size};
  }
  private lookup(id:string,surface:Surface){
    const e=this.entries.get(id);
    check(e&&e.grant.surface===surface,"ACTION_NOT_AVAILABLE");
    return e;
  }
  private view(e:Entry){
    return {id:e.id,machine:e.source.machine,protocol:e.source.protocol,surface:e.grant.surface,
      effect:e.grant.effect,description:e.action.description.slice(0,500),revision:e.revision};
  }
  list(surface:Surface){
    return [...this.entries.values()].filter(e=>e.grant.surface===surface).map(e=>this.view(e));
  }
  describe(id:string,surface:Surface){
    const e=this.lookup(id,surface);
    return {...this.view(e),inputSchema:e.action.input};
  }
  nativeTools(){
    return this.list("native").map(info=>{
      const schema=this.describe(info.id,"native").inputSchema;
      return {name:info.id,description:info.description,inputSchema:schema,annotations:{readOnlyHint:info.effect==="read"},
        _meta:{"mao/revision":info.revision}};
    });
  }
  resources(surface?:Surface):Resource[] {
    return this.active.flatMap(({source,provider}) => ((surface === undefined
      ? source.surfaces === undefined || source.surfaces?.resources !== undefined
      : source.surfaces?.resources !== undefined && routeSurface(source.surfaces.resources) === surface))
      ? (provider.resources??[]).filter(resource => isAllowed(routeFor(source,"resources"),resource))
        .map(resource => ({...resource,source:source.id})) : []);
  }
  prompts(surface?:Surface):Prompt[] {
    return this.active.flatMap(({source,provider}) => ((surface === undefined
      ? source.surfaces === undefined || source.surfaces?.prompts !== undefined
      : source.surfaces?.prompts !== undefined && routeSurface(source.surfaces.prompts) === surface))
      ? (provider.prompts??[]).filter(prompt => isAllowed(routeFor(source,"prompts"),prompt))
        .map(prompt => ({...prompt,source:source.id})) : []);
  }
  private resourceProvider(uri:string,surface?:Surface) {
    const matches=this.active.filter(({source,provider}) =>
      (surface === undefined
        ? source.surfaces === undefined || source.surfaces?.resources !== undefined
        : source.surfaces?.resources !== undefined && routeSurface(source.surfaces.resources) === surface) &&
      provider.resources?.some(resource => resource.uri===uri && isAllowed(routeFor(source,"resources"),resource)));
    check(matches.length===1,"RESOURCE_NOT_FOUND");
    return matches[0].provider;
  }
  private promptProvider(name:string,surface?:Surface) {
    const matches=this.active.filter(({source,provider}) =>
      (surface === undefined
        ? source.surfaces === undefined || source.surfaces?.prompts !== undefined
        : source.surfaces?.prompts !== undefined && routeSurface(source.surfaces.prompts) === surface) &&
      provider.prompts?.some(prompt => prompt.name===name && isAllowed(routeFor(source,"prompts"),prompt)));
    check(matches.length===1,"PROMPT_NOT_FOUND");
    return matches[0].provider;
  }
  readResource(uri:string,surface?:Surface) {
    const provider=this.resourceProvider(uri,surface);
    check(provider.readResource,"RESOURCE_READ_UNAVAILABLE");
    return provider.readResource(uri);
  }
  getPrompt(name:string,args:Obj={},surface?:Surface) {
    const provider=this.promptProvider(name,surface);
    check(provider.getPrompt,"PROMPT_GET_UNAVAILABLE");
    return provider.getPrompt(name,args);
  }
  subscribeResource(uri:string,surface?:Surface) {
    const provider=this.resourceProvider(uri,surface);
    check(provider.subscribeResource,"RESOURCE_SUBSCRIBE_UNAVAILABLE");
    return provider.subscribeResource(uri);
  }
  unsubscribeResource(uri:string,surface?:Surface) {
    const provider=this.resourceProvider(uri,surface);
    check(provider.unsubscribeResource,"RESOURCE_UNSUBSCRIBE_UNAVAILABLE");
    return provider.unsubscribeResource(uri);
  }
  async invoke(id:string,surface:Surface,args:Obj,revision:string,permit?:string,context?:InvocationContext) {
    const invokeCurrent=async()=>{
      const e=this.lookup(id,surface);
      check(e.revision===revision,"STALE_REVISION");
      validate(args,e.action.input);
      check(e.grant.effect==="read"||!!permit,"WRITE_REQUIRES_APPROVAL");
      const requestId=context?.requestId ?? permit;
      const invoke=()=>e.action.invoke(args,requestId,context);
      if (e.grant.effect !== "write" || !this.execution || this.execution.shouldLedger?.(e) === false)
        return {entry:e,result:await invoke()};
      check(typeof requestId === "string" && requestId.length > 0,"WRITE_REQUEST_INVALID");
      const generation=context?.sourceGeneration ?? (typeof this.execution.sourceGeneration === "function"
        ? this.execution.sourceGeneration(e) : this.execution.sourceGeneration);
      const result=await this.execution.bridge.call({
        requestId, sourceId:e.source.id, machineId:e.source.machine, ...(generation && {sourceGeneration:generation}),
        actionId:e.id, surface, revision, input:args, owner:this.execution.owner, role:this.execution.role,
      }, invoke);
      return {entry:e,result:result.value};
    };
    try{return (await invokeCurrent()).result}
    catch(error){
      const reconnectable=error instanceof Fault && ["STALE_REVISION","TRANSPORT_ERROR","MCP_EOF","MCP_MESSAGE_LIMIT"].includes(error.code);
      if(!reconnectable)throw error;
      const previous=this.entries.get(id);
      const write=previous?.grant.effect==="write";
      await this.reconnect();
      if(write)throw new Fault("RECONNECT_REQUIRED", "write was not replayed");
      return (await invokeCurrent()).result;
    }
  }
  effectId(id:string,surface:Surface,args:Obj,revision:string) {
    const entry=this.lookup(id,surface);
    check(entry.grant.effect==="write" && entry.revision===revision,"STALE_REVISION");
    return entry.action.effectId?.(args);
  }
  recovery(id:string,surface:Surface,args:Obj,revision:string) {
    const entry=this.lookup(id,surface);
    check(entry.grant.effect==="write" && entry.revision===revision,"STALE_REVISION");
    validate(args,entry.action.input);
    const query=entry.action.reconcile;
    return query && (()=>query(args));
  }
  async close(){
    this.opened=false;
    await Promise.allSettled(this.active.splice(0).map(({provider})=>provider.close?.()));this.entries.clear();
    if(this.lifecycle!=="reconnecting"&&this.lifecycle!=="opening")this.lifecycle="closed";
  }
}
