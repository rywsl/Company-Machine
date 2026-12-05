import { createContext, useCallback, useContext, useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { WorkbenchConnection, type Snapshot, type Tab, type Status } from "./workbench-connection";
import { displayChromeFrame } from "./chrome-projection";
import "./browser-workbench.css";

const message = (reason: unknown) => reason instanceof Error ? reason.message : "操作未完成";
export const BrowserNavigation = createContext<(authorizationId?: string) => void>(() => {});
export function MonitorIcon() { return <span aria-hidden="true" className="browser-monitor-icon" />; }

function useWorkbench(workspace:boolean, authorization?:string) {
  const [link] = useState(() => new WorkbenchConnection());
  const [snapshot,setSnapshot] = useState<Snapshot>();
  const [error,setError] = useState("");
  const [network,setNetwork] = useState("");
  useEffect(() => link.connect(workspace,authorization,setSnapshot,setNetwork),[link,workspace,authorization]);
  return {link,snapshot,status:snapshot?.status,error,setError,network};
}
export function useBrowserPreferences() { return useWorkbench(false); }
export const BrowserPreferences = createContext<ReturnType<typeof useBrowserPreferences> | null>(null);
export function BrowserSettings() {
  const connection=useContext(BrowserPreferences);
  return connection && <BrowserSettingControl connection={connection}/>;
}
function BrowserSettingControl({connection}:{connection:ReturnType<typeof useWorkbench>}) {
  const {status,error,setError,link,network}=connection;
  const write=link.command;
  const [saving,setSaving] = useState(false);
  const update = async (change: {enabled:boolean} | {showWorkbench:boolean} | "retry") => {
    setSaving(true);
    try { await write<Status>(change === "retry" ? "/retry" : "/settings",change === "retry" ? {} : change); setError(""); }
    catch(e) { setError(message(e)); } finally { setSaving(false); }
  };
  return <><div className="browser-setting">
    <span className="browser-setting-icon"><MonitorIcon/></span>
    <div><strong>内置浏览器</strong><small>{status?.state === "ready" ? "Chrome 已就绪" + (status.version ? " · " + status.version : "") :
      status?.state === "starting" ? "正在启动 Chrome…" :
      status?.state === "installing" ? "正在安装 Chrome" + (status.progress != null ? " · " + Math.round(status.progress) + "%" : "") :
      status?.state === "failed" ? (status.error || "安装失败") : "启用后自动安装 Chrome，供账号登录和网页 Machine 使用。"}</small>
      {(error || network) && <small role="alert">{error || network}</small>}</div>
    {status?.state === "failed" && <button onClick={() => void update("retry")}>重试</button>}
    <button className="browser-switch" type="button" role="switch" aria-label="启用内置浏览器" aria-checked={!!status?.enabled} disabled={!status || saving}
      onClick={() => void update({enabled:!status?.enabled})}><span/></button>
  </div>
    {status?.enabled && <div className="browser-setting-child">
      <span>显示浏览器工作台</span>
      <button className="browser-switch" type="button" role="switch" aria-label="显示浏览器工作台"
        aria-checked={status.showWorkbench === true} disabled={saving}
        onClick={() => void update({showWorkbench:!status.showWorkbench})}><span/></button>
    </div>}
  </>;
}
export function BrowserCardAction({id, needsSettings = false}:{id:string; needsSettings?:boolean}) {
  const open = useContext(BrowserNavigation);
  const status = useContext(BrowserPreferences)?.status;
  if (!status || (status.enabled && !status.showWorkbench && !needsSettings)) return null;
  return <button type="button" className="secondary-button" onClick={() => open(id)}><MonitorIcon/> {status.enabled && status.showWorkbench ? "在工作台查看原页" : "打开浏览器设置"}</button>;
}
type Workspace = { tabs: Tab[]; defaultAccountId: string };
const tabsPath = (account: string) => "/accounts/" + encodeURIComponent(account) + "/tabs";
const tabPath = (tab: Pick<Tab, "id" | "accountId">) => tabsPath(tab.accountId) + "/" + encodeURIComponent(tab.id);

function useTabInput(onError: (message: string) => void, link:WorkbenchConnection) {
  const write=link.command;
  const client = useRef(Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2,"0")).join(""));
  const queue = useRef(Promise.resolve());
  const lease = useRef<{ path: string; token: string; epoch:number } | null>(null);
  const releaseTimer = useRef(0);
  const mounted = useRef(true);
  const release = useCallback(async () => {
    clearTimeout(releaseTimer.current);
    const previous = lease.current;
    lease.current = null;
    if (previous && previous.epoch === link.epoch) await write(previous.path + "/release", {token: previous.token}).catch(() => {});
  }, [write, link]);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; void queue.current.then(release); };
  }, [release]);
  const act = useCallback((path: string, action: string, payload: Record<string, unknown>, hold = false) => {
    clearTimeout(releaseTimer.current);
    const epoch=link.epoch;
    const run = queue.current.then(async () => {
      if (!mounted.current || epoch !== link.epoch) throw Error("连接已改变，请检查页面后重试");
      clearTimeout(releaseTimer.current);
      if (lease.current?.path !== path || lease.current.epoch !== epoch) {
        await release();
        if (epoch !== link.epoch) throw Error("连接已改变，请检查页面后重试");
        const result = await write<{token: string}>(path + "/claim", {clientId: client.current, takeover: true});
        if (epoch !== link.epoch) throw Error("连接已改变，请检查页面后重试");
        lease.current = {path, token: result.token,epoch};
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
  }, [onError, release, link, write]);
  return {act, release};
}

function BrowserViewport({path,act,onError,link,tab}:{path:string;act:ReturnType<typeof useTabInput>["act"];onError:(err:string)=>void;link:WorkbenchConnection;tab:Tab}) {
  const viewport = useRef<HTMLDivElement>(null);
  const keyboard = useRef<HTMLTextAreaElement>(null);
  const image = useRef<HTMLCanvasElement>(null);
  const [connected, setConnected] = useState(false);
  useEffect(() => {
    const box = viewport.current!;
    let key="";
    let painter:ReturnType<typeof displayChromeFrame>|undefined;
    const connect=() => {
      const width=box.clientWidth,height=box.clientHeight,scale=window.devicePixelRatio || 1;
      const next=width && height && !document.hidden ? [width,height,scale].join("/") : "";
      if (key===next) return;
      key=next;
      painter?.close();
      if (!next) { link.hide(); return; }
      painter=displayChromeFrame(image.current!,()=>setConnected(true),onError);
      link.display({account:tab.accountId,tab:tab.id,width,height,scale},painter.receive);
    };
    const resize=new ResizeObserver(connect);
    resize.observe(box);
    const suspend=()=>{ key=""; painter?.close(); link.hide(); };
    document.addEventListener("visibilitychange",connect);
    window.addEventListener("pagehide",suspend);
    window.addEventListener("pageshow",connect);
    window.addEventListener("resize",connect);
    connect();
    return () => { resize.disconnect(); document.removeEventListener("visibilitychange",connect);
      window.removeEventListener("resize",connect); window.removeEventListener("pagehide",suspend); window.removeEventListener("pageshow",connect);
      painter?.close(); link.hide(); };
  },[link,tab.id,tab.accountId,onError]);


  const send = useCallback((input:unknown, hold = false) => {
    void act(path,"input",{input},hold).catch(()=>{});
  },[path,act]);
  const coords = (x:number,y:number) => {
    const box=image.current!.getBoundingClientRect();
    return {normalized:true,x:Math.max(0,Math.min(box.width-1,x-box.left))/box.width,
      y:Math.max(0,Math.min(box.height-1,y-box.top))/box.height};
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
  const connection=useWorkbench(true,authorizationId);
  const {status,error,setError,network,snapshot,link}=connection;
  const write=link.command;
  const [workspace,setWorkspace]=useState<Workspace>({tabs:[],defaultAccountId:"workspace-default"});
  const [selected,setSelected]=useState("");
  const location=snapshot?.location;
  const [address,setAddress]=useState(""), [otp,setOtp]=useState("");
  const input=useRef<HTMLInputElement>(null);
  const {act,release}=useTabInput(setError,link);
  const active=workspace.tabs.find(t=>tabPath(t)===selected) || workspace.tabs[0];
  const activePath=active ? tabPath(active) : "";
  const account=active?.accountId || location?.accountId || workspace.defaultAccountId;
  const url=active?.url==="about:blank" ? "" : active?.url || "";
  useEffect(()=>setAddress(url),[url,activePath]);

  useEffect(()=>{ if (snapshot?.workspace) setWorkspace(snapshot.workspace); },[snapshot]);
  useEffect(()=>{ if (location?.tabId) setSelected(tabPath({id:location.tabId,accountId:location.accountId})); },[location?.tabId,location?.accountId]);
  const create=async (url="about:blank")=>{
    const tab={...await write<Tab>(tabsPath(account),{url}),accountId:account};
    setWorkspace(w=>({...w,tabs:[...w.tabs.filter(t=>tabPath(t)!==tabPath(tab)),tab]}));
    setSelected(tabPath(tab));
    if (url==="about:blank") input.current?.focus();
  };
  const close=async(tab:Tab)=>{
    const path=tabPath(tab);
    await act(path,"close",{});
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
    {status && status.state!=="ready" && <section className="panel"><BrowserSettingControl connection={connection}/></section>}
    {location && <div className="browser-auth-strip" role="status"><strong>浏览器授权</strong>
      <span>{location.detail || (location.status==="applied"?"已授权":location.status==="verified"?"已验证，正在恢复任务":"等待账号验证")}</span>
      {location.userCode && <code>{location.userCode}</code>}
      {location.canEnterCode && <form onSubmit={e=>{e.preventDefault();guarded(async()=>{await release();await write("/authorizations/"+location.id+"/code",{value:otp});setOtp("");});}}>
        <input type="password" autoComplete="one-time-code" aria-label="一次性验证码" placeholder="一次性验证码" value={otp} onChange={e=>setOtp(e.target.value)}/><button>提交</button></form>}
    </div>}
    {(error || network) && <p role="alert" className="browser-error">{error || network}</p>}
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
      {active && activePath ? <BrowserViewport key={activePath} path={activePath} tab={active} act={act} onError={setError} link={link}/> : <div className="browser-empty"/>}
    </section>}
  </section>;
}
