import { tr } from "./translations";
import { useLocale } from "./locale";
import { useEffect, useMemo, useState, type FormEvent } from "react";
import {
  ApiError,
  acceptanceSnapshot,
  acceptBusinessBundle,
  acceptBusinessPackage,
  downloadBusinessBundle,
  downloadBusinessPackage,
  getBusinessBundleInstallation,
  getGraph,
  importBusinessArchive,
  rollbackBusinessBundle,
  submitArchiveCredential,
  type BundleAcceptanceBindings,
} from "./api";
import { BusinessRunParameters, readBusinessRunParameters } from "./components/BusinessRunParameters";
import { PassiveSecretRequestCard } from "./components/PassiveActionCard";
import type { AssetRecord, BusinessBundleExportSummary, BusinessBundleInstallation, BusinessBundleTarget, BusinessRunParameter, PendingArchiveCredentials } from "./types";
import { t, formatMessage, type Locale } from "./i18n";
import { statusLabel } from "./status-labels";

type PackagePanelProps = {
  action: "import" | "accept";
  locale?: Locale;
  systemId?: string;
  bundleId?: string;
  allowRegistryOverride?: boolean;
  materials?: AssetRecord[];
  unconfiguredSecretCount?: number;
  onOpenSecrets?: () => void;
  onOpenWorkarea?: (id: string) => void;
  onClose: () => void;
  onImported: (installation: BusinessBundleInstallation) => void;
  onAccepted: () => void;
};

function bundleSourceLabel(locale: Locale, kind = "business_system"): string {
  if (kind === "business_system") return tr(locale, "生产单元");
  if (kind === "registry_line") return tr(locale, "Registry 产线");
  return kind;
}

