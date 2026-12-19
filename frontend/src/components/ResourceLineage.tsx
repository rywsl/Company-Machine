import { useEffect, useState } from "react";
import { api, ApiError } from "../api";
import { t, type Locale } from "../i18n";
import { tr } from "../translations";
import { lineageNode, lineageQuery, lineageRelation, lineageVersion, type LineagePage } from "../lineage";

type Resource = { resource_id: string; head_id: string; generation: number };
type Allocation = {
  spec: { taskId: string; runId?: string; machineId?: string; scope: string };
  authority?: { hostId: string; nodeId: string; attempt: number };
};
type Details = LineagePage & { id: string; version?: string; allocations: Allocation[] };

async function lookup(id: string, signal: AbortSignal, businessId?: string): Promise<Details> {
  const getEdges = (resourceId: string) => api<LineagePage>(lineageQuery(resourceId), { signal });
  const runId = id.startsWith("run:") ? id.slice(4) : undefined;
  const page = await getEdges(id);
  if (runId && businessId) {
    const version = lineageVersion(id,page);
    const result = await api<{ items: Allocation[] }>("/api/v1/allocations?runId=" + encodeURIComponent(runId), { signal });
    const allocations = result.items.filter(row => row.spec.runId === runId && row.spec.scope === businessId && row.authority);
    return { ...page, id, version, allocations };
  }
  if (id.startsWith("project:")) {
    const result = await api<{ resources: Resource[] }>("/api/v1/resources", { signal });
    const head = result.resources.find(row => row.resource_id === id);
    if (head) {
      const history=await getEdges(head.head_id);
      page.edges=[...new Map([...page.edges,...history.edges].map(edge=>[JSON.stringify(edge),edge])).values()];
      page.truncated ||= history.truncated;
    }
    return { ...page, id, version: head?.head_id, allocations: [] };
  }
  return { ...page, id, version: lineageVersion(id,page), allocations: [] };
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
    setDetails(undefined);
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
          <li key={JSON.stringify(edge)}><code title={edge.source_id}>{lineageNode(edge.source_id,locale)}</code> → <code title={edge.target_id}>{lineageNode(edge.target_id,locale)}</code> · <small>{lineageRelation(edge.relation,locale)}</small></li>)}</ul>
          : <p>{tr(locale, "暂无记录")}</p>}
        {details.truncated && <small role="status">{lineageRelation("partial",locale)}</small>}
      </> : <span role="status">…</span>}
    </>}
  </details>;
}
