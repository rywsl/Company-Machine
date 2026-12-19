import { createHash } from "node:crypto";
import { lstat, mkdir, open, readdir, readFile, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { canonicalBytes, randomUuid, SystemClock, type Clock } from "./legacy/foundation";
import { digest, executionId, hash, positive, record, requireExecution, type Allocation, type ExecutionSpec } from "./execution-model";

export const offlineCapability="cas.verify.offline.1";
const maxSeconds=1800;
export function offlineLimit(input:unknown) {
  if(input===undefined||input===false) return;
  if(input===true) return maxSeconds;
  requireExecution(record(input)&&Object.keys(input).length===1);
  return positive(input.seconds,maxSeconds);
}

export function checkOffline(spec:ExecutionSpec) {
  const {operation,requirements:req}=spec;
  requireExecution(operation.kind==="verify"&&Object.keys(operation).length===1&&spec.action==="cas.verify"
    &&!spec.machineId&&!spec.callerGuard&&!spec.serviceGrantVersion&&!req.gpu&&!req.bindings.length
    &&req.capabilities.includes(offlineCapability)&&req.capabilities.every(name=>name==="cas.verify"||name===offlineCapability)
    &&spec.inputs.length>0&&spec.inputs.length<=128&&spec.inputs.every(key=>digest(key)===key),
    "EXECUTION_OFFLINE_FORBIDDEN","离线计算仅支持无外部资源的内置文件核验");
  return positive(spec.offlineSeconds,maxSeconds);
}

export type OfflineProof={taskId:string;allocationId:string;hostId:string;claim:string;request:string;result:string;elapsedMs:number};
export function offlineProof(task:Allocation,elapsedMs:number):OfflineProof {
  const seconds=checkOffline(task.spec);
  const owner=task.authority;
  requireExecution(owner&&task.offlineStarted&&!Object.keys(owner.grants).length
    &&Number.isSafeInteger(elapsedMs)&&elapsedMs>=0&&elapsedMs<=seconds*1000);
  return {taskId:task.spec.taskId,allocationId:owner.allocationId,hostId:owner.hostId,claim:hash(owner),request:hash(task.spec),
    result:hash({verified:task.spec.inputs}),elapsedMs};
}

// The window is armed only after the server has acknowledged task.start and all
// inputs have been cached. No untrusted code, external action or network callback runs here.
export class OfflineWindow {
  private started?:number;
  private wallStart=0;
  private timer?:ReturnType<typeof setTimeout>;
  private seconds=0;
  constructor(private controller:AbortController,private clock:Clock=new SystemClock()) {}
  arm(task:Allocation) {
    this.controller.signal.throwIfAborted();
    requireExecution(task.state==="running"&&task.offlineStarted);
    this.seconds=checkOffline(task.spec);
  }
  detach() {
    if(!this.seconds||this.controller.signal.aborted) return false;
    if(this.started===undefined) {
      this.started=this.clock.monotonic();
      this.wallStart=this.clock.now().getTime();
      this.timer=setTimeout(()=>this.controller.abort(),this.seconds*1000);
    }
    return true;
  }
  get detached() {return this.started!==undefined;}
  elapsed() {
    const seconds=this.started===undefined?0:Math.max(this.clock.monotonic()-this.started,(this.clock.now().getTime()-this.wallStart)/1000);
    if(seconds<0||seconds>this.seconds) this.controller.abort();
    this.controller.signal.throwIfAborted();
    return Math.ceil(seconds*1000);
  }
  async verify(path:string,expected:string) {
    const value=createHash("sha256");
    for await(const bytes of Bun.file(path).stream()) {
      this.elapsed();
      value.update(bytes);
    }
    this.elapsed();
    requireExecution("sha256:"+value.digest("hex")===expected,"TRANSFER_CORRUPT","核对输入摘要失败");
  }
  finish() {clearTimeout(this.timer);this.seconds=0;}
}

export class OfflineJournal {
  private readonly directory:string;
  private sending?:Promise<void>;
  private pending=false;
  constructor(root:string){this.directory=join(root,"offline-evidence");}
  private path(id:string) {
    requireExecution(/^[a-f0-9-]{36}$/.test(id));
    return join(this.directory,id+".json");
  }
  async save(proof:OfflineProof) {
    const path=this.path(proof.allocationId),temp=path+"."+randomUuid()+".part";
    await mkdir(this.directory,{recursive:true,mode:0o700});
    try {
      const file=await open(temp,"wx",0o600);
      try {await file.writeFile(canonicalBytes({proof,checksum:hash(proof)}));await file.sync();}
      finally {await file.close();}
      await rename(temp,path);
    } finally {await rm(temp,{force:true});}
  }
  flush(hostId:string,send:(proof:OfflineProof)=>Promise<boolean>):Promise<void> {
    if(this.sending) {this.pending=true;return this.sending;}
    this.sending=this.replay(hostId,send).finally(()=>{
      this.sending=undefined;
      if(this.pending) {this.pending=false;void this.flush(hostId,send);}
    });
    return this.sending;
  }
  private async replay(hostId:string,send:(proof:OfflineProof)=>Promise<boolean>) {
    for(const name of await readdir(this.directory).catch(()=>[] as string[])) {
      if(!/^[a-f0-9-]{36}\.json$/.test(name)) continue;
      const file=join(this.directory,name);
      try {
        const info=await lstat(file);
        requireExecution(info.isFile()&&info.size<=4096);
        const {proof,checksum}=JSON.parse(await readFile(file,"utf8"));
        requireExecution(proof.hostId===hostId&&file===this.path(proof.allocationId)&&hash(proof)===checksum
          &&Object.keys(proof).length===7&&executionId(proof.taskId)&&digest(proof.request)&&digest(proof.result)&&digest(proof.claim)
          &&Number.isSafeInteger(proof.elapsedMs)&&proof.elapsedMs>=0&&proof.elapsedMs<=maxSeconds*1000);
        if(await send(proof)) await rm(file,{force:true});
      } catch {continue;}
    }
  }
}
