import { thinkingLabel } from "../useThinkingOptions";
import { credentialDraft } from "../harness-settings";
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
  const runtime = (selectedProvider ? dependencies[selectedProvider]
    : [dependencies.local, dependencies.kiri, dependencies.podman, dependencies.docker].find(item => item && item.state !== "inactive"))
    ?? { state: "unknown", message: "尚未读取" };
  const runtimeNames = { local: t(locale, "runtimeLocal"), podman: "Podman", kiri: "Kiri" };
  const runtimeLabel = selectedProvider ? runtimeNames[selectedProvider] : runtime.provider ?? "—";
  const providerChanged = runtimeDraft?.provider !== selectedProvider;
  const containerDraft = runtimeDraft?.provider === "podman" || runtimeDraft?.provider === "kiri";
  const enginePath = runtimeDraft?.provider === "kiri" ? "kiriSocket" : "podmanExecutable";
  const hasRuntimeEdits = providerChanged || (containerDraft && (
    (runtimeDraft[enginePath] ?? "") !== (platform?.runtime[enginePath] ?? "") ||
    (runtimeDraft.dockerhubMirror ?? "") !== (platform?.runtime.dockerhubMirror ?? "") ||
    (sandboxDraft?.egressRelayImage ?? "") !== (platform?.sandbox.egressRelayImage ?? "") ||
    sandboxDraft?.foremanUnavailableGraceSeconds !== platform?.sandbox.foremanUnavailableGraceSeconds ||
    egressHostsText !== (platform?.sandbox.egressAllowedHosts.join(", ") ?? "")
  ));
  const [checkingRuntime, setCheckingRuntime] = useState(false);
  const [runtimeMessage, setRuntimeMessage] = useState("");

  // Quick Vault API Key binding for Harnesses
  const [credential, setCredential] = useState(() => {
    const active = bootstrap.foreman.runtime ?? bootstrap.foreman.profile?.runtime;
    const runtime = enabledHarnesses.find(item => item.id === active)?.id ?? enabledHarnesses[0]?.id ?? "";
    return credentialDraft(bootstrap, "foreman", runtime);
  });
  const [savingCred, setSavingCred] = useState(false);
  const [credMessage, setCredMessage] = useState("");
  const selectCredential = (role: "foreman" | "operator", runtime: string) => {
    setCredential(credentialDraft(bootstrap, role, runtime));
    setCredMessage("");
  };
  if (credential.runtime && !enabledHarnesses.some(item => item.id === credential.runtime)) {
    selectCredential(credential.role, "");
  }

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

  useEffect(() => {
    const target = initialSection === "runtime" ? "runtime-heading"
      : initialSection === "machine-gateway" ? "machine-gateway-heading"
      : initialSection === "harness" ? "harness-heading" : undefined;
    if (target) document.getElementById(target)?.scrollIntoView({ block: "start" });
  }, [initialSection]);

  const startRuntime = async () => {
    if (checkingRuntime) return;
    setCheckingRuntime(true);
    setRuntimeMessage("");
    setSaveMessages(current => ({ ...current, runtime: "" }));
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
    if (!runtimeDraft || !hasRuntimeEdits) return;
    const runtime = {
      ...(providerChanged && { provider: runtimeDraft.provider }),
      ...(containerDraft && { [enginePath]: runtimeEdits[enginePath], dockerhubMirror: runtimeEdits.dockerhubMirror }),
    };
    const sandbox = egressHostsEdit === undefined ? sandboxEdits : {
      ...sandboxEdits,
      egressAllowedHosts: egressHostsEdit.split(",").map(host => host.trim()).filter(Boolean),
    };
    setRuntimeMessage("");
    if (!await handleSavePlatform("runtime", { runtime, ...(containerDraft && { sandbox }) }, t(locale, "runtimeSaved"))) return;
    // Keep unsaved paths for engines that were hidden when the user saved.
    setRuntimeEdits(current => {
      const remaining = { ...current };
      delete remaining.provider;
      if (containerDraft) {
        delete remaining[enginePath];
        delete remaining.dockerhubMirror;
      }
      return remaining;
    });
    if (containerDraft) {
      setSandboxEdits({});
      setEgressHostsEdit(undefined);
    }
    await onRuntimeReady();
  };

  const handleSaveCredential = async (event: React.FormEvent) => {
    event.preventDefault();
    const { role, runtime, value, baseUrl, model } = credential;
    if (!runtime || !value.trim() || savingCred) return;
    setSavingCred(true);
    setCredMessage("");
    try {
      const { profile } = await setHarnessCredential({
        role, runtime, value: value.trim(), base_url: baseUrl.trim(),
        ...(model.trim() ? { model: model.trim() } : {}),
      });
      setCredential(current => current === credential
        ? { ...current, model: profile.model, baseUrl: profile.base_url, value: "" }
        : current);
      setCredMessage(t(locale, "harnessKeySaved").replace("{target}", `${runtime} (${role})`));
      await onRuntimeReady();
    } catch (error) {
      setCredMessage(error instanceof Error ? error.message : t(locale, "harnessKeyFailed"));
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
      ? operatorProfiles.flatMap((profile, index) => [
          [`Operator ${index + 1} · ${profile.runtime} 效果`, thinkingLabel(profile.thinking_effort)],
          [`Operator ${index + 1} · ${profile.runtime} 上下文窗口`, profile.context ?? 256000],
        ])
      : [
          ["Operator 效果", "模型默认"],
          ["Operator 上下文窗口", 256000],
        ]),
    ["厂长运行位置", foremanProfile ? local || foremanProfile.execution_mode === "native_host" ? "本机" : "容器" : "未配置"],
    ["网络权限", !foremanProfile ? "未配置" : t(locale, local || foremanProfile.execution_mode === "native_host" ? "harnessHostNetwork" : "harnessBridged")],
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

      <section className="panel shared-settings-card runtime-settings" aria-labelledby="runtime-heading">
        <div className="panel-head">
          <div className="inline-reference-title">
            <AskForemanButton
              compact
              title="引用运行环境配置"
              reference={{ kind: "setting", id: "platform:runtime", label: `${runtimeLabel} 运行环境`, summary: runtime.message || statusLabel(runtime.state) }}
              onAsk={onAskForeman}
            />
            <h2 id="runtime-heading">{t(locale, "runtimeTitle")}</h2>
          </div>
          <div className="runtime-state">
            <span>{t(locale, "runtimeCurrent").replace("{name}", runtimeLabel)}</span>
            {runtime.version && runtime.version !== "available" && <span className="mono">{local && "Bun "}{runtime.version}</span>}
            <DependencyState item={runtime} />
          </div>
        </div>
        {runtimeDraft && (
          <div className="runtime-choice">
            <label className="config-field" htmlFor="runtime-provider">
              <span>{t(locale, "runtimeMode")}</span>
              <select id="runtime-provider" value={runtimeDraft.provider} aria-describedby="runtime-description"
                disabled={savingSection === "runtime" || checkingRuntime}
                onChange={event => {
                  setRuntimeMessage("");
                  setSaveMessages(current => ({ ...current, runtime: "" }));
                  setRuntimeEdits({ ...runtimeEdits, provider: event.target.value as PlatformSettings["runtime"]["provider"] });
                }}>
                <option value="local">{runtimeNames.local}</option>
                <option value="podman">{t(locale, "runtimeContainer")} · Podman</option>
                <option value="kiri">{t(locale, "runtimeContainer")} · Kiri</option>
              </select>
            </label>
            {hasRuntimeEdits ? (
              <button type="button" className="primary-button" disabled={Boolean(savingSection) || checkingRuntime}
                onClick={() => void handleSaveRuntimeSettings()}>
                {t(locale, savingSection === "runtime" ? "runtimeSaving" : "runtimeSave")}
              </button>
            ) : (
              <button type="button" className="secondary-button" onClick={() => void startRuntime()} disabled={checkingRuntime}>
                {t(locale, checkingRuntime ? "runtimeChecking" : local ? "runtimeCheck" : "runtimeStart").replace("{name}", runtimeLabel)}
              </button>
            )}
          </div>
        )}
        <div id="runtime-description" aria-live="polite">
          {providerChanged && <strong>{t(locale, "runtimePending")}</strong>}
          {runtimeDraft && <p>{t(locale, containerDraft ? "runtimeContainerHint" : "runtimeLocalHint").replace("{name}", runtimeNames[runtimeDraft.provider])}</p>}
          <p>{t(locale, "runtimeBoundary")}{containerDraft && " " + t(locale, "runtimeScriptHint")}</p>
        </div>
        {runtime.message && runtime.state !== "online" && <p className="settings-help">{runtime.message}</p>}
        <SaveStatus message={runtimeMessage || saveMessages.runtime} />

        {containerDraft && sandboxDraft && (
          <fieldset className="runtime-engine" aria-label={t(locale, "runtimeEngine")} disabled={savingSection === "runtime"}
            onChange={() => {
              setRuntimeMessage("");
              setSaveMessages(current => ({ ...current, runtime: "" }));
            }}>
            <div className="config-field">
              <div className="inline-reference-title">
                <AskForemanButton compact title="引用容器引擎与沙箱配置"
                  reference={{ kind: "setting", id: "platform:acp-sandbox", label: "容器引擎与沙箱出网",
                    summary: `容器引擎=${runtimeDraft.provider}，出网白名单=${egressHostsText}` }}
                  onAsk={onAskForeman} />
                <label htmlFor="runtime-engine-path">{t(locale, enginePath === "kiriSocket" ? "runtimeKiriPath" : "runtimePodmanPath")}</label>
              </div>
              <input id="runtime-engine-path" value={runtimeDraft[enginePath] ?? ""}
                placeholder={enginePath === "kiriSocket" ? "/run/kiri/docker.sock" : t(locale, "runtimeAutoPath")}
                onChange={event => setRuntimeEdits({ ...runtimeEdits, [enginePath]: event.target.value })} />
            </div>
            <label className="config-field">
              <span>{t(locale, "runtimeMirror")}</span>
              <input value={runtimeDraft.dockerhubMirror ?? ""} placeholder="https://mirror.example.com"
                onChange={event => setRuntimeEdits({ ...runtimeEdits, dockerhubMirror: event.target.value })} />
            </label>
            <label className="config-field">
              <span>{t(locale, "runtimeRelay")}</span>
              <input value={sandboxDraft.egressRelayImage ?? ""} placeholder="registry.example/egress-relay@sha256:..."
                onChange={event => setSandboxEdits({ ...sandboxEdits, egressRelayImage: event.target.value })} />
            </label>
            <label className="config-field">
              <span>{t(locale, "runtimeHosts")}</span>
              <input value={egressHostsText} placeholder="api.anthropic.com, api.openai.com, api.deepseek.com"
                onChange={event => setEgressHostsEdit(event.target.value)} />
            </label>
            <label className="config-field">
              <span>{t(locale, "runtimeGrace")}</span>
              <input type="number" min={0} max={86400} value={sandboxDraft.foremanUnavailableGraceSeconds}
                onChange={event => setSandboxEdits({ ...sandboxEdits, foremanUnavailableGraceSeconds: Number(event.target.value) })} />
            </label>
          </fieldset>
        )}

        <div className="panel-head">
          <div className="inline-reference-title">
            <AskForemanButton
              compact
              title="引用全部 Harness 状态"
              reference={{ kind: "harness", id: "harness:catalog", label: "Agent Harness 状态", summary: `${harnessStatuses.length} 个 Harness` }}
              onAsk={onAskForeman}
            />
            <h3 id="harness-heading">Harness</h3>
          </div>
          <span className="harness-count">
            已启用 {enabledHarnesses.length} / {harnessStatuses.length}
          </span>
        </div>
        <p className="settings-help" id="harness-location-hint">{t(locale, local ? "runtimeHarnessLocal" : "runtimeHarnessLocation")}</p>
        {harnessStatuses.length ? (
          <table className="harness-table" aria-labelledby="harness-heading" aria-busy={savingSection === "harness"}>
            <colgroup><col /><col className="harness-location-col" /><col className="harness-state-col" /><col className="harness-maintenance-col" /></colgroup>
            <thead>
              <tr><th scope="col">名称</th><th scope="col">运行位置</th><th scope="col">状态</th><th scope="col">{t(locale, "runtimeMaintenance")}</th></tr>
            </thead>
            <tbody>{harnessStatuses.map(item => {
              const enabled = platform?.acp.enabled[item.id] ?? item.enabled ?? false;
              const scope = platform?.acp.scope?.[item.id] ?? item.execution_scope ?? "container";
              return (
                <tr key={item.id}>
                  <th scope="row">{item.name}</th>
                  <td>
                    <select aria-label={item.name + " 默认运行位置"} aria-describedby="harness-location-hint" value={local ? "local" : scope} disabled={local || !platform || Boolean(savingSection)}
                      onChange={async event => {
                        const saved = await handleSavePlatform("harness", { acp: { scope: { [item.id]: event.target.value } } }, "已保存默认运行位置");
                        if (saved) await onRuntimeReady();
                      }}>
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

        <div className="panel-head">
          <div className="inline-reference-title">
            <AskForemanButton
              compact
              title="引用 Harness 与 Vault 运行参数"
              reference={{ kind: "setting", id: "platform:harness-vault", label: "Harness 与 Vault 运行参数", summary: "厂长、Operator 和 Vault 凭据绑定" }}
              onAsk={onAskForeman}
            />
            <h3>{t(locale, "runtimeProfiles")}</h3>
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
        <dl className="runtime-profiles">
          {sharedDefaults.map(([label, value]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{String(value)}</dd>
            </div>
          ))}
        </dl>

        <details className="detail-collapse" open={initialSection === "harness"}>
          <summary>{t(locale, "runtimeVault")}</summary>
          <form className="floor-form" onSubmit={handleSaveCredential} autoComplete="off" onChange={() => setCredMessage("")}>
            <div className="config-grid">
              <label className="config-field">
                <span>{t(locale, "harnessRole")}</span>
                <select value={credential.role} disabled={savingCred} onChange={(e) => selectCredential(e.target.value as "foreman" | "operator", credential.runtime)}>
                  <option value="foreman">{t(locale, "harnessForeman")}</option>
                  <option value="operator">{t(locale, "harnessOperator")}</option>
                </select>
              </label>
              <label className="config-field">
                <span>{t(locale, "harnessTarget")}</span>
                <select value={credential.runtime} disabled={savingCred} onChange={(e) => selectCredential(credential.role, e.target.value)}>
                  <option value="" disabled>{t(locale, "harnessChoose")}</option>
                  {enabledHarnesses.map((h) => (
                    <option key={h.id} value={h.id}>
                      {h.name} ({h.id})
                    </option>
                  ))}
                </select>
              </label>
              <label className="config-field">
                <span>{t(locale, "harnessDefaultModel")}</span>
                <input disabled={savingCred || !credential.runtime} value={credential.model}
                  onChange={(e) => setCredential({ ...credential, model: e.target.value })} placeholder="claude-sonnet-4-5 / deepseek-chat" />
              </label>
              <label className="config-field">
                <span>{t(locale, "harnessBaseUrl")}</span>
                <input
                  name="harness-base-url"
                  autoComplete="off"
                  data-form-type="other"
                  data-lpignore="true"
                  data-1p-ignore="true"
                  disabled={savingCred || !credential.runtime}
                  value={credential.baseUrl}
                  onChange={(e) => setCredential({ ...credential, baseUrl: e.target.value })}
                  placeholder={t(locale, "harnessBaseUrlHint")}
                />
              </label>
            </div>
            <label className="config-field">
              <span>{t(locale, "harnessKey")}</span>
              <div className="password-input-row">
                <input
                  type="password"
                  name="harness-api-key"
                  disabled={savingCred || !credential.runtime}
                  value={credential.value}
                  autoComplete="new-password"
                  data-form-type="other"
                  data-lpignore="true"
                  data-1p-ignore="true"
                  data-bwignore="true"
                  placeholder={t(locale, "harnessKeyHint")}
                  onChange={(e) => setCredential({ ...credential, value: e.target.value })}
                />
                <button type="submit" className="primary-button" disabled={!credential.runtime || !credential.value.trim() || savingCred}>
                  {t(locale, savingCred ? "harnessKeySaving" : "harnessKeySave")}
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

        <MachineGatewaySettings locale={locale} expanded={initialSection === "machine-gateway"} />
      </section>

      {storage && (
        <section className="panel shared-settings-card">
          <div className="panel-head">
            <div className="inline-reference-title">
              <AskForemanButton
                compact
                title="引用存储与密钥状态"
                reference={{ kind: "setting", id: "platform:storage", label: "存储与密钥", summary: `模式 ${storage.mode || "local"}` }}
                onAsk={onAskForeman}
              />
              <h2>存储与密钥</h2>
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
