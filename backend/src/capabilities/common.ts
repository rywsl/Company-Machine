// Shared protocol descriptors. Only the host may construct a Source.
import {isAbsolute} from "node:path";
export type Obj = Record<string,any>;
export type Grant = {effect:"read"|"write"; surface:"native"|"cli"; fields?:string[]};
export type Surface = Grant["surface"];
export type SurfaceRoute = Surface | {surface:Surface;allow:string[]};
export type Source = {
  id:string; machine:string; protocol:"mcp"|"openapi"|"graphql";
  /** Resource and prompt surfaces are independently granted from tools. This
   * permits a trusted MCP source with no actions at all. */
  surfaces?:{resources?:SurfaceRoute;prompts?:SurfaceRoute};
  application?:{mode:"custom";template:"crossdesk_app_mcp";recipeRef:string;revision:string};
  url?:string; spec?:string|Obj; argv?:string[]; authorization?:()=>Promise<string>;
  version?:"2025-11-25"|"2026-07-28"; allow:Record<string,Grant>;
};
export type Action = {
  name:string; description:string; input:Obj; binding?:unknown;
  effectId?:(params:Obj)=>string;
  reconcile?:(params:Obj)=>Promise<unknown>;
  invoke:(params:Obj,requestId?:string,context?:InvocationContext)=>Promise<unknown>
};
export type InvocationContext = { revision?: string; sourceGeneration?: string; requestId?: string };
export type Resource = {uri:string;name?:string;description?:string;mimeType?:string;[key:string]:unknown};
export type Prompt = {name:string;description?:string;arguments?:unknown[];[key:string]:unknown};
export type Provider = {
  actions:Action[];
  resources?:Resource[];
  prompts?:Prompt[];
  readResource?:(uri:string)=>Promise<Obj>;
  getPrompt?:(name:string,args:Obj)=>Promise<Obj>;
  subscribeResource?:(uri:string)=>Promise<unknown>;
  unsubscribeResource?:(uri:string)=>Promise<unknown>;
  close?:()=>Promise<void>;
};
export class Fault extends Error {
  constructor(readonly code:string,readonly detail?:string,readonly effect?:"unknown"){
    super(code);
  }
}
export function check(test:unknown,code:string,detail?:string): asserts test {
  if (!test) throw new Fault(code,detail);
}
export function failure(e:unknown) {
  const f=e instanceof Fault?e:new Fault("PROVIDER_FAILED");
  return {ok:false,error:{code:f.code,detail:f.detail,effect:f.effect}};
}
export const obj=(x:any):x is Obj=>!!x&&typeof x==="object"&&!Array.isArray(x);
export const own=(o:Obj,k:string)=>Object.prototype.hasOwnProperty.call(o,k);
export const MAX=2*1024*1024;
export const safeName=(x:unknown)=>typeof x==="string"&&/^[A-Za-z0-9][A-Za-z0-9_.-]{0,100}$/.test(x);
export function surfaceRoute(x:unknown):x is SurfaceRoute {
  if(x==="native"||x==="cli")return true;
  if(!obj(x)||!((x as Obj).surface==="native"||(x as Obj).surface==="cli")||!Array.isArray((x as Obj).allow)
    ||(x as Obj).allow.length<1||(x as Obj).allow.length>256)return false;
  return (x as Obj).allow.every((item:unknown)=>typeof item==="string"&&item.length>0&&item.length<=512&&!/[\r\n]/.test(item));
}
export const routeSurface=(x:SurfaceRoute):Surface=>typeof x==="string"?x:x.surface;
export const routeAllow=(x:SurfaceRoute):string[]|undefined=>typeof x==="string"?undefined:x.allow;
export function parse(raw:string):any{
  check(Buffer.byteLength(raw)<=MAX,"SIZE_LIMIT");
  try{return JSON.parse(raw)}catch{throw new Fault("BAD_JSON")}
}
export function address(url:string){
  let u:URL;
  try{u=new URL(url)}catch{throw new Fault("BAD_ENDPOINT")}
  check(!u.username&&!u.password&&!u.hash&&!u.search&&(u.protocol==="https:"||
    (u.protocol==="http:"&&["127.0.0.1","[::1]","localhost"].includes(u.hostname))),"BAD_ENDPOINT");
  return u;
}
export function validateSources(list:Source[]){
  check(Array.isArray(list)&&list.length>0&&list.length<=32,"BAD_MANIFEST");
  const ids=new Set<string>();
  for(const s of list){
    check(obj(s)&&typeof s.id==="string"&&/^[a-z][a-z0-9_-]{0,20}$/.test(s.id)&&!ids.has(s.id)&&safeName(s.machine),"BAD_SOURCE");
    ids.add(s.id);
    check(!["mao","mcu","crossdesk","operator","browser","machine","desktop","a2a","tool"].includes(s.id),"SYSTEM_NAMESPACE");
    check(["mcp","openapi","graphql"].includes(s.protocol)&&obj(s.allow),"BAD_SOURCE");
    if (s.surfaces !== undefined) {
      check(s.protocol === "mcp" && obj(s.surfaces),"BAD_SOURCE");
      check(s.surfaces.resources === undefined || surfaceRoute(s.surfaces.resources),"BAD_SURFACE");
      check(s.surfaces.prompts === undefined || surfaceRoute(s.surfaces.prompts),"BAD_SURFACE");
      if (obj(s.surfaces.prompts) && Array.isArray(s.surfaces.prompts.allow))
        check(s.surfaces.prompts.allow.every(safeName),"BAD_SURFACE");
    }
    for(const [name,g] of Object.entries(s.allow)){
      check(safeName(name)&&obj(g)&&["read","write"].includes(g.effect)&&["native","cli"].includes(g.surface),"BAD_GRANT");
    }
    if(s.application!==undefined) check(s.protocol==="mcp" && obj(s.application) && s.application.mode==="custom" &&
      s.application.template==="crossdesk_app_mcp" && safeName(s.application.recipeRef) &&
      /^sha256:[0-9a-f]{64}$/.test(s.application.revision) && Object.keys(s.application).length===4,"BAD_APPLICATION_BINDING");
    if(s.argv) check(s.protocol==="mcp"&&!s.url&&!s.authorization&&Array.isArray(s.argv)&&s.argv.length>0&&s.argv.every(v=>typeof v==="string")&&isAbsolute(s.argv[0]),"BAD_STDIO");
    else if (s.url !== undefined) address(s.url);
    else check(s.application?.template === "crossdesk_app_mcp", "BAD_ENDPOINT");
    if(s.authorization) check(typeof s.authorization==="function","BAD_AUTH_REF");
    if(s.version) check(["2025-11-25","2026-07-28"].includes(s.version),"BAD_MCP_VERSION");
    check(Object.keys(s.allow).length>0 || s.surfaces?.resources !== undefined || s.surfaces?.prompts !== undefined,"EMPTY_SOURCE");
  }
}
export async function timed<T>(p:Promise<T>,ms=8000):Promise<T>{
  let id:ReturnType<typeof setTimeout>|undefined;
  try{return await Promise.race([p,new Promise<never>((_,reject)=>{id=setTimeout(()=>reject(new Fault("TIMEOUT")),ms)})])}
  finally{if(id)clearTimeout(id)}
}
async function* readStream(stream:ReadableStream<Uint8Array>){
  const reader=stream.getReader();
  try{
    while(true){
      const next=await reader.read();
      if(next.done)return;
      yield next.value;
    }
  }finally{await reader.cancel().catch(()=>{});reader.releaseLock()}
}
export async function* lines(stream:ReadableStream<Uint8Array>){
  let pending=""; const decoder=new TextDecoder();
  for await(const bytes of readStream(stream)){
    pending+=decoder.decode(bytes,{stream:true});
    for(let i;(i=pending.indexOf("\n"))>=0;){
      const line=pending.slice(0,i).replace(/\r$/,"");pending=pending.slice(i+1);
      check(Buffer.byteLength(line)<=MAX,"SIZE_LIMIT"); yield line;
    }
    check(Buffer.byteLength(pending)<=MAX,"SIZE_LIMIT");
  }
  pending+=decoder.decode(); if(pending.trim()) yield pending;
}
export async function textBody(r:Response){
  if(!r.body)return "";
  const parts:Uint8Array[]=[];let size=0;
  for await(const part of readStream(r.body)){size+=part.byteLength;check(size<=MAX,"SIZE_LIMIT");parts.push(part)}
  return Buffer.concat(parts).toString("utf8");
}
export async function http(s:Source,url:URL,method:string,payload?:unknown,extra:Record<string,string>={}){
  check(address(s.url!).origin===url.origin,"WRONG_ORIGIN");
  const headers:Record<string,string>={accept:"application/json",...extra};
  if(s.authorization){
    const token=await s.authorization();check(!!token,"AUTH_UNAVAILABLE");
    headers.authorization="Bearer "+token;
  }
  if(payload!==undefined)headers["content-type"]="application/json";
  let r:Response;
  try{r=await fetch(url,{method,headers,body:payload===undefined?undefined:JSON.stringify(payload),
    redirect:"manual",signal:AbortSignal.timeout(8000)})}
  catch{throw new Fault("TRANSPORT_ERROR")}
  if(!r.ok){await r.body?.cancel();throw new Fault("HTTP_ERROR",String(r.status))}
  return r;
}
export function schema(props:Obj={},required:string[]=[]){
  return {type:"object",properties:props,required,additionalProperties:false};
}
export function validate(x:unknown,shape:Obj,depth=0):void{
  check(depth<12&&obj(shape),"SCHEMA_LIMIT");
  check(!["$ref","oneOf","allOf","anyOf","not"].some(k=>own(shape,k)),"UNSUPPORTED_SCHEMA");
  if(x===null&&shape.nullable===true)return;
  if(shape.enum) check(Array.isArray(shape.enum)&&shape.enum.includes(x),"BAD_ENUM");
  switch(shape.type){
    case "object":{
      check(obj(x),"EXPECTED_OBJECT");
      const props=shape.properties??{};
      for(const k of shape.required??[])check(own(x,k),"MISSING_ARGUMENT",safeName(k)?k:undefined);
      for(const [k,v] of Object.entries(x)){
        check(own(props,k),"UNKNOWN_ARGUMENT",safeName(k)?k:undefined);
        validate(v,props[k],depth+1);
      }
      break;
    }
    case "array":check(Array.isArray(x)&&x.length<=1000,"EXPECTED_ARRAY");for(const v of x)validate(v,shape.items,depth+1);break;
    case "integer": check(Number.isSafeInteger(x),"EXPECTED_INTEGER");break;
    case "number": check(typeof x==="number"&&Number.isFinite(x),"EXPECTED_NUMBER");break;
    case "boolean": check(typeof x==="boolean","EXPECTED_BOOLEAN");break;
    case "string": check(typeof x==="string","EXPECTED_STRING");break;
    default:throw new Fault("UNSUPPORTED_SCHEMA");
  }
  if(typeof x==="number")check(!(x<shape.minimum||x>shape.maximum),"OUT_OF_RANGE");
  if(typeof x==="string")check(!(x.length<shape.minLength||x.length>shape.maxLength),"BAD_LENGTH");
}
