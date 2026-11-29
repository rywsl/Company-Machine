import { useEffect, useState, type ReactElement } from "react";
import {
  ensureRuntime,
  getConstitutionSource,
  getHarnesses,
  getPlatformSettings,
  installHarnessAdapter,
  resetForemanSessions,
  saveConstitutionDraft,
  setHarnessCredential,
  updatePlatformSettings,
} from "../api";
import type {
  Bootstrap,
  ContextReference,
  ConstitutionDraft,
  ConstitutionView,
  DependencyStatus,
  PlatformSettings,
  StorageProviderStatus,
} from "../types";
import { AskForemanButton } from "./ReferenceChipBar";

const STATUS_LABELS: Record<string, string> = {
  connected: "在线",
  online: "在线",
  available: "可用",
  configured: "已配置",
  acp_available: "ACP 可用",
  cli_only: "CLI 可用",
  needs_install: "待安装 ACP",
  needs_config: "待配置",
  offline: "离线",
  unavailable: "不可用",
  inactive: "未启用",
  unknown: "待观测",
};

function statusLabel(status: unknown): string {
  return STATUS_LABELS[String(status ?? "")] ?? String(status || "未知");
}

function statusTone(status: unknown): "good" | "warn" | "bad" | "quiet" {
  const value = String(status ?? "").toLowerCase();
  if (["connected", "online", "available", "configured", "ready", "active", "passed"].includes(value)) return "good";
  if (["waiting", "pending", "requested", "unconfigured", "needs_install", "needs_config"].includes(value)) return "warn";
  if (["offline", "unavailable", "failed", "invalid", "exception"].includes(value)) return "bad";
  return "quiet";
}

function defaultConstitutionNaturalText(limits: ConstitutionView["limits"]): string {
  const stationBudget = limits?.find((item) => item.name === "station_budget_usd")?.value ?? 20;
  const lineBudget = limits?.find((item) => item.name === "line_budget_usd")?.value ?? 100;
  return `工厂默认遵守以下边界：单个工位预算不得超过 ${stationBudget} USD，单条产线预算不得超过 ${lineBudget} USD。只有 source 工位可以使用 ingress，只有 sink 工位可以使用 publish 出网，converter 的出网只能是 none 或 providers。每个 sink 必须定义幂等键和回执核验。违反这些边界时只追加诊断，不能削弱内核规则。`;
}

function constitutionEditedAt(view: ConstitutionView): string | undefined {
  if (view.updatedAt) return view.updatedAt;
  const changedAt = view.recent_change?.at;
  return typeof changedAt === "string" ? changedAt : undefined;
}

function humanDateTime(value?: string): string {
  if (!value) return "默认边界，尚未编辑";
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "默认边界，尚未编辑";
  return date.toLocaleString("zh-CN", { dateStyle: "medium", timeStyle: "short" });
}

function humanConstitutionLimitName(name: string): string {
  if (name === "station_budget_usd") return "单工位预算上限";
  if (name === "line_budget_usd") return "单产线预算上限";
  return name.replaceAll("_", " ");
}

function humanConstitutionLimitValue(name: string, value: number | string): string {
  return name.endsWith("_usd") ? `${value} USD` : String(value);
}

function DependencyState({ item }: { item: DependencyStatus }): ReactElement {
  return (
    <span className={`status-badge ${statusTone(item.state)}`} title={item.message}>
      {statusLabel(item.state)}
    </span>
  );
}

function StorageState({ label, item }: { label: string; item?: StorageProviderStatus }): ReactElement {
  const state = item?.available ? "online" : "offline";
  return (
    <div className="dependency-row">
      <span>
        <strong>{label}</strong>
        <small>{item?.kind || "未选择"}</small>
      </span>
      <span className={`status-badge ${statusTone(state)}`}>{item?.available ? "可用" : item?.reason || "待配置"}</span>
    </div>
  );
}

