import { createHash } from "node:crypto";
import { lstat, mkdir, mkdtemp, open, rm } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { canonicalBytes, digestBytes, digestFile } from "./legacy/foundation";
import { FactoryError } from "./legacy/errors";
import type { BlobProvider } from "./providers";
import type { ExecutionLedger } from "./execution-ledger";
import { digest, executionId, frameLimit, hash, heartbeatMs, positive, record, requireExecution, requirements,
  type Allocation, type ExecutionAuthority, type ExecutionSpec } from "./execution-model";
import { ChunkSlots, executionChunkSize, type TransferPlan } from "./execution-transfer";
import { transferBackoff } from "./execution-bandwidth";

const limit=16*1024**3;
const count=(size:number)=>Math.ceil(size/executionChunkSize);
const length=(size:number,index:number)=>Math.min(executionChunkSize,size-index*executionChunkSize);
type Snapshot=Extract<ExecutionSpec["operation"],{kind:"snapshot"}>;
export type SnapshotFiles=Record<string,{scope:string;path:string}>;
export type SnapshotTransport=(step:"prepare"|"seal"|number,bytes:Uint8Array)=>Promise<NonNullable<Allocation["upload"]>>;
export const sealStream="application/x-ndjson";
type Upload=NonNullable<Allocation["upload"]>;

// Long compactions may outlive an HTTP idle timeout. Stream a progress record
// while the original request runs. Only the final SQL acknowledgement is proof.
export function sealResponse(seal:()=>Promise<Upload>) {
  let closed=false;
  let timer:ReturnType<typeof setInterval>;
  const stream=new ReadableStream<Uint8Array>({
    start(controller) {
      const send=(entry:unknown)=>{
        if(!closed)controller.enqueue(new TextEncoder().encode(JSON.stringify(entry)+"\n"));
      };
      const progress=()=>send({state:"sealing"});
      progress();
      timer=setInterval(progress,heartbeatMs);
      void seal().then(upload=>send({state:"sealed",upload}),()=>send({state:"failed"})).finally(()=>{
        clearInterval(timer);
        if(!closed)controller.close();
      });
    },
    cancel(){closed=true;clearInterval(timer);},
  });
  return new Response(stream,{status:202,headers:{"content-type":sealStream,"cache-control":"no-store","x-accel-buffering":"no"}});
}

export async function readSeal(response:Response):Promise<Upload> {
  requireExecution(response.body&&response.headers.get("content-type")?.split(";")[0]===sealStream);
  const reader=response.body.getReader(),decoder=new TextDecoder("utf-8",{fatal:true});
  let text="";
  try {
    for(;;) {
      const {done,value}=await reader.read();
      if(done)throw new Error("upload confirmation interrupted");
      text+=decoder.decode(value,{stream:true});
      requireExecution(text.length<=frameLimit);
      const lines=text.split("\n");
      text=lines.pop()!;
      for(const line of lines) {
        const item=JSON.parse(line);
        if(item?.state==="sealing")continue;
        requireExecution(item?.state==="sealed"&&record(item.upload)&&typeof item.upload.sealed==="string",
          "TRANSFER_DENIED","封存未通过校验");
        return item.upload as Upload;
      }
    }
  } finally {await reader.cancel().catch(()=>undefined);}
}
export function snapshotSpec(input:Record<string,unknown>):ExecutionSpec {
  const {size}=input;
  requireExecution(typeof size==="number"&&Number.isSafeInteger(size)&&size>=0&&size<=limit);
  const resourceId=executionId(input.resourceId);
  const operation:Snapshot={kind:"snapshot",resourceId,grantVersion:positive(input.expectedVersion),digest:digest(input.digest),size};
  return {taskId:executionId("snapshot:"+executionId(input.taskId)),scope:executionId(input.scope),releaseId:executionId(input.releaseId),
    inputs:[],action:"cas.snapshot",recoveryClass:"host_bound",operation,
    requirements:requirements({bindings:[resourceId],hostId:executionId(input.hostId),capabilities:["cas.snapshot"]},"verify")};
}

