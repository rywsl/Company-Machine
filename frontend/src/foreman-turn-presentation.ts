import type { Locale } from "../../shared/locales";
import { tr } from "./translations";
import { foremanText, type ForemanText } from "./locales/foreman";
import type { BusinessRun, BusinessRunWaitAction, ForemanTurn, TalkMessage } from "./types";

const foremanReasons: Record<string, ForemanText> = {
  SESSION_TIMEOUT: "会话超时",
  CONTROL_PLANE_RESTART: "控制面重启",
  SANDBOX_GRANT_UNSUPPORTED: "沙箱不支持所申请的权限",
  "official-harness-failed": "Harness 执行失败",
  "official-harness-did-not-finish": "Harness 未完成执行",
  "official-harness-produced-no-record": "工位未产出记录",
  "operator-execution-fault": "工位执行故障",
  "operator-output-gate-ref-unavailable": "工位产出校验引用不可用",
  "operator-codex-credential-required": "缺少 Codex 凭据",
  "operator-profile-credential-unavailable": "工位凭据不可用",
  "operator-credential-delegation-unavailable": "凭据授权不可用",
  "operator-runtime-unavailable": "工位运行环境不可用",
  "operator-image-unavailable": "工位镜像不可用",
  "machine-dispatcher-not-configured": "未配置 Machine 调度器",
  "operator-harness-not-configured": "缺少 Harness 配置",
  "operator-harness-mismatch": "Harness 不匹配",
  "operator-harness-unsupported": "不支持此 Harness",
  "operator-harness-ambiguous": "需指定 Harness",
  "operator-model-invalid": "模型配置无效",
  "operator-profile-not-configured": "未配置工位参数",
  "operator-profile-role-mismatch": "配置与工位角色不匹配",
  "operator-profile-runtime-mismatch": "配置与 Harness 不匹配",
  "operator-output-gate-missing": "缺少工位产出",
  "operator-output-gate-invalid": "工位产出校验失败",
  "operator-output-gate-kind-mismatch": "工位产出类型不匹配",
  "operator-output-gate-file-required": "工位需提供产出文件",
  "codex-acp-missing-openai-api-key": "Codex 会话缺少 API Key",
  "codex-acp-system-error": "Codex 会话发生系统错误",
  "operator-execution-failed": "操作工执行失败",
  "machine-execution-failed": "机器执行失败",
  "operator-fault-verified": "已验证工位恢复",
  "operator-fault-waiting-external": "已登记复查",
  RUN_REBUILD_UNSAFE: "原操作可能已生效，自动重放已停止",
  RUN_REBUILD_INCOMPATIBLE: "新版本的输入或验收条件与原运行不兼容",
  "operator-credential-answered": "已提供工位凭据",
  "operator-attempt-retried": "工位已重试",
  "operator-resource-queued": "资源已就绪，工位已排队",
  "operator-resource-paused": "资源已就绪，工位已暂停",
  "operator-resource-unverified": "工位资源尚未验证",
  "operator-resource-rebuilt": "已重建业务运行",
  "operator-resource-rebuild-required": "需重建业务运行",
  "operator-browser-queued": "浏览器已授权，工位已排队",
  "operator-browser-paused": "浏览器已授权，工位已暂停",
  "operator-browser-machine-unavailable": "浏览器机器不可用",
  "browser-authorization": "等待浏览器授权",
  BROWSER_AUTHORIZATION_CANCELLED: "浏览器授权已取消",
  "sandbox-network-authorization-required": "需要沙箱网络授权",
  "project-source-unavailable": "项目源码不可用",
  "run-cancelled": "业务运行已取消",
  "waiting-question": "等待答复",
  "question-card-missing": "未找到提问卡片",
  "worker-stale-recovered": "已恢复中断的任务",
  "restore-reset": "还原后已重置",
  "retry requested by human": "用户已请求重试",
  "retry requested by foreman": "厂长已请求重试",
  "retry requested by admin": "管理员已请求重试",
  plan_transferred: "计划已转交执行",
  appended: "已追加消息",
  resumed: "已继续会话",
  paused: "已暂停",
  cancelled: "已取消",
};

export function foremanReasonLabel(reason: string, locale: Locale = "zh-CN"): string {
  if (reason==="restore-review") return tr(locale,"核对外部结果");
  if (reason==="restore-confirmed") return tr(locale,"已生效");
  if (reason==="restore-not-applied") return tr(locale,"未生效");
  return Object.hasOwn(foremanReasons, reason) ? foremanText(locale, foremanReasons[reason]) : reason;
}

