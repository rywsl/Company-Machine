import { useEffect, useId, useState, type FormEvent } from "react";
import type { MachineDevelopmentState, MachineScope } from "../../../backend/src/machine-development-types";
import { api } from "../api";
import { t, type Locale } from "../i18n";

const settingsPath = "/api/v1/machine-web/settings";
type MachineGatewayItem = {
  machineId: string;
  businessSystemId: string;
  name: string;
  state: MachineDevelopmentState;
  addresses: string[];
  serving?: boolean;
  runtimeError?: string;
};
type MachineGatewaySettingsView = { sharedPort: number | null; sharedPortError?: string; items: MachineGatewayItem[] };
type Decision = "approve" | "reject" | "revoke";

const json = (method: string, payload: unknown) => ({
  method,
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(payload),
});

const errorMessage = (error: unknown) => error instanceof Error ? error.message : "操作未完成";

export function MachineGatewaySettings({ locale, expanded = false }: { locale: Locale; expanded?: boolean }) {
  const sharedPortId = useId();
  const [view, setView] = useState<MachineGatewaySettingsView>();
  const [port, setPort] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const sharedPort = port ?? view?.sharedPort ?? "";
  const disabled = !view || saving;
  const load = async (signal?: AbortSignal) => {
    const result = await api<MachineGatewaySettingsView>(settingsPath, { signal });
    if (!signal?.aborted) setView(result);
  };
  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal).catch(error => { if (!controller.signal.aborted) setMessage(errorMessage(error)); });
    return () => controller.abort();
  }, []);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving || !view || port === undefined) return;
    setSaving(true);
    setMessage("");
    try {
      await api(settingsPath, json("PATCH", { sharedPort: port === "" ? null : Number(port) }));
      await load();
      setPort(undefined);
      setMessage(t(locale, "gatewayPortSaved"));
    } catch (error) {
      setMessage(errorMessage(error));
    } finally {
      setSaving(false);
    }
  }

  function stepPort(direction: -1 | 1) {
    setPort(previous => {
      const value = Number(previous ?? view?.sharedPort ?? "");
      return String(Math.max(1, Math.min(65535, Math.trunc(value) + direction)));
    });
  }

  return (
    <section className="panel shared-settings-card machine-gateway-settings" aria-labelledby="machine-gateway-heading">
      <div className="panel-head">
        <h2 id="machine-gateway-heading">{t(locale, "gatewaySettingsTitle")}</h2>
        <button type="button" className="secondary-button" onClick={() => {
          setMessage("");
          void load().catch(error => setMessage(errorMessage(error)));
        }}>{t(locale, "gatewayRefresh")}</button>
      </div>
      <form className="machine-gateway-listener" onSubmit={save}>
        <div className="config-field">
          <label htmlFor={sharedPortId}>{t(locale, "gatewaySharedPort")}</label>
          <div className="machine-gateway-port">
            <input id={sharedPortId} type="number" inputMode="numeric" min={1} max={65535} step={1}
              value={sharedPort} placeholder={t(locale, "gatewayPortUnset")}
              onChange={event => setPort(event.target.value)} disabled={disabled} />
            <button type="button" aria-label={t(locale, "gatewayDecreasePort")} disabled={disabled || Number(sharedPort) <= 1}
              onClick={() => stepPort(-1)} />
            <button type="button" aria-label={t(locale, "gatewayIncreasePort")} disabled={disabled || Number(sharedPort) >= 65535}
              onClick={() => stepPort(1)} />
          </div>
        </div>
        <button type="submit" className="primary-button" disabled={disabled || port === undefined}>{t(locale, "gatewaySavePort")}</button>
      </form>
      {view?.sharedPortError && <div className="field-hint" role="alert">{view.sharedPortError}</div>}
      {message && <div className="field-hint" role="status">{message}</div>}
      {view && view.items.length === 0 && <p className="settings-help">{t(locale, "gatewayNoMachines")}</p>}
      {view && view.items.length > 0 && <div className="machine-gateway-list">
        {view.items.map((item, index) => <MachineGatewayRow key={item.machineId} item={item}
          refresh={load} expanded={index === 0 && (expanded || view.items.length === 1)} />)}
      </div>}
    </section>
  );
}

