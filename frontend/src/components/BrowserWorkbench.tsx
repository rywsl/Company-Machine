import { tr } from "../translations";
import { t } from "../i18n";
import { documentLocale, useLocale } from "../locale";
import { createContext, useCallback, useContext, useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { WorkbenchConnection, browserTabTitle, verificationLabel, type BrowserDialog, type Snapshot, type Tab, type Status } from "./workbench-connection";
import { api } from "../api";
import { chromeFramePoint, displayChromeFrame } from "./chrome-projection";
import "./browser-workbench.css";

const message = (reason: unknown) => reason instanceof Error ? reason.message : tr(documentLocale(), "操作未完成");
export const BrowserNavigation = createContext<(authorizationId?: string) => void>(() => {});
export function MonitorIcon() { return <span aria-hidden="true" className="browser-monitor-icon" />; }
export function BrowserActionIcon({kind}: {kind: "open" | "confirm"}) {
  return <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    <path d={kind === "confirm" ? "M4 12l5 5L20 6" : "M14 3h7v7M21 3L11 13M10 4H5a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h13a2 2 0 0 0 2-2v-5"} />
  </svg>;
}

function useWorkbench(workspace:boolean, authorization?:string, onFinished?:()=>void) {
  const [link] = useState(() => new WorkbenchConnection());
  const [snapshot,setSnapshot] = useState<Snapshot>();
  const [error,setError] = useState("");
  const [network,setNetwork] = useState("");
  useEffect(() => link.connect(workspace,authorization,setSnapshot,setNetwork,onFinished),[link,workspace,authorization,onFinished]);
  return {link,snapshot,status:snapshot?.status,error,setError,network};
}
export function useBrowserPreferences() { return useWorkbench(false); }
export const BrowserPreferences = createContext<ReturnType<typeof useBrowserPreferences> | null>(null);
export function BrowserSettings() {
  const connection=useContext(BrowserPreferences);
  return connection && <BrowserSettingControl connection={connection}/>;
}
function BrowserSettingControl({connection}:{connection:ReturnType<typeof useWorkbench>}) {
  const locale = useLocale();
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
    <div><strong>{tr(locale, "内置浏览器")}</strong><small>{status?.state === "ready" ? tr(locale, "Chrome 已就绪") + (status.version ? " · " + status.version : "") :
      status?.state === "starting" ? tr(locale, "正在启动 Chrome…") :
      status?.state === "installing" ? tr(locale, "正在安装 Chrome") + (status.progress != null ? " · " + Math.round(status.progress) + "%" : "") :
      status?.state === "failed" ? (status.error || tr(locale, "Chrome 启动失败")) : tr(locale, "优先使用本机 Chrome 或 Chromium，未找到时会单独下载 Chrome。")}</small>
      {(error || network) && <small role="alert">{error || network}</small>}</div>
    {status?.state === "failed" && <button type="button" className="secondary-button" disabled={saving}
      onClick={() => void update("retry")}>{t(locale, "recycleRetry")}</button>}
    <button className="browser-switch" type="button" role="switch" aria-label={tr(locale, "启用内置浏览器")} aria-checked={!!status?.enabled} disabled={!status || saving}
      onClick={() => void update({enabled:!status?.enabled})}><span/></button>
  </div>
    {status?.enabled && <div className="browser-setting-child">
      <span>{tr(locale, "显示浏览器工作台")}</span>
      <button className="browser-switch" type="button" role="switch" aria-label={tr(locale, "显示浏览器工作台")}
        aria-checked={status.showWorkbench === true} disabled={saving}
        onClick={() => void update({showWorkbench:!status.showWorkbench})}><span/></button>
    </div>}
  </>;
}
export function BrowserCardAction({id, disabled, busy, secondary}:{id:string; disabled:boolean; busy:boolean; secondary:boolean}) {
  const locale = useLocale();
  const open = useContext(BrowserNavigation);
  return <button type="button" className={`auth-open-site ${secondary ? "secondary-button" : "primary-button"}`}
    disabled={busy} onClick={() => open(disabled ? undefined : id)}>
    <MonitorIcon/>{disabled ? tr(locale, "打开浏览器设置") : tr(locale, "在 MAO 浏览器中继续")}
  </button>;
}
type Workspace = { tabs: Tab[]; defaultAccountId: string };
const tabsPath = (account: string) => "/accounts/" + encodeURIComponent(account) + "/tabs";
const tabPath = (tab: Pick<Tab, "id" | "accountId">) => tabsPath(tab.accountId) + "/" + encodeURIComponent(tab.id);

function useTabInput(onError: (message: string) => void, link:WorkbenchConnection) {
  const locale = useLocale();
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
    const generation=link.displayGeneration;
    const run = queue.current.then(async () => {
      if (!mounted.current || epoch !== link.epoch) throw Error(tr(locale, "连接已改变，请检查页面后重试"));
      clearTimeout(releaseTimer.current);
      if (lease.current?.path !== path || lease.current.epoch !== epoch) {
        await release();
        if (epoch !== link.epoch) throw Error(tr(locale, "连接已改变，请检查页面后重试"));
        const result = await write<{token: string}>(path + "/claim", {clientId: client.current, takeover: true},generation);
        if (epoch !== link.epoch) throw Error(tr(locale, "连接已改变，请检查页面后重试"));
        lease.current = {path, token: result.token,epoch};
      }
      try {
        return await write(path + "/" + action, {...payload, token: lease.current.token},generation);
      } catch (e) {
        await release();
        throw e;
      } finally {
        // Only an active gesture holds the page. Watching frames never claims it.
        if (!hold) releaseTimer.current = window.setTimeout(() => { void queue.current.then(release); }, 700);
      }
    });
    queue.current = run.then(() => undefined, e => { if (mounted.current) onError(message(e)); });
    return run;
  }, [onError, release, link, write]);
  return {act, release};
}