export function waitActionReason(action: BusinessRunWaitAction, locale: Locale = "zh-CN") {
  const reason = action.receipt?.reason ?? action.foremanReason;
  if (reason !== "operator-fault-waiting-external") return reason && foremanReasonLabel(reason, locale);
  const wait = action.externalWait;
  if (wait?.cancelledAt || wait?.status === "cancelled") return foremanText(locale, "已取消复查");
  if (wait?.wokenAt || wait?.status === "woken") return foremanText(locale, "已唤醒复查");
  return wait ? foremanReasonLabel(reason, locale) : undefined;
}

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
} satisfies Record<ForemanTurn["status"], { rank: number; label: ForemanText }>;

export function foremanTurnStatusLabel(status: ForemanTurn["status"], locale: Locale): string {
  return Object.hasOwn(foremanTurnStatus, status) ? foremanText(locale, foremanTurnStatus[status].label) : status;
}

export function mergeForemanTurn(current: Record<string, ForemanTurn>, turn: ForemanTurn, event?: string) {
  const previous = current[turn.messageId];
  // Only an explicit resume may leave a paused state. A late queue or claim
  // projection must never restart a terminal conversation.
  const resumed = event === "foreman.message.resumed" && previous?.status === "paused" && turn.status === "queued";
  if (!resumed && event !== "foreman.message.requeued" && previous
    && foremanTurnStatus[previous.status].rank > foremanTurnStatus[turn.status].rank) return current;
  return { ...current, [turn.messageId]: { ...turn, createdAt: previous?.createdAt ?? turn.createdAt } };
}

const operatorSignalLabels = new Map<string, ForemanText>([
  ["permission_request", "操作工申请权限"],
  ["secret_request", "操作工申请密钥"],
  ["resource_request", "操作工申请业务资源"],
  ["blocked", "操作工遇到阻塞"],
  ["failed", "操作工报告执行失败"],
  ["artifact_produced", "操作工提交了产物"],
  ["completed", "操作工报告执行完成"],
  ["question", "操作工提出问题"],
]);

