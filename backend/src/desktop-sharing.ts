import type { BrowserInput } from "./managed-browser";
import { desktopPlatformTitle, type ControlGeometry, type DesktopApplicationBinding, type DesktopBinding, type DesktopControl, type DesktopFrame, type DesktopObservation, type DesktopTab } from "./crossdesk-local";
import { CrossDeskApplicationCatalog } from "./crossdesk-application-catalog";
import type { CrossDeskDeviceRegistry } from "./crossdesk-device-registry";

export type DesktopRegistration = {
  id:string;
  deviceId?:string;
  nodeId?:string;
  machineId?:string;
  surfaceId?:string;
  title?:string;
  platform?:string;
  connectionEpoch?:number;
  endpoint?:string;
  desktop:DesktopControl;
};
export type RemoteDesktopRegistration = Omit<DesktopRegistration,"desktop"> & {
  endpoint:string;
  token:string;
  accountId?:string;
  title?:string;
  connectionEpoch?:number;
};
export type DesktopProjectionSyncResult = { added:string[]; updated:string[]; removed:string[]; failed:Array<{id:string;message:string}> };
type ClusterLease = { deviceId:string; machineId:string; surfaceId:string; holderId:string; epoch:number; token:string; expiresAt:string };

/**
 * Routes a workbench desktop target to one local or remote CrossDesk control.
 * The hub deliberately owns no credentials. A remote connector is responsible
 * for authenticating its transport before it is registered here.
 */
export class DesktopSharingHub implements DesktopControl {
  private readonly entries = new Map<string,DesktopRegistration>();
  private selected?:string;
  private changed = () => {};
  private readonly unsubs = new Map<string,()=>void>();
  private readonly projected = new Set<string>();
  private readonly projectedConfig = new Map<string,string>();
  private readonly clusterLeases = new Map<string,ClusterLease>();

  constructor(private readonly clusterLeaseOptions: { registry?: CrossDeskDeviceRegistry; deviceId?: string } = {}) {}

  add(registration:DesktopRegistration) {
    if (!/^[A-Za-z0-9_.:-]{1,128}$/.test(registration.id)) throw new Error("桌面登记标识无效");
    if (this.entries.has(registration.id)) throw new Error("桌面登记标识已存在");
    if (registration.machineId && registration.surfaceId && this.list().some(item =>
      item.machineId === registration.machineId && item.surfaceId === registration.surfaceId)) {
      throw new Error("同一 Machine 桌面表面已登记");
    }
    this.entries.set(registration.id,registration);
    const notify = () => {
      // A clustered target is disposable once its authenticated relay dies.
      // Remove it from the workbench so an old generation cannot be selected
      // again. Local desktops remain registered in failed state for retry.
      if (registration.endpoint && registration.desktop.status() === "failed") {
        void this.remove(registration.id);
        return;
      }
      this.changed();
    };
    registration.desktop.onChange(notify);
    this.unsubs.set(registration.id,notify);
    this.selected ??= registration.id;
    this.changed();
  }

  /** Register a remote CrossDesk through the authenticated relay contract. */
  addRemote(registration:RemoteDesktopRegistration) {
    const desktop=new RemoteDesktop(remoteDesktopHttpCall(registration.endpoint,registration.token),{
      accountId:registration.accountId??"::mao-desktop",
      surfaceId:registration.surfaceId??registration.id,
      title:registration.title??desktopPlatformTitle(registration.platform??"unknown"),
      platform:registration.platform??"unknown",
      desktopId:registration.id,
      connectionEpoch:registration.connectionEpoch,
      holderId:`relay:${registration.nodeId??registration.id}`,
    });
    this.add({...registration,desktop});
    return desktop;
  }

  remove(id:string) {
    const registration = this.entries.get(id);
    if (!registration) return false;
    registration.desktop.disable().catch(()=>undefined);
    this.releaseClusterLease(id);
    this.entries.delete(id);
    this.unsubs.delete(id);
    this.projected.delete(id);
    this.projectedConfig.delete(id);
    if (this.selected===id) this.selected=this.entries.keys().next().value;
    this.changed();
    return true;
  }