function BrowserViewport({path,act,onError,link,tab}:{path:string;act:ReturnType<typeof useTabInput>["act"];onError:(err:string)=>void;link:WorkbenchConnection;tab:Tab}) {
  const locale = useLocale();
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
      painter=displayChromeFrame(image.current!,width,height,()=>setConnected(true),onError);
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
  const lastMove = useRef(0);
  const pointer = (event:PointerEvent<HTMLCanvasElement>,action:"down"|"move"|"up") => {
    if (action!=="down" && !event.currentTarget.hasPointerCapture(event.pointerId)) return;
    if (action==="move" && (!event.buttons || performance.now()-lastMove.current<45)) return;
    const point=chromeFramePoint(event.currentTarget,event.clientX,event.clientY);
    if (!point) return;
    event.preventDefault();
    if (action==="down") { event.currentTarget.setPointerCapture(event.pointerId); keyboard.current?.focus({preventScroll:true}); }
    if (action==="move") lastMove.current=performance.now();
    send({type:"mouse",action,...point,button:["left","middle","right"][event.button] ?? "left",
      buttons:event.buttons,clickCount:event.detail||1}, Boolean(event.buttons));
  };
  useEffect(() => {
    const canvas=image.current!;
    const wheel = (event:WheelEvent) => {
      const point=chromeFramePoint(canvas,event.clientX,event.clientY);
      if (!point) return;
      event.preventDefault();
      const factor = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? canvas.clientHeight : 1;
      send({type:"mouse",action:"wheel",...point,deltaX:event.deltaX*factor,deltaY:event.deltaY*factor});
    };
    canvas.addEventListener("wheel",wheel,{passive:false});
    return () => canvas.removeEventListener("wheel",wheel);
  },[send]);
  const key = (e:KeyboardEvent<HTMLTextAreaElement>,action:"down"|"up") => {
    if (e.nativeEvent.isComposing || e.keyCode===229 || e.key==="Process") return;
    if (e.key.length===1 && !e.ctrlKey && !e.metaKey && !e.altKey) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase()==="v") return;
    e.preventDefault();
    send({type:"key",action,key:e.key,code:e.code,keyCode:e.keyCode,modifiers:(e.altKey?1:0)|(e.ctrlKey?2:0)|(e.metaKey?4:0)|(e.shiftKey?8:0)});
  };
  return <div ref={viewport} className="browser-viewport">
    <canvas ref={image} role="img" aria-label={tr(locale, "Chrome 页面投影")} hidden={!connected} onContextMenu={e=>e.preventDefault()}
      onPointerDown={e=>pointer(e,"down")} onPointerMove={e=>pointer(e,"move")} onPointerUp={e=>pointer(e,"up")} onPointerCancel={e=>pointer(e,"up")}/>
    {!connected && <span>{tr(locale, "正在连接页面…")}</span>}
    <textarea ref={keyboard} className="browser-keyboard" aria-label={tr(locale, "向浏览器页面输入")} autoComplete="off" spellCheck={false}
      onKeyDown={e=>key(e,"down")} onKeyUp={e=>key(e,"up")} onInput={e=>{
        if ((e.nativeEvent as InputEvent).isComposing) return;
        if (e.currentTarget.value) send({type:"text",text:e.currentTarget.value});
        e.currentTarget.value="";
      }} onPaste={e=>{
        const text=e.clipboardData.getData("text/plain");
        if (text) { e.preventDefault(); send({type:"clipboard",action:"paste",text}); }
      }}/>
  </div>;
}

