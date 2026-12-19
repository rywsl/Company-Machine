import { useEffect, useState } from "react";
import { api, ApiError } from "../api";
import { tr } from "../translations";
import { t, type Locale } from "../i18n";
import { post } from "./ForemanSessions";
import { browserTaskTitle } from "./HostBindings";

type Effect = { effect_id:string; target_id:string; operation:string; spec_hash:string; fence:number };
type Review = { id:string; unit_run_id:string; run_id:string; reason:string; attempt:number; state:string };
type Item = { kind:"delivery"; value:Effect } | { kind:"unit"; value:Review };
const key = (item:Item) => item.kind==="unit"?item.value.id:item.value.effect_id;

export function reviewAction(item:Item) {
  if (item.kind==="delivery") {
    if(item.value.operation==="foreman.restore")return "foreman";
    if(item.value.operation==="browser.operator.submit")return "browser";
    return item.value.operation==="git.push"?"git":"delivery";
  }
  return item.value.reason==="UNIT_HOST_BOUND"?"rebound":"verify";
}

export function RecoveryItem({ item,locale,changed }:{item:Item;locale:Locale;changed:()=>void}) {
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const [resolution,setResolution]=useState("");
  const action=reviewAction(item);
  const identity=item.kind==="unit"?item.value.run_id+" · "+item.value.unit_run_id+" · #"+item.value.attempt:item.value.target_id;
  const label=action==="foreman"?tr(locale,"厂长对话")+" · "+identity.replace(/^foreman:/,""):
    action==="browser"?browserTaskTitle(locale,identity):
    (action==="git"?"Git":item.kind==="unit"?tr(locale,"执行位置"):"Webhook")+" · "+identity;
  const submit=async(form:FormData)=>{
    const detail=action==="browser"||action==="foreman"?label+" · "+tr(locale,resolution==="applied"?"已生效":"未生效")+" · "+key(item):identity;
    if(busy || !window.confirm(tr(locale,"核对外部结果")+" · "+detail))return;
    setBusy(true);
    setError("");
    try {
      const evidence={reference:form.get("reference"),conclusion:form.get("conclusion")};
      const requestId=crypto.randomUUID();
      if(item.kind==="delivery") {
        const {effect_id,target_id,spec_hash,fence}=item.value;
        if(action==="git") await post("/api/v1/git/reconcile",{requestId,repoId:target_id,effectId:effect_id});
        else await post("/api/v1/effects/"+encodeURIComponent(effect_id)+"/reconcile",
          {requestId,state:resolution==="applied"?"confirmed":"failed",target:target_id,specHash:spec_hash,fence:Number(fence),evidence});
      } else {
        const base="/api/v1/recovery/"+encodeURIComponent(item.value.unit_run_id)+"/";
        const context={reviewId:item.value.id,runId:item.value.run_id,attempt:Number(item.value.attempt)};
        const claim=await post<{result:{token:string}}>(base+"claim",{requestId,...context});
        await post(base+"resolve",{...context,requestId:crypto.randomUUID(),token:claim.result.token,evidence,
          resolution:action==="rebound"?"rebound":resolution,requeue:resolution!=="applied" && form.has("requeue")});
      }
      changed();
    } catch (e) {
      const code=e instanceof ApiError?(e.payload as {code?:string}|null)?.code:null;
      setError((e instanceof Error?e.message:tr(locale,"本地服务请求失败"))+(code?" · "+code:""));
    } finally {setBusy(false);}
  };
  return <details className="control-form control-entry">
    <summary>{label}</summary>
    {action==="browser" && <code>{identity}</code>}
    <code>{key(item)}</code>
    {item.kind==="delivery" && <small>{item.value.spec_hash}</small>}
    <form className="floor-form" onSubmit={e=>{e.preventDefault();void submit(new FormData(e.currentTarget));}}>
      {action!=="git" && <>
        {action==="rebound"? <strong>{tr(locale,"已重新绑定")}</strong>:
          <select value={resolution} onChange={e=>setResolution(e.target.value)} required aria-label={tr(locale,"核对外部结果")}>
            <option value="">{tr(locale,"待处理")}</option>
            <option value="applied">{tr(locale,"已生效")}</option>
            <option value="not_applied">{tr(locale,"未生效")}</option>
          </select>}
        <label className="config-field"><span>{tr(locale,"证据来源")}</span><input required maxLength={512} name="reference" /></label>
        <label className="config-field"><span>{tr(locale,"核对结论")}</span><textarea name="conclusion" required maxLength={2000} /></label>
        {item.kind==="unit" && (resolution==="not_applied"||action==="rebound") &&
          <label><input type="checkbox" name="requeue" /> {tr(locale,"重新排队")}</label>}
      </>}
      <button type="submit" className="secondary-button" disabled={busy}>{tr(locale,"确认")}</button>
    </form>
    {error && <p role="alert">{error}</p>}
  </details>;
}

export function RecoveryInbox({locale,onReviewed}:{locale:Locale;onReviewed:()=>void}) {
  const [items,setItems]=useState<Item[]>([]);
  const [revision,setRevision]=useState(0);
  const [error,setError]=useState("");
  useEffect(()=>{
    const controller=new AbortController();
    const {signal}=controller;
    Promise.all([
      api<{effects:Effect[]}>("/api/v1/effects?state=uncertain",{signal}),
      api<{items:Review[]}>("/api/v1/recovery",{signal}),
    ]).then(([deliveries,recovery])=>{
      if (signal.aborted)return;
      setError("");
      setItems([
        ...deliveries.effects.map(value=>({kind:"delivery" as const,value})),
        ...recovery.items.filter(row=>!["confirmed","released"].includes(row.state)).map(value=>({kind:"unit" as const,value}))
      ]);
    }).catch(e=>{
      if (signal.aborted)return;
      if(e instanceof ApiError && [401,403,404].includes(e.status))setItems([]);
      else setError(e.message);
    });
    const timer=setTimeout(()=>setRevision(n=>n+1),30_000);
    return ()=>{controller.abort();clearTimeout(timer);};
  },[revision]);
  if(!items.length&&!error)return null;
  return <section className="panel human-actions-panel">
    <div className="panel-head"><h2>{tr(locale,"核对外部结果")} · {items.length}</h2>
      <button className="text-button" onClick={()=>setRevision(n=>n+1)}>{t(locale,"gatewayRefresh")}</button>
    </div>
    {items.map(item=><RecoveryItem key={key(item)} item={item} locale={locale} changed={()=>{setRevision(n=>n+1);onReviewed();}} />)}
    {error && <p role="alert">{error}</p>}
  </section>;
}
