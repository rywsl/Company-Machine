import { api } from "../api";

export type Status = {enabled:boolean; showWorkbench:boolean; state:"disabled"|"starting"|"installing"|"ready"|"failed"; progress?:number; error?:string; version?:string};
export type Tab = {accountId:string; id:string; title:string; url:string; openerId?:string};
export type Location = {id:string; status:string; detail:string; accountId:string; tabId:string; userCode?:string; canEnterCode:boolean};
export type BrowserDialog = {id:string;type:"alert"|"confirm"|"prompt"|"beforeunload";message:string;origin:string};
export type Snapshot = {status:Status; workspace?:{tabs:Tab[]; defaultAccountId:string}; location?:Location;dialog?:BrowserDialog;viewRevision?:number};
type View = {account:string;tab:string;width:number;height:number;scale:number};
type FrameSink = (image:ArrayBuffer,ack:()=>void) => void;
const disconnected = () => Error("工作台连接中断，请检查操作结果");

export class WorkbenchConnection {
  private socket?: WebSocket;
  private view?: {params:View; receive:FrameSink};
  private generation = 0;
  private scoped = false;
  private id = 0;
  private pending = new Map<number,{resolve:(data:any)=>void;reject:(error:Error)=>void}>();
  epoch = 0;
  get displayGeneration() { return this.generation; }
  connect(workspace:boolean, authorization:string|undefined, state:(value:Snapshot|undefined)=>void, connectionStatus:(value:string)=>void) {
    this.scoped=!!authorization;
    let active = true, timer = 0, delay = 400, warning = 0;
    const run = async () => {
      try {
        const path=authorization ? "/api/v1/browser/authorizations/"+encodeURIComponent(authorization)+"/workbench-ticket" : "/api/v1/browser/socket-ticket";
        const {ticket} = await api<{ticket:string}>(path,{method:"POST",headers:{"content-type":"application/json"},body:"{}"});
        if (!active) return;
        const url = new URL("/api/v1/browser/socket",window.location.href);
        url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
        const ws = new WebSocket(url,["mao.browser.v1",ticket]);
        this.socket = ws;
        ws.binaryType = "arraybuffer";
        ws.onopen = () => {
          if (!active) return ws.close();
          ws.send(JSON.stringify({type:"watch",workspace,authorization}));
          this.subscribe();
        };
        ws.onmessage = e => {
          if (!active || this.socket !== ws) return;
          if (e.data instanceof ArrayBuffer) {
            if (e.data.byteLength <= 4 || new DataView(e.data).getUint32(0) !== this.generation) return;
            const generation = this.generation;
            this.view?.receive(e.data.slice(4), () => { if (ws.readyState === WebSocket.OPEN && generation === this.generation) ws.send(JSON.stringify({type:"ack",generation})); });
            return;
          }
          const m = JSON.parse(e.data);
          if (m.type === "state") {
            clearTimeout(warning); warning=0; delay=400; connectionStatus(""); state(m);
          } else if (m.type === "result") {
            const pending = this.pending.get(m.id);
            this.pending.delete(m.id);
            if (m.ok) pending?.resolve(m.result); else pending?.reject(Error(m.result?.error ?? "操作未完成"));
          }
        };
        ws.onclose = event => {
          if (!active || this.socket !== ws) return;
          this.disconnect();
          if (authorization) state(undefined);
          if (authorization && event.code===1008) { clearTimeout(warning); connectionStatus("授权页面已关闭，请返回看板查看当前状态"); return; }
          retry();
        };
      } catch (error) {
        if (!active) return;
        if (error && typeof error === "object" && "status" in error && [401,403,404,409,410].includes(Number(error.status))) {
          state(undefined); clearTimeout(warning);
          connectionStatus(authorization ? "当前授权页面不可用，请返回看板查看事项" : "当前身份无法访问工作台"); return;
        }
        retry();
      }
    };
    const retry = () => {
      if (!warning) warning = window.setTimeout(() => connectionStatus("工作台连接中断，正在重连…"),1500);
      timer = window.setTimeout(run,delay);
      delay = Math.min(5000,delay * 2);
    };
    void run();
    return () => { active=false; clearTimeout(timer); clearTimeout(warning); this.disconnect(); };
  }
  private disconnect() {
    this.epoch++;
    const ws=this.socket;
    this.socket=undefined;
    ws?.close();
    for (const pending of this.pending.values()) pending.reject(disconnected());
    this.pending.clear();
  }
  command = <T,>(path:string,body:unknown = {},generation=this.generation):Promise<T> => {
    const ws = this.socket;
    if (ws?.readyState !== WebSocket.OPEN) return Promise.reject(disconnected());
    const id=++this.id;
    return new Promise((resolve,reject) => {
      this.pending.set(id,{resolve,reject});
      try { ws.send(JSON.stringify({type:"command",id,path,body,...(this.scoped && {generation})})); }
      catch { this.pending.delete(id); reject(disconnected()); }
    });
  };
  private subscribe() {
    this.generation++;
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(this.view
      ? {type:"view",generation:this.generation,...this.view.params} : {type:"hide"}));
  }
  display(params:View, receive:FrameSink) { this.view={params,receive}; this.subscribe(); }
  hide() { this.view=undefined; this.subscribe(); }
}