function RemoteDialog({dialog,respond}:{dialog:BrowserDialog; respond:(accept:boolean,text?:string)=>Promise<void>}) {
  const locale = useLocale();
  const [text,setText]=useState("");
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const answer=async(accept:boolean)=>{
    if (busy) return;
    setBusy(true);
    try { await respond(accept,dialog.type==="prompt" && accept ? text : undefined); }
    catch { setError(tr(locale, "对话框状态已改变，请检查当前页面")); }
    finally { setText(""); setBusy(false); }
  };
  return <div className="browser-dialog-backdrop"><section className="browser-js-dialog" role="alertdialog" aria-modal="true" aria-label={tr(locale, "网站对话框")}
    onKeyDown={event => {
      if (event.nativeEvent.isComposing) return;
      if (event.key === "Escape" && dialog.type !== "alert") {
        event.stopPropagation();
        void answer(false);
      } else if (event.key === "Enter" && event.target instanceof HTMLInputElement) {
        event.preventDefault();
        void answer(true);
      }
    }}>
    <strong>{dialog.origin || tr(locale, "网站对话框")}</strong>
    <p>{dialog.message || (dialog.type==="beforeunload" ? tr(locale, "离开当前页面？") : tr(locale, "网站请求确认"))}</p>
    {dialog.type==="prompt" && <input autoFocus disabled={busy} aria-label={tr(locale, "回应网站对话框")} autoComplete="off" maxLength={4096} value={text} onChange={e=>setText(e.target.value)}/>}
    {error && <small role="alert">{error}</small>}
    <div>{dialog.type!=="alert" && <button type="button" className="secondary-button" autoFocus={dialog.type!=="prompt"} disabled={busy} onClick={()=>void answer(false)}>{t(locale, "recycleCancel")}</button>}
      <button type="button" className="primary-button" autoFocus={dialog.type==="alert"} disabled={busy} onClick={()=>void answer(true)}>{tr(locale, "确定")}</button></div>
  </section></div>;
}

