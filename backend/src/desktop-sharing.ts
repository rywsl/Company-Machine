import type { BrowserInput } from "./managed-browser";
import type { DesktopControl, DesktopFrame, DesktopTab } from "./crossdesk-local";

export type DesktopRegistration = {
  id:string;
  nodeId?:string;
  machineId?:string;
  desktop:DesktopControl;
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
    const notify = () => this.changed();
    registration.desktop.onChange(notify);
    this.unsubs.set(registration.id,notify);
    this.selected ??= registration.id;
    this.changed();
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

  select(account:string,tab:string) {
    const match = this.list().find(({desktop}) => desktop.matches(account,tab));
    if (!match) throw new Error("桌面目标不存在");
    this.selected=match.id;
    return match.desktop;
  }

  private target(account?:string,tab?:string) {
    if (account && tab) {
      const match=this.list().find(({desktop})=>desktop.matches(account,tab));
      if (match) return match.desktop;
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
  claim(account:string,tab:string,current:()=>Promise<boolean>) { return this.select(account,tab).claim(account,tab,current); }
  renew(account:string,tab:string,token:string) { return this.select(account,tab).renew(account,tab,token); }
  finishControl(account:string,tab:string,token:string,mode:"pause"|"clear"|"handback",current?:()=>Promise<boolean>) {
    return this.select(account,tab).finishControl(account,tab,token,mode,current);
  }
  input(account:string,tab:string,token:string,value:BrowserInput,current:()=>Promise<boolean>) {
    return this.select(account,tab).input(account,tab,token,value,current);
  }
  async enable() { await Promise.all(this.list().map(({desktop})=>desktop.enable())); }
  async disable(failed?:boolean) { await Promise.all(this.list().map(({desktop})=>desktop.disable(failed))); }
}

export type RemoteDesktopCall = (request:Record<string,unknown>)=>Promise<Record<string,unknown>>;

/** HTTP/WebSocket independent remote desktop adapter used by clustered MAO nodes. */
export class RemoteDesktop implements DesktopControl {
  private mode:"off"|"connecting"|"watch"|"paused"|"failed"="off";
  private generation="";
  private token?:string;
  private changed=()=>{};
  private frameCache?:DesktopFrame;
  constructor(private readonly call:RemoteDesktopCall, private readonly descriptor:{accountId:string;surfaceId:string;title:string;platform:string}) {}
  onChange(callback:()=>void) { this.changed=callback; }
  status() { return this.mode; }
  tab():DesktopTab|undefined { return this.generation && this.mode!=="off" ? {accountId:this.descriptor.accountId,id:this.generation,title:this.descriptor.title,url:"",desktop:true} : undefined; }
  matches(account:string,tab:string) { return account===this.descriptor.accountId && tab===this.generation && !!this.tab(); }
  controlStatus() { return this.token ? "human" : this.mode==="paused" ? "paused" : "free"; }
  async enable() {
    if (this.tab() || this.mode==="connecting") return;
    this.mode="connecting"; this.changed();
    try {
      const result=await this.call({op:"bind",surfaceId:this.descriptor.surfaceId,platform:this.descriptor.platform});
      if (typeof result.generation!=="string" || !result.generation) throw new Error("远端桌面没有返回代次");
      this.generation=result.generation; this.mode="watch"; await this.frame(); this.changed();
    } catch(error) { this.mode="failed"; this.generation=""; this.changed(); throw error; }
  }
  async disable() {
    const generation=this.generation;
    this.token=undefined; this.generation=""; this.mode="off"; this.frameCache=undefined; this.changed();
    if (generation) await this.call({op:"close",generation}).catch(()=>undefined);
  }
  async frame() {
    if (!this.generation) throw new Error("远端桌面未启用");
    const result=await this.call({op:"capture",generation:this.generation});
    const width=Number(result.width),height=Number(result.height),frame=Number(result.frame);
    if (!Number.isSafeInteger(width)||!Number.isSafeInteger(height)||!Number.isSafeInteger(frame)||width<1||height<1||frame<1||typeof result.pixels!=="string") throw new Error("远端桌面画面无效");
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
    const result=await this.call({op:"takeover",generation:this.generation});
    if (typeof result.token!=="string"||!result.token) throw new Error("远端桌面未确认接管");
    this.token=result.token; this.mode="paused"; this.changed(); return {token:result.token};
  }
  renew(account:string,tab:string,token:string) { this.checkHumanControl(account,tab,token); void this.call({op:"heartbeat",generation:this.generation,token}).catch(()=>undefined); }
  async finishControl(account:string,tab:string,token:string,mode:"pause"|"clear"|"handback",current?:()=>Promise<boolean>) {
    this.checkHumanControl(account,tab,token);
    await this.call({op:mode,generation:this.generation,token});
    this.token=undefined; this.mode="paused";
    if (mode==="handback" && current && await current()) { await this.frame(); this.mode="watch"; }
    this.changed();
  }
  async input(account:string,tab:string,token:string,value:BrowserInput,current:()=>Promise<boolean>) {
    this.checkHumanControl(account,tab,token);
    if (!this.frameCache || !await current()) throw new Error("远端桌面缺少当前画面确认");
    return this.call({op:"input",generation:this.generation,token,value,frame:this.frameCache.frame});
  }
}
