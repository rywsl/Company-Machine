import { createContext, useContext, useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { api, authHeaders } from "../api";
import "./browser-workbench.css";

type Status = { enabled: boolean; state: "disabled" | "installing" | "ready" | "failed"; progress?: number; error?: string; version?: string };
type Account = { id: string; name: string };
type Tab = { id: string; title: string; url: string; openerId?: string };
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
      status?.state === "installing" ? "正在安装 Chrome" + (status.progress != null ? " · " + Math.round(status.progress) + "%" : "") :
      status?.state === "failed" ? (status.error || "安装失败") : "启用后自动安装 Chrome，供账号登录和网页 Machine 使用。"}</small>
      {error && <small role="alert">{error}</small>}</div>
    {status?.state === "failed" && <button onClick={() => void update(true)}>重试安装</button>}
    <button className="browser-switch" type="button" role="switch" aria-label="启用内置浏览器" aria-checked={!!status?.enabled} disabled={!status || saving}
      onClick={() => void update()}><span/></button>
  </div>;
}
export function BrowserCardAction({id}:{id:string}) {
  const open = useContext(BrowserNavigation);
  return <button type="button" className="primary-button" onClick={() => open(id)}><MonitorIcon/> 打开授权页面</button>;
}
function BrowserViewport({path,token,onError}:{path:string;token:string;onError:(err:string)=>void}) {
  const img = useRef<HTMLImageElement>(null);
  const queue = useRef(Promise.resolve());
  const [frame,setFrame] = useState("");
  const extent = useRef({width:1,height:1});
  useEffect(() => {
    let live=true, timer=0, last="";
    const controller = new AbortController();
    const poll = async () => {
      try {
        const response = await fetch(base + path + "/frame",{headers:authHeaders(),signal:controller.signal});
        if (!response.ok) throw Error("页面投影暂不可用");
        const blob = await response.blob();
        if (!live) return;
        extent.current = {width:Number(response.headers.get("x-viewport-width")) || 1,height:Number(response.headers.get("x-viewport-height")) || 1};
        const next = URL.createObjectURL(blob);
        if (last) URL.revokeObjectURL(last);
        last = next; setFrame(next);
      } catch(e) { if (live) onError(message(e)); }
      if (live) timer=window.setTimeout(poll,250);
    };
    void poll();
    return () => { live=false;clearTimeout(timer);controller.abort(); if (last) URL.revokeObjectURL(last); };
  },[path,onError]);
  const send = (input:unknown) => {
    if (!token) return;
    queue.current = queue.current.then(() => write(path + "/input",{token,input})).then(()=>{}).catch(e => onError(message(e)));
  };
  const coordinates = (clientX:number,clientY:number) => {
    const box = img.current!.getBoundingClientRect();
    return {x:(clientX-box.left)*extent.current.width/box.width,y:(clientY-box.top)*extent.current.height/box.height};
  };
  const pointer = (event:PointerEvent<HTMLImageElement>,action:"down"|"up") => {
    if (!token) return;
    event.preventDefault();
    img.current?.parentElement?.querySelector("textarea")?.focus({preventScroll:true});
    send({type:"mouse",action,...coordinates(event.clientX,event.clientY),button:["left","middle","right"][event.button],buttons:event.buttons,clickCount:event.detail || 1});
  };
  const key = (event:KeyboardEvent<HTMLTextAreaElement>,action:"down"|"up") => {
    if (event.nativeEvent.isComposing || event.key === "Process" || event.keyCode === 229) return;
    if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) return;
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "v") return;
    event.preventDefault();
    send({type:"key",action,key:event.key,code:event.code,keyCode:event.keyCode,
      modifiers:(event.altKey?1:0)|(event.ctrlKey?2:0)|(event.metaKey?4:0)|(event.shiftKey?8:0)});
  };
  return <div className="browser-viewport">
    {frame ? <img ref={img} src={frame} alt="Chrome 页面投影" draggable={false} onContextMenu={e=>e.preventDefault()}
      onPointerDown={e=>pointer(e,"down")} onPointerUp={e=>pointer(e,"up")}
      onWheel={e=>send({type:"mouse",action:"wheel",...coordinates(e.clientX,e.clientY),deltaX:e.deltaX,deltaY:e.deltaY})}/> : <span>正在连接页面…</span>}
    <textarea className="browser-keyboard" aria-label="向浏览器页面输入" autoComplete="off" autoCapitalize="off" spellCheck={false} disabled={!token}
      onKeyDown={e=>key(e,"down")} onKeyUp={e=>key(e,"up")} onInput={e=>{
        if ((e.nativeEvent as InputEvent).isComposing) return;
        const text=e.currentTarget.value; if(text) send({type:"text",text}); e.currentTarget.value="";
      }} />
  </div>;
}

