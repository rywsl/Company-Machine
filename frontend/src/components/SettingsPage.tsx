import { useEffect, useState, type ReactElement } from "react";
import {
  ensureRuntime,
  evaluateMrl,
  getConstitutionSource,
  getHarnesses,
  getPlatformSettings,
  installHarnessAdapter,
  proposeConstitutionSource,
  resetForemanSessions,
  saveConstitutionSource,
  setHarnessCredential,
  updatePlatformSettings,
} from "../api";
import type {
  Bootstrap,
  ConstitutionValidationResult,
  ContextReference,
  DependencyStatus,
  MrlEvaluationResult,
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
  onAskForeman,
}: {
  bootstrap: Bootstrap;
  initialSection?: string;
  onRuntimeReady: () => Promise<void>;
  onConfigureForeman: () => void;
  onConfigureOperator: (runtime?: string) => void;
  onAskForeman: (ref: ContextReference) => void;
}): ReactElement {
  const dependencies = bootstrap.dependencies ?? { harnesses: [], podman: { state: "unknown", message: "尚未读取" } };
  const [harnessStatuses, setHarnessStatuses] = useState(dependencies.harnesses);
  const runtime =
    [dependencies.kiri, dependencies.podman, dependencies.docker].find((item) => item && item.state !== "inactive") ?? {
      state: "unknown",
      message: "尚未读取",
    };
  const runtimeLabel = runtime.provider === "kiri" ? "Kiri" : "Podman";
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

  useEffect(() => {
    setHarnessStatuses(dependencies.harnesses);
  }, [bootstrap.dependencies]);

  // Constitution & MRL floor state
  const [constitutionSource, setConstitutionSource] = useState(bootstrap.constitution.source ?? "");
  const [constitutionDigest, setConstitutionDigest] = useState(bootstrap.constitution.digest ?? "");
  const [constitutionLimits, setConstitutionLimits] = useState(bootstrap.constitution.limits ?? []);
  const [constitutionValidation, setConstitutionValidation] = useState<ConstitutionValidationResult | null>(null);
  const [savingConstitution, setSavingConstitution] = useState(false);
  const [constitutionMessage, setConstitutionMessage] = useState("");

  // MRL Playground state
  const [mrlMode, setMrlMode] = useState<"eval" | "template" | "rules">("eval");
  const [mrlExpr, setMrlExpr] = useState('budget_usd <= 20.0 && role == "operator"');
  const [mrlEnvJson, setMrlEnvJson] = useState('{"budget_usd": 12.5, "role": "operator"}');
  const [mrlResult, setMrlResult] = useState<MrlEvaluationResult | null>(null);
  const [runningMrl, setRunningMrl] = useState(false);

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
        if (res.source) setConstitutionSource(res.source);
        if (res.digest) setConstitutionDigest(res.digest);
        if (res.limits) setConstitutionLimits(res.limits);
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

  const handleValidateConstitution = async () => {
    setConstitutionMessage("");
    try {
      const res = await evaluateMrl({ mode: "rules", source: constitutionSource });
      setConstitutionValidation({
        ok: res.ok,
        digest: res.digest ?? "",
        relations: res.relations ?? 0,
        rules: res.rules ?? 0,
        limits: res.limits ?? [],
        warnings: res.warnings ?? [],
        diagnostics: res.diagnostics ?? [],
      });
      setConstitutionMessage(res.ok ? `MRL 静态校验通过（${res.rules ?? 0} 条规则，${res.relations ?? 0} 个关系）` : "发现 MRL 静态检查错误，请修正后再保存");
    } catch (error) {
      setConstitutionMessage(error instanceof Error ? error.message : "MRL 校验请求失败");
    }
  };

  const handleSaveConstitution = async () => {
    setSavingConstitution(true);
    setConstitutionMessage("");
    try {
      const res = await saveConstitutionSource(constitutionSource);
      setConstitutionDigest(res.digest ?? "");
      setConstitutionLimits(res.limits ?? []);
      setConstitutionValidation(res.validation);
      setConstitutionMessage("宪法 MRL 已通过内核静态检查并立即落盘生效！");
      await onRuntimeReady();
    } catch (error) {
      setConstitutionMessage(error instanceof Error ? error.message : "宪法 MRL 保存失败（请确认语法与内核关系合法）");
    } finally {
      setSavingConstitution(false);
    }
  };

  const handleProposeConstitutionCard = async () => {
    setSavingConstitution(true);
    setConstitutionMessage("");
    try {
      await proposeConstitutionSource(constitutionSource, "设置页提交宪法 MRL 修订签批卡");
      setConstitutionMessage("已生成宪法修订被动签批卡并推送到待办收件箱。");
      await onRuntimeReady();
    } catch (error) {
      setConstitutionMessage(error instanceof Error ? error.message : "草案未通过 MRL 静态检查");
    } finally {
      setSavingConstitution(false);
    }
  };

  const handleRunMrlPlayground = async (event: React.FormEvent) => {
    event.preventDefault();
    setRunningMrl(true);
    try {
      let envObj: Record<string, unknown> = {};
      if (mrlMode !== "rules" && mrlEnvJson.trim()) {
        envObj = JSON.parse(mrlEnvJson) as Record<string, unknown>;
      }
      const res = await evaluateMrl({ mode: mrlMode, source: mrlExpr, env: envObj });
      setMrlResult(res);
    } catch (error) {
      setMrlResult({
        ok: false,
        error: { code: "CLIENT-JSON-ERROR", message: error instanceof Error ? error.message : "输入环境变量须为合法 JSON" },
      });
    } finally {
      setRunningMrl(false);
    }
  };

  const foremanProfile = bootstrap.foreman.profile;
  const operatorProfiles = (bootstrap.harness_profiles ?? []).filter((item) => item.role === "operator");
  const sharedDefaults = [
    ["Foreman thinking effort", foremanProfile?.thinking_effort ?? "max"],
    ["Foreman context", foremanProfile?.context ?? 500000],
    ...(operatorProfiles.length
      ? operatorProfiles.flatMap((profile) => [
          [`Operator ${profile.runtime} thinking effort`, profile.thinking_effort ?? "medium"],
          [`Operator ${profile.runtime} context`, profile.context ?? 256000],
        ])
      : [
          ["Operator thinking effort", "medium"],
          ["Operator context", 256000],
        ]),
    ["Harness image", foremanProfile?.image || "本机官方 Harness"],
    ["Network", foremanProfile?.network || "bridge"],
    ["Mode", foremanProfile?.mode || "session"],
    ["Max turns", foremanProfile?.max_turns ?? 20],
    ["Timeout seconds", foremanProfile?.session_timeout_s ?? 600],
    ["Session budget", foremanProfile?.session_budget_usd ?? 1],
    ["Daily budget", foremanProfile?.daily_budget_usd ?? 10],
    ["Max attempts", foremanProfile?.max_attempts ?? 2],
    ["Backoff seconds", foremanProfile?.backoff_s ?? 60],
  ];
  const storage = dependencies.storage;

  return (
    <section className="page settings-page">
      <div className="page-heading">
        <div>
          <span className="eyebrow">PROJECT DEPENDENCIES & SYSTEM FLOOR</span>
          <h1>设置</h1>
          <p>默认只展示核心就绪状态。展开各层可直达官方 Harness、ACP 协议、容器沙箱与 MRL 宪法最底层，修改后免重启即时生效。</p>
        </div>
        <div className="compose-actions">
          <AskForemanButton
            label="@让厂长诊断或修改设置"
            reference={{
              kind: "setting",
              id: "platform:settings",
              label: "平台底层设置",
              summary: `Runtime=${runtimeLabel}(${runtime.state}), Foreman=${bootstrap.foreman.configured ? "已配置" : "未配置"}`,
            }}
            onAsk={onAskForeman}
          />
        </div>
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
              <span className="eyebrow">CONTAINER RUNTIME</span>
              <h2>{runtimeLabel}</h2>
            </div>
            <DependencyState item={runtime} />
          </div>
          <div className="context-line">
            <span>状态</span>
            <strong>{runtime.message || "待检查"}</strong>
          </div>
          <div className="context-line">
            <span>版本</span>
            <strong className="mono">{runtime.version ?? "—"}</strong>
          </div>
          <button className="secondary-button" onClick={() => void startRuntime()} disabled={checkingRuntime}>
            {checkingRuntime ? "检查中…" : `尝试启动 ${runtimeLabel}`}
          </button>
          {runtimeMessage && <div className="context-note">{runtimeMessage}</div>}
        </section>

        <section className="panel dependency-card">
          <div className="panel-head">
            <div>
              <span className="eyebrow">AGENT HARNESSES</span>
              <h2>Harness</h2>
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
                      <button
                        type="button"
                        className="text-button"
                        disabled={installingAdapter === item.id}
                        onClick={() => void handleInstallAdapter(item.id!)}
                      >
                        {installingAdapter === item.id ? "安装中…" : item.state === "available" ? "重装 ACP" : "装 ACP"}
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="empty-state">Registry 中没有发现 agent harness。</div>
          )}
        </section>

        {storage && (
          <section className="panel dependency-card">
            <div className="panel-head">
              <div>
                <span className="eyebrow">STORAGE PROVIDERS</span>
                <h2>存储与密钥</h2>
              </div>
              <span className="count-badge">{storage.mode || "local"}</span>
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
            <span className="eyebrow">LAYER 1 · HARNESS & VAULT CREDENTIALS</span>
            <h2>运行参数</h2>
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
          除 Thinking effort 和 Context 外，其余运行参数由厂长与 Operator 共用。你也可以在下方折叠区直接向本地 Vault 保险箱写入任意官方 Harness 的 API Key，无需配置环境变量。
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
          <form className="floor-form" onSubmit={handleSaveCredential}>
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
                <input value={credBaseUrl} onChange={(e) => setCredBaseUrl(e.target.value)} placeholder="留空使用官方默认地址" />
              </label>
            </div>
            <label className="config-field">
              <span>API Key 明文（仅单向加密写入本地 Vault）</span>
              <div className="password-input-row">
                <input
                  type="password"
                  value={credValue}
                  autoComplete="off"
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
              <span className="eyebrow">LAYER 2 & 3 · ACP TRANSPORT & SANDBOX EGRESS FLOOR</span>
              <h2>ACP 协议、容器引擎与沙箱出网底层</h2>
            </div>
            <AskForemanButton
              compact
              reference={{
                kind: "setting",
                id: "platform:acp-sandbox",
                label: "ACP 与沙箱底层配置",
                summary: `Provider=${platform.runtime.provider}, EgressHosts=${platform.sandbox.egressAllowedHosts.join(",")}`,
              }}
              onAsk={onAskForeman}
            />
          </div>
          <p className="settings-help">
            当宿主 PATH、容器套接字或出网代理拦截导致流程阻塞时，可在此直接覆盖可执行文件路径、切换 Podman/Kiri 或增补 Egress 白名单域名。
          </p>

          <details className="detail-collapse" open={initialSection === "runtime"}>
            <summary>容器运行时与沙箱出网白名单（Podman / Kiri / Egress Relay）</summary>
            <div className="config-grid">
              <label className="config-field">
                <span>容器引擎 Provider</span>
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
                <span>ACP 适配器 NPM Registry 镜像源</span>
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

      {/* Layer 4: Constitution & MRL Compiler Floor */}
      <section className="panel shared-settings-card">
        <div className="panel-head">
          <div>
            <span className="eyebrow">LAYER 4 · CONSTITUTION & MRL COMPILER FLOOR</span>
            <h2>宪法（Constitution）与 MRL 规则引擎</h2>
          </div>
          <div className="compose-actions">
            <span className="count-badge">{constitutionDigest ? constitutionDigest.slice(0, 19) : "内置参考宪法"}</span>
            <AskForemanButton
              compact
              label="@让厂长起草宪法修改"
              reference={{
                kind: "constitution",
                id: constitutionDigest || "constitution:invariants.mrl",
                label: "工厂宪法 invariants.mrl",
                summary: `当前规则数 ${bootstrap.constitution.rules ?? 0}，预算上限 ${constitutionLimits.map((l) => `${l.name}=${l.value}`).join(", ")}`,
              }}
              onAsk={onAskForeman}
            />
          </div>
        </div>
        <p className="settings-help">
          宪法是工厂最高 L0 边界（用 MRL 规则编写，只能收紧诊断，不能绕过内核）。你可以在此直接编辑并通过 MRL 静态检查后立即生效，也可以让厂长起草修改并弹出被动签批卡确认。
        </p>

        {constitutionLimits.length > 0 && (
          <div className="shared-settings-grid">
            {constitutionLimits.map((lim) => (
              <div className="shared-setting" key={lim.name}>
                <span>limit("{lim.name}")</span>
                <strong>{String(lim.value)}</strong>
              </div>
            ))}
          </div>
        )}

        <details className="detail-collapse" open={initialSection === "constitution"}>
          <summary>在线编辑生效宪法（constitution/invariants.mrl）与 MRL 静态检查</summary>
          <label className="config-field">
            <span>宪法 MRL 源码</span>
            <textarea
              className="mono mrl-editor-textarea"
              rows={12}
              value={constitutionSource}
              onChange={(e) => setConstitutionSource(e.target.value)}
            />
          </label>
          <div className="passive-card-actions">
            <button type="button" className="secondary-button" onClick={() => void handleValidateConstitution()}>
              MRL 静态校验
            </button>
            <button
              type="button"
              className="primary-button"
              disabled={savingConstitution || !constitutionSource.trim()}
              onClick={() => void handleSaveConstitution()}
            >
              {savingConstitution ? "校验并保存中…" : "直接保存并立即生效（管理员）"}
            </button>
            <button
              type="button"
              className="text-button"
              disabled={savingConstitution || !constitutionSource.trim()}
              onClick={() => void handleProposeConstitutionCard()}
            >
              生成被动签批卡
            </button>
          </div>
          {constitutionMessage && (
            <div className="context-note" role="status">
              {constitutionMessage}
            </div>
          )}
          {constitutionValidation && constitutionValidation.diagnostics.length > 0 && (
            <ul className="check-list">
              {constitutionValidation.diagnostics.map((diag, idx) => (
                <li key={`${diag.code}-${idx}`}>
                  <strong className="mono">{diag.code}</strong>
                  {diag.line ? ` (第 ${diag.line} 行)` : ""}: {diag.message}
                </li>
              ))}
            </ul>
          )}
        </details>

        <details className="detail-collapse" open={initialSection === "mrl"}>
          <summary>底层 MRL 表达式、模板与规则求值沙盘（MRL Runtime Playground）</summary>
          <form onSubmit={handleRunMrlPlayground}>
            <div className="config-grid">
              <label className="config-field">
                <span>求值模式</span>
                <select value={mrlMode} onChange={(e) => setMrlMode(e.target.value as "eval" | "template" | "rules")}>
                  <option value="eval">MRL 表达式求值 (eval)</option>
                  <option value="template">MRL 模板渲染 (template)</option>
                  <option value="rules">MRL 规则集静态检查 (check)</option>
                </select>
              </label>
              {mrlMode !== "rules" && (
                <label className="config-field">
                  <span>环境变量 JSON (--env)</span>
                  <input className="mono" value={mrlEnvJson} onChange={(e) => setMrlEnvJson(e.target.value)} />
                </label>
              )}
            </div>
            <label className="config-field">
              <span>MRL 源码 / 表达式</span>
              <textarea className="mono" rows={3} value={mrlExpr} onChange={(e) => setMrlExpr(e.target.value)} />
            </label>
            <div className="passive-card-actions">
              <button type="submit" className="secondary-button" disabled={runningMrl}>
                {runningMrl ? "求值中…" : "运行 MRL 求值"}
              </button>
            </div>
          </form>
          {mrlResult && (
            <pre className="mrl-code-preview">{JSON.stringify(mrlResult, null, 2)}</pre>
          )}
        </details>
      </section>
    </section>
  );
}
