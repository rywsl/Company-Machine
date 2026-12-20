import { constitutionText, tr } from "../translations";
import { GitConnections } from "./GitConnections";
import { A2ASettings } from "./A2AConnections";
import { ExecutionHosts } from "./ExecutionHosts";
import { documentLocale, useLocale } from "../locale";
import { thinkingLabel } from "../useThinkingOptions";
import { basicConstitutionText } from "../../../backend/src/constitution-text";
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
import { isLocale, localeNames, locales } from "../../../shared/locales";
import { statusLabel } from "../status-labels";

type SettingsSection = "language" | "harness" | "runtime" | "patrol";

function SaveStatus({ message }: { message?: string }): ReactElement {
  return <small className="field-hint inline-save-status" role="status" title={message}>{message}</small>;
}

function statusTone(status: unknown): "good" | "warn" | "bad" | "quiet" {
  const value = String(status ?? "").toLowerCase();
  if (["connected", "online", "available", "configured", "ready", "active", "passed"].includes(value)) return "good";
  if (["waiting", "pending", "requested", "unconfigured", "needs_install", "needs_config"].includes(value)) return "warn";
  if (["offline", "unavailable", "failed", "invalid", "exception"].includes(value)) return "bad";
  return "quiet";
}

function constitutionEditedAt(view: ConstitutionView): string | undefined {
  if (view.updatedAt) return view.updatedAt;
  const changedAt = view.recent_change?.at;
  return typeof changedAt === "string" ? changedAt : undefined;
}

function humanDateTime(locale: Locale, value?: string): string {
  if (!value) return tr(locale, "默认边界，尚未编辑");
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return tr(locale, "默认边界，尚未编辑");
  return date.toLocaleString(locale, { dateStyle: "medium", timeStyle: "short" });
}

function humanConstitutionLimitName(name: string, locale = documentLocale()): string {
  if (name === "station_budget_usd") return tr(locale, "单工位预算上限");
  if (name === "line_budget_usd") return tr(locale, "单产线预算上限");
  return name.replaceAll("_", " ");
}

function humanConstitutionLimitValue(name: string, value: number | string): string {
  return name.endsWith("_usd") ? `${value} USD` : String(value);
}

function runtimeDescription(item: DependencyStatus, locale: Locale, name: string) {
  const message = item.message;
  if (!message || locale === "zh-CN") return message;
  if (/^(本机|Kiri |Podman )运行时在线$/.test(message)) return name + " · " + statusLabel("online", locale);
  if (/^正在探测 (本机|Podman|Kiri) 运行时$/.test(message)) return name + " · " + t(locale, "runtimeChecking");
  const offline = /^(?:本机|本机 |Kiri |Podman )运行时不可用(?:：([\s\S]+))?$/.exec(message);
  if (offline) return [name, statusLabel("offline", locale), offline[1]].filter(Boolean).join(" · ");
  return message;
}

function DependencyState({ item, locale, description }: { item: DependencyStatus; locale: Locale; description?: string }): ReactElement {
  return (
    <span className={`status-badge ${statusTone(item.state)}`} title={description}>
      {statusLabel(item.state, locale)}
    </span>
  );
}