function decodePlan(op:Snapshot,bytes:Uint8Array):TransferPlan {
  const data=JSON.parse(new TextDecoder().decode(bytes));
  requireExecution(data?.digest===op.digest&&data.size===op.size&&Array.isArray(data.chunks)&&data.chunks.length===count(op.size));
  const plan={digest:op.digest,size:op.size,chunks:data.chunks.map(digest) as string[]};
  requireExecution(digestBytes(bytes)===hash(plan));
  return plan;
}

// Only declared objects of a running snapshot may be written. Acknowledgements
// are scoped to its task, never inferred from the presence of someone else's CAS bytes.
export class ExecutionUploads {
  constructor(private ledger:ExecutionLedger,private blob:BlobProvider,private root:string){}
  private async *verifiedChunks(authority:ExecutionAuthority,plan:TransferPlan) {
    const full=createHash("sha256");
    for (const [i,id] of plan.chunks.entries()) {
      if(i%16===0) {
        // Yield to pending heartbeat and lease traffic during a long seal.
        await new Promise(resolve=>setTimeout(resolve,0));
        await this.ledger.inspect(authority);
      }
      const chunk=await this.blob.get(id);
      requireExecution(chunk.length===length(plan.size,i)&&digestBytes(chunk)===id,"TRANSFER_CORRUPT","暂存分块校验失败");
      full.update(chunk);
      yield chunk;
    }
    requireExecution("sha256:"+full.digest("hex")===plan.digest,"TRANSFER_CORRUPT","完整文件校验失败");
    await this.ledger.inspect(authority);
  }
  async receive(authority:ExecutionAuthority,step:"prepare"|"seal"|number,bytes:Uint8Array) {
    const task=await this.ledger.inspect(authority),op=task.spec.operation;
    requireExecution(task.state==="running"&&op.kind==="snapshot"&&op.size<=limit
      &&op.grantVersion===authority.grants[op.resourceId],"EXECUTION_FENCED","文件上传授权已失效");
    if(step==="prepare") {
      const manifest=hash(decodePlan(op,bytes));
      requireExecution(!task.upload||task.upload.manifest===manifest,"TRANSFER_CONFLICT","上传清单发生变化");
      requireExecution(await this.blob.put(bytes,manifest)===manifest);
      return this.ledger.acknowledgeUpload(authority,manifest);
    }
    requireExecution(task.upload);
    const {manifest,confirmed,sealed}=task.upload;
    const encoded=await this.blob.get(manifest);
    requireExecution(digestBytes(encoded)===manifest);
    const plan=decodePlan(op,encoded);
    if (sealed) return task.upload;
    if(typeof step==="number") {
      requireExecution(Number.isSafeInteger(step)&&step>=0&&step<plan.chunks.length);
      const id=plan.chunks[step];
      requireExecution(bytes.byteLength===length(op.size,step)&&digestBytes(bytes)===id,"TRANSFER_CORRUPT","上传分块与清单不符");
      requireExecution(await this.blob.put(bytes,id)===id);
      const indices=plan.chunks.flatMap((value,i)=>value===id&&length(op.size,i)===bytes.byteLength?[i]:[]);
      return this.ledger.acknowledgeUpload(authority,manifest,indices);
    }
    requireExecution(confirmed.length===plan.chunks.length&&confirmed.every((i,index)=>i===index),"TRANSFER_INCOMPLETE","分块尚未全部上传");
    const chunks=this.verifiedChunks(authority,plan);
    if(this.blob.putChunks) {
      requireExecution(await this.blob.putChunks(chunks,op.digest)===op.digest);
      return this.ledger.acknowledgeUpload(authority,manifest,[],op.digest);
    }
    await mkdir(this.root,{recursive:true,mode:0o700});
    const temp=await mkdtemp(join(this.root,"upload-")),path=join(temp,"content");
    try {
      const file=await open(path,"wx",0o600);
      try {
        for await(const chunk of chunks)await file.writeFile(chunk);
        await file.sync();
      } finally {await file.close();}
      requireExecution(await digestFile(path)===op.digest,"TRANSFER_CORRUPT","完整文件校验失败");
      await this.ledger.inspect(authority);
      requireExecution(await this.blob.put(path,op.digest)===op.digest);
      return this.ledger.acknowledgeUpload(authority,manifest,[],op.digest);
    } finally {await rm(temp,{recursive:true,force:true,maxRetries:3});}
  }
}

