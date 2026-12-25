import { hostResult, type HostHandler, type HostOperation } from "./host-service";
import { checkOffline, offlineProof, OfflineWindow, type OfflineProof } from "./execution-offline";
import { existsSync } from "node:fs";
import * as os from "node:os";
import { lstat, mkdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { extractAuthoredProjectSource, readAuthoredProjectSourceArchive } from "./authored-project-source";
import { FactoryError } from "./legacy/errors";
import { canonicalBytes, digestBytes, digestFile } from "./legacy/foundation";
import { confirmInstallerExit, prepareLocalMachine } from "./machine-local";
import { ownedLocalExit, runOwnedLocal } from "../runtime/local-supervision";
import { allocationFits, hash, heartbeatMs, record, requireExecution, type Allocation, type Capacity, type ExecutionAuthority } from "./execution-model";

export type MachineValue={output:unknown;state:unknown;products:Record<string,unknown>[]};
export const resultLimit=1024*1024;
export type TaskOperation="accept"|"start"|"reject"|"renew"|"seal"|"adopt"|"pause"|"commit"|"complete"|"failed"|"stopped"|"exited";
export interface TaskChannel {
  service?: (kind:"harness"|"git"|"browser")=>{run:HostHandler;root:string;check(op:HostOperation,scope:string):Promise<void>}|undefined;
  update(event:TaskOperation,authority:ExecutionAuthority,detail?:number|string):Promise<Allocation>;
  input(authority:ExecutionAuthority,id:string,signal:AbortSignal):Promise<string>;
  snapshot?(task:Allocation,signal:AbortSignal):Promise<void>;
  offline?(proof:OfflineProof):Promise<void>;
  detached?():Allocation[];
  output(authority:ExecutionAuthority,bytes:Uint8Array,signal:AbortSignal):Promise<void>;
  prepareOutput?(authority:ExecutionAuthority,bytes:Uint8Array):Promise<void>;
  checkpoint(authority:ExecutionAuthority,bytes:Uint8Array,signal:AbortSignal):Promise<void>;
}

export function machineValue(bytes:Uint8Array):MachineValue {
  requireExecution(bytes.byteLength<=resultLimit,"AUTHORED_MACHINE_RESULT","Machine 返回的数据过大");
  const value=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(bytes));
  requireExecution(record(value)&&Object.hasOwn(value,"output")&&Object.hasOwn(value,"state")
    &&Array.isArray(value.products)&&value.products.length<=128&&value.products.every(record),
    "AUTHORED_MACHINE_RESULT","Machine 返回的数据无效");
  return {output:value.output,state:value.state,products:value.products};
}

export function machineCheckpoint(bytes:Uint8Array):{step:number;state:unknown} {
  requireExecution(bytes.byteLength<=resultLimit);
  const value=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(bytes));
  requireExecution(record(value)&&Object.hasOwn(value,"state")&&Number.isSafeInteger(value.step)
    &&Number(value.step)>0&&Number(value.step)<=1024&&Object.keys(value).length===2,
    "MACHINE_CHECKPOINT_INVALID","检查点必须包含递增步骤和可恢复状态");
  return {step:Number(value.step),state:value.state};
}

// A generated runner delegates only to the exact entry from the authorized archive.
// Machine code, its dependencies and tool calls never execute inside the management process.
const runner=[
  'const { entrypoint, request, checkpointable } = await Bun.file(process.argv[2]).json();',
  'const { default: run } = await import(entrypoint);',
  'const result = await run(request);',
  'if (checkpointable && result && Object.hasOwn(result,"checkpoint")) {',
  '  if (Object.keys(result).length!==1) throw Error("A checkpoint cannot include final output");',
  '  const text = JSON.stringify(result.checkpoint);',
  '  if (Buffer.byteLength(text)>1048576) throw Error("Checkpoint too large");',
  '  await Bun.write(process.argv[4],text);',
  '} else {',
  'if (!result || !Object.hasOwn(result,"output")) throw Error("Machine returned no output");',
  'const {output, products=[], state=request.state} = result;',
  'const bytes = JSON.stringify({output,products,state});',
  'if (Buffer.byteLength(bytes)>1048576) throw Error("Machine result too large");',
  'await Bun.write(process.argv[3],bytes);',
  '}',
].join("\n");

