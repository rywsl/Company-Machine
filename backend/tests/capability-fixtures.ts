import {join} from "node:path";
import {type Source,type Obj,parse,schema} from "../src/capabilities/common";
const req=schema({id:{type:"string",minLength:1}},["id"]);
export function toolReply(q:Obj){
  if(!("id" in q))return;
  const ok=(result:Obj)=>({id:q.id,jsonrpc:"2.0",result:q.params?._meta?.["io.modelcontextprotocol/protocolVersion"]?
    {resultType:"complete",...result,...(q.method==="tools/call"?{}:{ttlMs:0,cacheScope:"private"}),_meta:{"io.modelcontextprotocol/serverInfo":serverInfo}}:result});
  const serverInfo={name:"inside.design",version:"1"};
  if(q.method==="server/discover")return ok({supportedVersions:["2026-07-28"],serverInfo,capabilities:{tools:{}}});
  if(q.method==="initialize")return ok({protocolVersion:"2025-11-25",serverInfo,capabilities:{tools:{}}});
  if(q.method==="tools/list"){
    if(q.params.cursor==="p2")return ok({tools:[
      {name:"history",description:"查询历史修订",inputSchema:req},
      {name:"admin",description:"未授予的能力",inputSchema:req}
    ]});
    return ok({tools:[{name:"inspect",description:"读取当前设计文档",inputSchema:req}],nextCursor:"p2"});
  }
  if(q.method==="tools/call"){
    const {name,arguments:input}=q.params;
    if(input.id==="fail")return ok({isError:true,content:[{type:"text",text:"test error"}]});
    const data={source:"inside-mcp",operation:name,id:input.id,revision:7,meta:q.params?._meta ?? null};
    return ok({content:[{type:"text",text:JSON.stringify(data)}],structuredContent:data});
  }
  return {id:q.id,jsonrpc:"2.0",error:{code:-32601,message:"Method not found"}};
}

const idParam={in:"path",name:"id",required:true,schema:{type:"string",minLength:1}};
export const spec={openapi:"3.1.0",info:{title:"Demo orders",version:"1"},paths:{
  "/orders/{id}":{parameters:[idParam],get:{operationId:"inspect",summary:"读取指定订单",
    parameters:[{in:"query",name:"limit",schema:{type:"integer",minimum:1,maximum:50}}],responses:{"200":{description:"OK"}}}},
  "/orders/{id}/draft":{post:{operationId:"draft",summary:"创建演示草稿",parameters:[idParam],
    requestBody:{required:true,content:{"application/json":{schema:{$ref:"#/components/schemas/Draft"}}}},responses:{"200":{description:"OK"}}}},
  "/status":{get:{operationId:"status",summary:"读取服务状态",responses:{"200":{description:"OK"}}}},
  "/hidden":{get:{operationId:"hidden",responses:{"200":{description:"OK"}}}}
},components:{schemas:{Draft:schema({title:{type:"string",minLength:1}},["title"])}}};
const idArg={name:"id",defaultValue:null,type:{kind:"NON_NULL",name:null,ofType:{kind:"SCALAR",name:"ID"}}};
const object={kind:"OBJECT",name:"Report"};
export const graphInfo={
  queryType:{fields:[
    {name:"report",description:"读取报表名称与状态",args:[idArg],type:object},
    {name:"count",description:"查询已发布数量",args:[],type:{kind:"SCALAR",name:"Int"}}
  ]},
  mutationType:{fields:[{name:"draft",description:"生成报表草稿",args:[idArg],type:object}]}
};

export function demo(){
  const calls:Obj[]=[];
  const host=Bun.serve({hostname:"127.0.0.1",port:0,async fetch(req){
    const url=new URL(req.url),path=url.pathname;
    const data=req.method==="POST"?parse(await req.text()):null;
    const log={path,method:req.method,search:url.search,data,key:req.headers.get("Idempotency-Key"),revision:req.headers.get("Mao-Revision"),generation:req.headers.get("Mao-Source-Generation")};
    calls.push(log);
    if(path==="/mcp"||path==="/events"){
      if(req.method==="DELETE")return new Response(null,{status:204});
      const reply=toolReply(data);
      if(!reply)return new Response(null,{status:202});
      if(path==="/events")return new Response("event: message\n"+"data: "+JSON.stringify(reply)+"\n\n",{headers:{"content-type":"text/event-stream"}});
      return Response.json(reply,{headers:{"mcp-session-id":"test-1"}});
    }
    if(path==="/status")return Response.json({ready:true});
    if(path.startsWith("/orders/")){
      const id=decodeURIComponent(path.split("/")[2]);
      if(id==="fail")return new Response("test", {status:503});
      if(req.method==="POST")return Response.json({id,draft:data.title});
      return Response.json({id,limit:Number(url.searchParams.get("limit")??10),state:"open"});
    }
    if(path==="/graphql"){
      if(data.operationName==="MaoCatalog")return Response.json({data:{__schema:graphInfo}});
      const id=data.variables?.id;
      if(id==="partial")return Response.json({data:{report:{id}},errors:[{message:"test"}]});
      if(data.query.includes(" count"))return Response.json({data:{count:8}});
      if(data.query.startsWith("mutation "))return Response.json({data:{draft:{id,state:"draft"}}});
      return Response.json({data:{report:{id,state:"ready",title:"演示报表"}}});
    }
    return new Response(null,{status:404});
  }});
  const url="http://127.0.0.1:"+host.port;
  const sources:Source[]=[
    {id:"inside",machine:"design.app",protocol:"mcp",argv:[process.execPath,"--no-env-file",join(import.meta.dir,"capability-fixture-stdio.ts")],
      allow:{inspect:{surface:"native",effect:"read"},history:{surface:"cli",effect:"read"}}},
    {id:"orders",machine:"orders.service",protocol:"openapi",url,spec,allow:{
      inspect:{surface:"cli",effect:"read"},draft:{surface:"cli",effect:"write"},status:{surface:"native",effect:"read"}}},
    {id:"reports",machine:"report.app",protocol:"graphql",url:url+"/graphql",allow:{
      report:{surface:"native",effect:"read",fields:["id","state","title"]},
      count:{surface:"cli",effect:"read"},draft:{surface:"cli",effect:"write",fields:["id","state"]}}}
  ];
  return {sources,calls,url,close:()=>host.stop(true)};
}
