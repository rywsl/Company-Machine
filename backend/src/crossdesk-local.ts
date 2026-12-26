import { digestBytes, randomUuid, SystemClock, type Clock } from "./legacy/foundation";
import { FactoryError } from "./legacy/errors";
import { crossDeskProtocol, type CrossDeskRelease } from "./crossdesk-release";
import type { BrowserInput } from "./managed-browser";
import { CrossDeskApplicationCatalog } from "./crossdesk-application-catalog";
import type { Action, Obj, Provider } from "./capabilities/common";

const unavailable = () => new FactoryError("CROSSDESK_UNAVAILABLE", "此桌面连接已失效或未获授权");
const accountId = "::mao-desktop";
export function desktopPlatformTitle(platform = process.platform) {
  return platform === "darwin" ? "macOS" : platform === "linux" ? "Linux" : platform === "win32" ? "Windows" : platform;
}
export type ControlGeometry={role:string;box:number[];enabled:boolean;checked?:boolean};
export type CheckboxEnable={type:"enable_checkbox";box:[number,number,number,number]};
type Reply = { status?:string; elements?:unknown; ok:boolean; epoch:number; writer?:string; frame?:number; format?:string; width?:number; height?:number; pixels?:string };
export type DesktopFrame = { elements?:ControlGeometry[]; width:number; height:number; frame:number; pixels:Uint8Array; generation:string };
export type DesktopCommand = (op:string, args:Record<string,unknown>) => Promise<Reply>;
export type DesktopTab = {accountId:string; id:string; title:string; url:string; desktop:true};
/** Workbench-facing contract shared by local and clustered CrossDesk desktops. */
export type DesktopControl = {
  onChange(callback:()=>void):void;
  status():string;
  tab():DesktopTab|undefined;
  tabs?():DesktopTab[];
  select?(account:string,tab:string):DesktopControl;
  matches(account:string,tab:string):boolean;
  controlStatus(account?:string,tab?:string):string;
  frame():Promise<DesktopFrame>;
  checkHumanControl(account:string,tab:string,token:string):void;
  claim(account:string,tab:string,current:()=>Promise<boolean>):Promise<{token:string}>;
  renew(account:string,tab:string,token:string):void;
  finishControl(account:string,tab:string,token:string,mode:"pause"|"clear"|"handback",current?:()=>Promise<boolean>):Promise<void>;
  input(account:string,tab:string,token:string,value:BrowserInput,current:()=>Promise<boolean>):Promise<unknown>;
  applicationCatalog?: CrossDeskApplicationCatalog;
  applicationBinding?: () => DesktopApplicationBinding;
  relay?(request:Record<string,unknown>):Promise<Record<string,unknown>>;
  enable():Promise<void>;
  disable(failed?:boolean):Promise<void>;
};
type Agent = { id: string; generation: string; epoch: number; live: () => Promise<boolean>; revoke: () => void };
export type DesktopObservation={input:{width:number;height:number;rgb:Uint8Array};sourceSequence:number;sourceGeneration:string;
  independent:true;elements:ControlGeometry[]};
export type DesktopBinding = {
  observe(generation:string,epoch:number,live:()=>Promise<boolean>):Promise<DesktopObservation>;
  source: () => {surfaceId:string; sourceGeneration:string; controlDomain:string; authorityEpoch:number} | undefined;
  open: (generation:string, authorityEpoch:number, live:()=>Promise<boolean>, revoke:()=>void) => Promise<{
    read(): Promise<DesktopObservation>;
    dispatch(input:BrowserInput|CheckboxEnable, beforeInput:()=>void): Promise<boolean>;
    close():Promise<void>;
  }>;
  /** Optional host-owned application MCP discovery over the CrossDesk pipe. */
  applicationCatalog?: CrossDeskApplicationCatalog;
  registerApplicationProvider?: (applicationId:string, provider:Provider, revision:string, generation?:string)=>void;
  clearApplicationProvider?: (applicationId:string)=>void;
};
export type DesktopApplicationBinding = DesktopBinding & {
  operate:<T>(generation:string, authorityEpoch:number, action:()=>Promise<T>)=>Promise<T>;
};
export type DesktopRuntimeFactory = (binding:DesktopBinding) => import("./perception-runtime").PerceptionRuntime;

