import { createPrivateKey, generateKeyPairSync, sign } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdir, open, readFile, readdir, rename, rm } from "node:fs/promises";
import { hostname } from "node:os";
import { join, resolve } from "node:path";
import { FactoryError } from "./legacy/errors";
import { canonicalBytes, digestBytes, randomUuid, SystemClock } from "./legacy/foundation";
import { capacity, executionId, executionProtocol, executionVersion, frameLimit, heartbeatMs, localCapacity, record, requireExecution,
  type Allocation, type Capacity, type ExecutionAuthority, type Owner } from "./execution-model";
import { serviceCapability, type HostHandlers } from "./host-service";
import { OwnerResources } from "./owner-resources";
import { ChunkSlots,ExecutionCache } from "./execution-transfer";
import { transferBackoff,TransferBudget } from "./execution-bandwidth";
import { offlineCapability, OfflineJournal } from "./execution-offline";
import { readSeal, sealStream, uploadSnapshot, type SnapshotFiles } from "./execution-upload";
import { ExecutionWorker, resultLimit } from "./execution-worker";

type Identity={hostId:string;address:string;publicKey:string;privateKey:string};
type NodeOptions={services?:HostHandlers;root:string;address:string;name?:string;capability?:Capacity;cacheBytes?:number;files?:SnapshotFiles};
type Auth={owner:Owner;access:string;state:string};
type Pending={resolve:(value:Allocation)=>void;reject:(reason:Error)=>void;timer:ReturnType<typeof setTimeout>};
const closed=()=>new FactoryError("NODE_DISCONNECTED","执行节点连接已断开");
function signed(data:Record<string,unknown>,key:string) {
  return {...data,signature:sign(null,canonicalBytes(data),createPrivateKey(key)).toString("base64")};
}
function endpoint(address:string) {
  const url=new URL(address);
  const loopback=["127.0.0.1","localhost","[::1]"].includes(url.hostname);
  requireExecution((url.protocol==="https:"||loopback&&url.protocol==="http:")&&!url.search&&!url.hash&&!url.username&&!url.password&&url.pathname==="/",
    "NODE_ADDRESS_INVALID","远程执行需要可信的 HTTPS 管理地址");
  return url.origin+"/api/node/v1/";
}
const hostHeaders=({owner,access}:Auth,authority?:ExecutionAuthority):Record<string,string>=>({
  "x-mao-host":owner.hostId,authorization:"Bearer "+access,
  ...(authority&&{"x-mao-task":authority.taskId,"x-mao-allocation":authority.allocationId}),
});

