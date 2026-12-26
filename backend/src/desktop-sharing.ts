import type { BrowserInput } from "./managed-browser";
import { desktopPlatformTitle, type DesktopControl, type DesktopFrame, type DesktopTab } from "./crossdesk-local";

export type DesktopRegistration = {
  id:string;
  nodeId?:string;
  machineId?:string;
  surfaceId?:string;
  title?:string;
  platform?:string;
  endpoint?:string;
  desktop:DesktopControl;
};
export type RemoteDesktopRegistration = Omit<DesktopRegistration,"desktop"> & {
  endpoint:string;
  token:string;
  accountId?:string;
  title?:string;
};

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

  add(registration:DesktopRegistration) {
    if (!/^[A-Za-z0-9_.:-]{1,128}$/.test(registration.id)) throw new Error("桌面登记标识无效");
    if (this.entries.has(registration.id)) throw new Error("桌面登记标识已存在");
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
    });
    this.add({...registration,desktop});
    return desktop;
  }

  remove(id:string) {
    const registration = this.entries.get(id);
    if (!registration) return false;
    registration.desktop.disable().catch(()=>undefined);
    this.entries.delete(id);
    this.unsubs.delete(id);
    if (this.selected===id) this.selected=this.entries.keys().next().value;
    this.changed();
    return true;
  }

  list() { return [...this.entries.values()]; }
  tabs():DesktopTab[] { return this.list().flatMap(({desktop}) => desktop.tab() ? [desktop.tab()!] : []); }

  async relay(request:Record<string,unknown>) {
    const id=request.desktopId;
    if (typeof id!=="string") throw new Error("桌面目标缺失");
    const registration=this.entries.get(id);
    if (!registration) throw new Error("桌面目标不存在");
    const desktop=registration.desktop;
    const op=request.op;
    const tab=desktop.tab();
    if (op==="bind") {
      if (!tab) throw new Error("桌面未启用");
      return {generation:tab.id,accountId:tab.accountId,surfaceId:registration.surfaceId??id,
        title:registration.title??tab.title,platform:registration.platform??"unknown"};
    }
    if (!tab || typeof request.generation!=="string" || request.generation!==tab.id) throw new Error("桌面代次无效");
    if (op==="capture") {
      const frame=await desktop.frame();
      return {generation:frame.generation,width:frame.width,height:frame.height,frame:frame.frame,pixels:Buffer.from(frame.pixels).toString("base64")};
    }
    if (op==="takeover") return desktop.claim(tab.accountId,tab.id,async()=>true);
    if (op==="heartbeat") { desktop.renew(tab.accountId,tab.id,String(request.token??"")); return {}; }
    if (op==="pause"||op==="clear"||op==="handback") {
      await desktop.finishControl(tab.accountId,tab.id,String(request.token??""),op,async()=>true); return {};
    }
    if (op==="input") {
      const value=request.value;
      if (!value || typeof value!=="object" || Array.isArray(value)) throw new Error("桌面输入无效");
      const frame=await desktop.frame();
      if (request.frame!==undefined && Number(request.frame)!==frame.frame) throw new Error("桌面观察已过期");
      return {result:await desktop.input(tab.accountId,tab.id,String(request.token??""),value as BrowserInput,async()=>true)};
    }
    if (op==="close") return {};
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
  private mode:"off"|"connecting"|"watch"|"paused"|"failed"="off";
  private generation="";
  private token?:string;
  private changed=()=>{};
  private frameCache?:DesktopFrame;
  constructor(private readonly call:RemoteDesktopCall, private readonly descriptor:{accountId:string;surfaceId:string;title:string;platform:string;desktopId?:string}) {}
  private request(request:Record<string,unknown>) {
    return this.call({...request,...(this.descriptor.desktopId ? {desktopId:this.descriptor.desktopId} : {})});
  }
  private fail() {
    this.token=undefined; this.generation=""; this.mode="failed"; this.frameCache=undefined; this.changed();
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
      this.generation=result.generation; this.mode="watch"; await this.frame(); this.changed();
    } catch(error) { this.mode="failed"; this.generation=""; this.changed(); throw error; }
  }
  async disable() {
    const generation=this.generation;
    this.token=undefined; this.generation=""; this.mode="off"; this.frameCache=undefined; this.changed();
    if (generation) await this.request({op:"close",generation}).catch(()=>undefined);
  }
  async frame() {
    if (!this.generation) throw new Error("远端桌面未启用");
    let result:Record<string,unknown>;
    try { result=await this.request({op:"capture",generation:this.generation}); }
    catch(error) { return this.unavailable(error); }
    const width=Number(result.width),height=Number(result.height),frame=Number(result.frame);
    if (result.generation !== this.generation || !Number.isSafeInteger(width)||!Number.isSafeInteger(height)||!Number.isSafeInteger(frame)||width<1||height<1||frame<1||typeof result.pixels!=="string") throw new Error("远端桌面画面代次无效");
    const pixels=Buffer.from(result.pixels,"base64");
    if (pixels.length!==width*height*4) throw new Error("远端桌面画面长度无效");
    const value=this.frameCache={width,height,frame,pixels,generation:this.generation};
    return value;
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
