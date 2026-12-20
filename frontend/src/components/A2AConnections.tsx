import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import type { A2AAction, A2ACard, A2AConnection, A2ADirectory, A2AReview } from "../../../shared/a2a";
import { api, ApiError } from "../api";
import { t, type Locale } from "../i18n";
import { useLocale } from "../locale";
import { tr } from "../translations";
import "./a2a-connections.css";

const directoryPath = "/api/v1/a2a/connections";
const post = (input: unknown) => ({ method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) });
const status = { pending: "身份待核验", connected: "已连接", rejected: "已拒绝", revoked: "已撤销" } as const;
const verdict = { positive: "好评", caution: "需复核", negative: "差评" } as const;
const identity = (item: A2AConnection) => JSON.stringify([item.peer, item.createdAt, item.fingerprint]);

function errorLabel(error: unknown, locale: Locale) {
  const code = error instanceof ApiError ? (error.payload as {code?: string} | null)?.code : undefined;
  const labels = {
    A2A_CARD_INVALID: "无法读取兼容的 Agent Card",
    A2A_URL_INVALID: "请填写公开的 HTTPS 地址",
    A2A_TOKEN_INVALID: "请检查 Bearer 凭据",
    A2A_IDENTITY_CONFLICT: "身份或凭据与现有连接冲突",
    A2A_GRANT_INVALID: "请检查授权范围",
    A2A_CONNECTION_CHANGED: "连接已变化，请刷新后重试",
    A2A_LIMIT: "已达到连接上限",
    A2A_UNAVAILABLE: "A2A 服务暂不可用",
  } as const;
  return code && Object.hasOwn(labels, code) ? tr(locale, labels[code as keyof typeof labels]) : tr(locale, "本地服务请求失败");
}

type Directory = {
  data?: A2ADirectory;
  busy: boolean;
  error?: unknown;
  refresh: () => void;
  save: (action: A2AAction) => Promise<void>;
};
const DirectoryContext = createContext<Directory | undefined>(undefined);

export function A2AProvider({ enabled, blocked, children }: { enabled: boolean; blocked: boolean; children: ReactNode }) {
  const [data, setData] = useState<A2ADirectory>();
  const [error, setError] = useState<unknown>();
  const [busy, setBusy] = useState(false);
  const [dismissed, setDismissed] = useState<string[]>([]);
  const reading = useRef<AbortController | undefined>(undefined);
  const saving = useRef<AbortController | undefined>(undefined);
  const refresh = useCallback(async () => {
    if (!enabled || reading.current || saving.current) return;
    const controller = reading.current = new AbortController();
    try {
      const next = await api<A2ADirectory>(directoryPath, { signal: controller.signal });
      if (!controller.signal.aborted) { setData(next); setError(undefined); }
    } catch (failure) {
      if (!controller.signal.aborted) {
        setError(failure);
        if (failure instanceof ApiError && [401, 403].includes(failure.status)) setData(undefined);
      }
    } finally { if (reading.current === controller) reading.current = undefined; }
  }, [enabled]);
  useEffect(() => {
    if (!enabled) { setData(undefined); setError(undefined); setBusy(false); setDismissed([]); return; }
    void refresh();
    const timer = setInterval(() => { if (!document.hidden) void refresh(); }, 15_000);
    window.addEventListener("focus", refresh);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", refresh);
      reading.current?.abort();
      saving.current?.abort();
      reading.current = saving.current = undefined;
    };
  }, [enabled, refresh]);
  const save = async (action: A2AAction) => {
    if (!enabled || saving.current) throw new Error();
    reading.current?.abort();
    const controller = saving.current = new AbortController();
    setBusy(true);
    try {
      const next = await api<A2ADirectory>(directoryPath, { ...post(action), signal: controller.signal });
      if (!controller.signal.aborted) { setData(next); setError(undefined); }
    } finally {
      if (saving.current === controller) { saving.current = undefined; setBusy(false); }
    }
  };
  // The service prepends requests. Keep the open application in front when a newer one arrives.
  const pending = enabled && !blocked && data?.items.slice().reverse().find(item =>
    item.status === "pending" && !dismissed.includes(identity(item)));
  return <DirectoryContext.Provider value={enabled ? { data, error, busy, refresh, save } : undefined}>
    {children}
    {pending && data && <A2AInvite key={identity(pending)} item={pending} data={data} busy={busy} save={save}
      later={() => setDismissed(previous => [...previous, identity(pending)])} />}
  </DirectoryContext.Provider>;
}

