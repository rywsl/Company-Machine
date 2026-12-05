import { createContext, useCallback, useContext, useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { api } from "../api";
import { drawChromeStream } from "./chrome-projection";
import "./browser-workbench.css";

type Status = { enabled: boolean; state: "disabled" | "starting" | "installing" | "ready" | "failed"; progress?: number; error?: string; version?: string };
type Tab = { accountId: string; id: string; title: string; url: string; openerId?: string };
type Location = { id:string; status:string; detail:string; accountId:string; tabId:string; userCode?:string; canEnterCode:boolean };
const base = "/api/v1/browser";
const read = <T,>(path: string) => api<T>(base + path);
const write = <T,>(path: string, data: unknown = {}) => api<T>(base + path, { method: "POST", headers: {"Content-Type":"application/json"}, body: JSON.stringify(data) });
const message = (reason: unknown) => reason instanceof Error ? reason.message : "操作未完成";
export const BrowserNavigation = createContext<(authorizationId?: string) => void>(() => {});
export function MonitorIcon() { return <span aria-hidden="true" className="browser-monitor-icon" />; }

function useStatus() {
  const [status,setStatus] = useState<Status>();
  const [error,setError] = useState("");
  useEffect(() => {
    let active = true;
    const refresh = () => read<Status>("/status").then(value => { if (active) { setStatus(value); setError(""); } }).catch(e => { if (active) setError(message(e)); });
    void refresh();
    const timer = window.setInterval(refresh, 1800);
    return () => { active=false; clearInterval(timer); };
  },[]);
  return {status,setStatus,error,setError};
}
export function BrowserSettings() {
  const {status,setStatus,error,setError} = useStatus();
  const [saving,setSaving] = useState(false);
  const update = async (retry = false) => {
    setSaving(true);
    try { setStatus(await write<Status>(retry ? "/retry" : "/settings",retry ? {} : {enabled: !status?.enabled})); setError(""); }
    catch(e) { setError(message(e)); } finally { setSaving(false); }
  };
  return <div className="browser-setting">
    <span className="browser-setting-icon"><MonitorIcon/></span>
    <div><strong>内置浏览器</strong><small>{status?.state === "ready" ? "Chrome 已就绪" + (status.version ? " · " + status.version : "") :
      status?.state === "starting" ? "正在启动 Chrome…" :
      status?.state === "installing" ? "正在安装 Chrome" + (status.progress != null ? " · " + Math.round(status.progress) + "%" : "") :
      status?.state === "failed" ? (status.error || "安装失败") : "启用后自动安装 Chrome，供账号登录和网页 Machine 使用。"}</small>
      {error && <small role="alert">{error}</small>}</div>
    {status?.state === "failed" && <button onClick={() => void update(true)}>重试</button>}
    <button className="browser-switch" type="button" role="switch" aria-label="启用内置浏览器" aria-checked={!!status?.enabled} disabled={!status || saving}
      onClick={() => void update()}><span/></button>
  </div>;
}
export function BrowserCardAction({id}:{id:string}) {
  const open = useContext(BrowserNavigation);
  return <button type="button" className="primary-button" onClick={() => open(id)}><MonitorIcon/> 打开授权页面</button>;
}
type Workspace = { tabs: Tab[]; defaultAccountId: string };
const tabsPath = (account: string) => "/accounts/" + encodeURIComponent(account) + "/tabs";
const tabPath = (tab: Pick<Tab, "id" | "accountId">) => tabsPath(tab.accountId) + "/" + encodeURIComponent(tab.id);

function useTabInput(onError: (message: string) => void) {
  const client = useRef(Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2,"0")).join(""));
  const queue = useRef(Promise.resolve());
  const lease = useRef<{ path: string; token: string } | null>(null);
  const releaseTimer = useRef(0);
  const mounted = useRef(true);
  const release = useCallback(async () => {
    clearTimeout(releaseTimer.current);
    const previous = lease.current;
    lease.current = null;
    if (previous) await write(previous.path + "/release", {token: previous.token}).catch(() => {});
  }, []);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; void queue.current.then(release); };
  }, [release]);
  const act = useCallback((path: string, action: string, payload: Record<string, unknown>, hold = false) => {
    clearTimeout(releaseTimer.current);
    const run = queue.current.then(async () => {
      if (!mounted.current) return;
      clearTimeout(releaseTimer.current);
      if (lease.current?.path !== path) {
        await release();
        const result = await write<{token: string}>(path + "/claim", {clientId: client.current, takeover: true});
        lease.current = {path, token: result.token};
      }
      try {
        await write(path + "/" + action, {...payload, token: lease.current.token});
      } catch (e) {
        await release();
        throw e;
      } finally {
        // Only an active gesture holds the page. Watching frames never claims it.
        if (!hold) releaseTimer.current = window.setTimeout(() => { void queue.current.then(release); }, 700);
      }
    });
    queue.current = run.catch(e => { if (mounted.current) onError(message(e)); });
    return run;
  }, [onError, release]);
  return {act, release};
}