  private releaseClusterLease(targetId:string) {
    const lease = this.clusterLeases.get(targetId);
    const registry = this.clusterLeaseOptions.registry;
    if (!lease || !registry) {
      this.clusterLeases.delete(targetId);
      return;
    }
    try {
      registry.releaseDesktopLease(lease.deviceId, {
        machineId: lease.machineId,
        surfaceId: lease.surfaceId,
        holderId: lease.holderId,
        epoch: lease.epoch,
        token: lease.token,
      });
    } catch {
      // Expiry, revocation, or a newer epoch already fences this relay.
    }
    this.clusterLeases.delete(targetId);
  }

  /** Reconcile authenticated desktop projections received from a trusted cluster source. */
  syncRemotes(registrations:ReadonlyArray<RemoteDesktopRegistration & {status?:"active"|"revoked"}>):DesktopProjectionSyncResult {
    const result:DesktopProjectionSyncResult={added:[],updated:[],removed:[],failed:[]};
    // Treat the source as an untrusted receipt even when it was supplied by a
    // caller that bypassed crossDeskProjectionSources. A duplicate id or a
    // duplicate Machine surface is a split-brain view and must never be
    // resolved by Map's last-write-wins behavior.
    const active=registrations.filter(item=>item.status!=="revoked");
    const conflicts=new Map<string,string>();
    const ids=new Map<string,RemoteDesktopRegistration>();
    const surfaces=new Map<string,string>();
    for (const item of active) {
      const id=typeof item.id === "string" ? item.id : "";
      const surface=item.machineId && item.surfaceId ? `${item.machineId}\u0000${item.surfaceId}` : "";
      if (ids.has(id)) {
        conflicts.set(id,"重复的桌面投影登记");
        continue;
      }
      ids.set(id,item);
      if (surface) {
        const previous=surfaces.get(surface);
        if (previous && previous!==id) {
          conflicts.set(previous,"同一 Machine 桌面表面存在冲突投影");
          conflicts.set(id,"同一 Machine 桌面表面存在冲突投影");
        } else surfaces.set(surface,id);
      if (surface && this.list().some(existing => !this.projected.has(existing.id)
        && existing.machineId && existing.surfaceId
        && `${existing.machineId}\u0000${existing.surfaceId}` === surface)) {
        conflicts.set(id,"同一 Machine 桌面表面已被本机或静态桌面登记");
      }
      }
    }
    for (const [id,message] of conflicts) {
      if (this.projected.has(id) && this.remove(id)) result.removed.push(id);
      result.failed.push({id,message});
    }
    const desired=new Map(active.filter(item=>!conflicts.has(item.id)).map(item=>[item.id,item]));
    for (const [id,registration] of desired) {
      const existing=this.entries.get(id);
      const config=JSON.stringify({deviceId:registration.deviceId,endpoint:registration.endpoint,token:registration.token,nodeId:registration.nodeId,machineId:registration.machineId,
        surfaceId:registration.surfaceId,title:registration.title,platform:registration.platform,accountId:registration.accountId,connectionEpoch:registration.connectionEpoch});
      if (existing && !this.projected.has(id)) {
        result.failed.push({id,message:"桌面登记标识已被本地或静态远端占用"});
        continue;
      }
      if (existing && this.projectedConfig.get(id)===config) continue;
      if (existing) { this.remove(id); result.updated.push(id); }
      try {
        this.addRemote(registration);
        this.projected.add(id);
        this.projectedConfig.set(id,config);
        if (!result.updated.includes(id)) result.added.push(id);
      } catch(error) {
        result.failed.push({id,message:error instanceof Error?error.message:"远端桌面登记失败"});
      }
    }
    for (const id of [...this.projected]) {
      if (desired.has(id)) continue;
      if (this.remove(id)) result.removed.push(id);
    }
    return result;
  }
  reconcile(registrations:ReadonlyArray<RemoteDesktopRegistration & {status?:"active"|"revoked"}>):DesktopProjectionSyncResult {
    return this.syncRemotes(registrations);
  }

  /**
   * Remove every remote projection when its authenticated source cannot be
   * read. Keeping an old target selectable after the source disappears would
   * allow a stale relay to remain visible or receive a late write request.
   * Local and statically configured peers are intentionally preserved.
   */
  clearProjectedRemotes():string[] {
    const removed:string[]=[];
    for (const id of [...this.projected]) {
      if (this.remove(id)) removed.push(id);
    }
    return removed;
  }

  list() { return [...this.entries.values()]; }
  tabs():DesktopTab[] { return this.list().flatMap(({desktop}) => desktop.tab() ? [desktop.tab()!] : []); }

