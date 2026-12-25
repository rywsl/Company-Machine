import { join } from "node:path";
import { mkdir, rm } from "node:fs/promises";
import { FactoryError } from "./legacy/errors";
import { canonicalBytes, digestBytes, randomUuid, SystemClock } from "./legacy/foundation";
import type { UpgradeServer, ViewerSocket } from "./browser-socket";
import type { AsyncStateDatabase } from "./state-database";
import type { CommandLedger } from "./management-command";
import type { BlobProvider } from "./providers";
import { invokeBoundService, hostResult, type Invocation } from "./host-service";
import { ExecutionLedger, type ExecutionStoreOptions } from "./execution-ledger";
import type { PriorityPolicy } from "./execution-priority";
import { pureBudget } from "./execution-portability";
import { restoredAllocations, reviewRestoredAllocation } from "./execution-restore";
import {
  capacity, digest, executionId, executionProtocol, frameLimit, hash, heartbeatMs, localCapacity, record, requireExecution,
  requirements, terminal, type Allocation, type CallerGuard, type CheckpointContract, type ExecutionAuthority, type ExecutionSpec, type Owner,
} from "./execution-model";
import { checkResult, ExecutionWorker, machineCheckpoint, machineValue, resultLimit, type TaskOperation } from "./execution-worker";
import { ChunkSlots, ExecutionObjects, executionChunkSize } from "./execution-transfer";
import { offlineCapability, offlineLimit } from "./execution-offline";
import { ExecutionUploads, sealResponse, sealStream, snapshotSpec, uploadSnapshot, type SnapshotFiles } from "./execution-upload";

export type ExecutionOptions=ExecutionStoreOptions & {blob:BlobProvider;root:string;files?:SnapshotFiles;commands?:CommandLedger};
export type MachineExecution = {
  effects?:string[];
  callId:string;releaseId:string;sourceRef:string;entrypoint:string;request:Record<string,unknown>;hostId?:string;
  requirements?:Record<string,unknown>;active?:()=>boolean|Promise<boolean>;machineId?:string;callerGuard?:CallerGuard;
};
const json=(value:unknown,status=200)=>Response.json(value,{status,headers:{"cache-control":"no-store"}});
function failed(error:unknown) {
  if (!(error instanceof FactoryError)) return json({code:"EXECUTION_UNAVAILABLE"},503);
  const status=error.code==="NODE_AUTH_INVALID"?401:error.code==="EXECUTION_INVALID"?400:409;
  return json({code:error.code},status);
}
async function limited(request:Request,limit:number) {
  requireExecution(request.body&&Number(request.headers.get("content-length")??"0")<=limit);
  const reader=request.body.getReader();
  const chunks:Uint8Array[]=[];
  let total=0;
  for (;;) {
    const {done,value}=await reader.read();
    if (done) break;
    total+=value.byteLength;
    if (total>limit) {await reader.cancel();throw new FactoryError("EXECUTION_INVALID","请求过大");}
    chunks.push(value);
  }
  return new Uint8Array(Buffer.concat(chunks));
}
async function body(request:Request) {
  requireExecution(request.headers.get("content-type")?.split(";")[0].trim()==="application/json");
  let data;
  try {data=JSON.parse(new TextDecoder().decode(await limited(request,frameLimit)));}
  catch {throw new FactoryError("EXECUTION_INVALID","请求体无效");}
  requireExecution(record(data));
  return data;
}
function bound(owner:Owner,authority:ExecutionAuthority) {
  requireExecution(authority&&authority.nodeId===owner.nodeId&&authority.hostId===owner.hostId
    &&authority.authorityEpoch===owner.authorityEpoch&&authority.nodeGeneration===owner.nodeGeneration
    &&authority.connectionGeneration===owner.connectionGeneration&&authority.grantVersion===owner.grantVersion,
  "EXECUTION_FENCED","当前连接已失效");
}
function wire(owner:Owner,sequence:number,type:string,payload:unknown,messageId=randomUuid()) {
  return JSON.stringify({protocol:executionProtocol,...owner,sequence,messageId,type,payload});
}
function readable(task:Allocation,id:string) {
  return task.spec.inputs.includes(id)||task.checkpoint?.stateDigest===id
    &&task.checkpoint.status==="adopted"&&task.checkpoint.adoptedBy===task.authority?.allocationId;
}
function workerView(task:Allocation) {
  const {callerGuard,placement,...spec}=task.spec;
  return {...task,spec};
}
function newProbe(data:Record<string,unknown>):ExecutionSpec {
  requireExecution(Array.isArray(data.inputs)&&data.inputs.length>0&&data.inputs.length<=128);
  const recoveryClass=data.recoveryClass??"checkpointable";
  requireExecution(recoveryClass==="migratable"||recoveryClass==="checkpointable"||recoveryClass==="host_bound");
  const req=requirements(data.requirements??{},"verify");
  const offlineSeconds=offlineLimit(data.offline);
  if(offlineSeconds&&!req.capabilities.includes(offlineCapability)) req.capabilities.push(offlineCapability);
  requireExecution(recoveryClass!=="host_bound"||req.hostId);
  return {taskId:"verify:"+executionId(data.taskId),scope:executionId(data.scope),action:"cas.verify",...(offlineSeconds&&{offlineSeconds}),
    releaseId:executionId(data.releaseId),inputs:data.inputs.map(digest),recoveryClass,requirements:req,operation:{kind:"verify"}};
}

