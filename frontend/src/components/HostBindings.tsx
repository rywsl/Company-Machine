import { useEffect, useState } from "react";
import { api } from "../api";
import { t, type Locale } from "../i18n";
import { tr } from "../translations";
import { post, type Session } from "./ForemanSessions";
import type { Host, OwnerResource } from "./ExecutionHosts";
import type { GraphNode } from "../types";

const endpoint = "/api/v1/resource-bindings";
const kinds = ["service","gpu","account","browser","git","harness","directory"] as const;
type Kind = typeof kinds[number];
const usesLogin = (kind: Kind) => kind === "git" || kind === "browser" || kind === "harness";
const browserRegistration = /^browser:operator:([\w.:-]+):(verify|submit):([a-zA-Z0-9][\w.-]{0,47})$/;

export function bindingScope(selected: string, spaces: readonly Pick<GraphNode, "id">[], factory: boolean) {
  return (selected === "factory" && factory) || spaces.some(space => space.id === selected) ? selected : "";
}

export function approvedAccounts(host: Pick<Host,"state"|"local"|"capability">, scope: string, kind: Kind) {
  if (!usesLogin(kind) || host.local || host.state !== "ready") return [];
  return (host.capability.ownerResources ?? []).filter(({scope: ownerScope, action, ownerVersion,resourceId}) => {
    if (!ownerVersion || scope !== ownerScope) return false;
    if (kind === "harness") return action === "harness.chat" ? resourceId.startsWith("harness:fs-") :
      action === "harness.operator" && resourceId.startsWith("harness:operator:");
    if (kind === "browser") return action === "browser.check" ? !resourceId.startsWith("browser:operator:") :
      action === "browser.operator" && browserRegistration.test(resourceId);
    return ["git.read","git.fetch","git.push"].includes(action);
  });
}

function actionLabel(locale: Locale, action: string, resourceId="") {
  if (action === "harness.operator") return tr(locale,"工位执行");
  if (action === "browser.operator") return tr(locale,browserRegistration.exec(resourceId)?.[2]==="submit"?"提交表单":"核验页面");
  if (action === "git.fetch") return tr(locale,"拉取");
  if (action === "git.push") return tr(locale,"推送");
  if (action === "browser.check") return tr(locale,"检查登录状态");
  if (action === "git.read") return tr(locale,"读取仓库");
  if (action === "harness.chat") return tr(locale,"厂长对话");
  return action;
}
export function browserTaskTitle(locale:Locale,resourceId:string,names?:Map<string,string>) {
  const match=browserRegistration.exec(resourceId);
  const label=actionLabel(locale,"browser.operator",resourceId);
  return match ? (names?.get(match[1])??match[1])+" · "+match[3]+" · "+label : label+" · "+resourceId;
}
export function registrationTitle(locale: Locale,row:OwnerResource,names: Map<string,string>) {
  const {resourceId,action}=row;
  if(action==="browser.operator")return browserTaskTitle(locale,resourceId,names);
  const label=actionLabel(locale,action,resourceId);
  if (action==="harness.chat" || action==="harness.operator") {
    const id=resourceId.slice(action==="harness.chat"?"harness:".length:"harness:operator:".length);
    return label+" · "+(names.get(id)??id);
  }
  return label+" · "+resourceId;
}

export type Binding = { resourceId: string; hostId: string; scope: string; kind: Kind; action: string;
  limit: number; expiresAt: number; version: number; revoked: boolean; deviceId?: string; ownerVersion?: string; reservation?: unknown; checkpoint?: unknown; replica?: unknown; portability?: unknown };

