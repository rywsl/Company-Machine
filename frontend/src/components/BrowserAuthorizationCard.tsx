import { useEffect, useState } from "react";
import { useAuthorizationSurface } from "./use-authorization-surface";
import { BrowserCardAction } from "./BrowserWorkbench";
import "./browser-authorization-card.css";
import type { BrowserAuthorizationStatus } from "../../../backend/src/browser-authorization-status";
import { api } from "../api";
import type { HumanActionCard } from "../types";

const labels: Record<BrowserAuthorizationStatus["stage"], string> = {
  disabled: "等待启用内置浏览器",
  preparing: "正在准备授权页面",
  waiting: "等待服务商确认",
  wrong_account: "当前登录账号与申请不符",
  verifying: "正在验证授权",
  applied: "授权完成",
  cancelled: "授权已取消",
  expired: "授权已过期",
  failed: "授权未完成",
};
const terminal = new Set<BrowserAuthorizationStatus["stage"]>(["applied", "cancelled", "expired", "failed"]);
const dialogLabels = {
  alert: "提示框",
  confirm: "确认框",
  prompt: "输入对话框",
  beforeunload: "离开页面确认",
};

function subscribe(authorizationId: string, onStatus: (status: BrowserAuthorizationStatus) => void, onError: (message: string) => void) {
  const controller = new AbortController();
  let socket: WebSocket | undefined;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let retryDelay = 400;
  const retry = () => {
    if (controller.signal.aborted) return;
    onError("授权状态正在重连…");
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
          if (type !== "authorization_status" || !status || !Object.hasOwn(labels, status.stage)) return;
          retryDelay = 400;
          onError("");
          onStatus(status);
        } catch { onError("授权状态暂不可用"); }
      };
      current.onclose = () => {
        if (current === socket) retry();
      };
    } catch (error) {
      if (controller.signal.aborted) return;
      const status = error && typeof error === "object" && "status" in error ? error.status : undefined;
      if (status === 401 || status === 403 || status === 404) onError("当前授权状态不可访问");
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
  const [status, setStatus] = useState<BrowserAuthorizationStatus>();
  const [error, setError] = useState("");
  const [actionError, setActionError] = useState("");
  const [runningAction, setRunningAction] = useState<string>();
  const surface=useAuthorizationSurface(authorizationId);
  useEffect(() => { if (surface.active) return subscribe(authorizationId, setStatus, setError); }, [authorizationId,surface.active]);
  const settledCard = cardStatus === "applied" || cardStatus === "cancelled" || cardStatus === "expired";
  const stage = settledCard ? cardStatus : status?.stage;
  const open = !settledCard && (cardStatus === "open" || cardStatus === "claimed") && (!stage || !terminal.has(stage));
  const code = stage === "waiting" && status?.mode === "device" ? status.userCode : undefined;
  const perform = async (actionId?: string, returning = false) => {
    if (runningAction) return;
    setRunningAction(actionId ?? (returning ? "return" : "focus"));
    setActionError("");
    try {
      const action = actionId ? "action" : returning ? "return" : "focus";
      const path = `/api/v1/browser/authorizations/${encodeURIComponent(authorizationId)}/${action}`;
      const body = actionId ? { actionId, revision: status?.revision } : {};
      await api(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    } catch (reason) {
      setActionError(reason instanceof Error ? reason.message : "授权操作未完成");
    } finally {
      setRunningAction(undefined);
    }
  };
  const controls = status?.revision ? status.actions : undefined;
  return <section ref={surface.ref} className="browser-authorization-progress auth-card" aria-label="授权进度" data-stage={stage}>
    <header className="auth-card-site">
      <span className="auth-site-icon" aria-hidden="true"><i /></span>
      <div className="auth-site-copy">
        {status?.origin && <strong dir="ltr" className="auth-site-address">{status.origin}</strong>}
        <span className="auth-stage" role="status"><i aria-hidden="true" />{stage ? labels[stage] : "正在读取授权进度…"}</span>
      </div>
      {status?.popup && <span className="auth-popup-label">授权弹窗</span>}
    </header>
    {open && status?.dialog && <div className="auth-card-notice" role="status">请在 Chrome 中处理{dialogLabels[status.dialog]}</div>}
    {code && <div className="auth-device-code"><span>服务商设备码</span><code dir="ltr">{code}</code></div>}
    {(actionError || error) && <div className="auth-card-notice is-error" role="alert">{actionError || error}</div>}
    {surface.active && open && status && <>
      {!!controls?.length && <div className="auth-card-options" role="group" aria-label="网页操作">
        {controls.map(({ id, label, checked }) => <button key={id} type="button" className="auth-option"
          aria-pressed={checked} disabled={!!runningAction || status.nativeFocused} onClick={() => { void perform(id); }}>
          {checked !== undefined && <i className="auth-option-check" aria-hidden="true" />}
          <span>{runningAction === id ? "正在提交…" : label}</span>
          {checked === undefined && <i className="auth-action-arrow" aria-hidden="true" />}
        </button>)}
      </div>}
      <div className="auth-card-navigation">
        {(status.canFocus || status.canReopen) && <button type="button" className="auth-open-site" data-secondary={!!controls?.length}
          disabled={!!runningAction} onClick={() => { void perform(); }}>
          {runningAction === "focus" ? "正在打开 Chrome…" : status.canReopen ? "重新打开 Chrome 授权页面" : "在本机 Chrome 继续授权"}
          <i className="auth-action-arrow is-external" aria-hidden="true" />
        </button>}
        {status.nativeFocused && <button type="button" className="auth-text-action" disabled={!!runningAction} onClick={() => { void perform(undefined, true); }}>
          {runningAction === "return" ? "正在交还…" : "交还页面控制"}
        </button>}
        <BrowserCardAction id={authorizationId} needsSettings={status.canFocus === false && !status.canReopen} />
      </div>
      {status.canFocus === false && !status.canReopen && !status.nativeFocused && (stage === "waiting" || stage === "wrong_account") &&
        <small className="auth-card-hint">当前环境无法打开本机 Chrome 窗口</small>}
    </>}
  </section>;
}