export class ExecutionPlane {
  readonly ledger:ExecutionLedger;
  private readonly objects:ExecutionObjects;
  private readonly uploads:ExecutionUploads;
  private readonly worker:ExecutionWorker;
  private timer?:ReturnType<typeof setInterval>;
  private readonly retries=new Set<ReturnType<typeof setTimeout>>();
  private opening?:Promise<void>;
  private scheduling?:Promise<void>;
  private readonly active=new Map<string,NonNullable<MachineExecution["active"]>>();
  private readonly sockets=new Map<string,ViewerSocket>();
  private readonly outstanding=new Set<string>();
  private stopped=false;
  private heartbeatAt=0;
  private recoveryAt=0;
  private readonly clock;
  constructor(private readonly options:ExecutionOptions) {
    if (options.files||process.env.MAO_NODE_FILES) {
      const cap=options.localCapacity??localCapacity();
      options.localCapacity={...cap,capabilities:[...new Set([...cap.capabilities,"cas.snapshot"])]};
    }
    this.ledger=new ExecutionLedger(options);
    this.uploads=new ExecutionUploads(this.ledger,options.blob,join(options.root,"execution-uploads"));
    this.clock=options.clock??new SystemClock();
    this.objects=new ExecutionObjects(options.blob,join(options.root,"execution-cache"));
    const slots=new ChunkSlots();
    this.worker=new ExecutionWorker(join(options.root,"execution-work"),{
      update:(event,authority,detail)=>this.update(event,authority,detail),
      snapshot:(task,signal)=>uploadSnapshot(task,signal,(step,bytes)=>this.uploads.receive(task.authority!,step,bytes),options.files,slots),
      input:async(authority,id)=>{
        const task=await this.ledger.inspect(authority);
        requireExecution(readable(task,id));
        if (options.blob.kind==="local") return options.blob.blobPath(id);
        const directory=join(options.root,"execution-inputs",authority.allocationId);
        await mkdir(directory,{recursive:true,mode:0o700});
        const file=join(directory,digest(id).slice(7));
        await options.blob.getFile(id,file);
        requireExecution(readable(await this.ledger.inspect(authority),id));
        return file;
      },
      checkpoint:(authority,bytes)=>this.checkpoint(authority,bytes),
      output:(authority,bytes)=>this.output(authority,bytes),
    },()=>options.localCapacity??localCapacity());
  }
  private get remote() {return this.options.mode==="distributed"||this.options.mode==="ha";}
  get commands(){return this.options.commands;}
  start() {
    return this.opening??=this.ledger.start().then(async()=>{
      this.heartbeatAt=this.clock.monotonic()+heartbeatMs/1000;
      // Local work is dispatched on demand and does not need an idle polling loop.
      if (this.remote&&!this.stopped) this.timer=setInterval(()=>{void this.tick().catch(()=>undefined);},1000);
      if (!this.remote&&!this.stopped&&await this.options.db.query("SELECT 1 FROM execution_tasks WHERE state='queued' LIMIT 1").get())
        queueMicrotask(()=>{if(!this.stopped)void this.tick().catch(()=>undefined);});
    }).catch(error=>{this.opening=undefined;throw error;});
  }
  async close() {
    this.stopped=true;
    clearInterval(this.timer);
    for(const timer of this.retries)clearTimeout(timer);
    this.retries.clear();
    for (const socket of this.sockets.values()) socket.close(1001,"shutdown");
    this.sockets.clear();
    await this.scheduling?.catch(()=>undefined);
    await this.worker.close();
  }
  async invoke(input:Invocation) {
    await this.start();
    requireExecution(this.remote&&!this.stopped,"HOST_SERVICE_UNAVAILABLE","该服务需要已配对的执行节点");
    return invokeBoundService({ledger:this.ledger,blob:this.options.blob,tick:()=>this.tick(),cancel:id=>this.cancel(id)},input);
  }
  private async cancel(taskId:string) {
    const task=await this.ledger.control(taskId,"cancel");
    if (task.authority&&task.state==="cancelling") {
      if (task.authority.hostId===this.ledger.localId) void this.worker.cancel(task.authority).catch(()=>undefined);
      else this.sockets.get(task.authority.hostId)?.data.viewer.refresh();
    }
    return task;
  }
  private async update(event:TaskOperation,authority:ExecutionAuthority,detail?:number|string) {
    if (event==="stopped") return this.ledger.stopped(authority);
    if (event==="exited") return this.ledger.failedExit(authority,Number(detail));
    if (event==="seal") return this.ledger.seal(authority,Number(detail));
    if (event==="adopt") return this.ledger.adopt(authority);
    if (event==="start"||event==="complete") {
      const guard=this.active.get(authority.taskId);
      if (guard&&!await guard()) {
        await this.cancel(authority.taskId);
        throw new FactoryError("AUTHORED_MACHINE_CALL_ENDED","工位授权已失效");
      }
    }
    requireExecution(["accept","start","reject","renew","pause","commit","complete","failed"].includes(event));
    if(event==="reject"&&detail==="capacity") {
      const returned=await this.ledger.transition(authority,event,detail);
      if(!this.remote&&!this.stopped) {
        const timer=setTimeout(()=>{
          this.retries.delete(timer);
          if(!this.stopped)void this.tick().catch(()=>undefined);
        },heartbeatMs+50);
        this.retries.add(timer);
      }
      return returned;
    }
    return this.ledger.transition(authority,event,event==="complete"?digest(detail):
      event==="failed"&&detail==="stop_unconfirmed"?"stop_unconfirmed":undefined);
  }
  private async checkpoint(authority:ExecutionAuthority,bytes:Uint8Array) {
    const task=await this.ledger.inspect(authority);
    requireExecution(task.spec.operation.kind==="machine"&&task.spec.operation.checkpoint&&["running","pausing"].includes(task.state));
    const {step}=machineCheckpoint(bytes);
    requireExecution(step===(task.checkpoint?.completed??0)+1);
    const id=digestBytes(bytes);
    requireExecution(await this.options.blob.put(bytes,id)===id&&digestBytes(await this.options.blob.get(id))===id,
      "TRANSFER_CORRUPT","检查点摘要不符");
    await this.ledger.sealMachine(authority,step,id);
  }
  private async output(authority:ExecutionAuthority,bytes:Uint8Array) {
    const task=await this.ledger.inspect(authority);
    checkResult(task,bytes);
    const id=digestBytes(bytes);
    requireExecution(await this.options.blob.put(bytes,id)===id,"TRANSFER_CORRUPT","输出摘要不符");
    await this.ledger.transition(authority,"stage",id);
  }
  tick() {
    if (this.scheduling) return this.scheduling;
    this.scheduling=this.schedule().finally(()=>{this.scheduling=undefined;});
    return this.scheduling;
  }
  private async schedule() {
    await this.start();
    if (this.stopped) return;
    const now=this.clock.monotonic();
    if (now>=this.heartbeatAt) {
      await this.ledger.heartbeat(this.ledger.localOwner);
      this.heartbeatAt=now+heartbeatMs/1000;
    }
    if (now>=this.recoveryAt) {
      await this.ledger.recover();
      this.recoveryAt=now+10;
    }
    await this.ledger.dispatch();
    for (const task of await this.ledger.offers(this.ledger.localOwner)) {
      if (this.stopped) return;
      const allocationId=task.authority!.allocationId;
      if (task.state==="cancelling"||task.hold) {
        void this.worker.cancel(task.authority!).catch(()=>undefined);
        continue;
      }
      if (this.outstanding.has(allocationId)) continue;
      this.outstanding.add(allocationId);
      void this.worker.offer(task).catch(()=>undefined).finally(async()=>{
        this.outstanding.delete(allocationId);
        if (this.options.blob.kind!=="local") await rm(join(this.options.root,"execution-inputs",allocationId),{recursive:true,force:true}).catch(()=>undefined);
        if (!this.remote&&!this.stopped) void this.tick().catch(()=>undefined);
      });
    }
  }
  async runMachine(input:MachineExecution) {
    return (await this.runMachineWithReceipt(input)).value;
  }
  async runMachineWithReceipt(input:MachineExecution) {
    await this.start();
    const taskId=executionId("machine:"+input.callId);
    const {request}=input;
    requireExecution(record(request.caller));
    const scope=executionId(request.caller.businessSystemId);
    const active=input.active;
    if (active&&!await active()) throw new FactoryError("AUTHORED_MACHINE_CALL_ENDED","工位授权已失效");
    const source=digest(input.sourceRef.startsWith("cas://")?input.sourceRef.slice(6):"");
    requireExecution(await this.options.blob.head(source),"AUTHORED_MACHINE_SOURCE","源码不可用");
    const req=requirements({...input.requirements,...(input.hostId&&{hostId:input.hostId})},"machine");
    let checkpoint:CheckpointContract|undefined;
    let placement:ExecutionSpec["placement"];
    let serviceGrantVersion:number|undefined;
    if (input.machineId) {
      const key="machine:"+executionId(input.machineId);
      const grant=(await this.ledger.bindings()).find(g=>g.resourceId===key);
      if (grant) {
        requireExecution(!grant.revoked&&grant.kind==="service"&&grant.action==="machine.call"&&grant.scope===scope
          && (!req.hostId||req.hostId===grant.hostId),"EXECUTION_FENCED","Machine 主机授权已失效");
        serviceGrantVersion=grant.version;
        const budget=grant.reservation;
        if(budget) {
          req.cpu=Math.max(req.cpu,budget.cpu);
          req.memoryMiB=Math.max(req.memoryMiB,budget.memoryMiB);
          req.capabilities=[...new Set([...budget.capabilities,...req.capabilities])];
          req.bindings=[...new Set([...budget.bindings,...req.bindings])];
          requireExecution(!req.platform||!budget.platform||req.platform===budget.platform);
          requireExecution(!req.arch||!budget.arch||req.arch===budget.arch);
          if(budget.platform)req.platform=budget.platform;
          if(budget.arch)req.arch=budget.arch;
          if(budget.gpu) {
            const gpu=req.gpu;
            requireExecution(!gpu?.backend||!budget.gpu.backend||gpu.backend===budget.gpu.backend);
            req.gpu={...gpu,...budget.gpu,count:Math.max(gpu?.count??0,budget.gpu.count),
              minimumMemoryMiB:Math.max(gpu?.minimumMemoryMiB??0,budget.gpu.minimumMemoryMiB)};
          }
        }
        if(grant.portability&&!req.hostId) {
          requireExecution(pureBudget(req)&&grant.portability.sourceDigest===source&&grant.portability.entrypoint===input.entrypoint
            &&!input.effects?.some(value=>value!=="none"),"EXECUTION_FENCED","跨主机执行仅限已授权的无副作用程序");
          placement={...grant.portability,primary:grant.hostId};
        } else req.hostId=grant.hostId;
        if (!req.bindings.includes(key)) req.bindings.push(key);
        if (grant.checkpoint?.sourceDigest===source&&grant.checkpoint.entrypoint===input.entrypoint) {
          checkpoint=grant.checkpoint;
          if (!req.capabilities.includes("machine.checkpoint.v1")) req.capabilities.push("machine.checkpoint.v1");
        }
      } else {
        // Keep the default native execution boundary until a Machine has an explicit delegation.
        requireExecution(!req.hostId||req.hostId===this.ledger.localId,"EXECUTION_FENCED","跨主机执行需要对应的 Machine 服务授权");
        req.hostId=this.ledger.localId;
      }
    }
    const bytes=canonicalBytes(JSON.parse(JSON.stringify(request)));
    const id=digestBytes(bytes);
    requireExecution(await this.options.blob.put(bytes,id)===id);
    const spec:ExecutionSpec={taskId,releaseId:executionId(input.releaseId),scope,action:"machine.call",inputs:[source,id],
      recoveryClass:checkpoint?"checkpointable":placement?"migratable":"host_bound",requirements:req,
      ...(placement&&{placement}),
      ...(input.machineId&&{machineId:input.machineId}),...(serviceGrantVersion!==undefined&&{serviceGrantVersion}),
      ...(input.callerGuard&&{callerGuard:input.callerGuard,runId:executionId(request.caller.runId),unitRunId:executionId(request.caller.unitRunId)}),
      operation:{kind:"machine",entrypoint:input.entrypoint,...(checkpoint&&{checkpoint})}};
    if (active) this.active.set(taskId,active);
    try {
      let task=await this.ledger.submit(spec);
      let deadline=this.clock.monotonic()+210;
      while (!terminal.includes(task.state)||task.state==="result_unknown"&&(placement||task.checkpoint?.format==="mao.machine/1")) {
        // An open arbitration case is a wait for a business decision. Keep the
        // caller and grant guard alive without spending the execution budget.
        if (task.state==="conflict") deadline=this.clock.monotonic()+210;
        if (this.stopped||this.clock.monotonic()>deadline||active&&!await active()) {
          if (task.state==="result_unknown") break;
          await this.cancel(taskId);
          throw new FactoryError("AUTHORED_MACHINE_CALL_ENDED","工位授权失效或等待执行超时");
        }
        if (task.state==="host_bound"||task.state==="paused"&&!checkpoint) {
          throw new FactoryError("EXECUTION_WAITING","等待主机、资源授权或厂长裁决");
        }
        if (task.state==="queued"||!this.remote&&task.state==="allocated") await this.tick();
        await this.clock.sleep(0.1);
        task=(await this.ledger.task(taskId))!;
      }
      requireExecution(task.state!=="result_unknown","AUTHORED_MACHINE_OUTCOME_UNKNOWN","Machine 执行结果待核对");
      requireExecution(task.state==="completed"&&task.result,"AUTHORED_MACHINE_FAILED","Machine 执行失败");
      const result=await this.options.blob.get(task.result);
      requireExecution(digestBytes(result)===task.result);
      const {authority,result:idReceived}=task;
      requireExecution(authority&&idReceived&&hash(spec)===hash(task.spec));
      const specDigest=hash(task.spec);
      return {value:machineValue(result),apply:(commit:(tx:AsyncStateDatabase)=>Promise<boolean>)=>
        this.ledger.applyMachine(authority,specDigest,idReceived,commit)};
    } finally { if (this.active.get(taskId)===active) this.active.delete(taskId); }
  }
  prioritize(resourceId:string, taskId:string,taskIds:string[],txDb?:AsyncStateDatabase,policy?:PriorityPolicy) {
    return this.ledger.prioritize(resourceId,taskId,taskIds,txDb,policy);
  }