export function ChromeWorkbench({authorizationId,onClose}:{authorizationId?:string;onClose:()=>void}) {
  const locale = useLocale();
  const closeRef=useRef(onClose);
  closeRef.current=onClose;
  const finish=useCallback(()=>closeRef.current(),[]);
  const connection=useWorkbench(true,authorizationId,finish);
  const {status,error,setError,network,snapshot,link}=connection;
  const write=link.command;
  const [fullWorkspace,setWorkspace]=useState<Workspace>({tabs:[],defaultAccountId:"workspace-default"});
  const workspace=authorizationId ? snapshot?.workspace ?? {tabs:[],defaultAccountId:""} : fullWorkspace;
  const [selected,setSelected]=useState("");
  const [requesting,setRequesting]=useState<"cancel"|"open-verification"|"confirm-login">();
  const location=snapshot?.location;
  const [address,setAddress]=useState("");
  const input=useRef<HTMLInputElement>(null);
  const fileInput=useRef<HTMLInputElement>(null);
  const {act}=useTabInput(setError,link);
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
  const authorizationAction=async(action:"cancel"|"open-verification"|"confirm-login")=>{
    if (!authorizationId || requesting) return;
    setError("");
    setRequesting(action);
    try {
      await api("/api/v1/browser/authorizations/"+encodeURIComponent(authorizationId)+"/"+action,{
        method:"POST",headers:{"content-type":"application/json"},body:"{}",
      });
      if (action!=="open-verification") onClose();
    } catch (error) { setError(message(error)); }
    finally { setRequesting(undefined); }
  };
  const upload=async(file:File)=>{
    if (!activePath) return;
    if (file.size > 128 * 1024 * 1024) throw Error(tr(locale, "上传文件不能超过 128 MB"));
    const bytes=new Uint8Array(await file.arrayBuffer());
    const chunk=0x6000;
    const start=await act(activePath,"file-upload",{phase:"start",name:file.name,mimeType:file.type,size:file.size});
    const transferId=(start as {transferId?:unknown}).transferId;
    if (typeof transferId !== "string") throw Error(tr(locale, "浏览器文件暂存未返回传输标识"));
    for(let offset=0;offset<bytes.length;offset+=chunk) {
      let binary="";
      const part=bytes.subarray(offset,Math.min(bytes.length,offset+chunk));
      binary=String.fromCharCode(...part);
      await act(activePath,"file-upload",{phase:"chunk",transferId,offset,base64:btoa(binary)});
    }
    const completed=await act(activePath,"file-upload",{phase:"complete",transferId});
    const fileHandle=(completed as {id?:unknown}).id;
    if (typeof fileHandle !== "string") throw Error(tr(locale, "浏览器文件暂存未返回文件句柄"));
    await act(activePath,"file-upload",{fileHandle});
  };
  return <section className="page browser-page" aria-label={tr(locale, "浏览器工作台")}>
    <header className="browser-titlebar"><button className="browser-back" aria-label={tr(locale, "返回上一工作区")} title={tr(locale, "返回上一工作区")} onClick={onClose}>‹</button><MonitorIcon/><h1>{authorizationId ? tr(locale, "MAO 浏览器 · 授权页面") : tr(locale, "浏览器工作台")}</h1></header>
    {!authorizationId && status && status.state!=="ready" && <section className="panel"><BrowserSettingControl connection={connection}/></section>}
    {authorizationId && !status && !network && <div className="browser-empty" role="status">{tr(locale, "正在连接 MAO 浏览器…")}</div>}
    {authorizationId && <div className="browser-auth-strip">
      <div className="browser-auth-summary">
        <strong>{tr(locale, "浏览器授权")}</strong>
        <span role="status">{location?.verification ? verificationLabel(location.verification, locale) : location?.canConfirmLogin ? tr(locale, "登录完成后，请在这里确认") : location?.detail || tr(locale, "正在连接授权页面…")}</span>
        {location?.userCode && <code dir="ltr">{location.userCode}</code>}
      </div>
      <div className="browser-auth-actions" role="group" aria-label={tr(locale, "浏览器授权")} aria-busy={!!requesting}>
        {location?.canOpenVerification && <button type="button" className="secondary-button" disabled={!!requesting}
          title={location.verification?.verificationOriginPath} onClick={()=>void authorizationAction("open-verification")}>
          <BrowserActionIcon kind="open" />{requesting==="open-verification" ? tr(locale, "正在打开…") : tr(locale, "打开验证页")}
        </button>}
        <button type="button" className="browser-cancel" disabled={!!requesting} onClick={()=>void authorizationAction("cancel")}>
          {requesting==="cancel" ? tr(locale, "正在取消…") : tr(locale, "取消授权")}
        </button>
        {location?.canConfirmLogin && <button type="button" className="primary-button browser-confirm-login" disabled={!!requesting}
          onClick={()=>void authorizationAction("confirm-login")}>
          <BrowserActionIcon kind="confirm" />{requesting==="confirm-login" ? tr(locale, "正在确认…") : tr(locale, "我已登录，继续任务")}
        </button>}
      </div>
    </div>}
    {(error || network) && <p role="status" className={status?.state==="ready" ? "browser-connection-notice" : "browser-error"}>{network || error}</p>}
    {status?.state==="ready" && <section className="browser-window">
      <div className="browser-tabs" role="tablist" aria-label={tr(locale, "浏览器标签页")}>
        {workspace.tabs.map(t=>{
          const path=tabPath(t), title=browserTabTitle(t, Boolean(authorizationId), locale);
          return <div className="browser-tab" data-active={activePath===path} key={path} onAuxClick={e=>{if(!authorizationId && e.button===1){e.preventDefault();guarded(()=>close(t));}}}>
            <button role="tab" className="browser-tab-select" aria-selected={activePath===path} title={title} onClick={()=>setSelected(path)}
              onKeyDown={e=>{if(!authorizationId && e.key==="Delete"){e.preventDefault();guarded(()=>close(t));}}}><span className="browser-globe" aria-hidden="true"/><span>{title}</span></button>
            {!authorizationId && <button className="browser-tab-close" aria-label={tr(locale, "关闭标签页") + " "+title} title={tr(locale, "关闭标签页")} onClick={()=>guarded(()=>close(t))}>×</button>}
          </div>;
        })}
        {!authorizationId && <button className="browser-tab-add" aria-label={tr(locale, "新建标签页")} title={tr(locale, "新建标签页")} onClick={()=>guarded(()=>create())}>＋</button>}
      </div>
      {authorizationId ? <div className="browser-toolbar"><div className="browser-omnibox auth-origin"><span aria-hidden="true" className="browser-globe"/><bdi>{url}</bdi></div></div> :
      <form className="browser-toolbar" onSubmit={e=>{e.preventDefault();guarded(async()=>{
        const raw=address.trim(); if (!raw) return;
        const next=/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) || raw==="about:blank" ? raw : "https://"+raw;
        if (activePath) await act(activePath,"navigate",{url:next}); else await create(next);
      });}}>
        <div className="browser-omnibox"><span aria-hidden="true" className="browser-globe"/><input ref={input} aria-label={tr(locale, "网页地址")} placeholder={tr(locale, "输入网址")} autoCapitalize="off" autoComplete="off" spellCheck={false} value={address}
          onChange={e=>setAddress(e.target.value)} onFocus={e=>e.target.select()}/>
          <button type="submit" aria-label={tr(locale, "前往")} title={tr(locale, "前往")} disabled={!address.trim()}>→</button>
          <button type="button" className="browser-upload-button" aria-label={tr(locale, "上传文件")} title={tr(locale, "上传文件")} disabled={!activePath}
            onClick={()=>fileInput.current?.click()}>⇧</button>
          <input ref={fileInput} type="file" className="browser-file-input" onChange={e=>{const file=e.target.files?.[0];e.currentTarget.value="";if(file) guarded(()=>upload(file));}} />
        </div>
      </form>}
      {active && activePath ? <BrowserViewport key={activePath + "/" + (snapshot?.viewRevision ?? 0)} path={activePath} tab={active} act={act} onError={setError} link={link}/> : <div className="browser-empty"/>}
      {authorizationId && activePath && snapshot?.dialog && <RemoteDialog key={snapshot.dialog.id} dialog={snapshot.dialog} respond={async(accept,promptText)=>{
        await write(activePath+"/dialog",{dialogId:snapshot.dialog!.id,accept,promptText});
      }}/>}
    </section>}
  </section>;
}