  /**
   * Resolve the application MCP catalog attached to one Machine desktop.
   *
   * The lookup deliberately uses the Machine identity carried by the
   * registration instead of a caller supplied relay endpoint. This gives
   * clustered MAO nodes the same bounded application surface as the local
   * desktop while keeping transport credentials and relay details inside the
   * hub.
   */
  applicationCatalogForMachine(machineId:string):CrossDeskApplicationCatalog {
    if (!/^[A-Za-z0-9_.:-]{1,128}$/.test(machineId)) throw new Error("桌面 Machine 标识无效");
    const matches = this.list().filter(item => item.machineId === machineId || item.id === machineId);
    if (matches.length > 1) throw new Error("桌面 Machine 标识不唯一");
    const registration = matches[0];
    const catalog = registration?.desktop.applicationCatalog;
    if (!registration || !catalog || !registration.desktop.tab()) throw new Error("桌面应用 MCP 不可用");
    return catalog;
  }

  /** Return a bounded Provider for a reviewed application on a local or
   * clustered desktop. Callers still receive the catalog's revision and
   * generation fences through the returned action contexts. */
  applicationProviderForMachine(machineId:string, applicationId:string) {
    return this.applicationCatalogForMachine(machineId).provider(applicationId);
  }

  /** Resolve the lifecycle-bound application desktop for a Machine source.
   * LocalDesktop and RemoteDesktop expose the same binding contract, so
   * Inside can keep application identity, generation and authority checks when
   * a source is moved to another MAO node. */
  applicationBindingForMachine(machineId:string):DesktopApplicationBinding {
    if (!/^[A-Za-z0-9_.:-]{1,128}$/.test(machineId)) throw new Error("桌面 Machine 标识无效");
    const matches = this.list().filter(item => item.machineId === machineId || item.id === machineId);
    if (matches.length > 1) throw new Error("桌面 Machine 标识不唯一");
    const registration = matches[0];
    const binding = registration?.desktop.applicationBinding?.();
    if (!registration || !binding || !registration.desktop.tab()) throw new Error("桌面应用 Machine 不可用");
    return binding;
  }

