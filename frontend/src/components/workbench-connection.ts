import { tr } from "../translations";
import { documentLocale } from "../locale";
import { api } from "../api";
import type { WebVerificationProgress } from "../../../backend/src/browser-authorization-status";

export type Status = {desktop?:"off"|"connecting"|"watch"|"paused"|"failed"; enabled:boolean; showWorkbench:boolean; state:"disabled"|"starting"|"installing"|"ready"|"failed"; progress?:number; error?:string; version?:string};
export type Tab = {desktop?:boolean;accountId:string; id:string; title:string; url:string; openerId?:string};
export function browserTabTitle(tab: Pick<Tab, "title" | "url">, authorization: boolean, locale = documentLocale()) {
  if (authorization && (tab.title === "授权弹窗" || tab.title === "授权页面")) return tr(locale, tab.title);
  return tab.title || (tab.url && tab.url !== "about:blank" ? tab.url : tr(locale, "新标签页"));
}

export function workbenchError(error: string | undefined, locale = documentLocale()) {
  if (error === "浏览器操作未完成" || error === "请等待当前授权页面显示后再操作") return tr(locale, error);
  return error ?? tr(locale, "操作未完成");
}

export function verificationLabel(progress?:WebVerificationProgress, locale = documentLocale()) {
  if (progress?.code==="no_verification_page") return tr(locale, "等待访问业务验证页");
  if (progress?.code==="account_marker_missing") return tr(locale, "等待站点显示已登录内容");
  if (progress?.code==="verifying") return tr(locale, "正在完成授权");
  return tr(locale, "等待站点确认登录");
}
export type Location = {id:string; status:string; detail:string; accountId:string; tabId:string; userCode?:string; canEnterCode:boolean;
  verification?:WebVerificationProgress; canOpenVerification?:boolean; canConfirmLogin?:boolean};
export type BrowserDialog = {id:string;type:"alert"|"confirm"|"prompt"|"beforeunload";message:string;origin:string};
export type BrowserCapabilities = {protocol:string;cdp:boolean;script:boolean;targets:boolean;fileUpload:boolean;fileDownload:boolean;clipboard:boolean;permissions:boolean;input:string[]};
export type ControlOffer = { path:string; generation:number; owner?:string; challenge:string; dialog?:string };
export type Snapshot = {status:Status; workspace?:{tabs:Tab[]; defaultAccountId:string}; location?:Location;dialog?:BrowserDialog;capabilities?:BrowserCapabilities;events?:Array<Record<string,unknown>>;viewRevision?:number};
type View = {account:string;tab:string;width:number;height:number;scale:number};
type FrameSink = (image:ArrayBuffer,ack:()=>void) => void;
const disconnected = () => Error(tr(documentLocale(), "工作台连接中断，请检查操作结果"));

