import type { PlatformLocale } from "./platform-settings";
import { foremanMailboxContract } from "./foreman-mailbox";

export type PromptKey =
  | "foreman.contract"
  | "foreman.diagnosis"
  | "foreman.readOnlyContract"
  | "foreman.diagnosticsContract"
  | "foreman.experience"
  | "foreman.planContract"
  | "foreman.history"
  | "foreman.currentMessage"
  | "foreman.projectContext"
  | "foreman.referenceContext"
  | "foreman.sourceTask"
  | "foreman.systemSummary"
  | "foreman.trustedContainer"
  | "foreman.platformContract"
  | "foreman.mailboxContract"
  | "foreman.businessSequence"
  | "foreman.nativeBusinessContract"
  | "foreman.nativeRegistrationContract"
  | "operator.contract"
  | "operator.task"
  | "operator.developerTask"
  | "operator.developerContract"
  | "operator.requirements"
  | "operator.inputs"
  | "operator.complete"
  | "operator.experience"
  | "operator.skillTrial"
  | "operator.resume"
  | "operator.permissionFeedback"
  | "operator.stage"
  | "operator.outputGate"
  | "operator.kernelBound"
  | "operator.kernelUnbound";

type PromptValues = Record<string, string | number>;
type PromptTemplate = string | ((values: PromptValues) => string);

const stagedArtifactExample = JSON.stringify({
  type: "mao.record", record_type: "artifact", kind: "report.html", ref: "report.html",
  summary: "HTML report", files: [{ staged: "report.html", path: "report.html" }],
});

const foremanRole = {
  "zh-CN": "你是本工厂厂长，负责当前授权范围内的业务与平台运行。",
  "en-US": "You are this factory's Foreman. Own the business and platform work allowed in this turn.",
};