type Start=()=>Promise<Allocation>;
// Resolve by allocation, but verify the full authority. Cancellation after
// worker restart must see the same outstanding process as the original owner.
function machineWork(root:string,authority:ExecutionAuthority) {
  const work=join(root,"machine-"+hash(authority.allocationId).slice(7));
  const launch={directory:join(work,"supervisor"),generation:hash(authority)};
  function confirmStop() {
    confirmInstallerExit(work);
    if (existsSync(launch.directory)) ownedLocalExit(launch);
  }
  return {work,launch,confirmStop};
}

async function executeMachine(task:Allocation,root:string,channel:TaskChannel,signal:AbortSignal,cap:Capacity,start:Start) {
  const {spec,authority}=task;
  requireExecution(authority&&spec.operation.kind==="machine"&&spec.inputs.length===2);
  const preparation=new AbortController();
  const stopPreparation=()=>preparation.abort();
  signal.throwIfAborted();
  signal.addEventListener("abort",stopPreparation,{once:true});
  const downloads=spec.inputs.map(async id=>channel.input(authority,id,preparation.signal));
  let sourceFile:string,requestFile:string;
  try {
    [sourceFile,requestFile]=await Promise.all(downloads);
  } catch(error) {
    // Do not release an allocation or unpin its files while a sibling request is still writing.
    stopPreparation();
    await Promise.allSettled(downloads);
    throw error;
  } finally {signal.removeEventListener("abort",stopPreparation);}
  signal.throwIfAborted();
  const archive=await readFile(sourceFile),payload=await readFile(requestFile);
  requireExecution(digestBytes(archive)===spec.inputs[0]&&digestBytes(payload)===spec.inputs[1]);
  const files=await readAuthoredProjectSourceArchive(archive);
  const entry=spec.operation.entrypoint;
  requireExecution(files.has(entry),"AUTHORED_MACHINE_SOURCE","源码入口不存在");
  await mkdir(root,{recursive:true,mode:0o700});
  const {work,launch,confirmStop}=machineWork(root,authority);
  await mkdir(work,{mode:0o700});
  try {
    const source=join(work,"source");
    await mkdir(source,{mode:0o700});
    await extractAuthoredProjectSource(files,source);
    signal.throwIfAborted();
    const env=await prepareLocalMachine(work,source,signal);
    if (cap.gpus.length) {
      const ids=(task.devices??[]).join(",");
      const backend=task.spec.requirements.gpu?.backend;
      Object.assign(env,{MAO_GPU_DEVICES:ids,CUDA_VISIBLE_DEVICES:backend==="cuda"?ids:"",
        ROCR_VISIBLE_DEVICES:backend==="rocm"?ids:"",HIP_VISIBLE_DEVICES:backend==="rocm"?ids:""});
    }
    const script=join(work,"run.ts"),requestPath=join(work,"request.json"),result=join(work,"result.json");
    await Bun.write(script,runner);
    const checkpointable=!!spec.operation.checkpoint;
    const checkpoint=join(work,"checkpoint.json");
    const request=JSON.parse(payload.toString("utf8"));
    if (checkpointable) request.resume=null;
    if (task.checkpoint) {
      const adopted=(await channel.update("adopt",authority)).checkpoint;
      requireExecution(checkpointable&&adopted?.format==="mao.machine/1"&&adopted.stateDigest);
      const file=await channel.input(authority,adopted.stateDigest,signal);
      const bytes=await readFile(file);
      requireExecution(digestBytes(bytes)===adopted.stateDigest);
      request.resume=machineCheckpoint(bytes);
      requireExecution(request.resume.step===adopted.completed);
    }
    await Bun.write(requestPath,JSON.stringify({entrypoint:pathToFileURL(join(source,entry)).href,request,checkpointable}));
    await start();
    signal.throwIfAborted();
    const {exitCode:exit}=await runOwnedLocal({...launch,env,cwd:source,
      command:[process.execPath,"--no-env-file","--no-install",script,requestPath,result,checkpoint]},30_000,signal);
    if (exit!==0) {
      // A signal, missing receipt or transport failure remains uncertain.
      if (exit!==null&&exit>0&&exit<128) await channel.update("exited",authority,exit);
      throw new FactoryError("AUTHORED_MACHINE_FAILED","Machine 执行失败");
    }
    // A checkpoint can release the reservation only after witnessed exit.
    if (checkpointable&&existsSync(checkpoint)) {
      const info=await lstat(checkpoint);
      requireExecution(info.isFile()&&info.nlink===1&&info.size<=resultLimit&&!existsSync(result));
      const bytes=canonicalBytes(machineCheckpoint(await readFile(checkpoint)));
      await channel.checkpoint(authority,bytes,signal);
      return;
    }
    const info=await lstat(result);
    requireExecution(info.isFile()&&info.nlink===1&&info.size<=resultLimit,"AUTHORED_MACHINE_RESULT","Machine 返回的数据无效或过大");
    return canonicalBytes(machineValue(await readFile(result)));
  } finally {
    confirmStop();
    await rm(work,{recursive:true,force:true,maxRetries:3});
  }
}