  /** Called only after normal administrator authentication and cross-origin write checks. */
  async admin(request:Request):Promise<Response|undefined> {
    const url=new URL(request.url);
    const match=/^\/api\/v1\/(hosts|nodes|capabilities|resource-bindings|allocations|checkpoints)(?:\/([^/]+))?(?:\/([^/]+))?\/?$/.exec(url.pathname);
    if (!match) return;
    const [,group,rawId,action]=match;
    try {
      await this.start();
      const id=rawId?executionId(decodeURIComponent(rawId)):undefined;
      if (request.method==="GET"&&!id) {
        if (group==="hosts"||group==="nodes"||group==="capabilities") {
          const hosts=await this.ledger.hosts();
          return json({remote:this.remote,items:group==="hosts"?hosts.map(host=>({...host,current:host.hostId===this.ledger.localId})):hosts.map(host=>group==="nodes"?
            {nodeId:host.nodeId,hostId:host.hostId,state:host.state,nodeGeneration:host.nodeGeneration,connectionGeneration:host.connectionGeneration,
              version:host.version,lastSeen:host.lastSeen}:{hostId:host.hostId,...host.capability})});
        }
        if (group==="resource-bindings") return json({items:await this.ledger.bindings()});
        const taskId=url.searchParams.get("taskId"),resourceId=url.searchParams.get("resourceId"),runId=url.searchParams.get("runId");
        if(group==="allocations"&&url.searchParams.get("offline")==="true") return json({items:await this.ledger.offlineHistory(executionId(taskId))});
        const tasks=(await this.ledger.tasks(url.searchParams.get("state")??undefined))
          .filter(t=>(!taskId||t.spec.taskId===taskId)&&(!runId||t.spec.runId===runId)
            &&(!resourceId||"execution:"+(t.waitingFor??t.authority?.hostId)===resourceId));
        return json({items:group==="checkpoints"?tasks.flatMap(t=>t.checkpoint?[t.checkpoint]:[]):await restoredAllocations(this.commands,tasks)});
      }
      if (request.method!=="POST") return json({code:"EXECUTION_METHOD"},405);
      const input=await body(request);
      if (group==="hosts"&&id==="invitations"&&!action) {
        requireExecution(this.remote,"EXECUTION_LOCAL_ONLY","请先启用远程执行");
        return json(await this.ledger.invite(),201);
      }
      if (group==="hosts"&&id&&action==="scope") return json(await this.ledger.setHomeScope(id,input));
      if (group==="hosts"&&id&&action) {
        const host=await this.ledger.hostAction(id,action);
        if (host.state==="revoked") this.sockets.get(id)?.close(1008,"revoked");
        if (action==="resume"&&host.state==="ready")await this.tick();
        return json(host);
      }
      if (group==="resource-bindings"&&!id) return json(await this.ledger.bind(input),201);
      if (group==="resource-bindings"&&id&&action==="check") {
        requireExecution(Object.keys(input).every(k=>["scope","requestId","expectedVersion"].includes(k)));
        const grant=(await this.ledger.bindings()).find(b=>b.resourceId===id);
        requireExecution(grant&&!grant.revoked&&grant.version===input.expectedVersion&&grant.scope===input.scope
          &&(grant.kind==="browser"&&grant.action==="browser.check"||grant.kind==="git"&&grant.action==="git.read"),
          "EXECUTION_FENCED","请重新核对资源授权");
        return json(await this.invoke({service:{service:grant.kind},resourceId:id,scope:grant.scope,expectedVersion:grant.version,
          requestId:executionId(input.requestId),payload:{operation:grant.action},signal:request.signal}));
      }
      if (group==="resource-bindings"&&id&&action==="revoke") return json(await this.ledger.revoke(id,input.expectedVersion));
      if (group==="allocations"&&id&&action==="release") {
        requireExecution(input.outcome==="stopped"&&typeof input.evidenceRef==="string"&&input.evidenceRef.startsWith("cas://"));
        const proof=digest(input.evidenceRef.slice(6));
        requireExecution(await this.options.blob.head(proof),"TRANSFER_MISSING","没有可核对的停止凭据");
        const task=await this.ledger.releaseStopped(id,executionId(input.allocationId),input.evidenceRef);
        await this.tick();
        return json(task);
      }
      if (group==="allocations"&&id&&action==="reconcile") {
        if(input.reviewId!==undefined) {
          requireExecution(this.commands,"EXECUTION_FENCED","请通过管理入口核对历史任务");
          return json(await reviewRestoredAllocation(this.commands,this.options.blob,id,input));
        }
        requireExecution(input.outcome==="not_applied"&&typeof input.evidenceRef==="string"&&input.evidenceRef.startsWith("cas://"));
        const proof=digest(input.evidenceRef.slice(6));
        requireExecution(await this.options.blob.head(proof),"TRANSFER_MISSING","没有可核对的恢复凭据");
        const task=await this.ledger.reconcile(id,executionId(input.allocationId),
          input.checkpointId===undefined?undefined:executionId(input.checkpointId),input.evidenceRef);
        await this.tick();
        return json(task);
      }
      if (group==="allocations"&&id&&action) {
        const task=action==="cancel"?await this.cancel(id):await this.ledger.control(id,action);
        if (action==="resume") await this.tick();
        return json(task);
      }
      if (group==="allocations"&&!id) {
        if(input.offline!==undefined) requireExecution((input.operation===undefined||input.operation==="verify")
          &&(this.remote||input.offline===false),"EXECUTION_OFFLINE_FORBIDDEN","离线计算仅支持远程节点的内置文件核验");
        const spec=input.operation==="snapshot"?snapshotSpec(input):newProbe(input);
        if(spec.offlineSeconds) requireExecution(spec.requirements.hostId!==this.ledger.localId
          &&(input.effects===undefined||Array.isArray(input.effects)&&!input.effects.length),
          "EXECUTION_OFFLINE_FORBIDDEN","离线校验仅支持无外部操作的远程任务");
        for (const key of spec.inputs) requireExecution(await this.options.blob.head(key),"TRANSFER_MISSING","文件不存在");
        await this.ledger.submit(spec);
        await this.tick();
        return json(await this.ledger.task(spec.taskId),202);
      }
      return json({code:"EXECUTION_NOT_FOUND"},404);
    } catch(error) {return failed(error);}
  }

