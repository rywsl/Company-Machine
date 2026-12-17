import { useEffect, useState } from "react";
import { getLocalHarnesses, installHarnessAdapter, upgradeHarness, type LocalHarnessStatus } from "../api";

export function useLocalHarnesses(localIds: string) {
  const [revision, setRevision] = useState(0);
  const [checking, setChecking] = useState(false);
  const [records, setRecords] = useState<Record<string, LocalHarnessStatus>>({});
  const [error, setError] = useState("");
  useEffect(() => {
    if (!localIds) return;
    const controller = new AbortController();
    const { signal } = controller;
    setChecking(true);
    setError("");
    void getLocalHarnesses(signal).then(result => {
      if (!signal.aborted) setRecords(Object.fromEntries(result.harnesses.map(item => [item.runtime, item])));
    }).catch(reason => {
      if (!signal.aborted) setError(reason instanceof Error ? reason.message : "检测失败");
    }).finally(() => {
      if (!signal.aborted) setChecking(false);
    });
    return () => controller.abort();
  }, [localIds, revision]);
  return { records, error, checking, refresh: () => setRevision(value => value + 1) };
}

const sources = { host: "使用本机程序", managed: "使用已下载的运行包", mixed: "使用本机程序和已下载的 ACP 适配器" };
const labels = { ready: "已安装", missing: "未安装", missing_adapter: "缺少 ACP", blocked: "配置异常" };

export function HarnessMaintenance({ runtime, name, local, inspection, disabled, onUpgraded }: {
  runtime: string;
  name: string;
  local: boolean;
  inspection: ReturnType<typeof useLocalHarnesses>;
  disabled: boolean;
  onUpgraded: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ error?: boolean; text: string }>();
  const item = inspection.records[runtime];
  const checking = local && inspection.checking;
  const missing = item?.state === "missing" || item?.state === "missing_adapter";
  const action = async () => {
    if (busy || disabled) return;
    setBusy(true);
    setResult(undefined);
    try {
      if (local) {
        const installed = await installHarnessAdapter(runtime);
        if (!installed.ok || installed.status?.state !== "ready") throw new Error("下载后未检测到可用程序");
        inspection.refresh();
      } else {
        const upgraded = await upgradeHarness(runtime);
        const versions = Object.entries(upgraded.versions).map(([pkg, version]) =>
          (pkg.includes("acp") ? "ACP " : "") + version);
        setResult({ text: "已升级 " + versions.join(" · ") });
        void onUpgraded().catch(() => setResult({ text: "已升级，请刷新查看新配置" }));
      }
    } catch (error) {
      setResult({ error: true, text: error instanceof Error ? error.message : local ? "下载失败" : "升级失败" });
    } finally {
      setBusy(false);
    }
  };
  const problem = local && !checking && (inspection.error || item?.message);
  const message = problem || result?.text;
  return <div className="harness-maintenance" aria-busy={busy || checking}>
    <div className="harness-maintenance-actions">
      {local && <>
        <span className={item?.state === "ready" && !inspection.error ? "is-installed" : ""}
          title={item?.source ? sources[item.source] : undefined} role="status">
          {checking ? "检测中…" : inspection.error || !item ? "检测失败" : labels[item.state]}
        </span>
        {missing && !inspection.error &&
          <button type="button" className="secondary-button" disabled={disabled || busy || checking}
            aria-label={"下载 " + name + (item.state === "missing_adapter" ? " ACP 适配器" : "")} onClick={() => void action()}>
            {busy ? "下载中…" : "下载"}
          </button>}
        <button type="button" className="harness-refresh" aria-label={"重新检测 " + name} title="重新检测本机 Harness"
          disabled={busy || checking} onClick={() => { setResult(undefined); inspection.refresh(); }}>
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M20 11a8 8 0 1 0-2.1 6.4M20 5v6h-6" />
          </svg>
        </button>
      </>}
      {!local && <button type="button" className="secondary-button" disabled={disabled || busy}
        aria-label={name + " 升级到最新版"} onClick={() => void action()}>
        {busy ? "升级中…" : "升级到最新版"}
      </button>}
    </div>
    {message && <small role="status" className={problem || result?.error ? "is-error" : "is-installed"}>{message}</small>}
  </div>;
}
