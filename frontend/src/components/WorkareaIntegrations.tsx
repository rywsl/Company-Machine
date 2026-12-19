import { tr, byLocale } from "../translations";
import { t } from "../i18n";
import { useEffect, useState, type ReactElement } from "react";
import {
  cancelDelivery,
  cancelIngressRequest,
  createDeliveryWebhook,
  createIngressRoute,
  deleteDeliveryWebhook,
  getBusinessDeliveries,
  getBusinessSystem,
  getDeliveryWebhooks,
  getIngressRequests,
  getIngressRoutes,
  retryDelivery,
  retryIngressRequest,
  updateDeliveryWebhook,
  updateIngressRoute,
} from "../api";
import type { Locale } from "../i18n";
import { statusLabel } from "../status-labels";
import type {
  ContextReference,
  DeliverySummaryRecord,
  DeliveryWebhookRecord,
  IngressRequestRecord,
  IngressRouteRecord,
  ProjectSummary,
  SecretRecord,
} from "../types";
import { AskForemanButton } from "./ReferenceChipBar";
import { LoadingIndicator } from "./LoadingIndicator";

const DELIVERY_EVENTS = byLocale((locale) => ([
  { id: "run.completed", label: tr(locale, "运行完成") },
  { id: "run.failed", label: tr(locale, "运行失败") },
  { id: "artifact.created", label: tr(locale, "产物生成") },
  { id: "material.created", label: tr(locale, "物料登记") },
  { id: "conversion.completed", label: tr(locale, "转换完成") },
  { id: "human-action.created", label: tr(locale, "审批事项创建") },
  { id: "human-action.resolved", label: tr(locale, "审批事项完成") },
  { id: "foreman.failed", label: tr(locale, "Foreman 异常") },
  { id: "constitution.applied", label: tr(locale, "宪法已应用") },
]));