export class ExecutionNode {
  private readonly services:HostHandlers;
  private readonly endpoint:string;
  private readonly root:string;
  private readonly cache:ExecutionCache;
  private readonly identityFile:string;
  private readonly nodeId=randomUuid();
  private socket?:WebSocket;
  private worker?:ExecutionWorker;
  private readonly detached=new Set<ExecutionWorker>();
  private readonly offline:OfflineJournal;
  private online?:Auth;
  private done?:Promise<void>;
  private stopped=false;
  private readonly cap:Capacity;
  private readonly clock=new SystemClock();
  private readonly shutdown=new AbortController();
  constructor(private options:NodeOptions) {
    this.endpoint=endpoint(options.address);
    this.root=resolve(options.root);
    this.identityFile=join(this.root,"identity.json");
    this.offline=new OfflineJournal(this.root);
    const budget=TransferBudget.configured(process.env.MAO_NODE_TRANSFER_MIB_PER_SECOND);
    this.cache=new ExecutionCache(join(this.root,"cache"),options.cacheBytes,new ChunkSlots(budget));
    this.cap=capacity(options.capability??localCapacity());
    delete this.cap.ownerResources;
    if(!this.cap.capabilities.includes(offlineCapability)) this.cap.capabilities.push(offlineCapability);
    this.services={...options.services};
    if(!this.services.harness&&existsSync(join(this.root,"harness.json")))
      this.services.harness=async(...args)=>(await import("./remote-harness")).executeRemoteHarness(...args);
    if(!this.services.browser&&existsSync(join(this.root,"browser.json")))
      this.services.browser=async(...args)=>(await import("./host-browser")).executeHostBrowser(...args);
    if(!this.services.git&&existsSync(join(this.root,"git.json")))
      this.services.git=async(...args)=>(await import("./host-git")).executeHostGit(...args);
    for(const key of ["git","browser","harness"] as const) {
      const name=serviceCapability(key);
      this.cap.capabilities=this.cap.capabilities.filter(c=>c!==name);
      if(this.services[key]) this.cap.capabilities.push(name);
    }
    if ((options.files||process.env.MAO_NODE_FILES)&&!this.cap.capabilities.includes("cas.snapshot")) this.cap.capabilities.push("cas.snapshot");
  }
  private async post(path:string,data:unknown) {
    const request=()=>fetch(this.endpoint+path,{method:"POST",headers:{"content-type":"application/json"},
      body:JSON.stringify(data),signal:AbortSignal.timeout(20_000),redirect:"error",keepalive:false});
    // A stale pooled connection can reset during a long rolling upgrade. Only
    // the replaceable challenge may be retried without proving a prior outcome.
    const response=await request().catch(error=>{
      if(path==="challenge"&&error?.code==="ECONNRESET") return request();
      throw error;
    });
    if (!response.ok) {
      if (response.status>=500||response.status===429) throw closed();
      const data=await response.json().catch(()=>undefined);
      if (record(data)&&data.code==="NODE_NOT_DRAINED") throw new FactoryError("NODE_NOT_DRAINED","升级前请排空主机");
      throw new FactoryError("NODE_AUTH_INVALID","执行主机未获批准或授权已失效，请核对配对状态。撤销后请使用新的身份目录重新配对");
    }
    return response.json();
  }
  async pair(invitation:string) {
    requireExecution(!existsSync(this.identityFile),"NODE_ALREADY_PAIRED","节点身份已存在");
    const {publicKey,privateKey}=generateKeyPairSync("ed25519",{publicKeyEncoding:{type:"spki",format:"pem"},privateKeyEncoding:{type:"pkcs8",format:"pem"}});
    const name=this.options.name??hostname();
    mkdirSync(this.root,{recursive:true,mode:0o700});
    const response=await this.post("pair",{...signed({invitation,publicKey,name},privateKey),capability:this.cap}) as {hostId:string;state:string};
    const hostId=executionId(response.hostId);
    writeFileSync(this.identityFile,JSON.stringify({hostId,address:this.endpoint,publicKey,privateKey}),{encoding:"utf8",mode:0o600,flag:"wx"});
    return {hostId,state:response.state};
  }
  private async authenticate(upgrade:boolean) {
    let identity:Identity;
    try {
      identity=JSON.parse(readFileSync(this.identityFile,"utf8"));
      executionId(identity.hostId);
      requireExecution(createPrivateKey(identity.privateKey).asymmetricKeyType==="ed25519");
    } catch {
      throw new FactoryError("NODE_IDENTITY_INVALID","本机缺少有效设备身份，请核对 MAO_NODE_ROOT 并先配对");
    }
    const {hostId,address,privateKey}=identity;
    requireExecution(address===this.endpoint,"NODE_ADDRESS_INVALID","节点已绑定其他管理地址");
    const resources=new OwnerResources(this.root,hostId,privateKey,this.services);
    this.cap.ownerResources=await resources.report();
    const {challenge}=await this.post("challenge",{hostId}) as {challenge:string};
    const authorization=await this.post("connect",signed({hostId,nodeId:this.nodeId,version:executionVersion,
      protocol:executionProtocol,challenge,capability:this.cap,...(upgrade&&{upgrade:true})},privateKey)) as Auth;
    if (upgrade) requireExecution(authorization.state==="draining","NODE_NOT_DRAINED","升级前请排空主机");
    requireExecution(authorization.owner.hostId===hostId&&authorization.owner.nodeId===this.nodeId);
    return {authorization,resources,privateKey};
  }