function BrowserViewport({path,act,onError}:{path:string;act:ReturnType<typeof useTabInput>["act"];onError:(err:string)=>void}) {
  const viewport = useRef<HTMLDivElement>(null);
  const keyboard = useRef<HTMLTextAreaElement>(null);
  const image = useRef<HTMLCanvasElement>(null);
  const extent = useRef({width:1,height:1});
  const [connected, setConnected] = useState(false);
  useEffect(() => {
    const box = viewport.current!;
    let connection: AbortController | undefined, address = "", timer = 0;
    const connect = () => {
      const width = box.clientWidth, height = box.clientHeight;
      const query = new URLSearchParams({width:String(width), height:String(height), scale:String(window.devicePixelRatio || 1)});
      const next = width && height && !document.hidden ? base + path + "/stream?" + query : "";
      if (address === next) return;
      clearTimeout(timer);
      connection?.abort();
      address = next;
      if (!next) return;
      const controller = new AbortController();
      connection = controller;
      void drawChromeStream(next, image.current!, controller.signal, () => {
        extent.current = {width, height};
        setConnected(true);
      }).catch(e => { if (!controller.signal.aborted) onError(message(e)); }).finally(() => {
        if (controller.signal.aborted) return;
        controller.abort();
        address = "";
        timer = window.setTimeout(connect, 500);
      });
    };
    const resize = new ResizeObserver(connect);
    resize.observe(box);
    document.addEventListener("visibilitychange", connect);
    window.addEventListener("resize", connect);
    connect();
    return () => {
      resize.disconnect();
      document.removeEventListener("visibilitychange", connect);
      window.removeEventListener("resize", connect);
      clearTimeout(timer);
      connection?.abort();
    };
  },[path,onError]);

  const send = useCallback((input:unknown, hold = false) => {
    void act(path,"input",{input},hold).catch(()=>{});
  },[path,act]);
  const coords = (x:number,y:number) => {
    const box=image.current!.getBoundingClientRect();
    return {x:Math.max(0, Math.min(box.width-1,x-box.left))*extent.current.width/box.width,
      y:Math.max(0, Math.min(box.height-1,y-box.top))*extent.current.height/box.height};
  };
  const lastMove = useRef(0);
  const pointer = (event:PointerEvent<HTMLCanvasElement>,action:"down"|"move"|"up") => {
    if (action==="move" && (!event.buttons || performance.now()-lastMove.current<45)) return;
    event.preventDefault();
    if (action==="down") { event.currentTarget.setPointerCapture(event.pointerId); keyboard.current?.focus({preventScroll:true}); }
    if (action==="move") lastMove.current=performance.now();
    send({type:"mouse",action,...coords(event.clientX,event.clientY),button:["left","middle","right"][event.button] ?? "left",
      buttons:event.buttons,clickCount:event.detail||1}, Boolean(event.buttons));
  };
  useEffect(() => {
    const box=viewport.current!;
    const wheel = (event:WheelEvent) => {
      if (!image.current) return;
      event.preventDefault();
      const factor = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? box.clientHeight : 1;
      send({type:"mouse",action:"wheel",...coords(event.clientX,event.clientY),deltaX:event.deltaX*factor,deltaY:event.deltaY*factor});
    };
    box.addEventListener("wheel",wheel,{passive:false});
    return () => box.removeEventListener("wheel",wheel);
  },[send]);
  const key = (e:KeyboardEvent<HTMLTextAreaElement>,action:"down"|"up") => {
    if (e.nativeEvent.isComposing || e.keyCode===229 || e.key==="Process") return;
    if (e.key.length===1 && !e.ctrlKey && !e.metaKey && !e.altKey) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase()==="v") return;
    e.preventDefault();
    send({type:"key",action,key:e.key,code:e.code,keyCode:e.keyCode,modifiers:(e.altKey?1:0)|(e.ctrlKey?2:0)|(e.metaKey?4:0)|(e.shiftKey?8:0)});
  };
  return <div ref={viewport} className="browser-viewport">
    <canvas ref={image} role="img" aria-label="Chrome 页面投影" hidden={!connected} onContextMenu={e=>e.preventDefault()}
      onPointerDown={e=>pointer(e,"down")} onPointerMove={e=>pointer(e,"move")} onPointerUp={e=>pointer(e,"up")} onPointerCancel={e=>pointer(e,"up")}/>
    {!connected && <span>正在连接页面…</span>}
    <textarea ref={keyboard} className="browser-keyboard" aria-label="向浏览器页面输入" autoComplete="off" spellCheck={false}
      onKeyDown={e=>key(e,"down")} onKeyUp={e=>key(e,"up")} onInput={e=>{
        if ((e.nativeEvent as InputEvent).isComposing) return;
        if (e.currentTarget.value) send({type:"text",text:e.currentTarget.value});
        e.currentTarget.value="";
      }}/>
  </div>;
}