async function snapshot(task:Allocation,channel:TaskChannel,signal:AbortSignal,start:Start) {
  const op=task.spec.operation;
  requireExecution(channel.snapshot&&op.kind==="snapshot"&&task.authority);
  await start();
  await channel.snapshot(task,signal);
  return canonicalBytes({snapshot:op.digest,size:op.size});
}

async function verify(task:Allocation,channel:TaskChannel,signal:AbortSignal,start:Start,window?:OfflineWindow) {
  const owner=task.authority!;
  const adopted=task.checkpoint?.status==="sealed"?await channel.update("adopt",owner):undefined;
  const files=new Map<string,string>();
  if(window) {
    checkOffline(task.spec);
    requireExecution(channel.offline);
    for(const id of new Set(task.spec.inputs)) {
      signal.throwIfAborted();
      files.set(id,await channel.input(owner,id,signal));
    }
  }
  signal.throwIfAborted();
  const started=await start();
  window?.arm(started);
  for (let completed=adopted?.checkpoint?.completed??0;completed<task.spec.inputs.length;completed++) {
    signal.throwIfAborted();
    const id=task.spec.inputs[completed];
    if(window) await window.verify(files.get(id)!,id);
    else requireExecution(await digestFile(await channel.input(owner,id,signal))===id,"TRANSFER_CORRUPT","核对输入摘要失败");
    if (task.spec.recoveryClass==="checkpointable"&&!window?.detached) {
      try {
        const update=await channel.update("seal",owner,completed+1);
        if (update.state==="pausing") {await channel.update("pause",owner);return;}
      } catch(error) {
        if(!window?.detached) throw error;
      }
    }
  }
  if(window?.detached) {
    await channel.offline!(offlineProof(started,window.elapsed()));
    return;
  }
  window?.finish();
  return canonicalBytes({verified:task.spec.inputs});
}

async function executeService(task:Allocation,channel:TaskChannel,signal:AbortSignal,start:Start) {
  const {authority,spec}=task;
  const op=spec.operation;
  requireExecution(authority&&op.kind==="host"&&spec.inputs.length===1&&spec.requirements.hostId===authority.hostId
    &&authority.grants[op.resourceId]===op.grantVersion);
  const handler=channel.service?.(op.service);
  requireExecution(handler,"HOST_SERVICE_UNAVAILABLE","本机未启用此服务");
  await handler.check(op,spec.scope);
  const file=await channel.input(authority,spec.inputs[0],signal);
  const info=await lstat(file);
  requireExecution(info.isFile()&&info.size<=resultLimit);
  const data=await readFile(file);
  requireExecution(digestBytes(data)===spec.inputs[0]);
  const input=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(data));
  await handler.check(op,spec.scope);
  await start();
  signal.throwIfAborted();
  await handler.check(op,spec.scope);
  const value=await handler.run(input,signal,{resourceId:op.resourceId,hostId:authority.hostId,root:handler.root,scope:spec.scope,
    ...(op.service==="git"&&{gitAction:op.gitAction,gitStep:op.gitStep,repoId:op.repoId,connectionId:op.connectionId,effect:op.effect}),
    authorize:async()=>{
      signal.throwIfAborted();
      await channel.update("renew",authority);
      await handler.check(op,spec.scope);
      signal.throwIfAborted();
    }});
  await handler.check(op,spec.scope);
  const bytes=canonicalBytes(value);
  hostResult(op,bytes);
  return bytes;
}

