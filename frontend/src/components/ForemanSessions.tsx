import { useEffect, useState } from "react";
import { api, type WebScope } from "../api";
import { useLocale } from "../locale";
import { statusLabel } from "../status-labels";
import { tr } from "../translations";
import type { ForemanHistoryItem } from "../types";
import { t, type Locale } from "../i18n";

const path = "/api/v1/foreman/sessions";
export type Session = {
  id: string; kind: "chat" | "arbitration"; name: string; status: "active" | "paused" | "closed";
  projectId: string | null; businessSystemId: string | null; planMode: boolean; running?: boolean; queued?: boolean;
};
export type SessionPage = Session & { items: ForemanHistoryItem[] };
export type Conflict = {
  id: string; resourceId: string; sessionId: string; state: string; generation: number;
  baseline: {resourceId: string; head: string | null; generation: number}[]; candidates: string[];
  decision?: { decision: string; candidate?: string; reason?: string };
  recommendation?: { decision: string; candidate?: string; reason: string; generation: number };
};

export const post = <T,>(target: string, input: object = {}) => api<T>(target, {
  method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input),
});

export const changeSession = (id: string, action: "pause" | "resume" | "plan-mode" | "close", input?: object) =>
  post<Session>(path + "/" + encodeURIComponent(id) + "/" + action, input);

export function sessionScope(selected: Session): WebScope {
  return { business_system_id: selected.businessSystemId ?? undefined, project_id: selected.projectId ?? undefined };
}

export function sessionTitle(locale: Locale, session?: Session) {
  if (!session) return tr(locale, "默认会话");
  const suffix = session.id.slice(-6);
  return session.kind === "arbitration" ? tr(locale, "冲突裁决") + " · " + suffix : session.name || suffix;
}
function stateLabel(locale: Locale, session: Session) {
  if (session.status === "closed") return tr(locale, "已关闭");
  if (session.status === "paused") return tr(locale, "已暂停");
  if (session.running) return statusLabel("running", locale);
  if (session.kind === "arbitration") return tr(locale, "待处理");
  return tr(locale, session.queued ? "排队中" : "就绪");
}

type SessionsProps = {
  selected?: Session; scope?: WebScope; creating: boolean;
  onSelect: (value?: Session) => void; onClose: () => void;
};

export function SessionList({ selected, scope, creating, onSelect, onClose }: SessionsProps) {
  const locale = useLocale();
  const [sessions, setSessions] = useState<Session[]>([]);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    if (creating) return;
    const controller = new AbortController();
    api<{ items: Session[] }>(path, { signal: controller.signal }).then(value => {
      if (!controller.signal.aborted) { setSessions(value.items); setError(""); }
    }).catch(cause => { if (!controller.signal.aborted) setError(cause.message); });
    return () => controller.abort();
  }, [creating, revision]);
  async function act(operation: () => Promise<Session>) {
    setBusy(true);
    try { onSelect(await operation()); }
    catch (cause) { setError(cause instanceof Error ? cause.message : tr(locale, "本地服务请求失败")); }
    finally { setBusy(false); }
  }
  const current = sessions.find(row => row.id === selected?.id) ?? selected;
  return <section className="foreman-session-list" aria-label={tr(locale, "当前会话")}>
    {creating ? <form onSubmit={event => {
      event.preventDefault();
      if (name.trim() && !busy) void act(() => post<Session>(path, { name: name.trim(), ...scope }));
    }}>
      <input aria-label={tr(locale, "会话名称")} placeholder={tr(locale, "会话名称")} value={name} autoFocus maxLength={128}
        onChange={event => setName(event.target.value)} />
      <button type="submit" className="primary-button" disabled={!name.trim() || busy}>{tr(locale, "新建")}</button>
      <button type="button" className="text-button" disabled={busy} onClick={onClose}>{tr(locale, "取消")}</button>
    </form> : <>
      <div className="session-actions">
        <button type="button" className="text-button" disabled={busy} onClick={() => setRevision(n => n + 1)}>{t(locale, "gatewayRefresh")}</button>
        {current?.kind === "chat" && current.status !== "closed" && <>
          <button type="button" className="text-button" disabled={busy}
            onClick={() => void act(() => changeSession(current.id, current.status === "paused" ? "resume" : "pause"))}>
            {tr(locale, current.status === "paused" ? "恢复" : "暂停")}</button>
          <button type="button" className="text-button" disabled={busy}
            onClick={() => void act(() => changeSession(current.id, "close"))}>{tr(locale, "关闭")}</button>
        </>}
      </div>
      <button type="button" className="session-option" aria-current={!selected} disabled={busy}
        onClick={() => onSelect()}>{tr(locale, "默认会话")}</button>
      {sessions.map(row => <button type="button" className="session-option" key={row.id} aria-current={row.id === selected?.id}
        disabled={busy} onClick={() => onSelect(row)}>
        <span>{sessionTitle(locale, row)}</span><small>{stateLabel(locale, row)}</small>
      </button>)}
    </>}
    {error && <p role="alert">{error}</p>}
  </section>;
}