export function SettingsPage({
  bootstrap,
  initialSection,
  onRuntimeReady,
  onConfigureForeman,
  onConfigureOperator,
  onUseLocalHarness,
  onAskForeman,
}: {
  bootstrap: Bootstrap;
  initialSection?: string;
  onRuntimeReady: () => Promise<void>;
  onConfigureForeman: () => void;
  onConfigureOperator: (runtime?: string) => void;
  onUseLocalHarness: (role: "foreman" | "operator", runtime: string) => Promise<void>;
  onAskForeman: (ref: ContextReference) => void;
}): ReactElement {
  const dependencies = bootstrap.dependencies ?? { harnesses: [], podman: { state: "unknown", message: "尚未读取" } };
  const [harnessStatuses, setHarnessStatuses] = useState<Bootstrap["harnesses"]>(bootstrap.harnesses);
  const selectedProvider = bootstrap.platform_settings?.runtime.provider;
  const runtime = (selectedProvider === "kiri" ? dependencies.kiri : selectedProvider === "podman" ? dependencies.podman : undefined)
    ?? [dependencies.kiri, dependencies.podman, dependencies.docker].find((item) => item && item.state !== "inactive")
    ?? { state: "unknown", message: "尚未读取" };
  const runtimeLabel = selectedProvider === "kiri" || runtime.provider === "kiri" ? "Kiri" : "Podman";
  const [checkingRuntime, setCheckingRuntime] = useState(false);
  const [runtimeMessage, setRuntimeMessage] = useState("");

  // Platform settings hot state
  const [platform, setPlatform] = useState<PlatformSettings | undefined>(bootstrap.platform_settings);
  const [savingPlatform, setSavingPlatform] = useState(false);
  const [platformMessage, setPlatformMessage] = useState("");
  const [egressHostsText, setEgressHostsText] = useState(
    (bootstrap.platform_settings?.sandbox.egressAllowedHosts ?? []).join(", "),
  );

  // Quick Vault API Key binding for Harnesses
  const [credRole, setCredRole] = useState<"foreman" | "operator">("foreman");
  const [credRuntime, setCredRuntime] = useState(bootstrap.foreman.runtime ?? bootstrap.harnesses[0]?.id ?? "claude-code");
  const [credModel, setCredModel] = useState(bootstrap.foreman.model ?? "");
  const [credBaseUrl, setCredBaseUrl] = useState(bootstrap.foreman.profile?.base_url ?? "");
  const [credValue, setCredValue] = useState("");
  const [savingCred, setSavingCred] = useState(false);
  const [credMessage, setCredMessage] = useState("");
  const [installingAdapter, setInstallingAdapter] = useState<string>();
  const [localHarnessMessage, setLocalHarnessMessage] = useState("");

  useEffect(() => {
    setHarnessStatuses(bootstrap.harnesses);
  }, [bootstrap.harnesses]);

  // Constitution natural-language draft state
  const [constitutionDraft, setConstitutionDraft] = useState<ConstitutionDraft>(bootstrap.constitution.draft ?? {
    naturalText: defaultConstitutionNaturalText(bootstrap.constitution.limits),
    variables: [],
    status: "default",
  });
  const [constitutionLimits, setConstitutionLimits] = useState(bootstrap.constitution.limits ?? []);
  const [constitutionLastEdited, setConstitutionLastEdited] = useState(constitutionEditedAt(bootstrap.constitution));
  const [savingConstitution, setSavingConstitution] = useState(false);
  const [constitutionMessage, setConstitutionMessage] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    void getPlatformSettings(controller.signal)
      .then((res) => {
        if (controller.signal.aborted) return;
        setPlatform(res);
        setEgressHostsText(res.sandbox.egressAllowedHosts.join(", "));
      })
      .catch(() => {});
    void getConstitutionSource(controller.signal)
      .then((res) => {
        if (controller.signal.aborted) return;
        if (res.draft) {
          setConstitutionDraft(res.draft);
        } else {
          const bootstrapDefault = defaultConstitutionNaturalText(bootstrap.constitution.limits);
          setConstitutionDraft((current) => current.naturalText.trim() && current.naturalText !== bootstrapDefault
            ? current
            : { ...current, naturalText: defaultConstitutionNaturalText(res.limits), status: "default" });
        }
        if (res.limits) setConstitutionLimits(res.limits);
        setConstitutionLastEdited(constitutionEditedAt(res));
      })
      .catch(() => {});
    return () => controller.abort();
  }, []);

  const startRuntime = async () => {
    if (checkingRuntime) return;
    setCheckingRuntime(true);
    setRuntimeMessage("");
    try {
      await ensureRuntime();
      await onRuntimeReady();
      setRuntimeMessage(`${runtimeLabel} 已就绪`);
    } catch (error) {
      setRuntimeMessage(error instanceof Error ? error.message : `${runtimeLabel} 尚未就绪`);
    } finally {
      setCheckingRuntime(false);
    }
  };

  const handleSavePlatform = async (patch: Record<string, unknown>, successNote = "底层配置已热更新并立即生效（无需重启）") => {
    setSavingPlatform(true);
    setPlatformMessage("");
    try {
      const updated = await updatePlatformSettings(patch);
      setPlatform(updated);
      setEgressHostsText(updated.sandbox.egressAllowedHosts.join(", "));
      setPlatformMessage(successNote);
      await onRuntimeReady();
    } catch (error) {
      setPlatformMessage(error instanceof Error ? error.message : "底层配置保存失败");
    } finally {
      setSavingPlatform(false);
    }
  };

  const handleSaveCredential = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!credRuntime || !credValue.trim() || savingCred) return;
    setSavingCred(true);
    setCredMessage("");
    try {
      await setHarnessCredential({
        role: credRole,
        runtime: credRuntime,
        value: credValue.trim(),
        ...(credModel.trim() ? { model: credModel.trim() } : {}),
        ...(credBaseUrl.trim() ? { base_url: credBaseUrl.trim() } : {}),
      });
      setCredValue("");
      setCredMessage(`已将 ${credRuntime} (${credRole}) API Key 加密写入本地 Vault 保险箱并即时生效。`);
      await onRuntimeReady();
    } catch (error) {
      setCredMessage(error instanceof Error ? error.message : "保险箱凭据写入失败");
    } finally {
      setSavingCred(false);
    }
  };

  const handleInstallAdapter = async (runtimeId: string) => {
    setInstallingAdapter(runtimeId);
    setPlatformMessage("");
    try {
      const res = await installHarnessAdapter(runtimeId);
      setPlatformMessage(res.message ?? `已安装并校验 ${res.receipt?.package}@${res.receipt?.version}`);
      await onRuntimeReady();
    } catch (error) {
      setPlatformMessage(error instanceof Error ? error.message : "ACP 适配器安装失败");
    } finally {
      setInstallingAdapter(undefined);
    }
  };

  const handleUseLocalHarness = async (role: "foreman" | "operator", runtime: string) => {
    setLocalHarnessMessage("");
    try {
      await onUseLocalHarness(role, runtime);
      setLocalHarnessMessage(`${runtime} 已绑定给${role === "foreman" ? "厂长" : "Operator"}，后续配置会继承本机 Harness。`);
    } catch (error) {
      setLocalHarnessMessage(error instanceof Error ? error.message : "本机 Harness 绑定失败");
    }
  };

  const handleProbeHarnesses = async () => {
    setPlatformMessage("");
    try {
      const next = await getHarnesses();
      setHarnessStatuses(next.map((item) => ({
        ...item,
        state: item.state ?? (item.available ? "available" : "unavailable"),
      })));
      setPlatformMessage("ACP 与 CLI 状态已重新探测。");
    } catch (error) {
      setPlatformMessage(error instanceof Error ? error.message : "Harness 状态探测失败");
    }
  };

  const handleUpdateHarnessOverride = (
    runtimeId: string,
    patch: Partial<{
      executable: string;
      acpExecutable: string;
      acpArgs: string[];
      transportPreference: "acp" | "official-cli";
      cliFallback: boolean;
    }> | null,
  ) => {
    setPlatform((curr) => {
      if (!curr) return curr;
      const overrides = { ...(curr.acp.overrides ?? {}) };
      if (patch === null) {
        delete overrides[runtimeId];
      } else {
        overrides[runtimeId] = { ...(overrides[runtimeId] ?? {}), ...patch };
      }
      return { ...curr, acp: { ...curr.acp, overrides } };
    });
  };

  const handleResetForemanSessions = async () => {
    setSavingPlatform(true);
    setPlatformMessage("");
    try {
      const res = await resetForemanSessions();
      setPlatformMessage(`已重置 ${res.cleared} 个本机厂长持久化会话游标`);
    } catch (error) {
      setPlatformMessage(error instanceof Error ? error.message : "重置会话游标失败");
    } finally {
      setSavingPlatform(false);
    }
  };

  const handleSaveConstitution = async () => {
    setSavingConstitution(true);
    setConstitutionMessage("");
    try {
      const res = await saveConstitutionDraft({
        natural_text: constitutionDraft.naturalText,
        variables: constitutionDraft.variables,
        references: constitutionDraft.references,
      });
      setConstitutionDraft(res.draft);
      if (res.updatedAt) setConstitutionLastEdited(res.updatedAt);
      setConstitutionMessage(res.draft.status === "pending_review" ? "自然语言草案已保存，等待 Foreman 编译和校验。" : "自然语言宪法草案已保存并完成校验。");
      await onRuntimeReady();
    } catch (error) {
      setConstitutionMessage(error instanceof Error ? error.message : "自然语言宪法草案保存失败");
    } finally {
      setSavingConstitution(false);
    }
  };

  const foremanProfile = bootstrap.foreman.profile;
  const operatorProfiles = (bootstrap.harness_profiles ?? []).filter((item) => item.role === "operator");
  const sharedDefaults = [
    ["厂长思考强度", foremanProfile?.thinking_effort ?? "max"],
    ["厂长上下文窗口", foremanProfile?.context ?? 500000],
    ...(operatorProfiles.length
      ? operatorProfiles.flatMap((profile) => [
          [`Operator ${profile.runtime} 思考强度`, profile.thinking_effort ?? "medium"],
          [`Operator ${profile.runtime} 上下文窗口`, profile.context ?? 256000],
        ])
      : [
          ["Operator 思考强度", "medium"],
          ["Operator 上下文窗口", 256000],
        ]),
    ["可信容器镜像", foremanProfile?.image || "平台默认镜像"],
    ["网络权限", foremanProfile?.network || "bridge"],
    ["会话方式", foremanProfile?.mode === "resident" ? "常驻值守" : "单轮会话"],
    ["厂长会话超时", "无限制，由人工取消或服务关闭"],
    ["单次预算", `$${foremanProfile?.session_budget_usd ?? 1}`],
    ["每日预算", `$${foremanProfile?.daily_budget_usd ?? 10}`],
    ["失败重试次数", foremanProfile?.max_attempts ?? 2],
    ["重试间隔", `${foremanProfile?.backoff_s ?? 60} 秒`],
  ];
  const storage = dependencies.storage;

  return (
    <section className="page settings-page">
      <div className="page-heading">
        <div>
          <span className="eyebrow">项目依赖与系统底座</span>
          <div className="inline-reference-title page-reference-title">
            <AskForemanButton
              compact
              label="让厂长诊断或修改设置"
              reference={{
                kind: "setting",
                id: "platform:settings",
                label: "平台底层设置",
                summary: `Runtime=${runtimeLabel}(${runtime.state}), Foreman=${bootstrap.foreman.configured ? "已配置" : "未配置"}`,
              }}
              onAsk={onAskForeman}
            />
            <h1>设置</h1>
          </div>
          <p>先查看核心就绪状态，再按需调整 Harness、ACP、容器沙箱、出网和宪法编译设置。修改会即时生效。</p>
        </div>
        <div className="compose-actions" />
      </div>

      {platformMessage && (
        <div className="context-note" role="status">
          {platformMessage}
        </div>
      )}

      {/* L0 Summary Cards */}
      <div className="dependency-grid">
        <section className="panel dependency-card">
          <div className="panel-head">
            <div>
              <span className="eyebrow">容器运行时</span>
              <div className="inline-reference-title">
                <AskForemanButton
                  compact
                  title="引用容器运行时配置"
                  reference={{ kind: "setting", id: "platform:runtime", label: `${runtimeLabel} 容器运行时`, summary: runtime.message || statusLabel(runtime.state) }}
                  onAsk={onAskForeman}
                />
                <h2>{runtimeLabel}</h2>
              </div>
            </div>
            <div className="compose-actions">
              <DependencyState item={runtime} />
            </div>
          </div>
          <div className="context-line">
            <span>状态</span>
            <strong>{runtime.message || "待检查"}</strong>
          </div>
          <div className="context-line">
            <span>版本</span>
            <strong className="mono">{runtime.version ?? "—"}</strong>
          </div>
          {platform && (
            <label className="config-field runtime-choice-field">
              <span title="切换后会重新探测并让后续任务使用所选运行时。">当前容器引擎</span>
              <select
                value={platform.runtime.provider}
                onChange={(e) => setPlatform((curr) => curr ? { ...curr, runtime: { ...curr.runtime, provider: e.target.value as "podman" | "kiri" } } : curr)}
              >
                <option value="podman">Podman</option>
                <option value="kiri">Kiri</option>
              </select>
              <small className="field-hint">切换后点击下方保存，状态和实际启动路径会一起更新。</small>
            </label>
          )}
          <button className="secondary-button" onClick={() => void startRuntime()} disabled={checkingRuntime}>
            {checkingRuntime ? "检查中…" : `尝试启动 ${runtimeLabel}`}
          </button>
          {runtimeMessage && <div className="context-note">{runtimeMessage}</div>}
        </section>

        <section className="panel dependency-card">
          <div className="panel-head">
            <div>
              <span className="eyebrow">Agent Harness</span>
              <div className="inline-reference-title">
                <AskForemanButton
                  compact
                  title="引用全部 Harness 状态"
                  reference={{ kind: "harness", id: "harness:catalog", label: "Agent Harness 状态", summary: `${harnessStatuses.length} 个 Harness` }}
                  onAsk={onAskForeman}
                />
                <h2>Harness</h2>
              </div>
            </div>
            <div className="compose-actions">
              <span className="count-badge">{harnessStatuses.length} 个</span>
              <button type="button" className="text-button" onClick={() => void handleProbeHarnesses()}>检测 ACP</button>
            </div>
          </div>
          {harnessStatuses.length ? (
            <div className="dependency-list">
              {harnessStatuses.map((item) => (
                <div className="dependency-row" key={item.id}>
                  <span>
                    <strong>{item.name}</strong>
                    <small>
                      {item.effective_transport === "acp" ? "当前生效 · ACP" : item.effective_transport === "official-cli" ? "当前生效 · 官方 CLI" : "未找到可用传输"}
                      {item.acp?.executable ? ` · ${item.acp.executable}` : ""}
                      {item.acp?.reason ? ` · ${item.acp.reason}` : ""}
                    </small>
                  </span>
                  <div className="compose-actions">
                    <DependencyState item={{ ...item, state: item.state ?? (item.available ? "available" : "unavailable") }} />
                    {item.id && (
                      <>
                        <button
                          type="button"
                          className="text-button"
                          disabled={installingAdapter === item.id}
                          onClick={() => void handleInstallAdapter(item.id!)}
                        >
                          {installingAdapter === item.id ? "安装中…" : item.state === "available" ? "重装 ACP" : "装 ACP"}
                        </button>
                        {item.host_available && (
                          <>
                            <button type="button" className="text-button" onClick={() => void handleUseLocalHarness("foreman", item.id!)}>厂长使用本机</button>
                            <button type="button" className="text-button" onClick={() => void handleUseLocalHarness("operator", item.id!)}>Operator 使用本机</button>
                          </>
                        )}
                      </>
                    )}
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="empty-state">Registry 中没有发现 agent harness。</div>
          )}
          {localHarnessMessage && <div className="context-note" role="status">{localHarnessMessage}</div>}
        </section>

        {storage && (
          <section className="panel dependency-card">
            <div className="panel-head">
              <div>
                <span className="eyebrow">存储与密钥</span>
              <div className="inline-reference-title">
                <AskForemanButton
                  compact
                  title="引用存储与密钥状态"
                  reference={{ kind: "setting", id: "platform:storage", label: "存储与密钥", summary: `模式 ${storage.mode || "local"}` }}
                  onAsk={onAskForeman}
                />
                <h2>存储与密钥</h2>
              </div>
              </div>
              <div className="compose-actions">
                <span className="count-badge">{storage.mode || "local"}</span>
              </div>
            </div>
            <div className="dependency-list">
              <StorageState label="状态库" item={storage.state} />
              <StorageState label="对象存储" item={storage.blob} />
              <StorageState label="密钥" item={storage.secret} />
              <StorageState label="KMS" item={storage.kms} />
            </div>
          </section>
        )}
      </div>

      {/* Layer 1: Official Harness & Direct Vault Credential Binding */}
      <section className="panel shared-settings-card">
        <div className="panel-head">
          <div>
            <span className="eyebrow">Harness 与 Vault 凭据</span>
            <div className="inline-reference-title">
              <AskForemanButton
                compact
                title="引用 Harness 与 Vault 运行参数"
                reference={{ kind: "setting", id: "platform:harness-vault", label: "Harness 与 Vault 运行参数", summary: "厂长、Operator 和 Vault 凭据绑定" }}
                onAsk={onAskForeman}
              />
              <h2>运行参数</h2>
            </div>
          </div>
          <div className="compose-actions">
            <span className="count-badge">
              厂长 {bootstrap.foreman.configured ? "已配置" : "待配置"} · Operator {operatorProfiles.length} 个
            </span>
            <button className="secondary-button" onClick={onConfigureForeman}>
              编辑厂长参数
            </button>
            <button className="secondary-button" onClick={() => onConfigureOperator(operatorProfiles[0]?.runtime)}>
              配置 Operator Harness
            </button>
          </div>
        </div>
        <p className="settings-help">
          厂长与 Operator 共用超时、预算和重试策略，思考强度与上下文窗口按 Harness 分别保存。你也可以在下方直接向本地 Vault 写入官方 Harness 的 API Key。
        </p>
        <div className="shared-settings-grid">
          {sharedDefaults.map(([label, value]) => (
            <div className="shared-setting" key={label}>
              <span>{label}</span>
              <strong>{String(value)}</strong>
            </div>
          ))}
        </div>

        <details className="detail-collapse" open={initialSection === "harness"}>
          <summary>底层直配：向 Vault 保险箱写入或轮换官方 Harness API Key（免环境变量重启）</summary>
          <form className="floor-form" onSubmit={handleSaveCredential} autoComplete="off">
            <div className="config-grid">
              <label className="config-field">
                <span>目标角色</span>
                <select value={credRole} onChange={(e) => setCredRole(e.target.value as "foreman" | "operator")}>
                  <option value="foreman">厂长 (Foreman)</option>
                  <option value="operator">操作工 (Operator)</option>
                </select>
              </label>
              <label className="config-field">
                <span>官方 Harness</span>
                <select value={credRuntime} onChange={(e) => setCredRuntime(e.target.value)}>
                  {bootstrap.harnesses.map((h) => (
                    <option key={h.id} value={h.id}>
                      {h.name} ({h.id})
                    </option>
                  ))}
                </select>
              </label>
              <label className="config-field">
                <span>默认模型</span>
                <input value={credModel} onChange={(e) => setCredModel(e.target.value)} placeholder="例如 claude-sonnet-4-5 / deepseek-chat" />
              </label>
              <label className="config-field">
                <span>自定义 Base URL（可选）</span>
                <input
                  name="harness-base-url"
                  autoComplete="off"
                  data-form-type="other"
                  data-lpignore="true"
                  data-1p-ignore="true"
                  value={credBaseUrl}
                  onChange={(e) => setCredBaseUrl(e.target.value)}
                  placeholder="留空使用官方默认地址"
                />
              </label>
            </div>
            <label className="config-field">
              <span>API Key 明文（仅单向加密写入本地 Vault）</span>
              <div className="password-input-row">
                <input
                  type="password"
                  name="harness-api-key"
                  value={credValue}
                  autoComplete="new-password"
                  data-form-type="other"
                  data-lpignore="true"
                  data-1p-ignore="true"
                  data-bwignore="true"
                  placeholder="输入对应官方 Harness 的 API Key…"
                  onChange={(e) => setCredValue(e.target.value)}
                />
                <button type="submit" className="primary-button" disabled={!credValue.trim() || savingCred}>
                  {savingCred ? "加密写入中…" : "写入保险箱并绑定"}
                </button>
              </div>
            </label>
          </form>
          {credMessage && <div className="context-note">{credMessage}</div>}
        </details>
      </section>

      {/* Layer 2 & Layer 3: ACP Protocol Floor & Container Sandbox / Egress Floor */}
      {platform && (
        <section className="panel shared-settings-card">
          <div className="panel-head">
            <div>
              <span className="eyebrow">ACP、容器引擎与沙箱出网</span>
              <div className="inline-reference-title">
                <AskForemanButton
                  compact
                  reference={{
                    kind: "setting",
                    id: "platform:acp-sandbox",
                    label: "ACP 与沙箱底层配置",
                    summary: `容器引擎=${platform.runtime.provider}，出网白名单=${platform.sandbox.egressAllowedHosts.join(",")}`,
                  }}
                  onAsk={onAskForeman}
                />
                <h2>ACP 协议、容器引擎与沙箱出网底层</h2>
              </div>
            </div>
          </div>
          <p className="settings-help">
            当宿主工具、容器套接字或出网代理导致流程阻塞时，可以在这里切换 Podman/Kiri、调整镜像源和补充出网白名单。
          </p>

          <details className="detail-collapse" open={initialSection === "runtime"}>
            <summary>容器运行时与沙箱出网白名单（Podman / Kiri / Egress Relay）</summary>
            <div className="config-grid">
              <label className="config-field">
                <span title="选择承载沙箱的容器引擎">容器引擎</span>
                <select
                  value={platform.runtime.provider}
                  onChange={(e) =>
                    setPlatform((curr) => (curr ? { ...curr, runtime: { ...curr.runtime, provider: e.target.value as "podman" | "kiri" } } : curr))
                  }
                >
                  <option value="podman">Podman (Rootless)</option>
                  <option value="kiri">Kiri (Headless / WSL)</option>
                </select>
              </label>
              <label className="config-field">
                <span>Podman 可执行文件路径覆盖</span>
                <input
                  value={platform.runtime.podmanExecutable ?? ""}
                  placeholder="默认从 PATH 解析 podman"
                  onChange={(e) =>
                    setPlatform((curr) => (curr ? { ...curr, runtime: { ...curr.runtime, podmanExecutable: e.target.value } } : curr))
                  }
                />
              </label>
              <label className="config-field">
                <span>Kiri Unix Socket 路径覆盖</span>
                <input
                  value={platform.runtime.kiriSocket ?? ""}
                  placeholder="/run/kiri/docker.sock"
                  onChange={(e) =>
                    setPlatform((curr) => (curr ? { ...curr, runtime: { ...curr.runtime, kiriSocket: e.target.value } } : curr))
                  }
                />
              </label>
              <label className="config-field">
                <span>DockerHub 镜像源加速地址</span>
                <input
                  value={platform.runtime.dockerhubMirror ?? ""}
                  placeholder="https://mirror.example.com"
                  onChange={(e) =>
                    setPlatform((curr) => (curr ? { ...curr, runtime: { ...curr.runtime, dockerhubMirror: e.target.value } } : curr))
                  }
                />
              </label>
            </div>
            <div className="config-grid">
              <label className="config-field">
                <span>Egress 隔离代理镜像（固定 sha256 digest）</span>
                <input
                  value={platform.sandbox.egressRelayImage ?? ""}
                  placeholder="registry.example/egress-relay@sha256:..."
                  onChange={(e) =>
                    setPlatform((curr) => (curr ? { ...curr, sandbox: { ...curr.sandbox, egressRelayImage: e.target.value } } : curr))
                  }
                />
              </label>
              <label className="config-field">
                <span>出网域名白名单（逗号分隔）</span>
                <input
                  value={egressHostsText}
                  placeholder="api.anthropic.com, api.openai.com, api.deepseek.com"
                  onChange={(e) => setEgressHostsText(e.target.value)}
                />
              </label>
              <label className="config-field">
                <span>容器 PIDs 上限</span>
                <input
                  type="number"
                  min={32}
                  max={65536}
                  value={platform.sandbox.pidsLimit}
                  onChange={(e) =>
                    setPlatform((curr) => (curr ? { ...curr, sandbox: { ...curr.sandbox, pidsLimit: Number(e.target.value) } } : curr))
                  }
                />
              </label>
              <label className="config-field">
                <span>厂长未配置宽限期（秒，0 为立即弹卡）</span>
                <input
                  type="number"
                  min={0}
                  max={86400}
                  value={platform.sandbox.foremanUnavailableGraceSeconds}
                  onChange={(e) =>
                    setPlatform((curr) =>
                      curr ? { ...curr, sandbox: { ...curr.sandbox, foremanUnavailableGraceSeconds: Number(e.target.value) } } : curr,
                    )
                  }
                />
              </label>
            </div>
            <div className="passive-card-actions">
              <button
                type="button"
                className="primary-button"
                disabled={savingPlatform}
                onClick={() =>
                  void handleSavePlatform({
                    runtime: platform.runtime,
                    sandbox: {
                      ...platform.sandbox,
                      egressAllowedHosts: egressHostsText
                        .split(",")
                        .map((s) => s.trim())
                        .filter(Boolean),
                    },
                  })
                }
              >
                {savingPlatform ? "保存中…" : "热更新容器与沙箱配置"}
              </button>
            </div>
          </details>

          <details className="detail-collapse" open={initialSection === "acp"}>
            <summary>ACP 传输协议、NPM 适配器镜像源与各 Harness 可执行文件覆盖</summary>
            <div className="config-grid">
              <label className="config-field">
                <span title="安装 ACP 适配器时使用的软件包镜像源">ACP 适配器软件包源</span>
                <input
                  value={platform.acp.npmRegistry ?? ""}
                  placeholder="https://registry.npmmirror.com 或 https://registry.npmjs.org"
                  onChange={(e) =>
                    setPlatform((curr) => (curr ? { ...curr, acp: { ...curr.acp, npmRegistry: e.target.value } } : curr))
                  }
                />
              </label>
              <label className="config-field">
                <span>ACP 握手启动超时（毫秒）</span>
                <input
                  type="number"
                  min={1000}
                  max={600000}
                  value={platform.acp.startTimeoutMs}
                  onChange={(e) =>
                    setPlatform((curr) => (curr ? { ...curr, acp: { ...curr.acp, startTimeoutMs: Number(e.target.value) } } : curr))
                  }
                />
              </label>
            </div>
            <div className="integration-list">
              {bootstrap.harnesses.map((h) => {
                const ov = platform.acp.overrides?.[h.id] ?? {};
                return (
                  <div className="integration-card" key={h.id}>
                    <div className="runtime-row">
                      <strong>
                        {h.name} <span className="mono">({h.id})</span>
                      </strong>
                      <button
                        type="button"
                        className="text-button"
                        onClick={() => handleUpdateHarnessOverride(h.id, null)}
                      >
                        恢复官方默认
                      </button>
                    </div>
                    <div className="config-grid">
                      <label className="config-field">
                        <span>CLI 可执行文件路径覆盖</span>
                        <input
                          value={ov.executable ?? ""}
                          placeholder={`默认发现 ${h.id}`}
                          onChange={(e) => handleUpdateHarnessOverride(h.id, { executable: e.target.value })}
                        />
                      </label>
                      <label className="config-field">
                        <span>ACP 适配器可执行文件路径覆盖</span>
                        <input
                          value={ov.acpExecutable ?? ""}
                          placeholder="默认使用官方 ACP 入口"
                          onChange={(e) => handleUpdateHarnessOverride(h.id, { acpExecutable: e.target.value })}
                        />
                      </label>
                      <label className="config-field">
                        <span>首选传输协议</span>
                        <select
                          value={ov.transportPreference ?? "acp"}
                          onChange={(e) =>
                            handleUpdateHarnessOverride(h.id, {
                              transportPreference: e.target.value as "acp" | "official-cli",
                            })
                          }
                        >
                          <option value="acp">优先官方 ACP (JSON-RPC)</option>
                          <option value="official-cli">强制使用官方 CLI</option>
                        </select>
                      </label>
                      <label className="config-field">
                        <span>ACP 失败允许退化到 CLI</span>
                        <select
                          value={ov.cliFallback === false ? "false" : "true"}
                          onChange={(e) =>
                            handleUpdateHarnessOverride(h.id, {
                              cliFallback: e.target.value === "true",
                            })
                          }
                        >
                          <option value="true">允许启动阶段退化 (Fallback)</option>
                          <option value="false">禁止退化（严格 ACP）</option>
                        </select>
                      </label>
                    </div>
                  </div>
                );
              })}
            </div>
            <div className="passive-card-actions">
              <button
                type="button"
                className="primary-button"
                disabled={savingPlatform}
                onClick={() => void handleSavePlatform({ acp: platform.acp })}
              >
                {savingPlatform ? "保存中…" : "保存 ACP 协议配置"}
              </button>
              <button type="button" className="secondary-button" disabled={savingPlatform} onClick={() => void handleResetForemanSessions()}>
                重置本机厂长会话恢复游标
              </button>
            </div>
          </details>
        </section>
      )}

      {/* Natural-language constitution editor */}
      <section className="panel shared-settings-card">
        <div className="panel-head">
          <div>
            <span className="eyebrow">工厂边界</span>
              <div className="inline-reference-title">
                <AskForemanButton
                  compact
                  label="@让厂长起草宪法修改"
                  reference={{
                    kind: "constitution",
                    id: "constitution:boundary",
                    label: "工厂宪法自然语言草案",
                    summary: "让 Foreman 根据当前描述和引用提出可验证的边界变更",
                  }}
                  onAsk={onAskForeman}
                />
                <h2>宪法自然语言</h2>
              </div>
          </div>
          <div className="compose-actions">
            <span className={`status-badge ${statusTone(constitutionDraft.status)}`} title="当前边界状态">
              {constitutionDraft.status === "default" ? "默认边界" : constitutionDraft.status === "applied" ? "已生效" : constitutionDraft.status === "pending_review" ? "等待校验" : constitutionDraft.status === "valid" ? "已校验" : "草案"}
            </span>
          </div>
        </div>
        <p className="settings-help">
          用自然语言描述工厂必须遵守的边界、审批要求和资源上限。系统会自动校验边界，Foreman 会在需要时提交人工确认。
        </p>

        {constitutionLimits.length > 0 && (
          <div className="shared-settings-grid">
            {constitutionLimits.map((lim) => (
              <div className="shared-setting" key={lim.name}>
                <span>{humanConstitutionLimitName(lim.name)}</span>
                <strong>{humanConstitutionLimitValue(lim.name, lim.value)}</strong>
              </div>
            ))}
          </div>
        )}

        <details className="detail-collapse" open={initialSection === "constitution"}>
          <summary>编辑自然语言草案</summary>
          <label className="config-field">
            <span>边界描述</span>
            <textarea
              rows={8}
              value={constitutionDraft.naturalText}
              onChange={(e) => setConstitutionDraft((current) => ({ ...current, naturalText: e.target.value, status: "draft" }))}
            />
          </label>
          <div className="parameter-chip-list" aria-label="宪法参数">
            {constitutionDraft.variables.map((variable, index) => (
              <label className="parameter-chip" key={`${variable.name}-${index}`} title="点击修改自然语言中的结构化参数">
                <span>{variable.label ?? variable.name}</span>
                <input
                  value={String(variable.value ?? "")}
                  onChange={(e) => setConstitutionDraft((current) => ({
                    ...current,
                    variables: current.variables.map((item, itemIndex) => itemIndex === index ? { ...item, value: e.target.value } : item),
                    status: "draft",
                  }))}
                />
              </label>
            ))}
          </div>
          <div className="passive-card-actions">
            <button
              type="button"
              className="primary-button"
              disabled={savingConstitution || !constitutionDraft.naturalText.trim()}
              onClick={() => void handleSaveConstitution()}
            >
              {savingConstitution ? "保存并交给 Foreman…" : "保存并交给 Foreman 校验"}
            </button>
          </div>
          {constitutionMessage && (
            <div className="context-note" role="status">
              {constitutionMessage}
            </div>
          )}
        </details>

        <details className="detail-collapse">
          <summary>查看边界状态</summary>
          <div className="context-line"><span>当前状态</span><strong>{constitutionDraft.status === "default" ? "默认边界" : constitutionDraft.status === "applied" ? "已生效" : constitutionDraft.status === "pending_review" ? "等待校验" : constitutionDraft.status === "valid" ? "已校验" : "草案"}</strong></div>
          <div className="context-line"><span>最后编辑</span><strong>{humanDateTime(constitutionLastEdited)}</strong></div>
          <div className="context-note">系统会自动完成底层规则校验。这里展示面向业务的状态与时间。</div>
        </details>
      </section>
    </section>
  );
}