type ApplicationProviderRequest = (request: Record<string, unknown>) => Promise<Record<string, unknown>>;
type Pipe = {
  send: DesktopCommand;
  close(): Promise<void>;
  exited: Promise<unknown>;
  /** Install the parent-side provider callback before the host is bound. */
  setApplicationProvider?(handler: ApplicationProviderRequest): void;
};
export type RuntimeLifecycleDetails = {
  configurationRef?: string;
  releaseId?: string;
  incidentId?: string;
  reason?: string;
};
type RuntimeLifecycleHook = (type: "start" | "ready" | "degrade" | "stop" | "stopped", details?: RuntimeLifecycleDetails) => Promise<unknown>;
type DeviceLease = Pick<import("./crossdesk-device-lease").CrossDeskDeviceLease, "start" | "stop">;

export function startCrossDesk(executable:string): Pipe {
  const env: Record<string,string> = {};
  for (const key of ["SystemRoot","WINDIR","TMP","TEMP"]) if (process.env[key]) env[key] = process.env[key]!;
  const child = Bun.spawn([executable],{stdin:"pipe",stdout:"pipe",stderr:"ignore",env,
    ...(process.platform==="win32" && {windowsHide:true})});
  const reader = child.stdout.getReader();
  const session = randomUuid();
  const target = randomUuid();
  let closed = false;
  let pending = Buffer.alloc(0);
  let applicationProvider: ApplicationProviderRequest | undefined;
  let writes: Promise<void> = Promise.resolve();
  const write = async (message: Record<string, unknown>) => {
    const next = writes.then(async () => {
      if (closed) throw unavailable();
      child.stdin!.write(JSON.stringify(message) + "\n");
      await child.stdin!.flush();
    });
    writes = next.catch(() => undefined);
    await next;
  };
  async function receive() {
    const limit = 96 * 1024 * 1024;
    for (;;) {
      const end = pending.indexOf(10);
      if (end >= 0) {
        const line = pending.subarray(0, end);
        pending = pending.subarray(end + 1);
        if (!line.length) continue;
        let message: Record<string, unknown>;
        try {
          const parsed = JSON.parse(line.toString("utf8"));
          if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("invalid message");
          message = parsed as Record<string, unknown>;
        } catch { throw unavailable(); }
        if (message.type === "application_provider.request") {
          const requestId = message.requestId;
          try {
            if (typeof requestId !== "string" || !requestId || requestId.length > 128 || /[\r\n]/.test(requestId)
              || !applicationProvider) throw new FactoryError("CROSSDESK_APPLICATION_PROVIDER_UNAVAILABLE", "CrossDesk 应用 provider 不可用");
            const result = await applicationProvider(message);
            await write({type:"application_provider.response",requestId,ok:true,
              ...(result.result !== undefined ? {result:result.result} : result)});
          } catch (error) {
            const code = error instanceof FactoryError ? error.code : "CROSSDESK_APPLICATION_PROVIDER_UNAVAILABLE";
            const messageText = error instanceof FactoryError ? error.message : "CrossDesk 应用 provider 不可用";
            if (typeof requestId === "string" && requestId.length <= 128 && !/[\r\n]/.test(requestId))
              await write({type:"application_provider.response",requestId,ok:false,error:code,message:messageText});
          }
          continue;
        }
        return message as Reply;
      }
      if (pending.length > limit) throw unavailable();
      const part = await reader.read();
      if (part.done) throw unavailable();
      pending = Buffer.concat([pending, Buffer.from(part.value)]);
      if (pending.length > limit) throw unavailable();
    }
  }
  async function close() {
    if (!closed) {
      closed = true;
      try { child.stdin!.end(); } catch { /* A disconnected host may have closed its pipe. */ }
      const timer = setTimeout(() => { if (child.exitCode === null) child.kill(9); }, 1500);
      try { await child.exited; } finally { clearTimeout(timer); }
    } else await child.exited;
  }
  return {close,exited:child.exited,setApplicationProvider(handler) { applicationProvider = handler; }, async send(op, args) {
    if (closed) throw unavailable();
    const timer = setTimeout(() => { void close(); }, op === "bind" ? 120000 : 4000);
    try {
      await write({...args,session,target,op});
      const result = await receive();
      if (closed || !result.ok || !Number.isSafeInteger(result.epoch)) throw unavailable();
      return result;
    } finally { clearTimeout(timer); }
  }};
}

