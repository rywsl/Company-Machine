import { mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { existsSync } from "node:fs";
import { digestFile, randomUuid } from "../backend/src/legacy/foundation";
import { compatible, digest, executionProtocol, requireExecution } from "../backend/src/execution-model";

type Release={active:string;previous?:string};
const maximum=64*1024*1024;
const location=(root:string,id:string)=>join(root,"releases",digest(id).slice(7),"node.js");
const pointer=(root:string)=>join(root,"release.json");
async function read(root:string):Promise<Release> {
  const path=pointer(root);
  if(!existsSync(path)) return {active:"builtin"};
  const value=await Bun.file(path).json() as Release;
  requireExecution(value?.active==="builtin"||digest(value?.active));
  return value;
}
async function verified(root:string,id:string) {
  if (id==="builtin") return process.argv[1];
  const path=location(root,id);
  requireExecution(await digestFile(path)===id,"NODE_RELEASE_INVALID","执行节点版本摘要不符");
  return path;
}
export async function activeWorker(root:string) {
  const {active}=await read(root);
  return active==="builtin"?undefined:verified(root,active);
}
async function bytes(source:string) {
  if (source.startsWith("https://")) {
    const url=new URL(source);
    requireExecution(!url.username&&!url.password&&!url.hash);
    const response=await fetch(url,{redirect:"error",signal:AbortSignal.timeout(120_000)});
    requireExecution(response.ok&&response.body&&Number(response.headers.get("content-length")??0)<=maximum);
    const stream=response.body.getReader(),chunks:Uint8Array[]=[];
    let size=0;
    try {
      for (;;) {
        const {value,done}=await stream.read();
        if(done) break;
        size+=value.length;
        requireExecution(size<=maximum);
        chunks.push(value);
      }
    } finally {await stream.cancel();}
    return Buffer.concat(chunks);
  }
  requireExecution(!source.includes("://"));
  const file=Bun.file(source);
  requireExecution(file.size>0&&file.size<=maximum);
  return new Uint8Array(await file.arrayBuffer());
}
async function probe(path:string,root:string,address:string,command:"check"|"probe") {
  const child=Bun.spawn([process.execPath,"--no-install","--no-env-file",path,command,address],{
    cwd:root,env:{MAO_NODE_ROOT:root,MAO_NODE_CAPABILITIES:process.env.MAO_NODE_CAPABILITIES&&resolve(process.env.MAO_NODE_CAPABILITIES),
      MAO_NODE_CACHE_MIB:process.env.MAO_NODE_CACHE_MIB,
      MAO_NODE_TRANSFER_MIB_PER_SECOND:process.env.MAO_NODE_TRANSFER_MIB_PER_SECOND,
      NODE_EXTRA_CA_CERTS:process.env.NODE_EXTRA_CA_CERTS,SystemRoot:process.env.SystemRoot,PATH:process.env.PATH},
    stdin:"ignore",stdout:"pipe",stderr:"ignore",timeout:60_000,
  });
  const receipt=await new Response(child.stdout).text();
  requireExecution(await child.exited===0,"NODE_RELEASE_REJECTED","节点自检失败，请核对版本、连接和主机排空状态");
  const result=JSON.parse(receipt);
  requireExecution(result.protocol===executionProtocol&&compatible(result.version));
  if (command==="probe") requireExecution(result.hostId===(await Bun.file(join(root,"identity.json")).json()).hostId);
  return result;
}

/** Only a locally supplied, independently verified release can become the worker entrypoint. */
export async function changeWorker(root:string,address:string,candidate?:{source:string;id:string}) {
  const current=await read(root);
  const id=candidate?digest(candidate.id):current.previous;
  requireExecution(id&&id!==current.active,"NODE_RELEASE_UNAVAILABLE","没有可切换的执行节点版本");
  const releases=join(root,"releases");
  await mkdir(releases,{recursive:true,mode:0o700});
  if(candidate&&!existsSync(location(root,id))) {
    const stage=await mkdtemp(join(releases,"staging-"));
    try {
      const file=join(stage,"node.js");
      await Bun.write(file,await bytes(candidate.source));
      requireExecution(await digestFile(file)===id,"NODE_RELEASE_INVALID","执行节点版本摘要不符");
      await probe(file,stage,address,"check");
      await rename(stage,join(releases,id.slice(7)));
    } finally {await rm(stage,{recursive:true,force:true,maxRetries:3});}
  }
  const path=await verified(root,id);
  const ready=await probe(path,root,address,"probe");
  const temp=join(root,"release."+randomUuid()+".tmp");
  try {
    await Bun.write(temp,JSON.stringify({previous:current.active,active:id}));
    await rename(temp,pointer(root));
  } finally {await rm(temp,{force:true});}
  return {...ready,active:id,previous:current.active};
}