  async relay(request:Record<string,unknown>):Promise<Record<string,unknown>> {
    const id=request.desktopId;
    if (typeof id!=="string") throw new Error("桌面目标缺失");
    const registration=this.entries.get(id);
    if (!registration) throw new Error("桌面目标不存在");
    const desktop=registration.desktop;
    const op=request.op;
    const holderId = typeof request.holderId === "string" && /^[A-Za-z0-9_.:-]{1,128}$/.test(request.holderId)
      ? request.holderId : `relay:${id}`;
    const registry = this.clusterLeaseOptions.registry;
    const deviceId = registration.deviceId ?? (id === "local" ? this.clusterLeaseOptions.deviceId : undefined);
    const machineId = registration.machineId;
    const surfaceId = registration.surfaceId ?? id;
    const acquireClusterLease = (kind:"human"|"agent"="human") => {
      // A projected desktop belongs to another MAO process. Its target relay
      // owns the target registry and must acquire the durable lease there.
      // Claiming it against this node's registry would either fail because the
      // device is absent or create a second, stale lease when registries share
      // storage. Local/static registrations continue to use this registry.
      if (registration.endpoint || !registry || !deviceId || !machineId || !surfaceId || !registry.get(deviceId)) return undefined;
      const grant = registry.acquireDesktopLease(deviceId,{machineId,surfaceId,holderId,kind});
      const lease:ClusterLease = {
        deviceId,
        machineId,
        surfaceId,
        holderId,
        epoch: grant.lease.epoch,
        token: grant.token,
        expiresAt: grant.lease.expiresAt,
      };
      this.clusterLeases.set(id,lease);
      return lease;
    };
    const renewClusterLease = () => {
      if (registration.endpoint) return;
      const lease = this.clusterLeases.get(id);
      if (!lease || !registry) return;
      const next = registry.renewDesktopLease(lease.deviceId,{machineId:lease.machineId,surfaceId:lease.surfaceId,holderId:lease.holderId,epoch:lease.epoch,token:lease.token});
      lease.expiresAt = next.expiresAt;
    };
    // Keep cluster fencing in the same target-side relay path as memory control.
    // A registered target cannot accept a write when its durable projection lease
    // is missing, expired, replaced or owned by another MAO process.
    const releaseOnFailure = () => this.releaseClusterLease(id);
    const tab=desktop.tab();
    if (op==="bind") {
      if (!tab) throw new Error("桌面未启用");
      const applicationSource=registration.desktop.applicationBinding?.()?.source();
      return {generation:tab.id,connectionEpoch:registration.connectionEpoch??1,applicationEpoch:applicationSource?.authorityEpoch??0,
        accountId:tab.accountId,surfaceId:registration.surfaceId??id,title:registration.title??tab.title,platform:registration.platform??"unknown"};
    }
    if (!tab || typeof request.generation!=="string" || request.generation!==tab.id ||
        (request.connectionEpoch!==undefined && Number(request.connectionEpoch)!==(registration.connectionEpoch??1))) throw new Error("桌面连接代次无效");
    if (op==="capture") {
      const frame=await desktop.frame();
      return {generation:frame.generation,connectionEpoch:registration.connectionEpoch??1,width:frame.width,height:frame.height,frame:frame.frame,pixels:Buffer.from(frame.pixels).toString("base64"),
        ...(frame.elements && {elements:frame.elements})};
    }
    if (op==="application.observe" || op==="application.dispatch") {
      const binding = desktop.applicationBinding?.();
      if (!binding) throw new Error("远端应用桌面绑定不可用");
      const applicationSource=registration.desktop.applicationBinding?.()?.source();
      const agentEpoch = Number(request.applicationEpoch);
      if (!applicationSource || applicationSource.sourceGeneration !== tab.id || !Number.isSafeInteger(agentEpoch) || agentEpoch !== applicationSource.authorityEpoch) throw new Error("桌面应用连接代次无效");
      if (op === "application.observe") {
        const observation = await binding.observe(tab.id, agentEpoch, async()=>true);
        return {
          sourceGeneration: observation.sourceGeneration, sourceSequence: observation.sourceSequence,
          width: observation.input.width, height: observation.input.height,
          rgb: Buffer.from(observation.input.rgb).toString("base64"), elements: observation.elements,
          applicationEpoch: binding.source()?.authorityEpoch ?? agentEpoch,
        };
      }
      const lease = acquireClusterLease("agent");
      let agent:Awaited<ReturnType<DesktopBinding["open"]>>|undefined;
      let response:{ok:true;sourceGeneration:string;sourceSequence:number};
      try {
        agent = await binding.open(tab.id, agentEpoch, async()=>true, ()=>{});
        const observation = await agent.read();
        const value=request.value;
        if (!value || typeof value!=="object" || Array.isArray(value)) throw new Error("远端应用输入无效");
        await agent.dispatch(value as BrowserInput, ()=>{});
        response={ok:true,sourceGeneration:observation.sourceGeneration,sourceSequence:observation.sourceSequence};
      } finally {
        await agent?.close().catch(()=>undefined);
        if (lease) releaseOnFailure();
      }
      return {...response,applicationEpoch:binding.source()?.authorityEpoch ?? agentEpoch};
    }
    if (op==="application.catalog" || op==="application.call" || op==="application.resource.read" || op==="application.prompt.get") {
      const catalog = desktop.applicationCatalog;
      if (!catalog || typeof request.applicationId !== "string") throw new Error("远端应用 MCP 不可用");
      if (op === "application.catalog") return await catalog.discover(request.applicationId);
      if (op === "application.resource.read") {
        if (typeof request.uri !== "string" || typeof request.applicationRevision !== "string" || typeof request.applicationGeneration !== "string")
          throw new Error("远端应用资源读取无效");
        return await catalog.readResource(request.applicationId, request.uri, request.applicationRevision, request.applicationGeneration) as Record<string, unknown>;
      }
      if (op === "application.prompt.get") {
        if (typeof request.name !== "string" || !request.arguments || typeof request.arguments !== "object" || Array.isArray(request.arguments)
          || typeof request.applicationRevision !== "string" || typeof request.applicationGeneration !== "string")
          throw new Error("远端应用提示词读取无效");
        return await catalog.getPrompt(request.applicationId, request.name, request.arguments as Record<string, unknown>, request.applicationRevision,
          request.applicationGeneration) as Record<string, unknown>;
      }
      if (typeof request.tool !== "string" || !request.input || typeof request.input !== "object" || Array.isArray(request.input)
        || typeof request.applicationRevision !== "string" || typeof request.applicationGeneration !== "string") throw new Error("远端应用调用无效");
      // Application MCP calls may carry write effects. Acquire the same
      // target-side durable agent lease used by application repair so another
      // MAO or a human takeover cannot race a CrossDesk host call.
      const lease = acquireClusterLease("agent");
      try {
        return await catalog.callTool(request.applicationId, request.tool, request.input as Record<string, unknown>, request.applicationRevision,
          request.applicationGeneration, typeof request.requestId === "string" ? request.requestId : undefined) as Record<string, unknown>;
      } finally {
        if (lease) releaseOnFailure();
      }
    }
    if (op==="takeover") {
      let lease:ClusterLease|undefined;
      try {
        lease = acquireClusterLease();
        const result = await desktop.claim(tab.accountId,tab.id,async()=>true);
        return result;
      } catch (error) {
        if (lease) releaseOnFailure();
        throw error;
      }
    }
    if (op==="heartbeat") {
      try { renewClusterLease(); desktop.renew(tab.accountId,tab.id,String(request.token??"")); return {}; }
      catch (error) { releaseOnFailure(); throw error; }
    }
    if (op==="pause"||op==="clear"||op==="handback") {
      try { await desktop.finishControl(tab.accountId,tab.id,String(request.token??""),op,async()=>true); return {}; }
      finally { releaseOnFailure(); }
    }
    if (op==="input") {
      const value=request.value;
      if (!value || typeof value!=="object" || Array.isArray(value)) throw new Error("桌面输入无效");
      const frame=await desktop.frame();
      if (request.frame!==undefined && Number(request.frame)!==frame.frame) throw new Error("桌面观察已过期");
      try { renewClusterLease(); return {result:await desktop.input(tab.accountId,tab.id,String(request.token??""),value as BrowserInput,async()=>true)}; }
      catch (error) { releaseOnFailure(); throw error; }
    }
    if (op==="close") { releaseOnFailure(); return {}; }
    throw new Error("桌面操作不支持");
  }

