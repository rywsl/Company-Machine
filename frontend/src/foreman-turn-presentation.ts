import type { ForemanTurn, TalkMessage } from "./types";

export const foremanTurnStatus = {
  queued: { rank: 0, label: "排队中" },
  claimed: { rank: 1, label: "处理中" },
  processing: { rank: 1, label: "处理中" },
  paused: { rank: 2, label: "已暂停" },
  done: { rank: 2, label: "已完成" },
  completed: { rank: 2, label: "已完成" },
  failed: { rank: 2, label: "会话失败" },
  cancelled: { rank: 2, label: "已取消" },
  blocked: { rank: 2, label: "环境阻塞" },
  waiting_foreman: { rank: 0, label: "等待厂长处理" },
  waiting_foreman_runtime: { rank: 0, label: "等待 Foreman 运行环境" },
} satisfies Record<ForemanTurn["status"], { rank: number; label: string }>;

export function mergeForemanTurn(current: Record<string, ForemanTurn>, turn: ForemanTurn, event?: string) {
  const previous = current[turn.messageId];
  // Only an explicit resume may leave a paused state. A late queue or claim
  // projection must never restart a terminal conversation.
  const resumed = event === "foreman.message.resumed" && previous?.status === "paused" && turn.status === "queued";
  if (!resumed && event !== "foreman.message.requeued" && previous
    && foremanTurnStatus[previous.status].rank > foremanTurnStatus[turn.status].rank) return current;
  return { ...current, [turn.messageId]: { ...turn, createdAt: previous?.createdAt ?? turn.createdAt } };
}

const operatorSignalLabels = new Map([
  ["permission_request", "操作工申请权限"],
  ["secret_request", "操作工申请密钥"],
  ["resource_request", "操作工申请业务资源"],
  ["blocked", "操作工遇到阻塞"],
  ["failed", "操作工报告执行失败"],
  ["artifact_produced", "操作工提交了产物"],
  ["completed", "操作工报告执行完成"],
  ["question", "操作工提出问题"],
]);

const runResultLabels = new Map([
  ["completed", "业务运行已完成"],
  ["failed", "业务运行失败"],
  ["cancelled", "业务运行已取消"],
]);

function firstSentence(value: string | undefined, limit: number) {
  for (const line of value?.split(/\r?\n/u) ?? []) {
    if (/^\s*(?:`{3,}|~{3,})/u.test(line)) continue;
    const plain = line.trim()
      .replace(/^(?:#{1,6}|[-+*]|\d+[.)]|>)(?:\s+|$)/u, "")
      .replace(/\[([^\]]+)\]\([^)]*\)/gu, "$1")
      .replace(/[*_`~]/gu, "")
      .trim();
    const sentence = plain.split(/[。！？!?]+|\.(?=\s|$)/u, 1)[0].trim();
    if (!/[\p{L}\p{N}]/u.test(sentence)) continue;
    const characters = Array.from(sentence);
    return characters.length <= limit ? sentence : characters.slice(0, limit - 1).join("").trimEnd() + "…";
  }
}

function metadataText(metadata: NonNullable<TalkMessage["metadata"]>, key: string) {
  const value = metadata[key];
  return typeof value === "string" ? value : undefined;
}

function safeSummary(value: string | undefined, limit: number) {
  const readable = value?.replace(/\b(?:[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}|(?:sha256:)?[0-9a-f]{24,})\b/giu, "");
  return firstSentence(readable, limit);
}

export function isForemanReply(message: TalkMessage): boolean {
  return message.role === "foreman";
}

export function foremanTurnPresentation(source: TalkMessage | undefined, reply: TalkMessage | undefined, turn?: ForemanTurn): {
  title: string;
  systemBody?: string;
} {
  const metadata = source?.metadata ?? {};
  const project = safeSummary(metadataText(metadata, "project_name"), 40);
  const business = safeSummary(metadataText(metadata, "business_system_name"), 40);
  const scope = project ?? business;
  const kind = metadataText(metadata, "kind");
  if (kind === "run_result") {
    const status = runResultLabels.get(metadataText(metadata, "status") ?? "") ?? "业务运行结果";
    const title = scope ? `${scope} · ${status}` : status;
    return { title, systemBody: title };
  }
  if (source?.role === "operator" || metadata.source === "operator") {
    const label = operatorSignalLabels.get(metadataText(metadata, "signal_kind") ?? "") ?? "操作工报告";
    const summary = safeSummary(source?.body, 120);
    const operator = safeSummary(metadataText(metadata, "unit_name"), 40);
    const generic = !summary || /^Operator (?:已完成本轮工作|本轮工作失败)$/i.test(summary);
    const replyTopic = reply?.body?.trim().replace(/^我(?:会|将|先)(?:通过\s*MAO\s*)?/u, "").split(/[，；]/u)[0];
    const title = generic
      ? safeSummary(replyTopic, 42) ?? (operator ? `${operator} · ${label.replace(/^操作工/, "")}` : label)
      : safeSummary(source?.body, 42) ?? label;
    const report = generic ? operator ? label.replace(/^操作工/, operator) : label : summary;
    return { title, systemBody: [scope, !generic && (operator ?? label), report].filter(Boolean).join(" · ") };
  }
  if (metadata.source === "project-intake") {
    const projectName = project ?? safeSummary(source?.body?.match(/^项目「([^」]+)」已提交。/u)?.[1], 40);
    const title = projectName ? `项目「${projectName}」已提交` : "新项目已提交";
    return { title, systemBody: title };
  }
  if (typeof metadata.foreman_plan_source === "string") return { title: "执行已确认的计划", systemBody: "执行已确认的计划" };
  if (kind === "objective_discovery") return { title: "目标周期审阅", systemBody: "目标周期等待厂长审阅观察材料" };
  if (kind === "objective_rule") return { title: "目标规则触发", systemBody: "目标规则已触发，等待厂长处理" };
  if (source?.role === "user" || source?.role === "human") return { title: firstSentence(source.body, 42) ?? "人工消息" };
  if (source?.role === "system") return { title: safeSummary(source.body, 42) ?? "系统通知", systemBody: safeSummary(source.body, 120) ?? "系统通知" };
  if (reply && isForemanReply(reply)) return { title: firstSentence(reply.body, 42) ?? "厂长回复" };
  return { title: turn ? "厂长任务" : "对话" };
}