export function conflictActions(resourceId: string) {
  if (resourceId.startsWith("git-ref:")) return ["retain","revise","escalate"];
  return resourceId.startsWith("execution:") ? ["prioritize", "escalate"] : ["retain", "adopt", "revise", "escalate"];
}

function choiceLabel(locale: Locale, action: string) {
  switch (action) {
    case "adopt": return tr(locale, "采用候选");
    case "retain": return tr(locale, "保留当前版本");
    case "prioritize": return tr(locale, "优先执行");
    case "revise": return tr(locale, "请求修改");
    case "escalate": return tr(locale, "转人工决定");
    default: return action;
  }
}

type FileInfo = {digest:string; size:number; executable?:boolean};
const fileMode = (file:FileInfo) => file.executable ? "100755" : "100644";
type Index = Record<string,FileInfo>;
export function delta(before: Index, after: Index) {
  return [...new Set([...Object.keys(before),...Object.keys(after)])].sort().flatMap(path=>{
    const a=Object.hasOwn(before,path)?before[path]:undefined;
    const b=Object.hasOwn(after,path)?after[path]:undefined;
    return a && b && a.digest===b.digest && fileMode(a)===fileMode(b) ? [] : [{path,before:a,after:b}];
  });
}

function FileChanges({path,base,candidate,locale}:{path:string;base?:string;candidate?:string;locale:Locale}) {
  const [opened,setOpened]=useState(false);
  const [contents,setContents]=useState<string[]>([]);
  const [error,setError]=useState("");
  useEffect(()=>{
    if(!opened)return;
    const controller=new AbortController();
    const read=async(id:string|undefined,prefix:string)=>{
      if(!id)return "";
      const url="/api/v1/revisions/"+encodeURIComponent(id)+"?path="+encodeURIComponent(path);
      const value=(await api<{files:Record<string,unknown>}>(url,{signal:controller.signal})).files[path];
      return typeof value==="string" && !value.includes("\0") ? value.split("\n").map(line=>prefix+line).join("\n") : "";
    };
    Promise.all([read(base,"− "),read(candidate,"+ ")]).then(files=>{
      if(!controller.signal.aborted)setContents(files.filter(Boolean));
    }).catch(e=>{if(!controller.signal.aborted)setError(e.message);});
    return ()=>controller.abort();
  },[opened,path,base,candidate]);
  return <details onToggle={e=>setOpened(e.currentTarget.open)}>
    <summary>{tr(locale,"文件差异")}</summary>
    {contents.map((text,i)=><pre key={i}>{text}</pre>)}
    {error && <p role="alert">{error}</p>}
  </details>;
}

function Changes({base,candidate,locale}:{base?:string|null;candidate:string;locale:Locale}) {
  const [open,setOpen]=useState(false);
  const [items,setItems]=useState<ReturnType<typeof delta>>();
  const [error,setError]=useState("");
  useEffect(()=>{
    if(!open)return;
    const controller=new AbortController();
    const index=async(id:string)=>(await api<{files:Index}>("/api/v1/revisions/"+encodeURIComponent(id),{signal:controller.signal})).files;
    Promise.all([base?index(base):{},index(candidate)]).then(([a,b])=>{
      if(!controller.signal.aborted)setItems(delta(a,b));
    }).catch(e=>{if(!controller.signal.aborted)setError(e.message);});
    return ()=>controller.abort();
  },[open,base,candidate]);
  return <details className="control-form" onToggle={e=>setOpen(e.currentTarget.open)}>
    <summary>{tr(locale,"查看差异")}{items && " · "+items.length}</summary>
    {items?.map(({path,before,after})=><div className="control-entry" key={path}>
      <strong>{before?after?"~ ":"− ":"+ "}{path}</strong>
      {before && <code>− {fileMode(before)} {before.digest}</code>}
      {after && <code>+ {fileMode(after)} {after.digest}</code>}
      {before?.digest!==after?.digest && (before?.size??0)+(after?.size??0)<=128*1024 && <FileChanges locale={locale} path={path}
        base={before?base??undefined:undefined} candidate={after?candidate:undefined} />}
    </div>)}
    {error && <p role="alert">{error}</p>}
  </details>;
}