const runResultLabels = new Map<string, ForemanText>([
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

export function faultThreadKey(source?: TalkMessage) {
  const m = source?.metadata;
  if (source?.role !== "operator" || !m || typeof m.signal_id !== "string" || typeof m.fault_attempt !== "number"
    || typeof m.run_id !== "string" || typeof m.unit_run_id !== "string" || typeof m.business_system_id !== "string") return;
  if (typeof m.fault_thread_id === "string" && m.fault_thread_id) {
    return JSON.stringify([m.business_system_id, m.project_id, m.fault_thread_id]);
  }
  return JSON.stringify([m.business_system_id, m.project_id, m.run_id, m.unit_run_id, m.fault_attempt, m.signal_id]);
}

export const recoveryLabels = {
  processing: "处理中", verifying: "正在验证", waiting: "等待依赖恢复", needs_input: "等待处理",
  verified: "已通过验收", cancelled: "已取消", unresolved: "尚未恢复",
} as const;

export function runRecoveryLabel(recovery: NonNullable<BusinessRun["recovery"]>, locale: Locale = "zh-CN") {
  if (!Object.hasOwn(recoveryLabels, recovery.phase)) return recovery.phase;
  return foremanText(locale, recovery.recheckCancelled && recovery.phase === "unresolved" ? "已取消复查 · 尚未恢复" : recoveryLabels[recovery.phase]);
}

const recoveryProgress = {
  processing: "厂长正在核对执行记录并处理故障",
  verifying: "已重新启动，正在等待业务验收",
  waiting: "已登记复查，依赖恢复后继续处理",
  verified: "恢复后的运行已通过业务验收",
  cancelled: "本次恢复已取消",
  needs_input: "需要确认后才能继续",
  unresolved: "自动恢复尚未完成，可以查看运行详情",
} as const;

export function faultPresentation(source?: TalkMessage, turn?: ForemanTurn, locale: Locale = "zh-CN") {
  if (!faultThreadKey(source)) return;
  const recovery = source?.metadata?.fault_recovery as BusinessRun["recovery"];
  if (!recovery?.phase || !Object.hasOwn(recoveryLabels, recovery.phase)) return;
  let phase = recovery.phase;
  // A historical inbox can be done while the current owner is already repairing or verifying.
  // Older servers without an owner can still provide terminal turn evidence. A reason alone
  // never establishes a pending recheck.
  if (!source?.metadata?.fault_inbox_id && !recovery.recheckCancelled && phase !== "verified") {
    if (turn?.businessStatus === "verified") phase = "verified";
    else if (turn?.status === "cancelled") phase = "cancelled";
    else if (turn?.status === "paused" || turn?.businessStatus === "blocked_input") phase = "needs_input";
    else if (turn?.status === "failed" || turn?.businessStatus === "blocked_environment") phase = "unresolved";
  }
  const automatic = phase === "processing" || phase === "verifying";
  const label = automatic ? "正在自动恢复" : recoveryLabels[phase];
  const progress = phase === "unresolved" && recovery.recheckCancelled ? "复查已取消，业务尚未恢复"
    : phase === "unresolved" && turn?.businessReason === "RUN_REBUILD_UNSAFE"
    ? "原操作可能已生效，已停止自动重放" : recoveryProgress[phase];
  return { phase, label: foremanText(locale, label), progress: foremanText(locale, progress), automatic };
}

export function foremanTurnPresentation(source: TalkMessage | undefined, reply: TalkMessage | undefined, turn?: ForemanTurn, locale: Locale = "zh-CN"): {
  title: string;
  systemBody?: string;
} {
  const metadata = source?.metadata ?? {};
  const project = safeSummary(metadataText(metadata, "project_name"), 40);
  const business = safeSummary(metadataText(metadata, "business_system_name"), 40);
  const scope = project ?? business;
  const localize = (text: ForemanText) => foremanText(locale, text);
  const recovery = faultPresentation(source, turn, locale);
  if (recovery) {
    const title = scope || safeSummary(metadataText(metadata, "unit_name"), 40) || localize("业务运行");
    return { title, systemBody: safeSummary(source?.body, 120) ?? localize("业务运行记录") };
  }
  const kind = metadataText(metadata, "kind");
  if (kind === "run_result") {
    const status = localize(runResultLabels.get(metadataText(metadata, "status") ?? "") ?? "业务运行结果");
    const title = scope ? `${scope} · ${status}` : status;
    return { title, systemBody: title };
  }
  if (source?.role === "operator" || metadata.source === "operator") {
    const label = localize(operatorSignalLabels.get(metadataText(metadata, "signal_kind") ?? "") ?? "操作工报告");
    const summary = safeSummary(source?.body, 120);
    const operator = safeSummary(metadataText(metadata, "unit_name"), 40);
    const generic = !summary || /^Operator (?:已完成本轮工作|本轮工作失败)$/i.test(summary);
    const replyTopic = reply?.body?.trim().replace(/^我(?:会|将|先)(?:通过\s*MAO\s*)?/u, "").split(/[，；]/u)[0];
    const title = generic
      ? safeSummary(replyTopic, 42) ?? (operator ? `${operator} · ${label.replace(/^操作工/, "")}` : label)
      : safeSummary(source?.body, 42) ?? label;
    const report = generic && operator
      ? locale === "zh-CN" ? label.replace(/^操作工/, () => operator) : `${operator} · ${label}`
      : generic ? label : summary;
    return { title, systemBody: [scope, !generic && (operator ?? label), report].filter(Boolean).join(" · ") };
  }
  if (metadata.source === "project-intake") {
    const projectName = project ?? safeSummary(source?.body?.match(/^项目「([^」]+)」已提交。/u)?.[1], 40);
    const title = projectName ? localize("项目「{name}」已提交").replace("{name}", () => projectName) : localize("新项目已提交");
    return { title, systemBody: title };
  }
  if (typeof metadata.foreman_plan_source === "string") return { title: localize("执行已确认的计划"), systemBody: localize("执行已确认的计划") };
  if (kind === "objective_discovery") return { title: localize("目标周期审阅"), systemBody: localize("目标周期等待厂长审阅观察材料") };
  if (kind === "objective_rule") return { title: localize("目标规则触发"), systemBody: localize("目标规则已触发，等待厂长处理") };
  if (source?.role === "user" || source?.role === "human") return { title: firstSentence(source.body, 42) ?? localize("人工消息") };
  if (source?.role === "system") return { title: safeSummary(source.body, 42) ?? localize("系统通知"), systemBody: safeSummary(source.body, 120) ?? localize("系统通知") };
  if (reply && isForemanReply(reply)) return { title: firstSentence(reply.body, 42) ?? localize("厂长回复") };
  return { title: turn ? localize("厂长任务") : localize("对话") };
}
