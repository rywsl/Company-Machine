export type Locale = "zh-CN" | "en-US";

const catalog = {
  "zh-CN": {
    navDashboard: "看板", navCompose: "编排", navAssets: "资产", navLogs: "日志", navSettings: "设置",
    dashboardHint: "工厂概况", composeHint: "工厂与生产单元", assetsHint: "输入与输出", logsHint: "运行与自治", settingsHint: "项目依赖配置",
    settings: "设置", language: "界面语言", promptLanguage: "提示词语言", chinese: "简体中文", english: "English",
    factoryProductionLine: "工厂产线", hiddenUnitCount: "已隐藏单元 {count} 个",
    canvasLoading: "正在加载画布…",
    assetCreatedAt: "创建时间",
    factoryFilterLabel: "产线运行状态", factoryFilterAll: "全部", factoryFilterRunning: "运行中", factoryFilterIdle: "未运行",
    factoryFilterNoRunning: "暂无运行中的产线", factoryFilterNoIdle: "暂无未运行的产线",
    factorySelectedCount: "已选 {count} 个生产单元", factoryClearSelection: "清空选择",
    factoryExportSelected: "导出已选生产单元（{count}）", factoryExporting: "正在导出…", factoryExportError: "生产单元业务包导出失败",
    factoryExportDownloaded: "已开始下载业务包。",
    factoryExportSummary: "已导出 {systems} 个生产单元、{units} 个工位、{records} 条业务记录和 {files} 个文件。{redacted} 项已脱敏，{omitted} 项已省略。",
    gatewaySettingsTitle: "Machine 应用网关", gatewayRefresh: "刷新", gatewaySharedPort: "共享应用端口",
    gatewayPortUnset: "未启用", gatewayDecreasePort: "减小端口号", gatewayIncreasePort: "增大端口号",
    gatewaySavePort: "保存端口", gatewayPortSaved: "共享端口已保存", gatewayNoMachines: "暂无可配置的 Web Machine",
    gatewayMappingMode: "映射方式", gatewayPortMapping: "端口映射", gatewayPathMapping: "路径映射",
    gatewayIndependentPort: "独立对外端口", gatewayAppPath: "应用路径", gatewayMappingUnset: "未配置映射",
    gatewayConfigurePort: "配置端口", gatewayConfigurePath: "配置路径",
    gatewayMountManagement: "挂载到管理端口", gatewayMountShared: "挂载到共享应用端口",
    hiddenUnitsHint: "隐藏的生产单元仍可恢复和审计。", hiddenUnitNoDescription: "暂无说明", showProductionUnit: "显示生产单元",
    appearance: "外观", catBackground: "猫咪背景", catBackgroundHint: "在主页面和加载界面显示猫咪背景，仅保存在当前浏览器。", enabled: "开启", disabled: "关闭",
    foremanExecutionMode: "执行模式", foremanPlanMode: "计划模式",
    foremanSessionMaintenance: "厂长会话维护", foremanFreshSession: "下次使用新会话",
    foremanFreshSessionHint: "旧会话无法继续时，可让本机厂长在下次对话时启动新会话。聊天记录会保留。",
    foremanFreshSessionSaved: "已设置，下次对话将使用新会话。", foremanFreshSessionFailed: "会话设置保存失败",
    foremanSwitchToPlan: "切换到计划模式", foremanSwitchToExecution: "切换到执行模式",
    foremanProposedPlan: "拟定计划", foremanPlanDraft: "正在拟定…", foremanPlanReview: "等待确认", foremanPlanProgress: "计划进度",
    foremanExecutePlan: "执行计划", foremanSuggestRevision: "提出修改意见", foremanStartingPlan: "正在启动…", foremanPlanExecuting: "已发起执行",
    foremanPlanModeError: "无法切换计划模式", foremanPlanExecuteError: "无法执行此计划",
    foremanPlanPending: "待处理", foremanPlanInProgress: "进行中", foremanPlanCompleted: "已完成",
    faultRecheckDependency: "外部依赖", faultRecheckOwner: "责任方", faultRecheckWakeAt: "最晚唤醒",
    faultRecheckWoken: "已唤醒", faultRecheckEvidenceChanged: "故障证据变化", faultRecheckEarly: "证据变化时提前检查",
    faultRecheckCancel: "取消复查", faultRecheckCancelling: "取消中…", faultRecheckCancelled: "已取消复查",
    faultRecheckChanged: "复查状态已变化，已请求刷新。", faultRecheckCancelError: "无法取消复查",
    logsCategory: "日志分类", logsAll: "全部", logsRun: "运行与产物", logsForeman: "厂长自治",
    logsReview: "复查", logsSecurity: "安全与边界", logsException: "异常",
    reviewLogScheduled: "已登记复查", reviewLogWoken: "已唤醒厂长复查", reviewLogDeadline: "已达到复查时间",
    reviewLogRequeued: "已重新派发故障信号", reviewLogEmpty: "暂无复查记录。",
    scheduledTasks: "计划任务", scheduledTasksRefresh: "刷新", scheduledTasksLoading: "正在读取计划任务…",
    scheduledTasksEmpty: "暂无待执行的计划任务。", scheduledTasksUnavailable: "无法读取计划任务。",
    scheduledTasksForbidden: "当前账号没有计划任务的操作权限。", scheduledTasksLoadForbidden: "当前账号无法查看计划任务。",
    scheduledTasksChanged: "任务状态已变化，正在刷新队列。", scheduledTasksViewRun: "查看运行",
    scheduledFaultFollowup: "故障复查", scheduledPatrol: "厂长巡检", patrolInterval: "巡检间隔（小时）",
    patrolEnabled: "已开启厂长巡检", patrolDisabled: "已关闭厂长巡检",
    scheduledPatrolCancel: "取消本次巡检", scheduledPatrolCancelling: "取消中…", showMorePatrols: "查看更多巡检",
    scheduledPatrolCancelled: "已取消所选场次。", scheduledPatrolCancelError: "无法取消本次巡检。",
  },
  "en-US": {
    navDashboard: "Dashboard", navCompose: "Compose", navAssets: "Assets", navLogs: "Logs", navSettings: "Settings",
    dashboardHint: "Factory overview", composeHint: "Factory and workareas", assetsHint: "Inputs and outputs", logsHint: "Runs and autonomy", settingsHint: "Project dependencies",
    settings: "Settings", language: "Interface language", promptLanguage: "Prompt language", chinese: "简体中文", english: "English",
    factoryProductionLine: "Factory production line", hiddenUnitCount: "Hidden units ({count})",
    canvasLoading: "Loading canvas…",
    assetCreatedAt: "Created",
    factoryFilterLabel: "Production line status", factoryFilterAll: "All", factoryFilterRunning: "Running", factoryFilterIdle: "Idle",
    factorySelectedCount: "{count} production units selected", factoryClearSelection: "Clear selection",
    factoryExportSelected: "Export selected units ({count})", factoryExporting: "Exporting…", factoryExportError: "Could not export the production units",
    factoryExportDownloaded: "The business bundle download has started.",
    factoryExportSummary: "Exported {systems} production units, {units} workstations, {records} business records, and {files} files. Redacted {redacted} items and omitted {omitted}.",
    gatewaySettingsTitle: "Machine app gateway", gatewayRefresh: "Refresh", gatewaySharedPort: "Shared app port",
    gatewayPortUnset: "Disabled", gatewayDecreasePort: "Decrease port number", gatewayIncreasePort: "Increase port number",
    gatewaySavePort: "Save port", gatewayPortSaved: "Shared port saved", gatewayNoMachines: "No configurable web Machines",
    gatewayMappingMode: "Mapping type", gatewayPortMapping: "Port mapping", gatewayPathMapping: "Path mapping",
    gatewayIndependentPort: "Dedicated public port", gatewayAppPath: "App path", gatewayMappingUnset: "No mapping configured",
    gatewayConfigurePort: "Configure port", gatewayConfigurePath: "Configure path",
    gatewayMountManagement: "Mount on the management port", gatewayMountShared: "Mount on the shared app port",
    factoryFilterNoRunning: "No production lines are running", factoryFilterNoIdle: "No idle production lines",
    hiddenUnitsHint: "Hidden production units can be restored and audited.", hiddenUnitNoDescription: "No description", showProductionUnit: "Show unit",
    appearance: "Appearance", catBackground: "Cat background", catBackgroundHint: "Show the cat background on the main page and loading screen. Saved only in this browser.", enabled: "On", disabled: "Off",
    foremanExecutionMode: "Execution mode", foremanPlanMode: "Plan mode",
    foremanSessionMaintenance: "Foreman session maintenance", foremanFreshSession: "Use a new session next time",
    foremanFreshSessionHint: "If a session cannot resume, start a new local Foreman session on the next turn. Your chat history is preserved.",
    foremanFreshSessionSaved: "The next turn will use a new session.", foremanFreshSessionFailed: "Could not update the session setting",
    foremanSwitchToPlan: "Switch to plan mode", foremanSwitchToExecution: "Switch to execution mode",
    foremanProposedPlan: "Proposed plan", foremanPlanDraft: "Drafting…", foremanPlanReview: "Awaiting review", foremanPlanProgress: "Plan progress",
    foremanExecutePlan: "Execute plan", foremanSuggestRevision: "Suggest changes", foremanStartingPlan: "Starting…", foremanPlanExecuting: "Execution requested",
    foremanPlanModeError: "Could not change plan mode", foremanPlanExecuteError: "Could not execute this plan",
    foremanPlanPending: "Pending", foremanPlanInProgress: "In progress", foremanPlanCompleted: "Completed",
    faultRecheckDependency: "External dependency", faultRecheckOwner: "Owner", faultRecheckWakeAt: "Wake-up deadline",
    faultRecheckWoken: "Woken", faultRecheckEvidenceChanged: "Fault evidence changed", faultRecheckEarly: "Check early if evidence changes",
    faultRecheckCancel: "Cancel recheck", faultRecheckCancelling: "Cancelling…", faultRecheckCancelled: "Recheck cancelled",
    faultRecheckChanged: "Recheck status changed. Refresh requested.", faultRecheckCancelError: "Could not cancel the recheck",
    logsCategory: "Log categories", logsAll: "All", logsRun: "Runs and artifacts", logsForeman: "Foreman activity",
    logsReview: "Follow-ups", logsSecurity: "Security", logsException: "Exceptions",
    reviewLogScheduled: "Follow-up scheduled", reviewLogWoken: "Foreman woken for follow-up", reviewLogDeadline: "Follow-up became due",
    reviewLogRequeued: "Fault signal requeued", reviewLogEmpty: "No follow-up records yet.",
    scheduledTasks: "Scheduled tasks", scheduledTasksRefresh: "Refresh", scheduledTasksLoading: "Loading scheduled tasks…",
    scheduledTasksEmpty: "No pending scheduled tasks.", scheduledTasksUnavailable: "Could not load scheduled tasks.",
    scheduledTasksForbidden: "Your account cannot manage scheduled tasks.", scheduledTasksLoadForbidden: "Your account cannot view scheduled tasks.",
    scheduledTasksChanged: "The task changed. Refreshing the queue.", scheduledTasksViewRun: "View run",
    scheduledFaultFollowup: "Fault recheck", scheduledPatrol: "Foreman patrol", patrolInterval: "Patrol interval (hours)",
    patrolEnabled: "Foreman patrol enabled.", patrolDisabled: "Foreman patrol disabled.",
    scheduledPatrolCancel: "Cancel this patrol", scheduledPatrolCancelling: "Cancelling…", showMorePatrols: "Show more patrols",
    scheduledPatrolCancelled: "The selected patrol was cancelled.", scheduledPatrolCancelError: "Could not cancel this patrol.",
  },
} as const;