  select(account:string,tab:string) {
    const match = this.list().find(({desktop}) => desktop.matches(account,tab));
    if (!match) throw new Error("桌面目标不存在");
    this.selected=match.id;
    return match.desktop;
  }

  private target(account?:string,tab?:string) {
    if (account && tab) {
      const match=this.list().find(({desktop})=>desktop.matches(account,tab));
      // An explicit target is a hard routing boundary. Never fall back to the
      // currently selected desktop when a stale or disconnected tab is named.
      return match?.desktop;
    }
    return this.selected ? this.entries.get(this.selected)?.desktop : undefined;
  }

  onChange(callback:()=>void) { this.changed=callback; }
  status() { return this.list().some(({desktop})=>desktop.status()==="watch") ? "watch" : this.list()[0]?.desktop.status() ?? "off"; }
  tab() { return this.target()?.tab(); }
  matches(account:string,tab:string) { return this.list().some(({desktop})=>desktop.matches(account,tab)); }
  controlStatus(account?:string,tab?:string) { return this.target(account,tab)?.controlStatus(account,tab) ?? "free"; }
  frame():Promise<DesktopFrame> {
    const target=this.target();
    if (!target) return Promise.reject(new Error("桌面连接不可用"));
    return target.frame();
  }
  checkHumanControl(account:string,tab:string,token:string) { return this.select(account,tab).checkHumanControl(account,tab,token); }
  async claim(account:string,tab:string,current:()=>Promise<boolean>) { return this.select(account,tab).claim(account,tab,current); }
  renew(account:string,tab:string,token:string) { return this.select(account,tab).renew(account,tab,token); }
  async finishControl(account:string,tab:string,token:string,mode:"pause"|"clear"|"handback",current?:()=>Promise<boolean>) {
    return this.select(account,tab).finishControl(account,tab,token,mode,current);
  }
  async input(account:string,tab:string,token:string,value:BrowserInput,current:()=>Promise<boolean>) {
    return this.select(account,tab).input(account,tab,token,value,current);
  }
  // A disconnected peer must not prevent the local desktop or healthy peers
  // from becoming available in a clustered MAO workbench.
  async enable() {
    await Promise.allSettled(this.list().map(({desktop}) => desktop.enable()));
  }
  async disable(failed?:boolean) {
    await Promise.allSettled(this.list().map(({desktop}) => desktop.disable(failed)));
    for (const id of [...this.clusterLeases.keys()]) this.releaseClusterLease(id);
  }
}