function StorageState({ label, item }: { label: string; item?: StorageProviderStatus }): ReactElement {
  const locale = useLocale();
  const state = item?.available ? "online" : "offline";
  return (
    <div className="dependency-row">
      <span>
        <strong>{label}</strong>
        <small>{item?.kind || tr(locale, "未选择")}</small>
      </span>
      <span className={`status-badge ${statusTone(state)}`}>{item?.available ? tr(locale, "可用") : item?.reason || tr(locale, "待配置")}</span>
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
  const dependencies = bootstrap.dependencies ?? { harnesses: [], podman: { state: "unknown", message: tr(locale, "尚未读取") } };
  const harnessStatuses = bootstrap.harnesses;
  const bootstrapPlatform = bootstrap.platform_settings;
  const canManageLanguages = bootstrap.languagePreferences?.canManage ?? Boolean(bootstrapPlatform);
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
    ?? { state: "unknown", message: tr(locale, "尚未读取") };
  const runtimeNames = { local: t(locale, "runtimeLocal"), podman: "Podman", kiri: "Kiri" };
  const runtimeLabel = selectedProvider ? runtimeNames[selectedProvider] : runtime.provider ?? "—";
  const runtimeDetails = runtimeDescription(runtime, locale, runtimeLabel);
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
    naturalText: bootstrap.constitution.naturalText || basicConstitutionText,
    variables: [],
    status: "default",
  });
  const [constitutionLimits, setConstitutionLimits] = useState(bootstrap.constitution.limits ?? []);
  const [constitutionLastEdited, setConstitutionLastEdited] = useState(constitutionEditedAt(bootstrap.constitution));
  const [constitutionSigned, setConstitutionSigned] = useState(bootstrap.constitution.recent_change?.kind === "constitution.updated");
  const constitutionStatus = constitutionDraft.status === "default" && constitutionSigned ? "applied" : constitutionDraft.status;
  const constitutionStatusLabel = constitutionStatus === "default" ? tr(locale, "默认边界") : constitutionStatus === "applied" ? tr(locale, "已生效")
    : constitutionStatus === "pending_review" ? tr(locale, "等待校验") : constitutionStatus === "valid" ? tr(locale, "已校验") : tr(locale, "草案");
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
            ? { ...current, naturalText: res.naturalText || basicConstitutionText }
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
      setRuntimeMessage(local ? tr(locale, "本机已就绪") : tr(locale, "{0} 已就绪", runtimeLabel));
    } catch (error) {
      setRuntimeMessage(error instanceof Error ? error.message : tr(locale, "{0} 尚未就绪", runtimeLabel));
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
      if (patch.ui_locale) onLocaleChange(updated.uiLocale);
      setSaveMessages((current) => ({ ...current, [section]: successNote }));
      return true;
    } catch (error) {
      setSaveMessages((current) => ({ ...current, [section]: error instanceof Error ? error.message : tr(locale, "底层配置保存失败") }));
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
      setConstitutionMessage(res.draft.status === "pending_review" ? tr(locale, "自然语言草案已保存，等待 Foreman 编译和校验。") : tr(locale, "自然语言宪法草案已保存并完成校验。"));
      await onRuntimeReady();
    } catch (error) {
      setConstitutionMessage(error instanceof Error ? error.message : tr(locale, "自然语言宪法草案保存失败"));
    } finally {
      setSavingConstitution(false);
    }
  };

  const foremanProfile = bootstrap.foreman.profile;
  const operatorProfiles = (bootstrap.harness_profiles ?? []).filter((item) => item.role === "operator");
  const sharedDefaults = [
    [tr(locale, "厂长效果"), thinkingLabel(foremanProfile?.thinking_effort, locale)],
    [tr(locale, "厂长上下文窗口"), foremanProfile?.context ?? 500000],
    ...(operatorProfiles.length
      ? operatorProfiles.flatMap((profile, index) => [
          [tr(locale, "Operator {0} · {1} 效果", index + 1, profile.runtime), thinkingLabel(profile.thinking_effort, locale)],
          [tr(locale, "Operator {0} · {1} 上下文窗口", index + 1, profile.runtime), profile.context ?? 256000],
        ])
      : [
          [tr(locale, "Operator 效果"), tr(locale, "模型默认")],
          [tr(locale, "Operator 上下文窗口"), 256000],
        ]),
    [tr(locale, "厂长运行位置"), foremanProfile ? local || foremanProfile.execution_mode === "native_host" ? t(locale, "runtimeLocal") : t(locale, "runtimeContainer") : tr(locale, "未配置")],
    [tr(locale, "网络权限"), !foremanProfile ? tr(locale, "未配置") : t(locale, local || foremanProfile.execution_mode === "native_host" ? "harnessHostNetwork" : "harnessBridged")],
    [tr(locale, "会话方式"), foremanProfile?.mode === "resident" ? tr(locale, "常驻值守") : tr(locale, "单轮会话")],
  ];
  const storage = dependencies.storage;
  const storageMode = storage?.mode === "production" ? t(locale, "storageProduction")
    : !storage?.mode || storage.mode === "local" ? t(locale, "storageLocal") : storage.mode;

  return (
    <section className="page settings-page">
      <div className="page-heading">
        <div>
          <span className="eyebrow">{tr(locale, "项目依赖与系统底座")}</span>
          <div className="inline-reference-title page-reference-title">
            <AskForemanButton
              compact
              label={tr(locale, "让厂长诊断或修改设置")}
              reference={{
                kind: "setting",
                id: "platform:settings",
                label: tr(locale, "平台底层设置"),
                summary: tr(locale, "运行环境 {0}（{1}） · 厂长{2}", runtimeLabel, statusLabel(runtime.state, locale), bootstrap.foreman.configured ? tr(locale, "已配置") : tr(locale, "未配置")),
              }}
              onAsk={onAskForeman}
            />
            <h1>{t(locale, "settings")}</h1>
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
              tr(locale, "巡检间隔已保存"));
            if (saved) setReviewHoursEdit(undefined);
          }}>
            <label className="config-field">
              <span>{t(locale, "patrolInterval")}</span>
              <input type="number" min={1} step={1} required disabled={Boolean(savingSection) || !platform}
                value={reviewHoursEdit ?? platform?.autonomy.experienceReviewIntervalHours ?? ""}
                onChange={(event) => setReviewHoursEdit(event.target.value)} />
            </label>
            <button type="submit" className="primary-button" disabled={Boolean(savingSection) || reviewHoursEdit === undefined}>
              {tr(locale, "保存")}
            </button>
          </form>}
          <SaveStatus message={saveMessages.patrol} />
        </div>
      </ScheduledTasks>
      <section id="browser-settings" tabIndex={-1} className="panel shared-settings-card"><BrowserSettings /></section>
      {bootstrap.a2aAdmin === true && <A2ASettings />}
      <section className="panel shared-settings-card">
        <div className="panel-head"><div><h2>{t(locale, "language")}</h2></div></div>
        <div className="config-grid">
          <label className="config-field">
            <span>{t(locale, "language")}</span>
            <select name="ui_locale" value={locale} disabled={Boolean(savingSection)}
              onChange={event => {
                const next = event.target.value;
                if (!isLocale(next)) return;
                if (!canManageLanguages) {
                  onLocaleChange(next);
                  setSaveMessages(current => ({ ...current, language: tr(next, "界面语言已保存") }));
                  return;
                }
                void handleSavePlatform("language", { ui_locale: next }, tr(next, "界面语言已保存"));
              }}>
              {locales.map(id => <option key={id} lang={id} value={id}>{localeNames[id]}</option>)}
            </select>
          </label>
          <label className="config-field">
            <span>{t(locale, "promptLanguage")}</span>
            <select name="prompt_locale" value={platform?.promptLocale ?? bootstrap.languagePreferences?.promptLocale ?? "zh-CN"} disabled={!canManageLanguages || Boolean(savingSection)}
              onChange={(event) => void handleSavePlatform("language", { prompt_locale: event.target.value }, tr(locale, "提示词语言已保存"))}>
              {locales.map(id => <option key={id} lang={id} value={id}>{localeNames[id]}</option>)}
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
              title={tr(locale, "引用运行环境配置")}
              reference={{ kind: "setting", id: "platform:runtime", label: tr(locale, "{0} 运行环境", runtimeLabel), summary: runtimeDetails || statusLabel(runtime.state, locale) }}
              onAsk={onAskForeman}
            />
            <h2 id="runtime-heading">{t(locale, "runtimeTitle")}</h2>
          </div>
          <div className="runtime-state">
            <span>{t(locale, "runtimeCurrent").replace("{name}", runtimeLabel)}</span>
            {runtime.version && runtime.version !== "available" && <span className="mono">{local && "Bun "}{runtime.version}</span>}
            <DependencyState item={runtime} locale={locale} description={runtimeDetails} />
          </div>
        </div>
        <ExecutionHosts locale={locale} spaces={bootstrap.graph?.factory.nodes.filter(node=>node.type==="workarea") ?? []} />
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
        {runtimeDetails && runtime.state !== "online" && <p className="settings-help">{runtimeDetails}</p>}
        <SaveStatus message={runtimeMessage || saveMessages.runtime} />

        {containerDraft && sandboxDraft && (
          <fieldset className="runtime-engine" aria-label={t(locale, "runtimeEngine")} disabled={savingSection === "runtime"}
            onChange={() => {
              setRuntimeMessage("");
              setSaveMessages(current => ({ ...current, runtime: "" }));
            }}>
            <div className="config-field">
              <div className="inline-reference-title">
                <AskForemanButton compact title={tr(locale, "引用容器引擎与沙箱配置")}
                  reference={{ kind: "setting", id: "platform:acp-sandbox", label: tr(locale, "容器引擎与沙箱出网"),
                    summary: tr(locale, "容器引擎={0}，出网白名单={1}", runtimeDraft.provider, egressHostsText) }}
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
              title={tr(locale, "引用全部 Harness 状态")}
              reference={{ kind: "harness", id: "harness:catalog", label: tr(locale, "Agent Harness 状态"), summary: tr(locale, "{0} 个 Harness", harnessStatuses.length) }}
              onAsk={onAskForeman}
            />
            <h3 id="harness-heading">Harness</h3>
          </div>
          <span className="harness-count">
            {tr(locale, "已启用")} {enabledHarnesses.length} / {harnessStatuses.length}
          </span>
        </div>
        <p className="settings-help" id="harness-location-hint">{t(locale, local ? "runtimeHarnessLocal" : "runtimeHarnessLocation")}</p>
        {harnessStatuses.length ? (
          <table className="harness-table" aria-labelledby="harness-heading" aria-busy={savingSection === "harness"}>
            <colgroup><col /><col className="harness-location-col" /><col className="harness-state-col" /><col className="harness-maintenance-col" /></colgroup>
            <thead>
              <tr><th scope="col">{tr(locale, "名称")}</th><th scope="col">{tr(locale, "运行位置")}</th><th scope="col">{tr(locale, "状态")}</th><th scope="col">{t(locale, "runtimeMaintenance")}</th></tr>
            </thead>
            <tbody>{harnessStatuses.map(item => {
              const enabled = platform?.acp.enabled[item.id] ?? item.enabled ?? false;
              const scope = platform?.acp.scope?.[item.id] ?? item.execution_scope ?? "container";
              return (
                <tr key={item.id}>
                  <th scope="row">{item.name}</th>
                  <td>
                    <select aria-label={item.name + " " + tr(locale, "默认运行位置")} aria-describedby="harness-location-hint" value={local ? "local" : scope} disabled={local || !platform || Boolean(savingSection)}
                      onChange={async event => {
                        const saved = await handleSavePlatform("harness", { acp: { scope: { [item.id]: event.target.value } } }, tr(locale, "已保存默认运行位置"));
                        if (saved) await onRuntimeReady();
                      }}>
                      <option value="container">{t(locale, "runtimeContainer")}</option>
                      <option value="local">{t(locale, "runtimeLocal")}</option>
                    </select>
                  </td>
                  <td>
                    <button type="button" role="switch" aria-checked={enabled} aria-label={item.name + " " + tr(locale, "启用状态")}
                      className="harness-switch" disabled={!platform || Boolean(savingSection)}
                      onClick={() => {
                        if (platform) void handleSavePlatform("harness", { acp: { enabled: { [item.id]: !enabled } } }, item.name + (enabled ? " " + tr(locale, "已停用") : " " + tr(locale, "已启用")));
                      }}>
                      <i aria-hidden="true" />{enabled ? tr(locale, "已启用") : t(locale, "gatewayPortUnset")}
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
          <div className="empty-state">{tr(locale, "暂无 Harness")}</div>
        )}
        <SaveStatus message={saveMessages.harness} />

        <div className="panel-head">
          <div className="inline-reference-title">
            <AskForemanButton
              compact
              title={tr(locale, "引用 Harness 与 Vault 运行参数")}
              reference={{ kind: "setting", id: "platform:harness-vault", label: tr(locale, "Harness 与 Vault 运行参数"), summary: tr(locale, "厂长、Operator 和 Vault 凭据绑定") }}
              onAsk={onAskForeman}
            />
            <h3>{t(locale, "runtimeProfiles")}</h3>
          </div>
          <div className="compose-actions">
            <span className="count-badge">
              {tr(locale, "厂长")} {bootstrap.foreman.configured ? tr(locale, "已配置") : tr(locale, "待配置")} · Operator {operatorProfiles.length}{["zh-CN", "ko-KR", "ja-JP"].includes(locale) && " " + tr(locale, "个")}
            </span>
            <button className="secondary-button" onClick={onConfigureForeman}>
              {tr(locale, "编辑厂长参数")}
            </button>
            <button className="secondary-button" onClick={() => onConfigureOperator(operatorProfiles[0]?.runtime)}>
              {tr(locale, "配置 Operator Harness")}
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
        <GitConnections locale={locale} />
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
                title={tr(locale, "引用存储与密钥状态")}
                reference={{ kind: "setting", id: "platform:storage", label: tr(locale, "存储与密钥"), summary: tr(locale, "模式 {0}", storageMode) }}
                onAsk={onAskForeman}
              />
              <h2>{tr(locale, "存储与密钥")}</h2>
            </div>
            <div className="compose-actions">
              <span className="count-badge">{storageMode}</span>
            </div>
          </div>
          <div className="dependency-list">
            <StorageState label={tr(locale, "状态库")} item={storage.state} />
            <StorageState label={tr(locale, "对象存储")} item={storage.blob} />
            <StorageState label={tr(locale, "密钥")} item={storage.secret} />
            <StorageState label="KMS" item={storage.kms} />
          </div>
        </section>
      )}

      {/* Natural-language constitution editor */}
      <section className="panel shared-settings-card">
        <div className="panel-head">
          <div>
            <span className="eyebrow">{tr(locale, "工厂边界")}</span>
              <div className="inline-reference-title">
                <AskForemanButton
                  compact
                  label={tr(locale, "@让厂长起草宪法修改")}
                  reference={{
                    kind: "constitution",
                    id: "constitution:boundary",
                    label: tr(locale, "工厂宪法自然语言草案"),
                    summary: tr(locale, "让 Foreman 根据当前描述和引用提出可验证的边界变更"),
                  }}
                  onAsk={onAskForeman}
                />
                <h2>{tr(locale, "宪法自然语言")}</h2>
              </div>
          </div>
          <div className="compose-actions">
            <span className={`status-badge ${statusTone(constitutionStatus)}`} title={tr(locale, "当前边界状态")}>
              {constitutionStatusLabel}
            </span>
          </div>
        </div>
        <p className="settings-help">
          {tr(locale, "用自然语言描述工厂必须遵守的边界、审批要求和资源上限。系统会自动校验边界，Foreman 会在需要时提交人工确认。")}
        </p>

        {constitutionLimits.length > 0 && (
          <div className="shared-settings-grid">
            {constitutionLimits.map((lim) => (
              <div className="shared-setting" key={lim.name}>
                <span>{humanConstitutionLimitName(lim.name, locale)}</span>
                <strong>{humanConstitutionLimitValue(lim.name, lim.value)}</strong>
              </div>
            ))}
          </div>
        )}

        <details className="detail-collapse" open={initialSection === "constitution"}>
          <summary>{tr(locale, "编辑自然语言草案")}</summary>
          <label className="config-field">
            <span>{tr(locale, "边界描述")}</span>
            <textarea
              rows={8}
              value={constitutionDraft.status === "default"
                ? constitutionText(locale, bootstrap.constitution.source_kind, constitutionDraft.naturalText)
                : constitutionDraft.naturalText}
              onChange={(e) => setConstitutionDraft((current) => ({ ...current, naturalText: e.target.value, status: "draft" }))}
            />
          </label>
          <div className="parameter-chip-list" aria-label={tr(locale, "宪法参数")}>
            {constitutionDraft.variables.map((variable, index) => (
              <label className="parameter-chip" key={`${variable.name}-${index}`} title={tr(locale, "点击修改自然语言中的结构化参数")}>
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
              {savingConstitution ? tr(locale, "保存并交给 Foreman…") : tr(locale, "保存并交给 Foreman 校验")}
            </button>
          </div>
          <SaveStatus message={constitutionMessage} />
        </details>

        <details className="detail-collapse">
          <summary>{tr(locale, "查看边界状态")}</summary>
          <div className="context-line"><span>{tr(locale, "当前状态")}</span><strong>{constitutionStatusLabel}</strong></div>
          <div className="context-line"><span>{tr(locale, "最后编辑")}</span><strong>{humanDateTime(locale, constitutionLastEdited)}</strong></div>
          <div className="context-note">{tr(locale, "系统会自动完成底层规则校验。这里展示面向业务的状态与时间。")}</div>
        </details>
      </section>

      <WorkareaRecycleBin locale={locale} revision={recycleRevision} onRestored={() => { void onRuntimeReady(); }} />
    </section>
  );
}