  private async identify(request:Request) {
    const auth=/^Bearer ([a-f0-9]{64})$/.exec(request.headers.get("authorization")??"");
    requireExecution(auth,"NODE_AUTH_INVALID","需要执行节点身份");
    return this.ledger.authenticate(executionId(request.headers.get("x-mao-host")),auth[1]);
  }
  async node(request:Request,transferAuthorized?:()=>void):Promise<Response> {
    if (!this.remote||this.stopped) return new Response(null,{status:404});
    const path=new URL(request.url).pathname.slice("/api/node/v1/".length);
    try {
      await this.start();
      if (request.method==="POST") {
        if (path==="pair") return json(await this.ledger.enroll(await body(request)),201);
        if (path==="challenge") return json(await this.ledger.challenge(executionId((await body(request)).hostId)));
        if (path==="connect") return json(await this.ledger.connect(await body(request)));
      }
      const owner=await this.identify(request);
      if(request.method==="PUT"&&path==="offline") {
        await this.ledger.observeOffline(owner,await body(request));
        return new Response(null,{status:204});
      }
      const task=await this.ledger.task(executionId(request.headers.get("x-mao-task")));
      requireExecution(task?.authority&&task.authority.allocationId===request.headers.get("x-mao-allocation"),"NODE_AUTH_INVALID","任务分配无效");
      const authority=task.authority;
      if (request.method==="PUT"&&path==="receipt") {
        requireExecution(authority.hostId===owner.hostId&&(task.spec.operation.kind==="machine"||task.spec.operation.kind==="host")&&
          (task.state==="completed"||task.state==="result_unknown"),"EXECUTION_FENCED","没有待核对的执行结果");
        const bytes=await limited(request,resultLimit);
        const id=digestBytes(bytes);
        requireExecution(id===request.headers.get("x-mao-result")&&(!task.result||task.result===id));
        if(task.spec.operation.kind==="host")hostResult(task.spec.operation,bytes);
        else machineValue(bytes);
        if (task.state==="result_unknown") requireExecution(await this.options.blob.put(bytes,id)===id);
        await this.ledger.observeReceipt(owner,authority.taskId,authority.allocationId,id);
        return new Response(null,{status:204});
      }
      bound(owner,authority);
      const read=/^objects\/(sha256:[a-f0-9]{64})(?:\/(\d+))?$/.exec(path);
      if (read&&request.method==="GET") {
        requireExecution(readable(task,read[1]),"NODE_AUTH_INVALID","任务未授权此输入");
        await this.ledger.inspect(authority);
        if(read[2]===undefined)transferAuthorized?.();
        const response=await this.objects.fetch(read[1],read[2]===undefined?undefined:Number(read[2]),request.headers.get("range"));
        await this.ledger.inspect(authority);
        return response;
      }
      const upload=/^uploads\/(prepare|seal|\d{1,4})$/.exec(path);
      if(upload&&request.method==="PUT") {
        const step=upload[1]==="prepare"||upload[1]==="seal"?upload[1]:Number(upload[1]);
        requireExecution(task.spec.operation.kind==="snapshot"&&task.state==="running","EXECUTION_FENCED","没有授权文件上传");
        await this.ledger.inspect(authority);
        if(step==="seal")transferAuthorized?.();
        const bytes=step==="seal"?new Uint8Array():await limited(request,step==="prepare"?frameLimit:executionChunkSize);
        if(step==="seal"&&request.headers.get("accept")===sealStream)
          return sealResponse(()=>this.uploads.receive(authority,step,bytes));
        return json(await this.uploads.receive(authority,step,bytes));
      }
      if (request.method==="PUT"&&path==="checkpoint") {
        await this.checkpoint(authority,await limited(request,resultLimit));
        return new Response(null,{status:204});
      }
      if (request.method==="PUT"&&path==="result") {
        await this.output(authority,await limited(request,resultLimit));
        return new Response(null,{status:204});
      }
      return new Response(null,{status:404});
    } catch(error) {return failed(error);}
  }

