import { tr } from "../translations";
import { documentLocale } from "../locale";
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
  mappingAddresses?: Record<MappingMode, string[]>;
  serving?: boolean;
  runtimeError?: string;
};
type MachineGatewaySettingsView = { sharedPort: number | null; sharedPortError?: string; items: MachineGatewayItem[] };
type MappingMode = "port" | "path";
type Decision = "approve" | "reject" | "revoke";
const mappingLabels = { port: "gatewayPortMapping", path: "gatewayPathMapping" } as const;

const json = (method: string, payload: unknown) => ({
  method,
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(payload),
});

const errorMessage = (error: unknown) => error instanceof Error ? error.message : tr(documentLocale(), "操作未完成");

export function MachineGatewaySettings({ locale, expanded = false }: { locale: Locale; expanded?: boolean }) {
  const modeGroup = useId();
  const [mode, setMode] = useState<MappingMode>("port");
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

  return (
    <div className="machine-gateway-settings" role="group" aria-labelledby="machine-gateway-heading">
      <div className="panel-head">
        <h3 id="machine-gateway-heading">{t(locale, "gatewaySettingsTitle")}</h3>
        <button type="button" className="secondary-button" onClick={() => {
          setMessage("");
          void load().catch(error => setMessage(errorMessage(error)));
        }}>{t(locale, "gatewayRefresh")}</button>
      </div>
      <p className="settings-help">{t(locale, "runtimeGatewayHint")}</p>
      <div className="machine-gateway-modes" role="radiogroup" aria-label={t(locale, "gatewayMappingMode")}>
        {(["port", "path"] as const).map(value => (
          <label key={value}>
            <input type="radio" name={modeGroup} value={value} checked={mode === value} onChange={() => setMode(value)} />
            <span>{t(locale, mappingLabels[value])}</span>
          </label>
        ))}
      </div>
      {mode === "path" && <>
        <form className="machine-gateway-listener" onSubmit={save}>
          <PortField locale={locale} label={t(locale, "gatewaySharedPort")} value={sharedPort}
            disabled={disabled} onChange={setPort} />
          <button type="submit" className="primary-button" disabled={disabled || port === undefined}>{t(locale, "gatewaySavePort")}</button>
        </form>
        {view?.sharedPortError && <div className="field-hint" role="alert">{view.sharedPortError}</div>}
      </>}
      {message && <div className="field-hint" role="status">{message}</div>}
      {view && view.items.length === 0 && <p className="settings-help">{t(locale, "gatewayNoMachines")}</p>}
      {view && view.items.length > 0 && <div className="machine-gateway-list">
        {view.items.map((item, index) => <MachineGatewayRow key={item.machineId} item={item} mode={mode} locale={locale}
          refresh={load} expanded={index === 0 && (expanded || view.items.length === 1)} />)}
      </div>}
    </div>
  );
}

function PortField({ locale, label, value, disabled, onChange }: {
  locale: Locale; label: string; value: string | number; disabled: boolean; onChange: (value: string) => void;
}) {
  const id = useId();
  const step = (direction: -1 | 1) => onChange(String(Math.max(1, Math.min(65535, Math.trunc(Number(value)) + direction))));
  return (
    <div className="config-field">
      <label htmlFor={id}>{label}</label>
      <div className="machine-gateway-port">
        <input id={id} type="number" inputMode="numeric" min={1} max={65535} step={1}
          value={value} placeholder={t(locale, "gatewayPortUnset")} disabled={disabled}
          onChange={event => onChange(event.target.value)} />
        <button type="button" aria-label={t(locale, "gatewayDecreasePort")} disabled={disabled || Number(value) <= 1} onClick={() => step(-1)} />
        <button type="button" aria-label={t(locale, "gatewayIncreasePort")} disabled={disabled || Number(value) >= 65535} onClick={() => step(1)} />
      </div>
    </div>
  );
}