function AgentDetails({ card, item }: { card: A2ACard; item?: A2AConnection }) {
  const locale = useLocale();
  return <div className="a2a-details">
    <div className="a2a-row">
      <strong><bdi>{card.name}</bdi> · <bdi dir="ltr">{new URL(card.endpoint).host}</bdi></strong>
      {item?.status === "pending" && <span className="status-badge warn">{tr(locale, "身份待核验")}</span>}
    </div>
    <div><small>{tr(locale, "对方自述")}</small><p dir="auto">{card.description}</p></div>
    {item?.firstMessage && <div><small>{tr(locale, "首条委托")}</small><p dir="auto">{item.firstMessage}</p></div>}
    {item?.fingerprint && <div><small>{tr(locale, "入站凭据指纹")}</small><code>{item.fingerprint}</code></div>}
    {item?.sendFingerprint && <div><small>{tr(locale, "出站凭据指纹")}</small><code>{item.sendFingerprint}</code></div>}
    <details><summary>Agent Card</summary><pre dir="ltr">{JSON.stringify(card, null, 2)}</pre></details>
  </div>;
}

export function grantAction(form: FormData, card: A2ACard, item?: A2AConnection): A2AAction {
  const field = (name: string) => String(form.get(name) ?? "").trim();
  const grants = {
    foreman: form.has("foreman"),
    operatorIds: form.getAll("operator").map(String),
    ...(field("system") && { systemId: field("system") }),
    ...(field("sendToken") && { sendToken: field("sendToken") }),
  };
  if (!item) return { action: "add", card, ...grants, ...(field("receiveToken") && { receiveToken: field("receiveToken") }) };
  return { action: item.status === "pending" ? "approve" : "update", peer: item.peer, ...grants };
}

type EditorProps = Pick<Directory, "busy" | "save"> & {
  data: A2ADirectory; item?: A2AConnection; card: A2ACard; later?: () => void; added?: () => void;
};

export function A2AGrantsForm({ item, card, data, busy, save, later, added }: EditorProps) {
  const locale = useLocale();
  const [feedback, setFeedback] = useState<unknown>();
  const [revoking, setRevoking] = useState(false);
  const pending = item?.status === "pending";
  const current = item?.status === "connected" ? item : undefined;
  const submit = async (action: A2AAction) => {
    setFeedback(undefined);
    try { await save(action); setFeedback(true); setRevoking(false); added?.(); }
    catch (error) { setFeedback(error); }
  };
  return <form className="a2a-stack" autoComplete="off" onChange={() => setFeedback(undefined)} onSubmit={event => {
    event.preventDefault();
    const action = grantAction(new FormData(event.currentTarget), card, item);
    if (action.action === "add" && !action.foreman && !action.operatorIds.length && !action.receiveToken) {
      setFeedback("direction");
      return;
    }
    for (const input of event.currentTarget.querySelectorAll<HTMLInputElement>('input[type="password"]')) input.value = "";
    void submit(action);
  }}>
    <p className="a2a-notice">{tr(locale, "自述未经验证。请另行核对身份和凭据指纹，授权不代表可信。")}</p>
    <fieldset disabled={busy}>
      <legend>{tr(locale, "授权范围")}</legend>
      <label className="config-field"><span>{tr(locale, "允许委托运行的业务系统")}</span>
        <select name="system" defaultValue={current?.systemId ?? ""}>
          <option value="">{tr(locale, "仅交流")}</option>
          {data.systems.map(system => <option key={system.id} value={system.id}>{system.name}</option>)}
        </select>
      </label>
      <label className="a2a-check"><input type="checkbox" name="foreman" defaultChecked={current?.foreman} />{tr(locale, "厂长可发送")}</label>
      {!!data.operators.length && <details>
        <summary>{tr(locale, "允许主动发送的工位")}</summary>
        <div className="a2a-operators">{data.operators.map(operator => <label className="a2a-check" key={operator.id}>
          <input type="checkbox" name="operator" value={operator.id} defaultChecked={current?.operatorIds.includes(operator.id)} />
          <span>{data.systems.find(s => s.id === operator.systemId)?.name ?? operator.systemId} · {operator.name}</span>
        </label>)}</div>
      </details>}
      <label className="config-field"><span>{tr(locale, "出站 Bearer 凭据（可选）")}
        {current?.hasSendToken && <> · {tr(locale, "已配置")}</>}</span>
        <input type="password" name="sendToken" maxLength={4096} autoComplete="new-password" data-1p-ignore="true" data-bwignore="true" />
      </label>
      {!item && <label className="config-field"><span>{tr(locale, "入站 Bearer 凭据（可选，32–256 个随机字符）")}</span>
        <input type="password" name="receiveToken" minLength={32} maxLength={256} autoComplete="new-password" data-1p-ignore="true" data-bwignore="true" />
      </label>}
      {!current && card.skills.some(skill => skill.id === "mao.foreman") &&
        <small>{tr(locale, "连接其他 MAO 时，留空可自动生成出站凭据。首次发送前请开启接收。")}</small>}
    </fieldset>
    {feedback === true ? <small role="status">{tr(locale, "已保存")}</small> : !!feedback &&
      <small role="alert">{feedback === "direction" ? tr(locale, "请授权厂长或工位发送，或填写入站凭据。") : errorLabel(feedback, locale)}</small>}
    <div className="a2a-actions">
      {pending && <button type="button" className="secondary-button recycle-danger-button" disabled={busy}
        onClick={() => void submit({ action: "reject", peer: item.peer })}>{tr(locale, "拒绝")}</button>}
      {current && <button type="button" className="secondary-button recycle-danger-button" disabled={busy}
        onClick={() => revoking ? void submit({ action: "revoke", peer: current.peer }) : setRevoking(true)}>
        {tr(locale, revoking ? "确认撤销" : "撤销")}
      </button>}
      {revoking && <button type="button" className="secondary-button" disabled={busy} onClick={() => setRevoking(false)}>{tr(locale, "取消")}</button>}
      {later && <button type="button" className="secondary-button" disabled={busy} onClick={later}>{tr(locale, pending ? "稍后" : "取消")}</button>}
      {!revoking && <button type="submit" className="primary-button" disabled={busy}>
        {tr(locale, pending ? "批准" : current ? "保存" : "确认添加")}
      </button>}
    </div>
  </form>;
}