  private receiptFile(id:string) {
    requireExecution(/^[a-f0-9-]{36}$/.test(id));
    return join(this.root,"receipts",id+".json");
  }
  private async put(path:string,bytes:Uint8Array,headers:Record<string,string>,signal:AbortSignal) {
    const budget=this.cache.slots.budget;
    const url=this.endpoint+path;
    if(!budget||!bytes.length)return fetch(url,{method:"PUT",headers,signal,redirect:"error",body:bytes as BodyInit});
    const attempt=new AbortController();
    try {
      return await fetch(url,{method:"PUT",headers,signal,redirect:"error",
        body:budget.body(bytes,AbortSignal.any([signal,attempt.signal]))});
    } finally {
      // Never leave a cancelled, failed or early-rejected sender in the FIFO.
      attempt.abort();
    }
  }
  private async prepareReceipt(authority:ExecutionAuthority,bytes:Uint8Array) {
    const file=this.receiptFile(authority.allocationId),temp=file+"."+randomUuid()+".part";
    await mkdir(join(this.root,"receipts"),{recursive:true,mode:0o700});
    try {
      const output=await open(temp,"wx",0o600);
      try {
        await output.writeFile(canonicalBytes({allocationId:authority.allocationId,taskId:authority.taskId,
          hostId:authority.hostId,digest:digestBytes(bytes),body:Buffer.from(bytes).toString("base64")}));
        await output.sync();
      } finally {await output.close();}
      await rename(temp,file);
    } finally {await rm(temp,{force:true});}
  }
  private async reconcileReceipts(auth:Auth) {
    const root=join(this.root,"receipts");
    if (!existsSync(root)) return;
    for (const name of await readdir(root)) {
      this.shutdown.signal.throwIfAborted();
      if (!/^[a-f0-9-]{36}\.json$/.test(name)) continue;
      const file=join(root,name);
      try {
        const pending=JSON.parse(await readFile(file,"utf8"));
        requireExecution(pending.hostId===auth.owner.hostId&&this.receiptFile(pending.allocationId)===file);
        const bytes=Buffer.from(pending.body,"base64");
        requireExecution(bytes.length<=resultLimit&&digestBytes(bytes)===pending.digest);
        const response=await this.put("receipt",bytes,{...hostHeaders(auth),"x-mao-task":executionId(pending.taskId),
          "x-mao-allocation":pending.allocationId,"x-mao-result":pending.digest},
          AbortSignal.any([AbortSignal.timeout(10_000),this.shutdown.signal]));
        if (response.status===204) await rm(file,{force:true});
      } catch {
        // Preserve corruption or missing acknowledgement for explicit local inspection.
        continue;
      }
    }
  }
  private flushOffline() {
    if(!this.online||this.stopped) return;
    void this.offline.flush(this.online.owner.hostId,async proof=>{
      const auth=this.online;
      if(!auth||this.stopped) return false;
      const response=await fetch(this.endpoint+"offline",{method:"PUT",body:JSON.stringify(proof),redirect:"error",
        headers:{...hostHeaders(auth),"content-type":"application/json"},signal:AbortSignal.timeout(10_000)});
      return response.status===204;
    });
  }
  async start(upgrade=false) {
    requireExecution(!this.socket&&!this.stopped);
    const {authorization:auth,resources,privateKey}=await this.authenticate(upgrade);
    if (!upgrade) await this.reconcileReceipts(auth);
    requireExecution(!this.stopped);
    const WebSocketClient=WebSocket as unknown as new (url:string, options:{headers:Record<string,string>})=>WebSocket;
    const ws=new WebSocketClient(this.endpoint.replace(/^http/,"ws")+"socket",{headers:hostHeaders(auth)});
    this.socket=ws;
    const pending=new Map<string,Pending>();
    let sent=0,received=0,lost=false;
    // A heartbeat or checkpoint timeout can reject its promise before onclose.
    // Mark eligible running verifications offline synchronously before rejection.
    const loseTransport=()=>{
      if(lost)return;
      lost=true;
      if(this.online===auth)this.online=undefined;
      if(!this.stopped)void worker.disconnect();
      ws.close(4001,"transport unavailable");
    };
    const send=(type:string,payload:unknown)=>new Promise<Allocation>((resolve,reject)=>{
      const messageId=randomUuid();
      const frame=JSON.stringify({protocol:executionProtocol,...auth.owner,type,payload,messageId,sequence:++sent});
      if(lost||this.stopped){reject(closed());return;}
      if(Buffer.byteLength(frame)>frameLimit){ws.close(1008,"invalid control frame");reject(closed());return;}
      if(ws.readyState!==WebSocket.OPEN||ws.bufferedAmount>2*frameLimit){
        loseTransport();reject(closed());return;
      }
      const timer=setTimeout(()=>{pending.delete(messageId);loseTransport();reject(closed());},20_000);
      pending.set(messageId,{resolve,reject,timer});
      try {ws.send(frame);}
      catch {clearTimeout(timer);pending.delete(messageId);loseTransport();reject(closed());}
    });
    const worker=new ExecutionWorker(join(this.root,"work"),{
      service:kind=>{const run=this.services[kind];return run?{root:this.root,run,check:resources.check.bind(resources)}:undefined;},
      prepareOutput:(authority,bytes)=>this.prepareReceipt(authority,bytes),
      offline:async proof=>{await this.offline.save(proof);this.flushOffline();},
      detached:()=>[...this.detached].flatMap(worker=>worker.detached()),
      snapshot:(task,signal)=>uploadSnapshot(task,signal,async(step,bytes)=>{
        const response=await this.put("uploads/"+step,bytes,
          {...hostHeaders(auth,task.authority),...(step==="seal"&&{accept:sealStream})},signal);
        if (response.status>=500||response.status===429) throw new Error("upload interrupted");
        requireExecution(response.ok,"TRANSFER_DENIED","上传授权失效或文件校验失败");
        if(step==="seal"&&response.status===202)return readSeal(response);
        return await response.json() as NonNullable<Allocation["upload"]>;
      },this.options.files,this.cache.slots),
      update:async(event,authority,detail)=>{
        const result=await send("task."+event,{authority,detail});
        if (event==="complete"&&(result.spec.operation.kind==="machine"||result.spec.operation.kind==="host")) {
          await rm(this.receiptFile(authority.allocationId),{force:true}).catch(()=>undefined);
        }
        return result;
      },
      input:async(authority,id,signal)=>{
        for(let retry=0;;retry++) {
          signal.throwIfAborted();
          try {
            return await this.cache.obtain(id,async(part,range)=>{
              const url=this.endpoint+"objects/"+id+(part===undefined?"":"/"+part);
              const headers=hostHeaders(auth,authority);
              if(range)headers.range=range;
              const response=await fetch(url,{headers,redirect:"error",signal});
              if(response.status>=500||response.status===429) {
                await response.body?.cancel().catch(()=>undefined);
                throw new Error("download interrupted");
              }
              return response;
            },signal);
          } catch(error) {
            // A corrupt or denied input must never be retried under the same grant.
            if(signal.aborted||error instanceof FactoryError||retry>=10) throw error;
            await transferBackoff(retry,signal);
          }
        }
      },
      checkpoint:async(authority,bytes,signal)=>{
        const response=await this.put("checkpoint",bytes,hostHeaders(auth,authority),signal);
        requireExecution(response.ok,"MACHINE_CHECKPOINT_INVALID","检查点尚未封存");
      },
      output:async(authority,bytes,signal)=>{
        const response=await this.put("result",bytes,hostHeaders(auth,authority),signal);
        requireExecution(response.ok,"EXECUTION_RESULT_REJECTED","未确认执行回执");
      },
    },()=>this.cap);
    this.worker=worker;
    let disconnected!:()=>void;
    this.done=new Promise<void>(resolve=>{disconnected=resolve;});
    return new Promise<Owner>((resolve,reject)=>{
      const opening=setTimeout(()=>{ws.close();reject(closed());},20_000);
      let heartbeat:ReturnType<typeof setInterval>|undefined;
      ws.onmessage=event=>{
        if(lost)return;
        try {
          requireExecution(typeof event.data==="string"&&Buffer.byteLength(event.data)<=frameLimit);
          const frame=JSON.parse(event.data);
          requireExecution(record(frame)&&frame.protocol===executionProtocol&&frame.sequence===++received&&frame.nodeId===this.nodeId
            &&frame.connectionGeneration===auth.owner.connectionGeneration&&frame.authorityEpoch===auth.owner.authorityEpoch);
          const id=executionId(frame.messageId);
          if (frame.type==="welcome"&&received===1) {
            clearTimeout(opening);
            if(!upgrade) {this.online=auth;this.flushOffline();}
            heartbeat=setInterval(()=>{
              void resources.report().then(ownerResources=>{
                this.cap.ownerResources=ownerResources;
                const {signature}=signed({owner:auth.owner,sequence:sent+1,ownerResources},privateKey);
                return send("heartbeat",{capability:{...this.cap,cache:this.cache.cached()},signature});
              }).then(()=>this.flushOffline()).catch(()=>ws.close());
            },heartbeatMs);
            resolve(auth.owner);
          } else if (frame.type==="task.offer") {
            const task=frame.payload as Allocation;
            requireExecution(task.authority?.hostId===auth.owner.hostId&&task.authority.nodeId===this.nodeId&&
              task.authority.connectionGeneration===auth.owner.connectionGeneration&&task.authority.authorityEpoch===auth.owner.authorityEpoch);
            const release=this.cache.retain(task.checkpoint?.stateDigest?[...task.spec.inputs,task.checkpoint.stateDigest]:task.spec.inputs);
            void worker.offer(task).finally(release).catch(()=>undefined);
          } else if (frame.type==="cancel"&&record(frame.payload)) {
            void worker.cancel(frame.payload as ExecutionAuthority).catch(()=>undefined);
          }
          else {
            const promise=pending.get(id);
            if (!promise) return;
            pending.delete(id);clearTimeout(promise.timer);
            if (frame.type==="ack") promise.resolve(frame.payload as Allocation);
            else promise.reject(new FactoryError("EXECUTION_FENCED","执行许可已过期"));
          }
        } catch {ws.close(1008,"invalid control frame");}
      };
      ws.onerror=()=>{loseTransport();reject(closed());};
      ws.onclose=event=>{
        lost=true;
        clearTimeout(opening);clearInterval(heartbeat);
        if(this.online===auth) this.online=undefined;
        const closing=this.stopped||event.code===1000||event.code===1008?worker.close():worker.disconnect();
        if(worker.detached().length) {
          this.detached.add(worker);
          void worker.idle().finally(()=>this.detached.delete(worker));
        }
        for (const {timer,reject} of pending.values()) {clearTimeout(timer);reject(closed());}
        pending.clear();
        reject(closed());
        void closing.finally(()=>{
          if(this.socket===ws) this.socket=undefined;
          disconnected();
        });
      };
    });
  }

  /** The node initiates every connection and never accepts inbound management traffic. */
  async serve() {
    let backoff=1;
    while (!this.stopped) {
      try {
        await this.start();
        backoff=1;
        await this.done;
      } catch (error) {
        if (error instanceof FactoryError&&["NODE_ADDRESS_INVALID","NODE_IDENTITY_INVALID","NODE_AUTH_INVALID"].includes(error.code)) throw error;
      }
      if (this.stopped) break;
      const jitter=Number.parseInt(randomUuid().slice(0,2),16)/255;
      await this.clock.sleep(Math.min(60,backoff*(1+jitter/2)));
      backoff=Math.min(60,backoff*2);
    }
  }
  async close() {
    this.stopped=true;
    this.shutdown.abort();
    this.socket?.close(1000,"shutdown");
    await Promise.allSettled([this.worker?.close(),...[...this.detached].map(worker=>worker.close())]);
    await this.done;
  }
}
