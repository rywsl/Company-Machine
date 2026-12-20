import { tr, byLocale } from "../translations";
import { documentLocale, useLocale } from "../locale";
import { useContext, useEffect, useState } from "react";
import { useAuthorizationSurface } from "./use-authorization-surface";
import { BrowserActionIcon, BrowserCardAction, BrowserNavigation } from "./BrowserWorkbench";
import { verificationLabel } from "./workbench-connection";
import "./browser-authorization-card.css";
import type { BrowserAuthorizationStatus } from "../../../backend/src/browser-authorization-status";
import { api } from "../api";
import type { HumanActionCard } from "../types";

const labels = byLocale((locale): Record<BrowserAuthorizationStatus["stage"], string> => ({
  disabled: tr(locale, "等待启用内置浏览器"),
  preparing: tr(locale, "正在准备授权页面"),
  waiting: tr(locale, "等待服务商确认"),
  wrong_account: tr(locale, "当前登录账号与申请不符"),
  verifying: tr(locale, "正在验证授权"),
  applied: tr(locale, "授权完成"),
  cancelled: tr(locale, "授权已取消"),
  expired: tr(locale, "授权已过期"),
  failed: tr(locale, "授权未完成"),
}));
const terminal = new Set<BrowserAuthorizationStatus["stage"]>(["applied", "cancelled", "expired", "failed"]);
export function isAuthorizationStage(stage: unknown, locale = documentLocale()): stage is BrowserAuthorizationStatus["stage"] {
  return typeof stage === "string" && Object.hasOwn(labels[locale], stage);
}

export function authorizationStageLabel(stage: BrowserAuthorizationStatus["stage"] | undefined, active?: BrowserAuthorizationStatus, locale = documentLocale()) {
  if (stage === "disabled" || stage === "preparing") return labels[locale][stage];
  if (active?.verification) return verificationLabel(active.verification, locale);
  if (active?.canConfirmLogin) return tr(locale, "等待你确认登录");
  if (stage === "waiting" && active?.mode === "web" && active.needsLoginPage) return tr(locale, "请打开登录页，完成后回到这里确认");
  return stage ? labels[locale][stage] : tr(locale, "正在读取授权进度…");
}
const dialogLabels = byLocale((locale) => ({
  alert: tr(locale, "提示框"),
  confirm: tr(locale, "确认框"),
  prompt: tr(locale, "输入对话框"),
  beforeunload: tr(locale, "离开页面确认"),
}));

function subscribe(authorizationId: string, onStatus: (status: BrowserAuthorizationStatus) => void, onError: (message: string) => void) {
  const controller = new AbortController();
  let socket: WebSocket | undefined;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let retryDelay = 400;
  const retry = () => {
    if (controller.signal.aborted) return;
    onError(tr(documentLocale(), "授权状态正在重连…"));
    retryTimer = setTimeout(() => { void connect(); }, retryDelay);
    retryDelay = Math.min(5000, retryDelay * 2);
  };
  const connect = async () => {
    try {
      const path = `/api/v1/browser/authorizations/${encodeURIComponent(authorizationId)}/status-ticket`;
      const { ticket } = await api<{ ticket: string }>(path, { method: "POST", signal: controller.signal });
      if (controller.signal.aborted) return;
      const url = new URL("/api/v1/browser/socket", window.location.href);
      url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
      const current = new WebSocket(url, ["mao.browser.v1", ticket]);
      socket = current;
      current.onmessage = (event) => {
        if (controller.signal.aborted || current !== socket || typeof event.data !== "string") return;
        try {
          const { type, status } = JSON.parse(event.data) as { type: string; status: BrowserAuthorizationStatus };
          if (type !== "authorization_status" || !status || !isAuthorizationStage(status.stage)) return;
          retryDelay = 400;
          onError("");
          onStatus(status);
        } catch { onError(tr(documentLocale(), "授权状态暂不可用")); }
      };
      current.onclose = () => {
        if (current === socket) retry();
      };
    } catch (error) {
      if (controller.signal.aborted) return;
      const status = error && typeof error === "object" && "status" in error ? error.status : undefined;
      if (status === 401 || status === 403 || status === 404) onError(tr(documentLocale(), "当前授权状态不可访问"));
      else retry();
    }
  };
  void connect();
  return () => {
    controller.abort();
    clearTimeout(retryTimer);
    socket?.close();
  };
}

