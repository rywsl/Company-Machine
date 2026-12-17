import { thinkingLabel } from "../useThinkingOptions";
import { useEffect, useState, type ReactElement } from "react";
import {
  ensureRuntime,
  getConstitutionSource,
  getPlatformSettings,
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
import { HarnessMaintenance, useLocalHarnesses } from "./HarnessMaintenance";
import { BrowserSettings } from "./BrowserWorkbench";
import { MachineGatewaySettings } from "./MachineGatewaySettings";
import { ScheduledTasks } from "./ScheduledTasks";
import { WorkareaRecycleBin } from "./WorkareaRecycle";
import { t, type Locale } from "../i18n";

const STATUS_LABELS: Record<string, string> = {
  connected: "在线",
  online: "在线",
  available: "可用",
  configured: "已配置",
  needs_config: "待配置",
  offline: "离线",
  unavailable: "不可用",
  inactive: "未启用",
  unknown: "待观测",
};

type SettingsSection = "language" | "harness" | "runtime" | "patrol";

function SaveStatus({ message }: { message?: string }): ReactElement {
  return <small className="field-hint inline-save-status" role="status" title={message}>{message}</small>;
}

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
  const stationBudget = limits?.find((item) => item.name === "station_budget_usd")?.value;
  const lineBudget = limits?.find((item) => item.name === "line_budget_usd")?.value;
  return [
    "工厂遵守以下边界：",
    stationBudget === undefined ? "" : `单个工位预算不得超过 ${stationBudget} USD。`,
    lineBudget === undefined ? "" : `单条产线预算不得超过 ${lineBudget} USD。`,
    "只有 source 工位可以使用 ingress，只有 sink 工位可以使用 publish 出网，converter 的出网只能是 none 或 providers。",
    "每个 sink 必须定义幂等键和回执核验。违反这些边界时只追加诊断，不能削弱内核规则。",
  ].join("");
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
  scheduledTaskRevision,
  recycleRevision,
  onOpenRun,
  onRuntimeReady,
  onConfigureForeman,
  onConfigureOperator,
  onAskForeman,
  locale,
  onLocaleChange,
  showCatBackground,
  onShowCatBackgroundChange,
}: {
  bootstrap: Bootstrap;
  initialSection?: string;
  scheduledTaskRevision: number;
  recycleRevision: number;
  onOpenRun: (target: { systemId: string; runId: string; unitRunId: string }) => void;
  onRuntimeReady: () => Promise<void>;
  onConfigureForeman: () => void;
  onConfigureOperator: (runtime?: string) => void;
  onAskForeman: (ref: ContextReference) => void;
  locale: Locale;
  onLocaleChange: (locale: Locale) => void;
  showCatBackground: boolean;
  onShowCatBackgroundChange: (show: boolean) => void;
}): ReactElement {
  const dependencies = bootstrap.dependencies ?? { harnesses: [], podman: { state: "unknown", message: "尚未读取" } };
  const harnessStatuses = bootstrap.harnesses;
  const bootstrapPlatform = bootstrap.platform_settings;
  const [lastPlatform, setLastPlatform] = useState<PlatformSettings>();
  const platform = lastPlatform && (lastPlatform.updatedAt ?? "") >= (bootstrapPlatform?.updatedAt ?? "")
    ? lastPlatform
    : bootstrapPlatform;
  const [savingSection, setSavingSection] = useState<SettingsSection>();
  const [reviewHoursEdit, setReviewHoursEdit] = useState<string>();
  const patrolEnabled = platform?.autonomy.foremanPatrolEnabled !== false;
  const [saveMessages, setSaveMessages] = useState<Partial<Record<SettingsSection, string>>>({});
  const [runtimeEdits, setRuntimeEdits] = useState<Partial<PlatformSettings["runtime"]>>({});
  const [sandboxEdits, setSandboxEdits] = useState<Partial<PlatformSettings["sandbox"]>>({});
  const [egressHostsEdit, setEgressHostsEdit] = useState<string>();
  const [resettingSessions, setResettingSessions] = useState(false);
  const [resetMessage, setResetMessage] = useState("");
  const runtimeDraft = platform && { ...platform.runtime, ...runtimeEdits };
  const sandboxDraft = platform && { ...platform.sandbox, ...sandboxEdits };
  const egressHostsText = egressHostsEdit ?? platform?.sandbox.egressAllowedHosts.join(", ") ?? "";
  const enabledHarnesses = harnessStatuses.filter(item => platform?.acp.enabled[item.id] ?? item.enabled);
  const selectedProvider = platform?.runtime.provider;
  const local = selectedProvider === "local";
  const localHarnesses = useLocalHarnesses(harnessStatuses.filter(item =>
    local || (platform?.acp.scope?.[item.id] ?? item.execution_scope) === "local"
  ).map(item => item.id).join(","));
  const runtime = (local ? dependencies.local : selectedProvider === "kiri" ? dependencies.kiri : selectedProvider === "podman" ? dependencies.podman : undefined)
    ?? [dependencies.local, dependencies.kiri, dependencies.podman, dependencies.docker].find((item) => item && item.state !== "inactive")
    ?? { state: "unknown", message: "尚未读取" };
  const runtimeLabel = local ? "本机" : selectedProvider === "kiri" || runtime.provider === "kiri" ? "Kiri" : "Podman";
  const [checkingRuntime, setCheckingRuntime] = useState(false);
  const [runtimeMessage, setRuntimeMessage] = useState("");

  // Quick Vault API Key binding for Harnesses
  const [credRole, setCredRole] = useState<"foreman" | "operator">("foreman");
  const [credRuntime, setCredRuntime] = useState(bootstrap.harnesses.find(item => item.enabled)?.id ?? "");
  const [credModel, setCredModel] = useState(bootstrap.foreman.model ?? "");
  const [credBaseUrl, setCredBaseUrl] = useState(bootstrap.foreman.profile?.base_url ?? "");
  const [credValue, setCredValue] = useState("");
  const [savingCred, setSavingCred] = useState(false);
  const [credMessage, setCredMessage] = useState("");
  const selectedCredRuntime = enabledHarnesses.some(item => item.id === credRuntime) ? credRuntime : "";

  // Constitution natural-language draft state
  const [constitutionDraft, setConstitutionDraft] = useState<ConstitutionDraft>(bootstrap.constitution.draft ?? {
    naturalText: defaultConstitutionNaturalText(bootstrap.constitution.limits),
    variables: [],
    status: "default",
  });
  const [constitutionLimits, setConstitutionLimits] = useState(bootstrap.constitution.limits ?? []);
  const [constitutionLastEdited, setConstitutionLastEdited] = useState(constitutionEditedAt(bootstrap.constitution));
  const [constitutionSigned, setConstitutionSigned] = useState(bootstrap.constitution.recent_change?.kind === "constitution.updated");
  const constitutionStatus = constitutionDraft.status === "default" && constitutionSigned ? "applied" : constitutionDraft.status;
  const constitutionStatusLabel = constitutionStatus === "default" ? "默认边界" : constitutionStatus === "applied" ? "已生效"
    : constitutionStatus === "pending_review" ? "等待校验" : constitutionStatus === "valid" ? "已校验" : "草案";
  const [savingConstitution, setSavingConstitution] = useState(false);
  const [constitutionMessage, setConstitutionMessage] = useState("");

  const hasBootstrapPlatform = Boolean(bootstrapPlatform);
  useEffect(() => {
    if (hasBootstrapPlatform) return;
    const controller = new AbortController();
    void getPlatformSettings(controller.signal)
      .then((res) => {
        if (!controller.signal.aborted) setLastPlatform((current) => current ?? res);
      })
      .catch(() => {});
    return () => controller.abort();
  }, [hasBootstrapPlatform]);

  useEffect(() => {
    const controller = new AbortController();
    void getConstitutionSource(controller.signal)
      .then((res) => {
        if (controller.signal.aborted) return;
        const draft = res.draft;
        if (draft) {
          setConstitutionDraft((current) => current.status === "draft" ? current : draft);
        } else {
          setConstitutionDraft((current) => current.status === "default"
            ? { ...current, naturalText: defaultConstitutionNaturalText(res.limits) }
            : current);
        }
        if (res.limits) setConstitutionLimits(res.limits);
        setConstitutionLastEdited(constitutionEditedAt(res));
        setConstitutionSigned(Boolean(res.updatedAt));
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
      setRuntimeMessage(local ? "本机已就绪" : `${runtimeLabel} 已就绪`);
    } catch (error) {
      setRuntimeMessage(error instanceof Error ? error.message : `${runtimeLabel} 尚未就绪`);
    } finally {
      setCheckingRuntime(false);
    }
  };

  const handleSavePlatform = async (section: SettingsSection, patch: Record<string, unknown>, successNote: string) => {
    if (savingSection) return false;
    setSavingSection(section);
    setSaveMessages((current) => ({ ...current, [section]: "" }));
    try {
      const updated = await updatePlatformSettings(patch);
      setLastPlatform(updated);
      if (updated.uiLocale !== locale) onLocaleChange(updated.uiLocale);
      setSaveMessages((current) => ({ ...current, [section]: successNote }));
      return true;
    } catch (error) {
      setSaveMessages((current) => ({ ...current, [section]: error instanceof Error ? error.message : "底层配置保存失败" }));
      return false;
    } finally {
      setSavingSection(undefined);
    }
  };

  const handleSaveRuntimeSettings = async () => {
    const sandbox = egressHostsEdit === undefined ? sandboxEdits : {
      ...sandboxEdits,
      egressAllowedHosts: egressHostsEdit.split(",").map((host) => host.trim()).filter(Boolean),
    };
    if (!await handleSavePlatform("runtime", { runtime: runtimeEdits, sandbox }, "运行环境已保存")) return;
    setRuntimeEdits((current) => current === runtimeEdits ? {} : current);
    setSandboxEdits((current) => current === sandboxEdits ? {} : current);
    setEgressHostsEdit((current) => current === egressHostsEdit ? undefined : current);
    await onRuntimeReady();
  };

  const handleSaveCredential = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!selectedCredRuntime || !credValue.trim() || savingCred) return;
    setSavingCred(true);
    setCredMessage("");
    try {
      await setHarnessCredential({
        role: credRole,
        runtime: selectedCredRuntime,
        value: credValue.trim(),
        ...(credModel.trim() ? { model: credModel.trim() } : {}),
        ...(credBaseUrl.trim() ? { base_url: credBaseUrl.trim() } : {}),
      });
      setCredValue((current) => current === credValue ? "" : current);
      setCredMessage(`已将 ${selectedCredRuntime} (${credRole}) API Key 加密写入本地 Vault 保险箱并即时生效。`);
      await onRuntimeReady();
    } catch (error) {
      setCredMessage(error instanceof Error ? error.message : "保险箱凭据写入失败");
    } finally {
      setSavingCred(false);
    }
  };

  const handleResetForemanSessions = async () => {
    if (resettingSessions) return;
    setResettingSessions(true);
    setResetMessage("");
    try {
      await resetForemanSessions();
      setResetMessage(t(locale, "foremanFreshSessionSaved"));
    } catch (error) {
      setResetMessage(error instanceof Error ? error.message : t(locale, "foremanFreshSessionFailed"));
    } finally {
      setResettingSessions(false);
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
      setConstitutionDraft((current) => current === constitutionDraft ? res.draft : current);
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
    ["厂长效果", thinkingLabel(foremanProfile?.thinking_effort)],
    ["厂长上下文窗口", foremanProfile?.context ?? 500000],
    ...(operatorProfiles.length
      ? operatorProfiles.flatMap((profile) => [
          [`Operator ${profile.runtime} 效果`, thinkingLabel(profile.thinking_effort)],
          [`Operator ${profile.runtime} 上下文窗口`, profile.context ?? 256000],
        ])
      : [
          ["Operator 效果", "模型默认"],
          ["Operator 上下文窗口", 256000],
        ]),
    ["厂长运行位置", foremanProfile ? foremanProfile.execution_mode === "native_host" ? "本机" : "容器" : "未配置"],
    ["网络权限", local || foremanProfile?.execution_mode === "native_host" ? "本机网络" : foremanProfile?.network || "bridge"],
    ["会话方式", foremanProfile?.mode === "resident" ? "常驻值守" : "单轮会话"],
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
          <p>先查看核心就绪状态，再按需调整 Harness、容器沙箱、出网和宪法编译设置。修改会即时生效。</p>
        </div>
        <div className="compose-actions" />
      </div>
      <ScheduledTasks locale={locale} revision={scheduledTaskRevision} patrolEnabled={patrolEnabled} onOpenRun={onOpenRun}>
        <div className="patrol-schedule-settings">
          <div className="patrol-schedule-heading">
            <h3 id="foreman-patrol-heading">{t(locale, "scheduledPatrol")}</h3>
            <button type="button" role="switch" className="harness-switch" aria-labelledby="foreman-patrol-heading"
              aria-checked={patrolEnabled} disabled={!platform || Boolean(savingSection)} onClick={() => {
                void handleSavePlatform("patrol", { autonomy: { foremanPatrolEnabled: !patrolEnabled } },
                  t(locale, patrolEnabled ? "patrolDisabled" : "patrolEnabled"));
              }}>
              <i aria-hidden="true" />{t(locale, patrolEnabled ? "enabled" : "disabled")}
            </button>
          </div>
          {patrolEnabled && <form className="foreman-patrol-settings" onSubmit={async (event) => {
            event.preventDefault();
            if (reviewHoursEdit === undefined) return;
            const saved = await handleSavePlatform("patrol", { autonomy: { experienceReviewIntervalHours: Number(reviewHoursEdit) } },
              locale === "en-US" ? "Patrol interval saved" : "巡检间隔已保存");
            if (saved) setReviewHoursEdit(undefined);
          }}>
            <label className="config-field">
              <span>{t(locale, "patrolInterval")}</span>
              <input type="number" min={1} step={1} required disabled={Boolean(savingSection) || !platform}
                value={reviewHoursEdit ?? platform?.autonomy.experienceReviewIntervalHours ?? ""}
                onChange={(event) => setReviewHoursEdit(event.target.value)} />
            </label>
            <button type="submit" className="primary-button" disabled={Boolean(savingSection) || reviewHoursEdit === undefined}>
              {locale === "en-US" ? "Save" : "保存"}
            </button>
          </form>}
          <SaveStatus message={saveMessages.patrol} />
        </div>
      </ScheduledTasks>
      <section className="panel shared-settings-card"><BrowserSettings /></section>
      <MachineGatewaySettings locale={locale} expanded={initialSection === "machine-gateway"} />
      <section className="panel shared-settings-card">
        <div className="panel-head"><div><span className="eyebrow">Language</span><h2>{t(locale, "settings")}</h2></div></div>
        <div className="config-grid">
          <label className="config-field">
            <span>{t(locale, "language")}</span>
            <select value={platform?.uiLocale ?? locale} disabled={Boolean(savingSection)}
              onChange={(event) => void handleSavePlatform("language", { ui_locale: event.target.value }, "界面语言已保存")}>
              <option value="zh-CN">{t(locale, "chinese")}</option>
              <option value="en-US">{t(locale, "english")}</option>
            </select>
          </label>
          <label className="config-field">
            <span>{t(locale, "promptLanguage")}</span>
            <select value={platform?.promptLocale ?? "zh-CN"} disabled={Boolean(savingSection)}
              onChange={(event) => void handleSavePlatform("language", { prompt_locale: event.target.value }, "提示词语言已保存")}>
              <option value="zh-CN">{t(locale, "chinese")}</option>
              <option value="en-US">{t(locale, "english")}</option>
            </select>
          </label>
        </div>
        <SaveStatus message={saveMessages.language} />
      </section>

      <section className="panel shared-settings-card appearance-settings-card">
        <div className="panel-head"><div><h2>{t(locale, "appearance")}</h2></div></div>
        <div className="appearance-setting">
          <div><strong>{t(locale, "catBackground")}</strong><p>{t(locale, "catBackgroundHint")}</p></div>
          <button type="button" role="switch" className="harness-switch" aria-label={t(locale, "catBackground")} aria-checked={showCatBackground} onClick={() => onShowCatBackgroundChange(!showCatBackground)}>
            <i aria-hidden="true" />{t(locale, showCatBackground ? "enabled" : "disabled")}
          </button>
        </div>
      </section>


      {/* L0 Summary Cards */}
      <div className="dependency-grid">
        <section className="panel dependency-card">
          <div className="panel-head">
            <div>
              <span className="eyebrow">运行环境</span>
              <div className="inline-reference-title">
                <AskForemanButton
                  compact
                  title="引用运行环境配置"
                  reference={{ kind: "setting", id: "platform:runtime", label: `${runtimeLabel} 运行环境`, summary: runtime.message || statusLabel(runtime.state) }}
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
          {runtimeDraft && (
            <label className="config-field runtime-choice-field">
              <span>运行模式</span>
              <select
                value={runtimeDraft.provider}
                onChange={(event) => setRuntimeEdits({ ...runtimeEdits, provider: event.target.value as PlatformSettings["runtime"]["provider"] })}
              >
                <option value="local">本机</option>
                <option value="podman">容器 · Podman</option>
                <option value="kiri">容器 · Kiri</option>
              </select>
              {runtimeDraft.provider === "local" && <small className="field-hint">任务使用当前系统账号运行，请仅执行可信项目。</small>}
            </label>
          )}
          {runtimeDraft?.provider !== selectedProvider ? (
            <button type="button" className="primary-button" disabled={Boolean(savingSection)} onClick={() => void handleSaveRuntimeSettings()}>
              {savingSection === "runtime" ? "保存中…" : "保存运行模式"}
            </button>
          ) : (
            <button className="secondary-button" onClick={() => void startRuntime()} disabled={checkingRuntime}>
              {checkingRuntime ? "检查中…" : local ? "检查本机环境" : `尝试启动 ${runtimeLabel}`}
            </button>
          )}
          <SaveStatus message={saveMessages.runtime} />
          <SaveStatus message={runtimeMessage} />
        </section>

        <section className="panel dependency-card harness-card" aria-labelledby="harness-heading">
          <div className="panel-head">
            <div className="inline-reference-title">
              <AskForemanButton
                compact
                title="引用全部 Harness 状态"
                reference={{ kind: "harness", id: "harness:catalog", label: "Agent Harness 状态", summary: `${harnessStatuses.length} 个 Harness` }}
                onAsk={onAskForeman}
              />
              <h2 id="harness-heading">Harness</h2>
            </div>
            <span className="harness-count">
              已启用 {enabledHarnesses.length} / {harnessStatuses.length}
            </span>
          </div>
          {harnessStatuses.length ? (
            <table className="harness-table" aria-labelledby="harness-heading" aria-busy={savingSection === "harness"}>
              <colgroup><col /><col className="harness-location-col" /><col className="harness-state-col" /><col className="harness-maintenance-col" /></colgroup>
              <thead>
                <tr><th scope="col">名称</th><th scope="col">运行位置</th><th scope="col">状态</th><th scope="col">安装与升级</th></tr>
              </thead>
              <tbody>{harnessStatuses.map(item => {
                const enabled = platform?.acp.enabled[item.id] ?? item.enabled ?? false;
                const scope = platform?.acp.scope?.[item.id] ?? item.execution_scope ?? "container";
                return (
                  <tr key={item.id}>
                    <th scope="row">{item.name}</th>
                    <td>
                      <select aria-label={item.name + " 默认运行位置"} value={local ? "local" : scope} disabled={local || !platform || Boolean(savingSection)}
                        onChange={event => void handleSavePlatform("harness", { acp: { scope: { [item.id]: event.target.value } } }, "已保存默认运行位置")}>
                        <option value="container">容器</option>
                        <option value="local">本机</option>
                      </select>
                    </td>
                    <td>
                      <button type="button" role="switch" aria-checked={enabled} aria-label={item.name + " 启用状态"}
                        className="harness-switch" aria-disabled={!platform || Boolean(savingSection)}
                        onClick={() => {
                          if (platform) void handleSavePlatform("harness", { acp: { enabled: { [item.id]: !enabled } } }, item.name + (enabled ? " 已停用" : " 已启用"));
                        }}>
                        <i aria-hidden="true" />{enabled ? "已启用" : "未启用"}
                      </button>
                    </td>
                    <td>
                      <HarnessMaintenance key={local ? "local" : scope} runtime={item.id} name={item.name}
                        local={local || scope === "local"} inspection={localHarnesses}
                        disabled={!platform || Boolean(savingSection)} onUpgraded={onRuntimeReady} />
                    </td>
                  </tr>
                );
              })}</tbody>
            </table>
          ) : (
            <div className="empty-state">暂无 Harness</div>
          )}
          <SaveStatus message={saveMessages.harness} />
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
          厂长与 Operator 分别保存官方 Harness 的效果、上下文窗口。会话终态、失败语义和重试语义由官方 Harness 直接决定。你也可以在下方直接向本地 Vault 写入官方 Harness 的 API Key。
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
                <select value={selectedCredRuntime} onChange={(e) => setCredRuntime(e.target.value)}>
                  <option value="" disabled>选择已启用的 Harness</option>
                  {enabledHarnesses.map((h) => (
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
                <button type="submit" className="primary-button" disabled={!selectedCredRuntime || !credValue.trim() || savingCred}>
                  {savingCred ? "加密写入中…" : "写入保险箱并绑定"}
                </button>
              </div>
            </label>
          </form>
          <SaveStatus message={credMessage} />
        </details>
        <details className="detail-collapse">
          <summary>{t(locale, "foremanSessionMaintenance")}</summary>
          <p className="settings-help">{t(locale, "foremanFreshSessionHint")}</p>
          <div className="passive-card-actions">
            <button type="button" className="secondary-button" disabled={resettingSessions} onClick={() => void handleResetForemanSessions()}>
              {t(locale, "foremanFreshSession")}
            </button>
          </div>
          <SaveStatus message={resetMessage} />
        </details>
      </section>

      {/* Layer 2 & Layer 3: Container Sandbox / Egress Floor */}
      {runtimeDraft && runtimeDraft.provider !== "local" && sandboxDraft && (
        <section className="panel shared-settings-card">
          <div className="panel-head">
            <div>
              <span className="eyebrow">容器引擎与沙箱出网</span>
              <div className="inline-reference-title">
                <AskForemanButton
                  compact
                  reference={{
                    kind: "setting",
                    id: "platform:acp-sandbox",
                    label: "容器与沙箱底层配置",
                    summary: `容器引擎=${runtimeDraft.provider}，出网白名单=${egressHostsText}`,
                  }}
                  onAsk={onAskForeman}
                />
                <h2>容器引擎与沙箱出网底层</h2>
              </div>
            </div>
          </div>
          <p className="settings-help">
            配置容器引擎、镜像源和出网白名单。
          </p>

          <details className="detail-collapse" open={initialSection === "runtime"}>
            <summary>容器运行时与沙箱出网白名单（Podman / Kiri / Egress Relay）</summary>
            <div className="config-grid">
              <label className="config-field">
                <span>Podman 可执行文件路径覆盖</span>
                <input
                  value={runtimeDraft.podmanExecutable ?? ""}
                  placeholder="默认从 PATH 解析 podman"
                  onChange={(event) => setRuntimeEdits({ ...runtimeEdits, podmanExecutable: event.target.value })}
                />
              </label>
              <label className="config-field">
                <span>Kiri Unix Socket 路径覆盖</span>
                <input
                  value={runtimeDraft.kiriSocket ?? ""}
                  placeholder="/run/kiri/docker.sock"
                  onChange={(event) => setRuntimeEdits({ ...runtimeEdits, kiriSocket: event.target.value })}
                />
              </label>
              <label className="config-field">
                <span>DockerHub 镜像源加速地址</span>
                <input
                  value={runtimeDraft.dockerhubMirror ?? ""}
                  placeholder="https://mirror.example.com"
                  onChange={(event) => setRuntimeEdits({ ...runtimeEdits, dockerhubMirror: event.target.value })}
                />
              </label>
            </div>
            <div className="config-grid">
              <label className="config-field">
                <span>Egress 隔离代理镜像（固定 sha256 digest）</span>
                <input
                  value={sandboxDraft.egressRelayImage ?? ""}
                  placeholder="registry.example/egress-relay@sha256:..."
                  onChange={(event) => setSandboxEdits({ ...sandboxEdits, egressRelayImage: event.target.value })}
                />
              </label>
              <label className="config-field">
                <span>出网域名白名单（逗号分隔）</span>
                <input
                  value={egressHostsText}
                  placeholder="api.anthropic.com, api.openai.com, api.deepseek.com"
                  onChange={(e) => setEgressHostsEdit(e.target.value)}
                />
              </label>
              <label className="config-field">
                <span>厂长未配置宽限期（秒，0 为立即弹卡）</span>
                <input
                  type="number"
                  min={0}
                  max={86400}
                  value={sandboxDraft.foremanUnavailableGraceSeconds}
                  onChange={(event) => setSandboxEdits({ ...sandboxEdits, foremanUnavailableGraceSeconds: Number(event.target.value) })}
                />
              </label>
            </div>
            <div className="passive-card-actions">
              <button
                type="button"
                className="primary-button"
                disabled={Boolean(savingSection)}
                onClick={() => void handleSaveRuntimeSettings()}
              >
                {savingSection === "runtime" ? "保存中…" : "热更新容器与沙箱配置"}
              </button>
            </div>
            <SaveStatus message={saveMessages.runtime} />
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
            <span className={`status-badge ${statusTone(constitutionStatus)}`} title="当前边界状态">
              {constitutionStatusLabel}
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
          <SaveStatus message={constitutionMessage} />
        </details>

        <details className="detail-collapse">
          <summary>查看边界状态</summary>
          <div className="context-line"><span>当前状态</span><strong>{constitutionStatusLabel}</strong></div>
          <div className="context-line"><span>最后编辑</span><strong>{humanDateTime(constitutionLastEdited)}</strong></div>
          <div className="context-note">系统会自动完成底层规则校验。这里展示面向业务的状态与时间。</div>
        </details>
      </section>

      <WorkareaRecycleBin locale={locale} revision={recycleRevision} onRestored={() => { void onRuntimeReady(); }} />
    </section>
  );
}