export function desktopBitmap(image:DesktopFrame) {
  const scale = Math.min(1, 1280 / image.width, 900 / image.height);
  const width = Math.max(1, Math.floor(image.width*scale)), height = Math.max(1, Math.floor(image.height*scale));
  const bytes = new Uint8Array(54+width*height*4);
  const info = new DataView(bytes.buffer);
  bytes.set([66,77]);
  for (const [offset,value] of [[2,bytes.length],[10,54],[14,40],[18,width],[22,-height],[34,bytes.length-54]]) {
    info.setInt32(offset,value,true);
  }
  info.setUint16(26,1,true);
  info.setUint16(28,32,true);
  const from = new DataView(image.pixels.buffer,image.pixels.byteOffset,image.pixels.byteLength);
  for (let y=0;y<height;y++) {
    const row = Math.floor(y*image.height/height)*image.width;
    for (let x=0;x<width;x++) info.setUint32(54+4*(y*width+x),from.getUint32((row+Math.floor(x*image.width/width))*4));
  }
  return bytes;
}

export function checkboxState(elements:ControlGeometry[],box:CheckboxEnable["box"]) {
  if (!Array.isArray(box) || box.length!==4 || !box.every(Number.isSafeInteger)) return;
  const matches=elements.filter(item=>item.role==="checkbox" && item.box.every((n,i)=>n===box[i]));
  if (matches.length===1 && matches[0].enabled) return matches[0].checked;
}

function wire(input:BrowserInput | {type:"clipboard";action:"paste";text:string}) {
  if (input.type === "text" || input.type === "clipboard" && input.action === "paste") {
    if (typeof input.text !== "string" || !input.text.length || input.text.length > 256 || input.text.includes("\0")) throw unavailable();
    return {type:13,text:input.text};
  }
  if (input.type === "key" && Number.isSafeInteger(input.keyCode) && input.keyCode! > 0 && input.keyCode! < 255) {
    return {type:1,keyboard:{key_value:input.keyCode,flag:input.action === "down" ? 0 : 1}};
  }
  if (input.type !== "mouse" || !input.normalized || ![input.x,input.y].every(n=>Number.isFinite(n)&&n>=0&&n<=1)) throw unavailable();
  const button = input.button === "right" ? 3 : input.button === "middle" ? 5 : 1;
  const delta = input.deltaY || input.deltaX || 0;
  const flag = input.action === "move" ? 0 : input.action === "down" ? button : input.action === "up" ? button+1 : input.deltaY ? 7 : 8;
  return {type:0,mouse:{x:input.x,y:input.y,flag,s:0,...(flag>=7 && {wheel_delta:Math.trunc(Math.max(-1200,Math.min(1200,-delta)))})}};
}

export class LocalDesktop {
  private mode: "off"|"connecting"|"watch"|"paused"|"failed" = "off";
  private generation = "";
  private pipe?: Pipe;
  private connecting?: Promise<void>;
  private tail:Promise<unknown> = Promise.resolve();
  private epoch = 1;
  private seq = 0;
  private token?:string;
  private agent?:Agent;
  private agentAllowed = false;
  private handoff = false;
  private authority = 0;
  private sourceSequence = 0;
  private last?:DesktopFrame;
  private pulse?:ReturnType<typeof setInterval>;
  private capture?:Promise<DesktopFrame>;
  private until = 0;
  private readonly changeListeners = new Set<()=>void>();
  private runtimeLifecycleHook?: RuntimeLifecycleHook;
  private runtimeLifecycleStarted = false;
  private deviceLease?: DeviceLease;
  private readonly applicationProviders = new Map<string,{provider:Provider;revision:string;generation:string}>();
  readonly applicationCatalog = new CrossDeskApplicationCatalog(async (op, args) => this.serial(async () => {
    if (this.mode !== "watch" || this.handoff || this.token || this.agent) throw unavailable();
    return await this.send(op, args) as unknown as Record<string, unknown>;
  }));
  constructor(private release: Pick<CrossDeskRelease,"enable"|"disable">,
    private launch = startCrossDesk, private clock: Clock = new SystemClock()) {}