export function ChromeWorkbench({authorizationId,onClose}:{authorizationId?:string;onClose:()=>void}) {
  const {status,error,setError}=useStatus();
  const [accounts,setAccounts]=useState<Account[]>([]), [accountId,setAccountId]=useState("");
  const [tabs,setTabs]=useState<Tab[]>([]), [tabId,setTabId]=useState("");
  const [location,setLocation]=useState<Location>();
  const [token,setToken]=useState("");
  const [address,setAddress]=useState(""),[newAccount,setNewAccount]=useState(""),[adding,setAdding]=useState(false);
  const [otp,setOtp]=useState("");
  const client=useRef(Array.from(crypto.getRandomValues(new Uint8Array(16)),byte=>byte.toString(16).padStart(2,"0")).join(""));
  const accountPath="/accounts/"+encodeURIComponent(accountId)+"/tabs";
  const tabPath=accountPath+"/"+encodeURIComponent(tabId);
  const guarded = (call:()=>Promise<void>) => { setError(""); void call().catch(e=>setError(message(e))); };
  useEffect(()=>{
    if (!authorizationId) { setLocation(undefined);return; }
    let live=true,followed="";
    const sync=async()=>{ try {
      const l=await read<Location>("/authorizations/"+encodeURIComponent(authorizationId));
      if (!live) return;
      setLocation(l);
      if (l.tabId && l.tabId!==followed) { followed=l.tabId; setTabId(l.tabId);setAccountId(l.accountId); }
    } catch(e) { if(live) setError(message(e)); } };
    void sync();const timer=setInterval(sync,1000);return()=>{live=false;clearInterval(timer);};
  },[authorizationId,setError]);
  useEffect(()=>{
    if (status?.state!=="ready") return;
    let live=true;
    void read<Account[]>("/accounts").then(items=>{if(live){setAccounts(items);setAccountId(old=>old||items[0]?.id||"");}}).catch(e=>{if(live)setError(message(e));});
    return()=>{live=false;};
  },[status?.state,setError]);
  useEffect(()=>{
    if (!accountId || status?.state!=="ready") return;
    let live=true;
    const refresh=async()=>{try {const items=await read<Tab[]>(accountPath); if(live){setTabs(items);setTabId(old=>items.some(t=>t.id===old)?old:items[0]?.id||"");}}catch(e){if(live)setError(message(e));}};
    void refresh();const t=setInterval(refresh,1500);return()=>{live=false;clearInterval(t);};
  },[accountId,accountPath,status?.state,setError]);
  const url=tabs.find(t=>t.id===tabId)?.url || "";
  useEffect(()=>setAddress(url),[url,tabId]);
  const lease = useRef<{path:string;token:string} | undefined>(undefined);
  useEffect(()=>{
    setToken("");
    return ()=>{ const prior=lease.current;lease.current=undefined;
      if(prior)void write(prior.path+"/release",{token:prior.token}).catch(()=>{}); };
  },[tabPath]);
  const claim = async () => {
    const result=await write<{token:string}>(tabPath+"/claim",{clientId:client.current,takeover:true});
    lease.current={path:tabPath,token:result.token};setToken(result.token);
  };
  const release = async () => {await write(tabPath+"/release",{token});lease.current=undefined;setToken("");};
  useEffect(()=>{if(location?.status==="applied" && lease.current) {const l=lease.current;lease.current=undefined;setToken("");void write(l.path+"/release",{token:l.token}).catch(()=>{});}},[location?.status]);
  return <section className="page browser-page">
    <div className="page-heading"><div className="inline-reference-title"><MonitorIcon/><h1>浏览器工作台</h1></div><button className="secondary-button" onClick={onClose}>返回</button></div>
    {status?.state!=="ready" && <section className="panel"><BrowserSettings/></section>}
    {location && <div className="browser-auth-strip" role="status"><strong>浏览器授权</strong>
      <span>{location.status==="applied"?"已授权，原任务已恢复":location.detail || (location.status==="verified"?"已验证，正在恢复任务":"等待账号验证")}</span>
      {location.userCode && <code>{location.userCode}</code>}
      {location.canEnterCode && <form onSubmit={e=>{e.preventDefault();guarded(async()=>{if (token) await release(); await write("/authorizations/"+location.id+"/code",{value:otp});setOtp("");});}}><input type="password" autoComplete="one-time-code" aria-label="一次性验证码" placeholder="一次性验证码" value={otp} onChange={e=>setOtp(e.target.value)}/><button>提交</button></form>}
    </div>}
    {error && <p role="alert" className="browser-error">{error}</p>}
    {status?.state==="ready" && <>
      <div className="browser-accounts"><label>账号 <select aria-label="浏览器账号" value={accountId} onChange={e=>{setTabId("");setAccountId(e.target.value);}}>
        {!accounts.length && <option value="">请选择账号</option>}{accounts.map(a=><option key={a.id} value={a.id}>{a.name}</option>)}</select></label>
        <button className="secondary-button" onClick={()=>setAdding(!adding)}>添加账号</button>
        {(adding || !accounts.length) && <form onSubmit={e=>{e.preventDefault();guarded(async()=>{const a=await write<Account>("/accounts",{name:newAccount});setAccounts(vals=>[...vals,a]);setAccountId(a.id);setTabId("");setNewAccount("");setAdding(false);});}}>
          <input required maxLength={80} aria-label="账号名称" placeholder="账号名称" value={newAccount} onChange={e=>setNewAccount(e.target.value)}/><button>保存</button></form>}
      </div>
      {accountId && <section className="browser-window">
        <div className="browser-tabs" role="tablist">{tabs.map(t=><button key={t.id} role="tab" aria-selected={tabId===t.id} onClick={()=>setTabId(t.id)}>{t.title||t.url||"新标签页"}</button>)}
          <button aria-label="新建标签页" onClick={()=>guarded(async()=>{const t=await write<Tab>(accountPath,{});setTabs(old=>[...old.filter(item=>item.id!==t.id),t]);setTabId(t.id);})}>＋</button></div>
        {tabId && <><div className="browser-toolbar"><form onSubmit={e=>{e.preventDefault();guarded(async()=>{
          const current=lease.current?.token;if(!current)throw Error("请先接管页面");
          await write(tabPath+"/navigate",{token:current,url:address});});}}><input aria-label="网页地址" value={address} onChange={e=>setAddress(e.target.value)}/><button disabled={!token}>前往</button></form>
          <button className={token?"secondary-button":"primary-button"} onClick={()=>guarded(token?release:claim)}>{token?"交还控制":"接管页面"}</button></div>
          <BrowserViewport key={tabPath} path={tabPath} token={token} onError={setError}/></>}
      </section>}
    </>}
  </section>;
}
