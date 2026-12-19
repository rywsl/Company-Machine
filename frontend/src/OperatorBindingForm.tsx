import { tr, byLocale } from "./translations";
import { t } from "./i18n";
import { useLocale } from "./locale";
import { useEffect, useState, type FormEvent } from "react";
import { updateOperatorBinding } from "./api";
import { describeOperatorHarnessMismatch, operatorHarnessMismatch } from "./operator-harness";
import type { HarnessProfile, HarnessRecord, OperatorBindingView } from "./types";

interface Props {
  unitId: string;
  binding: OperatorBindingView;
  harnesses: HarnessRecord[];
  profiles: HarnessProfile[];
  onConfigure: (runtime?: string) => void;
  onSaved: (unitId: string, binding: OperatorBindingView) => void;
}

const status = byLocale((locale): Record<string, string> => ({
  "operator-harness-ambiguous": tr(locale, "请选择业务 Operator 要使用的 Harness"),
  "operator-harness-not-configured": tr(locale, "此 Harness 尚未配置"),
  "operator-harness-unsupported": tr(locale, "请选择受支持的官方 Harness"),
  "operator-model-invalid": tr(locale, "此 Harness 的模型配置无效"),
  "operator-profile-not-configured": tr(locale, "所绑定的配置已不存在"),
  "operator-profile-role-mismatch": tr(locale, "所绑定的配置不属于 Operator"),
  "operator-profile-runtime-mismatch": tr(locale, "配置与所选 Harness 不匹配"),
}));

export function OperatorBindingForm({ unitId, binding, harnesses, profiles, onConfigure, onSaved }: Props) {
  const locale = useLocale();
  const [runtime, setRuntime] = useState(binding.harnessRuntime ?? "");
  const [profileId, setProfileId] = useState(binding.requestedProfileId ?? "");
  const [model, setModel] = useState(binding.model ?? "");
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const runtimeProfiles = profiles.filter((item) => item.role === "operator" && item.runtime === runtime);
  const profile = runtimeProfiles.find((item) => item.id === (profileId || `operator:${runtime}`));
  const runtimeAvailable = harnesses.some((item) => item.id === runtime && item.enabled);
  const bindingMessage = binding.reason === operatorHarnessMismatch
    ? describeOperatorHarnessMismatch(binding.requiredRuntime, binding.configuredRuntimes, locale)
    : binding.reason && status[locale][binding.reason];

  useEffect(() => {
    setRuntime(binding.harnessRuntime ?? "");
    setProfileId(binding.requestedProfileId ?? "");
    setModel(binding.model ?? "");
  }, [binding.harnessRuntime, binding.requestedProfileId, binding.model]);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!runtimeAvailable || saving) return;
    setSaving(true);
    setMessage("");
    try {
      const { binding: updated } = await updateOperatorBinding(binding.businessSystemId, unitId, runtime, model.trim() || undefined, profileId || null);
      onSaved(unitId, updated);
      setMessage(tr(locale, "Operator 绑定已保存"));
    } catch (error) {
      setMessage(error instanceof Error ? error.message : tr(locale, "绑定保存失败"));
    } finally {
      setSaving(false);
    }
  };

  return <div className="detail-section">
    <form onSubmit={submit}>
      <label className="config-field">
        <span>{t(locale, "harnessTarget")}</span>
        <select value={runtimeAvailable ? runtime : ""} onChange={(event) => { setRuntime(event.target.value); setProfileId(""); }} required>
          <option value="">{tr(locale, "选择 Harness")}</option>
          {harnesses.filter(h => h.enabled || h.id === runtime).map((harness) => <option key={harness.id} disabled={!harness.enabled} value={harness.id}>{harness.name}{!harness.enabled && " " + tr(locale, "· 未启用")}</option>)}
        </select>
      </label>
      <label className="config-field">
        <span>{tr(locale, "Harness 配置")}</span>
        <select value={profileId} onChange={(event) => setProfileId(event.target.value)}>
          <option value="">{tr(locale, "使用共享配置")}</option>
          {profileId && !profile && <option value={profileId}>{profileId} {tr(locale, "· 不可用")}</option>}
          {runtimeProfiles.map((item) => <option key={item.id} value={item.id}>{item.id.split(":").slice(2).join(":") || item.id} · {item.model}</option>)}
        </select>
      </label>
      <label className="config-field">
        <span>{tr(locale, "模型")}</span>
        <input value={model} placeholder={profile?.model || tr(locale, "使用 Harness 默认模型")} onChange={(event) => setModel(event.target.value)} />
      </label>
      <div className="config-actions">
        <button className="primary-button" type="submit" disabled={saving || !runtimeAvailable}>{saving ? t(locale, "harnessSaving") : tr(locale, "保存绑定")}</button>
        <button className="secondary-button" type="button" onClick={() => onConfigure(runtimeAvailable ? runtime : undefined)}>{tr(locale, "配置 Harness")}</button>
      </div>
    </form>
    {binding.profileId && <div className="context-line"><span>{tr(locale, "当前生效配置")}</span><strong>{binding.profileId}</strong></div>}
    {binding.effectiveModel && <div className="context-line"><span>{tr(locale, "当前生效模型")}</span><strong>{binding.effectiveModel}</strong></div>}
    {bindingMessage && <div className="context-note">{bindingMessage}</div>}
    {message && <div className="context-note" role="status">{message}</div>}
  </div>;
}