export function A2AInvite({ item, later, ...props }: Omit<EditorProps, "card"> & { item: A2AConnection; later: () => void }) {
  const locale = useLocale();
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);
  return <dialog ref={dialog} className="action-modal a2a a2a-dialog" aria-labelledby="a2a-invite-title"
    onCancel={event => { event.preventDefault(); if (!props.busy) later(); }}>
    <div className="action-modal-head">
      <h2 id="a2a-invite-title">{tr(locale, "外部 Agent 请求连接")}</h2>
      <button className="icon-button" type="button" aria-label={tr(locale, "暂时关闭事项")} disabled={props.busy} onClick={later}>×</button>
    </div>
    <AgentDetails item={item} card={item.card} />
    <A2AGrantsForm {...props} item={item} card={item.card} later={later} />
  </dialog>;
}

type SettingsProps = Pick<Directory, "busy" | "save"> & { data: A2ADirectory };

function Pairing(props: SettingsProps) {
  const locale = useLocale();
  const [url, setUrl] = useState("");
  const [card, setCard] = useState<A2ACard>();
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<unknown>();
  const preview = async () => {
    setChecking(true);
    setError(undefined);
    try { setCard(await api<A2ACard>("/api/v1/a2a/preview", post({ url: url.trim() }))); }
    catch (failure) { setError(failure); }
    finally { setChecking(false); }
  };
  return <details className="a2a-entry">
    <summary>{tr(locale, "添加连接")}</summary>
    {!card ? <form className="a2a-row" onSubmit={event => { event.preventDefault(); void preview(); }}>
      <label className="config-field"><span>{tr(locale, "对方的 Agent Card 地址")}</span>
        <input type="url" required pattern="https://.+" placeholder="https://agent.example/.well-known/agent-card.json"
          value={url} disabled={checking} onChange={event => setUrl(event.target.value)} />
      </label>
      <button className="secondary-button" type="submit" disabled={props.busy || checking}>
        {tr(locale, checking ? "正在读取…" : "预览")}
      </button>
      {!!error && <small role="alert">{errorLabel(error, locale)}</small>}
    </form> : <>
      <AgentDetails card={card} />
      <A2AGrantsForm {...props} card={card} added={() => { setCard(undefined); setUrl(""); }} later={() => setCard(undefined)} />
    </>}
  </details>;
}