export type RemoteDesktopCall = (request:Record<string,unknown>)=>Promise<Record<string,unknown>>;

export function remoteDesktopHttpCall(endpoint:string,token:string,fetcher:typeof fetch=fetch):RemoteDesktopCall {
  const url=new URL(endpoint);
  if (!['https:','http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash ||
      url.hostname!=="localhost" && url.hostname!=="127.0.0.1" && url.hostname!=="[::1]" && url.protocol!=="https:") {
    throw new Error("远端桌面中继地址必须为 HTTPS 或本机回环 HTTP");
  }
  if (!token || token.length>512) throw new Error("远端桌面中继凭据无效");
  return async request=>{
    const response=await fetcher(url,{method:"POST",headers:{"content-type":"application/json",authorization:"Bearer "+token},
      body:JSON.stringify(request),redirect:"error",signal:AbortSignal.timeout(5000)});
    const body=await response.json().catch(()=>undefined);
    if (!response.ok || !body || typeof body!=="object" || Array.isArray(body)) throw new Error("远端桌面中继不可用");
    return body as Record<string,unknown>;
  };
}

/** HTTP/WebSocket independent remote desktop adapter used by clustered MAO nodes. */
export class RemoteDesktop implements DesktopControl {
  private static readonly maxDesktopDimension = 16_384;
  private static readonly maxDesktopPixels = 128 * 1024 * 1024;
  private mode:"off"|"connecting"|"watch"|"paused"|"failed"="off";
  private generation="";
  private token?:string;
  private changed=()=>{};
  private frameCache?:DesktopFrame;
  readonly applicationCatalog: CrossDeskApplicationCatalog;
  constructor(private readonly call:RemoteDesktopCall, private readonly descriptor:{accountId:string;surfaceId:string;title:string;platform:string;desktopId?:string;connectionEpoch?:number;holderId?:string}) {
    this.applicationCatalog = new CrossDeskApplicationCatalog(async (op, args) => {
      if (this.mode !== "watch" || !this.generation) throw new Error("远端应用 MCP 不可用");
      return this.request({ op, generation:this.generation, ...args });
    });
  }
  private connectionEpoch=0;
  private applicationEpoch=0;
  private request(request:Record<string,unknown>) {
    const requestId = typeof request.requestId === "string" && /^[A-Za-z0-9_.:-]{1,128}$/.test(request.requestId)
      ? request.requestId : undefined;
    const holder = this.descriptor.holderId && request.op === "application.call" && requestId
      ? `${this.descriptor.holderId.slice(0, 60)}:${requestId.slice(0, 60)}`
      : this.descriptor.holderId;
    return this.call({...request,...(this.descriptor.desktopId ? {desktopId:this.descriptor.desktopId} : {}),...(holder ? {holderId:holder} : {}),...(this.connectionEpoch ? {connectionEpoch:this.connectionEpoch} : {})});
  }
  private fail() {
    this.token=undefined; this.generation=""; this.applicationEpoch=0; this.mode="failed"; this.frameCache=undefined; this.changed();
  }
  private unavailable(error:unknown):never {
    this.fail();
    throw error instanceof Error ? error : new Error("远端桌面中继不可用");
  }
  onChange(callback:()=>void) { this.changed=callback; }
  status() { return this.mode; }
  tab():DesktopTab|undefined { return this.generation && this.mode!=="off" ? {accountId:this.descriptor.accountId,id:this.generation,title:this.descriptor.title,url:"",desktop:true} : undefined; }
  matches(account:string,tab:string) { return account===this.descriptor.accountId && tab===this.generation && !!this.tab(); }
  controlStatus() { return this.token ? "human" : this.mode==="paused" ? "paused" : "free"; }
  async enable() {
    if (this.tab() || this.mode==="connecting") return;
    this.mode="connecting"; this.changed();
    try {
      const result=await this.request({op:"bind",surfaceId:this.descriptor.surfaceId,platform:this.descriptor.platform});
      if (typeof result.generation!=="string" || !result.generation) throw new Error("远端桌面没有返回代次");
      const connectionEpoch=Number(result.connectionEpoch ?? this.descriptor.connectionEpoch ?? 1);
      if (!Number.isSafeInteger(connectionEpoch) || connectionEpoch<1 || (this.descriptor.connectionEpoch!==undefined && connectionEpoch!==this.descriptor.connectionEpoch)) throw new Error("远端桌面连接代次无效");
      this.connectionEpoch=connectionEpoch;
      const applicationEpoch=Number(result.applicationEpoch ?? 0);
      if (!Number.isSafeInteger(applicationEpoch) || applicationEpoch<0) throw new Error("远端桌面应用连接代次无效");
      this.applicationEpoch=applicationEpoch;
      this.generation=result.generation; this.mode="watch"; await this.frame(); this.changed();
    } catch(error) { this.mode="failed"; this.generation=""; this.changed(); throw error; }
  }
  async disable() {
    const generation=this.generation;
    this.token=undefined; this.generation=""; this.applicationEpoch=0; this.mode="off"; this.frameCache=undefined; this.changed();
    if (generation) await this.request({op:"close",generation}).catch(()=>undefined);
  }
  async frame() {
    if (!this.generation) throw new Error("远端桌面未启用");
    let result:Record<string,unknown>;
    try { result=await this.request({op:"capture",generation:this.generation}); }
    catch(error) { return this.unavailable(error); }
    const width=Number(result.width),height=Number(result.height),frame=Number(result.frame);
    if (result.generation !== this.generation || (result.connectionEpoch!==undefined && Number(result.connectionEpoch)!==this.connectionEpoch)
      || !Number.isSafeInteger(width)||!Number.isSafeInteger(height)||!Number.isSafeInteger(frame)
      || width<1||height<1||frame<1||this.frameCache && frame<this.frameCache.frame
      || width>RemoteDesktop.maxDesktopDimension||height>RemoteDesktop.maxDesktopDimension
      || width*height>RemoteDesktop.maxDesktopPixels||typeof result.pixels!=="string") {
      return this.unavailable(new Error("远端桌面画面代次或尺寸无效"));
    }
    const pixels=Buffer.from(result.pixels,"base64");
    if (pixels.length!==width*height*4) return this.unavailable(new Error("远端桌面画面长度无效"));
    let elements:ControlGeometry[]|undefined;
    if (result.elements !== undefined) {
      if (!Array.isArray(result.elements) || result.elements.length > 256) return this.unavailable(new Error("远端桌面控件结构无效"));
      elements=[];
      for (const raw of result.elements) {
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) return this.unavailable(new Error("远端桌面控件结构无效"));
        const item=raw as Record<string,unknown>, box=item.box;
        if (typeof item.role!=="string" || !Array.isArray(box) || box.length!==4 || !box.every(value=>Number.isSafeInteger(value))
          || typeof item.enabled!=="boolean") return this.unavailable(new Error("远端桌面控件结构无效"));
        elements.push({role:item.role,box:box as number[],enabled:item.enabled,...(typeof item.checked === "boolean" && {checked:item.checked})});
      }
    }
    const value=this.frameCache={width,height,frame,pixels,generation:this.generation,...(elements && {elements})};
    return value;
  }

  /** Expose the same Inside application binding used by LocalDesktop. The
   * remote binding keeps the catalog, source generation and repair input
   * fenced by the target relay. */
  applicationBinding():DesktopApplicationBinding {
    const active=(generation:string,epoch:number)=>this.mode==="watch" && !this.token && generation===this.generation && epoch===this.applicationEpoch;
    const observe=async(generation:string,epoch:number,live:()=>Promise<boolean>):Promise<DesktopObservation>=>{
      if (!active(generation,epoch) || !await live() || !active(generation,epoch)) throw new Error("远程桌面应用观察不可用");
      let result:Record<string,unknown>;
      try { result=await this.request({op:"application.observe",generation,applicationEpoch:epoch}); }
      catch(error) { return this.unavailable(error); }
      if (result.sourceGeneration !== generation || (result.applicationEpoch!==undefined && !Number.isSafeInteger(Number(result.applicationEpoch)))) throw new Error("远程桌面应用观察代次无效");
      const width=Number(result.width),height=Number(result.height),sequence=Number(result.sourceSequence);
      if (!Number.isSafeInteger(width)||!Number.isSafeInteger(height)||!Number.isSafeInteger(sequence)||width<1||height<1||sequence<1||typeof result.rgb!=="string") throw new Error("远程桌面应用观察无效");
      const rgb=Buffer.from(result.rgb,"base64");
      if (rgb.length!==width*height*3) throw new Error("远程桌面应用观察长度无效");
      if (result.applicationEpoch!==undefined) this.applicationEpoch=Number(result.applicationEpoch);
      if (!await live() || this.mode!=="watch" || this.generation!==generation) throw new Error("远程桌面应用观察不可用");
      const rawElements=result.elements;
      const elements=Array.isArray(rawElements) ? rawElements as ControlGeometry[] : [];
      return {input:{width,height,rgb:new Uint8Array(rgb)},sourceSequence:sequence,sourceGeneration:generation,independent:true,elements};
    };
    const open=async(generation:string,epoch:number,live:()=>Promise<boolean>,revoke:()=>void)=>{
      if (!active(generation,epoch) || !await live() || !active(generation,epoch)) throw new Error("远程桌面应用控制不可用");
      let closed=false;
      let currentEpoch=epoch;
      const read=async()=>{ const result=await observe(generation,currentEpoch,async()=>!closed && await live()); currentEpoch=this.applicationEpoch; return result; };
      const dispatch=async(input:BrowserInput|import("./crossdesk-local").CheckboxEnable,beforeInput:()=>void)=>{
        if (closed || !active(generation,currentEpoch) || !await live()) throw new Error("远程桌面应用控制不可用");
        beforeInput();
        if (closed || !active(generation,currentEpoch)) throw new Error("远程桌面应用控制不可用");
        let result:Record<string,unknown>;
        try { result=await this.request({op:"application.dispatch",generation,applicationEpoch:currentEpoch,value:input}); }
        catch(error) { return this.unavailable(error); }
        if (result.ok !== true) throw new Error("远程桌面应用输入失败");
        if (result.applicationEpoch!==undefined) currentEpoch=this.applicationEpoch=Number(result.applicationEpoch);
        if (!await live() || !active(generation,currentEpoch)) throw new Error("远程桌面应用控制不可用");
        return true;
      };
      return {read,dispatch,close:async()=>{closed=true;revoke();}};
    };
    return {
      source:()=>this.mode==="watch" && !this.token && this.generation ? {surfaceId:this.descriptor.surfaceId,sourceGeneration:this.generation,controlDomain:"desktop.remote",authorityEpoch:this.applicationEpoch} : undefined,
      observe,
      open,
      operate:async<T>(generation:string,epoch:number,action:()=>Promise<T>)=>{
        if (!active(generation,epoch)) throw new Error("远端桌面应用调用不可用");
        const result=await action();
        if (!active(generation,epoch)) throw new Error("远端桌面应用调用不可用");
        return result;
      },
      applicationCatalog:this.applicationCatalog,
    };
  }
  checkHumanControl(account:string,tab:string,token:string) {
    if (!this.matches(account,tab)||!token||token!==this.token) throw new Error("远端桌面接管已失效");
  }
  async claim(account:string,tab:string,current:()=>Promise<boolean>) {
    if (!this.matches(account,tab)||this.token||!await current()) throw new Error("远端桌面无法接管");
    let result:Record<string,unknown>;
    try { result=await this.request({op:"takeover",generation:this.generation}); }
    catch(error) { return this.unavailable(error); }
    if (typeof result.token!=="string"||!result.token) throw new Error("远端桌面未确认接管");
    this.token=result.token; this.mode="paused"; this.changed(); return {token:result.token};
  }
  renew(account:string,tab:string,token:string) {
    this.checkHumanControl(account,tab,token);
    void this.request({op:"heartbeat",generation:this.generation,token}).catch(()=>{this.fail();});
  }
  async finishControl(account:string,tab:string,token:string,mode:"pause"|"clear"|"handback",current?:()=>Promise<boolean>) {
    this.checkHumanControl(account,tab,token);
    try { await this.request({op:mode,generation:this.generation,token}); }
    catch(error) { return this.unavailable(error); }
    this.token=undefined; this.mode="paused";
    if (mode==="handback" && current && await current()) { await this.frame(); this.mode="watch"; }
    this.changed();
  }
  async input(account:string,tab:string,token:string,value:BrowserInput,current:()=>Promise<boolean>) {
    this.checkHumanControl(account,tab,token);
    if (!this.frameCache || !await current()) throw new Error("远端桌面缺少当前画面确认");
    try { return await this.request({op:"input",generation:this.generation,token,value,frame:this.frameCache.frame}); }
    catch(error) { return this.unavailable(error); }
  }
}