const mib=1024*1024;
const system=os as typeof os & {availableParallelism():number;totalmem():number;freemem():number};

// Use a single VM snapshot. Speculative and purgeable counters can overlap
// other queues, and the page size differs between Intel and Apple silicon.
export function darwinAvailableMiB(report:string,totalBytes:number):number|undefined {
  const page=Number(/^Mach Virtual Memory Statistics: \(page size of (\d+) bytes\)\s*$/m.exec(report)?.[1]);
  if((page!==4096&&page!==16384)||!Number.isSafeInteger(totalBytes)||totalBytes<=0) return;
  const free=Number(/^Pages free:[ \t]+(\d+)\.[ \t]*\r?$/m.exec(report)?.[1]);
  const inactive=Number(/^Pages inactive:[ \t]+(\d+)\.[ \t]*\r?$/m.exec(report)?.[1]);
  const file=Number(/^File-backed pages:[ \t]+(\d+)\.[ \t]*\r?$/m.exec(report)?.[1]);
  if(![free,inactive,file].every(Number.isSafeInteger)||Math.max(free+inactive,file)*page>totalBytes) return;
  return Math.floor((free+Math.min(inactive,file))*page/mib);
}

export async function darwinMemorySnapshot() {
  try {
    const probe=Bun.spawn(["/usr/bin/vm_stat"],{env:{LC_ALL:"C"},stdin:"ignore",stdout:"pipe",stderr:"ignore",timeout:1000});
    const [exit,report]=await Promise.all([probe.exited,new Response(probe.stdout).text()]);
    if(exit===0) return darwinAvailableMiB(report,system.totalmem());
  } catch { /* A failed probe cannot grant additional capacity. */ }
}

async function availableMemoryMiB(required:number) {
  const bytes=system.freemem();
  const free=Number.isSafeInteger(bytes)&&bytes>=0&&bytes<=system.totalmem()?Math.floor(bytes/mib):0;
  if(process.platform!=="darwin"||free>=required) return free;
  return await darwinMemorySnapshot()??free;
}

