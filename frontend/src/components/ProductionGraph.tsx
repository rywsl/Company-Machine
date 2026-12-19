import { tr, byLocale } from "../translations";
import { documentLocale, useLocale } from "../locale";
import { useEffect, useMemo, useState } from "react";
import { api } from "../api";
import type { Locale } from "../i18n";
import { statusLabel } from "../status-labels";
import type { FrozenDesign, Graph, GraphEdge, GraphNode, ProductionMachine, ProductionStation, ProductionView } from "../types";

/** Keep visual bindings separate from the graph used for editing, releases and runs.
 * A shared Machine has one visual occurrence per station, but one real ID. */
export function productionCanvas(graph: Graph, stacked = false): Graph {
  const view = graph.metadata?.productionView;
  if (graph.scope !== "workarea" || !view?.stations.length) return graph;
  const nodes: GraphNode[] = [];
  const bindings: GraphEdge[] = [];
  const outgoing = new Map<string, string>();
  const machines = new Map(view.machines.map(machine => [machine.id, machine]));
  const operators = new Map(graph.nodes.map(node => [node.id, node]));
  const level = new Map<string, number>();
  const rows = new Map<number, number>();
  // Dependencies, not declaration order, determine the stage columns.
  for (let i = 0; i < graph.nodes.length; i++) {
    let changed = false;
    for (const edge of graph.edges) {
      const next = (level.get(edge.source) ?? 0) + 1;
      if (next > (level.get(edge.target) ?? 0)) { level.set(edge.target, next); changed = true; }
    }
    if (!changed) break;
  }
  const ordered = stacked ? [...view.stations].sort((a, b) => (level.get(a.operatorId) ?? 0) - (level.get(b.operatorId) ?? 0)) : view.stations;
  for (const station of ordered) {
    const operator = operators.get(station.operatorId);
    if (!operator) continue;
    const machine = machines.get(station.machineId);
    const production = { station, machine, stacked };
    const col = level.get(operator.id) ?? 0;
    const row = rows.get(col) ?? 0;
    rows.set(col, row + 1);
    const x = stacked ? 60 : 60 + col * 614, y = 60 + (stacked ? nodes.length * 169 : row * 182);
    const occurrence = JSON.stringify(["machine", station.id, station.machineId]);
    nodes.push({ ...operator, production, position: { x, y }, status: station.operatorStatus ?? operator.status },
      { type: "machine", id: occurrence, group: graph.id, label: machine?.name ?? station.machineId,
        production, position: stacked ? { x, y: y + 169 } : { x: x + 292, y }, status: station.ready ? machine?.status : "blocked" });
    bindings.push({ id: "binding:" + occurrence, source: operator.id, target: occurrence, kind: "binding" });
    outgoing.set(operator.id, occurrence);
  }
  return { ...graph, nodes, edges: [...bindings, ...graph.edges.map(edge => ({
    ...edge, source: outgoing.get(edge.source) ?? edge.source,
  }))] };
}

export function useProductionCanvas(graph: Graph | null) {
  const [stacked, setStacked] = useState(() => window.matchMedia("(max-width: 720px)").matches);
  useEffect(() => {
    const media = window.matchMedia("(max-width: 720px)");
    const refresh = () => setStacked(media.matches);
    media.addEventListener("change", refresh);
    return () => media.removeEventListener("change", refresh);
  }, []);
  return useMemo(() => graph && productionCanvas(graph, stacked), [graph, stacked]);
}

export function ProductionCard({ node, tone }: { node: GraphNode; tone: string }) {
  const locale = useLocale();
  const { station, machine } = node.production!;
  const operator = node.type === "operator";
  const binding = node.operatorBinding;
  const title = operator ? station.operatorName ?? node.label : node.label;
  const purpose = operator ? station.purpose : station.problem ?? machine?.usage;
  const subtitle = operator ? [binding?.harnessRuntime, binding?.effectiveModel ?? binding?.model].filter(Boolean).join(" · ")
    : machine?.tools.join(" · ") || (machine?.kind === "browser" ? tr(locale, "网页工具") : "");
  return (
    <div className={`graph-node graph-node-${node.type} production-role`}>
      <div className="node-cap">
        <span className={`node-icon ${node.type}`}>{operator ? "O" : "M"}</span>
        <span className="node-type">{operator ? "Operator" : tr(locale, "主 Machine")}</span>
        <span className={`status-dot ${tone}`} />
      </div>
      <strong className="node-title" title={title}>{title}</strong>
      {purpose && <span className="node-secondary" title={purpose}>{purpose}</span>}
      {subtitle && <div className="node-meta" title={subtitle}>{subtitle}</div>}
    </div>
  );
}

