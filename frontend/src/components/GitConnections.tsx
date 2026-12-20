import { useEffect, useRef, useState } from "react";
import { api, ApiError } from "../api";
import { t, type Locale } from "../i18n";
import { tr } from "../translations";
import { post } from "./ForemanSessions";
import "./git-connections.css";

const base = "/api/v1/git/";
const methods = { public: "HTTPS", token: "Personal Access Token", manager: "Git Credential Manager",
  "ssh-agent": "SSH Agent", "deploy-key": "Deploy Key", "github-app": "GitHub App", "gitlab-oauth": "GitLab OAuth" };
type Login = keyof typeof methods;
type HostChoice = {hostId:string; name:string; scope:string; resourceId:string; version:number; branch:string;
  action:"git.fetch"|"git.push";login:"manager"|"ssh-agent"|"deploy-key"};
type HostTarget = Omit<HostChoice,"name"|"version"|"login"> & {expectedVersion:number};
type Repo = { repoId: string; hostBindings?:HostChoice[]; remote?: { url: string; account: string; login: Login; write: boolean; expiresAt: number;
  authorization?: string; autoFetchMinutes: number; hostBinding?: HostTarget }; tokens: { id: string; write: boolean; expiresAt: number }[] };
type Inventory = { gitAvailable: boolean; repositories: Repo[] };

const icons = {
  chevron: "m6 9 6 6 6-6",
  refresh: "M21 10A9 9 0 0 0 6 5l-3 3m0-5v5h5M3 14a9 9 0 0 0 15 5l3-3m0 5v-5h-5",
  add: "M5 12h14m-7-7v14",
  pending: "M21 12a9 9 0 1 1-9-9",
};

function GitIcon({name}: {name: keyof typeof icons}) {
  return <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={icons[name]} /></svg>;
}

export function gitHostKey(option:HostChoice|HostTarget) {
  return JSON.stringify([option.hostId,option.scope,option.resourceId,option.branch,option.action,
    "version" in option?option.version:option.expectedVersion]);
}

export function gitGrant(form: FormData, login: Login, host?:HostChoice) {
  const key = (name: string) => String(form.get(name) ?? "").trim();
  if(host) return {...(host.login!=="deploy-key"&&{url:key("url"),account:key("account")}),login:host.login,write:host.action==="git.push",
    ttlSeconds:Number(form.get("hours"))*3600,autoFetchMinutes:host.action==="git.fetch"?Number(form.get("interval")):0,
    hostBinding:{resourceId:host.resourceId,scope:host.scope,expectedVersion:host.version,branch:host.branch}};
  return { url: key("url"), login, write: login !== "public" && form.get("access") === "write",
    ttlSeconds: Number(form.get("hours")) * 3600, autoFetchMinutes: Number(form.get("interval")),
    ...(login !== "public" && {account:key("account")}),
    ...(login === "token" && {token:key("token")}),
    ...((login === "github-app" || login === "gitlab-oauth") && {clientId:key("clientId")}),
    ...(login === "github-app" && {installationId:Number(form.get("installationId")),repositoryId:Number(form.get("repositoryId")),
      privateKey:key("privateKey")}) };
}

