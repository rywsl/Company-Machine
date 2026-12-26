import {type Obj,type Provider,type Source,Fault,check,parse,schema,own,obj,http,address,textBody,MAX,type InvocationContext} from "./common";

export async function openapi(s:Source):Promise<Provider>{
  let doc=s.spec;
  if(typeof doc==="string"){
    const f=Bun.file(doc);check(f.size<=MAX,"SIZE_LIMIT");
    const raw=await f.text();
    doc=/\.ya?ml$/i.test(doc)?Bun.YAML.parse(raw) as Obj:parse(raw);
  }
  check(obj(doc)&&/^3\.(0|1)\./.test(doc.openapi)&&obj(doc.paths),"OPENAPI_UNSUPPORTED");
  const root=doc;
  function resolve(v:Obj,level=0):Obj{
    check(obj(v)&&level<12,"OPENAPI_SCHEMA");
    if(v.$ref){
      check(typeof v.$ref==="string"&&v.$ref.startsWith("#/components/")&&Object.keys(v).length===1,"OPENAPI_REFERENCE");
      let ref:any=root;
      for(const part of v.$ref.slice(2).split("/")){
        check(obj(ref)&&own(ref,part),"OPENAPI_REFERENCE");ref=ref[part];
      }
      return resolve(ref,level+1);
    }
    if(v.properties)return {...v,properties:Object.fromEntries(Object.entries(v.properties).map(([k,value])=>[k,resolve(value as Obj,level+1)]))};
    if(v.items)return {...v,items:resolve(v.items,level+1)};
    return v;
  }
  const actions:Provider["actions"]=[];
  for(const [path,base] of Object.entries(root.paths) as [string,Obj][]){
    for(const method of ["get","post","put","patch","delete"]){
      const op=base[method],name=op?.operationId;
      if(!name||!own(s.allow,name)) continue;
      check(/^\/(?!\/)/.test(path)&&!/[?#\\]/.test(path)&&!/(^|\/)\.{1,2}(\/|$)/.test(path),"OPENAPI_PATH");
      check(method==="get"||s.allow[name].effect==="write","EFFECT_MISMATCH");
      const params=new Map<string,Obj>();
      for(const def of [...(base.parameters??[]),...(op.parameters??[])]){
        const p=resolve(def);
        check(["path","query"].includes(p.in)&&/^[A-Za-z0-9_-]+$/.test(p.name)&&p.name!=="body"&&
          (!p.style||p.style===(p.in==="path"?"simple":"form"))&&(!params.has(p.name)||params.get(p.name)?.in===p.in),"OPENAPI_PARAMETER");
        params.set(p.name,p);
      }
      const props:Obj=Object.create(null),required:string[]=[];
      for(const [key,p] of params){
        props[key]=resolve(p.schema);
        check(["string","integer","boolean","number"].includes(props[key].type),"OPENAPI_PARAMETER");
        if(p.in==="path")check(path.includes("{"+key+"}"),"OPENAPI_PATH");
        if(p.in==="path"||p.required)required.push(key);
      }
      for(const m of path.matchAll(/\{([^}]+)\}/g))check(params.get(m[1])?.in==="path","OPENAPI_PATH");
      if(op.requestBody){
        const body=resolve(op.requestBody);
        check(method!=="get"&&body.content?.["application/json"]?.schema,"OPENAPI_BODY");
        props.body=resolve(body.content["application/json"].schema);
        if(body.required)required.push("body");
      }
      actions.push({name,description:String(op.summary??op.description??""),input:schema(props,required),
        binding:{method,path,params:[...params],responses:op.responses},
        async invoke(args,id,context?:InvocationContext){
          let route=path;
          const url=address(s.url!);
          for(const [key,p] of params){
            if(!own(args,key))continue;
            const val=String(args[key]);
            if(p.in==="path"){
              check(val.length>0&&![".",".."].includes(val)&&!/[\/\\]/.test(val),"BAD_PATH_VALUE");
              route=route.replaceAll("{"+key+"}",encodeURIComponent(val));
            }else url.searchParams.set(key,val);
          }
          url.pathname=url.pathname.replace(/\/$/,"")+route;
          const resp=await http(s,url,method.toUpperCase(),args.body,{...(id?{"Idempotency-Key":id}:{}),...(context?.revision?{"Mao-Revision":context.revision}:{}),...(context?.sourceGeneration?{"Mao-Source-Generation":context.sourceGeneration}:{})});
          return resp.status===204?null:parse(await textBody(resp));
        }});
    }
  }
  return {actions};
}

const TYPE="kind name ofType { kind name ofType { kind name ofType { kind name } } }";
const ROOT="fields { name description args { name defaultValue type { "+TYPE+" } } type { "+TYPE+" } }";
const discovery="query MaoCatalog { __schema { queryType { "+ROOT+" } mutationType { "+ROOT+" } } }";
const identifier=(x:string)=>typeof x==="string"&&/^[_A-Za-z][_0-9A-Za-z]*$/.test(x)&&!x.startsWith("__");
const scalar:Record<string,string>={ID:"string",String:"string",Int:"integer",Float:"number",Boolean:"boolean"};
function variable(t:Obj):[string,Obj]{
  check(!!t,"GRAPHQL_TYPE");
  if(t.kind==="NON_NULL"){const [name,shape]=variable(t.ofType);return [name+"!",{...shape,nullable:false}]}
  if(t.kind==="LIST"){const [name,shape]=variable(t.ofType);return ["["+name+"]",{type:"array",items:shape,nullable:true}]}
  check(t.kind==="SCALAR"&&own(scalar,t.name),"GRAPHQL_TYPE");
  return [t.name,{type:scalar[t.name],nullable:true,...(t.name==="Int"?{minimum:-2147483648,maximum:2147483647}:{})}];
}
export async function graphql(s:Source):Promise<Provider>{
  async function post(query:string,variables:Obj,operationName:string,id?:string,context?:InvocationContext){
    const resp=await http(s,address(s.url!),"POST",{query,variables,operationName},{...(id?{"Idempotency-Key":id}:{}),...(context?.revision?{"Mao-Revision":context.revision}:{}),...(context?.sourceGeneration?{"Mao-Source-Generation":context.sourceGeneration}:{})});
    const raw=parse(await textBody(resp));
    if(raw.errors?.length)throw new Fault(raw.data?"GRAPHQL_PARTIAL":"GRAPHQL_ERROR");
    check(obj(raw.data),"GRAPHQL_RESPONSE");return raw.data;
  }
  const info=(await post(discovery,{},"MaoCatalog")).__schema;
  check(info&&Array.isArray(info.queryType?.fields),"GRAPHQL_INTROSPECTION");
  const actions:Provider["actions"]=[];
  for(const [kind,root] of [["query",info.queryType],["mutation",info.mutationType]] as const){
    for(const f of root?.fields??[]){
      const name=f.name;
      if(!own(s.allow,name))continue;
      check(identifier(name),"GRAPHQL_FIELD");
      if(kind==="mutation")check(s.allow[name].effect==="write","EFFECT_MISMATCH");
      const selected=s.allow[name].fields??[];
      let out=f.type;
      while(out?.ofType)out=out.ofType;
      check(Array.isArray(selected)&&selected.every(identifier)&&(out?.kind==="OBJECT"?selected.length>0:
        ["SCALAR","ENUM"].includes(out?.kind)&&selected.length===0),"GRAPHQL_FIELDS");
      const props:Obj=Object.create(null),required:string[]=[],decl:string[]=[],args:string[]=[];
      for(const a of f.args){
        check(identifier(a.name),"GRAPHQL_ARG");
        const [type,rule]=variable(a.type);
        props[a.name]=rule;
        if(type.endsWith("!")&&a.defaultValue==null)required.push(a.name);
        decl.push("$"+a.name+":"+type);args.push(a.name+":$"+a.name);
      }
      const parens=(parts:string[])=>parts.length?"("+parts.join(",")+")":"";
      const query=kind+" MaoOperation"+parens(decl)+" { "+name+parens(args)+(selected.length?" { "+selected.join(" ")+" }":"")+" }";
      actions.push({name,description:String(f.description??""),input:schema(props,required),binding:{query,output:f.type,args:f.args},
        async invoke(input,id,context?:InvocationContext){
          const result=await post(query,input,"MaoOperation",id,context);
          check(own(result,name),"GRAPHQL_RESPONSE");return result[name];
        }});
    }
  }
  return {actions};
}
