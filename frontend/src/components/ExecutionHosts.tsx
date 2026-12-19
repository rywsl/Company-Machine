import { useEffect, useState } from "react";
import { api, ApiError } from "../api";
import { t, type Locale } from "../i18n";
import { tr } from "../translations";
import { post } from "./ForemanSessions";

import type { GraphNode } from "../types";
import { HostBindings } from "./HostBindings";

export type OwnerResource = { resourceId: string; scope: string; action: "harness.chat" | "harness.operator" | "git.read" | "git.fetch" | "git.push" | "browser.check" | "browser.operator"; ownerVersion: string };
export type Host = {
  current?: boolean; homeScope?: string;
  hostId: string; name: string; state: "ready" | "authorized" | "pending" | "draining" | "offline" | "incompatible" | "revoked";
  local: boolean; version: string; capability: {
    platform: string; arch: string; cpu: number; memoryMiB: number; bun: string; capabilities: string[];
    gpus: { id: string; memoryMiB: number; backend: string }[];
    ownerResources?: OwnerResource[];
  };
};
type Inventory = { items: Host[]; remote: boolean };
type Invitation = { invitation: string; expiresAt: number };

const hostPath = "/api/v1/hosts";
function hostState(locale: Locale, state: Host["state"]) {
  switch (state) {
    case "ready": return tr(locale, "就绪");
    case "authorized": return tr(locale, "已授权");
    case "pending": return tr(locale, "待处理");
    case "draining": return tr(locale, "排空中");
    case "revoked": return tr(locale, "已撤销");
    case "incompatible": return tr(locale, "不兼容");
    case "offline": return tr(locale, "离线");
    default: return tr(locale, "未知");
  }
}

export function hostActions(host: Pick<Host, "state" | "local">, remote: boolean) {
  const choices: ("approve" | "drain" | "resume" | "revoke")[] = [];
  if (!remote || host.state === "revoked") return choices;
  if (host.state === "pending") choices.push("approve");
  if (host.state === "ready" || host.state === "incompatible") choices.push("drain");
  if (host.state === "draining") choices.push("resume");
  if (!host.local) choices.push("revoke");
  return choices;
}
const actionTitle = { approve: "批准", drain: "排空", resume: "恢复", revoke: "撤销" } as const;

export function ExecutionHosts({ locale, spaces }: { locale: Locale; spaces: GraphNode[] }) {
  const [inventory, setInventory] = useState<Inventory>();
  const [revision, setRevision] = useState(0);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [invite, setInvite] = useState<Invitation>();
  const remote = inventory?.remote;
  useEffect(() => {
    const controller = new AbortController();
    api<Inventory>(hostPath, { signal: controller.signal }).then(data => {
      if (!controller.signal.aborted) setInventory(data);
    }).catch(cause => {
      if (controller.signal.aborted) return;
      if (cause instanceof ApiError && [401,403,404].includes(cause.status)) setInventory(undefined);
      else setError(cause.message);
    });
    const timer = remote && window.setTimeout(() => setRevision(n => n + 1), 15_000);
    return () => { controller.abort(); if (timer) window.clearTimeout(timer); };
  }, [revision, remote]);
  useEffect(() => {
    if (!invite) return;
    const timer = window.setTimeout(() => setInvite(undefined), Math.max(0, invite.expiresAt - Date.now()));
    return () => window.clearTimeout(timer);
  }, [invite]);
  const act = async (host?: Host, action?: string) => {
    if (busy || !remote) return;
    if (action === "revoke" && host && !window.confirm(tr(locale, "确认撤销主机 {0}？", host.name))) return;
    setError("");
    setBusy(true);
    try {
      if (host) {
        await post(hostPath + "/" + encodeURIComponent(host.hostId) + "/" + action);
        if (action === "approve") setInvite(undefined);
      } else setInvite(await post<Invitation>(hostPath + "/invitations"));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : tr(locale, "本地服务请求失败"));
    } finally {
      setRevision(n => n + 1);
      setBusy(false);
    }
  };
  if (!inventory && !error) return null;
  return <div className="execution-hosts" aria-label={tr(locale, "主机")}>
    {remote && <div className="session-actions">
      <strong>{tr(locale, "主机")}</strong>
      <button type="button" className="text-button" disabled={busy} onClick={() => void act()}>{tr(locale, "添加主机")}</button>
      <button type="button" className="text-button" disabled={busy} onClick={() => { setError(""); setRevision(n => n + 1); }}>{t(locale, "gatewayRefresh")}</button>
    </div>}
    {remote && invite && <div className="session-actions">
      <label>{tr(locale, "配对邀请")} <input readOnly value={invite.invitation} onFocus={event => event.target.select()} /></label>
      <small>{tr(locale, "有效期至 {0}", new Date(invite.expiresAt).toLocaleTimeString(locale))}</small>
      <button type="button" className="text-button" onClick={() => setInvite(undefined)}>{tr(locale, "关闭")}</button>
    </div>}
    {inventory?.items.filter(host => host.local || remote).map(host => {
      const cap = host.capability;
      return <div className="execution-host" data-state={host.state} key={host.hostId}>
        <div className="session-actions">
          <span>{(host.current ?? host.local) ? tr(locale, "本机") : host.name} · {hostState(locale, host.state)}</span>
          {hostActions(host, Boolean(remote)).map(action =>
            <button className="text-button" type="button" disabled={busy} key={action}
              onClick={() => void act(host, action)}>{tr(locale, actionTitle[action])}</button>)}
        </div>
        {remote && <details open={host.state === "pending"}>
          <summary>{tr(locale, "能力")}</summary>
          <code>{host.hostId}</code>
          <p>{cap.platform} · {cap.arch} · Bun {cap.bun} · CPU × {cap.cpu} · {cap.memoryMiB} MiB</p>
          {cap.gpus.map(gpu => <p key={gpu.id}>GPU {gpu.id} · {gpu.backend} · {gpu.memoryMiB} MiB</p>)}
          <p>{cap.capabilities.join(" · ")}</p>
        </details>}
        {remote && host.state !== "pending" && <HostBindings host={host} hosts={inventory.items} spaces={spaces} locale={locale}
          reload={()=>setRevision(n=>n+1)} />}
      </div>;
    })}
    {error && <p role="alert">{error}</p>}
  </div>;
}
