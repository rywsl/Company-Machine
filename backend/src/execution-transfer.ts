import { mkdir, open, rename, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import type { BlobProvider } from "./providers";
import { digestBytes, digestFile, randomUuid } from "./legacy/foundation";
import { digest, requireExecution } from "./execution-model";

export const executionChunkSize=8*1024*1024;
export type TransferPlan={digest:string;size:number;chunks:string[]};
const contentPath=(root:string,value:string)=>join(root,digest(value).slice(7));
const intact=async(path:string,id:string,size:number)=>{
  const details=await stat(path).catch(()=>undefined);
  return !!details?.isFile()&&details.size===size&&await digestFile(path)===id;
};

async function publish(path:string,expected:string,size:number,write:(temp:string)=>Promise<void>) {
  const temp=path+"."+randomUuid()+".part";
  try {
    await write(temp);
    requireExecution(await intact(temp,expected,size),"TRANSFER_CORRUPT","文件大小或摘要不匹配");
    try { await rename(temp,path); }
    catch (error) {
      if (!await intact(path,expected,size)) throw error;
    }
  } finally { await rm(temp,{force:true}); }
}

async function block(file:string,index:number,size:number) {
  requireExecution(Number.isSafeInteger(index)&&index>=0&&index*executionChunkSize<size);
  const start=index*executionChunkSize;
  return new Uint8Array(await Bun.file(file).slice(start,Math.min(start+executionChunkSize,size)).arrayBuffer());
}

/** The authorization check belongs to the request, never to this shared byte cache. */
export class ExecutionObjects {
  private plans=new Map<string,Promise<{file:string;plan:TransferPlan}>>();
  constructor(private blob:BlobProvider,private root:string) {}
  private async build(id:string) {
    const meta=await this.blob.head(id);
    requireExecution(meta&&meta.digest===id&&Number.isSafeInteger(meta.size)&&meta.size>=0,"TRANSFER_MISSING","输入不可用");
    let file:string;
    if (this.blob.kind==="local") file=this.blob.blobPath(id);
    else {
      await mkdir(this.root,{recursive:true,mode:0o700});
      file=contentPath(this.root,id);
      if (!await intact(file,id,meta.size)) await publish(file,id,meta.size,path=>this.blob.getFile(id,path));
    }
    const chunks:string[]=[];
    for (let i=0;i*executionChunkSize<meta.size;i++) chunks.push(digestBytes(await block(file,i,meta.size)));
    return {file,plan:{digest:id,size:meta.size,chunks}};
  }
  async fetch(id:string,index?:number,range?:string|null) {
    digest(id);
    if (!this.plans.has(id)) {
      if (this.plans.size>=128) this.plans.delete(this.plans.keys().next().value!);
      this.plans.set(id,this.build(id).catch(error=>{this.plans.delete(id);throw error;}));
    }
    const {file,plan}=await this.plans.get(id)!;
    if (index===undefined) return Response.json(plan,{headers:{"cache-control":"no-store"}});
    const bytes=await block(file,index,plan.size);
    requireExecution(digestBytes(bytes)===plan.chunks[index],"TRANSFER_CORRUPT","输入分块校验失败");
    const headers:Record<string,string>={"content-type":"application/octet-stream","cache-control":"no-store",
      "x-mao-chunk-sha256":plan.chunks[index],"accept-ranges":"bytes"};
    if (!range) return new Response(bytes,{headers});
    const match=/^bytes=(\d+)-(\d*)$/.exec(range);
    const start=Number(match?.[1]),end=match?.[2]?Number(match[2]):bytes.length-1;
    if (!match||start>end||end>=bytes.length) return new Response(null,{status:416,headers:{"content-range":"bytes */"+bytes.length}});
    headers["content-range"]="bytes "+start+"-"+end+"/"+bytes.length;
    return new Response(bytes.slice(start,end+1),{headers,status:206});
  }
}

/** Verified blocks survive transport failure. The last rename publishes only the complete object. */
export class ExecutionCache {
  private pending=new Map<string,Promise<string>>();
  private recent=new Set<string>();
  constructor(readonly root:string) {}
  cached() { return [...this.recent]; }
  async obtain(id:string,request:(part?:number)=>Promise<Response>) {
    digest(id);
    const active=this.pending.get(id);
    if (active) return active;
    const work=this.download(id,request).finally(()=>this.pending.delete(id));
    this.pending.set(id,work);
    return work;
  }
  private async download(id:string,request:(part?:number)=>Promise<Response>) {
    const file=contentPath(this.root,id);
    const meta=await request();
    requireExecution(meta.ok,"TRANSFER_DENIED","节点无权获取该输入");
    const plan=await meta.json() as TransferPlan;
    requireExecution(plan?.digest===id&&Number.isSafeInteger(plan.size)&&plan.size>=0&&Array.isArray(plan.chunks)
      &&plan.chunks.length===Math.ceil(plan.size/executionChunkSize)&&plan.chunks.every(value=>digest(value)===value));
    if (!await intact(file,id,plan.size)) {
      await mkdir(this.root,{recursive:true,mode:0o700});
      const parts=file+".blocks";
      await mkdir(parts,{recursive:true,mode:0o700});
      const unique=new Map<string,number>();
      for (const [index,key] of plan.chunks.entries()) if (!unique.has(key)) unique.set(key,index);
      const queue=unique.entries();
      const downloads=await Promise.allSettled(Array.from({length:Math.min(4,unique.size)},async()=>{
        for (const [key,index] of queue) {
          const path=contentPath(parts,key);
          const size=Math.min(executionChunkSize,plan.size-index*executionChunkSize);
          if (await intact(path,key,size)) continue;
          await publish(path,key,size,async temp=>{
            const response=await request(index);
            requireExecution(response.status===200&&response.headers.get("x-mao-chunk-sha256")===key,
              "TRANSFER_CORRUPT","分块响应与清单不符");
            const bytes=await response.arrayBuffer();
            requireExecution(bytes.byteLength===size);
            await Bun.write(temp,bytes);
          });
        }
      }));
      for (const result of downloads) if (result.status==="rejected") throw result.reason;
      await publish(file,id,plan.size,async temp=>{
        const output=await open(temp,"wx",0o600);
        try {
          for (const key of plan.chunks) {
            const bytes=new Uint8Array(await Bun.file(contentPath(parts,key)).arrayBuffer());
            for (let offset=0;offset<bytes.length;) {
              const {bytesWritten}=await output.write(bytes,offset,bytes.length-offset,null);
              requireExecution(bytesWritten>0);
              offset+=bytesWritten;
            }
          }
          await output.sync();
        } finally { await output.close(); }
      });
      await rm(parts,{force:true,recursive:true,maxRetries:3});
    }
    this.recent.delete(id);
    this.recent.add(id);
    if (this.recent.size>256) this.recent.delete(this.recent.values().next().value!);
    return file;
  }
}
