import { deletionPhrases, type Locale } from "../../shared/locales";
import ja from "./locales/ja-JP";
import ko from "./locales/ko-KR";
import fr from "./locales/fr-FR";
import de from "./locales/de-DE";
import es from "./locales/es-ES";
import pt from "./locales/pt-BR";
import ru from "./locales/ru-RU";

export type { Locale } from "../../shared/locales";

const catalog = {
  "zh-CN": {
    navDashboard: "看板", navCompose: "编排", navAssets: "资产", navLogs: "日志", navSettings: "设置",
    dashboardHint: "工厂概况", composeHint: "工厂与生产单元", assetsHint: "输入与输出", logsHint: "运行与自治", settingsHint: "项目依赖配置",
    settings: "设置", language: "界面语言", promptLanguage: "提示词语言", chinese: "简体中文", english: "English",
    factoryProductionLine: "工厂产线", hiddenUnitCount: "已隐藏单元 {count} 个",
    canvasLoading: "正在加载画布…",
    factoryLinkDetails: "连线详情", factoryJoinLabel: "汇合策略", factoryJoinScope: "适用于该目标的所有上游，从下次启动生效。",
    factoryJoinEach: "每个来源成功后分别启动", factoryJoinAll: "全部上游成功后启动一次", factoryJoinAny: "任一上游成功后启动一次",
    factoryJoinLoading: "正在读取连线…", factoryJoinSave: "保存策略", factoryJoinSaved: "已保存汇合策略",
    factoryJoinError: "无法读取连线记录", factoryJoinSaveError: "无法保存汇合策略", factoryJoinForbidden: "当前账号没有管理该连线的权限。",
    factoryJoinBlocked: "等待其他上游", factoryJoinInput: "等待补充输入", factoryJoinFailed: "未启动", factoryJoinHistory: "上游触发记录",
    factoryJoinRetry: "补充输入", factoryJoinCancel: "取消补充", factoryJoinResume: "继续运行", factoryJoinResuming: "正在继续…",
    factoryJoinChanged: "这条连线已不再等待输入，请核对运行记录。", factoryJoinSource: "来源运行", factoryJoinRoot: "起始运行",
    factorySourceFailed: "上游运行失败", factorySourceCancelled: "上游已取消", factoryTargetDisabled: "目标已停用",
    factoryTargetAcceptance: "目标待验收", factoryNoWorkstations: "没有可执行工位", factoryTargetInvalid: "目标配置不可用",
    factoryContractInvalid: "请厂长核对目标的端口和质检配置",
    connectingFactory: "正在连接本地工厂", bootstrapFailed: "无法加载工厂数据", reloadScope: "重新加载",
    assetCreatedAt: "创建时间",
    factoryFilterLabel: "产线运行状态", factoryFilterAll: "全部", factoryFilterRunning: "运行中", factoryFilterIdle: "未运行",
    factoryFilterNoRunning: "暂无运行中的产线", factoryFilterNoIdle: "暂无未运行的产线",
    factorySelectedCount: "已选 {count} 个生产单元", factoryClearSelection: "清空选择",
    factoryExportSelected: "导出已选生产单元（{count}）", factoryExporting: "正在导出…", factoryExportError: "生产单元业务包导出失败",
    factoryExportDownloaded: "已开始下载业务包。",
    factoryExportSummary: "已导出 {systems} 个生产单元、{units} 个工位、{records} 条业务记录和 {files} 个文件。另有 {omitted} 项外部资源无法导出。",
    runtimeTitle: "运行环境", runtimeMode: "运行模式", runtimeLocal: "本机", runtimeContainer: "容器",
    storageLocal: "本地存储", storageProduction: "生产存储",
    runtimeCurrent: "当前使用 {name}", runtimePending: "尚未保存。下方 Harness 仍显示当前配置。",
    runtimeSave: "保存运行环境", runtimeSaving: "保存中…", runtimeSaved: "运行环境已保存",
    runtimeCheck: "检查本机环境", runtimeStart: "尝试启动 {name}", runtimeChecking: "检查中…",
    runtimeLocalHint: "源码 Machine、Web 应用、工位和 Harness 使用启动 MAO 的系统账号，拥有该账号的文件和网络权限。请只运行可信代码。",
    runtimeContainerHint: "新启动的源码 Machine、Web 应用和工位使用 {name} 容器。每种 Harness 可单独选择本机或容器。",
    runtimeScriptHint: "脚本 Operator 默认在宿主机执行，使用异步控制面时跟随所选环境。",
    runtimeBoundary: "切换不会迁移运行中的应用。内置浏览器始终在宿主机上独立运行。",
    runtimeEngine: "容器引擎与出网", runtimeMaintenance: "安装与升级",
    runtimePodmanPath: "Podman 可执行文件路径", runtimeKiriPath: "Kiri Unix Socket 路径",
    runtimeMirror: "Docker Hub 镜像源", runtimeRelay: "出网代理镜像（固定 SHA-256 摘要）",
    runtimeHosts: "允许出网的域名（逗号分隔）", runtimeGrace: "厂长未配置时的等待秒数（0 为立即提醒）",
    runtimeHarnessLocal: "本机模式统一在宿主机上启动 Harness，并保留已有的容器镜像绑定。",
    runtimeHarnessLocation: "更改运行位置会立即更新对应的厂长和 Operator 配置。单独改为本机会移除该 Harness 的镜像绑定。",
    runtimeProfiles: "厂长与 Operator", runtimeVault: "管理 Harness 凭据", runtimeAutoPath: "自动查找 podman",
    harnessNetwork: "容器网络", harnessHostNetwork: "本机网络", harnessBridged: "桥接联网",
    harnessBridgeDefault: "桥接（默认联网）", harnessEgress: "受控中继", harnessOffline: "离线",
    harnessUnsaved: "更改尚未保存", harnessSaved: "配置已保存，可以验证模型连通性。",
    harnessSave: "保存配置", harnessSaving: "保存中…", harnessCheck: "验证连通性", harnessChecking: "请求中…",
    harnessVerificationRequested: "验证请求已提交",
    harnessVerification: "验证状态", harnessVerified: "验证通过", harnessFailed: "验证失败", harnessVerifying: "验证中", harnessPending: "待验证",
    harnessRole: "目标角色", harnessForeman: "厂长 (Foreman)", harnessOperator: "操作工 (Operator)",
    harnessTarget: "官方 Harness", harnessChoose: "选择已启用的 Harness", harnessDefaultModel: "默认模型",
    harnessBaseUrl: "自定义 Base URL（可选）", harnessBaseUrlHint: "留空使用官方默认地址",
    harnessKey: "API Key（加密保存到本地 Vault）", harnessKeyHint: "输入对应官方 Harness 的 API Key…",
    harnessKeySave: "写入保险箱并绑定", harnessKeySaving: "加密写入中…", harnessKeyFailed: "保险箱凭据写入失败",
    harnessKeySaved: "已将 {target} 的 API Key 加密写入本地 Vault 并绑定。",
    runtimeGatewayHint: "网关在宿主机监听端口，将请求转发给 Web Machine。应用启动时使用已保存的运行环境。",
    gatewaySettingsTitle: "Machine 应用网关", gatewayRefresh: "刷新", gatewaySharedPort: "共享应用端口",
    gatewayPortUnset: "未启用", gatewayDecreasePort: "减小端口号", gatewayIncreasePort: "增大端口号",
    gatewaySavePort: "保存端口", gatewayPortSaved: "共享端口已保存", gatewayNoMachines: "暂无可配置的 Web Machine",
    gatewayMappingMode: "映射方式", gatewayPortMapping: "端口映射", gatewayPathMapping: "路径映射",
    gatewayIndependentPort: "独立对外端口", gatewayAppPath: "应用路径", gatewayMappingUnset: "未配置映射",
    gatewayConfigurePort: "配置端口", gatewayConfigurePath: "配置路径",
    gatewayMountManagement: "挂载到管理端口", gatewayMountShared: "挂载到共享应用端口",
    hiddenUnitsHint: "隐藏的生产单元仍可恢复和审计。", hiddenUnitNoDescription: "暂无说明", showProductionUnit: "显示生产单元",
    recycleDeleteUnit: "删除生产单元", recycleMove: "移至回收站", recycleMoving: "正在移至回收站…",
    recycleScopeLabel: "删除范围", recycleUnitOnly: "仅删除生产单元", recycleUnitAndProjects: "删除生产单元及关联项目",
    recycleDeleteEmptyUnit: "此生产单元将移至回收站。",
    recycleKeepProjects: "生产单元将移至回收站，其 {count} 个关联项目会保留为独立项目。恢复生产单元后会重新关联。",
    recycleDeleteScope: "此生产单元及其全部关联项目（{count} 个）将移至回收站。",
    recycleRetention: "删除后 24 小时内可恢复，到期后自动永久删除。若 MAO 已关闭，将在下次启动时清理。",
    recycleStopRuns: "删除会停止此生产单元的业务运行。相连的其他生产单元会保留。",
    recycleConfirmTitle: "确认删除生产单元", recycleConfirmPrompt: "请输入以下文字以确认删除。",
    recycleConfirmPhrase: deletionPhrases["zh-CN"], recycleConfirmInput: "删除确认文字",
    recycleCancel: "取消", recycleBin: "回收站", recycleBinLoading: "正在读取回收站…",
    recycleBinEmpty: "回收站为空。", recycleExpiresAt: "到期时间", recycleRestore: "恢复", recycleRestoring: "正在恢复…",
    recycleEntryUnitOnly: "仅生产单元",
    recycleEntryUnitOnlyWithProjects: "仅生产单元。恢复后会重新关联 {count} 个独立项目。",
    recycleEntryUnitAndProjects: "生产单元及 {count} 个关联项目",
    recycleRestored: "已恢复「{name}」。", recycleRetry: "重试",
    recycleConfirmationInvalid: "确认文字不匹配，请按显示的文字重新输入。",
    recycleStopPending: "已移至回收站。部分运行已取消，但执行器尚未确认停止，请检查运行日志。",
    recycleExpired: "此生产单元已过恢复期限。",
    recycleNotFound: "找不到此生产单元，可能已被恢复或删除。",
    recycleForbidden: "当前凭据没有执行此操作的权限。",
    recycleMoveFailed: "无法将生产单元移至回收站。",
    recycleLoadFailed: "无法读取回收站。",
    recycleRestoreFailed: "无法恢复生产单元。",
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
    traceTool: "工具", traceMailbox: "邮箱", traceCall: "工具调用", traceOperation: "邮箱操作",
    traceRead: "已查询", traceWritten: "已写入", traceBlocked: "仍阻塞", traceAccepted: "已受理", traceReturned: "已返回",
    traceStart: "开始", traceDuration: "耗时", traceEnd: "完成", traceErrorCode: "错误码",
    foremanDecision: "厂长决定采用「{decision}」", foremanDecisionPending: "等待厂长决定",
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
    factoryLinkDetails: "Link details", factoryJoinLabel: "Join policy", factoryJoinScope: "Applies to all incoming links for this destination starting with the next launch.",
    factoryJoinEach: "Start for each successful source run", factoryJoinAll: "Start once after all sources succeed", factoryJoinAny: "Start once when any source succeeds",
    factoryJoinLoading: "Loading link…", factoryJoinSave: "Save policy", factoryJoinSaved: "Join policy saved",
    factoryJoinError: "Could not load link history", factoryJoinSaveError: "Could not save the join policy", factoryJoinForbidden: "You don't have permission to manage this link.",
    factoryJoinBlocked: "Waiting for other sources", factoryJoinInput: "Waiting for inputs", factoryJoinFailed: "Not started", factoryJoinHistory: "Upstream triggers",
    factoryJoinRetry: "Supply inputs", factoryJoinCancel: "Cancel input", factoryJoinResume: "Continue run", factoryJoinResuming: "Continuing…",
    factoryJoinChanged: "This link no longer needs inputs. Check the run history.", factoryJoinSource: "Source run", factoryJoinRoot: "Initial run",
    factorySourceFailed: "Upstream run failed", factorySourceCancelled: "Upstream cancelled", factoryTargetDisabled: "Destination disabled",
    factoryTargetAcceptance: "Destination awaiting acceptance", factoryNoWorkstations: "No executable workstations", factoryTargetInvalid: "Destination unavailable",
    factoryContractInvalid: "Ask the Foreman to check the destination ports and review settings",
    connectingFactory: "Connecting to the local factory", bootstrapFailed: "Could not load factory data", reloadScope: "Reload",
    assetCreatedAt: "Created",
    factoryFilterLabel: "Production line status", factoryFilterAll: "All", factoryFilterRunning: "Running", factoryFilterIdle: "Idle",
    factorySelectedCount: "{count} production units selected", factoryClearSelection: "Clear selection",
    factoryExportSelected: "Export selected units ({count})", factoryExporting: "Exporting…", factoryExportError: "Could not export the production units",
    factoryExportDownloaded: "The business bundle download has started.",
    factoryExportSummary: "Exported {systems} production units, {units} workstations, {records} business records, and {files} files. {omitted} external resources could not be exported.",
    runtimeTitle: "Runtime environment", runtimeMode: "Execution mode", runtimeLocal: "Local host", runtimeContainer: "Container",
    storageLocal: "Local storage", storageProduction: "Production storage",
    runtimeCurrent: "Currently using {name}", runtimePending: "Unsaved change. Harnesses below still show their current settings.",
    runtimeSave: "Save runtime", runtimeSaving: "Saving…", runtimeSaved: "Runtime saved",
    runtimeCheck: "Check local host", runtimeStart: "Start {name}", runtimeChecking: "Checking…",
    runtimeLocalHint: "New source Machines, web apps, workstations and Harnesses use the MAO service account’s file and network permissions. Run trusted code only.",
    runtimeContainerHint: "New source Machines, web apps and workstations run in {name} containers. Each Harness can run locally or in a container.",
    runtimeScriptHint: "Script Operators run on the host by default. With the asynchronous control plane, they use the selected runtime.",
    runtimeBoundary: "Switching does not move running apps. The built-in browser runs independently on the MAO host.",
    runtimeEngine: "Container engine and network access", runtimeMaintenance: "Install and upgrade",
    runtimePodmanPath: "Podman executable path", runtimeKiriPath: "Kiri Unix socket path",
    runtimeMirror: "Docker Hub mirror", runtimeRelay: "Egress proxy image (pinned SHA-256 digest)",
    runtimeHosts: "Allowed domains (comma-separated)", runtimeGrace: "Seconds to wait for a Foreman (0 to alert immediately)",
    runtimeHarnessLocal: "Local mode starts Harnesses on the host and preserves their container image bindings.",
    runtimeHarnessLocation: "Changing a location immediately updates matching Foreman and Operator profiles. Selecting the local host removes their image bindings.",
    runtimeProfiles: "Foreman and Operator", runtimeVault: "Manage Harness credentials", runtimeAutoPath: "Find podman automatically",
    harnessNetwork: "Container network", harnessHostNetwork: "Host network", harnessBridged: "Bridged network",
    harnessBridgeDefault: "Bridged (default)", harnessEgress: "Controlled relay", harnessOffline: "Offline",
    harnessUnsaved: "Unsaved changes", harnessSaved: "Configuration saved. You can now verify connectivity.",
    harnessSave: "Save configuration", harnessSaving: "Saving…", harnessCheck: "Verify connectivity", harnessChecking: "Requesting…",
    harnessVerificationRequested: "Verification requested.",
    harnessVerification: "Verification", harnessVerified: "Verified", harnessFailed: "Failed", harnessVerifying: "Verifying", harnessPending: "Not yet verified",
    harnessRole: "Target role", harnessForeman: "Foreman", harnessOperator: "Operator",
    harnessTarget: "Official Harness", harnessChoose: "Select an enabled Harness", harnessDefaultModel: "Default model",
    harnessBaseUrl: "Custom base URL (optional)", harnessBaseUrlHint: "Leave blank to use the official endpoint",
    harnessKey: "API key (encrypted in the local Vault)", harnessKeyHint: "Enter the API key for this Harness…",
    harnessKeySave: "Save and bind key", harnessKeySaving: "Saving key…", harnessKeyFailed: "Could not save the key in the Vault.",
    harnessKeySaved: "The API key for {target} was encrypted and bound in the local Vault.",
    runtimeGatewayHint: "The gateway listens on the host and forwards requests to web Machines. Apps use the saved runtime when they start.",
    gatewaySettingsTitle: "Machine app gateway", gatewayRefresh: "Refresh", gatewaySharedPort: "Shared app port",
    gatewayPortUnset: "Disabled", gatewayDecreasePort: "Decrease port number", gatewayIncreasePort: "Increase port number",
    gatewaySavePort: "Save port", gatewayPortSaved: "Shared port saved", gatewayNoMachines: "No configurable web Machines",
    gatewayMappingMode: "Mapping type", gatewayPortMapping: "Port mapping", gatewayPathMapping: "Path mapping",
    gatewayIndependentPort: "Dedicated public port", gatewayAppPath: "App path", gatewayMappingUnset: "No mapping configured",
    gatewayConfigurePort: "Configure port", gatewayConfigurePath: "Configure path",
    gatewayMountManagement: "Mount on the management port", gatewayMountShared: "Mount on the shared app port",
    factoryFilterNoRunning: "No production lines are running", factoryFilterNoIdle: "No idle production lines",
    hiddenUnitsHint: "Hidden production units can be restored and audited.", hiddenUnitNoDescription: "No description", showProductionUnit: "Show unit",
    recycleDeleteUnit: "Delete production unit", recycleMove: "Move to Recycle Bin", recycleMoving: "Moving to Recycle Bin…",
    recycleScopeLabel: "Deletion scope", recycleUnitOnly: "Production unit only", recycleUnitAndProjects: "Production unit and associated projects",
    recycleDeleteEmptyUnit: "This production unit will move to the Recycle Bin.",
    recycleKeepProjects: "The production unit will move to the Recycle Bin. Its associated projects ({count}) will become independent. Restoring the unit will link them again.",
    recycleDeleteScope: "This production unit and all its associated projects ({count}) will move to the Recycle Bin.",
    recycleRetention: "You have 24 hours to restore deleted items. MAO permanently deletes expired items automatically or at the next startup if it was closed.",
    recycleStopRuns: "Deleting will stop this production unit’s runs. Connected production units will stay in place.",
    recycleConfirmTitle: "Confirm production unit deletion", recycleConfirmPrompt: "Enter the phrase below to confirm deletion.",
    recycleConfirmPhrase: deletionPhrases["en-US"], recycleConfirmInput: "Deletion confirmation phrase",
    recycleCancel: "Cancel", recycleBin: "Recycle Bin", recycleBinLoading: "Loading Recycle Bin…",
    recycleBinEmpty: "The Recycle Bin is empty.", recycleExpiresAt: "Expires", recycleRestore: "Restore", recycleRestoring: "Restoring…",
    recycleEntryUnitOnly: "Production unit only",
    recycleEntryUnitOnlyWithProjects: "Production unit only. Restoring it will link the independent projects ({count}) again.",
    recycleEntryUnitAndProjects: "Production unit and associated projects ({count})",
    recycleRestored: "Restored “{name}”.", recycleRetry: "Retry",
    recycleConfirmationInvalid: "The confirmation phrase doesn’t match. Enter the phrase exactly as shown.",
    recycleStopPending: "Moved to the Recycle Bin. Runs were cancelled, but some workers have not confirmed they stopped. Check the run logs.",
    recycleExpired: "The recovery window for this production unit has ended.",
    recycleNotFound: "This production unit could not be found. It may have been restored or deleted.",
    recycleForbidden: "Your credentials don’t allow this action.",
    recycleMoveFailed: "Could not move the production unit to the Recycle Bin.",
    recycleLoadFailed: "Could not load the Recycle Bin.",
    recycleRestoreFailed: "Could not restore the production unit.",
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
    traceTool: "TOOL", traceMailbox: "MAILBOX", traceCall: "Tool call", traceOperation: "Mailbox operation",
    traceRead: "Read", traceWritten: "Written", traceBlocked: "Still blocked", traceAccepted: "Accepted", traceReturned: "Returned",
    traceStart: "Started", traceDuration: "Duration", traceEnd: "Finished", traceErrorCode: "Error code",
    foremanDecision: "Foreman selected “{decision}”", foremanDecisionPending: "Awaiting a Foreman decision",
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
  "暂无资源请求": "No resource requests",
  "没有可展示的产线结构": "No production line structure to display", "适应画布": "Fit canvas", "缩小": "Zoom out", "放大": "Zoom in",
  "先配置厂长 Harness": "Configure the Foreman Harness first",
  "厂长请求": "Foreman request", "上传本地项目": "Upload local project", "上传并继续": "Upload and continue",
  "等待上传": "Waiting for upload",
  "选择文件夹": "Choose folder", "选择文件": "Choose files", "上传中…": "Uploading…", "稍后处理": "Handle later",
  "上传前请确认项目中没有密钥或其他私密文件。": "Check that the project contains no secrets or other private files before uploading.",
  "没有可上传的文件，请重新选择。": "No files to upload. Choose another folder or files.",
  "进入编排配置": "Open composition settings", "底层保险箱直配": "Configure the Vault directly",
  "打开编排": "Open composition", "最近运行": "Recent runs", "最近日志": "Recent logs", "条": "items", "项": "items",
  "宪法": "Constitution", "基本宪法": "Basic constitution", "自定义宪法": "Custom constitution",
  "修改宪法": "Amend constitution", "宪法修改方案": "Proposed changes to the constitution",
  "修改方案": "Proposed changes", "发送给厂长": "Send to Foreman",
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

export const messages: Record<Locale, Record<TranslationKey, string>> = {
  ...catalog, "ja-JP": ja, "ko-KR": ko, "fr-FR": fr, "de-DE": de,
  "es-ES": es, "pt-BR": pt, "ru-RU": ru,
};

export function t(locale: Locale, key: TranslationKey): string {
  return messages[locale]?.[key] ?? catalog["zh-CN"][key];
}

/** Substitute named parameters in one pass so user text never becomes a second placeholder. */
export function formatMessage<T extends Record<keyof T, string | number>>(locale: Locale, key: TranslationKey, values: T): string {
  const params: Record<string, string | number> = values;
  const numbers = new Intl.NumberFormat(locale);
  let pattern = t(locale, key);
  if (locale === "en-US" && key === "factorySelectedCount" && params.count === 1) {
    pattern = "{count} production unit selected";
  }
  if (locale === "en-US" && key === "factoryExportSummary") {
    const unit = params.systems === 1 ? "production unit" : "production units";
    const station = params.units === 1 ? "workstation" : "workstations";
    const record = params.records === 1 ? "business record" : "business records";
    const file = params.files === 1 ? "file" : "files";
    const resource = params.omitted === 1 ? "external resource" : "external resources";
    pattern = `Exported {systems} ${unit}, {units} ${station}, {records} ${record}, and {files} ${file}. {omitted} ${resource} could not be exported.`;
  }
  return pattern.replace(/\{(\w+)\}/g, (token, name: string) => {
    const value = params[name];
    return !Object.hasOwn(params, name) ? token : typeof value === "number" ? numbers.format(value) : value;
  });
}