function MachineGatewayRow({ item, mode, locale, refresh, expanded }: {
  item: MachineGatewayItem; mode: MappingMode; locale: Locale; refresh: () => Promise<void>; expanded: boolean;
}) {
  const { state } = item;
  const initial = state.pending?.scope ?? state.approval?.scope ?? state.active?.scope ?? state.restored?.scope;
  const internalPort = state.active?.runtime.internalPort ?? state.restored?.runtime.internalPort;
  const [port, setPort] = useState<string>();
  const [path, setPath] = useState<Pick<Partial<MachineScope>, "path" | "onManagementPort" | "onSharedPort">>({});
  const [access, setAccess] = useState<MachineScope["access"]>();
  const [requestReasons, setRequestReasons] = useState<Record<MappingMode, string>>({ port: "", path: "" });
  const [decisionReason, setDecisionReason] = useState("");
  const [working, setWorking] = useState(false);
  const [status, setStatus] = useState("");
  const [token, setToken] = useState("");
  const approvedTarget = state.approval?.scope.access === "token";
  const requestReason = requestReasons[mode];
  const pathValue = path.path ?? initial?.path ?? "";
  const onManagementPort = path.onManagementPort ?? (initial?.path ? initial.onManagementPort : true);
  const onSharedPort = path.onSharedPort ?? initial?.onSharedPort ?? true;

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
    if (!requestReason.trim()) return;
    const nextPath = mode === "path" ? pathValue.trim() || undefined : initial?.path;
    const nextPort = mode === "port" && port !== undefined ? (port === "" ? undefined : Number(port)) : initial?.port;
    const scope: MachineScope = {
      ...(nextPath && { path: nextPath }),
      onManagementPort: Boolean(nextPath) && (mode === "path" ? onManagementPort : initial?.onManagementPort ?? false),
      onSharedPort: Boolean(nextPath) && (mode === "path" ? onSharedPort : initial?.onSharedPort ?? true),
      access: access ?? initial?.access ?? "machine",
      publishers: initial?.publishers ?? [],
      ...(initial?.postgres && { postgres: initial.postgres }),
      ...(nextPort !== undefined && { port: nextPort }),
    };
    void act(() => mutate("machine.dev.request", { scope, reason: requestReason.trim() }), tr(locale, "已提交 Foreman 审批"), () => {
      if (mode === "port") setPort(undefined);
      else setPath({});
      setAccess(undefined);
      setRequestReasons(current => ({ ...current, [mode]: "" }));
    });
  }

  function decide(decision: Decision) {
    const requestId = decision === "revoke" ? state.approval?.id : state.pending?.id;
    if (!requestId || !decisionReason.trim()) return;
    const labels = { approve: tr(locale, "已批准"), reject: tr(locale, "已拒绝"), revoke: tr(locale, "已撤销") };
    void act(() => mutate("machine.dev.decide", { requestId, decision, reason: decisionReason.trim() }), labels[decision], () => {
      setDecisionReason("");
      if (decision === "revoke") setToken("");
    });
  }

  const failure = item.runtimeError ?? state.error?.message;
  const addresses = item.mappingAddresses?.[mode] ?? item.addresses.filter(address =>
    (new URL(address).pathname === "/") === (mode === "port"));
  const running = item.serving ?? Boolean(state.active && item.addresses.length);
  const configured = state.approval?.scope ?? state.active?.scope ?? state.pending?.scope ?? state.restored?.scope;
  const mapping = mode === "port" ? configured?.port
    : configured?.path && (configured.onManagementPort || configured.onSharedPort !== false) && configured.path;
  const serviceLabel = running ? t(locale, "factoryFilterRunning") : failure ? tr(locale, "运行异常") : state.approval ? tr(locale, "已批准，待发布") : tr(locale, "待上线");
  return (
    <article className="machine-gateway-machine">
      <div className="machine-gateway-machine-heading">
        <div>
          <strong>{item.name}</strong>
          <span className={"status-badge " + (running ? "good" : failure ? "bad" : "quiet")}>{serviceLabel}</span>
          {state.pending && <span className="status-badge warn">{tr(locale, "待审批")}</span>}
        </div>
        <div className="machine-gateway-addresses">
          {addresses.length > 0 ? addresses.map(address => <a key={address} target="_blank" rel="noreferrer" href={address}>{address}</a>)
            : mapping ? <span>{mapping}</span> : <span className="field-hint">{t(locale, "gatewayMappingUnset")}</span>}
        </div>
      </div>
      <details className="detail-collapse" open={expanded || undefined}>
        <summary>{t(locale, mode === "port" ? "gatewayConfigurePort" : "gatewayConfigurePath")}</summary>
        {(internalPort || failure) && <dl className="machine-gateway-live">
          {internalPort && <div><dt>{tr(locale, "容器监听端口")}</dt><dd>{internalPort}</dd></div>}
          {failure && <div><dt>{tr(locale, "失败原因")}</dt><dd>{failure}</dd></div>}
        </dl>}
        {state.pending && (
          <div className="machine-gateway-approval">
            <strong>{tr(locale, "待审批配置")}</strong>
            <p>{scopeSummary(state.pending.scope, locale)}</p>
            <p>{state.pending.requestedBy} · {state.pending.reason}</p>
          </div>
        )}
        {state.approval && (
          <div className="machine-gateway-approval">
            <strong>{tr(locale, "已批准配置")}</strong>
            <p>{scopeSummary(state.approval.scope, locale)}</p>
          </div>
        )}
        <form className="machine-gateway-form" onSubmit={submit}>
          <div className="config-grid">
            {mode === "port"
              ? <PortField locale={locale} label={t(locale, "gatewayIndependentPort")} value={port ?? initial?.port ?? ""}
                  disabled={working} onChange={setPort} />
              : <label className="config-field">
                  <span>{t(locale, "gatewayAppPath")}</span>
                  <input value={pathValue} placeholder="/orders" maxLength={180} disabled={working}
                    onChange={event => setPath({ ...path, path: event.target.value })} />
                </label>}
            <label className="config-field">
              <span>{tr(locale, "访问鉴权")}</span>
              <select value={access ?? initial?.access ?? "machine"} disabled={working}
                onChange={event => setAccess(event.target.value as MachineScope["access"])}>
                <option value="machine">{tr(locale, "Machine 自管")}</option>
                <option value="token">{tr(locale, "平台验证专用凭据")}</option>
              </select>
            </label>
          </div>
          {mode === "path" && <div className="machine-gateway-mounts">
            <label className="machine-gateway-check">
              <input type="checkbox" checked={Boolean(pathValue.trim()) && onManagementPort} disabled={working || !pathValue.trim()}
                onChange={event => setPath({ ...path, onManagementPort: event.target.checked })} />
              <span>{t(locale, "gatewayMountManagement")}</span>
            </label>
            <label className="machine-gateway-check">
              <input type="checkbox" checked={Boolean(pathValue.trim()) && onSharedPort} disabled={working || !pathValue.trim()}
                onChange={event => setPath({ ...path, onSharedPort: event.target.checked })} />
              <span>{t(locale, "gatewayMountShared")}</span>
            </label>
          </div>}
          <label className="config-field">
            <span>{tr(locale, "申请原因")}</span>
            <input required maxLength={1500} value={requestReason} disabled={working}
              onChange={event => setRequestReasons({ ...requestReasons, [mode]: event.target.value })} />
          </label>
          <div className="machine-gateway-actions">
            <button type="submit" className="primary-button" disabled={working || !requestReason.trim()}>{tr(locale, "提交审批")}</button>
          </div>
        </form>
        {(state.pending || state.approval) && (
          <div className="machine-gateway-decision">
            <label className="config-field">
              <span>{tr(locale, "决定理由")}</span>
              <input maxLength={1500} value={decisionReason} disabled={working} onChange={event => setDecisionReason(event.target.value)} />
            </label>
            <div className="machine-gateway-actions">
              {state.pending && <>
                <button type="button" className="secondary-button" disabled={working || !decisionReason.trim()} onClick={() => decide("approve")}>{tr(locale, "批准")}</button>
                <button type="button" className="secondary-button" disabled={working || !decisionReason.trim()} onClick={() => decide("reject")}>{tr(locale, "拒绝")}</button>
              </>}
              {state.approval && <button type="button" className="secondary-button" disabled={working || !decisionReason.trim()} onClick={() => decide("revoke")}>{tr(locale, "撤销批准")}</button>}
            </div>
          </div>
        )}
        {approvedTarget && <div className="machine-gateway-actions">
          <button type="button" className="secondary-button" disabled={working} onClick={() => void act(async () => {
            const result = await api<{ token: string }>(settingsPath, json("POST", { action: "rotate-token", machineId: item.machineId }));
            setToken(result.token);
          }, tr(locale, "专用凭据已更新"))}>{tr(locale, "更新专用凭据")}</button>
          {token && <input className="machine-gateway-token" readOnly aria-label={tr(locale, "新访问凭据")} value={token}
            onFocus={event => event.target.select()} />}
        </div>}
        {status && <div className="field-hint" role="status">{status}</div>}
      </details>
    </article>
  );
}

function scopeSummary(scope: MachineScope, locale = documentLocale()) {
  return [
    scope.path && (scope.onManagementPort || scope.onSharedPort !== false) && scope.path,
    scope.onManagementPort && tr(locale, "管理端口"),
    scope.path && scope.onSharedPort !== false && t(locale, "gatewaySharedPort"),
    scope.port && tr(locale, "独立端口") + " " + scope.port,
    scope.access === "token" ? tr(locale, "平台验证专用凭据") : tr(locale, "Machine 自管"),
    scope.publishers.length > 0 && tr(locale, "发布者") + " " + scope.publishers.join("、"),
    scope.postgres && "PostgreSQL " + scope.postgres.resourceId,
  ].filter(Boolean).join(" · ");
}
