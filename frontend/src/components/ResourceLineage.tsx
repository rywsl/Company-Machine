import { useEffect, useState } from "react";
import { api, ApiError } from "../api";
import { t, type Locale } from "../i18n";
import { tr } from "../translations";

type Edge = { source_id: string; target_id: string; relation: string };
type Resource = { resource_id: string; head_id: string; generation: number };
type Allocation = {
  spec: { taskId: string; runId?: string; machineId?: string; scope: string };
  authority?: { hostId: string; nodeId: string; attempt: number };
};
type Details = { id: string; version?: string; edges: Edge[]; allocations: Allocation[] };

async function lookup(id: string, signal: AbortSignal, businessId?: string): Promise<Details> {
  const getEdges = async (resourceId: string) =>
    (await api<{ edges: Edge[] }>("/api/v1/lineage?resourceId=" + encodeURIComponent(resourceId), { signal })).edges;
  const runId = id.startsWith("run:") ? id.slice(4) : undefined;
  const edges = await getEdges(id);
  if (runId && businessId) {
    const version = edges.find(edge => edge.relation === "frozen" && edge.target_id === id && edge.source_id.startsWith("release:"))?.source_id.slice(8);
    const result = await api<{ items: Allocation[] }>("/api/v1/allocations?runId=" + encodeURIComponent(runId), { signal });
    const allocations = result.items.filter(row => row.spec.runId === runId && row.spec.scope === businessId && row.authority);
    return { id, version, edges, allocations };
  }
  if (id.startsWith("project:")) {
    const result = await api<{ resources: Resource[] }>("/api/v1/resources", { signal });
    const head = result.resources.find(row => row.resource_id === id);
    if (head) edges.push(...await getEdges(head.head_id));
    return { id, version: head?.head_id, edges, allocations: [] };
  }
  return { id, version: edges.find(edge => edge.relation === "implementation" && edge.target_id === id)?.source_id, edges, allocations: [] };
}

export function ResourceLineage({ id, businessId, locale }: {id: string; businessId?: string; locale: Locale}) {
  const [open, setOpen] = useState(false);
  const [revision, setRevision] = useState(0);
  const [details, setDetails] = useState<Details>();
  const [error, setError] = useState("");
  const [hidden, setHidden] = useState(false);
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    setError("");
    lookup(id, controller.signal, businessId).then(data => {
      if (!controller.signal.aborted) setDetails(data);
    }).catch(cause => {
      if (controller.signal.aborted) return;
      if (cause instanceof ApiError && [401,403].includes(cause.status)) setHidden(true);
      else setError(cause.message);
    });
    return () => controller.abort();
  }, [id, businessId, open, revision]);
  if (hidden) return null;
  return <details className="resource-lineage" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>{tr(locale, "版本")} · {tr(locale, "血缘")}{id.startsWith("run:") && " · " + tr(locale, "执行位置")}</summary>
    {open && <>
      <button type="button" className="text-button" onClick={() => setRevision(n => n + 1)}>{t(locale, "gatewayRefresh")}</button>
      {error ? <p role="alert">{error}</p> : details?.id === id ? <>
        <div className="context-line"><span>{tr(locale, "版本")}</span><strong>{details.version ?? tr(locale, "未知")}</strong></div>
        {id.startsWith("run:") && <div className="context-line"><span>{tr(locale, "执行位置")}</span>
          {!details.allocations.length && <strong>{tr(locale, "未知")}</strong>}
          <div>{details.allocations.map(({spec, authority}) =>
            <p key={spec.taskId}><strong>{spec.machineId ?? spec.taskId}</strong> · {authority?.hostId} / {authority?.nodeId} · #{authority?.attempt}</p>)}</div>
        </div>}
        {details.edges.length ? <ul>{details.edges.map(edge =>
          <li key={JSON.stringify(edge)}><code>{edge.source_id}</code> → <code>{edge.target_id}</code> · <small>{edge.relation}</small></li>)}</ul>
          : <p>{tr(locale, "暂无记录")}</p>}
      </> : <span role="status">…</span>}
    </>}
  </details>;
}