// The manager supplies only an opaque resource ID and an expected digest. Only
// the operator of the physical device can map that resource to an actual file.
export async function uploadSnapshot(task:Allocation,signal:AbortSignal,send:SnapshotTransport,files?:SnapshotFiles,slots=new ChunkSlots()) {
  const op=task.spec.operation;
  requireExecution(op.kind==="snapshot"&&op.size<=limit&&task.authority?.grants[op.resourceId]===op.grantVersion);
  const approved=async()=>{
    signal.throwIfAborted();
    const local=files??(process.env.MAO_NODE_FILES?await Bun.file(process.env.MAO_NODE_FILES).json().catch(()=>undefined):undefined);
    const source=record(local)&&Object.hasOwn(local,op.resourceId)?local[op.resourceId]:undefined;
    requireExecution(record(source)&&source.scope===task.spec.scope&&typeof source.path==="string"&&isAbsolute(source.path),
      "TRANSFER_DENIED","请在执行主机上登记此业务可读取的文件");
    return source.path;
  };
  const path=await approved();
  const stat=await lstat(path);
  requireExecution(stat.isFile()&&stat.size===op.size);
  const file=await open(path,"r");
  try {
    const current=await file.stat();
    requireExecution(current.isFile()&&current.ino===stat.ino&&current.dev===stat.dev&&current.size===op.size);
    const transmit:SnapshotTransport=async(step,bytes)=>{
      const info=await lstat(path).catch(()=>undefined);
      requireExecution(info?.isFile()&&info.ino===current.ino&&info.dev===current.dev&&info.size===op.size&&await approved()===path,
        "TRANSFER_DENIED","本地文件或读取授权已变化");
      return send(step,bytes);
    };
    const read=async(index:number)=>{
      signal.throwIfAborted();
      const data=new Uint8Array(length(op.size,index));
      for(let offset=0;offset<data.length;) {
        const {bytesRead}=await file.read(data,offset,data.length-offset,index*executionChunkSize+offset);
        requireExecution(bytesRead>0,"TRANSFER_CORRUPT","文件在读取时发生变化");
        offset+=bytesRead;
      }
      return data;
    };
    const full=createHash("sha256"),chunks:string[]=[];
    for(let i=0;i<count(op.size);i++) {
      const bytes=await read(i);
      full.update(bytes);
      chunks.push(digestBytes(bytes));
    }
    requireExecution("sha256:"+full.digest("hex")===op.digest,"TRANSFER_CORRUPT","本地文件与授权摘要不符");
    const plan={digest:op.digest,size:op.size,chunks},encoded=canonicalBytes(plan),manifest=hash(plan);
    for(let retry=0;;retry++) {
      signal.throwIfAborted();
      try {
        const state=await transmit("prepare",encoded);
        requireExecution(state.manifest===manifest&&Array.isArray(state.confirmed));
        if(state.sealed===op.digest) return;
        const confirmed=new Set(state.confirmed);
        const needed=new Map<string,number>();
        for(const [i,id] of chunks.entries()) if(!confirmed.has(i)&&!needed.has(id)) needed.set(id,i);
        const queue=needed.entries();
        let interrupted=false;
        const sent=await Promise.allSettled(Array.from({length:Math.min(4,needed.size)},async()=>{
          try {
            for(const [id,index] of queue) {
              if(interrupted) return;
              await slots.run(signal,async()=>{
                if(interrupted) return;
                const bytes=await read(index);
                requireExecution(digestBytes(bytes)===id,"TRANSFER_CORRUPT","本地分块发生变化");
                const ack=await transmit(index,bytes);
                requireExecution(ack.manifest===manifest&&ack.confirmed.includes(index));
              });
            }
          } catch(error) {interrupted=true;throw error;}
        }));
        for (const result of sent) if (result.status==="rejected") throw result.reason;
        const sealed=await transmit("seal",new Uint8Array());
        requireExecution(sealed.manifest===manifest&&sealed.sealed===op.digest);
        return;
      } catch(error) {
        if(signal.aborted||error instanceof FactoryError||retry>=10) throw error;
        await transferBackoff(retry,signal);
      }
    }
  } finally {await file.close();}
}