  async upgrade(request:Request,server:UpgradeServer) {
    if (!this.remote||this.stopped) return new Response(null,{status:404});
    try {
      await this.start();
      const owner=await this.identify(request);
      let ws:ViewerSocket|undefined;
      let timer:ReturnType<typeof setInterval>|undefined;
      let prior=Promise.resolve();
      let sent=0,received=0;
      let polling=false;
      const offered=new Set<string>();
      const send=(type:string,data:unknown,messageId?:string)=>{
        const encoded=wire(owner,++sent,type,data,messageId);
        if (Buffer.byteLength(encoded)>frameLimit||!ws||ws.getBufferedAmount()>2*frameLimit||!ws.send(encoded)) ws?.close(1013,"backpressure");
      };
      const poll=async()=>{
        if (polling||!ws) return;
        polling=true;
        try {
          for (const task of await this.ledger.offers(owner)) {
            if (task.state==="cancelling"||task.hold) {
              send("cancel",task.authority);
            } else if (!offered.has(task.authority!.allocationId)) {
              offered.add(task.authority!.allocationId);
              send("task.offer",workerView(task));
            }
          }
        } catch { ws?.close(1008,"fenced"); }
        finally { polling=false; }
      };
      const receive=async(raw:string|Uint8Array)=>{
        requireExecution(typeof raw==="string"&&Buffer.byteLength(raw)<=frameLimit);
        const frame=JSON.parse(raw);
        requireExecution(record(frame)&&frame.protocol===executionProtocol&&frame.sequence===received+1);
        bound(owner,frame as ExecutionAuthority);
        received++;
        const messageId=executionId(frame.messageId);
        const {type,payload}=frame;
        requireExecution(record(payload));
        try {
          if (type==="heartbeat"||type==="capability.report") {
            const state=await this.ledger.heartbeat(owner,payload.capability?capacity(payload.capability):undefined,
              {sequence:received,signature:payload.signature});
            send("ack",{state},messageId);
          } else {
            const authority=payload.authority as ExecutionAuthority;
            bound(owner,authority);
            const event=String(type).replace(/^(task\.|result\.|checkpoint\.)/,"") as TaskOperation;
            const task=await this.update(event,authority,payload.detail as number|string);
            if (event==="accept"||event==="reject") offered.delete(authority.allocationId);
            send("ack",workerView(task),messageId);
          }
          await poll();
        } catch(error) {
          send("error",{code:error instanceof FactoryError?error.code:"EXECUTION_UNAVAILABLE"},messageId);
          if (type==="heartbeat") ws?.close(1008,"fenced");
        }
      };
      const data={executor:true,viewer:{
        open:(socket:ViewerSocket)=>{
          ws=socket;
          prior=this.ledger.activate(owner).then(async state=>{
            if (!ws||this.stopped) {
              ws?.close(1001,"shutdown");
              await this.ledger.disconnect(owner);
              return;
            }
            this.sockets.get(owner.hostId)?.close(1000,"replaced");
            this.sockets.set(owner.hostId,socket);
            send("welcome",{heartbeatMs,frameLimit,state});
            timer=setInterval(()=>{void poll();},1000);
            await poll();
          }).catch(()=>{ws?.close(1008,"fenced");});
        },
        receive:(raw:string|Uint8Array)=>{prior=prior.then(()=>receive(raw)).catch(()=>{ws?.close(1008,"invalid message");});},
        refresh:()=>{void poll();},
        close:()=>{
          clearInterval(timer);
          if (this.sockets.get(owner.hostId)===ws) {
            this.sockets.delete(owner.hostId);
            if (!this.stopped) void this.ledger.disconnect(owner).catch(()=>undefined);
          }
          ws=undefined;
        },
      }};
      if (!server.upgrade(request,{data,headers:{}})) return new Response(null,{status:400});
      return undefined;
    } catch(error) {return failed(error);}
  }
}