export function BrowserAuthorizationCard({ authorizationId, cardStatus }: { authorizationId: string; cardStatus: HumanActionCard["status"] }) {
  const locale = useLocale();
  const [status, setStatus] = useState<BrowserAuthorizationStatus>();
  const [error, setError] = useState("");
  const [actionError, setActionError] = useState("");
  const [desktopDeferred, setDesktopDeferred] = useState(false);
  const [runningAction, setRunningAction] = useState<string>();
  const surface=useAuthorizationSurface(authorizationId);
  const openBrowser=useContext(BrowserNavigation);
  useEffect(() => { if (surface.active) return subscribe(authorizationId, setStatus, setError); }, [authorizationId,surface.active]);
  const settledCard = cardStatus === "applied" || cardStatus === "cancelled" || cardStatus === "expired";
  const stage = settledCard ? cardStatus : status?.stage;
  const open = !settledCard && (cardStatus === "open" || cardStatus === "claimed") && (!stage || !terminal.has(stage));
  const code = stage === "waiting" && status?.mode === "device" ? status.userCode : undefined;
  const perform = async (actionId: string) => {
    if (runningAction) return;
    setRunningAction(actionId);
    setActionError("");
    try {
      const path = `/api/v1/browser/authorizations/${encodeURIComponent(authorizationId)}/action`;
      const body = { actionId, revision: status?.revision };
      await api(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    } catch (reason) {
      setActionError(reason instanceof Error ? reason.message : tr(locale, "授权操作未完成"));
    } finally {
      setRunningAction(undefined);
    }
  };
  const controls = status?.revision ? status.actions : undefined;
  const completeOrOpen=async(action:"confirm-login"|"open-verification"|"focus")=>{
    if (runningAction) return;
    setRunningAction(action);
    setActionError("");
    if (action === "focus") setDesktopDeferred(false);
    try {
      await api("/api/v1/browser/authorizations/"+encodeURIComponent(authorizationId)+"/"+action, {
        method:"POST",headers:{"content-type":"application/json"},body:"{}",
      });
      if (action==="open-verification") openBrowser(authorizationId);
    } catch (error) {
      const payload = error && typeof error === "object" && "payload" in error ? error.payload : undefined;
      if (action === "focus" && payload && typeof payload === "object" && "code" in payload
        && payload.code === "BROWSER_NATIVE_AUTHORIZATION_DEFERRED") setDesktopDeferred(true);
      setActionError(error instanceof Error ? error.message : tr(locale, "授权操作未完成"));
    }
    finally { setRunningAction(undefined); }
  };
  return <section ref={surface.ref} className="browser-authorization-progress auth-card" aria-label={tr(locale, "授权进度")} data-stage={stage}>
    <header className="auth-card-site">
      <span className="auth-site-icon" aria-hidden="true"><i /></span>
      <div className="auth-site-copy">
        {status?.origin && <strong dir="ltr" className="auth-site-address">{status.origin}</strong>}
        <span className="auth-stage" role="status"><i aria-hidden="true" />{authorizationStageLabel(stage, open ? status : undefined, locale)}</span>
      </div>
      {status?.popup && <span className="auth-popup-label">{tr(locale, "授权弹窗")}</span>}
    </header>
    {open && status?.dialog && <div className="auth-card-notice" role="status">{tr(locale, "请在 MAO 浏览器中处理")}{dialogLabels[locale][status.dialog]}</div>}
    {open && status?.humanVerification && <div className="auth-card-notice" role="status">{tr(locale, "请在授权页面完成站点验证")}</div>}
    {code && <div className="auth-device-code"><span>{tr(locale, "服务商设备码")}</span><code dir="ltr">{code}</code></div>}
    {(actionError || error) && <div className="auth-card-notice is-error" role="alert">{actionError || error}</div>}
    {surface.active && open && status && <>
      {!!controls?.length && <div className="auth-card-options" role="group" aria-label={tr(locale, "网页操作")}>
        {controls.map(({ id, label, checked }) => <button key={id} type="button" className="auth-option"
          aria-pressed={checked} disabled={!!runningAction || status.nativeFocused} onClick={() => { void perform(id); }}>
          {checked !== undefined && <i className="auth-option-check" aria-hidden="true" />}
          <span>{runningAction === id ? tr(locale, "正在提交…") : label}</span>
          {checked === undefined && <i className="auth-action-arrow" aria-hidden="true" />}
        </button>)}
      </div>}
      <div className="auth-card-navigation">
        {(stage === "disabled" || status.canFocus !== undefined) && <BrowserCardAction id={authorizationId}
          disabled={stage === "disabled"} busy={!!runningAction} secondary={!!controls?.length || !!status.canConfirmLogin} />}
        {status.nativeDesktop && <button type="button" className="secondary-button auth-open-desktop" disabled={!!runningAction}
          onClick={()=>void completeOrOpen("focus")}><BrowserActionIcon kind="open" />
          {runningAction==="focus" ? tr(locale, "正在打开…") : desktopDeferred ? tr(locale, "重试打开桌面 Chrome") : tr(locale, "在桌面 Chrome 中打开")}
        </button>}
        {status.canOpenVerification && <button type="button" className="secondary-button" title={status.verification?.verificationOriginPath}
          disabled={!!runningAction} onClick={()=>void completeOrOpen("open-verification")}><BrowserActionIcon kind="open" />
          {runningAction==="open-verification" ? tr(locale, "正在打开…") : tr(locale, "打开验证页")}
        </button>}
      </div>
      {status.canConfirmLogin && <div className="auth-card-confirmation">
        <button type="button" className="primary-button auth-confirm-login" disabled={!!runningAction}
          onClick={()=>void completeOrOpen("confirm-login")}><BrowserActionIcon kind="confirm" />
          {runningAction==="confirm-login" ? tr(locale, "正在确认…") : tr(locale, "我已登录，继续任务")}
        </button>
      </div>}
    </>}
  </section>;
}