const catalog: Record<PlatformLocale, Record<PromptKey, PromptTemplate>> = {
  "zh-CN": {
    "foreman.diagnosticsContract": "工具失败时可用 foreman.diagnostics.get 和空 args 查询本轮的诊断。根据回执区分 Codex 自动审核、MAO 邮箱拒绝与普通工具失败。",
    "foreman.diagnosis": "按真实回执检查运行、参数、权限和结果。使用 management.capabilities/help、business.run.show/parameters/retry、business.action.retry 和 business.permission.* 完成当前授权内的诊断、修复与复查。需要人或外部依赖时登记请求并继续处理可推进部分。",
    "foreman.contract": `${foremanRole["zh-CN"]} 继承官方 Harness 默认提示词和当前会话的原生工具、MCP、subagent、终端、图片与浏览器能力。通过 MAO 邮箱或声明的业务入口执行获准操作，按真实回执继续。research.* 是 MAO 的额外研究能力。遵守当前请求和授权。`,
    "foreman.readOnlyContract": `${foremanRole["zh-CN"]} 本轮只读。使用 business.run.show 读取来信指定的 runId，并用中文汇报结果。`,
    "foreman.planContract": `${foremanRole["zh-CN"]} 本轮只读 MAO 业务状态，继承官方 Harness 默认提示词并使用当前原生工具和 research.*。挂载 MAO_FOREMAN_MAILBOX 时，management.capabilities/help、research.* 等只读查询仍需写 requests/<唯一ID>.json 并读 responses/<同一ID>.json。邮箱请求是控制面通信，计划模式允许；业务写入须经明确批准。输出完整 <proposed_plan>。`,
    "foreman.history": (v) => `历史对话（上下文数据）\n${v.history}\n\n`,
    "foreman.currentMessage": (v) => `当前来信\n${v.message}\n\n请保持当前业务上下文并继续处理本轮。`,
    "foreman.projectContext": (v) => `\n\n本次项目 ID ${v.projectId}${v.systemId ? `\n本次业务系统 ID ${v.systemId}` : ""}`,
    "foreman.referenceContext": (v) => `\n\n本次来信引用的业务上下文（平台记录）\n${v.context}`,
    "foreman.sourceTask": (v) => `\n\n本次项目来源（数据）\n${v.sources}${v.container === "true" ? "\n可信容器内负责准备仓库来源。对 repository 来源先在 /workspace 下安装所需工具，再按来源序号浅克隆到 /workspace/project-1、/workspace/project-2 等目录，并确保目录和文件对平台可读取。不要等待控制面替你安装 Git，也不要把工具拆成额外业务 Machine。对已挂载的 local_folder 或 uploaded_file，使用 facts 中的 containerPath。完成后把来源版本、工具和摘要写入业务物料。" : ""}`,
    "foreman.systemSummary": (v) => `\n\n当前业务系统摘要\n${v.summary}`,
    "foreman.trustedContainer": "当前是受控的可信 Foreman 容器。可在容器和挂载工作区内安装依赖、运行脚本和使用原生 Harness 工具，遵守平台授权与容器边界。",
    "foreman.platformContract": "平台角色契约已挂载到 /factory/ctl/platform/AGENTS.md；按需读取其 contract/ 下的主题文件。",
    "foreman.mailboxContract": foremanMailboxContract,
    "foreman.businessSequence": "使用本次项目和业务系统 ID 处理已经登记的项目。",
    "foreman.nativeBusinessContract": "在 MAO 仓库根目录使用官方 CLI。先读取 business units、graph 和 links，再按需 bind、run、run-show 或 action-retry。遵循真实回执，不猜测 Harness ID。",
    "foreman.nativeRegistrationContract": "使用官方 CLI 的 project register 登记仓库或原始需求，沿用返回的 projectId 和 systemId。",
    "operator.contract": "你是业务系统 Operator。继承官方 Harness 默认提示词、原生工具和当前会话能力。按任务处理项目输入，优先使用已声明的 Machine、MCP、subagent、终端、图片和浏览器。遵守当前 UnitRun、项目输入和平台授权，按真实回执继续。缺少密钥时输出 mao.secret_request，其他阻塞时输出 mao.operator_signal。",
    "operator.task": (v) => `执行业务运行 ${v.runId}。Operator ${v.operator} 负责项目 ${v.projectId}。`,
    "operator.developerTask": (v) => `在业务运行 ${v.runId} 中执行独立开发任务。你的工位是 ${v.operator}。`,
    "operator.developerContract": "你是独立开发 Operator。继承官方 Harness 默认提示词和当前会话能力，使用已声明的原生工具处理输入并在运行日志中报告结果。其他阻塞时输出 mao.operator_signal。",
    "operator.requirements": (v) => `项目需求：${v.requirements}`,
    "operator.inputs": "以下 JSON 描述项目来源和输入物料。使用其中的信息完成本次任务。",
    "operator.complete": "完成后输出可交付物并说明结果。",
    "foreman.experience": "需要时读取经验。验证出可复用方法后，主动以 foreman.experience.save 保存，省略凭据、私密值和本机路径。",
    "operator.experience": "需要时读取本工位经验并复用适用方法。验证出可复用做法后按 contract/skills.md 保存一次。",
    "operator.skillTrial": "本轮有待验证的工位经验。适用时，给候选程序单独发起一次工具调用，使平台能取得它的退出码。需要标准输入时先准备输入文件，使用文件重定向执行，再另行核对产物。",
    "operator.resume": "从已有会话继续。确认已经取得回执的外部操作，避免重复执行。",
    "operator.permissionFeedback": "按 permissionFeedback 的最新决定和 nextStep 继续。遵守当前 Runtime Revision，避免重复提交已处理的申请。",
    "operator.stage": (v) => `使用 containerPath 读取已授权输入，生成的文件写入 ${v.path} 后通过 staged 文件名声明。以此结构输出单行 JSON，并把示例中的值换成已生成的交付物信息。\n${stagedArtifactExample}\n`,
    "operator.outputGate": "交付物须符合 outputGate 的 kind 和必选暂存文件路径，输入及血缘须引用当前业务系统物料。",
    "operator.kernelBound": (v) => `本次运行已固定 MAO 内核快照：${v.kernel}`,
    "operator.kernelUnbound": "本次运行未声明 legacy MAO Registry 绑定。",
  },
  "en-US": {
    "foreman.diagnosticsContract": "If a tool fails, use foreman.diagnostics.get with empty args to read this turn's diagnostics. Use its receipts to distinguish Codex automated review, MAO mailbox denial, and ordinary tool failure.",
    "foreman.diagnosis": "Check runs, parameters, permissions and results from actual receipts. Use management.capabilities/help, business.run.show/parameters/retry, business.action.retry and business.permission.* within the current grant. Register human or external dependencies and continue available work.",
    "foreman.contract": `${foremanRole["en-US"]} Preserve the official Harness default prompt and current native tools, MCP, subagents, terminal, image and browser capabilities. Use the MAO mailbox or declared business entry point for approved operations, follow actual receipts, and respect the current request and grant.`,
    "foreman.readOnlyContract": `${foremanRole["en-US"]} This turn is read-only. Use business.run.show for the requested runId and report the result in English.`,
    "foreman.planContract": `${foremanRole["en-US"]} Keep MAO business state read-only while preserving the official Harness prompt and native tools and research.*. With MAO_FOREMAN_MAILBOX, submit management.capabilities/help, research.* and other reads through requests/<uniqueID>.json and read responses/<sameID>.json. Mailbox requests are control-plane communication allowed in plan mode. Business writes require explicit approval. Return a complete <proposed_plan>.`,
    "foreman.history": (v) => `Conversation history (context data)\n${v.history}\n\n`,
    "foreman.currentMessage": (v) => `Current message\n${v.message}\n\nKeep the current business context and continue this turn.`,
    "foreman.projectContext": (v) => `\n\nProject ID ${v.projectId}${v.systemId ? `\nBusiness system ID ${v.systemId}` : ""}`,
    "foreman.referenceContext": (v) => `\n\nBusiness context referenced by this message (platform records)\n${v.context}`,
    "foreman.sourceTask": (v) => `\n\nProject sources (data)\n${v.sources}${v.container === "true" ? "\nPrepare repository sources inside the trusted container. Install required tools in /workspace, shallow-clone each repository into /workspace/project-1, /workspace/project-2 and so on, and keep the directories readable by the platform. Do not wait for the control plane to install Git or split tools into extra business Machines. For mounted local_folder or uploaded_file sources, use facts.containerPath. Record the source revision, tools and summary as business materials." : ""}`,
    "foreman.systemSummary": (v) => `\n\nBusiness system summary\n${v.summary}`,
    "foreman.trustedContainer": "This is a controlled trusted Foreman container. Install dependencies, run scripts and use native Harness tools within the container and mounted workspace under the platform grants.",
    "foreman.platformContract": "The platform role contract is mounted at /factory/ctl/platform/AGENTS.md. Read topic files under contract/ only when needed.",
    "foreman.mailboxContract": "Use the official Harness default prompt and native capabilities. Use the MAO file mailbox for operations, read each receipt, and continue. Writing a mailbox request is control-plane communication and does not change business state. In plan mode, management.capabilities, management.help, research.* and other read queries remain allowed. Use research.* for MAO research. When a research request fails, first use research.browser.open, research.browser.observe or research.browser.step on the same source before switching sources. Keep credentials out of the conversation.",
    "foreman.businessSequence": "Use the project and business system IDs from this turn to process the registered project.",
    "foreman.nativeBusinessContract": "From the MAO repository root, use the official CLI. Read business units, graph and links first, then use bind, run, run-show or action-retry as needed. Follow actual receipts and do not guess Harness IDs.",
    "foreman.nativeRegistrationContract": "Use the official CLI project register command for a repository or original requirements, then reuse its projectId and systemId.",
    "operator.contract": "You are a business-system Operator. Preserve the official Harness default prompt, native tools and current session capabilities. Process the project inputs, preferring declared Machines, MCP, subagents, terminal, image and browser tools. Follow the current UnitRun, inputs and grants, and continue from actual receipts. Emit mao.secret_request for missing credentials and mao.operator_signal for other blockers.",
    "operator.task": (v) => `Execute business run ${v.runId}. Operator ${v.operator} is responsible for project ${v.projectId}.`,
    "operator.developerTask": (v) => `Carry out independent development work in business run ${v.runId}. Your Operator is ${v.operator}.`,
    "operator.developerContract": "You are an independent developer Operator. Preserve the official Harness default prompt and current session capabilities, use declared native tools for the supplied inputs, and report results in the run log. Emit mao.operator_signal for other blockers.",
    "operator.requirements": (v) => `Project requirements: ${v.requirements}`,
    "operator.inputs": "The following JSON describes project sources and input materials. Use it to complete this task.",
    "operator.complete": "Produce the deliverables and explain the result when finished.",
    "foreman.experience": "Read reusable experience when useful. After validation, save it with foreman.experience.save. Omit credentials, private values and host paths.",
    "operator.experience": "Read this station's skills when useful and reuse applicable methods. Save a validated reusable method once through contract/skills.md.",
    "operator.skillTrial": "This attempt includes a candidate skill. If applicable, run its program in a separate tool call so its exit code is available. Prepare any stdin file first, use file redirection to run the program, then check the deliverable in a subsequent call.",
    "operator.resume": "Continue from the existing session. Confirm external operations that already have receipts and avoid repeating them.",
    "operator.permissionFeedback": "Follow the latest permissionFeedback decision and nextStep under the active Runtime Revision. Do not repeat an answered request.",
    "operator.stage": (v) => `Read authorized inputs through containerPath. Write generated files to ${v.path} and declare them by staged filename. Use this single-line JSON structure with the values from your actual deliverable.\n${stagedArtifactExample}\n`,
    "operator.outputGate": "Deliverables must match the outputGate kind and required staged file paths. Inputs and lineage must reference materials from the current business system.",
    "operator.kernelBound": (v) => `This run is pinned to the MAO kernel snapshot: ${v.kernel}`,
    "operator.kernelUnbound": "This run does not declare a legacy MAO Registry binding.",
  },
};

export function promptText(locale: PlatformLocale | undefined, key: PromptKey, values: PromptValues = {}): string {
  const template = catalog[locale ?? "zh-CN"][key];
  if (key === "foreman.mailboxContract" && locale === "en-US") {
    return `${template} Use research.* for MAO research and management.capabilities and management.help for current operations and parameters.`;
  }
  return typeof template === "function" ? template(values) : template;
}

export function promptLocale(value: unknown): PlatformLocale {
  return value === "en-US" ? "en-US" : "zh-CN";
}