export class WorkbenchConnection {
  private socket?: WebSocket;
  private view?: {params:View; receive:FrameSink};
  private generation = 0;
  private scoped = false;
  private synchronized = false;
  private painted = -1;
  private id = 0;
  private pending = new Map<number,{resolve:(data:any)=>void;reject:(error:Error)=>void}>();
  epoch = 0;
  onControl?: (offer?: ControlOffer) => void;
  get displayGeneration() { return this.generation; }
  connect(workspace:boolean, authorization:string|undefined, state:(value:Snapshot|undefined)=>void, connectionStatus:(value:string)=>void, onFinished?:()=>void) {
    this.scoped=!!authorization;
    let active = true, timer = 0, delay = 400, warning = 0, useV2 = true;
    const checkFinished = async () => {
      if (!authorization || !onFinished) return;
      try {
        const location = await api<{status:string}>("/api/v1/browser/authorizations/"+encodeURIComponent(authorization));
        if (active && (location.status==="cancelled" || location.status==="applied")) onFinished();
      } catch { /* The caller may have lost project access. */ }
    };
    const run = async () => {
      try {
        const path=authorization ? "/api/v1/browser/authorizations/"+encodeURIComponent(authorization)+"/workbench-ticket" : "/api/v1/browser/socket-ticket";
        const {ticket} = await api<{ticket:string}>(path,{method:"POST",headers:{"content-type":"application/json"},body:"{}"});
        if (!active) return;
        const url = new URL("/api/v1/browser/socket",window.location.href);
        url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
        const ws = new WebSocket(url,[useV2 ? "mao.browser.v2" : "mao.browser.v1",ticket]);
        this.socket = ws;
        ws.binaryType = "arraybuffer";
        ws.onopen = () => {
          if (!active) return ws.close();
          ws.send(JSON.stringify({type:"watch",workspace,authorization}));
        };
        ws.onmessage = e => {
          if (!active || this.socket !== ws) return;
          if (e.data instanceof ArrayBuffer) {
            if (e.data.byteLength <= 4 || new DataView(e.data).getUint32(0) !== this.generation) return;
            const generation = this.generation;
            this.view?.receive(e.data.slice(4), () => {
              if (this.socket !== ws || ws.readyState !== WebSocket.OPEN || generation !== this.generation) return;
              this.painted=generation;
              clearTimeout(warning); warning=0; delay=400; connectionStatus("");
              ws.send(JSON.stringify({type:"ack",generation}));
            });
            return;
          }
          const m = JSON.parse(e.data);
          if (m.type === "control" || m.type === "paused") {
            if (m.generation === this.generation || !this.view && m.type === "control" && m.path.endsWith("/tabs")) {
              this.onControl?.(m.type === "control" ? m : undefined);
            }
          } else if (m.type === "state") {
            const first=!this.synchronized;
            this.synchronized=true;
            if (!authorization || !workspace || m.dialog) { clearTimeout(warning); warning=0; delay=400; connectionStatus(""); }
            state(m);
            if (first && this.view && (!authorization || m.workspace?.tabs?.some((tab:Tab)=>tab.accountId===this.view?.params.account && tab.id===this.view?.params.tab))) this.subscribe();
          } else if (m.type === "result") {
            const pending = this.pending.get(m.id);
            this.pending.delete(m.id);
            if (m.ok) pending?.resolve(m.result); else pending?.reject(Error(workbenchError(m.result?.error)));
          }
        };
        ws.onclose = event => {
          if (!active || this.socket !== ws) return;
          const shouldFallback = useV2 && !this.synchronized && (event.code === 1002 || event.code === 1006 || event.code === 1008);
          this.disconnect();
          if (shouldFallback) { useV2=false; delay=400; retry(); return; }
          if (authorization && event.code===1008) { state(undefined); clearTimeout(warning); connectionStatus(tr(documentLocale(), "授权页面已关闭，请返回看板查看当前状态")); void checkFinished(); return; }
          retry();
        };
      } catch (error) {
        if (!active) return;
        if (error && typeof error === "object" && "status" in error && [401,403,404,409,410].includes(Number(error.status))) {
          state(undefined); clearTimeout(warning);
          connectionStatus(authorization ? tr(documentLocale(), "当前授权页面不可用，请返回看板查看事项") : tr(documentLocale(), "当前身份无法访问工作台")); void checkFinished(); return;
        }
        retry();
      }
    };
    const retry = () => {
      if (!warning) warning = window.setTimeout(() => connectionStatus(tr(documentLocale(), "工作台连接中断，正在重连…")),1500);
      timer = window.setTimeout(run,delay);
      delay = Math.min(5000,delay * 2);
    };
    void run();
    return () => { active=false; clearTimeout(timer); clearTimeout(warning); this.disconnect(); };
  }
  private disconnect() {
    this.epoch++;
    this.onControl?.();
    this.synchronized=false;
    this.painted=-1;
    const ws=this.socket;
    this.socket=undefined;
    ws?.close();
    for (const pending of this.pending.values()) pending.reject(disconnected());
    this.pending.clear();
  }
  command = <T,>(path:string,body:unknown = {},generation=this.generation):Promise<T> => {
    const ws = this.socket;
    if (ws?.readyState !== WebSocket.OPEN) return Promise.reject(disconnected());
    if (path.endsWith("/input") && (!this.synchronized || this.painted!==generation || this.generation!==generation)) {
      return Promise.reject(Error(tr(documentLocale(), "等待当前页面连接后再操作")));
    }
    const id=++this.id;
    return new Promise((resolve,reject) => {
      this.pending.set(id,{resolve,reject});
      try { ws.send(JSON.stringify({type:"command",id,path,body,generation})); }
      catch { this.pending.delete(id); reject(disconnected()); }
    });
  };
  private subscribe() {
    this.generation++;
    this.onControl?.();
    this.painted=-1;
    if (this.synchronized && this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(this.view
      ? {type:"view",generation:this.generation,...this.view.params} : {type:"hide"}));
  }
  display(params:View, receive:FrameSink) { this.view={params,receive}; this.subscribe(); }
  hide() { this.view=undefined; this.subscribe(); }
}