const pageTextCatalog: Record<string, string> = {
  "项目依赖与系统底座": "Project dependencies and platform foundation",
  "先查看核心就绪状态，再按需调整 Harness、容器沙箱、出网和宪法编译设置。修改会即时生效。": "Check core readiness first, then adjust Harness, container sandbox, egress, and constitution compilation settings. Changes apply immediately.",
  "容器运行时": "Container runtime", "状态": "Status", "版本": "Version", "当前容器引擎": "Current container engine",
  "正在探测 Podman 运行时": "Probing Podman runtime", "状态库": "State database", "对象存储": "Object storage", "密钥": "Secrets",
  "切换后点击下方保存，状态和实际启动路径会一起更新。": "Save below to update status and the actual launch path.",
  "尝试启动 Podman": "Try starting Podman", "存储与密钥": "Storage and secrets", "可用": "Available",
  "Harness 与 Vault 凭据": "Harness and Vault credentials", "运行参数": "Execution parameters",
  "编辑厂长参数": "Edit Foreman settings", "配置 Operator Harness": "Configure Operator Harness",
  "厂长效果": "Foreman effort", "厂长上下文窗口": "Foreman context window",
  "Operator 效果": "Operator effort", "Operator 上下文窗口": "Operator context window",
  "厂长运行位置": "Foreman execution location", "网络权限": "Network access", "会话方式": "Session mode",
  "单次预算": "Per-session budget", "每日预算": "Daily budget", "容器引擎与沙箱出网": "Container engine and sandbox egress",
  "容器引擎与沙箱出网底层": "Container engine and sandbox egress",
  "工厂边界": "Factory boundary", "宪法自然语言": "Natural-language constitution", "默认边界": "Default boundary",
  "单工位预算上限": "Per-station budget limit", "单产线预算上限": "Per-production-line budget limit",
  "编辑自然语言草案": "Edit natural-language draft", "查看边界状态": "View boundary status",
  "看板": "Dashboard", "工厂概况": "Factory overview", "编排": "Compose", "工厂与生产单元": "Factory and production units",
  "资产": "Assets", "输入与输出": "Inputs and outputs", "日志": "Logs", "运行与自治": "Runs and autonomy",
  "← 返回工厂": "← Back to factory", "产物": "Artifacts", "物料": "Materials", "产物生成": "Artifact created",
  "项目依赖配置": "Project dependencies", "在线": "Online", "待观测": "Pending observation", "未配置": "Not configured",
  "当前运行": "Currently running", "运行中的工位": "Running workstations", "当前无运行": "No running workstations", "完成运行": "Completed runs", "已完成的业务运行": "Completed business runs",
  "查看工厂编排": "View factory composition",
  "生产单元": "Production units", "从现有产线聚合": "Aggregated from the current production line", "现有产线聚合": "Aggregated from the current production line", "由现有产线聚合": "Aggregated from the current production line", "异常": "Exceptions", "失败的业务运行": "Failed business runs",
  "项目资源": "Project resources", "查看项目资源请求": "View project resource requests", "暂无 Harness": "No Harness configured",
  "没有可展示的产线结构": "No production line structure to display", "适应画布": "Fit canvas", "缩小": "Zoom out", "放大": "Zoom in",
  "导入项目": "Import project", "先配置厂长 Harness": "Configure the Foreman Harness first",
  "进入编排配置": "Open composition settings", "底层保险箱直配": "Configure the Vault directly",
  "打开编排": "Open composition", "最近运行": "Recent runs", "最近日志": "Recent logs", "条": "items", "项": "items",
  "人决定工厂方向。厂长管理工位和业务流程，项目只申请运行所需的密钥。": "People set the factory direction. The Foreman manages stations and business processes, while projects request only the credentials they need to run.",
  "厂长边界": "Foreman boundary", "人": "Human", "宪法": "Constitution",
  "名称": "Name", "运行位置": "Execution location", "容器": "Container", "本机": "Local host", "单轮会话": "Single-turn session", "待配置": "Not configured",
  "已启用": "Enabled", "未启用": "Disabled", "保存配置": "Save configuration", "验证连通性": "Verify connectivity",
  "重试": "Retry", "关闭侧边栏": "Close sidebar", "打开 MAO 侧边栏": "Open MAO sidebar", "打开厂长副驾": "Open Foreman copilot",
  "切换主题": "Toggle theme", "切换浅色主题": "Switch to light theme", "切换深色主题": "Switch to dark theme",
};

export function translateDom(locale: Locale): void {
  if (typeof document === "undefined" || locale !== "en-US") return;
  const translate = (value: string) => pageTextCatalog[value] ?? value;
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  while (walker.nextNode()) nodes.push(walker.currentNode as Text);
  for (const node of nodes) {
    const value = node.nodeValue?.trim();
    if (!value) continue;
    const next = translate(value);
    if (next !== value) node.nodeValue = node.nodeValue?.replace(value, next) ?? next;
  }
  for (const element of Array.from(document.querySelectorAll<HTMLElement>("[aria-label], [title], [placeholder]"))) {
    for (const attribute of ["aria-label", "title", "placeholder"] as const) {
      const value = element.getAttribute(attribute);
      if (value) element.setAttribute(attribute, translate(value));
    }
  }
}

export type TranslationKey = keyof typeof catalog["zh-CN"];

export function t(locale: Locale, key: TranslationKey): string {
  return catalog[locale]?.[key] ?? catalog["zh-CN"][key];
}