function MachineGatewayRow({ item, refresh, expanded }: { item: MachineGatewayItem; refresh: () => Promise<void>; expanded: boolean }) {
  const { state } = item;
  const initial = state.pending?.scope ?? state.approval?.scope ?? state.active?.scope ?? state.restored?.scope;
  const internalPort = state.active?.runtime.internalPort ?? state.restored?.runtime.internalPort;
  const [editing, setEditing] = useState<Partial<MachineScope & { independentPort: string }>>({});
  const [requestReason, setRequestReason] = useState("");
  const [decisionReason, setDecisionReason] = useState("");
  const [working, setWorking] = useState(false);
  const [status, setStatus] = useState("");
  const [token, setToken] = useState("");
  const approvedTarget = state.approval?.scope.access === "token";

  async function act(op: () => Promise<unknown>, success: string, clean?: () => void) {
    if (working) return;
    setWorking(true);
    setStatus("");
    try {
      await op();
      await refresh();
      clean?.();
      setStatus(success);
    } catch (error) {
      setStatus(errorMessage(error));
    } finally {
      setWorking(false);
    }
  }

  const mutate = (op: string, args: Record<string, unknown>) => api(
    "/api/v1/business-systems/" + encodeURIComponent(item.businessSystemId) + "/machine-development",
    json("POST", { op, args: { ...args, machineId: item.machineId } }),
  );

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const rawPort = editing.independentPort ?? (initial?.port === undefined ? "" : String(initial.port));
    const scope: MachineScope = {
      path: (editing.path ?? initial?.path ?? "").trim(),
      onManagementPort: editing.onManagementPort ?? initial?.onManagementPort ?? true,
      access: editing.access ?? initial?.access ?? "machine",
      publishers: initial?.publishers ?? [],
      ...(initial?.postgres && { postgres: initial.postgres }),
      ...(rawPort && { port: Number(rawPort) }),
    };
    void act(() => mutate("machine.dev.request", { scope, reason: requestReason.trim() }), "已提交 Foreman 审批", () => {
      setEditing({});
      setRequestReason("");
    });
  }

  function decide(decision: Decision) {
    const requestId = decision === "revoke" ? state.approval?.id : state.pending?.id;
    if (!requestId || !decisionReason.trim()) return;
    const labels = { approve: "已批准", reject: "已拒绝", revoke: "已撤销" };
    void act(() => mutate("machine.dev.decide", { requestId, decision, reason: decisionReason.trim() }), labels[decision], () => {
      setDecisionReason("");
      if (decision === "revoke") setToken("");
    });
  }

  const failure = item.runtimeError ?? state.error?.message;
  const running = item.serving ?? Boolean(state.active && item.addresses.length);
  const serviceLabel = running ? "运行中" : failure ? "运行异常" : state.approval ? "已批准，待发布" : "待上线";
  return (
    <details className="detail-collapse machine-gateway-machine" open={expanded || undefined}>
      <summary>
        <span>{item.name}</span>
        <span className={"status-badge " + (running ? "good" : failure ? "bad" : "quiet")}>{serviceLabel}</span>
        {state.pending && <span className="status-badge warn">待审批</span>}
      </summary>
      <dl className="machine-gateway-live">
        <div><dt>当前访问地址</dt><dd>{item.addresses.length > 0 ? item.addresses.map(address =>
          <a key={address} target="_blank" rel="noreferrer" href={address}>{address}</a>) : "暂无"}</dd></div>
        {internalPort && <div><dt>容器监听端口</dt><dd>{internalPort}</dd></div>}
        {failure && <div><dt>失败原因</dt><dd>{failure}</dd></div>}
      </dl>
      {state.pending && (
        <div className="machine-gateway-approval">
          <strong>待审批配置</strong>
          <p>{scopeSummary(state.pending.scope)}</p>
          <p>{state.pending.requestedBy} · {state.pending.reason}</p>
        </div>
      )}
      {state.approval && (
        <div className="machine-gateway-approval">
          <strong>已批准配置</strong>
          <p>{scopeSummary(state.approval.scope)}</p>
        </div>
      )}
      <form className="machine-gateway-form" onSubmit={submit}>
        <div className="config-grid">
          <label className="config-field">
            <span>子路径</span>
            <input required value={editing.path ?? initial?.path ?? ""} placeholder="/orders" maxLength={180}
              onChange={event => setEditing({ ...editing, path: event.target.value })} />
          </label>
          <label className="config-field">
            <span>独立对外端口</span>
            <input type="number" min={1} max={65535} value={editing.independentPort ?? initial?.port ?? ""} placeholder="未启用"
              onChange={event => setEditing({ ...editing, independentPort: event.target.value })} />
          </label>
          <label className="config-field">
            <span>访问鉴权</span>
            <select value={editing.access ?? initial?.access ?? "machine"}
              onChange={event => setEditing({ ...editing, access: event.target.value as MachineScope["access"] })}>
              <option value="machine">Machine 自管</option>
              <option value="token">平台验证专用凭据</option>
            </select>
          </label>
        </div>
        <label className="machine-gateway-check">
          <input type="checkbox" checked={editing.onManagementPort ?? initial?.onManagementPort ?? true}
            onChange={event => setEditing({ ...editing, onManagementPort: event.target.checked })} />
          <span>挂载到管理端口</span>
        </label>
        <label className="config-field">
          <span>申请原因</span>
          <input required maxLength={1500} value={requestReason} onChange={event => setRequestReason(event.target.value)} />
        </label>
        <div className="machine-gateway-actions">
          <button type="submit" className="primary-button" disabled={working || !requestReason.trim()}>提交审批</button>
        </div>
      </form>
      {(state.pending || state.approval) && (
        <div className="machine-gateway-decision">
          <label className="config-field">
            <span>决定理由</span>
            <input maxLength={1500} value={decisionReason} onChange={event => setDecisionReason(event.target.value)} />
          </label>
          <div className="machine-gateway-actions">
            {state.pending && <>
              <button type="button" className="secondary-button" disabled={working || !decisionReason.trim()} onClick={() => decide("approve")}>批准</button>
              <button type="button" className="secondary-button" disabled={working || !decisionReason.trim()} onClick={() => decide("reject")}>拒绝</button>
            </>}
            {state.approval && <button type="button" className="secondary-button" disabled={working || !decisionReason.trim()} onClick={() => decide("revoke")}>撤销批准</button>}
          </div>
        </div>
      )}
      {approvedTarget && <div className="machine-gateway-actions">
        <button type="button" className="secondary-button" disabled={working} onClick={() => void act(async () => {
          const result = await api<{ token: string }>(settingsPath, json("POST", { action: "rotate-token", machineId: item.machineId }));
          setToken(result.token);
        }, "专用凭据已更新")}>更新专用凭据</button>
        {token && <input className="machine-gateway-token" readOnly aria-label="新访问凭据" value={token}
          onFocus={event => event.target.select()} />}
      </div>}
      {status && <div className="field-hint" role="status">{status}</div>}
    </details>
  );
}

function scopeSummary(scope: MachineScope) {
  return [
    scope.path,
    scope.onManagementPort && "管理端口",
    scope.port && "独立端口 " + scope.port,
    scope.access === "token" ? "平台验证专用凭据" : "Machine 自管",
    scope.publishers.length > 0 && "发布者 " + scope.publishers.join("、"),
    scope.postgres && "PostgreSQL " + scope.postgres.resourceId,
  ].filter(Boolean).join(" · ");
}
