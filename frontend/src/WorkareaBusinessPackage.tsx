import { useState, type FormEvent } from "react";
import { acceptBusinessPackage, downloadBusinessPackage, importBusinessPackage } from "./api";
import type { AssetRecord } from "./types";

type PackagePanelProps = {
  action: "import" | "accept";
  systemId?: string;
  allowRegistryOverride?: boolean;
  materials?: AssetRecord[];
  unconfiguredSecretCount?: number;
  onOpenSecrets?: () => void;
  onClose: () => void;
  onImported: (id: string) => void;
  onAccepted: () => void;
};

export function BusinessPackagePanel({
  action,
  systemId,
  allowRegistryOverride,
  materials = [],
  unconfiguredSecretCount = 0,
  onOpenSecrets,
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
  const importing = action === "import";
  const pendingText = {
    not_started: "尚未启动验收",
    queued: "验收已排队",
    running: "验收运行中",
    completed: "验收运行已完成",
    failed: "验收运行失败",
    cancelled: "验收运行已取消",
  };
  const submit = async (start: boolean) => {
    setMessage("");
    setBusy(true);
    try {
      if (importing && file) {
        const result = await importBusinessPackage(file);
        onImported(result.system.id);
      } else if (!importing && systemId) {
        let kernelInputs: unknown;
        if (inputs.trim()) {
          try {
            kernelInputs = JSON.parse(inputs);
          } catch {
            setMessage("端口物料须为有效的 JSON 对象");
            return;
          }
        }
        const manualRefs = businessInputs
          .split("\n")
          .map((ref) => ref.trim())
          .filter(Boolean);
        const refs = [...new Set([...selectedRefs, ...manualRefs])];
        const result = await acceptBusinessPackage(systemId, {
          ...(registry.trim() ? { registry_root: registry.trim() } : {}),
          ...(kernelInputs === undefined ? {} : { kernel_inputs: kernelInputs }),
          ...(refs.length ? { inputs: refs } : {}),
          ...(start ? { run_key: crypto.randomUUID() } : {}),
        });
        if (result.state === "accepted") {
          setMessage(`验收通过，已准入 ${result.admitted} 项物料`);
          onAccepted();
        } else {
          setMessage(result.runId ? `${pendingText[result.runStatus]}（${result.runId}）` : pendingText[result.runStatus]);
        }
      }
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "业务包操作失败");
    } finally {
      setBusy(false);
    }
  };
  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void submit(!importing);
  };
  const title = importing ? "导入业务包" : "买方验收";
  return (
    <aside className="context-drawer" aria-label={title}>
      <button className="icon-button" onClick={onClose} aria-label="关闭详情">
        ×
      </button>
      <span className="eyebrow">{importing ? "TURNKEY PACKAGE IMPORT" : "BUYER ACCEPTANCE WIZARD"}</span>
      <h2>{title}</h2>
      <form className="intake-form" onSubmit={onSubmit}>
        {importing ? (
          <>
            <p>导入可移植的 .mao.tar 商业业务包。系统将在单一事务内重建项目、Operator/Machine、DAG 与 CAS 物料闭包。</p>
            <div className="file-picker-card package-file-picker">
              <div><strong>业务包 TAR</strong><small>{file ? `${file.name} · ${(file.size / 1024 / 1024).toFixed(1)} MiB` : "最多 64 MiB，点击选择文件"}</small></div>
              <label className="secondary-button file-picker-button">选择文件<input className="visually-hidden-input" type="file" accept=".tar,application/x-tar" onChange={(event) => setFile(event.target.files?.[0])} required /></label>
            </div>
          </>
        ) : (
          <>
            <p>请先在项目资源中配置此厂区需要的凭据，随后启动买方验收运行以核验产线交付质量。</p>
            <div className="wizard-steps">
              <div className="wizard-step">
                <strong>步骤 1 · 核对项目凭据</strong>
                <small>
                  {unconfiguredSecretCount > 0 ? `当前还有 ${unconfiguredSecretCount} 项待补充凭据` : "所需项目凭据均已就绪"}
                </small>
                {unconfiguredSecretCount > 0 && onOpenSecrets && (
                  <button type="button" className="text-button" onClick={onOpenSecrets}>
                    打开资源配置
                  </button>
                )}
              </div>
              {materials.length > 0 && (
                <div className="wizard-step">
                  <strong>步骤 2 · 勾选随包交付的验收物料（可选）</strong>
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
              <summary>高级验收参数与端口物料映射</summary>
              {allowRegistryOverride && (
                <label className="config-field">
                  <span>买方 Registry 绝对路径（可选）</span>
                  <input value={registry} onChange={(event) => setRegistry(event.target.value)} />
                </label>
              )}
              <label className="config-field">
                <span>Registry 端口物料（可选 JSON）</span>
                <textarea value={inputs} onChange={(event) => setInputs(event.target.value)} placeholder='{"input":"material://…"}' />
              </label>
              <label className="config-field">
                <span>普通产线验收物料（可选，每行一项）</span>
                <textarea value={businessInputs} onChange={(event) => setBusinessInputs(event.target.value)} placeholder="material://…" />
              </label>
            </details>
          </>
        )}
        <button className="primary-button" type="submit" disabled={busy || (importing && !file)}>
          {busy ? "处理中…" : importing ? title : "启动验收运行"}
        </button>
        {!importing && (
          <button type="button" className="secondary-button" disabled={busy} onClick={() => void submit(false)}>
            检查验收结果
          </button>
        )}
      </form>
      {message && (
        <div className="context-note" role="status">
          {message}
        </div>
      )}
    </aside>
  );
}

export function BusinessPackageExport({ systemId }: { systemId: string }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const download = async () => {
    setBusy(true);
    setMessage("");
    try {
      await downloadBusinessPackage(systemId);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "业务包导出失败");
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <button className="secondary-button" onClick={() => void download()} disabled={busy}>
        {busy ? "正在导出…" : "导出业务包"}
      </button>
      {message && (
        <span className="context-note" role="alert">
          {message}
        </span>
      )}
    </>
  );
}