export function GitConnections({locale}: { locale: Locale }) {
  const [open,setOpen] = useState(false);
  const [data,setData] = useState<Inventory>();
  const [id,setId] = useState("");
  const [localLogin,setLogin] = useState<Login>("public");
  const [selection,setSelection] = useState<string>();
  const [version,setVersion] = useState(0);
  const [error,setError] = useState("");
  const [refreshing,setRefreshing] = useState(false);
  const [pending,setPending] = useState("");
  const busy = Boolean(pending);
  const tokenPanel = useRef<HTMLDetailsElement>(null);
  const [token,setToken] = useState("");
  const [link,setLink] = useState("");
  const repo = data?.repositories.find(row=>row.repoId===id);
  const remote = repo?.remote;
  const choices = repo?.hostBindings??[];
  const target = selection??(remote?.hostBinding?gitHostKey(remote.hostBinding):"local");
  const host = choices.find(entry=>gitHostKey(entry)===target);
  const unavailable = target!=="local"&&!host;
  const login = host?.login??(unavailable&&remote?.login==="deploy-key"?"deploy-key":localLogin);
  const permission = (action:HostChoice["action"]) => tr(locale,action==="git.fetch"?"拉取":"推送");
  const access = (write:boolean) => tr(locale,write?"读写":"只读");
  useEffect(()=>{
    if(!open) return;
    const controller = new AbortController();
    setRefreshing(true);
    api<Inventory>(base+"repositories",{signal:controller.signal}).then(result=>{
      if (!controller.signal.aborted) setData(result);
    }).catch(e=>{if(!controller.signal.aborted)setError(e.message);})
      .finally(()=>{if(!controller.signal.aborted)setRefreshing(false);});
    return ()=>controller.abort();
  },[open,version]);
  function choose(value:string) {
    setId(value); setToken(""); setLink(""); setError(""); setLogin("public"); setSelection(undefined);
  }
  const act = async (action:string, input:object={},repoId=id) => {
    if(busy) return;
    setPending(action); setError(""); setLink(""); setToken("");
    try {
      const result=await post<{authorizeUrl?:string;token?:string}>(base+action,{requestId:crypto.randomUUID(),repoId,...input});
      if(action==="repositories")choose(repoId);
      if(result.token && tokenPanel.current?.open)setToken(result.token);
      if(result.authorizeUrl && new URL(result.authorizeUrl).protocol==="https:") setLink(result.authorizeUrl);
      setVersion(n=>n+1);
    } catch (e) {
      const code=e instanceof ApiError ? (e.payload as {code?:string}|null)?.code : null;
      setError((e instanceof Error ? e.message : tr(locale,"本地服务请求失败"))+(code?" · "+code:""));
    } finally {setPending("");}
  };
  return <details lang={locale} className="detail-collapse control-form git-connections" onToggle={e=>{
    setOpen(e.currentTarget.open);
    if(!e.currentTarget.open)choose("");
  }}>
    <summary>{tr(locale,"Git 连接")}<GitIcon name="chevron" /></summary>
    {open && <>
      <div className="session-actions git-row">
        <label className="config-field"><span>{tr(locale,"代码仓库")}</span>
          <select disabled={busy} value={id} title={id || undefined} onChange={e=>choose(e.target.value)}>
          <option value="">{tr(locale,"新建")}</option>
          {data?.repositories.map(row=><option key={row.repoId}>{row.repoId}</option>)}
        </select></label>
        <button type="button" className="secondary-button" disabled={busy || refreshing} aria-busy={refreshing}
          onClick={()=>{setError("");setVersion(n=>n+1);}}>
          <GitIcon name={refreshing ? "pending" : "refresh"} />{t(locale,"gatewayRefresh")}
        </button>
        {data && !data.gitAvailable && <small>Git CLI · {tr(locale,"未配置")}</small>}
      </div>
      {!id && <form className="session-actions git-row" onSubmit={e=>{
        e.preventDefault();
        void act("repositories",{},String(new FormData(e.currentTarget).get("name")).trim());
      }}>
        <label className="config-field"><span>{tr(locale,"名称")}</span>
          <input name="name" autoComplete="off" placeholder={tr(locale,"例如 product-web")}
            required maxLength={96} pattern="[a-z0-9][a-z0-9_\-]*" disabled={busy} />
        </label>
        <button className="primary-button" disabled={busy} aria-busy={pending==="repositories"} type="submit">
          <GitIcon name={pending==="repositories" ? "pending" : "add"} />{tr(locale,"新建")}
        </button>
      </form>}
      {repo && <div key={id} className="control-entry">
        <code>{window.location.origin}/git/{id}.git</code>
        {remote && <>
          <p>{remote.login==="deploy-key"?remote.hostBinding?.resourceId:<>{remote.url} · {remote.account}</>} · {methods[remote.login]}</p>
          <small>{remote.hostBinding && <>{tr(locale,"执行位置")} · {remote.hostBinding.hostId} · {remote.hostBinding.branch} · </>}
            {tr(locale,"允许动作")} · {remote.hostBinding?permission(remote.hostBinding.action):access(remote.write)} · {tr(locale,"有效期至 {0}",new Date(remote.expiresAt).toLocaleString(locale))}
            {remote.authorization && " · "+tr(locale,remote.authorization==="ready"?"已授权":"待处理")}</small>
          <div className="session-actions">
            {remote.hostBinding?.action!=="git.push" && <button type="button" className="text-button" disabled={busy||!data?.gitAvailable||remote.expiresAt<=Date.now()}
              onClick={()=>void act("fetch")}>Git fetch</button>}
            {remote.login==="github-app" && <button type="button" className="text-button" disabled={busy}
              onClick={()=>void act("authorize")}>{tr(locale,"确认")}</button>}
            <button type="button" className="text-button git-revoke" disabled={busy}
              onClick={()=>{if(window.confirm(tr(locale,"取消授权")+" · "+(remote.url||remote.hostBinding?.resourceId||id)))void act("disconnect");}}>{tr(locale,"取消授权")}</button>
          </div>
        </>}
        {link && <a href={link} target="_blank" rel="noopener noreferrer">GitLab OAuth · {tr(locale,"等待你确认登录")}</a>}
        <form autoComplete="off" className="floor-form" key={remote?.url ?? "new"} onSubmit={e=>{
          e.preventDefault();
          const form = e.currentTarget;
          if(unavailable)return;
          const input = gitGrant(new FormData(form),login,host);
          if(remote&&!window.confirm(tr(locale,"保存绑定")+" · "+id+" → "+(input.url||host?.resourceId||id))) return;
          for(const key of ["privateKey","token"]) {
            const field=form.elements.namedItem(key) as HTMLInputElement|null;
            if(field)field.value="";
          }
          void act("connect",input);
        }}>
          <div className="config-grid">
            {(choices.length>0||target!=="local") && <label className="config-field"><span>{tr(locale,"执行位置")}</span>
              <select value={target} disabled={busy} onChange={event=>{setSelection(event.target.value);setLogin("public");}}>
                <option value="local">{tr(locale,"本机")}</option>
                {unavailable&&<option disabled value={target}>{tr(locale,"不可用")}</option>}
                {choices.map(row=><option key={gitHostKey(row)} value={gitHostKey(row)}>
                  {row.name} · {row.branch} · {permission(row.action)} · {row.resourceId}{row.login==="deploy-key"&&" · Deploy Key"}
                </option>)}
              </select></label>}
            {login!=="deploy-key"&&<label className="config-field"><span>{tr(locale,"服务地址")}</span>
              <input required name="url" type="url" defaultValue={remote?.url} placeholder={login==="ssh-agent"?"ssh://git@example.org/org/repo.git":"https://example.org/org/repo.git"} /></label>}
            <label className="config-field"><span>{tr(locale,"凭据来源")}</span>
              <select value={login} disabled={target!=="local"} onChange={e=>setLogin(e.target.value as Login)}>
                {Object.entries(methods).filter(([value])=>value!=="deploy-key"||target!=="local"&&login===value).map(([value,label])=><option key={value} value={value}>{label}</option>)}
              </select></label>
            {login!=="public" && <>
              {login!=="deploy-key"&&<label className="config-field"><span>{tr(locale,"账号")}</span><input key={target} name="account" defaultValue={remote?.hostBinding&&target===gitHostKey(remote.hostBinding)?remote.account:undefined} required /></label>}
              <label className="config-field"><span>{tr(locale,"允许动作")}</span>{host?<span>{permission(host.action)}</span>:<select name="access">
                <option value="read">{access(false)}</option><option value="write">{access(true)}</option></select>}</label>
            </>}
            {login==="token" && <label className="config-field"><span>Personal Access Token</span>
              <input name="token" required type="password" autoComplete="new-password" /></label>}
            {(login==="github-app"||login==="gitlab-oauth") && <label className="config-field"><span>Client ID</span><input name="clientId" required /></label>}
            {login==="github-app" && <>
              <label className="config-field"><span>Installation ID</span><input name="installationId" type="number" min={1} required /></label>
              <label className="config-field"><span>Repository ID</span><input name="repositoryId" type="number" min={1} required /></label>
              <label className="config-field"><span>PEM · {tr(locale,"凭据")}</span>
                <textarea name="privateKey" required autoComplete="off" spellCheck={false} /></label>
            </>}
            <label className="config-field"><span>{tr(locale,"有效期（小时）")}</span>
              <input type="number" min={1} max={8760} name="hours" required defaultValue={24} /></label>
            <label className="config-field"><span>{tr(locale,"自动拉取间隔（分钟，0 关闭）")}</span>
              <input key={target} type="number" min={0} max={10080} name="interval" required disabled={host?.action==="git.push"} defaultValue={host?.action==="git.push"?0:remote?.autoFetchMinutes??0} /></label>
          </div>
          <button className="primary-button" disabled={busy||unavailable} aria-busy={pending==="connect"} type="submit">
            {pending==="connect" && <GitIcon name="pending" />}{tr(locale,"保存绑定")}
          </button>
        </form>
        <details ref={tokenPanel} onToggle={event=>{if(!event.currentTarget.open)setToken("");}}>
          <summary>{tr(locale,"Git 客户端令牌")}<GitIcon name="chevron" /></summary>
          {repo.tokens.map(row=><div className="session-actions" key={row.id}>
            <div><code>{row.id}</code><small>{access(row.write)} · {tr(locale,"有效期至 {0}",new Date(row.expiresAt).toLocaleString(locale))}</small></div>
            <button className="text-button git-revoke" type="button" disabled={busy}
              onClick={()=>{if(window.confirm(tr(locale,"撤销")+" · "+row.id))void act("revoke",{tokenId:row.id});}}>{tr(locale,"撤销")}</button>
          </div>)}
          <form className="session-actions git-row git-token-form" onSubmit={e=>{
            e.preventDefault(); const form=new FormData(e.currentTarget);
            void act("tokens",{write:form.get("grant")==="write",ttlSeconds:Number(form.get("ttl"))*3600});
          }}>
            <label className="config-field"><span>{tr(locale,"允许动作")}</span>
              <select name="grant" disabled={busy}><option value="read">{access(false)}</option><option value="write">{access(true)}</option></select>
            </label>
            <label className="config-field"><span>{tr(locale,"有效期（小时）")}</span>
              <input required name="ttl" type="number" defaultValue={24} min={1} max={8760} disabled={busy} />
            </label>
            <button disabled={busy} className="primary-button" aria-busy={pending==="tokens"} type="submit">
              <GitIcon name={pending==="tokens" ? "pending" : "add"} />{tr(locale,"新建")}
            </button>
          </form>
          {token && <input readOnly type="password" autoComplete="off" onFocus={e=>e.currentTarget.select()} value={token} aria-label={tr(locale,"Git 客户端令牌")} />}
        </details>
      </div>}
      {error && <p role="alert">{error}</p>}
    </>}
  </details>;
}