  /** Attach the mandatory Machine supervisor before enabling this desktop. */
  setRuntimeLifecycleHook(hook: RuntimeLifecycleHook) {
    this.runtimeLifecycleHook = hook;
  }

  /** Attach a host-held CrossDesk device lease. It follows the desktop
   * enable/disable lifecycle and is never started while the desktop is off. */
  setDeviceLease(lease?: DeviceLease) {
    this.deviceLease?.stop();
    this.deviceLease = lease;
  }

  /** Register a trusted in-process provider for the host application MCP bridge.
   * The provider is reached through the same CrossDesk catalog and keeps the
   * application revision and desktop generation as hard call fences. */
  registerApplicationProvider(applicationId:string, provider:Provider, revision:string, generation=this.generation) {
    if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,100}$/.test(applicationId) || !revision || revision.length>256 || /[\r\n]/.test(revision)
      || !generation || generation.length>256 || /[\r\n]/.test(generation) || !provider || !Array.isArray(provider.actions)
      || provider.actions.length>256) throw new FactoryError("CROSSDESK_APPLICATION_CATALOG_INVALID", "CrossDesk 应用 provider 无效");
    const names=new Set<string>();
    for (const action of provider.actions) {
      if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,100}$/.test(action.name) || names.has(action.name)
        || !action.input || typeof action.input!=="object" || Array.isArray(action.input))
        throw new FactoryError("CROSSDESK_APPLICATION_CATALOG_INVALID", "CrossDesk 应用工具目录无效");
      names.add(action.name);
    }
    this.applicationProviders.set(applicationId,{provider,revision,generation});
  }

  clearApplicationProvider(applicationId:string) { this.applicationProviders.delete(applicationId); }

  private async applicationProviderRequest(request:Record<string,unknown>) {
    const op = request.op;
    const applicationId = request.applicationId;
    if (!(["application.catalog", "application.call", "application.resource.read", "application.prompt.get"] as unknown[]).includes(op) || typeof applicationId !== "string")
      throw new FactoryError("CROSSDESK_APPLICATION_PROVIDER_INVALID", "CrossDesk 应用 provider 请求无效");
    const local = this.applicationProviders.get(applicationId);
    if (!local || local.generation !== this.generation || this.mode !== "watch" || this.handoff || this.token || this.agent)
      throw new FactoryError("CROSSDESK_APPLICATION_PROVIDER_UNAVAILABLE", "CrossDesk 应用 provider 不可用");
    if (op === "application.catalog") return this.localApplicationCatalog(applicationId, local);
    if (op === "application.resource.read") {
      if (typeof request.uri !== "string" || request.applicationRevision !== local.revision || request.applicationGeneration !== local.generation
        || !local.provider.resources?.some(resource => resource.uri === request.uri) || typeof local.provider.readResource !== "function")
        throw new FactoryError("CROSSDESK_APPLICATION_CALL_FAILED", "CrossDesk 应用资源读取代次或资源无效");
      const result = await local.provider.readResource(request.uri);
      const serialized = JSON.stringify(result);
      if (serialized === undefined || serialized.length > 256 * 1024)
        throw new FactoryError("CROSSDESK_APPLICATION_CALL_FAILED", "CrossDesk 应用资源结果超出限制");
      return {result};
    }
    if (op === "application.prompt.get") {
      if (typeof request.name !== "string" || request.applicationRevision !== local.revision || request.applicationGeneration !== local.generation
        || !local.provider.prompts?.some(prompt => prompt.name === request.name) || typeof local.provider.getPrompt !== "function"
        || !request.arguments || typeof request.arguments !== "object" || Array.isArray(request.arguments))
        throw new FactoryError("CROSSDESK_APPLICATION_CALL_FAILED", "CrossDesk 应用提示词读取代次或提示词无效");
      const result = await local.provider.getPrompt(request.name, request.arguments as Obj);
      const serialized = JSON.stringify(result);
      if (serialized === undefined || serialized.length > 256 * 1024)
        throw new FactoryError("CROSSDESK_APPLICATION_CALL_FAILED", "CrossDesk 应用提示词结果超出限制");
      return {result};
    }
    if (typeof request.tool !== "string" || !request.input || typeof request.input !== "object" || Array.isArray(request.input)
      || request.applicationRevision !== local.revision || request.applicationGeneration !== local.generation)
      throw new FactoryError("CROSSDESK_APPLICATION_CALL_FAILED", "CrossDesk 应用调用代次或修订无效");
    const action = local.provider.actions.find(item => item.name === request.tool);
    if (!action) throw new FactoryError("CROSSDESK_APPLICATION_CALL_FAILED", "CrossDesk 应用工具未登记");
    const result = await action.invoke(request.input as Obj,
      typeof request.requestId === "string" ? request.requestId : undefined,
      {revision:local.revision,sourceGeneration:local.generation});
    const serialized = JSON.stringify(result);
    if (serialized === undefined || serialized.length > 256 * 1024)
      throw new FactoryError("CROSSDESK_APPLICATION_CALL_FAILED", "CrossDesk 应用结果超出限制");
    return {result};
  }

  private localApplicationCatalog(applicationId:string, local:{provider:Provider;revision:string;generation:string}) {
    return {
      applicationId,
      revision:local.revision,
      generation:local.generation,
      tools:local.provider.actions.map((action:Action)=>({
        name:action.name,
        description:action.description,
        inputSchema:action.input,
        ...(action.binding && typeof action.binding === "object" && !Array.isArray(action.binding)
          && (action.binding as Record<string,unknown>).readOnly===true ? {effect:"read" as const} : {effect:"write" as const}),
        ...(action.binding && typeof action.binding === "object" && !Array.isArray(action.binding)
          ? {binding:action.binding} : {}),
      })),
      ...(local.provider.resources && {resources:local.provider.resources}),
      ...(local.provider.prompts && {prompts:local.provider.prompts}),
    };
  }

  bindRuntime(factory:DesktopRuntimeFactory) {
    return factory(this.applicationBinding());
  }

  private observation(frame:DesktopFrame):DesktopObservation {
    const {width,height,pixels,generation}=frame;
    const rgb = new Uint8Array(width*height*3);
    for (let i=0,j=0;i<pixels.length;i+=4) {
      rgb[j++]=pixels[i+2]; rgb[j++]=pixels[i+1]; rgb[j++]=pixels[i];
    }
    return {input:{width,height,rgb},sourceSequence:++this.sourceSequence,sourceGeneration:generation,
      independent:true,elements:frame.elements??[]};
  }

  applicationBinding():DesktopApplicationBinding {
    this.agentAllowed = true;
    return {
      source: () => this.mode === "watch" && !this.handoff && this.tab() ? {
        surfaceId:"desktop.local", sourceGeneration:this.generation, controlDomain:"desktop.local", authorityEpoch:this.authority,
      } : undefined,
      observe:(generation,epoch,live)=>this.serial(async()=>{
        const active=()=>this.mode==="watch" && !this.handoff && !this.token && !this.agent &&
          generation===this.generation && epoch===this.authority;
        if (!active() || !await live() || !active()) throw unavailable();
        const frame=await this.read(true);
        if (!active() || !await live() || !active()) throw unavailable();
        return this.observation(frame);
      }),
      open: (generation,epoch,live,revoke)=>this.agentSession(generation,epoch,live,revoke),
      // Drain a dispatched application call before granting human or MCU input.
      // A pending takeover prevents new calls, including calls queued earlier.
      operate: (generation,epoch,action)=>this.serial(async()=>{
        if (this.mode!=="watch" || this.handoff || this.agent || this.token ||
            generation!==this.generation || epoch!==this.authority) throw unavailable();
        const result=await action();
        if (generation!==this.generation || epoch!==this.authority) throw unavailable();
        return result;
      }),
      applicationCatalog:this.applicationCatalog,
      registerApplicationProvider:(applicationId,provider,revision,generation)=>this.registerApplicationProvider(applicationId,provider,revision,generation),
      clearApplicationProvider:(applicationId)=>this.clearApplicationProvider(applicationId),
    };
  }

  private detachAgent() {
    const agent = this.agent;
    this.agent = undefined;
    this.authority++;
    if (agent) {
      clearInterval(this.pulse);
      try { agent.revoke(); } catch { /* Local fencing is independent of the listener. */ }
    }
    return !!agent;
  }

  private async agentSession(generation:string, epoch:number, live:()=>Promise<boolean>, revoke:()=>void) {
    const agent = {id:randomUuid(),generation,epoch,live,revoke};
    let observation: {digest:string; controls:string; width:number; height:number; until:number}|undefined;
    const valid = () => this.agent === agent && generation === this.generation && epoch === this.authority
      && this.mode === "watch" && !this.handoff && !this.token;
    const verify = async () => {
      if (!valid() || !await live() || !valid()) throw unavailable();
    };
    const close = () => this.serial(async () => {
      if (this.agent === agent) {
        this.detachAgent();
        await this.send("pause");
        this.changed();
      }
    });
    await this.serial(async () => {
      if (!this.agentAllowed || this.agent || this.token || this.mode !== "watch" || this.handoff
          || this.generation !== generation || epoch !== this.authority || !await live()) throw unavailable();
      const frame = await this.read();
      if (this.handoff || !await live()) throw unavailable();
      await this.send("grant",{actor:"agent",frame:frame.frame});
      this.seq = 0;
      this.agent = agent;
      this.pulse = setInterval(() => {
        if (!valid()) return;
        void this.serial(async () => {
          await verify();
          await this.send("heartbeat",{actor:"agent",seq:++this.seq});
        }).catch(()=>close().catch(()=>undefined));
      },1500);
      this.changed();
    });
    return {
      read: () => this.serial(async () => {
        await verify();
        const frame = await this.read(true);
        await verify();
        observation = {digest:digestBytes(frame.pixels),controls:JSON.stringify(frame.elements),width:frame.width,height:frame.height,until:this.clock.monotonic()+3};
        return this.observation(frame);
      }),
      dispatch: (input:BrowserInput|CheckboxEnable,beforeInput:()=>void) => this.serial(async () => {
        await verify();
        const action = input.type==="enable_checkbox" ? {op:"enable_checkbox",box:[...input.box] as CheckboxEnable["box"]} :
          {op:"input",packet:wire(input)};
        const proof = observation;
        observation = undefined;
        if (!proof || proof.until <= this.clock.monotonic()) throw unavailable();
        const fresh = await this.read(true);
        if (JSON.stringify(fresh.elements)!==proof.controls || fresh.width!==proof.width || fresh.height!==proof.height) throw unavailable();
        if (action.box ? checkboxState(fresh.elements??[],action.box)!==false : digestBytes(fresh.pixels)!==proof.digest) throw unavailable();
        await verify();
        if (proof.until <= this.clock.monotonic()) throw unavailable();
        beforeInput();
        if (!valid()) throw unavailable();
        const reply=await this.send(action.op,{actor:"agent",seq:++this.seq,frame:fresh.frame,
          ...(action.box?{box:action.box}:{packet:action.packet})});
        if (action.box && reply.status!=="checked") throw unavailable();
        await verify();
        return true;
      }),
      close,
    };
  }

  onChange(callback:()=>void) { this.changeListeners.add(callback); }
  private changed() { for (const listener of this.changeListeners) { try { listener(); } catch { /* observers cannot break desktop control */ } } }
  status() { return this.mode; }
  tab():DesktopTab|undefined {
    return this.generation && (this.mode === "watch" || this.mode === "paused")
      ? {accountId,id:this.generation,title:desktopPlatformTitle(),url:"",desktop:true} : undefined;
  }
  matches(account:string,tab:string) { return account === accountId && this.tab()?.id === tab; }
  controlStatus() { return this.token ? "human" : this.agent ? "agent" : this.mode === "paused" ? "paused" : "free"; }

  enable() {
    if (this.connecting) return this.connecting;
    if (this.tab()) return Promise.resolve();
    const generation = this.generation = randomUuid();
    this.mode = "connecting";
    this.authority++;
    this.changed();
    const work = this.start(generation).catch(async () => {
      if (this.generation === generation) await this.disable(true);
      throw unavailable();
    }).finally(() => { if (this.connecting === work) this.connecting = undefined; });
    return this.connecting = work;
  }

  private async start(generation:string) {
    const lifecycleHook = this.runtimeLifecycleHook;
    if (!lifecycleHook) throw new FactoryError("MACHINE_RUNTIME_LIFECYCLE_REQUIRED", "本机桌面必须绑定 Machine 生命周期监管器");
    this.runtimeLifecycleStarted = true;
    try {
      await lifecycleHook("start");
      const path = await this.release.enable();
      if (this.generation !== generation) throw unavailable();
      const pipe = this.pipe = this.launch(path);
      pipe.setApplicationProvider?.((request) => this.applicationProviderRequest(request));
      void pipe.exited.finally(() => { if (this.pipe === pipe) void this.disable(true); });
      const bound = await pipe.send("bind",{protocol:crossDeskProtocol,human:true,agent:this.agentAllowed});
      if (this.pipe !== pipe || bound.epoch !== 1) throw unavailable();
      this.epoch = 1;
      this.seq = 0;
      this.mode = "watch";
      await this.frame();
      if (this.pipe !== pipe) throw unavailable();
      await this.deviceLease?.start();
      if (this.runtimeLifecycleStarted) await lifecycleHook("ready");
      this.changed();
    } catch (error) {
      if (this.runtimeLifecycleStarted) {
        await lifecycleHook("degrade", { reason: error instanceof Error ? error.message : "CrossDesk startup failed" }).catch(() => undefined);
      }
      this.runtimeLifecycleStarted = false;
      throw error;
    }
  }

  async disable(failed = false) {
    const pipe = this.pipe;
    this.pipe = undefined;
    this.generation = "";
    this.mode = failed ? "failed" : "off";
    this.detachAgent();
    this.token = undefined;
    this.last = undefined;
    this.connecting = undefined;
    this.capture = undefined;
    this.applicationProviders.clear();
    clearInterval(this.pulse);
    this.deviceLease?.stop();
    this.release.disable();
    this.changed();
    await pipe?.close();
    if (this.runtimeLifecycleStarted && this.runtimeLifecycleHook) {
      await this.runtimeLifecycleHook("stop").catch(() => undefined);
      await this.runtimeLifecycleHook("stopped").catch(() => undefined);
    }
    this.runtimeLifecycleStarted = false;
  }

  private serial<T>(work:()=>Promise<T>):Promise<T> {
    const generation = this.generation;
    const next = this.tail.catch(() => undefined).then(() => {
      if (!this.pipe || generation !== this.generation) throw unavailable();
      return work();
    });
    this.tail = next;
    return next;
  }

  private async send(op:string, args:Record<string,unknown> = {}) {
    const pipe = this.pipe;
    if (!pipe) throw unavailable();
    try {
      const reply = await pipe.send(op,{...args,epoch:this.epoch});
      if (this.pipe !== pipe || !reply.ok || reply.epoch !== this.epoch + (op === "grant" || op === "pause" ? 1 : 0)) throw unavailable();
      this.epoch = reply.epoch;
      return reply;
    } catch {
      if (pipe === this.pipe) void this.disable(true);
      throw unavailable();
    }
  }

  private async read(structure=false) {
    const {width,height,pixels,frame,format,elements} = await this.send("capture",structure?{structure:true,checkboxes:true}:{});
    if (format!=="bgrx32" || !frame || !width || !height || !pixels || ![width,height,frame].every(Number.isSafeInteger)
        || width<1 || height<1 || width*height>16777216) throw unavailable();
    const bytes = Buffer.from(pixels,"base64");
    if (bytes.length !== width*height*4) throw unavailable();
    const controls:ControlGeometry[]=[];
    if (structure && elements!==undefined) {
      if (!Array.isArray(elements) || elements.length>256) throw unavailable();
      for (const item of elements) {
        const box=item?.box;
        if (!Array.isArray(box) || box.length!==4 || !box.every(Number.isSafeInteger) ||
            box[0]<0 || box[1]<0 || box[2]<=box[0] || box[3]<=box[1] || box[2]>width || box[3]>height ||
            !["button","textbox","combobox","listbox","list","tree","label","checkbox"].includes(item.role) ||
            (item.role==="checkbox" ? typeof item.checked!=="boolean" : item.checked!==undefined) ||
            typeof item.enabled!=="boolean") throw unavailable();
        controls.push({role:item.role,box:[...box],enabled:item.enabled,...(item.role==="checkbox" && {checked:item.checked})});
      }
    }
    return this.last = { width,height,frame,pixels:bytes,generation:this.generation,...(structure && {elements:controls}) };
  }

  frame() {
    if (!this.capture) {
      const next = this.serial(() => this.read()).finally(() => { if (this.capture === next) this.capture = undefined; });
      this.capture = next;
    }
    return this.capture;
  }

  checkHumanControl(account:string,tab:string,token:string) {
    if (!this.matches(account,tab) || !token || this.token !== token || this.clock.monotonic() >= this.until) throw unavailable();
  }

  claim(account:string,tab:string,current:()=>Promise<boolean>) {
    if (this.handoff || this.token || !this.matches(account,tab)) return Promise.reject(unavailable());
    this.handoff = true;
    return this.serial(async () => {
      if (!this.matches(account,tab) || this.token || !await current()) throw unavailable();
      if (this.detachAgent()) {
        this.mode = "paused";
        await this.send("pause");
      }
      const frame = await this.read();
      if (!await current()) throw unavailable();
      await this.send("grant",{actor:"human",frame:frame.frame});
      this.seq = 0;
      this.last = undefined;
      await this.read();
      if (!await current()) {
        await this.send("pause");
        throw unavailable();
      }
      const token = this.token = randomUuid();
      this.until = this.clock.monotonic()+30;
      this.mode = "paused";
      clearInterval(this.pulse);
      this.pulse = setInterval(() => {
        if (this.token !== token) return;
        if (this.clock.monotonic() >= this.until) {
          void this.finishControl(account,tab,token,"pause").catch(()=>undefined);
          return;
        }
        void this.serial(async () => {
          if (this.token === token) await this.send("heartbeat",{actor:"human",seq:++this.seq});
        }).catch(()=>undefined);
      },1500);
      this.changed();
      return {token};
    }).finally(()=>{this.handoff=false;});
  }

  renew(account:string,tab:string,token:string) {
    this.checkHumanControl(account,tab,token);
    this.until = this.clock.monotonic()+30;
  }

  finishControl(account:string,tab:string,token:string,mode:"pause"|"clear"|"handback",current?:()=>Promise<boolean>) {
    return this.serial(async () => {
      if (!this.matches(account,tab) || this.token!==token) throw unavailable();
      clearInterval(this.pulse);
      this.token = undefined;
      await this.send("pause");
      this.mode = "paused";
      if (mode === "handback" && current && await current()) {
        await this.read();
        if (await current()) { this.authority++; this.mode = "watch"; }
      }
      this.changed();
    });
  }

  input(account:string,tab:string,token:string,value:BrowserInput,current:()=>Promise<boolean>) {
    const packet = wire(value);
    return this.serial(async () => {
      this.checkHumanControl(account,tab,token);
      if (!this.last || !await current()) throw unavailable();
      return this.send("input",{actor:"human",seq:++this.seq,frame:this.last.frame,packet});
    });
  }
}