export function ChromeWorkbench({authorizationId,onClose}:{authorizationId?:string;onClose:()=>void}) {
  const {status,error,setError}=useStatus();
  const [workspace,setWorkspace]=useState<Workspace>({tabs:[],defaultAccountId:"workspace-default"});
  const [selected,setSelected]=useState("");
  const [location,setLocation]=useState<Location>();
  const [address,setAddress]=useState(""), [otp,setOtp]=useState("");
  const input=useRef<HTMLInputElement>(null);
  const revision=useRef(0);
  const {act,release}=useTabInput(setError);
  const active=workspace.tabs.find(t=>tabPath(t)===selected) || workspace.tabs[0];
  const activePath=active ? tabPath(active) : "";
  const account=active?.accountId || location?.accountId || workspace.defaultAccountId;
  const url=active?.url==="about:blank" ? "" : active?.url || "";
  useEffect(()=>setAddress(url),[url,activePath]);

  useEffect(() => {
    if (status?.state!=="ready") return;
    let live=true, timer=0;
    const refresh=async()=>{
      const start=revision.current;
      try {
        const next=await read<Workspace>("/workspace");
        if (live && start===revision.current) setWorkspace(next);
      } catch(e) { if(live) setError(message(e)); }
      if (live) timer=window.setTimeout(refresh,1000);
    };
    void refresh();
    return()=>{live=false;clearTimeout(timer);};
  },[status?.state,setError]);
  useEffect(()=>{
    if (!authorizationId) return;
    let live=true, timer=0, followed="";
    const sync=async()=>{
      try {
        const next=await read<Location>("/authorizations/"+encodeURIComponent(authorizationId));
        if (!live) return;
        setLocation(next);
        if (next.tabId && next.tabId!==followed) {
          followed=next.tabId; setSelected(tabPath({id:next.tabId,accountId:next.accountId}));
        }
      } catch(e) { if(live) setError(message(e)); }
      if (live) timer=window.setTimeout(sync,1000);
    };
    void sync();return()=>{live=false;clearTimeout(timer);};
  },[authorizationId,setError]);
  const create=async (url="about:blank")=>{
    const tab={...await write<Tab>(tabsPath(account),{url}),accountId:account};
    revision.current++;
    setWorkspace(w=>({...w,tabs:[...w.tabs.filter(t=>tabPath(t)!==tabPath(tab)),tab]}));
    setSelected(tabPath(tab));
    if (url==="about:blank") input.current?.focus();
  };
  const close=async(tab:Tab)=>{
    const path=tabPath(tab);
    await act(path,"close",{});
    revision.current++;
    const index=workspace.tabs.findIndex(t=>tabPath(t)===path);
    const rest=workspace.tabs.filter(t=>tabPath(t)!==path);
    if (activePath===path) {
      const neighbor=rest[Math.min(index,rest.length-1)];
      setSelected(neighbor?tabPath(neighbor):"");
      if (!neighbor) input.current?.focus();
    }
    setWorkspace(w=>({...w,tabs:w.tabs.filter(t=>tabPath(t)!==path)}));
  };
  const guarded=(call:()=>Promise<unknown>)=>{setError("");void call().catch(e=>setError(message(e)));};
  return <section className="page browser-page" aria-label="浏览器工作台">
    <header className="browser-titlebar"><button className="browser-back" aria-label="返回上一工作区" title="返回上一工作区" onClick={onClose}>‹</button><MonitorIcon/><h1>浏览器工作台</h1></header>
    {status && status.state!=="ready" && <section className="panel"><BrowserSettings/></section>}
    {location && <div className="browser-auth-strip" role="status"><strong>浏览器授权</strong>
      <span>{location.detail || (location.status==="applied"?"已授权":location.status==="verified"?"已验证，正在恢复任务":"等待账号验证")}</span>
      {location.userCode && <code>{location.userCode}</code>}
      {location.canEnterCode && <form onSubmit={e=>{e.preventDefault();guarded(async()=>{await release();await write("/authorizations/"+location.id+"/code",{value:otp});setOtp("");});}}>
        <input type="password" autoComplete="one-time-code" aria-label="一次性验证码" placeholder="一次性验证码" value={otp} onChange={e=>setOtp(e.target.value)}/><button>提交</button></form>}
    </div>}
    {error && <p role="alert" className="browser-error">{error}</p>}
    {status?.state==="ready" && <section className="browser-window">
      <div className="browser-tabs" role="tablist" aria-label="浏览器标签页">
        {workspace.tabs.map(t=>{
          const path=tabPath(t), title=t.title || (t.url==="about:blank" ? "新标签页" : t.url) || "新标签页";
          return <div className="browser-tab" data-active={activePath===path} key={path} onAuxClick={e=>{if(e.button===1){e.preventDefault();guarded(()=>close(t));}}}>
            <button role="tab" className="browser-tab-select" aria-selected={activePath===path} title={title} onClick={()=>setSelected(path)}
              onKeyDown={e=>{if(e.key==="Delete"){e.preventDefault();guarded(()=>close(t));}}}><span className="browser-globe" aria-hidden="true"/><span>{title}</span></button>
            <button className="browser-tab-close" aria-label={"关闭标签页 "+title} title="关闭标签页" onClick={()=>guarded(()=>close(t))}>×</button>
          </div>;
        })}
        <button className="browser-tab-add" aria-label="新建标签页" title="新建标签页" onClick={()=>guarded(()=>create())}>＋</button>
      </div>
      <form className="browser-toolbar" onSubmit={e=>{e.preventDefault();guarded(async()=>{
        const raw=address.trim(); if (!raw) return;
        const next=/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) || raw==="about:blank" ? raw : "https://"+raw;
        if (activePath) await act(activePath,"navigate",{url:next}); else await create(next);
      });}}>
        <div className="browser-omnibox"><span aria-hidden="true" className="browser-globe"/><input ref={input} aria-label="网页地址" placeholder="输入网址" autoCapitalize="off" autoComplete="off" spellCheck={false} value={address}
          onChange={e=>setAddress(e.target.value)} onFocus={e=>e.target.select()}/>
          <button type="submit" aria-label="前往" title="前往" disabled={!address.trim()}>→</button></div>
      </form>
      {activePath ? <BrowserViewport key={activePath} path={activePath} act={act} onError={setError}/> : <div className="browser-empty"/>}
    </section>}
  </section>;
}