const resourceLabels = byLocale((locale) => ({ machine: "Machine", browser_account: tr(locale, "浏览器账号"), secret: tr(locale, "凭据") }));
function Resources({ items }: { items: ProductionStation["resources"] }) {
  const locale = useLocale();
  if (!items.length) return null;
  return <ul>{items.map(item => <li key={item.name}>{resourceLabels[locale][item.kind]} · {item.name}
    {item.machineId && <small>{item.machineId}</small>}</li>)}</ul>;
}

function MachineInfo({ machine, locale }: { machine: ProductionMachine; locale: Locale }) {
  return <div className="production-machine-info">
    <strong>{machine.name} · {statusLabel(machine.status, locale)}</strong>
    <small>{machine.id}</small>
    {machine.usage && <p>{machine.usage}</p>}
    {!!machine.tools.length && <p>{tr(locale, "工具 ·")} {machine.tools.join("、")}</p>}
    {machine.version && <details className="production-version"><summary>{tr(locale, "源码版本")}</summary><small>{machine.version}</small></details>}
    <Resources items={machine.resources} />
  </div>;
}

type HistoricalStation = { unitId: string; primaryMachineId: string; primaryOperatorId: string;
  purpose: string; design?: ProductionStation["design"] };
type Releases = { activeReleaseId?: string; items: Array<{ id: string; publishedAt?: string;
  graph?: { productionArchitecture?: { units?: HistoricalStation[] } } }> };

export function stationHistory(releases: Releases, stationId: string) {
  return releases.items.flatMap(release => {
    if (!release.publishedAt || release.id === releases.activeReleaseId) return [];
    const unit = release.graph?.productionArchitecture?.units?.find(item => item.unitId === stationId);
    return unit ? [{ ...unit, id: release.id, publishedAt: release.publishedAt }] : [];
  });
}

function History({ systemId, station }: { systemId: string; station: ProductionStation }) {
  const locale = useLocale();
  const [open, setOpen] = useState(false);
  const [history, setHistory] = useState<ReturnType<typeof stationHistory>>();
  const [error, setError] = useState(false);
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    setHistory(undefined);
    setError(false);
    void api<Releases>(`/api/v1/business-systems/${encodeURIComponent(systemId)}/graph/releases`, { signal: controller.signal })
      .then(data => { if (!controller.signal.aborted) setHistory(stationHistory(data, station.id)); })
      .catch(() => { if (!controller.signal.aborted) setError(true); });
    return () => controller.abort();
  }, [open, systemId, station.id]);
  return <details onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>{tr(locale, "历史发布版本")}</summary>
    {error ? <p role="status">{tr(locale, "无法读取历史版本，请重新展开。")}</p> : !history ? <p>{tr(locale, "正在读取…")}</p> :
      !history.length ? <p>{tr(locale, "暂无该工位的历史发布版本。")}</p> : history.map(item => <section key={item.id}>
        <strong>{new Date(item.publishedAt).toLocaleString(locale)}</strong>
        <small>{tr(locale, "版本 ·")} {item.id}</small><p>{item.purpose}</p>
        <small>Operator · {item.primaryOperatorId}</small><small>{tr(locale, "当时的主 Machine ·")} {item.primaryMachineId}</small>
        {item.design && <Design design={item.design} />}
      </section>)}
  </details>;
}

export function RunDesign({ summary }: { summary: FrozenDesign }) {
  const locale = useLocale();
  return <details className="production-details">
    <summary>{tr(locale, "运行时的工位设计 ·")} {summary.name}</summary>
    <small>{tr(locale, "架构 ·")} {summary.revisionId}</small>
    <p>{summary.purpose}</p>
    {summary.design ? <Design design={summary.design} /> : <p>{summary.automation?.agentOnlyReason}</p>}
    <p>{tr(locale, "输入 ·")} {summary.inputs.map(input => input.portId).join("、") || tr(locale, "无需输入")}</p>
    {summary.outputs.map(output => <p key={output.portId}>{output.required ? tr(locale, "必交") : tr(locale, "选交")} · {output.portId}
      {output.requiredFiles?.length ? " · " + output.requiredFiles.join("、") : ""}</p>)}
  </details>;
}