export function BusinessPackagePanel({
  action,
  locale = "zh-CN",
  systemId,
  bundleId,
  allowRegistryOverride,
  materials = [],
  unconfiguredSecretCount = 0,
  onOpenSecrets,
  onOpenWorkarea,
  onClose,
  onImported,
  onAccepted,
}: PackagePanelProps) {
  const [file, setFile] = useState<File>();
  const [registry, setRegistry] = useState("");
  const [inputs, setInputs] = useState("");
  const [businessInputs, setBusinessInputs] = useState("");
  const [selectedRefs, setSelectedRefs] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [upload, setUpload] = useState<{ offset: number; size: number }>();
  const [installation, setInstallation] = useState<BusinessBundleInstallation | null>(null);
  const [pendingCredentials, setPendingCredentials] = useState<PendingArchiveCredentials>();
  const [credentialsExpired, setCredentialsExpired] = useState(false);
  const [bundleRegistry, setBundleRegistry] = useState<Record<string, string>>({});
  const [bundleInputs, setBundleInputs] = useState<Record<string, string>>({});
  const [bundleRefs, setBundleRefs] = useState<Record<string, string>>({});
  const [bundleAcceptance, setBundleAcceptance] = useState<BundleAcceptanceBindings>();
  const [packageAcceptance, setPackageAcceptance] = useState<Parameters<typeof acceptBusinessPackage>[1]>();
  const [parameterFields, setParameterFields] = useState<Record<string, BusinessRunParameter[]>>({});
  const [parameterValues, setParameterValues] = useState<Record<string, Record<string, string>>>({});
  const [parameterError, setParameterError] = useState("");
  const [parameterReload, setParameterReload] = useState(0);
  const importing = action === "import" || Boolean(bundleId);
  const credential = pendingCredentials?.credentials[0];
  const bundleFinished = installation?.state === "accepted" || installation?.state === "rolled_back";
  const members = installation?.members;
  const parameterSystemIds = useMemo(() => {
    if (importing) return members?.map(({ id }) => id) ?? [];
    return systemId ? [systemId] : [];
  }, [importing, members, systemId]);
  const parametersPending = parameterSystemIds.some((id) => !Object.hasOwn(parameterFields, id));

  useEffect(() => {
    if (!bundleId) return;
    const controller = new AbortController();
    void getBusinessBundleInstallation(bundleId, controller.signal).then(value => {
      if (!controller.signal.aborted) setInstallation(value);
    }).catch(error => {
      if (!controller.signal.aborted) setMessage(error instanceof Error ? error.message : tr(locale, "无法读取业务包"));
    });
    return () => controller.abort();
  }, [bundleId]);

  useEffect(() => {
    if (!parameterSystemIds.length) return;
    const controller = new AbortController();
    setParameterError("");
    void Promise.all(parameterSystemIds.map(async (id) => {
      const graph = await getGraph("workarea", id, controller.signal);
      return [id, graph.metadata?.inputParameters ?? []] as const;
    })).then((results) => {
      if (!controller.signal.aborted) setParameterFields(Object.fromEntries(results));
    }).catch((error) => {
      if (!controller.signal.aborted) setParameterError(error instanceof Error ? error.message : tr(locale, "无法读取验收参数"));
    });
    return () => controller.abort();
  }, [parameterReload, parameterSystemIds]);

  function acceptanceParameters(id: string, inputs: string[]) {
    return readBusinessRunParameters(parameterFields[id] ?? [], parameterValues[id] ?? {}, inputs.length > 0);
  }

  function renderParameters(id: string) {
    const fields = parameterFields[id];
    if (!fields?.length) return null;
    return (
      <BusinessRunParameters fields={fields} values={parameterValues[id] ?? {}} disabled={busy}
        onChange={(key, value) => setParameterValues((current) => ({ ...current, [id]: { ...current[id], [key]: value } }))} />
    );
  }

  const pendingText = {
    not_started: tr(locale, "尚未启动验收"),
    queued: tr(locale, "验收已排队"),
    running: tr(locale, "验收运行中"),
    completed: tr(locale, "验收运行已完成"),
    failed: tr(locale, "验收运行失败"),
    cancelled: tr(locale, "验收运行已取消"),
  };
  function showImportResult(result: Awaited<ReturnType<typeof submitArchiveCredential>>) {
    if ("pendingCredentials" in result) {
      if (!result.credentials.length) throw new Error(tr(locale, "未收到需要填写的密钥，请重新导入业务包"));
      setPendingCredentials(result);
      setMessage(result.message ?? "");
      return;
    }
    setPendingCredentials(undefined);
    if ("system" in result) {
      const single: BusinessBundleInstallation = {
        installationId: "",
        state: "needs_acceptance",
        members: [{ id: result.system.id, name: result.system.name, state: "needs_acceptance" }],
      };
      setInstallation(single);
      onImported(single);
      setMessage(tr(locale, "业务包已导入，请完成买方配置"));
    } else {
      setInstallation(result);
      onImported(result);
      setMessage(tr(locale, "已导入 {0} 个生产单元，请完成买方配置", result.members.length));
    }
  }
  async function saveCredential(archive: File, installationId: string, credentialId: string, value: string) {
    try {
      showImportResult(await submitArchiveCredential(archive, installationId, credentialId, value));
    } catch (error) {
      if (error instanceof ApiError && error.status === 410) setCredentialsExpired(true);
      throw error;
    }
  }
  function packageBindings(id: string) {
    let kernelInputs: unknown;
    if (inputs.trim()) {
      try { kernelInputs = JSON.parse(inputs); }
      catch { throw new Error(tr(locale, "端口物料须为有效的 JSON 对象")); }
    }
    const manualRefs = businessInputs.split("\n").map(ref => ref.trim()).filter(Boolean);
    const refs = [...new Set([...selectedRefs, ...manualRefs])];
    const parameters = acceptanceParameters(id, refs);
    return {
      ...(registry.trim() ? { registry_root: registry.trim() } : {}),
      ...(kernelInputs === undefined ? {} : { kernel_inputs: kernelInputs }),
      ...(refs.length ? { inputs: refs } : {}),
      ...(parameters && { parameters }),
    };
  }
  const submit = async (start: boolean) => {
    setMessage("");
    setBusy(true);
    try {
      if (importing && file && !installation) {
        const progress = (offset: number, size: number) => setUpload({ offset, size });
        showImportResult(await importBusinessArchive(file, progress));
      } else if (!importing && systemId) {
        const bindings = acceptanceSnapshot(start, packageAcceptance, () => packageBindings(systemId));
        if (start) setPackageAcceptance(bindings);
        const result = await acceptBusinessPackage(systemId, bindings);
        if (result.state === "accepted") {
          setMessage(tr(locale, "验收通过，已准入 {0} 项物料", result.admitted));
          onAccepted();
        } else {
          setMessage(result.runId ? `${pendingText[result.runStatus]}（${result.runId}）` : pendingText[result.runStatus]);
        }
      }
    } catch (error) {
      setMessage(error instanceof Error ? error.message : tr(locale, "业务包操作失败"));
    } finally {
      setBusy(false);
    }
  };
  function buildBundleBindings(installation: BusinessBundleInstallation): BundleAcceptanceBindings {
    return {
      members: Object.fromEntries(installation.members.map((member) => {
        let kernelInputs: unknown;
        const rawInputs = bundleInputs[member.id]?.trim();
        if (rawInputs) {
          try {
            kernelInputs = JSON.parse(rawInputs);
          } catch {
            throw new Error(tr(locale, "{0} 的端口物料须为有效的 JSON 对象", member.name));
          }
        }
        const refs = (bundleRefs[member.id] ?? "").split("\n").map((ref) => ref.trim()).filter(Boolean);
        const parameters = acceptanceParameters(member.id, refs);
        return [member.id, {
          ...(bundleRegistry[member.id]?.trim() ? { registry_root: bundleRegistry[member.id].trim() } : {}),
          ...(kernelInputs === undefined ? {} : { kernel_inputs: kernelInputs }),
          ...(refs.length ? { inputs: refs } : {}),
          ...(parameters && { parameters }),
        }];
      })),
    };
  }
  const submitBundle = async (start: boolean) => {
    if (!installation?.installationId || bundleFinished) return;
    setMessage("");
    setBusy(true);
    try {
      const bindings = acceptanceSnapshot(start, bundleAcceptance, () => buildBundleBindings(installation));
      if (start) setBundleAcceptance(bindings);
      const result = await acceptBusinessBundle(installation.installationId, bindings);
      setInstallation(result);
      setMessage(result.state === "accepted" ? tr(locale, "整包验收通过，所有生产单元已开放运行") : result.message ?? tr(locale, "整包验收已提交"));
      if (result.state === "accepted") onAccepted();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : tr(locale, "整包验收失败"));
    } finally {
      setBusy(false);
    }
  };
  const rollback = async () => {
    if (!installation?.installationId || busy) return;
    setBusy(true);
    try {
      const result = await rollbackBusinessBundle(installation.installationId);
      setInstallation(result);
      setMessage(tr(locale, "已回退本次导入"));
      onAccepted();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : tr(locale, "导入回退失败"));
    } finally {
      setBusy(false);
    }
  };
  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (importing && installation) void submitBundle(true);
    else void submit(!importing);
  };
  const title = action === "import" ? tr(locale, "导入业务包") : tr(locale, "买方验收");
  return (
    <aside className="context-drawer" aria-label={title}>
      <button className="icon-button" onClick={onClose} aria-label={tr(locale, "关闭详情")}>
        ×
      </button>
      <span className="eyebrow">{importing ? tr(locale, "业务包导入") : tr(locale, "买方验收向导")}</span>
      <h2>{title}</h2>
      {pendingCredentials && credential && file ? (
        <>
          <PassiveSecretRequestCard key={credential.id}
            secret={{
              id: credential.id,
              key: credential.name,
              configured: false,
              request: {
                id: credential.id,
                project_name: credential.projectName,
                purpose: tr(locale, "请仅为可信来源的业务包填写密钥。验证通过后，密钥会存入保险箱。若业务包含有该密钥的占位符，系统也会将密钥明文写回对应的正文、附件或数据库。能访问这些数据的人也可能看到密钥。"),
              },
            }}
            onValidateAndSave={(value) => saveCredential(file, pendingCredentials.installationId, credential.id, value)}
          />
          {credentialsExpired && <button type="button" className="secondary-button" onClick={() => {
            setPendingCredentials(undefined);
            setCredentialsExpired(false);
            setFile(undefined);
            setUpload(undefined);
          }}>{tr(locale, "重新选择业务包")}</button>}
          {pendingCredentials.credentials.length > 1 && <small>{tr(locale, "还有 {0} 项密钥待填写", pendingCredentials.credentials.length)}</small>}
        </>
      ) : <form className="intake-form" onSubmit={onSubmit}>
        {parametersPending && (parameterError ? (
          <div className="context-note" role="alert">
            {parameterError} <button type="button" className="text-button" onClick={() => setParameterReload((version) => version + 1)}>{t(locale, "recycleRetry")}</button>
          </div>
        ) : <div className="context-note" role="status">{tr(locale, "正在读取验收参数…")}</div>)}
        {bundleId && !installation ? (!message && <div role="status">{tr(locale, "正在读取业务包…")}</div>) : importing && !installation ? (
          <>
            <div className="file-picker-card package-file-picker">
              <div><strong>{tr(locale, "业务包 ZIP / TAR")}</strong>{file && <small>{file.name} · {(file.size / 1024 / 1024).toFixed(1)} MiB</small>}</div>
              <label className="secondary-button file-picker-button">{tr(locale, "选择文件")}<input className="visually-hidden-input" type="file" disabled={busy} accept=".zip,.tar,application/zip,application/x-tar" onChange={(event) => { setFile(event.target.files?.[0]); setUpload(undefined); setMessage(""); }} required /></label>
            </div>
            <small className="field-hint">{tr(locale, "重新选择同一业务包可继续未完成的导入。")}</small>
            {upload && <div role="status">
              <progress aria-label={tr(locale, "归档上传进度")} value={upload.offset} max={upload.size} />
              <span>{upload.offset === upload.size ? (busy ? tr(locale, "正在校验并导入…") : tr(locale, "上传完成")) : tr(locale, "已上传 {0}%", Math.floor(upload.offset / upload.size * 100))}</span>
            </div>}
          </>
        ) : importing && installation ? (
          <>
            <p>{tr(locale, "这次导入包含 {0} 个生产单元。请逐项配置资源和 Operator，全部完成后再启动整包验收。", installation.members.length)}</p>
            <div className="bundle-installation-state">
              <span className={`status-badge ${installation.state === "accepted" ? "good" : installation.state === "failed" ? "bad" : "warn"}`}>{statusLabel(installation.state, locale)}</span>
              {installation.installationId && <small className="mono">{tr(locale, "安装实例")} {installation.installationId}</small>}
            </div>
            <div className="bundle-member-list">
              {installation.members.map((member) => (
                <details className="wizard-step bundle-member-step" key={member.id} open>
                  <summary>
                    <strong>{member.name}</strong>
                    <small>{bundleSourceLabel(locale, member.sourceKind)} · {statusLabel(member.state, locale, tr(locale, "待配置"))}</small>
                  </summary>
                  {member.missing?.length ? <div className="context-note">{tr(locale, "待配置：")}{member.missing.join("、")}</div> : null}
                  {member.missing?.some((resource) => resource.startsWith("platform/")) &&
                    <div className="context-note">{tr(locale, "此归档省略了验收所需的数据。请从源工厂重新导出包含这些数据的归档，再导入。")}</div>}
                  {renderParameters(member.id)}
                  <label className="config-field">
                    <span>{tr(locale, "买方 Registry 绝对路径（可选）")}</span>
                    <input value={bundleRegistry[member.id] ?? ""} onChange={(event) => setBundleRegistry((current) => ({ ...current, [member.id]: event.target.value }))} />
                  </label>
                  <label className="config-field">
                    <span>{tr(locale, "Registry 端口物料 JSON（可选）")}</span>
                    <textarea value={bundleInputs[member.id] ?? ""} onChange={(event) => setBundleInputs((current) => ({ ...current, [member.id]: event.target.value }))} placeholder='{"input":"material://…"}' />
                  </label>
                  <label className="config-field">
                    <span>{tr(locale, "普通产线验收物料（每行一项）")}</span>
                    <textarea value={bundleRefs[member.id] ?? ""} onChange={(event) => setBundleRefs((current) => ({ ...current, [member.id]: event.target.value }))} placeholder="material://…" />
                  </label>
                  <small>{tr(locale, "项目密钥、连接器和 Operator Harness 需要在买方主机配置，密钥值不会写入业务包。")}</small>
                  {onOpenWorkarea && <button type="button" className="text-button" onClick={() => onOpenWorkarea(member.id)}>{tr(locale, "打开生产单元配置 Operator")}</button>}
                </details>
              ))}
            </div>
            {unconfiguredSecretCount > 0 && onOpenSecrets && <button type="button" className="text-button" onClick={onOpenSecrets}>{tr(locale, "打开项目资源配置（{0} 项待补充）", unconfiguredSecretCount)}</button>}
            {allowRegistryOverride && installation.installationId && installation.rollbackAvailable !== false && <button type="button" className="secondary-button" disabled={busy} onClick={() => void rollback()}>{tr(locale, "回退本次导入")}</button>}
          </>
        ) : (
          <>
            <p>{tr(locale, "请先在项目资源中配置此生产单元需要的凭据，随后启动买方验收运行以核验产线交付质量。")}</p>
            {systemId && renderParameters(systemId)}
            <div className="wizard-steps">
              <div className="wizard-step">
                <strong>{tr(locale, "步骤 1 · 核对项目凭据")}</strong>
                <small>
                  {unconfiguredSecretCount > 0 ? tr(locale, "当前还有 {0} 项待补充凭据", unconfiguredSecretCount) : tr(locale, "所需项目凭据均已就绪")}
                </small>
                {unconfiguredSecretCount > 0 && onOpenSecrets && (
                  <button type="button" className="text-button" onClick={onOpenSecrets}>
                    {tr(locale, "打开资源配置")}
                  </button>
                )}
              </div>
              {materials.length > 0 && (
                <div className="wizard-step">
                  <strong>{tr(locale, "步骤 2 · 勾选随包交付的验收物料（可选）")}</strong>
                  <div className="check-list">
                    {materials.slice(0, 8).map((mat) => {
                      const ref = mat.ref ?? `material://${mat.id}`;
                      return (
                        <label key={mat.id} className="config-field">
                          <span>
                            <input
                              type="checkbox"
                              checked={selectedRefs.includes(ref)}
                              onChange={(e) =>
                                setSelectedRefs((curr) => (e.target.checked ? [...curr, ref] : curr.filter((item) => item !== ref)))
                              }
                            />{" "}
                            {mat.title ?? mat.summary ?? mat.type}
                          </span>
                          <small className="mono">{ref}</small>
                        </label>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
            <details className="config-advanced" open={materials.length === 0}>
              <summary>{tr(locale, "高级验收参数与端口物料映射")}</summary>
              {allowRegistryOverride && (
                <label className="config-field">
                  <span>{tr(locale, "买方 Registry 绝对路径（可选）")}</span>
                  <input value={registry} onChange={(event) => setRegistry(event.target.value)} />
                </label>
              )}
              <label className="config-field">
                <span>{tr(locale, "Registry 端口物料（可选 JSON）")}</span>
                <textarea value={inputs} onChange={(event) => setInputs(event.target.value)} placeholder='{"input":"material://…"}' />
              </label>
              <label className="config-field">
                <span>{tr(locale, "普通产线验收物料（可选，每行一项）")}</span>
                <textarea value={businessInputs} onChange={(event) => setBusinessInputs(event.target.value)} placeholder="material://…" />
              </label>
            </details>
          </>
        )}
        <button className="primary-button" type="submit" disabled={busy || parametersPending || bundleFinished || (importing && !installation && !file)}>
          {busy ? tr(locale, "处理中…") : importing && installation ? tr(locale, "启动整包验收运行") : importing ? title : tr(locale, "启动验收运行")}
        </button>
        {importing && installation && (
          <button type="button" className="secondary-button" disabled={busy || bundleFinished || parametersPending} onClick={() => void submitBundle(false)}>{tr(locale, "检查验收结果")}</button>
        )}
        {!importing && (
          <button type="button" className="secondary-button" disabled={busy || parametersPending} onClick={() => void submit(false)}>
            {tr(locale, "检查验收结果")}
          </button>
        )}
      </form>}
      {message && (
        <div className="context-note" role="status">
          {message}
        </div>
      )}
    </aside>
  );
}

export function BusinessPackageExport({ systemId }: { systemId: string }) {
  const locale = useLocale();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const download = async () => {
    setBusy(true);
    setMessage("");
    try {
      await downloadBusinessPackage(systemId);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : tr(locale, "业务包导出失败"));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <button className="secondary-button" onClick={() => void download()} disabled={busy}>
        {busy ? t(locale, "factoryExporting") : tr(locale, "导出业务包")}
      </button>
      {message && (
        <span className="context-note" role="alert">
          {message}
        </span>
      )}
    </>
  );
}

export function BusinessBundleExport({ targets, locale }: { targets: BusinessBundleTarget[]; locale: Locale }) {
  const [busy, setBusy] = useState(false);
  const [receipt, setReceipt] = useState<{ summary?: BusinessBundleExportSummary; error?: string }>();
  const download = async () => {
    if (busy || !targets.length) return;
    setBusy(true);
    setReceipt(undefined);
    try {
      setReceipt({ summary: await downloadBusinessBundle(targets) });
    } catch (error) {
      setReceipt({ error: error instanceof Error ? error.message : t(locale, "factoryExportError") });
    } finally {
      setBusy(false);
    }
  };
  const summary = receipt?.summary;
  const message = receipt?.error ?? (summary
    ? formatMessage(locale, "factoryExportSummary", summary)
    : t(locale, "factoryExportDownloaded"));
  return (
    <>
      <button type="button" className="secondary-button" onClick={() => void download()} disabled={busy}>
        {busy ? t(locale, "factoryExporting") : formatMessage(locale, "factoryExportSelected", { count: targets.length })}
      </button>
      {receipt && <span className="context-note breakable factory-export-note" role={receipt.error ? "alert" : "status"}>{message}</span>}
    </>
  );
}
