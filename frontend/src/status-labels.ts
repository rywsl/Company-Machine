import type { Locale } from "./i18n";

type Labels = Record<string, [zh: string, en: string]>;

// Only translate structured fields. Commands, summaries and event payloads stay verbatim.
const statuses: Labels = {
  pending: ["待处理", "Pending"],
  queued: ["排队中", "Queued"],
  claimed: ["处理中", "Claimed"],
  processing: ["处理中", "Processing"],
  in_progress: ["执行中", "In progress"],
  running: ["运行中", "Running"],
  paused: ["已暂停", "Paused"],
  waiting: ["等待中", "Waiting"],
  waiting_resources: ["等待资源", "Waiting for resources"],
  waiting_human: ["等待人工处理", "Waiting for a response"],
  blocked: ["已阻塞", "Blocked"],
  done: ["已完成", "Done"],
  completed: ["已完成", "Completed"],
  succeeded: ["已成功", "Succeeded"],
  failed: ["失败", "Failed"],
  failing: ["失败处理中", "Failing"],
  denied: ["已拒绝", "Denied"],
  cancelling: ["取消中", "Cancelling"],
  cancelled: ["已取消", "Cancelled"],

  connected: ["在线", "Connected"],
  connecting: ["连接中", "Connecting"],
  degraded: ["降级", "Degraded"],
  exception: ["异常", "Exception"],
  repairing: ["自动修复", "Repairing"],
  validating: ["验证中", "Validating"],
  ready: ["就绪", "Ready"],
  active: ["已启用", "Active"],
  disabled: ["已禁用", "Disabled"],
  archived: ["已归档", "Archived"],
  unknown: ["待观测", "Not yet observed"],
  online: ["在线", "Online"],
  available: ["可用", "Available"],
  configured: ["已配置", "Configured"],
  needs_config: ["待配置", "Not configured"],
  offline: ["离线", "Offline"],
  unavailable: ["不可用", "Unavailable"],
  inactive: ["未启用", "Inactive"],

  open: ["待处理", "Open"],
  answered: ["已答复", "Answered"],
  validated: ["已验证", "Validated"],
  applied: ["已应用", "Applied"],
  expired: ["已过期", "Expired"],
  revoked: ["已撤销", "Revoked"],
  rejected: ["已拒绝", "Rejected"],
  passed: ["已通过", "Passed"],
  inconclusive: ["无法判定", "Inconclusive"],
  acknowledged: ["已确认", "Acknowledged"],
  resolved: ["已解决", "Resolved"],
  requested: ["已请求", "Requested"],
  planned: ["已计划", "Planned"],
  draft: ["草稿", "Draft"],
  superseded: ["已替代", "Superseded"],
  rolled_back: ["已回滚", "Rolled back"],
  staged: ["已暂存", "Staged"],
  produced: ["已生成", "Produced"],
  sealed: ["已封存", "Sealed"],

  received: ["已接收", "Received"],
  authenticated: ["认证通过", "Authenticated"],
  materializing: ["正在生成物料", "Creating material"],
  duplicate: ["重复请求", "Duplicate request"],
  delivering: ["投递中", "Delivering"],
  delivered: ["已投递", "Delivered"],
  needs_acceptance: ["待验收", "Awaiting acceptance"],
  configuring: ["配置中", "Configuring"],
  accepting: ["验收中", "Acceptance in progress"],
  accepted: ["验收通过", "Accepted"],
};

const triggers: Labels = {
  manual: ["手动触发", "Manual"],
  web: ["网页启动", "Web"],
  foreman: ["厂长启动", "Foreman"],
  "foreman-rebuild": ["厂长重建", "Foreman rebuild"],
  "factory-line": ["上游产线触发", "Upstream production line"],
  "package-acceptance": ["业务包验收", "Package acceptance"],
  improvement: ["产物反馈", "Feedback"],
  ingress: ["入站请求", "Inbound request"],
  "ingress-retry": ["入站请求重试", "Inbound request retry"],
};

const decisions: Labels = {
  retry: ["重试", "Retry"],
  new_run: ["重新运行", "Start a new run"],
  patch_machine: ["调整机器", "Update Machine"],
  patch_operator: ["调整 Operator", "Update Operator"],
  combined: ["组合调整", "Combined changes"],
};

function labelFor(labels: Labels, key: string, locale: Locale, fallback = key): string {
  return Object.hasOwn(labels, key) ? labels[key][locale === "en-US" ? 1 : 0] : fallback;
}

export function runTriggerLabel(trigger: string, locale: Locale): string {
  return labelFor(triggers, trigger, locale);
}

export function improvementDecisionLabel(decision: string, locale: Locale): string {
  return labelFor(decisions, decision, locale);
}

export function statusLabel(status: unknown, locale: Locale, fallback = locale === "en-US" ? "Unknown" : "未知"): string {
  if (typeof status !== "string" || !status) return fallback;
  return labelFor(statuses, status.toLowerCase(), locale, status);
}