function Design({ design }: { design: NonNullable<ProductionStation["design"]> }) {
  const locale = useLocale();
  return <dl>
    <dt>{tr(locale, "设计理由")}</dt><dd>{design.rationale}</dd>
    <dt>{tr(locale, "异常处理")}</dt><dd>{design.failurePolicy}</dd>
    <dt>{tr(locale, "验证方式")}</dt><dd>{design.validation}</dd>
    <dt>{tr(locale, "本版改动")}</dt><dd>{design.changeNote}</dd>
  </dl>;
}

export function acceptanceRules(rules: unknown[], locale = documentLocale()) {
  const labels: Record<string, string> = { criteria: tr(locale, "验收条件"), requiredFiles: tr(locale, "必交文件"), required_files: tr(locale, "必交文件"),
    reviewMachineId: tr(locale, "质检 Machine"), reviewTool: tr(locale, "质检工具"), quality: tr(locale, "质量") };
  const entries = rules.flatMap(rule => rule && typeof rule === "object" && !Array.isArray(rule)
    ? Object.entries(rule).filter(([key]) => key !== "required")
    : [["criteria", rule] as [string, unknown]]);
  return [...new Set(entries.map(([key, value]) =>
    `${labels[key] ?? key} · ${typeof value === "string" ? value : JSON.stringify(value)}`))];
}

export function ProductionDetails({ graph, view, node, locale }: {
  graph: Graph; view: ProductionView; node: GraphNode; locale: Locale;
}) {
  const { station, machine } = node.production!;
  const others = view.machines.filter(item => !view.stations.some(s => s.machineId === item.id));
  return <section className="production-details">
    <h3>{tr(locale, "工位职责")}</h3>
    <p>{station.purpose}</p>
    <small>Operator · {station.operatorName ?? station.operatorId}</small>
    {station.problem && <p className="context-note" role="status">{station.problem}</p>}
    <h3>{tr(locale, "当前主 Machine")}</h3>
    {machine ? <MachineInfo machine={machine} locale={locale} /> : <p>{station.machineId} {tr(locale, "· 无可见定义")}</p>}
    <h3>{tr(locale, "输入")}</h3>
    {station.inputs.length ? <ul>{station.inputs.map(input => <li key={input.id}>
      {input.label} · {input.required ? tr(locale, "必填") : tr(locale, "选填")}<small>{input.id} · {input.kind}</small>
    </li>)}</ul> : <p>{tr(locale, "无需输入")}</p>}
    <h3>{tr(locale, "输出与验收")}</h3>
    <ul>{station.outputs.map(output => <li key={output.id}>
      <strong>{output.label} · {output.required ? tr(locale, "必交") : tr(locale, "选交")}</strong>
      <small>{output.id} · {output.kind} · {output.phaseKey}</small>
      {acceptanceRules(output.acceptance, locale).map(rule => <p key={rule}>{rule}</p>)}
    </li>)}</ul>
    <h3>{tr(locale, "生效技能")}</h3>
    {station.skills.length ? <ul>{station.skills.map(skill => <li key={skill.name}>
      {skill.name}<small>{skill.version}</small></li>)}</ul> : <p>{tr(locale, "暂无生效技能")}</p>}
    {!!station.inactiveSkills?.length && <details>
      <summary>{tr(locale, "其他技能版本 · 未生效")}</summary>
      <ul>{station.inactiveSkills.map(skill => <li key={skill.version}>
        {skill.name}<small>{new Date(skill.createdAt).toLocaleString(locale)}</small><small>{skill.version}</small>
      </li>)}</ul>
    </details>}
    <h3>{tr(locale, "Operator 资源")}</h3>
    {station.resources.length ? <Resources items={station.resources} /> : <p>{tr(locale, "暂无资源绑定")}</p>}
    {others.length > 0 && <details><summary>{tr(locale, "系统内其他 Machine ·")} {others.length}</summary>
      {others.map(item => <MachineInfo key={item.id} machine={item} locale={locale} />)}
    </details>}
    <h3>{tr(locale, "工位设计")}</h3>
    <small>{tr(locale, "当前架构 ·")} {view.revisionId}</small>
    {station.design ? <Design design={station.design} /> : <p>{station.agentOnlyReason ?? tr(locale, "此版本未记录设计说明。")}</p>}
    <History key={String(graph.metadata?.graphReleaseId ?? view.revisionId) + station.id} systemId={graph.id} station={station} />
  </section>;
}
