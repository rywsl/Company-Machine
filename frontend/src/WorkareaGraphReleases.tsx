import { useEffect, useState } from "react";
import { LoadingIndicator } from "./components/LoadingIndicator";
import type { ReactElement, ReactNode } from "react";
import { ApiError, api } from "./api";
import type { Graph, GraphNode } from "./types";

type DraftNode = { id: string; type: "operator" | "machine"; label?: string; position?: { x: number; y: number }; [key: string]: unknown };
type DraftEdge = { id?: string; source: string; target: string; kind?: string; condition?: string | null; [key: string]: unknown };
type DraftGraph = { nodes: DraftNode[]; edges: DraftEdge[]; [key: string]: unknown };
type InputChange = { runId: string; unitId: string; inputDigests: string[] };
type ShadowReport = {
  state: "passed" | "failed" | "not_performed";
  mode: "material_replay";
  sampleRunIds: string[];
  replayedUnits: number;
  uncoveredUnitIds: string[];
  omittedSampleUnitIds?: string[];
  issues: (InputChange & { reason: string })[];
  acceptedInputChanges?: InputChange[];
  reason?: string;
};
type OfflineShadow = {
  state: "passed" | "failed" | "not_performed";
  cases: { unitId: string; state: "passed" | "failed" | "not_performed"; reason?: string }[];
};
type Release = { id: string; status: string; baseReleaseId?: string; baseRevision: string; graph: DraftGraph; createdAt?: string; publishedAt?: string; shadow?: ShadowReport; offlineShadow?: OfflineShadow };
type ReleaseList = { activeReleaseId?: string | null; baseGraph?: DraftGraph; baseRevision: string; items: Release[]; canEdit?: boolean };
type BusinessUnit = { id: string; kind: "operator" | "machine"; name: string };
type Connection = { source: string; target: string };
export type GraphCanvasEditor = {
  graph: Graph;
  onConnect: (connection: Connection) => void;
  onReconnect: (id: string, connection: Connection) => void;
  onReturn: () => void;
  error: string;
};

function previewGraph(graph: Graph, draft: DraftGraph): Graph {
  const currentNodes = new Map(graph.nodes.map((node) => [node.id, node]));
  const nodeIds = new Set(draft.nodes.map(({ id }) => id));
  return {
    ...graph,
    nodes: draft.nodes.map(({ id, type, label, position }, index) => {
      const current = currentNodes.get(id);
      return {
        ...current, id, type, group: current?.group ?? graph.id,
        label: label ?? current?.label ?? id,
        position: position ?? current?.position ?? { x: 80 + index % 3 * 270, y: 80 + Math.floor(index / 3) * 150 },
      };
    }),
    edges: draft.edges.flatMap(({ source, target, kind, condition }, index) =>
      nodeIds.has(source) && nodeIds.has(target) ? [{ id: String(index), source, target, kind: kind ?? "material", condition }] : []),
  };
}

function fromProjection(graph: Graph): DraftGraph {
  return {
    nodes: graph.nodes.filter((node): node is GraphNode & { type: "operator" | "machine" } => node.type !== "workarea")
      .map(({ id, type, label, position }) => ({ id, type, label, position })),
    edges: graph.edges.map(({ id, source, target, kind, condition }) => ({ id, source, target, kind, condition })),
  };
}

export function graphForEditing(list: ReleaseList, units: BusinessUnit[]): DraftGraph | undefined {
  if (list.activeReleaseId) return list.items.find(({ id }) => id === list.activeReleaseId)?.graph;
  const base = list.baseGraph;
  if (!base) return;
  const byId = new Map(units.map(unit => [unit.id, unit]));
  return {
    nodes: base.nodes.map(node => {
      const unit = byId.get(node.id);
      return { ...node, type: unit?.kind ?? node.type, label: node.label ?? unit?.name };
    }),
    edges: base.edges,
  };
}

function edgeSignature(edge: DraftEdge): string {
  return [edge.source, edge.target, edge.kind ?? "material", edge.condition ?? ""].join("\n");
}

function nextEdgeId(edges: DraftEdge[]): string {
  const occupied = new Set(edges.map(({ id }) => id));
  let index = edges.length;
  while (occupied.has(`edge-${index}`)) index++;
  return `edge-${index}`;
}

function describeEdge(edge: DraftEdge): string {
  return `${edge.source} → ${edge.target}${edge.condition ? ` · ${edge.condition}` : ""}`;
}

