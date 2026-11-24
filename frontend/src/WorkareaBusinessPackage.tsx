import { useState, type FormEvent } from "react";
import { acceptBusinessPackage, downloadBusinessPackage, importBusinessPackage } from "./api";

type PackagePanelProps = {
  action: "import" | "accept";
  systemId?: string;
  allowRegistryOverride?: boolean;
  onClose: () => void;
  onImported: (id: string) => void;
  onAccepted: () => void;
};

export function BusinessPackagePanel({ action, systemId, allowRegistryOverride, onClose, onImported, onAccepted }: PackagePanelProps) {
  const [file, setFile] = useState<File>();
  const [registry, setRegistry] = useState("");
  const [inputs, setInputs] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const importing = action === "import";
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setMessage("");
    setBusy(true);
    try {
      if (importing && file) {
        const result = await importBusinessPackage(file);
        onImported(result.system.id);
      } else if (!importing && systemId) {
        let kernelInputs: unknown;
        if (inputs.trim()) {
          try { kernelInputs = JSON.parse(inputs); }
          catch { setMessage("端口物料须为有效的 JSON 对象"); return; }
        }
        const result = await acceptBusinessPackage(systemId, {
          ...(registry.trim() ? { registry_root: registry.trim() } : {}),
          ...(kernelInputs === undefined ? {} : { kernel_inputs: kernelInputs }),
        });
        setMessage(`验收通过，已准入 ${result.admitted} 项物料`);
        onAccepted();
      }
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "业务包操作失败");
    } finally {
      setBusy(false);
    }
  };
  const title = importing ? "导入业务包" : "买方验收";
  return <aside className="context-drawer" aria-label={title}>
    <button className="icon-button" onClick={onClose} aria-label="关闭详情">×</button>
    <h2>{title}</h2>
    <form className="intake-form" onSubmit={submit}>
      {importing ? <label className="config-field"><span>业务包 TAR（最多 64 MiB）</span>
        <input type="file" accept=".tar,application/x-tar" onChange={(event) => setFile(event.target.files?.[0])} required />
      </label> : <>
        <p>请先在项目资源中配置此厂区需要的凭据。</p>
        {allowRegistryOverride && <label className="config-field"><span>买方 Registry 绝对路径（可选）</span>
          <input value={registry} onChange={(event) => setRegistry(event.target.value)} />
        </label>}
        <label className="config-field"><span>Registry 端口物料（可选 JSON）</span>
          <textarea value={inputs} onChange={(event) => setInputs(event.target.value)} placeholder='{"input":"material://…"}' />
        </label>
      </>}
      <button className="primary-button" type="submit" disabled={busy || (importing && !file)}>{busy ? "处理中…" : title}</button>
    </form>
    {message && <div className="context-note" role="status">{message}</div>}
  </aside>;
}

export function BusinessPackageExport({ systemId }: { systemId: string }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const download = async () => {
    setBusy(true);
    setMessage("");
    try { await downloadBusinessPackage(systemId); }
    catch (error) { setMessage(error instanceof Error ? error.message : "业务包导出失败"); }
    finally { setBusy(false); }
  };
  return <>
    <button className="secondary-button" onClick={() => void download()} disabled={busy}>{busy ? "正在导出…" : "导出业务包"}</button>
    {message && <span className="context-note" role="alert">{message}</span>}
  </>;
}
