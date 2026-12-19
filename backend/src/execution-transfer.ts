import { mkdir, open, readdir, rename, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import type { BlobProvider } from "./providers";
import { digestBytes, digestFile, randomUuid } from "./legacy/foundation";
import { digest, requireExecution } from "./execution-model";
import type { TransferBudget } from "./execution-bandwidth";

export const executionChunkSize=8*1024*1024;
export type TransferPlan={digest:string;size:number;chunks:string[]};

/** Share the four transfer slots across every active input and snapshot on one node. */
export class ChunkSlots {
  constructor(readonly budget?:TransferBudget) {}
  private free=4;
  private readonly waiting=new Set<()=>void>();
  async run<T>(signal:AbortSignal|undefined,work:()=>Promise<T>):Promise<T> {
    signal?.throwIfAborted();
    if(this.free) this.free--;
    else await new Promise<void>((resolve,reject)=>{
      const resume=()=>{signal?.removeEventListener("abort",cancel);resolve();};
      const cancel=()=>{this.waiting.delete(resume);reject(signal?.reason);};
      this.waiting.add(resume);
      signal?.addEventListener("abort",cancel,{once:true});
    });
    try {
      signal?.throwIfAborted();
      return await work();
    } finally {
      const next=this.waiting.values().next().value;
      if(next) {this.waiting.delete(next);next();}
      else this.free++;
    }
  }
}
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
  // A paced download may request many slices of a block. Reuse only verified
  // bytes, bounded to four blocks across all active range requests.
  private readonly partial=new Map<string,Uint8Array<ArrayBuffer>>();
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
    const key=plan.chunks[index];
    let bytes=range&&this.partial.get(key);
    if(!bytes){
      bytes=await block(file,index,plan.size);
      requireExecution(digestBytes(bytes)===key,"TRANSFER_CORRUPT","输入分块校验失败");
    }
    const headers:Record<string,string>={"content-type":"application/octet-stream","cache-control":"no-store",
      "x-mao-chunk-sha256":plan.chunks[index],"accept-ranges":"bytes"};
    if (!range) return new Response(bytes,{headers});
    const match=/^bytes=(\d+)-(\d*)$/.exec(range);
    const start=Number(match?.[1]),end=match?.[2]?Number(match[2]):bytes.length-1;
    if (!match||start>end||end>=bytes.length) return new Response(null,{status:416,headers:{"content-range":"bytes */"+bytes.length}});
    if(end+1===bytes.length)this.partial.delete(key);
    else if(!this.partial.has(key)) {
      if(this.partial.size>=4)this.partial.delete(this.partial.keys().next().value!);
      this.partial.set(key,bytes);
    }
    headers["content-range"]="bytes "+start+"-"+end+"/"+bytes.length;
    return new Response(bytes.slice(start,end+1),{headers,status:206});
  }
}

// A follower can abandon a shared transfer without cancelling its owner's request.
async function follow(work:Promise<string>,signal?:AbortSignal) {
  if (!signal) return work;
  signal.throwIfAborted();
  let stop!:()=>void;
  const aborted=new Promise<never>((_,reject)=>{stop=()=>reject(signal.reason);});
  signal.addEventListener("abort",stop,{once:true});
  try {return await Promise.race([work,aborted]);}
  finally {signal.removeEventListener("abort",stop);}
}