export class ExecutionWorker {
  private running=new Map<string,{work:Promise<void>;controller:AbortController;task:Allocation;window?:OfflineWindow}>();
  constructor(private root:string,private channel:TaskChannel,private capabilities:()=>Capacity,
    private availableMiB=availableMemoryMiB) {}
  async cancel(authority:ExecutionAuthority) {
    const entry=this.running.get(authority.allocationId);
    if (entry) requireExecution(hash(entry.task.authority)===hash(authority),"EXECUTION_FENCED","任务分配已变化");
    entry?.controller.abort();
    await entry?.work.catch(()=>undefined);
    machineWork(this.root,authority).confirmStop();
    await this.channel.update("stopped",authority);
  }
  detached() {
    return [...this.running.values()].filter(entry=>entry.window?.detached).map(entry=>entry.task);
  }
  async disconnect() {
    const stopping:Promise<void>[]=[];
    for(const {controller,window,work} of this.running.values()) {
      if(window?.detach()) continue;
      controller.abort();
      stopping.push(work);
    }
    await Promise.allSettled(stopping);
  }
  async idle() {await Promise.allSettled([...this.running.values()].map(item=>item.work));}
  async close() {
    for (const {controller} of this.running.values()) controller.abort();
    await this.idle();
  }
  offer(task:Allocation) {
    const id=task.authority!.allocationId;
    const current=this.running.get(id);
    if (current) return current.work;
    const controller=new AbortController();
    const window=task.spec.offlineSeconds!==undefined?new OfflineWindow(controller):undefined;
    const work=this.perform(task,controller,window).finally(()=>{window?.finish();this.running.delete(id);});
    this.running.set(id,{controller,work,task,window});
    return work;
  }
  private async fitCapacity(task:Allocation,signal:AbortSignal) {
    const available=await this.availableMiB(task.spec.requirements.memoryMiB);
    signal.throwIfAborted();
    const cap=this.capabilities();
    const current=[...this.running.values()].map(entry=>entry.task);
    const others=current.concat(this.channel.detached?.()??[])
      .filter(other=>other.authority!.allocationId!==task.authority!.allocationId);
    if(cap.arch===process.arch&&cap.platform===process.platform&&cap.bun===Bun.version
      &&task.spec.requirements.memoryMiB<=available
      &&allocationFits(task,{...cap,cpu:Math.min(cap.cpu,system.availableParallelism()),
        memoryMiB:Math.min(cap.memoryMiB,Math.floor(system.totalmem()/mib))},others)) return cap;
  }
  private async perform(task:Allocation,controller:AbortController,window?:OfflineWindow) {
    const owner=task.authority!,{signal}=controller;
    if(window) checkOffline(task.spec);
    const cap=await this.fitCapacity(task,signal);
    signal.throwIfAborted();
    if (!cap) {
      await this.channel.update("reject",owner,"capacity");
      return;
    }
    let timer:ReturnType<typeof setInterval>|undefined;
    try {
      task=await this.channel.update("accept",owner);
      timer=setInterval(()=>{
        if(!window?.detached) void this.channel.update("renew",owner).catch(()=>{if(!window?.detached)controller.abort();});
      },heartbeatMs);
      const start=async()=>{
        signal.throwIfAborted();
        const current=await this.fitCapacity(task,signal);
        signal.throwIfAborted();
        requireExecution(current,"EXECUTION_CAPACITY_CHANGED","主机可用资源已变化");
        return this.channel.update("start",owner);
      };
      const bytes=task.spec.operation.kind==="machine"
        ?await executeMachine(task,this.root,this.channel,signal,cap,start)
        :task.spec.operation.kind==="host"?await executeService(task,this.channel,signal,start)
        :task.spec.operation.kind==="snapshot"?await snapshot(task,this.channel,signal,start):await verify(task,this.channel,signal,start,window);
      if (!bytes) return;
      if (task.spec.operation.kind==="machine"||task.spec.operation.kind==="host") await this.channel.prepareOutput?.(owner,bytes);
      signal.throwIfAborted();
      await this.channel.update("commit",owner);
      await this.channel.output(owner,bytes,signal);
      await this.channel.update("complete",owner,digestBytes(bytes));
    } catch(error) {
      // A failed response is not evidence of a failed external action. The ledger keeps
      // native executions with uncertain outcomes out of the automatic retry queue.
      if (!signal.aborted&&!window?.detached) {
        const decline=error instanceof FactoryError&&error.code==="EXECUTION_CAPACITY_CHANGED";
        const unconfirmed=error instanceof FactoryError&&error.code==="INSTANCE_UNCONFIRMED";
        await this.channel.update(decline?"reject":"failed",owner,
          decline?"capacity":unconfirmed?"stop_unconfirmed":undefined).catch(()=>undefined);
      }
      if (error instanceof FactoryError) throw error;
      throw new FactoryError("EXECUTION_INCOMPLETE","执行未完成，请核对节点和任务状态");
    } finally {clearInterval(timer);}
  }
}

export function checkResult(task:Allocation,bytes:Uint8Array) {
  requireExecution(task.state==="committing"&&bytes.byteLength<=resultLimit);
  if (task.spec.operation.kind==="machine") machineValue(bytes);
  else if (task.spec.operation.kind==="host") hostResult(task.spec.operation,bytes);
  else if(task.spec.operation.kind==="snapshot") {
    const {digest,size}=task.spec.operation;
    requireExecution(task.upload?.sealed===digest&&digestBytes(bytes)===hash({snapshot:digest,size}));
  }
  else requireExecution(digestBytes(bytes)===hash({verified:task.spec.inputs}),"EXECUTION_RESULT_INVALID","核验回执不匹配");
}
