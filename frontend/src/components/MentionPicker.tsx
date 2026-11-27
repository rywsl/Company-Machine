import { useEffect, useMemo, useState, type ReactElement } from "react";
import { getMentions } from "../api";
import type { WebScope } from "../api";
import type { AssetRecord, ContextReference, Graph, EventRecord, MentionNode } from "../types";

type MentionTreeNode = { ref: ContextReference; children?: MentionTreeNode[] };

function nodeMatches(node: MentionTreeNode, query: string): boolean {
  if (!query) return true;
  const text = `${node.ref.label} ${node.ref.summary ?? ""}`.toLowerCase();
  return text.includes(query) || Boolean(node.children?.some((child) => nodeMatches(child, query)));
}

function renderNode(node: MentionTreeNode, onSelect: (ref: ContextReference) => void, query: string, depth = 0): ReactElement {
  if (!nodeMatches(node, query)) return <></>;
  return <div className="mention-tree-node" key={`${node.ref.kind}:${node.ref.id}`} style={{ marginLeft: depth * 10 }}>
    <button type="button" className="mention-option" role="option" onClick={() => onSelect(node.ref)}>
      <span className="mention-kind">{node.ref.kind}</span><strong>{node.ref.label}</strong><small>{node.ref.summary || ""}</small>
    </button>
    {node.children?.map((child) => renderNode(child, onSelect, query, depth + 1))}
  </div>;
}

export function MentionPicker({ query, scope, graph, assets, logs, onSelect, onClose }: { query: string; scope?: WebScope; graph?: Graph | null; assets: AssetRecord[]; logs: EventRecord[]; onSelect: (ref: ContextReference) => void; onClose: () => void }): ReactElement {
  const [remoteTree, setRemoteTree] = useState<MentionTreeNode[]>([]);
  useEffect(() => {
    const controller = new AbortController();
    void getMentions(query, scope, controller.signal)
      .then((nodes) => setRemoteTree(nodes.map(toTreeNode)))
      .catch(() => { if (!controller.signal.aborted) setRemoteTree([]); });
    return () => controller.abort();
  }, [query, scope?.business_system_id, scope?.project_id]);
  const localTree = useMemo(() => {
    const roots: MentionTreeNode[] = [];
    if (graph) {
      const root: MentionTreeNode = { ref: { kind: "workarea", id: graph.id, label: graph.title, summary: "当前范围" }, children: [] };
      const byId = new Map<string, MentionTreeNode>();
      for (const node of graph.nodes) {
        const item = { ref: { kind: node.type, id: node.id, label: node.label, summary: String(node.metadata?.brief ?? node.status ?? "") }, children: [] };
        byId.set(node.id, item);
        root.children?.push(item);
      }
      for (const edge of graph.edges) {
        const source = byId.get(edge.source);
        const target = byId.get(edge.target);
        if (source && target) {
          source.children = source.children ?? [];
          source.children.push(target);
          root.children = root.children?.filter((item) => item !== target);
        }
      }
      roots.push(root);
    }
    if (assets.length) roots.push({ ref: { kind: "assets", id: "assets", label: "资产与物料", summary: "当前范围内可引用的输入和输出" }, children: assets.slice(0, 30).map((asset) => ({ ref: { kind: asset.record_type ?? "artifact", id: asset.id, label: assetTitle(asset), summary: asset.summary ?? asset.description } })) });
    if (logs.length) roots.push({ ref: { kind: "logs", id: "logs", label: "运行日志", summary: "最近的运行、Foreman 和边界事件" }, children: logs.slice(-20).reverse().map((log) => ({ ref: { kind: "log", id: log.id, label: log.kind, summary: log.at } })) });
    return roots;
  }, [assets, graph, logs]);
  const tree = remoteTree.length ? remoteTree : localTree;
  const normalized = query.trim().toLowerCase();
  return <div className="mention-picker" role="listbox" aria-label="选择要引用的对象">
    <div className="mention-picker-head"><strong>引用对象</strong><button type="button" className="icon-button" onClick={onClose} aria-label="关闭引用选择">×</button></div>
    <div className="mention-picker-tree">{tree.some((item) => nodeMatches(item, normalized)) ? tree.map((item) => renderNode(item, onSelect, normalized)) : <div className="empty-state">没有匹配的对象</div>}</div>
  </div>;
}

function toTreeNode(node: MentionNode): MentionTreeNode {
  return {
    ref: { kind: node.kind, id: node.id, label: node.label, summary: node.summary },
    children: node.children?.map(toTreeNode),
  };
}

function assetTitle(asset: AssetRecord): string { return asset.title?.trim() || asset.summary?.trim() || asset.type; }
