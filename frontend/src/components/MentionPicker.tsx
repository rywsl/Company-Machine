import { tr } from "../translations";
import { documentLocale } from "../locale";
import { useEffect, useMemo, useState, type ReactElement } from "react";
import { getMentions } from "../api";
import type { WebScope } from "../api";
import type { Locale } from "../i18n";
import { statusLabel } from "../status-labels";
import type { AssetRecord, ContextReference, Graph, EventRecord, MentionNode } from "../types";
import { referenceKindLabel } from "./ReferenceChipBar";

type MentionTreeNode = {
  ref: ContextReference;
  children?: MentionTreeNode[];
  capabilities?: string[];
};

function nodeKey(node: MentionTreeNode): string {
  return `${node.ref.kind}:${node.ref.id}`;
}

function nodeMatches(node: MentionTreeNode, query: string): boolean {
  if (!query) return true;
  const text = `${node.ref.label} ${node.ref.summary ?? ""}`.toLowerCase();
  return text.includes(query) || Boolean(node.children?.some((child) => nodeMatches(child, query)));
}

function hasMatchingChild(node: MentionTreeNode, query: string): boolean {
  return Boolean(query && node.children?.some((child) => nodeMatches(child, query)));
}

function renderNode(
  node: MentionTreeNode,
  onSelect: (ref: ContextReference) => void,
  query: string,
  expanded: Set<string>,
  onToggle: (key: string) => void,
  presentation: { locale: Locale; statusByKey: Map<string, string> },
  depth = 0,
): ReactElement {
  if (!nodeMatches(node, query)) return <></>;
  const key = nodeKey(node);
  const { locale, statusByKey } = presentation;
  const summary = node.ref.summary;
  const branch = Boolean(node.children?.length);
  const open = branch && (expanded.has(key) || hasMatchingChild(node, query));
  const selectable = node.capabilities?.includes("ask") || node.capabilities?.includes("inspect");
  return (
    <div className="mention-tree-node" key={key} style={{ marginLeft: depth * 10 }}>
      <div className={`mention-option-row ${branch ? "is-branch" : "is-leaf"}`}>
        {branch ? (
          <button
            type="button"
            className="mention-expand"
            aria-label={open ? tr(locale, "收起 {0}", node.ref.label) : tr(locale, "展开 {0}", node.ref.label)}
            aria-expanded={open}
            onClick={() => onToggle(key)}
          >
            {open ? "⌄" : "›"}
          </button>
        ) : <span className="mention-expand-spacer" />}
        <button
          type="button"
          className="mention-option"
          role="option"
          aria-selected={false}
          onClick={() => (selectable ? onSelect(node.ref) : branch ? onToggle(key) : undefined)}
        >
          <span className="mention-kind">{referenceKindLabel(node.ref.kind, locale)}</span>
          <strong>{node.ref.label}</strong>
          {(!branch || open) && <small>{summary && summary === statusByKey.get(key) ? statusLabel(summary, locale) : summary}</small>}
        </button>
      </div>
      {open && node.children?.map((child) => renderNode(child, onSelect, query, expanded, onToggle, presentation, depth + 1))}
    </div>
  );
}

export function MentionPicker({ locale = "zh-CN", query, scope, graph, assets, logs, onSelect, onClose }: { locale?: Locale; query: string; scope?: WebScope; graph?: Graph | null; assets: AssetRecord[]; logs: EventRecord[]; onSelect: (ref: ContextReference) => void; onClose: () => void }): ReactElement {
  const [remoteTree, setRemoteTree] = useState<MentionTreeNode[]>([]);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  useEffect(() => {
    const controller = new AbortController();
    void getMentions(query, scope, controller.signal)
      .then((nodes) => setRemoteTree(nodes.map(toTreeNode)))
      .catch(() => { if (!controller.signal.aborted) setRemoteTree([]); });
    return () => controller.abort();
  }, [query, scope?.business_system_id, scope?.project_id]);

  const localTree = useMemo(() => buildLocalTree(graph, assets, logs, locale), [assets, graph, logs, locale]);
  const remote = remoteTree.length > 0;
  const statusByKey = useMemo(() => {
    const statuses = new Map<string, string>();
    for (const node of graph?.nodes ?? []) {
      // Only the server also considers the description before falling back to the status.
      if (node.status && node.metadata?.brief == null && (!remote || node.metadata?.description == null)) {
        statuses.set(`${node.type}:${node.id}`, node.status);
      }
    }
    return statuses;
  }, [graph, remote]);
  const tree = remote ? remoteTree : localTree;
  const normalized = query.trim().toLowerCase();
  const toggle = (key: string) => setExpanded((current) => {
    const next = new Set(current);
    if (next.has(key)) next.delete(key); else next.add(key);
    return next;
  });

  return (
    <div className="mention-picker" role="listbox" aria-label={tr(locale, "选择要引用的对象")}>
      <div className="mention-picker-head">
        <div><strong>{tr(locale, "引用对象")}</strong><small>{tr(locale, "输入关键词筛选，展开后读取记录")}</small></div>
        <button type="button" className="icon-button" onClick={onClose} aria-label={tr(locale, "关闭引用选择")}>×</button>
      </div>
      <div className="mention-picker-tree">
        {tree.some((item) => nodeMatches(item, normalized))
          ? tree.map((item) => renderNode(item, onSelect, normalized, expanded, toggle, { locale, statusByKey }))
          : <div className="empty-state">{tr(locale, "没有匹配的对象")}</div>}
      </div>
    </div>
  );
}

