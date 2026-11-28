export type WebMentionNode = {
  kind: string;
  id: string;
  label: string;
  summary?: string;
  businessSystemId?: string;
  projectId?: string;
  children?: WebMentionNode[];
  capabilities?: string[];
};

type GraphLike = {
  id?: unknown;
  title?: unknown;
  nodes?: unknown;
  edges?: unknown;
};

type RecordLike = Record<string, unknown>;

function record(value: unknown): RecordLike {
  return value && typeof value === "object" && !Array.isArray(value) ? value as RecordLike : {};
}

function text(value: unknown, fallback: string): string {
  return typeof value === "string" && value.trim() ? value.trim() : fallback;
}

function matches(node: WebMentionNode, query: string): boolean {
  if (!query) return true;
  const haystack = `${node.kind} ${node.id} ${node.label} ${node.summary ?? ""}`.toLowerCase();
  return haystack.includes(query) || Boolean(node.children?.some((child) => matches(child, query)));
}

function filterTree(nodes: WebMentionNode[], query: string): WebMentionNode[] {
  return nodes.flatMap((node) => {
    if (!matches(node, query)) return [];
    const children = node.children ? filterTree(node.children, query) : undefined;
    return [{ ...node, ...(children?.length ? { children } : {}) }];
  });
}

function groupByKind(nodes: WebMentionNode[], groups: Array<{ id: string; label: string; summary: string; kinds: string[] }>): WebMentionNode[] {
  return groups.flatMap((group) => {
    const children = nodes.filter((node) => group.kinds.includes(node.kind));
    return children.length ? [{ kind: "group", id: group.id, label: group.label, summary: group.summary, capabilities: ["search"], children }] : [];
  });
}

export function buildWebMentionTree(input: { graph?: GraphLike; assets?: unknown[]; logs?: unknown[]; query?: string }): WebMentionNode[] {
  const roots: WebMentionNode[] = [];
  const graph = input.graph;
  const graphNodes = Array.isArray(graph?.nodes) ? graph.nodes : [];
  if (graph && typeof graph.id === "string") {
    const byId = new Map<string, WebMentionNode>();
    const children: WebMentionNode[] = [];
    for (const raw of graphNodes) {
      const node = record(raw);
      if (typeof node.id !== "string") continue;
      const metadata = record(node.metadata);
      const businessSystemId = node.type === "workarea"
        ? node.id
        : graph.id !== "factory"
          ? graph.id
          : text(metadata.business_system_id ?? metadata.businessSystemId, "");
      const item: WebMentionNode = {
        kind: text(node.type, "node"),
        id: node.id,
        label: text(node.label, node.id),
        summary: text(metadata.brief ?? metadata.description ?? node.status, "当前执行节点"),
        businessSystemId,
        capabilities: ["ask", "inspect"],
        children: [],
      };
      byId.set(node.id, item);
      children.push(item);
    }
    for (const raw of Array.isArray(graph.edges) ? graph.edges : []) {
      const edge = record(raw);
      const source = typeof edge.source === "string" ? byId.get(edge.source) : undefined;
      const target = typeof edge.target === "string" ? byId.get(edge.target) : undefined;
      if (!source || !target) continue;
      source.children = source.children ?? [];
      if (!source.children.some((item) => item.id === target.id)) source.children.push(target);
      const index = children.findIndex((item) => item.id === target.id);
      if (index >= 0) children.splice(index, 1);
    }
    roots.push({
      kind: "workarea",
      id: graph.id,
      label: text(graph.title, graph.id),
      summary: "当前可见范围",
      capabilities: ["ask", "inspect"],
      children: [{ kind: "group", id: `${graph.id}:topology`, label: "执行拓扑", summary: "按物料和条件连接的工位记录", capabilities: ["search"], children }],
    });
  }

  const assets = (input.assets ?? []).flatMap((raw): WebMentionNode[] => {
    const item = record(raw);
    if (typeof item.id !== "string") return [];
    return [{
      kind: text(item.record_type ?? item.type, "artifact"),
      id: item.id,
      label: text(item.title ?? item.summary ?? item.type, item.id),
      summary: text(item.description ?? item.summary, "当前范围内的资产或物料"),
      businessSystemId: text(item.business_system_id ?? item.businessSystemId, ""),
      projectId: text(item.project_id ?? item.projectId, ""),
      capabilities: ["ask", "inspect"],
    }];
  });
  if (assets.length) roots.push({ kind: "assets", id: "assets", label: "资产与物料", summary: "当前权限范围内可引用的输入和输出", capabilities: ["search"], children: groupByKind(assets, [
    { id: "assets:artifacts", label: "成品产物", summary: "已封存或正在生成的产物记录", kinds: ["artifact"] },
    { id: "assets:materials", label: "输入物料", summary: "运行输入和上游物料记录", kinds: ["material"] },
  ]) });

  const logs = (input.logs ?? []).slice(-50).flatMap((raw): WebMentionNode[] => {
    const item = record(raw);
    if (typeof item.id !== "string") return [];
    return [{
      kind: "log",
      id: item.id,
      label: text(item.kind, "运行事件"),
      summary: text(item.at, "最近事件"),
      businessSystemId: text(item.businessSystemId ?? item.business_system_id, ""),
      capabilities: ["ask", "inspect"],
    }];
  });
  if (logs.length) {
    const foremanLogs = logs.filter((item) => /foreman/i.test(item.label));
    const runLogs = logs.filter((item) => !/foreman/i.test(item.label));
    const logGroups = [
      foremanLogs.length ? { kind: "group", id: "logs:foreman", label: "厂长自治", summary: "Foreman 会话、工具和邮箱记录", capabilities: ["search"], children: foremanLogs } : undefined,
      runLogs.length ? { kind: "group", id: "logs:run", label: "运行与产物", summary: "业务运行、工位和产物记录", capabilities: ["search"], children: runLogs } : undefined,
    ].filter(Boolean) as WebMentionNode[];
    roots.push({ kind: "logs", id: "logs", label: "运行日志", summary: "当前权限范围内的运行和边界事件", capabilities: ["search", "inspect"], children: logGroups });
  }

  return filterTree(roots, (input.query ?? "").trim().toLowerCase());
}