export function ConflictReview({ session, onChange }: { session: Session; onChange: (value: Session) => void }) {
  const locale = useLocale();
  const [item, setItem] = useState<Conflict>();
  const [choice, setChoice] = useState("");
  const [candidate, setCandidate] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    api<{ conflicts: Conflict[] }>("/api/v1/conflicts", { signal: controller.signal }).then(({ conflicts }) => {
      if (controller.signal.aborted) return;
      const entry = conflicts.find(value => value.sessionId === session.id);
      setItem(entry);
      setChoice("");
      setCandidate("");
      if (!entry) setError(tr(locale, "暂无记录"));
    }).catch(cause => { if (!controller.signal.aborted) setError(cause.message); });
    return () => controller.abort();
  }, [session.id, revision, locale]);
  const needsCandidate = choice === "adopt" || choice === "prioritize";
  const submit = async () => {
    if (!item || saving || !choice || (needsCandidate && !candidate)) return;
    setSaving(true);
    setError("");
    try {
      const base = "/api/v1/conflicts/" + encodeURIComponent(item.id);
      const { result } = await post<{result: { token: string; generation: number }}>(base + "/claim", {requestId: crypto.randomUUID()});
      if (result.generation !== item.generation) throw new Error(tr(locale, "裁决已变更，请重新核对"));
      const decision = await post<{result: {state: string}}>(base + "/decide", {requestId: crypto.randomUUID(),
        token: result.token, expectedGeneration: result.generation, decision: choice, candidate: needsCandidate ? candidate : undefined });
      if (decision.result.state === "resolved") onChange({ ...session, status: "closed" });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : tr(locale, "本地服务请求失败"));
    } finally {
      setSaving(false);
      setRevision(n => n + 1);
    }
  };
  return <section className="conflict-review">
    <div className="session-actions">
      <strong>{tr(locale, "冲突裁决")}</strong>
      <button type="button" className="text-button" disabled={saving} onClick={() => { setError(""); setRevision(n => n + 1); }}>{t(locale, "gatewayRefresh")}</button>
    </div>
    {item && <>
      <p>{item.resourceId} · {item.state === "escalated" ? tr(locale, "等待人工决定") : statusLabel(item.state === "resolved" ? "completed" : "pending", locale)}</p>
      {item.baseline.map(row => <small key={row.resourceId}>{tr(locale, "基线")} · {row.resourceId} · {row.head ?? "—"}</small>)}
      {item.state === "open" && item.recommendation?.generation === item.generation &&
        <p><strong>{tr(locale, "厂长建议")} · {choiceLabel(locale, item.recommendation.decision)}</strong> {item.recommendation.candidate}
          <br />{item.recommendation.reason}</p>}
      {item.decision?.reason && <p>{item.decision.reason}</p>}
      {candidate && !item.resourceId.startsWith("execution:") && <Changes key={candidate+item.generation} locale={locale}
        base={item.baseline.find(row=>row.resourceId===item.resourceId)?.head} candidate={candidate} />}
      {item.state === "resolved" ? <strong>{choiceLabel(locale, item.decision?.decision ?? "")} {item.decision?.candidate}</strong> :
        <form onSubmit={event => { event.preventDefault(); void submit(); }}>
          <select aria-label={tr(locale, "候选")} disabled={saving} value={candidate} onChange={event => setCandidate(event.target.value)}>
            <option value="">{tr(locale, "候选")}</option>
            {item.candidates.map(id => <option key={id} value={id}>{id}</option>)}
          </select>
          <select aria-label={tr(locale, "冲突裁决")} disabled={saving} value={choice} onChange={event => setChoice(event.target.value)}>
            <option value="">{tr(locale, "冲突裁决")}</option>
            {conflictActions(item.resourceId).map(value => <option key={value} value={value}>{choiceLabel(locale, value)}</option>)}
          </select>
          <button type="submit" className="primary-button" disabled={!choice || (needsCandidate && !candidate) || saving}>{tr(locale, "确认")}</button>
        </form>}
    </>}
    {error && <p role="alert">{error}</p>}
  </section>;
}