export function WorkareaIntegrations({
  businessSystemId,
  locale = "zh-CN",
  secrets,
  revision,
  onAskForeman,
}: {
  businessSystemId: string;
  locale?: Locale;
  secrets: SecretRecord[];
  revision: number;
  onAskForeman?: (ref: ContextReference) => void;
}): ReactElement {
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [routes, setRoutes] = useState<IngressRouteRecord[]>([]);
  const [requests, setRequests] = useState<IngressRequestRecord[]>([]);
  const [webhooks, setWebhooks] = useState<DeliveryWebhookRecord[]>([]);
  const [deliveries, setDeliveries] = useState<DeliverySummaryRecord[]>([]);
  const [refreshRevision, setRefreshRevision] = useState(0);
  const [creatingRoute, setCreatingRoute] = useState(false);
  const [creatingWebhook, setCreatingWebhook] = useState(false);
  const [message, setMessage] = useState("");
  const [readMessage, setReadMessage] = useState("");
  const [loading, setLoading] = useState(false);

  // Ingress creation form
  const [routeProjectId, setRouteProjectId] = useState("");
  const [routeName, setRouteName] = useState("");
  const [routeAuth, setRouteAuth] = useState<"hmac-sha256" | "bearer">("hmac-sha256");
  const [routeSecretRef, setRouteSecretRef] = useState("vault://secret/ingress-default");

  // Delivery webhook creation form
  const [targetUrl, setTargetUrl] = useState("");
  const [hookAuth, setHookAuth] = useState<"hmac-sha256" | "bearer">("hmac-sha256");
  const [hookSecretRef, setHookSecretRef] = useState("vault://secret/delivery-default");
  const [selectedEvents, setSelectedEvents] = useState<string[]>(["run.completed", "artifact.created"]);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setLoading(true);
    void Promise.allSettled([
      getBusinessSystem(businessSystemId, signal),
      getIngressRoutes(businessSystemId, signal),
      getIngressRequests(businessSystemId, signal),
      getDeliveryWebhooks(businessSystemId, signal),
      getBusinessDeliveries(businessSystemId, signal),
    ]).then((results) => {
      if (signal.aborted) return;
      const [system, nextRoutes, nextRequests, nextWebhooks, nextDeliveries] = results;
      if (system.status === "fulfilled" && system.value.projects) {
        const nextProjects = system.value.projects;
        setProjects(nextProjects);
        setRouteProjectId((current) => current || nextProjects[0]?.id || "");
      }
      if (nextRoutes.status === "fulfilled") setRoutes(nextRoutes.value);
      if (nextRequests.status === "fulfilled") setRequests(nextRequests.value);
      if (nextWebhooks.status === "fulfilled") setWebhooks(nextWebhooks.value);
      if (nextDeliveries.status === "fulfilled") setDeliveries(nextDeliveries.value);
      setReadMessage(results.some((result) => result.status === "rejected") ? tr(locale, "部分集成数据暂时无法读取。") : "");
      setLoading(false);
    });
    return () => controller.abort();
  }, [businessSystemId, revision, refreshRevision]);

  const refresh = () => setRefreshRevision((current) => current + 1);
  const runAction = async (action: Promise<unknown>, fallback: string) => {
    setMessage("");
    try {
      await action;
      refresh();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : fallback);
    }
  };

  const handleCreateRoute = async (event: React.FormEvent) => {
    event.preventDefault();
    if (creatingRoute) return;
    if (!routeProjectId || !routeName.trim() || !routeSecretRef.trim()) {
      setMessage(tr(locale, "请选择所属项目并填写路由名称与密钥引用"));
      return;
    }
    setCreatingRoute(true);
    setMessage("");
    try {
      await createIngressRoute(businessSystemId, {
        project_id: routeProjectId,
        route: routeName.trim().toLowerCase(),
        auth_kind: routeAuth,
        secret_ref: routeSecretRef.trim(),
      });
      setRouteName((current) => current === routeName ? "" : current);
      setMessage(tr(locale, "入站路由已创建"));
      refresh();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : tr(locale, "入站路由创建失败"));
    } finally {
      setCreatingRoute(false);
    }
  };

  const handleCreateWebhook = async (event: React.FormEvent) => {
    event.preventDefault();
    if (creatingWebhook) return;
    if (!targetUrl.trim() || !selectedEvents.length || !hookSecretRef.trim()) {
      setMessage(tr(locale, "请填写回调 URL、签名密钥引用并至少勾选一项事件"));
      return;
    }
    setCreatingWebhook(true);
    setMessage("");
    try {
      await createDeliveryWebhook(businessSystemId, {
        target_url: targetUrl.trim(),
        event_types: selectedEvents,
        auth_kind: hookAuth,
        secret_ref: hookSecretRef.trim(),
      });
      setTargetUrl((current) => current === targetUrl ? "" : current);
      setMessage(tr(locale, "出站交付订阅已创建"));
      refresh();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : tr(locale, "出站交付订阅创建失败"));
    } finally {
      setCreatingWebhook(false);
    }
  };

  const availableSecretRefs = secrets
    .filter((item) => item.configured && item.request?.id)
    .map((item) => ({ label: `${item.request?.project_name ?? tr(locale, "项目")} · ${item.key}`, value: `vault://secret/${item.request?.id}` }));

  const notice = [message, readMessage].filter(Boolean).join(" ");
  return (
    <div className="integrations-panel">
      <div className="panel-head">
        <div>
          <span className="eyebrow">{tr(locale, "外部集成")}</span>
          <div className="inline-reference-title">
            {onAskForeman && (
              <AskForemanButton
                compact
                label={tr(locale, "@让厂长配置集成")}
                reference={{
                  kind: "workarea",
                  id: businessSystemId,
                  label: tr(locale, "生产单元 {0} 外部集成", businessSystemId),
                  summary: tr(locale, "入站路由 {0} 条，出站订阅 {1} 条", routes.length, webhooks.length),
                  businessSystemId,
                }}
                onAsk={onAskForeman}
              />
            )}
            <h3>{tr(locale, "入站与出站集成")}</h3>
          </div>
        </div>
      </div>
      <p className="field-hint">{tr(locale, "将外部 Webhook 接入产线触发运行，或将产线封存产物签名投递到下游系统。")}</p>
      {loading && <LoadingIndicator label={tr(locale, "正在读取集成数据…")} />}
      <small className="field-hint inline-save-status" role="status" title={notice}>{notice}</small>

      <details className="detail-collapse" open>
        <summary>{tr(locale, "入站网关（Ingress Routes ·")} {routes.length}{locale === "zh-CN" || locale === "ja-JP" ? "）" : ")"}</summary>
        {routes.length > 0 ? (
          <div className="integration-list">
            {routes.map((route) => {
              const auth = route.auth_kind ?? route.authKind ?? "hmac-sha256";
              return (
                <div className="integration-card" key={route.id}>
                  <div className="runtime-row">
                    <div>
                      <strong className="mono">/api/v1/in/{route.route}</strong>
                      <small>
                        {tr(locale, "认证:")} {auth} {tr(locale, "· 限流:")} {route.rate_limit ?? route.rateLimit ?? 60}/min
                      </small>
                    </div>
                    <span className={`status-badge ${route.enabled ? "good" : "warn"}`}>{route.enabled ? tr(locale, "启用") : tr(locale, "停用")}</span>
                  </div>
                  <div className="passive-card-actions">
                    <button type="button" className="text-button" onClick={() => void runAction(updateIngressRoute(route.id, { enabled: !route.enabled }), tr(locale, "更新入站路由失败"))}>
                      {route.enabled ? tr(locale, "停用路由") : tr(locale, "启用路由")}
                    </button>
                    <button
                      type="button"
                      className="text-button"
                      onClick={() => {
                        void navigator.clipboard?.writeText(`${window.location.origin}/api/v1/in/${route.route}`);
                        setMessage(tr(locale, "已复制入站地址 /api/v1/in/{0}", route.route));
                      }}
                    >
                      {tr(locale, "复制地址")}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <p className="field-hint">{tr(locale, "暂无入站路由。")}</p>
        )}

        <details className="config-advanced">
          <summary>{tr(locale, "+ 新建入站路由")}</summary>
          <form onSubmit={handleCreateRoute}>
            <label className="config-field">
              <span>{tr(locale, "归属项目")}</span>
              <select value={routeProjectId} onChange={(e) => setRouteProjectId(e.target.value)} required>
                <option value="">{tr(locale, "选择项目")}</option>
                {projects.map((proj) => (
                  <option key={proj.id} value={proj.id}>
                    {proj.name}
                  </option>
                ))}
              </select>
            </label>
            <div className="config-grid">
              <label className="config-field">
                <span>{tr(locale, "路由名 (a-z0-9-)")}</span>
                <input value={routeName} onChange={(e) => setRouteName(e.target.value)} placeholder={tr(locale, "例如 webhook-orders")} required />
              </label>
              <label className="config-field">
                <span>{tr(locale, "认证方式")}</span>
                <select value={routeAuth} onChange={(e) => setRouteAuth(e.target.value as "hmac-sha256" | "bearer")}>
                  <option value="hmac-sha256">HMAC-SHA256</option>
                  <option value="bearer">Bearer Token</option>
                </select>
              </label>
            </div>
            <label className="config-field">
              <span>{tr(locale, "Vault 密钥引用")}</span>
              <input
                list="ingress-secret-refs"
                value={routeSecretRef}
                onChange={(e) => setRouteSecretRef(e.target.value)}
                placeholder="vault://secret/..."
                required
              />
              <datalist id="ingress-secret-refs">
                {availableSecretRefs.map((item) => (
                  <option key={item.value} value={item.value}>
                    {item.label}
                  </option>
                ))}
              </datalist>
            </label>
            <button type="submit" className="secondary-button" disabled={creatingRoute || !projects.length}>
              {tr(locale, "创建入站路由")}
            </button>
          </form>
        </details>

        {requests.length > 0 && (
          <div className="runtime-group">
            <strong>{tr(locale, "最近入站请求（")}{requests.length}{locale === "zh-CN" || locale === "ja-JP" ? "）" : ")"}</strong>
            {requests.slice(0, 6).map((req) => (
              <div className="runtime-row" key={req.id}>
                <span>
                  <strong className="mono">{statusLabel(req.status, locale)}</strong> · {req.materialRef ?? req.id}
                </span>
                <span className="business-run-actions">
                  {["failed", "rejected", "cancelled"].includes(req.status) && (
                    <button type="button" className="text-button" onClick={() => void runAction(retryIngressRequest(req.id), tr(locale, "重试入站请求失败"))}>
                      {t(locale, "recycleRetry")}
                    </button>
                  )}
                  {!["completed", "cancelled"].includes(req.status) && (
                    <button type="button" className="text-button" onClick={() => void runAction(cancelIngressRequest(req.id), tr(locale, "取消入站请求失败"))}>
                      {t(locale, "recycleCancel")}
                    </button>
                  )}
                </span>
              </div>
            ))}
          </div>
        )}
      </details>

      <details className="detail-collapse" open>
        <summary>{tr(locale, "出站交付订阅（Delivery Webhooks ·")} {webhooks.length}{locale === "zh-CN" || locale === "ja-JP" ? "）" : ")"}</summary>
        {webhooks.length > 0 ? (
          <div className="integration-list">
            {webhooks.map((hook) => (
              <div className="integration-card" key={hook.id}>
                <div className="runtime-row">
                  <div>
                    <strong className="breakable">{hook.targetUrl}</strong>
                    <small>
                      {hook.authKind} {tr(locale, "· 事件:")} {hook.eventTypes.join(", ")}
                    </small>
                  </div>
                  <span className={`status-badge ${hook.enabled ? "good" : "warn"}`}>{hook.enabled ? tr(locale, "启用") : tr(locale, "停用")}</span>
                </div>
                <div className="passive-card-actions">
                  <button type="button" className="text-button" onClick={() => void runAction(updateDeliveryWebhook(hook.id, { enabled: !hook.enabled }), tr(locale, "更新出站订阅失败"))}>
                    {hook.enabled ? tr(locale, "停用") : tr(locale, "启用")}
                  </button>
                  <button type="button" className="text-button" onClick={() => void runAction(deleteDeliveryWebhook(hook.id), tr(locale, "删除出站订阅失败"))}>
                    {tr(locale, "删除")}
                  </button>
                </div>
              </div>
            ))}
          </div>
        ) : (
          <p className="field-hint">{tr(locale, "暂无出站交付订阅。")}</p>
        )}

        <details className="config-advanced">
          <summary>{tr(locale, "+ 新建出站交付订阅")}</summary>
          <form onSubmit={handleCreateWebhook}>
            <label className="config-field">
              <span title={tr(locale, "外部系统接收事件的地址")}>{tr(locale, "回调地址")}</span>
              <input value={targetUrl} onChange={(e) => setTargetUrl(e.target.value)} placeholder="https://example.com/webhooks/mao" required />
            </label>
            <div className="config-grid">
              <label className="config-field">
                <span>{tr(locale, "签名方式")}</span>
                <select value={hookAuth} onChange={(e) => setHookAuth(e.target.value as "hmac-sha256" | "bearer")}>
                  <option value="hmac-sha256">HMAC-SHA256</option>
                  <option value="bearer">Bearer Token</option>
                </select>
              </label>
              <label className="config-field">
                <span>{tr(locale, "签名密钥引用")}</span>
                <input value={hookSecretRef} onChange={(e) => setHookSecretRef(e.target.value)} placeholder="vault://secret/..." required />
              </label>
            </div>
            <div className="config-field">
              <span>{tr(locale, "订阅事件")}</span>
              <div className="chip-checkbox-group">
                {DELIVERY_EVENTS[locale].map((ev) => (
                  <label key={ev.id} className="chip-checkbox">
                    <input
                      type="checkbox"
                      checked={selectedEvents.includes(ev.id)}
                      onChange={(e) =>
                        setSelectedEvents((curr) => (e.target.checked ? [...curr, ev.id] : curr.filter((item) => item !== ev.id)))
                      }
                    />
                    <span>{ev.label}</span>
                  </label>
                ))}
              </div>
            </div>
            <button type="submit" className="secondary-button" disabled={creatingWebhook}>
              {tr(locale, "创建交付订阅")}
            </button>
          </form>
        </details>

        {deliveries.length > 0 && (
          <div className="runtime-group">
            <strong>{tr(locale, "最近投递记录（")}{deliveries.length}{locale === "zh-CN" || locale === "ja-JP" ? "）" : ")"}</strong>
            {deliveries.slice(0, 8).map((del) => (
              <div className="integration-card" key={del.id}>
                <div className="runtime-row">
                  <div>
                    <strong>
                      {del.eventType} · {statusLabel(del.status, locale)}
                    </strong>
                    <small>
                      {tr(locale, "尝试")} {del.attempts}{["zh-CN", "ja-JP", "ko-KR"].includes(locale) && " " + tr(locale, "次")}{del.responseStatus ? ` · HTTP ${del.responseStatus}` : ""}
                      {del.lastError ? ` · ${del.lastError}` : ""}
                    </small>
                  </div>
                  <span className="business-run-actions">
                    {del.status === "failed" && (
                      <button type="button" className="text-button" onClick={() => void runAction(retryDelivery(del.id), tr(locale, "重试投递失败"))}>
                        {t(locale, "recycleRetry")}
                      </button>
                    )}
                    {(del.status === "queued" || del.status === "delivering") && (
                      <button type="button" className="text-button" onClick={() => void runAction(cancelDelivery(del.id), tr(locale, "取消投递失败"))}>
                        {t(locale, "recycleCancel")}
                      </button>
                    )}
                  </span>
                </div>
                {((del.artifactRefs?.length ?? 0) > 0 || (del.fileRefs?.length ?? 0) > 0) && (
                  <div className="delivery-file-cards">
                    {[...(del.artifactRefs ?? []), ...(del.fileRefs ?? [])].slice(0, 4).map((ref) => (
                      <span className="asset-flow-node" key={ref}>
                        {ref}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </details>
    </div>
  );
}