export function replacementGrant(previous: Binding, hostId: string, registered?: OwnerResource) {
  if (!previous.revoked || !hostId || previous.hostId === hostId || previous.expiresAt <= Date.now()) return;
  // The replacement must separately authorize device, login, and any checkpoint requirements.
  if (previous.deviceId || previous.reservation || previous.checkpoint || previous.replica || previous.portability) return;
  if (usesLogin(previous.kind) && (!registered || registered.resourceId !== previous.resourceId || registered.scope !== previous.scope
    || registered.action !== previous.action || !registered.ownerVersion)) return;
  return { ...(registered && {ownerVersion:registered.ownerVersion}), resourceId: previous.resourceId, kind: previous.kind, scope: previous.scope, action: previous.action,
    limit: previous.limit, expiresAt: previous.expiresAt, expectedVersion: previous.version, hostId };
}

function kindLabel(locale: Locale, kind: Kind) {
  return kind === "account" ? tr(locale, "账号") : kind === "browser" ? tr(locale, "浏览器账号")
    : kind === "directory" ? tr(locale, "本地目录") : kind === "service" ? "Machine" : {git: "Git", gpu: "GPU", harness: "Harness"}[kind];
}

export function HostBindings({ locale, host, hosts, spaces, reload }: {
  locale: Locale; host: Host; hosts: Host[]; spaces: GraphNode[]; reload: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [bindings, setBindings] = useState<Binding[]>([]);
  const [kind, setKind] = useState<Exclude<Kind,"account">>("service");
  const factory = Boolean(host.capability.ownerResources?.some(row => row.scope === "factory")) && !spaces.some(s => s.id === "factory");
  const [selection, setScope] = useState(host.homeScope ?? spaces[0]?.id ?? (factory ? "factory" : ""));
  const scope = bindingScope(selection, spaces, factory);
  // Do not restore the old selection if a withdrawn scope returns on a later heartbeat.
  useEffect(() => {
    if (selection && !scope) setScope("");
  }, [selection, scope]);
  const [units,setUnits] = useState<{kind:string;id:string;name:string}[]>([]);
  const [sessions,setSessions] = useState<Session[]>([]);
  const [registration,setRegistration] = useState("");
  const machines=units.filter(row=>row.kind==="machine");
  const names=new Map(units.filter(row=>row.kind==="operator").map(row=>[row.id,row.name]));
  for(const session of sessions)names.set(session.id,session.name);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [version, setVersion] = useState(0);
  const [checks,setChecks]=useState<Record<string,string>>({});
  const writable = host.state !== "revoked" && host.state !== "pending";
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    const { signal } = controller;
    api<{ items: Binding[] }>(endpoint, { signal }).then(data => {
      if (!signal.aborted) setBindings(data.items);
    }).catch(e => { if (!signal.aborted) setError(e.message); });
    return () => controller.abort();
  }, [open, version]);
  useEffect(() => {
    setRegistration("");
    setUnits([]);
    setSessions([]);
    if (!writable || !open || !scope || !["harness","service","browser"].includes(kind)) return;
    const controller = new AbortController();
    const {signal}=controller;
    type Unit = { kind: string; id: string; name: string };
    if(kind==="harness")void api<{items:Session[]}>("/api/v1/foreman/sessions",{signal}).then(data=>{
      if(!signal.aborted)setSessions(data.items.filter(s=>s.kind==="chat"&&(s.businessSystemId??"factory")===scope));
    }).catch(()=>{}); // The signed identifier remains available when names are unavailable.
    if(scope==="factory"&&factory)return ()=>controller.abort();
    api<Unit[] | {items:Unit[]}>("/api/v1/business-systems/" + encodeURIComponent(scope) + "/units", { signal: controller.signal })
      .then(data => { if (!controller.signal.aborted) setUnits(Array.isArray(data) ? data : data.items); })
      .catch(e => { if (!controller.signal.aborted) setError(e.message); });
    return () => controller.abort();
  }, [writable,open,scope,kind,factory]);
  const apply = async (action: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true);
    setError("");
    try { await action(); reload(); }
    catch (e) { setError(e instanceof Error ? e.message : tr(locale,"本地服务请求失败")); }
    finally { setBusy(false); setVersion(n => n + 1); }
  };
  const checkBinding=(binding:Binding)=>apply(async()=>{
    const {resourceId,version,scope}=binding;
    const result=await post<{oid?:string|null;state?:string}>(endpoint+"/"+encodeURIComponent(resourceId)+"/check",
      {requestId:crypto.randomUUID(),scope,expectedVersion:version});
    const observation=result.oid??tr(locale,result.state==="verified"?"就绪":result.state==="missing"?"不可用":"未知");
    setChecks(values=>({...values,[resourceId+"@"+version]:observation}));
  });
  const mine = bindings.filter(entry => entry.hostId === host.hostId);
  const registered = approvedAccounts(host,scope,kind);
  const login = usesLogin(kind);
  const chosen = registered.find(row=>row.ownerVersion===registration);
  useEffect(()=>{ if(!chosen&&registration)setRegistration(""); },[chosen,registration]);
  const current = (b:Binding) => !usesLogin(b.kind) || approvedAccounts(host,b.scope,b.kind)
    .some(item => item.resourceId === b.resourceId && item.ownerVersion === b.ownerVersion && item.action === b.action);
  const accounts = mine.filter(b => usesLogin(b.kind) && current(b) && !b.revoked && b.expiresAt > Date.now());
  const targets = hosts.filter(row => row.hostId !== host.hostId && row.state === "ready");
  return <details className="control-form" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>{tr(locale,"绑定资源")}{host.homeScope && " · " + (spaces.find(s=>s.id===host.homeScope)?.label ?? host.homeScope)}</summary>
    {open && <>
      <div className="session-actions"><strong>{tr(locale,"可用账号")}</strong>{accounts.map(b => b.resourceId).join(" · ") || "—"}
        <button className="text-button" type="button" disabled={busy} onClick={()=>{reload(); setVersion(n=>n+1);}}>{t(locale,"gatewayRefresh")}</button>
      </div>
      {mine.map(binding => <div className="control-entry" key={binding.resourceId}>
        <strong>{binding.resourceId}</strong> · {binding.scope} · {actionLabel(locale,binding.action,binding.resourceId)} × {binding.limit}
        <div className="session-actions">
          {binding.revoked ? tr(locale,"已撤销") : !current(binding) ? tr(locale,"不可用") : tr(locale,"有效期至 {0}",new Date(binding.expiresAt).toLocaleString(locale))}
          {!binding.revoked && current(binding) && binding.expiresAt>Date.now() && (binding.action==="git.read"||binding.action==="browser.check") &&
            <><button type="button" className="text-button" disabled={busy||host.state!=="ready"}
              onClick={()=>void checkBinding(binding)}>{tr(locale,"查看")} · {tr(locale,"状态")}</button>
              <output>{checks[binding.resourceId+"@"+binding.version]}</output></>}
          {!binding.revoked && <button type="button" className="text-button" disabled={busy}
            onClick={() => { if(window.confirm(tr(locale,"确认撤销资源 {0}？",binding.resourceId)))
              void apply(()=>post(endpoint+"/"+encodeURIComponent(binding.resourceId)+"/revoke",{expectedVersion:binding.version})); }}>
            {tr(locale,"撤销")}</button>}
          {targets.map(target => {
            const registration = approvedAccounts(target,binding.scope,binding.kind).find(row=>row.resourceId===binding.resourceId);
            const grant = replacementGrant(binding,target.hostId,registration);
            return grant && <button key={target.hostId} className="text-button" type="button" disabled={busy}
              onClick={()=>{ if(window.confirm(tr(locale,"替换主机")+" · "+binding.resourceId+" → "+target.name))
                void apply(()=>post(endpoint,grant)); }}>{tr(locale,"替换主机")} → {target.name}</button>;
          })}
        </div>
      </div>)}
      {writable && <form className="floor-form" onSubmit={event => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        if (!scope || form.get("scope") !== scope) return;
        const selected = registered.find(row => row.ownerVersion === form.get("registration"));
        if (login && !selected) { setError(tr(locale,"操作未通过校验，请核对后重试")); return; }
        const resourceId = selected?.resourceId ?? (kind === "service" ? "machine:" : "") + String(form.get("resource")).trim();
        const previous = bindings.find(b => b.resourceId === resourceId);
        const expiresAt = Date.parse(String(form.get("expiresAt")));
        if (previous && (previous.checkpoint || previous.reservation || previous.portability || previous.replica || previous.kind!==kind || previous.hostId!==host.hostId)) {
          setError(tr(locale,"操作未通过校验，请核对后重试")); return;
        }
        if (previous && !window.confirm(resourceId+" · "+host.name+" · "+scope+" · "+tr(locale,"保存绑定"))) return;
        void apply(()=>post(endpoint,{hostId:host.hostId,scope,kind,resourceId,expiresAt,limit:1,
          ownerVersion:selected?.ownerVersion,
          action:selected?.action ?? (kind==="directory"?"cas.snapshot":"machine.call"),
          deviceId:kind==="gpu"?form.get("gpu"):undefined,expectedVersion:previous?.version}));
      }}>
        <div className="config-grid">
          <label className="config-field"><span>{tr(locale,"业务范围")}</span>
            <select name="scope" value={scope} required onChange={e=>setScope(e.target.value)}>
              {!scope && <option value="" disabled>{tr(locale,"请选择")}</option>}
              {spaces.map(s=><option key={s.id} value={s.id}>{s.label}</option>)}
              {factory && <option value="factory">{tr(locale,"全厂")}</option>}
            </select>
          </label>
          <button type="button" className="text-button" disabled={busy || !scope || scope===host.homeScope}
            onClick={()=>void apply(()=>post("/api/v1/hosts/"+encodeURIComponent(host.hostId)+"/scope",
              {homeScope:scope,expectedScope:host.homeScope??null}))}>{tr(locale,"设为主业务空间")}</button>
          <label className="config-field"><span>{tr(locale,"类型")}</span>
            <select value={kind} onChange={e=>setKind(e.target.value as Exclude<Kind,"account">)}>
              {kinds.filter(value=>value!=="account").map(value=><option key={value} value={value}>{kindLabel(locale,value)}</option>)}
            </select>
          </label>
          <label className="config-field"><span>{tr(locale,"资源标识")}</span>
            {kind==="service"? <select name="resource" required>{machines.map(row=><option key={row.id} value={row.id}>{row.name}</option>)}</select>
              : login ? <select key={scope+":"+kind} name="registration" required value={chosen?.ownerVersion??""} onChange={event=>setRegistration(event.target.value)}>
                <option value="">{registered.length ? tr(locale,"选择账号") : tr(locale,"不可用")}</option>
                {registered.map(row=><option key={row.ownerVersion} value={row.ownerVersion}>{registrationTitle(locale,row,names)}</option>)}
              </select> : <input key={kind} name="resource" required />}
          </label>
          {kind==="gpu"?<label className="config-field"><span>GPU</span><select name="gpu" required>
            {host.capability.gpus.map(g=><option key={g.id} value={g.id}>{g.id}</option>)}</select></label>:
            kind!=="service" && <label className="config-field"><span>{tr(locale,"允许动作")}</span>
              <span>{chosen?actionLabel(locale,chosen.action,chosen.resourceId):login?"—":"cas.snapshot"}</span></label>}
          <label className="config-field"><span>{tr(locale,"到期时间")}</span><input name="expiresAt" type="datetime-local" required /></label>
        </div>
        <button className="secondary-button" type="submit" disabled={busy || !scope || Boolean(login && !registered.length)}>{tr(locale,"保存绑定")}</button>
      </form>}
      {error && <p role="alert">{error}</p>}
    </>}
  </details>;
}
