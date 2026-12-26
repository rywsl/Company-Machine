import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {type Obj,type Provider,type Source,Fault,address,check,http,lines,obj,own,parse,textBody,timed,type Resource,type Prompt,type InvocationContext} from "./common";

export const LEGACY="2025-11-25", MODERN="2026-07-28";
const clientInfo={name:"mao-mcp2cli",version:"0.1"};
const mcpMeta=(v:string)=>({ "io.modelcontextprotocol/protocolVersion":v,"io.modelcontextprotocol/clientInfo":clientInfo,"io.modelcontextprotocol/clientCapabilities":{} });
export async function mcp(s:Source):Promise<Provider>{
  const v=s.version??LEGACY;
  const home=s.argv?mkdtempSync(join(tmpdir(),"mao-inside-")):undefined;
  let child:ReturnType<typeof Bun.spawn>|undefined;
  if(home && s.argv) {
    try {
      child=Bun.spawn(s.argv,{cwd:home,stdin:"pipe",stdout:"pipe",stderr:"ignore",env:{
        HOME:home,USERPROFILE:home,TEMP:home,TMP:home,TMPDIR:home,
        ...(process.env.SystemRoot?{SystemRoot:process.env.SystemRoot}:{}),
        ...(process.env.PATH?{PATH:process.env.PATH}:{}),
      },...(process.platform === "win32" ? {windowsHide:true} : {})});
    } catch(error) { rmSync(home,{recursive:true,force:true}); throw error; }
  }
  const io=child?lines(child.stdout):undefined;
  let serial=0,session:string|undefined,stale=false;
  let supportsResources=false,supportsPrompts=false;
  const close=async()=>{
    if(child){
      try { child.stdin!.end(); } catch { /* The provider may already have closed stdin. Exit is checked below. */ }
      try{await timed(child.exited,500)}catch{child.kill();await timed(child.exited,1500).catch(()=>{})}
      if(home && child.exitCode!==null) rmSync(home,{recursive:true,force:true,maxRetries:3});
    } else if(session){
      try{
        const r=await http(s,address(s.url!),"DELETE",undefined,{"mcp-session-id":session,"mcp-protocol-version":v});
        await r.body?.cancel();
      } catch { /* An offline MCP server releases the session on its own expiry timer. */ }
    }
  };
  function result(msg:Obj,id:number){
    check(msg?.jsonrpc==="2.0"&&msg.id===id,"BAD_RPC_RESPONSE");
    check(!msg.error&&obj(msg.result),"MCP_RPC_ERROR");
    if(v===MODERN)check(msg.result.resultType==="complete","MCP_UNSUPPORTED_RESULT");
    return msg.result;
  }
  async function rpc(method:string,params:Obj={},notify=false):Promise<Obj>{
    check(!stale,"STALE_REVISION");
    const id=++serial;
    const message={jsonrpc:"2.0",...(notify?{}:{id}),method,params:v===MODERN?
      {...params,_meta:{...(obj(params._meta)?params._meta:{}),...mcpMeta(v)}}:params};
    if(child&&io){
      child.stdin!.write(JSON.stringify(message)+"\n");await child.stdin!.flush();
      if(notify)return {};
      for(let n=0;n<128;n++){
        const next=await io.next();check(!next.done,"MCP_EOF");
        if(!next.value.trim())continue;
        const reply=parse(next.value);
        if(["notifications/tools/list_changed","notifications/resources/list_changed","notifications/prompts/list_changed"].includes(reply.method)){stale=true;throw new Fault("STALE_REVISION")}
        if(reply.method&&!own(reply,"id"))continue;
        check(!reply.method,"MCP_REVERSE_UNSUPPORTED");return result(reply,id);
      }
      throw new Fault("MCP_MESSAGE_LIMIT");
    }
    const extra:Record<string,string>={accept:"application/json, text/event-stream"};
    if(v===MODERN||method!=="initialize")extra["mcp-protocol-version"]=v;
    if(session)extra["mcp-session-id"]=session;
    if(v===MODERN){extra["mcp-method"]=method;if(method==="tools/call")extra["mcp-name"]=params.name}
    const r=await http(s,address(s.url!),"POST",message,extra);
    if(method==="initialize")session=r.headers.get("mcp-session-id")??undefined;
    if(notify){
      if(r.body&&r.headers.get("content-type")?.includes("text/event-stream")) {
        for await(const line of lines(r.body)) {
          if(!line.startsWith("data:")) continue;
          const message=parse(line.slice(5).trimStart());
          if(["notifications/tools/list_changed","notifications/resources/list_changed","notifications/prompts/list_changed"].includes(message.method)) {
            stale=true; throw new Fault("STALE_REVISION");
          }
        }
      } else await r.body?.cancel();
      return {};
    }
    if(r.body&&r.headers.get("content-type")?.includes("text/event-stream")){
      const data:string[]=[];let total=0;
      for await(const line of lines(r.body)){
        total+=line.length;check(total<=2_097_152,"SIZE_LIMIT");
        if(line.startsWith("data:"))data.push(line.slice(5).trimStart());
        if(line===""&&data.length){
          const reply=parse(data.splice(0).join("\n"));
          if(["notifications/tools/list_changed","notifications/resources/list_changed","notifications/prompts/list_changed"].includes(reply.method)){stale=true;throw new Fault("STALE_REVISION")}
        if(reply.method&&!own(reply,"id"))continue;
          return result(reply,id);
        }
      }
      throw new Fault("MCP_EOF");
    }
    return result(parse(await textBody(r)),id);
  }
  try{
    if(v===MODERN){
      const info=await timed(rpc("server/discover"));
      check(info.supportedVersions?.includes(v)&&obj(info.capabilities?.tools),"MCP_INCOMPATIBLE");
      supportsResources=obj(info.capabilities?.resources);
      supportsPrompts=obj(info.capabilities?.prompts);
    }else{
      const info=await timed(rpc("initialize",{protocolVersion:v,capabilities:{},clientInfo}));
      check(info.protocolVersion===v&&obj(info.capabilities?.tools),"MCP_INCOMPATIBLE");
      supportsResources=obj(info.capabilities?.resources);
      supportsPrompts=obj(info.capabilities?.prompts);
      await timed(rpc("notifications/initialized",{},true));
    }
    const actions:Provider["actions"]=[], seen=new Set<string>();
    let cursor:string|undefined;
    do{
      const page:Obj=await timed(rpc("tools/list",cursor?{cursor}:{}));
      check(Array.isArray(page.tools),"MCP_BAD_TOOLS");
      for(const tool of page.tools){
        const name=tool.name;
        if(!own(s.allow,name))continue;
        check(obj(tool.inputSchema)&&tool.inputSchema.type==="object","MCP_BAD_TOOLS");
        check(tool.annotations?.readOnlyHint!==false||s.allow[name].effect==="write","EFFECT_MISMATCH");
        actions.push({name,description:String(tool.description??""),input:tool.inputSchema,binding:{version:v,outputSchema:tool.outputSchema,...(s.application && {readOnly:tool.annotations?.readOnlyHint===true})},
          async invoke(args,id,context?:InvocationContext){
            const reply=await timed(rpc("tools/call",{name,arguments:args,
              _meta:{...(id ? {"mao/apply":true,"mao/requestId":id} : {}),
                ...(context?.revision && {"mao/revision":context.revision}),
                ...(context?.sourceGeneration && {"mao/sourceGeneration":context.sourceGeneration})}})).catch(error=>{stale=true;throw error});
            check(!reply.isError&&Array.isArray(reply.content),"MCP_TOOL_ERROR");
            return reply;
          }});
      }
      cursor=page.nextCursor;
      if(cursor!=null){
        check(typeof cursor==="string"&&cursor.length>0&&!seen.has(cursor)&&seen.size<31,"MCP_CURSOR");
        seen.add(cursor);
      }
    }while(cursor);
    const page = async (method:string,key:string) => {
      const rows:Obj[]=[]; const seenPages=new Set<string>(); let cursor:string|undefined;
      do {
        const result:Obj=await timed(rpc(method,cursor?{cursor}:{}));
        check(Array.isArray(result[key]),"MCP_BAD_"+key.toUpperCase());
        rows.push(...result[key]); cursor=result.nextCursor;
        if(cursor!=null){
          check(typeof cursor==="string"&&cursor.length>0&&!seenPages.has(cursor)&&seenPages.size<31,"MCP_CURSOR");
          seenPages.add(cursor);
        }
      } while(cursor);
      return rows;
    };
    const resources:Resource[] = supportsResources ? await page("resources/list","resources") as Resource[] : [];
    const prompts:Prompt[] = supportsPrompts ? await page("prompts/list","prompts") as Prompt[] : [];
    const readResource = supportsResources ? async(uri:string) => rpc("resources/read",{uri}) : undefined;
    const getPrompt = supportsPrompts ? async(name:string,args:Obj) => rpc("prompts/get",{name,arguments:args}) : undefined;
    const subscribeResource = supportsResources ? async(uri:string) => rpc("resources/subscribe",{uri},true) : undefined;
    const unsubscribeResource = supportsResources ? async(uri:string) => rpc("resources/unsubscribe",{uri},true) : undefined;
    return {actions,resources,prompts,readResource,getPrompt,subscribeResource,unsubscribeResource,close};
  }catch(error){await close();throw error}
}