function toTreeNode(node: MentionNode): MentionTreeNode {
  return {
    ref: { kind: node.kind, id: node.id, label: node.label, summary: node.summary, businessSystemId: node.businessSystemId, projectId: node.projectId },
    capabilities: node.capabilities,
    children: node.children?.map(toTreeNode),
  };
}

function buildLocalTree(graph: Graph | null | undefined, assets: AssetRecord[], logs: EventRecord[], locale = documentLocale()): MentionTreeNode[] {
  const roots: MentionTreeNode[] = [];
  if (graph) {
    const byId = new Map<string, MentionTreeNode>();
    const children: MentionTreeNode[] = [];
    for (const node of graph.nodes) {
      const item: MentionTreeNode = {
        ref: { kind: node.type, id: node.id, label: node.label, summary: String(node.metadata?.brief ?? node.status ?? "") },
        capabilities: ["ask", "inspect"],
        children: [],
      };
      byId.set(node.id, item);
      children.push(item);
    }
    for (const edge of graph.edges) {
      const source = byId.get(edge.source);
      const target = byId.get(edge.target);
      if (source && target) {
        source.children?.push(target);
        const index = children.indexOf(target);
        if (index >= 0) children.splice(index, 1);
      }
    }
    roots.push({
      ref: { kind: "workarea", id: graph.id, label: graph.title, summary: tr(locale, "当前范围") },
      capabilities: ["ask", "inspect"],
      children: [{ ref: { kind: "group", id: `${graph.id}:topology`, label: tr(locale, "产线结构"), summary: tr(locale, "按连接展开工位记录") }, children, capabilities: ["search"] }],
    });
  }
  const artifacts = assets.filter((asset) => asset.record_type !== "material");
  const materials = assets.filter((asset) => asset.record_type === "material");
  const assetNode = (asset: AssetRecord): MentionTreeNode => ({
    ref: { kind: asset.record_type ?? "artifact", id: asset.ref ?? asset.id, label: assetTitle(asset), summary: asset.summary ?? asset.description },
    capabilities: ["ask", "inspect"],
  });
  const assetGroups = [
    artifacts.length ? { ref: { kind: "group", id: "assets:artifacts", label: tr(locale, "产物"), summary: tr(locale, "已封存或正在生成的产物记录") }, capabilities: ["search"], children: artifacts.map(assetNode) } : null,
    materials.length ? { ref: { kind: "group", id: "assets:materials", label: tr(locale, "输入物料"), summary: tr(locale, "运行输入和上游物料记录") }, capabilities: ["search"], children: materials.map(assetNode) } : null,
  ].filter(Boolean) as MentionTreeNode[];
  if (assetGroups.length) roots.push({ ref: { kind: "assets", id: "assets", label: tr(locale, "资产与物料"), summary: tr(locale, "当前范围内可引用的输入和输出") }, capabilities: ["search"], children: assetGroups });
  const logNodes: MentionTreeNode[] = logs.slice(-50).reverse().map((log) => ({ ref: { kind: "log", id: log.id, label: log.kind, summary: log.at }, capabilities: ["ask", "inspect"] }));
  if (logNodes.length) roots.push({ ref: { kind: "logs", id: "logs", label: tr(locale, "运行日志"), summary: tr(locale, "最近的运行和边界事件") }, capabilities: ["search", "inspect"], children: [{ ref: { kind: "group", id: "logs:recent", label: tr(locale, "最近事件"), summary: tr(locale, "展开后读取日志记录") }, capabilities: ["search"], children: logNodes }] });
  return roots;
}

function assetTitle(asset: AssetRecord): string { return asset.title?.trim() || asset.summary?.trim() || asset.type; }