type RequestBlock=(part?:number,range?:string)=>Promise<Response>;
/** Verified blocks survive transport failure. The last rename publishes only the complete object. */
export class ExecutionCache {
  private pending=new Map<string,Promise<string>>();
  private recent=new Set<string>();
  private readonly pins=new Map<string,number>();
  private eviction=Promise.resolve();
  constructor(readonly root:string,private readonly maxBytes=20*1024**3,readonly slots=new ChunkSlots()) {
    requireExecution(Number.isSafeInteger(maxBytes)&&maxBytes>=0);
  }
  retain(inputs:string[]) {
    const keys=[...new Set(inputs.map(digest))];
    for(const key of keys) this.pins.set(key,(this.pins.get(key)??0)+1);
    return ()=>{
      for(const key of keys) {
        const count=this.pins.get(key)??0;
        if(count>1) this.pins.set(key,count-1);
        else this.pins.delete(key);
      }
      return this.eviction=this.eviction.catch(()=>undefined).then(()=>this.prune());
    };
  }
  private async prune() {
    const entries=await readdir(this.root,{withFileTypes:true}).catch(()=>[]);
    const candidates:Array<{key:string;size:number;rank:number;time:number;path:string}>=[];
    const ranks=new Map([...this.recent].map((id,index)=>[id,index+1]));
    let total=0;
    for(const item of entries) {
      if(!item.isFile()||!/^[a-f0-9]{64}$/.test(item.name)) continue;
      const path=join(this.root,item.name),key="sha256:"+item.name;
      const info=await stat(path).catch(()=>undefined);
      if(!info?.isFile()) continue;
      total+=info.size;
      candidates.push({key,size:info.size,rank:ranks.get(key)??0,time:info.mtimeMs,path});
    }
    if(total<=this.maxBytes) return;
    candidates.sort((a,b)=>a.rank-b.rank||a.time-b.time);
    for(const {key,path,size} of candidates) {
      if(total<=this.maxBytes) break;
      if(this.pins.has(key)||this.pending.has(key)) continue;
      await rm(path,{force:true});
      this.recent.delete(key);
      total-=size;
    }
  }
  cached() { return [...this.recent]; }
  async obtain(id:string,request:RequestBlock,signal?:AbortSignal) {
    digest(id);
    const authorize=async()=>{
      signal?.throwIfAborted();
      const meta=await request();
      requireExecution(meta.ok,"TRANSFER_DENIED","节点无权获取该输入");
      const plan=await meta.json() as TransferPlan;
      requireExecution(plan?.digest===id&&Number.isSafeInteger(plan.size)&&plan.size>=0&&Array.isArray(plan.chunks)
        &&plan.chunks.length===Math.ceil(plan.size/executionChunkSize)&&plan.chunks.every(value=>digest(value)===value));
      signal?.throwIfAborted();
      return plan;
    };
    for (;;) {
      const plan=await authorize();
      const active=this.pending.get(id);
      if (!active) {
        const work=this.download(id,plan,request,signal).finally(()=>this.pending.delete(id));
        this.pending.set(id,work);
        const file=await work;
        // Digesting a cache hit or assembling a large object can outlast an
        // allocation. Confirm this consumer still owns it before handing it off.
        await authorize();
        return file;
      }
      // A lost leader may have a different allocation, authorization or abort signal.
      // Reauthorize and take over its verified blocks without propagating that failure.
      const file=await follow(active,signal).catch(()=>undefined);
      signal?.throwIfAborted();
      if (file) {await authorize();return file;}
    }
  }
  private async download(id:string,plan:TransferPlan,request:RequestBlock,signal?:AbortSignal) {
    const file=contentPath(this.root,id);
    if (!await intact(file,id,plan.size)) {
      await mkdir(this.root,{recursive:true,mode:0o700});
      const parts=file+".blocks";
      await mkdir(parts,{recursive:true,mode:0o700});
      const unique=new Map<string,number>();
      for (const [index,key] of plan.chunks.entries()) if (!unique.has(key)) unique.set(key,index);
      const queue=unique.entries();
      const downloads=await Promise.allSettled(Array.from({length:Math.min(4,unique.size)},async()=>{
        for (const [key,index] of queue) {
          signal?.throwIfAborted();
          const path=contentPath(parts,key);
          const size=Math.min(executionChunkSize,plan.size-index*executionChunkSize);
          if (await intact(path,key,size)) continue;
          await this.slots.run(signal,()=>publish(path,key,size,async temp=>{
            const budget=this.slots.budget;
            if(budget) {
              const bytes=new Uint8Array(size);
              for(let start=0;start<size;start+=budget.slice) {
                const end=Math.min(size,start+budget.slice);
                // Reserve before issuing the request, including failed attempts.
                await budget.take(end-start,signal);
                const response=await request(index,"bytes="+start+"-"+(end-1));
                if(response.status!==206||response.headers.get("x-mao-chunk-sha256")!==key||
                   response.headers.get("content-range")!=="bytes "+start+"-"+(end-1)+"/"+size) {
                  await response.body?.cancel().catch(()=>{});
                  requireExecution(false,"TRANSFER_CORRUPT","分块范围响应与清单不符");
                }
                const piece=await response.arrayBuffer();
                requireExecution(piece.byteLength===end-start,"TRANSFER_CORRUPT","分块长度与清单不符");
                bytes.set(new Uint8Array(piece),start);
              }
              signal?.throwIfAborted();
              await Bun.write(temp,bytes);
              return;
            }
            const response=await request(index);
            requireExecution(response.status===200&&response.headers.get("x-mao-chunk-sha256")===key,
              "TRANSFER_CORRUPT","分块响应与清单不符");
            const bytes=await response.arrayBuffer();
            requireExecution(bytes.byteLength===size);
            await Bun.write(temp,bytes);
          }));
        }
      }));
      for (const result of downloads) if (result.status==="rejected") throw result.reason;
      await publish(file,id,plan.size,async temp=>{
        const output=await open(temp,"wx",0o600);
        try {
          for (const key of plan.chunks) {
            signal?.throwIfAborted();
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