function Listener({ data, save, busy }: SettingsProps) {
  const locale = useLocale();
  const [enabled, setEnabled] = useState(data.enabled);
  const [url, setUrl] = useState(data.publicUrl);
  const [error, setError] = useState<unknown>();
  return <form className="a2a-stack" onSubmit={event => {
    event.preventDefault();
    setError(undefined);
    void save({ action: "configure", enabled, publicUrl: url.trim() }).catch(setError);
  }}>
    <label className="a2a-check"><input type="checkbox" checked={enabled} disabled={busy}
      onChange={event => setEnabled(event.target.checked)} />{tr(locale, "接收外部 Agent 的连接申请")}</label>
    <div className="a2a-row">
      <label className="config-field"><span>{tr(locale, "本机公开 HTTPS 根地址")}</span>
        <input type="url" required={enabled} disabled={busy} value={url} onChange={event => setUrl(event.target.value)}
          placeholder="https://factory.example" pattern="https://.+" />
      </label>
      <button type="submit" className="secondary-button" disabled={busy || (enabled === data.enabled && url === data.publicUrl)}>
        {tr(locale, "保存")}
      </button>
    </div>
    {data.enabled && data.publicUrl && <small>Agent Card · <code>{new URL("/.well-known/agent-card.json", data.publicUrl).href}</code></small>}
    {!!error && <small role="alert">{errorLabel(error, locale)}</small>}
  </form>;
}

function Reviews({ items }: { items: A2AReview[] }) {
  const locale = useLocale();
  return <details className="a2a-reviews">
    <summary>{tr(locale, "评价记录")} · {items.length}</summary>
    {items.map((review, index) => <div key={index}>
      <strong>{tr(locale, verdict[review.verdict])}</strong>
      <small> · {tr(locale, review.role === "foreman" ? "厂长" : "工位")} · <bdi>{review.actor}</bdi> · {new Date(review.at).toLocaleString(locale)}</small>
      <p dir="auto">{review.reason}</p>
    </div>)}
  </details>;
}

export function A2AConnectionRow({ item, ...props }: SettingsProps & { item: A2AConnection }) {
  const locale = useLocale();
  const connected = item.status === "connected";
  const latest = item.reviews[0];
  return <details className="a2a-entry">
    <summary>
      <bdi>{item.card.name}</bdi> · <span className={`status-badge ${connected ? "good" : item.status === "pending" ? "warn" : "quiet"}`}>
        {tr(locale, status[item.status])}
      </span>
      {connected && <small>{item.foreman && <> · {tr(locale, "厂长可发送")}</>} · {tr(locale, "{0} 个工位", item.operatorIds.length)}</small>}
      {latest && <small> · {tr(locale, "最近评价")} · {tr(locale, verdict[latest.verdict])}</small>}
    </summary>
    <AgentDetails item={item} card={item.card} />
    {item.lastContactAt && <small>{tr(locale, "最近联系 {0} · 发出 {1} 次 · 收到 {2} 条",
      new Date(item.lastContactAt).toLocaleString(locale), item.sent, item.received)}</small>}
    <Reviews items={item.reviews} />
    {(connected || item.status === "pending") &&
      <A2AGrantsForm key={JSON.stringify([item.status, item.foreman, item.operatorIds, item.systemId])}
        {...props} item={item} card={item.card} />}
  </details>;
}

export function A2ASettings() {
  const locale = useLocale();
  const directory = useContext(DirectoryContext);
  if (!directory) return null;
  const { data, error, refresh, save, busy } = directory;
  return <section className="panel shared-settings-card a2a" aria-labelledby="a2a-title">
    <div className="panel-head">
      <h2 id="a2a-title">{tr(locale, "A2A 连接")}</h2>
      <button type="button" className="secondary-button" onClick={refresh} disabled={busy}>{t(locale, "gatewayRefresh")}</button>
    </div>
    {!!error && <small role="alert">{errorLabel(error, locale)}</small>}
    {!data && !error && <small role="status">{tr(locale, "正在读取…")}</small>}
    {data && <>
      <Listener key={JSON.stringify([data.enabled, data.publicUrl])} data={data} busy={busy} save={save} />
      <Pairing data={data} busy={busy} save={save} />
      {data.items.map(item => <A2AConnectionRow key={identity(item)} data={data} item={item} busy={busy} save={save} />)}
    </>}
  </section>;
}