function edgeDifference(before: DraftGraph, after: DraftGraph) {
  const previous = new Set(before.edges.map(edgeSignature));
  const next = new Set(after.edges.map(edgeSignature));
  return {
    added: after.edges.filter((edge) => !previous.has(edgeSignature(edge))),
    removed: before.edges.filter((edge) => !next.has(edgeSignature(edge))),
  };
}

function validate(graph: DraftGraph): string | undefined {
  if (!graph.nodes.length) return "至少添加一个运行单元。";
  const outgoing = new Map(graph.nodes.map(({ id }) => [id, [] as string[]]));
  const remaining = new Map(graph.nodes.map(({ id }) => [id, 0]));
  const signatures = new Set<string>();
  for (const edge of graph.edges) {
    if (!outgoing.has(edge.source) || !remaining.has(edge.target)) return "每条连接都需要选择有效的起点和终点。";
    const signature = edgeSignature(edge);
    if (signatures.has(signature)) return "同一条连接只能添加一次。";
    signatures.add(signature);
    outgoing.get(edge.source)!.push(edge.target);
    remaining.set(edge.target, remaining.get(edge.target)! + 1);
  }
  const ready = [...remaining].filter(([, count]) => count === 0).map(([id]) => id);
  for (let index = 0; index < ready.length; index++) {
    for (const target of outgoing.get(ready[index]) ?? []) {
      const predecessors = remaining.get(target)! - 1;
      remaining.set(target, predecessors);
      if (!predecessors) ready.push(target);
    }
  }
  return ready.length === graph.nodes.length ? undefined : "连接不能形成循环。";
}

export function WorkareaGraphReleases({ graph, positions, onPublished, children }: {
  graph: Graph;
  positions: Record<string, { x: number; y: number }>;
  onPublished: () => void;
  children: (controls: ReactNode, editor?: GraphCanvasEditor) => ReactElement;
}) {
  const base = `/api/v1/business-systems/${encodeURIComponent(graph.id)}`;
  const route = `${base}/graph/releases`;
  const [open, setOpen] = useState(false);
  const [editingCanvas, setEditingCanvas] = useState(false);
  const [canvasError, setCanvasError] = useState("");
  const [releases, setReleases] = useState<ReleaseList>();
  const [units, setUnits] = useState<BusinessUnit[]>([]);
  const [working, setWorking] = useState<DraftGraph>(() => fromProjection(graph));
  const [editRevision, setEditRevision] = useState<string>();
  const [selected, setSelected] = useState<string>();
  const [addUnit, setAddUnit] = useState("");
  const [offlineSamples, setOfflineSamples] = useState("");
  const [changed, setChanged] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [rollback, setRollback] = useState<Release>();
  const baseline = releases && graphForEditing(releases, units);
  const activeGraph = baseline ?? fromProjection(graph);
  const selectedRelease = releases?.items.find(({ id }) => id === selected);
  const shadow = changed ? undefined : (selectedRelease ?? releases?.items.find(({ id }) => id === releases.activeReleaseId))?.shadow;
  const offline = changed ? undefined : (selectedRelease ?? releases?.items.find(({ id }) => id === releases.activeReleaseId))?.offlineShadow;
  const unusedUnits = units.filter((unit) => !working.nodes.some(({ id }) => id === unit.id));
  const difference = edgeDifference(activeGraph, working);
  const defect = validate(working);
  const canEdit = releases?.canEdit === true && Boolean(baseline && releases.baseRevision);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    void Promise.all([
      api<ReleaseList>(route, { signal: controller.signal }),
      api<BusinessUnit[] | { items: BusinessUnit[] }>(`${base}/units`, { signal: controller.signal }),
    ]).then(([list, available]) => {
      if (controller.signal.aborted) return;
      setReleases(list);
      setEditRevision(list.baseRevision);
      const units = Array.isArray(available) ? available : available.items;
      setUnits(units);
      setWorking(graphForEditing(list, units) ?? fromProjection(graph));
    }).catch((cause) => {
      if (controller.signal.aborted) return;
      setError(cause instanceof ApiError && cause.status === 404 ? "当前服务未启用编排版本管理。" : cause instanceof Error ? cause.message : "无法读取编排版本。");
    });
    return () => controller.abort();
  }, [base, open, route]);

  const update = (next: DraftGraph) => {
    setWorking(next);
    setChanged(true);
    setNotice("");
  };
  const editConnection = (connection: Connection, index?: number) => {
    if (!canEdit || busy) return;
    const prior = index === undefined ? undefined : working.edges[index];
    if (prior?.source === connection.source && prior?.target === connection.target) return;
    if (index !== undefined && !prior) return;
    const edges = prior
      ? working.edges.map((edge, item) => item === index ? { ...edge, ...connection } : edge)
      : [...working.edges, { id: nextEdgeId(working.edges), kind: "material", ...connection }];
    const next = { ...working, edges };
    const error = validate(next);
    setCanvasError(error ?? "");
    if (!error) update(next);
  };
  const returnToReleases = () => {
    setEditingCanvas(false);
    setCanvasError("");
  };
  const editEdge = (index: number, patch: Partial<DraftEdge>) => update({
    ...working, edges: working.edges.map((edge, itemIndex) => itemIndex === index ? { ...edge, ...patch } : edge),
  });
  const editNode = (id: string, patch: Partial<DraftNode>) => update({
    ...working, nodes: working.nodes.map((node) => node.id === id ? { ...node, ...patch } : node),
  });
  const useRelease = (release?: Release) => {
    setSelected(release?.id);
    setEditRevision(release?.status === "draft" ? release.baseRevision : releases?.baseRevision);
    setWorking(release?.graph ?? activeGraph);
    setChanged(false);
    setOfflineSamples("");
    setNotice("");
    setRollback(undefined);
  };

  async function act(action: "save" | "publish" | "rollback", target?: Release, expectedInputChanges?: InputChange[]) {
    if (!canEdit || busy || (action === "save" && defect) || (action !== "save" && !target)) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const path = action === "save" ? route : `${route}/${encodeURIComponent(target!.id)}/${action}`;
      const draft = action === "save" ? { graph: working, expectedRevision: editRevision,
        ...(offlineSamples.trim() ? { offlineSamples: JSON.parse(offlineSamples) } : {}) } : undefined;
      const response = await api<Release | { release: Release }>(path, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(draft ?? (action === "rollback" ? { expectedRevision: editRevision } : { expectedInputChanges })),
      });
      const release = "release" in response ? response.release : response;
      setSelected(release.id);
      setWorking(release.graph);
      setChanged(false);
      setOfflineSamples("");
      setRollback(undefined);
      const list = await api<ReleaseList>(route);
      setReleases(list);
      // A second publisher may already have advanced the active graph during this request.
      if (action !== "save" && list.activeReleaseId === release.id) setEditRevision(list.baseRevision);
      setNotice(action === "save" ? "草案已保存。" : action === "publish" ? "版本已发布。" : "已从历史版本发布新的生效版本。");
      if (action !== "save") onPublished();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "编排版本操作失败。");
      if (cause instanceof ApiError && action === "publish" && target && cause.payload && typeof cause.payload === "object" && "shadow" in cause.payload) {
        const report = cause.payload.shadow as ShadowReport;
        setReleases((current) => current && { ...current, items: current.items.map((item) => item.id === target.id ? { ...item, shadow: report } : item) });
      }
    } finally { setBusy(false); }
  }

  async function runOffline(target: Release) {
    if (!canEdit || busy || changed) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const report = await api<OfflineShadow>(`${route}/${encodeURIComponent(target.id)}/shadow`, { method: "POST" });
      setReleases((current) => current && { ...current, items: current.items.map((item) => item.id === target.id ? { ...item, offlineShadow: report } : item) });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "离线影子执行失败。");
    } finally { setBusy(false); }
  }

  const toggle = () => {
    if (editingCanvas) { returnToReleases(); return; }
    if (open) { setOpen(false); return; }
    setReleases(undefined);
    setError("");
    setNotice("");
    setSelected(undefined);
    setOfflineSamples("");
    setRollback(undefined);
    setChanged(false);
    setOpen(true);
  };
  const controls = <>
    <button type="button" className="secondary-button" aria-expanded={open} onClick={toggle}>编排版本</button>
    {open && !editingCanvas && <aside className="context-drawer" aria-label="编排版本">
      <button type="button" className="icon-button" aria-label="关闭编排版本" disabled={busy} onClick={() => setOpen(false)}>×</button>
      <h2>编排版本</h2>
      {(error || notice) && <div className="context-note" role="status">{error || notice}</div>}
      {!releases && !error && <LoadingIndicator label="正在读取编排版本…" />}
      {releases && <>
        <label className="config-field"><span>版本</span><select value={selected ?? ""} disabled={busy} onChange={(event) => useRelease(releases.items.find(({ id }) => id === event.target.value))}>
          <option value="">当前生效编排</option>
          {releases.items.map((release) => <option key={release.id} value={release.id}>
            {release.id === releases.activeReleaseId ? "生效" : release.status === "draft" ? "草案" : "历史"} · {release.publishedAt ?? release.createdAt ?? release.id}
          </option>)}
        </select></label>
        {canEdit && <button type="button" className="secondary-button" disabled={busy || working.nodes.length < 2} onClick={() => setEditingCanvas(true)}>在画布编辑连接</button>}
        <details className="detail-collapse" open><summary>运行单元和坐标</summary>
          {working.nodes.map((node) => <fieldset key={node.id} className="config-advanced" disabled={!canEdit || busy}>
            <legend>{node.type === "machine" ? "Machine" : "Operator"} · {node.id}</legend>
            <label className="config-field"><span>名称</span><input value={node.label ?? node.id} onChange={(event) => editNode(node.id, { label: event.target.value })} /></label>
            <div className="config-grid">
              <label className="config-field"><span>横坐标</span><input type="number" value={node.position?.x ?? 0} onChange={(event) => editNode(node.id, { position: { x: Number(event.target.value), y: node.position?.y ?? 0 } })} /></label>
              <label className="config-field"><span>纵坐标</span><input type="number" value={node.position?.y ?? 0} onChange={(event) => editNode(node.id, { position: { x: node.position?.x ?? 0, y: Number(event.target.value) } })} /></label>
            </div>
            <button type="button" className="text-button" onClick={() => update({ ...working, nodes: working.nodes.filter(({ id }) => id !== node.id), edges: working.edges.filter(({ source, target }) => source !== node.id && target !== node.id) })}>从草案移除</button>
          </fieldset>)}
          <div className="config-actions">
            <label className="config-field"><span>可添加单元</span><select value={addUnit} onChange={(event) => setAddUnit(event.target.value)} disabled={!canEdit || busy}>
              <option value="">选择已有项目单元</option>
              {unusedUnits.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
            </select></label>
            <button type="button" className="secondary-button" disabled={!canEdit || busy || !unusedUnits.some(({ id }) => id === addUnit)} onClick={() => {
              const unit = unusedUnits.find(({ id }) => id === addUnit);
              if (!unit) return;
              update({ ...working, nodes: [...working.nodes, { id: unit.id, type: unit.kind, label: unit.name }] });
              setAddUnit("");
            }}>添加单元</button>
            {Object.keys(positions).length > 0 && <button type="button" className="secondary-button" disabled={!canEdit || busy} onClick={() => update({
              ...working, nodes: working.nodes.map((node) => positions[node.id] ? { ...node, position: positions[node.id] } : node),
            })}>采用当前画布坐标</button>}
          </div>
        </details>
        <details className="detail-collapse" open><summary>依赖连接</summary>
          {working.edges.map((edge, index) => <fieldset key={edge.id ?? index} className="config-advanced" disabled={!canEdit || busy}>
            <legend>{describeEdge(edge)}</legend>
            <div className="config-grid">
              <label className="config-field"><span>起点</span><select value={edge.source} onChange={(event) => editEdge(index, { source: event.target.value })}>
                <option value="">请选择</option>{working.nodes.map(({ id, label }) => <option key={id} value={id}>{label ?? id}</option>)}</select></label>
              <label className="config-field"><span>终点</span><select value={edge.target} onChange={(event) => editEdge(index, { target: event.target.value })}>
                <option value="">请选择</option>{working.nodes.map(({ id, label }) => <option key={id} value={id}>{label ?? id}</option>)}</select></label>
            </div>
            <label className="config-field"><span>连接类型</span><select value={edge.kind ?? "material"} onChange={(event) => editEdge(index, { kind: event.target.value })}>
              {!["material", "condition", "default"].includes(edge.kind ?? "material") && <option value={edge.kind}>{edge.kind}</option>}
              <option value="material">物料</option><option value="condition">条件</option><option value="default">默认</option>
            </select></label>
            <label className="config-field"><span>条件标注</span><input value={edge.condition ?? ""} onChange={(event) => editEdge(index, { condition: event.target.value || null })} /></label>
            <button type="button" className="text-button" onClick={() => update({ ...working, edges: working.edges.filter((_, itemIndex) => itemIndex !== index) })}>移除连接</button>
          </fieldset>)}
          <button type="button" className="secondary-button" disabled={!canEdit || busy || working.nodes.length < 2} onClick={() => update({
            ...working, edges: [...working.edges, { id: nextEdgeId(working.edges), source: "", target: "", kind: "material" }],
          })}>添加连接</button>
        </details>
        <details className="detail-collapse" open><summary>相对于生效版本的连接变化</summary>
          {difference.added.length === 0 && difference.removed.length === 0 ? <p>连接没有变化。</p> : <ul className="check-list">
            {difference.added.map((edge) => <li key={`add-${edgeSignature(edge)}`}>新增 {describeEdge(edge)}</li>)}
            {difference.removed.map((edge) => <li key={`remove-${edgeSignature(edge)}`}>移除 {describeEdge(edge)}</li>)}
          </ul>}
        </details>
        {shadow && <details className="detail-collapse" open><summary>物料回放 · {shadow.state === "passed" ? "通过" : shadow.state === "failed" ? "失败" : "未完成验证"}</summary>
          <p>{shadow.reason === "no_completed_runs" ? "暂无已完成运行可作样本。" :
            shadow.reason === "no_material_samples" ? "已完成运行缺少可回放的封存物料。" :
              `已回放 ${shadow.sampleRunIds.length} 个运行样本、${shadow.replayedUnits} 次工位执行记录。`}</p>
          {shadow.uncoveredUnitIds.length > 0 && <p>未覆盖工位 {shadow.uncoveredUnitIds.map((id) => working.nodes.find((node) => node.id === id)?.label ?? id).join("、")}</p>}
          {shadow.omittedSampleUnitIds && <p>样本中有产出的移除工位 {shadow.omittedSampleUnitIds.map((id) => activeGraph.nodes.find((node) => node.id === id)?.label ?? id).join("、")}</p>}
          {shadow.issues.length > 0 && <ul className="check-list">
            {shadow.issues.map(({ runId, unitId, reason }) => <li key={`${runId}:${unitId}:${reason}`}>{working.nodes.find(({ id }) => id === unitId)?.label ?? unitId} {reason === "material_inputs_changed" ? "的物料输入发生变化" : "的预期物料变化未匹配"} · 样本 {runId}</li>)}
          </ul>}
          {shadow.acceptedInputChanges && <p>已记录 {shadow.acceptedInputChanges.length} 项预期物料变化。相应工位输出仍待验证。</p>}
        </details>}
        <details className="detail-collapse"><summary>离线 Harness 样本</summary>
          <label className="config-field"><span>工位样本 JSON</span><textarea value={offlineSamples} disabled={!canEdit || busy} onChange={(event) => {
            setOfflineSamples(event.target.value);
            setChanged(true);
          }} rows={4} /></label>
          {offline && <ul className="check-list">{offline.cases.map(({ unitId, state, reason }) =>
            <li key={unitId}>{working.nodes.find(({ id }) => id === unitId)?.label ?? unitId} · {state === "passed" ? "通过" : state === "failed" ? "失败" : "待执行"}{reason ? ` · ${reason}` : ""}</li>
          )}</ul>}
          {canEdit && selectedRelease && <button type="button" className="secondary-button" disabled={busy || changed} onClick={() => void runOffline(selectedRelease)}>运行离线样本</button>}
        </details>
        {defect && <div className="context-note">{defect}</div>}
        {canEdit && <div className="config-actions">
          <button type="button" className="secondary-button" disabled={busy || Boolean(defect) || (!changed && Boolean(selectedRelease))} onClick={() => void act("save")}>保存新草案</button>
          {selectedRelease?.status === "draft" && <button type="button" className="primary-button" disabled={busy || changed || Boolean(defect)} onClick={() => {
            const changes = shadow?.issues.filter(({ reason }) => reason === "material_inputs_changed").map(({ runId, unitId, inputDigests }) => ({ runId, unitId, inputDigests }));
            void act("publish", selectedRelease, changes?.length ? changes : undefined);
          }}>{shadow?.issues.some(({ reason }) => reason === "material_inputs_changed") ? "发布并采用所列物料变化" : "发布所选草案"}</button>}
          {selectedRelease && selectedRelease.status !== "draft" && selectedRelease.id !== releases.activeReleaseId && <button type="button" className="secondary-button" disabled={busy || changed} onClick={() => setRollback(selectedRelease)}>选择回滚</button>}
        </div>}
        {rollback && <div className="context-note">将历史版本 {rollback.id} 发布为新的生效版本。
          <button type="button" className="text-button" disabled={busy} onClick={() => void act("rollback", rollback)}>确认回滚</button>
          <button type="button" className="text-button" onClick={() => setRollback(undefined)}>取消</button>
        </div>}
      </>}
    </aside>}
  </>;
  const editor = open && editingCanvas && canEdit ? {
    graph: previewGraph(graph, working),
    onConnect: editConnection,
    onReconnect: (id: string, connection: Connection) => editConnection(connection, Number(id)),
    onReturn: returnToReleases,
    error: canvasError,
  } : undefined;
  return children(controls, editor);
}
