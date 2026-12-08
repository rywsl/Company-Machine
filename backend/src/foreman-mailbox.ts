import { chmodSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CtlServer, request as maintenanceRequest, type CtlRequest, type CtlResponse } from "./legacy/factoryctl";
import { canonicalBytes, digestBytes } from "./legacy/foundation";
import { foremanMailboxReceipt } from "./foreman-tool-diagnostics";
import { foremanMailboxTraceDetail } from "./foreman-trace-detail";
import { parseFactoryLink } from "./factory-links";
import { AuthoredProjectSourceError, parseWorkspaceDirectory } from "./authored-project-source";
import { parseAuthoredMachinePublication } from "./authored-machine";
import { parseBrowserMachinePublication } from "./browser-machine";
import { parseDeveloperOperator, validOperatorProfileId } from "./operator-binding";
import { parseRepositoryRegistration, type CaptureProjectSource, type CheckoutAuthoredProject, type PublishAuthoredProject, type RegisterAuthoredProject,
  type RegisterRepository, type RegisterRepositoryAsync } from "./project-registration";
import { readBusinessGraphInputChanges } from "./business-graph-shadow";
import { businessRunParameters } from "./business-run-parameters";
import { isMachineDevelopmentRead, machineDevelopmentOperations, type MachineDevelopment, type MachineWorkspace } from "./machine-development";
import type { MachineWebPlatform } from "./machine-web-platform";
import { FactoryError } from "./legacy/errors";
import { managementCapabilities, managementCapabilityDocument } from "./management-capabilities";
import { ForemanExperienceError, type ForemanExperience } from "./foreman-experience";
import { operatorFaultVerificationUnavailable, type OperatorFaultVerification } from "./operator-faults";
import { classifyResearchError, ForemanResearchError } from "./foreman-research";

export const foremanMailboxTarget = "/mao/foreman";

export const foremanMachineDevelopmentContract = "使用 machine.dev.list 和 machine.dev.status 读取当前业务的 Machine、工具清单、ownership 和待审范围。使用 machine.dev.create 把新 Machine 创建在指定 systemId 和可选 projectId 下。所有其他操作使用 systemId 和 machineId。用 machine.dev.checkout 指定 ref 和工作区子目录 workspaceDir，写入后以 machine.dev.commit 提交 workspaceDir、branch、expectedHead 与 message。空分支的 expectedHead 为 null。用 machine.dev.branch、machine.dev.history、machine.dev.diff 维护分支与历史。用 machine.dev.request 提交运行范围和 reason。对运行范围申请用 machine.dev.decide 传 requestId、decision（approve、reject、revoke）和 reason。Operator 修改 Foreman-owned 路径后，用 codeRequestId、decision（approve 或 reject）和 reason 审核代码变更申请。批准代码申请会把目标提交合并到共享 main。批准后用 machine.dev.publish 发布 commit，或用 machine.dev.rollback 传 releaseId。";

const runSystemScopes = new WeakMap<Request, ReadonlySet<string>>();
const runVerifications = new WeakMap<Request, OperatorFaultVerification>();
export const foremanMailboxRunVerification = (request: Request) => runVerifications.get(request);
const harnessConfigurer = new WeakMap<Request, string>();
export const foremanMailboxHarnessConfigurer = (request: Request) => harnessConfigurer.get(request);
const permissionGrantScopes = new WeakMap<Request, { projectId?: string }>();
const bindingScopes = new WeakMap<Request, { projectId?: string; foremanProfileId?: string }>();
const configurationTargets = new WeakMap<Request, ReadonlySet<string>>();
export const foremanMailboxConfigurationTargets = (request: Request) => configurationTargets.get(request);
const configurationFaultWrites = new Set(["business.bind", "business.credential.delegate", "business.credential.revoke", "platform.harness.configure"]);
const permissionResponseScopes = new WeakMap<Request, string>();
const browserInboxes = new WeakMap<Request,string>();
const authenticatedOperations = new WeakMap<Request, string>();
export const foremanMailboxOperation = (request: Request) => authenticatedOperations.get(request);
const constitutionInboxes = new WeakMap<Request, string>();
export const foremanMailboxConstitutionInbox = (request: Request) => constitutionInboxes.get(request);
export const browserMailboxInbox = (request: Request) => browserInboxes.get(request);
const resourceScopes = new WeakMap<Request, { inboxId: string; projectScope?: string }>();

export function foremanMailboxResourceScope(request: Request) {
  return resourceScopes.get(request);
}

export function foremanMailboxRunSystems(request: Request): ReadonlySet<string> | undefined {
  return runSystemScopes.get(request);
}

export function foremanMailboxPermissionGrantScope(request: Request): { projectId?: string } | undefined {
  return permissionGrantScopes.get(request);
}

export function foremanMailboxBindingScope(request: Request): { projectId?: string; foremanProfileId?: string } | undefined {
  return bindingScopes.get(request);
}

export function foremanMailboxPermissionResponseInbox(request: Request): string | undefined {
  return permissionResponseScopes.get(request);
}

export type ForemanPermissionSignal = {
  system_id: string;
  project_id: string | null;
  target_id: string;
  signal_id: string;
  run_id: string;
  unit_run_id: string;
};

export type ForemanResearchGateway = {
  execute: (op: "research.fetch" | "research.search" | "research.browser.open" | "research.browser.observe" | "research.browser.step" | "research.browser.close", args: Record<string, unknown>, context: { inboxId: string; projectId?: string }) => Promise<unknown>;
};

export const foremanPermissionSignalQuery = `
  SELECT requested.business_system_id AS system_id, requested.project_id, requested.unit_id AS target_id,
    requested.id AS signal_id, requested.run_id, requested.unit_run_id
  FROM operator_foreman_signals requested
  JOIN unit_runs unit_run ON unit_run.id=requested.unit_run_id AND unit_run.run_id=requested.run_id AND unit_run.unit_id=requested.unit_id
  JOIN business_runs business_run ON business_run.id=requested.run_id AND business_run.business_system_id=requested.business_system_id
  JOIN business_units target ON target.id=requested.unit_id AND target.business_system_id=requested.business_system_id
  WHERE requested.foreman_inbox_id=? AND requested.id=? AND requested.kind='permission_request'
    AND requested.requires_action=1 AND target.kind='operator'
    AND (target.project_id=requested.project_id OR (target.project_id IS NULL AND requested.project_id IS NULL))
`;

export const foremanPermissionGrantUnitRunQuery = "SELECT 1 FROM unit_runs WHERE id=? AND unit_id=?";
export const foremanPermissionGrantSignalQuery = `
  SELECT unit_run_id FROM operator_foreman_signals
  WHERE id=? AND unit_id=? AND project_id=? AND kind='permission_request' AND requires_action=1
`;

export function permissionGrantTargetMatches(
  grant: { signal_id?: string; unit_run_id?: string },
  signal?: { unit_run_id: string } | null,
): boolean {
  return grant.signal_id === undefined || Boolean(signal && (grant.unit_run_id === undefined || signal.unit_run_id === grant.unit_run_id));
}

export const foremanMailboxContract = [
  "通过当前轮的 MAO 文件邮箱执行获准的业务操作。邮箱根目录使用环境变量 MAO_FOREMAN_MAILBOX，容器内通常是 /mao/foreman。",
  "请求目录是邮箱根目录下的 requests，响应目录是邮箱根目录下的 responses。",
  "选择本轮唯一的 r- 加 32 个小写十六进制字符作为 id。先写临时文件，再原子重命名为 <id>.json。Unix 环境可将文件设为 0644；Windows 原生 Harness 不要执行 chmod，平台会校验普通文件。",
  "请求 JSON 包含 id、op 和 args。等待并读取 responses/<id>.json 的 ok、result 和 error 后再继续。",
  "用 management.capabilities 查看当前轮的管理能力，可以按 prefix 过滤。用 management.help 查询指定 op 的身份、作用域、参数与回读方式。计划模式可以查阅目录与各项说明。",
  "用 machine.gateway.settings.get 查看共享端口及当前可见 Web Machine 的访问映射。工厂级执行轮可用 machine.gateway.settings.configure 设置 sharedPort，传 null 关闭共享监听。用 machine.dev.request 和 machine.dev.decide 配置单个应用的外部端口或路径，再回读实际访问地址。",
  "business.units 使用 systemId。Operator 的 operatorBinding 提供 requestedRuntime（明确绑定）、harnessRuntime（实际选用的 Harness 或待配置的目标）、profileId、profileRole、effectiveModel、configuredRuntimes 和未匹配原因。business.graph 使用 systemId 和 graph。",
  "工厂级跨生产单元编排用 factory.links 读取可选生产单元与已有有向连线。factory.link.connect 与 factory.link.disconnect 使用 sourceSystemId 和 targetSystemId。连线提交成功后工厂画布自动显示箭头。单元内工位仍使用 business.graph。",
  "business.system.update 使用 systemId，并可设置 status 为 active、disabled 或 archived，或设置 hidden 为 true/false。disabled 生产单元不再启动新的业务运行，hidden 生产单元从工厂产线中隐藏。",
  "business.graph.release.publish 使用 systemId、releaseId 和可选 expectedInputChanges。business.graph.release.rollback 使用 systemId 和 releaseId。business.graph.release.shadow 使用 systemId 和 releaseId 运行声明的离线影子验证。",
  "普通对话可用 project.register 登记仓库，传入 repoUrl 和可选 name，用户只提供需求时，传 requirements 保存原始需求并省略 repoUrl。仓库地址必须来自用户或已登记的项目来源。提供当前轮可见的 systemId 把项目添加到该业务系统，省略时新建业务系统。响应提供 projectId 和 systemId，后续操作直接使用这些 ID。",
  "business.bind 使用 systemId、unitId、harness 和可选 profileId、model，只修改指定工位并返回前后绑定。profileId 为 null 时清除精确绑定。platform.harness.profiles 读取非机密的已配置 profile。对单一工位的调整，优先通过 platform.harness.configure 创建具名 Operator profile，再绑定该工位并用 business.units 复查。",
  "business.credential.delegate 使用 systemId、unitId、profileId 将当前厂长在同端点的同模型调用权委派给已绑定该 profile 的工位。配置目标 profile 时，使用 platform.harness.profiles 返回的完整 endpoint、interfaceType 和 model。business.credential.revoke 使用相同参数撤销调用。两者均只作用于目标工位。",
  "在业务系统级对话中用 business.operator.create 创建独立开发 Operator，传 systemId、name、可选 requirements、harness 和 model。响应返回 unitId。已有显式编排时，用 business.graph 将该工位加入运行。独立开发 Operator 可调用有权限的 Machine，并在运行日志中交付结果。",
  "business.script.get 使用 systemId 和 unitId 读取 Bun JavaScript Operator 脚本。business.script.update 使用 systemId、unitId 和 source 更新脚本。巡检中可根据运行记录选择值得改进的工位。确认工位完整职责均可由程序承担时，用代表性输入验证业务结果，验证通过后切换为脚本 Operator。需要创作、编写新代码或临场判断的工位继续使用 Harness，复用已验证的工具。",
  "business.operator.skill.list 使用 systemId 查看该业务的技能版本，可传 unitId 查看工位的验收记录。business.operator.skill.read 使用 systemId、unitId、versionId、path 查看文件。business.operator.skill.publish 使用 systemId、unitId、versionId、targetSystemId 将已验证版本放入目标业务的可选目录。",
  "用 business.machine.publish 发布可调用的 Bun Machine，传 systemId、projectId、sourceId、name、entrypoint，可用 usage 简述输入参数和用法。先发布目录来源，再用返回的 sourceId 登记该快照中的 TS/JS 入口。入口默认导出接收 {input,state,caller} 的函数，返回 {output,state}，省略 state 时沿用现有值。只在需要跨生产单元时传 access=factory。重新发布时传 unitId 保留 Machine 的共享数据。共享状态初始为 null，每次成功调用后保存为 JSON。",
  "Machine 入口可以声明 tools、ownership 和 products。Operator-owned 代码只能在 private revision 中运行，修改 Foreman-owned 路径会产生代码变更申请。业务 Artifact、Material 和 Conversion 由 Machine products 收货，Foreman 不直接登记业务产物。",
  "使用 business.machine.browser.publish 发布网页 Machine，传 systemId、projectId、accountId、entryUrl、name，可选 usage 与 recipe。recipe 包含 steps 和 verify。可省略 recipe，由 Operator 在网页操作后提交验证通过的步骤。将 browser_account 资源绑定给新 Machine。跨生产单元时将 machine 资源绑定给调用方。business.machine.browser.rollback 使用 systemId、projectId、unitId 回退至上一个流程版本。recipe 只放可复用的业务选择器步骤；不要写验证码点击。平台遇到可见验证码或验证提示会暂停，Operator 用 machine.browser.captcha 解题后从原检查点恢复。",
  "脚本 Operator 可从 MAO_SCRIPT_INPUT_FILE 的 machines 读取本次运行同一项目的 Machine。执行真实调用时，用 stdout 输出 mao.machine_call JSONL，两条记录使用同一个 callId 与 machineId，phase 分别为 started 和 finished。可带 name、input、output 和 exitCode，失败时填 status=failed。不要把密钥写入调用记录。",
  "业务产物由 Machine 工具生成。Foreman 使用 business.units、business.run 和 Machine 调用结果读取产物，不直接登记 Artifact 或 Material。",
  "business.conversion 使用 systemId、kind、summary 和可选 inputs、outputs。business.conversions 读取转换状态。business.runs 读取运行和 Operator 状态。business.artifacts 与 business.materials 读取业务记录。",
  "business.run.parameters 使用 systemId 读取业务运行表单的字段名、类型、必填项和选项。business.run 使用 systemId 和可选 parameters（表单键值对象）、inputs（物料引用字符串数组）、mode。mode 为 debug 时只运行该生产单元，为 start 时成功后继续产线。处理当前 Operator 故障时，对 debug 运行传入 verificationFor（runId、unitRunId、attempt），由业务产出验证修复结果。",
  "business.run.show 使用 systemId、runId 和可选 unitRunId，读取工位等待原因、动作请求与回执。business.run.retry 使用 systemId、runId、unitRunId、attempt，在当前故障作用域重试原运行。business.action.retry 使用 systemId、runId、unitRunId、actionId，把符合条件的原厂长处理轮重新排队。",
  "当前故障确需等待外部依赖时，用 business.run.wait_external 提交 systemId、runId、unitRunId、attempt、dependency、wakeAt 和 wakeOnEvidenceChange。说明所缺的具体外部条件，wakeAt 使用 UTC 时间。回执的 responsible 固定为厂长，dispatch=none 表示只安排厂长复查。需要真人提供资源、登录或签批时，用对应工具登记具体申请并以该工具回执为依据。",
  "同一轮重试业务写操作时复用原请求 id 和参数。执行另一项操作时使用新 id。",
  "business.improvements 读取产物改进请求。business.improvement.plan 使用 improvementId、decision（retry、new_run、patch_machine、patch_operator 或 combined）以及可选 targetRunId、targetKind、targetId、patchSummary、capabilities、configuration、scope、reason。",
  "business.revisions 读取 Machine 和 Operator revision。business.revision.create 创建 revision。business.controls 读取运行控制。business.control.request 创建 patch 或 restart 控制，business.control.apply 使其生效。收到 permission_request 时，从 business.run.show 读取工位、signalId、permissionRequest 和原因，由厂长按工厂策略审查。批准时调用 business.permission.grant，传 systemId、targetId（该工位的 unitId）、unitRunId、signalId、grant 和 reason，再读原运行的状态与回执。",
  "退回补充或拒绝时调用 business.permission.respond，传 systemId、runId、unitRunId、signalId、decision、reason 和 nextStep。用 revise 要求 Operator 补充具体条件或缩小申请范围，用 denied 告知该项权限未获得以及如何继续。写入工位回执后再回复对话。",
  "来源工具准备完成后使用 project.resource.ready，提供 projectId 和 requestId，让等待中的 Operator 自动恢复。",
  "用 browser.authorization.step 在自己的待处理授权中操作当前页面，传 projectId、authorizationId 和 operation（snapshot、click、press、fill、fill_code）。click/fill 传 selector，press 仅用于 Enter。普通文本由 text 传入，一次性登录码用已授权的资源 resourceId（kind=one-time-code、accountId 和 origin 匹配），凭据值不写入邮箱。",
  "用 browser.authorization.present 编排当前授权卡的操作。先观察真实页面，再提交 projectId、authorizationId 和 actions 数组。每项传 id、真实控件名称 name、可选 role（button、tab、link、checkbox、radio）和可选 CSS selector，仅显示唯一匹配的可见控件。复选框和单选框会返回 checked 状态。管理员点击后向当前网页发送一次点击；页面或选中状态变更时重新观察并发布。",
  "需要网页登录时可用 browser.authorization.start，传 projectId、signalId、name、accountId。首次登记账号时同时提供 accountName。mode=web 时传 entry。业务站点与登录入口不同时，登记 businessOrigin。可选 match 包含业务验证页面的 origin、pathPrefix 和仅登录后可见的 selector。未登记可靠验证条件时，管理员可在授权页确认登录。同一次性登录码配合使用时可传 codeSelector。mode=pkce 或 device 时传服务商正式的 authorizeUrl（设备码模式为设备授权端点）、tokenUrl、clientId、scope。",
  "用 browser.authorization.verification 更新自己收件箱中待处理网页登录申请的自动验证条件，传 projectId、authorizationId、origin、pathPrefix 和 selector。验证页面须使用登记的业务站点 origin。",
  "缺少必要密钥时使用 project.secret.request，提供 projectId、name 和可选 purpose、scope。每次申请一个所需密钥。响应只包含请求 id 和状态，请勿传入密钥值。",
  "收到 Operator 的 secret_request 时，先用 factory.resources 查全厂可调度的密钥、Machine 和浏览器账号。对 refs 中的每个申请名称，用 business.resource.resolve 提供 signalId、name、kind 和 resourceId。kind 为 secret、machine 或 browser_account 时绑定对应资源，默认供该工位之后的任务复用。需要人工提供密钥时用 kind=request_human 和可选 purpose。使用 business.resource.bind 或 business.resource.revoke 管理指定工位授权，提供 systemId、unitId、kind、resourceId 和可选 name。密钥值由平台注入。",
  "platform.settings.get 读取平台非机密配置。platform.settings.patch 修改非机密平台配置（runtime、sandbox、acp、autonomy）。",
  "platform.harness.configure 配置非机密的官方 Harness profile（role、runtime、model、base_url、thinking_effort、context 等）。需要用户填写 Harness API Key 时使用 platform.credential.prompt 弹出被动密钥输入与验证卡片。",
  "用户要求修改宪法规则时使用 platform.constitution.propose 提交 mrlSource 与 summary，平台执行 MRL 静态检查通过后向用户弹出被动签批卡片。",
  "platform.constitution.draft.save 保存自然语言宪法草案。Foreman 负责补充 compiledMrl 后再次调用同一操作，平台只接受内核校验通过的编译结果。",
  "文件和物料使用引用。",
].join(" ");

export const foremanAuthoredProjectContract = [
  "MAO_FOREMAN_WORKSPACE 是本轮可编写和发布源码的工作区。可用 project.register 传 workspaceDir，把该工作区中的目录登记为项目来源。可附 name、requirements、systemId，扩展仓库可附来源 repoUrl。响应提供 projectId、systemId、sourceId、sourceDigest。",
  "对已登记项目用 project.source.publish 传 projectId 和 workspaceDir。可用 sourceId 指定要替换的仓库或已归档来源，用 expectedDigest 检查正在修改的版本。发布会保留源码历史。将源码保存到工作区，再提交邮箱请求。",
  "用 project.source.checkout 传 projectId 和尚未创建的 workspaceDir，把当前归档签出到厂长工作区。可指定 sourceId 和 sourceDigest 查出旧版本。签出后可编辑，再用 project.source.publish 发布。",
].join(" ");

type FetchBusiness = (request: Request) => Promise<Response>;
export type ForemanMailboxServices = {
  fetchBusiness: FetchBusiness;
  registerRepository?: RegisterRepository | RegisterRepositoryAsync;
  registerAuthoredProject?: RegisterAuthoredProject;
  publishAuthoredProject?: PublishAuthoredProject;
};
export type ForemanMailboxMutation = (
  request: { id: string; digest: string },
  apply: (services: ForemanMailboxServices) => Promise<CtlResponse>,
) => Promise<CtlResponse>;
type Scope = {
  inboxId: string;
  foremanProfileId?: string;
  systems: ReadonlySet<string>;
  projectSystem: (projectId: string) => string | undefined;
  projectId?: string;
  permissionSignal?: ForemanPermissionSignal | null;
  redactText?: (value: string) => string;
  mutate?: ForemanMailboxMutation;
  captureProjectSource?: CaptureProjectSource;
  checkoutAuthoredProject?: CheckoutAuthoredProject;
  registerAuthoredProject?: RegisterAuthoredProject;
  publishAuthoredProject?: PublishAuthoredProject;
  onOperation?: (record: ReturnType<typeof foremanMailboxReceipt> & {
    inboxId: string; startedAt?: string; completedAt?: string; detail?: ReturnType<typeof foremanMailboxTraceDetail>;
  }) => void | Promise<void>;
  traceRedact?: (value: string) => string;
  traceNow?: () => string;
  diagnostics?: () => unknown | Promise<unknown>;
  experience?: ForemanExperience;
  readOnly?: boolean;
  canWrite?: () => boolean;
  ownsClaim?: () => boolean | Promise<boolean>;
  resultRunId?: string;
  resultDiagnosisSystemId?: string;
  handlingRunFault?: boolean;
  configurationTargetIds?: ReadonlySet<string>;
  onConfigurationChecked?: (unitId: string, readiness: Record<string, unknown>) => void | Promise<void>;
  machineDevelopment?: { service: MachineDevelopment; subjectId: string; active: () => boolean | Promise<boolean>; workspace?: MachineWorkspace };
  machineGateway?: { service: Pick<MachineWebPlatform, "settings" | "configure">; canConfigureSharedPort: boolean };
  research?: ForemanResearchGateway;
};
type Operation = { method: "GET" | "POST" | "PATCH" | "PUT"; path: string; body?: Record<string, unknown>; preview?: boolean };

const object = (value: unknown): value is Record<string, unknown> =>
  Boolean(value && typeof value === "object" && !Array.isArray(value));

export function configurationFaultTargets(metadata: Record<string, unknown>): ReadonlySet<string> | undefined {
  if (metadata.signal_kind !== "operator_configuration_fault" || !Array.isArray(metadata.configuration_targets)) return;
  return new Set(metadata.configuration_targets.filter(object).flatMap(({ unitId }) => typeof unitId === "string" ? [unitId] : []));
}
const identifier = (value: unknown): value is string => typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9_.:@-]{0,191}$/.test(value);
const text = (value: unknown): value is string => typeof value === "string" && Boolean(value.trim());
const reference = (value: unknown): value is string =>
  text(value) && !/^(?:[\\/]|[a-z]:[\\/]|(?:file|vault|secret):)/i.test(value.trim());
const references = (value: unknown): boolean => value === undefined || Array.isArray(value) && value.every(reference);

function projectInScope(projectId: unknown, scope: Scope): projectId is string {
  if (!identifier(projectId) || (scope.projectId && projectId !== scope.projectId)) return false;
  const systemId = scope.projectSystem(projectId);
  return systemId !== undefined && scope.systems.has(systemId);
}

function secretRequest(args: Record<string, unknown>, scope: Scope): Operation | undefined {
  const { projectId, name, purpose, scope: usageScope } = args;
  if (Object.keys(args).some((key) => !["projectId", "name", "purpose", "scope"].includes(key))) return;
  if (!projectInScope(projectId, scope) || !text(name)) return;
  const redact = scope.redactText ?? ((value) => value);
  if (redact(name) !== name) return;
  if ((purpose !== undefined && typeof purpose !== "string") || (usageScope !== undefined && typeof usageScope !== "string")) return;
  return { method: "POST", path: "/api/v1/secrets/requests", body: {
    project_id: projectId,
    name,
    purpose: purpose === undefined ? undefined : redact(purpose.trim()),
    scope: usageScope === undefined ? undefined : redact(usageScope.trim()),
  } };
}

function operation(id: string, op: string, args: Record<string, unknown>, scope: Scope): Operation | undefined {
  if (scope.readOnly) {
    if (op !== "business.run.show" || !identifier(args.runId) || args.runId !== scope.resultRunId) return;
    const runId = encodeURIComponent(args.runId);
    const path = scope.resultDiagnosisSystemId
      ? "/api/v1/business-systems/" + encodeURIComponent(scope.resultDiagnosisSystemId) + "/runs/" + runId + "/diagnosis"
      : "/api/v1/runs/" + runId + "/evidence";
    return { method: "GET", path: scope.projectId ? path + "?project_id=" + encodeURIComponent(scope.projectId) : path };
  }
  const { systemId, projectId, unitId, harness, model, graph, kind, ref, summary, recordType, files, inputs, outputs } = args;
  if (op === "factory.resources") {
    const { after, q } = args;
    if ((after !== undefined && (typeof after !== "string" || after.length > 256))
      || (q !== undefined && (typeof q !== "string" || q.length > 160))) return;
    const parameters = new URLSearchParams();
    if (typeof after === "string") parameters.set("after", after);
    if (typeof q === "string") parameters.set("q", q);
    return { method: "GET", path: "/api/v1/factory/resources?" + parameters };
  }
  if (op === "business.resource.resolve") {
    if (!identifier(args.signalId) || !identifier(args.name) || typeof kind !== "string"
      || (kind !== "request_human" && !identifier(args.resourceId))) return;
    const purpose = typeof args.purpose === "string" ? (scope.redactText?.(args.purpose) ?? args.purpose) : undefined;
    return { method: "POST", path: "/api/v1/factory/resources/resolve", body: { signalId: args.signalId, name: args.name, kind, resourceId: args.resourceId, purpose } };
  }
  if (op === "business.resource.bind" || op === "business.resource.revoke") {
    if (!identifier(systemId) || !scope.systems.has(systemId) || !identifier(unitId) || typeof kind !== "string"
      || !identifier(args.resourceId) || (args.name !== undefined && !identifier(args.name))) return;
    return { method: "POST", path: "/api/v1/factory/resources/" + op.split(".").at(-1), body: { systemId, unitId, kind, resourceId: args.resourceId, name: args.name } };
  }
  if (op === "factory.links") return { method: "GET", path: "/api/v1/factory/links" };
  if (op === "factory.link.connect" || op === "factory.link.disconnect") {
    const link = parseFactoryLink(args);
    if (!link || scope.projectId || !scope.systems.has(link.sourceSystemId) || !scope.systems.has(link.targetSystemId)) return;
    const path = op === "factory.link.connect" ? "/api/v1/factory/links" : "/api/v1/factory/links/disconnect";
    return { method: "POST", path, body: link };
  }
  if (op === "browser.authorization.present") {
    if (!projectInScope(args.projectId,scope) || !identifier(args.authorizationId) || !Array.isArray(args.actions)) return;
    return {method:"POST",path:"/api/v1/browser/authorizations/"+encodeURIComponent(args.authorizationId as string)+"/presentation",body:args};
  }
  if (op === "browser.authorization.step") {
    if (!projectInScope(args.projectId,scope) || !identifier(args.authorizationId)) return;
    return {method:"POST",path:"/api/v1/browser/authorizations/"+encodeURIComponent(args.authorizationId)+"/step",body:args};
  }
  if (op === "browser.authorization.verification") {
    if (!projectInScope(args.projectId,scope) || !identifier(args.authorizationId)) return;
    const {origin,pathPrefix,selector} = args;
    return {method:"POST",path:"/api/v1/browser/authorizations/"+encodeURIComponent(args.authorizationId)+"/verification",body:{origin,pathPrefix,selector}};
  }
  if (op === "browser.authorization.start") {
    if (!projectInScope(args.projectId, scope) || !identifier(args.signalId) || !identifier(args.accountId)) return;
    return { method: "POST", path: "/api/v1/browser/authorizations", body: args };
  }
  if (op === "platform.settings.get") return { method: "GET", path: "/api/v1/platform/settings" };
  if (op === "platform.harness.profiles") return { method: "GET", path: "/api/web/harnesses/profiles" };
  if (op === "platform.settings.patch" || op === "platform.settings.preview") {
    const preview = op === "platform.settings.preview";
    return { method: "PATCH", path: "/api/v1/platform/settings" + (preview ? "?preview=1" : ""), body: args, preview };
  }
  if (op === "platform.harness.configure" || op === "platform.harness.preview") {
    if ((args.role !== "foreman" && args.role !== "operator") || !text(args.runtime) || !text(args.model)) return;
    const preview = op === "platform.harness.preview";
    return {
      method: "POST",
      path: "/api/web/harnesses/configure" + (preview ? "?preview=1" : ""), preview,
      body: {
        role: args.role,
        runtime: args.runtime,
        model: args.model,
        ...(args.profileId !== undefined && { profile_id: args.profileId }),
        ...(typeof args.interfaceType === "string" && { interface_type: args.interfaceType }),
        ...(typeof args.baseUrl === "string" ? { base_url: args.baseUrl } : typeof args.base_url === "string" ? { base_url: args.base_url } : {}),
        ...(typeof args.thinkingEffort === "string" ? { thinking_effort: args.thinkingEffort } : args.thinkingEffort === null || args.thinking_effort === null ? { thinking_effort: null } : typeof args.thinking_effort === "string" ? { thinking_effort: args.thinking_effort } : {}),
        ...(typeof args.context === "number" ? { context: args.context } : {}),
        ...(typeof args.executionMode === "string" ? { execution_mode: args.executionMode } : typeof args.execution_mode === "string" ? { execution_mode: args.execution_mode } : {}),
        ...(typeof args.image === "string" ? { image: args.image } : {}),
        ...(typeof args.network === "string" ? { network: args.network } : {}),
        ...(args.harnessAccess === "standard" || args.harnessAccess === "full_container" ? { harness_access: args.harnessAccess } : args.harness_access === "standard" || args.harness_access === "full_container" ? { harness_access: args.harness_access } : {}),
      },
    };
  }
  if (op === "platform.credential.prompt") {
    if ((args.role !== "foreman" && args.role !== "operator") || !text(args.runtime)) return;
    return {
      method: "POST",
      path: "/api/v1/harnesses/credential-prompts",
      body: {
        role: args.role,
        runtime: args.runtime,
        ...(typeof args.model === "string" ? { model: args.model } : {}),
        ...(typeof args.baseUrl === "string" ? { base_url: args.baseUrl } : typeof args.base_url === "string" ? { base_url: args.base_url } : {}),
        ...(typeof args.purpose === "string" ? { purpose: args.purpose } : {}),
        inbox_id: scope.inboxId,
      },
    };
  }
  if (op === "platform.constitution.propose") {
    const mrlSource = typeof args.mrlSource === "string" ? args.mrlSource : typeof args.source === "string" ? args.source : "";
    if (!mrlSource.trim()) return;
    return {
      method: "POST",
      path: "/api/v1/constitution/proposals",
      body: {
        source: mrlSource,
        summary: typeof args.summary === "string" ? args.summary : "厂长提交宪法 MRL 修订草案",
        inbox_id: scope.inboxId,
      },
    };
  }
  if (op === "platform.constitution.draft.save") {
    const naturalText = typeof args.naturalText === "string" ? args.naturalText : typeof args.natural_text === "string" ? args.natural_text : "";
    if (!text(naturalText)) return;
    if (args.variables !== undefined && !Array.isArray(args.variables)) return;
    if (args.references !== undefined && !Array.isArray(args.references)) return;
    const compiledMrl = typeof args.compiledMrl === "string" ? args.compiledMrl : typeof args.compiled_mrl === "string" ? args.compiled_mrl : undefined;
    return { method: "PUT", path: "/api/v1/constitution/drafts", body: {
      natural_text: naturalText,
      variables: args.variables,
      references: args.references,
      ...(compiledMrl ? { compiled_mrl: compiledMrl } : {}),
    } };
  }
  if (op === "project.secret.request") return secretRequest(args, scope);
  if (op === "project.resource.ready") {
    if (!projectInScope(args.projectId, scope) || !identifier(args.requestId)) return;
    return { method: "POST", path: "/api/v1/secrets/requests/" + encodeURIComponent(args.requestId) + "/ready", body: { project_id: args.projectId } };
  }
  if (op === "business.artifact") {
    return;
  }
  if (!identifier(systemId) || !scope.systems.has(systemId)) return;
  const projectScopedRun = op === "business.runs" || op === "business.run.show" || op === "business.action.retry";
  if (projectScopedRun && scope.projectId && scope.projectSystem(scope.projectId) !== systemId) return;
  const path = "/api/v1/business-systems/" + systemId;
  const projectScope = scope.projectId ? "?project_id=" + encodeURIComponent(scope.projectId) : "";
  if (op === "business.run.retry" || op === "business.run.wait_external") {
    const { runId, unitRunId, attempt } = args;
    if (!identifier(runId) || !identifier(unitRunId) || typeof attempt !== "number" || !Number.isSafeInteger(attempt) || attempt < 1) return;
    if (scope.projectId && scope.projectSystem(scope.projectId) !== systemId) return;
    if (op === "business.run.wait_external") {
      const { dependency, wakeAt, wakeOnEvidenceChange } = args;
      if (!text(dependency) || typeof wakeAt !== "string" || typeof wakeOnEvidenceChange !== "boolean") return;
      return { method: "POST", path: path + "/runs/" + encodeURIComponent(runId) + "/fault-wait",
        body: { dependency: scope.redactText?.(dependency) ?? dependency, wakeAt, wakeOnEvidenceChange } };
    }
    return { method: "POST", path: path + "/runs/" + encodeURIComponent(runId) + "/fault-retry" };
  }
  if (op === "business.operator.create") {
    if (scope.projectId || args.projectId !== undefined) return;
    const input = parseDeveloperOperator(args);
    if (!input) return;
    return { method: "POST", path: path + "/operators/developer", body: {
      name: scope.redactText?.(input.name) ?? input.name,
      requirements: input.requirements && (scope.redactText?.(input.requirements) ?? input.requirements),
      harness: input.harnessRuntime, model: input.model,
    } };
  }
  if (op === "business.machine.publish") {
    const input = parseAuthoredMachinePublication(args);
    if (!input || !projectInScope(input.projectId, scope) || scope.projectSystem(input.projectId) !== systemId
      || (scope.projectId && input.access === "factory")) return;
    return { method: "POST", path: path + "/machines/authored", body: { ...input, ...(scope.projectId && { access: "system" }) } };
  }
  if (op === "business.machine.browser.publish") {
    const input = parseBrowserMachinePublication(args);
    if (!input || !projectInScope(input.projectId, scope) || scope.projectSystem(input.projectId) !== systemId
      || (scope.projectId && input.access === "factory")) return;
    return { method: "POST", path: path + "/machines/browser", body: { ...input,
      name: scope.redactText?.(input.name) ?? input.name,
      ...(input.usage && { usage: scope.redactText?.(input.usage) ?? input.usage }),
    } };
  }
  if (op === "business.machine.browser.rollback") {
    if (!identifier(unitId) || !projectInScope(projectId, scope) || scope.projectSystem(projectId) !== systemId) return;
    return { method: "POST", path: path + `/machines/browser/${unitId}/rollback`, body: { projectId } };
  }
  if (op === "business.run.show" || op === "business.action.retry") {
    const { runId, unitRunId, actionId } = args;
    if (!identifier(runId)) return;
    const runPath = path + "/runs/" + encodeURIComponent(runId);
    if (op === "business.run.show") {
      if (unitRunId !== undefined && !identifier(unitRunId)) return;
      const query = new URLSearchParams();
      if (scope.projectId) query.set("project_id", scope.projectId);
      if (unitRunId) query.set("unit_run_id", unitRunId);
      return { method: "GET", path: runPath + "/diagnosis" + (query.size ? "?" + query : "") };
    }
    if (!identifier(unitRunId) || !identifier(actionId)) return;
    return { method: "POST", path: runPath + "/unit-runs/" + encodeURIComponent(unitRunId) + "/actions/" + encodeURIComponent(actionId) + "/retry" + projectScope };
  }
  if (op === "business.system.update") {
    const status = args.status;
    const hidden = args.hidden;
    if ((status !== undefined && status !== "active" && status !== "disabled" && status !== "archived") || (hidden !== undefined && typeof hidden !== "boolean") || (status === undefined && hidden === undefined)) return;
    return { method: "PATCH", path, body: { ...(status === undefined ? {} : { status }), ...(hidden === undefined ? {} : { hidden }) } };
  }
  if (op === "business.script.get" || op === "business.script.update") {
    if (!identifier(unitId)) return;
    const unitPath = path + "/units/" + encodeURIComponent(unitId) + "/script";
    if (op === "business.script.get") return { method: "GET", path: unitPath };
    if (typeof args.source !== "string" || !args.source.trim() || args.source.length > 200_000) return;
    return { method: "PATCH", path: unitPath, body: { language: "javascript", source: args.source } };
  }
  if (op === "business.operator.skill.list" || op === "business.operator.skill.read" || op === "business.operator.skill.publish") {
    if (scope.projectId) return;
    const skillsPath = path + "/operator-skills";
    const versionId = args.versionId;
    if (op === "business.operator.skill.list") {
      if (unitId !== undefined && !identifier(unitId)) return;
      return { method: "GET", path: skillsPath + (unitId ? "?unit_id=" + encodeURIComponent(unitId) : "") };
    }
    if (!identifier(unitId) || typeof versionId !== "string" || !/^sha256:[a-f0-9]{64}$/.test(versionId)) return;
    if (op === "business.operator.skill.read") {
      if (typeof args.path !== "string" || args.path.length > 280) return;
      return { method: "GET", path: skillsPath + "?" + new URLSearchParams({ unit_id: unitId, version_id: versionId, path: args.path }) };
    }
    const targetSystemId = args.targetSystemId;
    if (!identifier(targetSystemId) || !scope.systems.has(targetSystemId)) return;
    return { method: "POST", path: skillsPath, body: { unitId, versionId, targetSystemId } };
  }
  if (op === "business.improvements") return { method: "GET", path: path + "/improvements" };
  if (op === "business.revisions") return { method: "GET", path: path + "/runtime/revisions" };
  if (op === "business.controls") return { method: "GET", path: path + "/runtime/controls" };
  if (op === "business.improvement.plan") {
    const improvementId = args.improvementId;
    const decision = args.decision;
    if (!identifier(improvementId) || !["retry", "new_run", "patch_machine", "patch_operator", "combined"].includes(String(decision))) return;
    const body: Record<string, unknown> = { decision };
    const optional: Array<[string, string]> = [
      ["targetRunId", "target_run_id"], ["targetKind", "target_kind"], ["targetId", "target_id"],
      ["patchSummary", "patch_summary"], ["patchDigest", "patch_digest"], ["capabilities", "capabilities"],
      ["configuration", "configuration"], ["scope", "scope"], ["reason", "reason"],
    ];
    for (const [from, to] of optional) if (args[from] !== undefined) body[to] = args[from];
    return { method: "PATCH", path: path + "/improvements/" + encodeURIComponent(improvementId), body };
  }
  if (op === "business.revision.create") {
    if ((args.targetKind !== "machine" && args.targetKind !== "operator") || !identifier(args.targetId) || !text(args.patchSummary)) return;
    return { method: "POST", path: path + "/runtime/revisions", body: {
      target_kind: args.targetKind, target_id: args.targetId, patch_summary: args.patchSummary,
      patch_digest: args.patchDigest, capabilities: args.capabilities, configuration: args.configuration,
      activate: args.activate !== false,
    } };
  }
  if (op === "business.control.request") {
    if ((args.targetKind !== "machine" && args.targetKind !== "operator") || !identifier(args.targetId)
      || (args.kind !== "patch" && args.kind !== "restart")) return;
    return { method: "POST", path: path + "/runtime/controls", body: {
      target_kind: args.targetKind, target_id: args.targetId, kind: args.kind, revision_id: args.revisionId,
      scope: args.scope, reason: args.reason,
    } };
  }
  if (op === "business.control.apply") {
    if (!identifier(args.controlId)) return;
    return { method: "POST", path: path + "/runtime/controls/" + encodeURIComponent(args.controlId) + "/apply" };
  }
  if (op === "business.permission.grant") {
    const signal = scope.permissionSignal;
    if (signal === null || !object(args.grant)) return;
    if (scope.projectId && scope.projectSystem(scope.projectId) !== systemId) return;
    if (signal && (signal.system_id !== systemId || (signal.project_id ?? undefined) !== scope.projectId
      || (args.targetId !== undefined && args.targetId !== signal.target_id)
      || (args.signalId !== undefined && args.signalId !== signal.signal_id)
      || (args.unitRunId !== undefined && args.unitRunId !== signal.unit_run_id))) return;
    const targetId = signal?.target_id ?? args.targetId;
    const signalId = signal?.signal_id ?? args.signalId;
    const unitRunId = signal?.unit_run_id ?? args.unitRunId;
    if (!identifier(targetId)) return;
    if (args.scope !== undefined && args.scope !== "future" && args.scope !== "queued" && args.scope !== "running") return;
    if (signalId !== undefined && !identifier(signalId)) return;
    if (unitRunId !== undefined && !identifier(unitRunId)) return;
    if (args.reason !== undefined && !text(args.reason)) return;
    if (args.patchSummary !== undefined && !text(args.patchSummary)) return;
    return { method: "POST", path: path + "/runtime/permission-grants", body: {
      target_id: targetId, scope: args.scope, grant: args.grant,
      signal_id: signalId, unit_run_id: unitRunId, reason: args.reason,
      patch_summary: args.patchSummary,
    } };
  }
  if (op === "business.permission.respond") {
    const signal = scope.permissionSignal;
    const { runId, unitRunId, signalId, decision, reason, nextStep } = args;
    if (!signal || signal.system_id !== systemId || (signal.project_id ?? undefined) !== scope.projectId
      || signal.signal_id !== signalId || signal.unit_run_id !== unitRunId || signal.run_id !== runId
      || (decision !== "revise" && decision !== "denied") || !text(reason) || !text(nextStep)) return;
    const safeText = (value: string) => (scope.redactText?.(value.trim()) ?? value.trim()).slice(0, 2000);
    return {
      method: "POST",
      path: path + "/runs/" + encodeURIComponent(runId) + "/unit-runs/" + encodeURIComponent(signal.unit_run_id) + "/permission-responses",
      body: { signal_id: signal.signal_id, decision, reason: safeText(reason), next_step: safeText(nextStep) },
    };
  }
  if (op === "business.graph.release.publish" || op === "business.graph.release.rollback" || op === "business.graph.release.shadow") {
    if (!identifier(args.releaseId)) return;
    const releasePath = path + "/graph/releases/" + encodeURIComponent(args.releaseId);
    if (op === "business.graph.release.publish") {
      const expectedInputChanges = readBusinessGraphInputChanges(args.expectedInputChanges);
      if (expectedInputChanges === undefined) return;
      return { method: "POST", path: releasePath + "/publish", body: { expectedInputChanges } };
    }
    if (op === "business.graph.release.rollback") return { method: "POST", path: releasePath + "/rollback" };
    return { method: "POST", path: releasePath + "/shadow" };
  }
  switch (op) {
    case "business.units":
      if (args.unitId !== undefined && (!identifier(args.unitId) || (scope.configurationTargetIds && !scope.configurationTargetIds.has(args.unitId)))) return;
      return { method: "GET", path: path + "/units" + (args.unitId ? "?unit_id=" + encodeURIComponent(args.unitId) : "") };
    case "business.runs":
      return { method: "GET", path: path + "/runs" + projectScope };
    case "business.run.parameters":
      return { method: "GET", path: path + "/graph" };
    case "business.artifacts":
      return { method: "GET", path: path + "/artifacts" };
    case "business.materials":
      return { method: "GET", path: path + "/materials" };
    case "business.conversions":
      return { method: "GET", path: path + "/conversions" };
    case "business.graph":
      if (object(graph)) return { method: "POST", path: path + "/graph", body: { graph, by: "foreman" } };
      return;
    case "business.bind":
      if (identifier(unitId) && text(harness) && (model == null || text(model)) && (args.profileId == null || validOperatorProfileId(args.profileId))) {
        return { method: "PATCH", path: path + "/units/" + encodeURIComponent(unitId) + "/binding", body: { harness_runtime: harness, model, profile_id: args.profileId } };
      }
      return;
    case "business.credential.delegate":
    case "business.credential.revoke":
      if (identifier(unitId) && validOperatorProfileId(args.profileId)) {
        return { method: "POST", path: `${path}/units/${encodeURIComponent(unitId)}/credential-delegations/${encodeURIComponent(args.profileId)}/${op.split(".").at(-1)}`,
          body: {} };
      }
      return;
    case "business.conversion":
      return;
    case "business.run":
      return {
        method: "POST",
        path: path + "/runs",
        body: { trigger: "foreman", inputs, parameters: args.parameters, mode: args.mode, idempotency_key: `foreman:${scope.inboxId}:${id}` },
      };
  }
}

function reported(op: string, value: unknown, scope: Scope): unknown {
  if (op === "business.run.parameters") return { parameters: businessRunParameters(value) };
  if (op === "factory.resources") return value;
  if (op === "factory.links") {
    const result = object(value) ? value : {};
    const systems = Array.isArray(result.systems) ? result.systems.filter((item) => object(item) && typeof item.id === "string" && scope.systems.has(item.id)) : [];
    const links = Array.isArray(result.links) ? result.links.filter((item) => {
      const link = parseFactoryLink(item);
      return link && scope.systems.has(link.sourceSystemId) && scope.systems.has(link.targetSystemId);
    }) : [];
    return { systems, links };
  }
  const items = object(value) && Array.isArray(value.items) ? value.items : value;
  if (op === "business.units") {
    if (!Array.isArray(items)) return [];
    return items.filter(object).filter(item => (!scope.projectId || item.projectId === scope.projectId)
      && (!scope.configurationTargetIds || (typeof item.id === "string" && scope.configurationTargetIds.has(item.id))))
      .map(({ id, kind, projectId, name, status, harnessRuntime, model, operatorBinding, operatorReadiness }) => ({
        id, kind, projectId, name, status, harnessRuntime, model, operatorBinding: reportedOperatorBinding(operatorBinding), operatorReadiness,
      }));
  }
  if (["business.runs", "business.artifacts", "business.materials", "business.conversions", "business.improvements", "business.revisions", "business.controls"].includes(op)) {
    if (!Array.isArray(items)) return [];
    return items.map((item) => {
      if (!object(item)) return null;
      const { id, status, trigger, ref, kind, summary, record_type: recordType, recordType: camelRecordType, units, inputs, outputs } = item;
      if (op === "business.improvements") return {
        ...(typeof id === "string" ? { id } : {}),
        ...(typeof status === "string" ? { status } : {}),
        ...(typeof item.feedback === "string" ? { feedback: item.feedback } : {}),
        ...(typeof item.decision === "string" ? { decision: item.decision } : {}),
        ...(typeof item.sourceRunId === "string" ? { source_run_id: item.sourceRunId } : {}),
        ...(Array.isArray(item.artifactRefs) ? { artifact_refs: item.artifactRefs } : {}),
        ...(Array.isArray(item.materialRefs) ? { material_refs: item.materialRefs } : {}),
      };
      if (op === "business.revisions") return {
        ...(typeof id === "string" ? { id } : {}),
        ...(typeof status === "string" ? { status } : {}),
        ...(typeof item.targetKind === "string" ? { target_kind: item.targetKind } : {}),
        ...(typeof item.targetId === "string" ? { target_id: item.targetId } : {}),
        ...(typeof item.patchSummary === "string" ? { patch_summary: item.patchSummary } : {}),
      };
      if (op === "business.controls") return {
        ...(typeof id === "string" ? { id } : {}),
        ...(typeof status === "string" ? { status } : {}),
        ...(typeof item.targetKind === "string" ? { target_kind: item.targetKind } : {}),
        ...(typeof item.targetId === "string" ? { target_id: item.targetId } : {}),
        ...(typeof item.kind === "string" ? { kind: item.kind } : {}),
        ...(typeof item.scope === "string" ? { scope: item.scope } : {}),
        ...(typeof item.reason === "string" ? { reason: item.reason } : {}),
      };
      return {
        ...(typeof id === "string" ? { id } : {}),
        ...(typeof status === "string" ? { status } : {}),
        ...(typeof trigger === "string" ? { trigger } : {}),
        ...(typeof ref === "string" ? { ref } : {}),
        ...(typeof kind === "string" ? { kind } : {}),
        ...(typeof summary === "string" ? { summary } : {}),
        ...(typeof recordType === "string" ? { record_type: recordType } : typeof camelRecordType === "string" ? { record_type: camelRecordType } : {}),
        ...(Array.isArray(units) ? { units } : {}),
        ...(Array.isArray(inputs) ? { inputs } : {}),
        ...(Array.isArray(outputs) ? { outputs } : {}),
      };
    }).filter(Boolean);
  }
  if (!object(value)) return null;
  if (op.startsWith("business.resource.")) return value;
  if (op === "factory.link.connect" || op === "factory.link.disconnect") {
    return { ...parseFactoryLink(value), changed: value.changed === true };
  }
  if (op === "business.run.show") {
    return { id: value.id, status: value.status, trigger: value.trigger, units: value.units, registry_runs: value.registry_runs };
  }
  if (op === "business.action.retry") return { inboxId: value.inboxId, status: value.status };
  if (op === "business.run.wait_external") return { status: value.status, wait: value.wait };
  if (op === "business.permission.grant" && object(value.permissionGrant)) {
    const grant = value.permissionGrant;
    return { id: grant.id, status: value.status, signalId: grant.signalId, unitRunId: grant.unitRunId, revisionId: grant.revisionId, grantDigest: grant.grantDigest };
  }
  if (op === "business.permission.grant" && value.state === "needs_human") {
    return { status: value.state, actionRequestId: value.action_request_id };
  }
  if (op === "business.permission.respond") {
    return { runId: value.runId, unitRunId: value.unitRunId, resumed: value.resumed };
  }
  if (op === "business.machine.publish") {
    return { unitId: value.id, status: value.status, sourceRef: value.sourceRef, entrypoint: value.entrypoint, access: value.access, usage: value.usage };
  }
  if (op === "business.machine.browser.publish" || op === "business.machine.browser.rollback") {
    return { unitId: value.id, status: value.status, recipeId: value.recipeId };
  }
  if (op === "business.operator.create") {
    return { unitId: value.id, status: value.status, harnessRuntime: value.harnessRuntime, model: value.model };
  }
  if (op === "project.secret.request" || op === "project.resource.ready" || op === "platform.credential.prompt" || op === "platform.constitution.propose" || op === "platform.constitution.draft.save") {
    return { id: value.request_id ?? value.id, status: value.state ?? value.status, ...(value.diagnostics ? { diagnostics: value.diagnostics } : {}) };
  }
  if (op === "browser.authorization.present") return {revision:value.revision,actions:value.actions};
  if (op === "browser.authorization.step") return { status:value.status, elements:value.elements, cardReceipt:value.cardReceipt };
  if (op === "browser.authorization.verification") return { updated:value.updated };
  if (op === "browser.authorization.start") return { id:value.id, cardId:value.cardId, status:value.status };
  if (op === "platform.settings.get" || op === "platform.settings.patch" || op === "platform.settings.preview" || op === "platform.harness.configure" || op === "platform.harness.preview" || op === "platform.harness.profiles"
    || op === "business.credential.delegate" || op === "business.credential.revoke") {
    return value;
  }
  if (op === "business.system.update") {
    const metadata = object(value.metadata) ? value.metadata : {};
    return {
      id: value.id,
      name: value.name,
      status: value.status,
      hidden: value.hidden === true || value.status === "archived" || metadata.hidden === true,
      disabled: value.disabled === true || value.status === "disabled" || value.status === "archived",
    };
  }
  if (op === "business.script.get") {
    const unit = object(value.unit) ? value.unit : value;
    const script = object(value.script) ? value.script : object(unit.metadata) && object(unit.metadata.script) ? unit.metadata.script : undefined;
    return { id: unit.id, language: script?.language, source: script?.source, updated_at: script?.updated_at };
  }
  if (op === "business.script.update") {
    const unit = object(value.unit) ? value.unit : value;
    const script = object(value.script) ? value.script : object(unit.metadata) && object(unit.metadata.script) ? unit.metadata.script : undefined;
    return { id: unit.id, status: unit.status, language: script?.language, updated_at: script?.updated_at };
  }
  if (op === "business.operator.skill.list" || op === "business.operator.skill.read" || op === "business.operator.skill.publish") return value;
  if (op === "business.bind" && object(value.unit) && object(value.binding)) {
    return { id: value.unit.id, harness: value.binding.harnessRuntime, model: value.binding.model, before: reportedOperatorBinding(value.before), operatorBinding: reportedOperatorBinding(value.binding) };
  }
  if (["business.graph.release.publish", "business.graph.release.rollback", "business.graph.release.shadow"].includes(op)) {
    return {
      id: value.id,
      status: value.status,
      base_release_id: value.baseReleaseId,
      created_at: value.createdAt,
      published_at: value.publishedAt,
      ...(value.shadow !== undefined ? { shadow: value.shadow } : {}),
      ...(value.offlineShadow !== undefined ? { offline_shadow: value.offlineShadow } : {}),
    };
  }
  return { id: value.id, status: value.status, ref: value.ref };
}

function reportedOperatorBinding(value: unknown) {
  if (!object(value)) return undefined;
  const { requestedRuntime, requestedProfileId, harnessRuntime, model, effectiveModel, profileId, profileRole, reason, requiredRuntime, configuredRuntimes } = value;
  return { requestedRuntime, requestedProfileId, harnessRuntime, model, effectiveModel, profileId, profileRole, reason, requiredRuntime, configuredRuntimes };
}

function denied(id: string, code: string, message: string, detail?: Record<string, unknown>): CtlResponse {
  return { id, ok: false, result: null, error: { code, message, ...(detail && { detail }) } };
}

export const FOREMAN_RESEARCH_MAX_CALLS = 8;
export const FOREMAN_RESEARCH_MAX_RETRIES = 2;
export const FOREMAN_RESEARCH_MAX_DURATION_MS = 300_000;

type ResearchFailure = {
  source?: string;
  status?: number;
  errorCode?: string;
  failureClass?: string;
  fallbackPath?: string[];
};

type ResearchAttempt = { attempts: number; timeoutStreak: number; result?: unknown; lastFailure?: ResearchFailure };

function researchRequestKey(op: string, args: Record<string, unknown>): string {
  return digestBytes(canonicalBytes({ op, args }));
}

function researchSource(op: string, args: Record<string, unknown>, error?: unknown): string | undefined {
  if (error instanceof ForemanResearchError && error.url) return error.url;
  if (typeof args.url === "string" && args.url.trim()) return args.url;
  if (op === "research.search") return "search-provider";
  if (op.startsWith("research.browser")) return typeof args.sessionId === "string" ? `research-browser:${args.sessionId}` : "research-browser";
  return undefined;
}

function researchStatus(error: unknown): number | undefined {
  const message = error instanceof Error ? error.message : String(error);
  const match = message.match(/\bHTTP\s+(\d{3})\b/i);
  return match ? Number(match[1]) : undefined;
}

function researchFallbackPath(failureClass: string): string[] {
  if (failureClass === "transient") return ["alternate-search-provider", "direct-url", "research-browser"];
  if (failureClass === "source_unavailable") return ["alternate-source"];
  if (failureClass === "policy") return ["stop-source"];
  return ["correct-request"];
}

function researchLimitedDetail(input: {
  attempts: number;
  calls: number;
  elapsedMs: number;
  source?: string;
  status?: number;
  errorCode?: string;
  failureClass?: string;
  fallbackPath?: string[];
  retryCount?: number;
  retryable?: boolean;
  sourceUnavailable?: boolean;
  limited?: boolean;
}) {
  return {
    research: {
      attempts: input.attempts,
      retryCount: input.retryCount ?? Math.max(0, input.attempts - 1),
      maxRetries: FOREMAN_RESEARCH_MAX_RETRIES,
      callsUsed: input.calls,
      callsRemaining: Math.max(0, FOREMAN_RESEARCH_MAX_CALLS - input.calls),
      elapsedMs: input.elapsedMs,
      maxDurationMs: FOREMAN_RESEARCH_MAX_DURATION_MS,
      ...(input.source ? { source: input.source } : {}),
      ...(input.status !== undefined ? { status: input.status } : {}),
      ...(input.errorCode ? { errorCode: input.errorCode } : {}),
      ...(input.failureClass ? { failureClass: input.failureClass } : {}),
      ...(input.fallbackPath?.length ? { fallbackPath: input.fallbackPath } : {}),
      retryable: input.retryable ?? false,
      sourceUnavailable: input.sourceUnavailable ?? false,
      limited: input.limited ?? false,
      nextAction: input.sourceUnavailable ? "切换其他来源或继续使用已有证据" : "停止重复研究并输出当前阶段计划",
    },
  } satisfies Record<string, unknown>;
}

export function openForemanMailbox(scope: Scope, fetchBusiness: FetchBusiness, registerRepository?: RegisterRepository | RegisterRepositoryAsync) {
  const root = mkdtempSync(join(tmpdir(), "mao-foreman-"));
  let active = true;
  let stopped: Promise<void> | undefined;
  try {
    const requests = join(root, "requests");
    const responses = join(root, "responses");
    mkdirSync(requests);
    mkdirSync(responses);
    chmodSync(requests, 0o1777);
    chmodSync(responses, 0o755);
    const systems = new Set(scope.systems);
    const registeredProjects = new Map<string, string>();
    const operations = { ...scope, systems, projectSystem: (id: string) => registeredProjects.get(id) ?? scope.projectSystem(id) };
    const services = { fetchBusiness, registerRepository, registerAuthoredProject: scope.registerAuthoredProject,
      publishAuthoredProject: scope.publishAuthoredProject };
    const mutate = (request: CtlRequest, apply: (services: ForemanMailboxServices) => Promise<CtlResponse>) =>
      scope.mutate ? scope.mutate({ id: request.id, digest: digestBytes(canonicalBytes(request)) }, apply) : apply(services);
    let operationCount = 0;
    const researchStartedAt = scope.traceNow?.();
    const researchElapsedMs = () => {
      const current = scope.traceNow?.();
      if (!researchStartedAt || !current) return 0;
      return Math.max(0, Date.parse(current) - Date.parse(researchStartedAt));
    };
    const researchAttempts = new Map<string, ResearchAttempt>();
    let researchCalls = 0;
    const execute = async (command: CtlRequest, recordEffect: (effect: string) => void): Promise<CtlResponse> => {
        const { id, op, args } = command;
        if (!active) return denied(id, "FOREMAN_MAILBOX_CLOSED", "厂长邮箱已关闭");
        if (scope.ownsClaim && !await scope.ownsClaim()) return denied(id, "FOREMAN_CLAIM_LOST", "厂长轮次已结束");
        if (op === "management.capabilities" || op === "management.help") {
          const key = op === "management.help" ? "op" : "prefix";
          const filter = args[key];
          if (Object.keys(args).some((name) => name !== key) || (filter !== undefined && !identifier(filter))
            || (key === "op" && (typeof filter !== "string" || !managementCapabilities.has(filter)))) {
            return denied(id, "FOREMAN_OPERATION_INVALID", "请提供已登记的操作名或有效前缀");
          }
          const result = managementCapabilityDocument(typeof filter === "string" ? { [key]: filter } : {}, (entry) => {
            if (!entry.execution.identities.includes("foreman")) return false;
            if (scope.readOnly) return entry.op === "business.run.show" || entry.scope === "turn";
            if (entry.op === "foreman.experience.list") return Boolean(scope.experience);
            if (entry.op === "foreman.experience.save") return Boolean(scope.experience && scope.canWrite?.());
            if (entry.effect === "write" && scope.canWrite?.() === false) return false;
            if (entry.effect === "write" && scope.configurationTargetIds && !configurationFaultWrites.has(entry.op)) return false;
            if (entry.execution.channel === "machine-development" && !scope.machineDevelopment) return false;
            if (entry.op === "machine.gateway.settings.get" && !scope.machineGateway) return false;
            if (entry.op === "machine.gateway.settings.configure" && (!scope.machineGateway?.canConfigureSharedPort || !scope.ownsClaim || !scope.canWrite?.())) return false;
            if (entry.execution.channel === "maintenance" && (!process.env.MAO_MAINTENANCE_DIR || (entry.effect === "write" && !scope.canWrite?.()))) return false;
            if (scope.projectId && (entry.op.startsWith("maintenance.source.") || ["maintenance.releases", "maintenance.release", "maintenance.rollback"].includes(entry.op))) return false;
            if (entry.op === "foreman.diagnostics.get") return Boolean(scope.diagnostics);
            if (entry.op === "business.run.wait_external") return Boolean(scope.handlingRunFault);
            if (scope.projectId && ["factory.link.connect", "factory.link.disconnect", "business.operator.create"].includes(entry.op)) return false;
            if (entry.op === "business.permission.respond") return Boolean(scope.permissionSignal);
            if (entry.op === "project.register") return Boolean(registerRepository);
            if (entry.op === "project.source.publish") return Boolean(scope.captureProjectSource && scope.publishAuthoredProject);
            if (entry.op === "project.source.checkout") return Boolean(scope.checkoutAuthoredProject);
            return true;
          });
          recordEffect("read");
          return { id, ok: true, result, error: null };
        }
        if (op === "foreman.diagnostics.get") {
          if (!scope.diagnostics || Object.keys(args).length) return denied(id, "FOREMAN_OPERATION_INVALID", "仅允许查询当前轮次的诊断结果，args 必须为空");
          const result = await scope.diagnostics();
          return result ? { id, ok: true, result, error: null } : denied(id, "FOREMAN_MAILBOX_CLOSED", "厂长邮箱已关闭");
        }
        if (op === "research.fetch" || op === "research.search" || op === "research.browser.open" || op === "research.browser.observe" || op === "research.browser.step" || op === "research.browser.close") {
          if (scope.readOnly) return denied(id, "FOREMAN_MAILBOX_READ_ONLY", "运行结果通知不允许启动外部研究");
          if (!scope.research) return denied(id, "FOREMAN_RESEARCH_UNAVAILABLE", "当前 Foreman 没有外部研究能力");
          const key = researchRequestKey(op, args);
          const previous = researchAttempts.get(key) ?? { attempts: 0, timeoutStreak: 0 };
          if (previous.result !== undefined) {
            recordEffect("external");
            return { id, ok: true, result: previous.result, error: null };
          }
          const elapsedMs = researchElapsedMs();
          if (researchCalls >= FOREMAN_RESEARCH_MAX_CALLS || elapsedMs >= FOREMAN_RESEARCH_MAX_DURATION_MS || previous.timeoutStreak >= 3) {
            return denied(id, "FOREMAN_RESEARCH_LIMITED", "研究预算已耗尽，请使用当前证据输出阶段性计划", researchLimitedDetail({
              attempts: previous.attempts, calls: researchCalls, elapsedMs, ...previous.lastFailure, limited: true,
            }));
          }
          if (previous.attempts > FOREMAN_RESEARCH_MAX_RETRIES) {
            return denied(id, "FOREMAN_RESEARCH_LIMITED", "相同研究请求已达到重试上限，请切换来源或继续输出计划", researchLimitedDetail({
              attempts: previous.attempts, calls: researchCalls, elapsedMs, ...previous.lastFailure, limited: true,
            }));
          }
          previous.attempts++;
          researchAttempts.set(key, previous);
          researchCalls++;
          try {
            const result = await scope.research.execute(op, args, { inboxId: scope.inboxId, projectId: scope.projectId });
            previous.result = result;
            previous.timeoutStreak = 0;
            recordEffect("external");
            return { id, ok: true, result, error: null };
          } catch (error) {
            const message = scope.redactText?.(error instanceof Error ? error.message : String(error)) ?? String(error);
            const code = error instanceof ForemanResearchError ? error.code : "FOREMAN_RESEARCH_FAILED";
            const failureClass = error instanceof ForemanResearchError ? classifyResearchError(error.code) : "transient";
            if (failureClass === "transient") previous.timeoutStreak++;
            else previous.timeoutStreak = 0;
            const sourceUnavailable = failureClass === "source_unavailable" || failureClass === "policy";
            const retryable = failureClass === "transient" && previous.attempts <= FOREMAN_RESEARCH_MAX_RETRIES
              && previous.timeoutStreak < 3 && researchCalls < FOREMAN_RESEARCH_MAX_CALLS;
            const limited = !retryable && !sourceUnavailable;
            previous.lastFailure = {
              source: researchSource(op, args, error),
              status: researchStatus(error),
              errorCode: code,
              failureClass,
              fallbackPath: researchFallbackPath(failureClass),
            };
            return denied(id, code, message.slice(0, 400), researchLimitedDetail({
              attempts: previous.attempts, calls: researchCalls, elapsedMs: researchElapsedMs(),
              ...previous.lastFailure,
              failureClass, retryable, sourceUnavailable, limited,
            }));
          }
        }
        if (scope.readOnly && op !== "business.run.show") return denied(id, "FOREMAN_MAILBOX_READ_ONLY", "运行结果通知仅允许读取当前运行状态");
        if (op === "foreman.experience.list" || op === "foreman.experience.save") {
          if (!scope.experience) return denied(id, "FOREMAN_EXPERIENCE_SCOPE_UNAVAILABLE", "无法确定本轮经验的保存范围");
          const write = op === "foreman.experience.save";
          if (write && !scope.canWrite?.()) return denied(id, "FOREMAN_PLAN_READ_ONLY", "当前轮次只允许查询经验");
          try {
            const result = write
              ? await scope.experience.save(args)
              : await scope.experience.list(args);
            if ("saved" in result ? result.saved : true) recordEffect(write ? "written" : "read");
            return { id, ok: true, result, error: null };
          } catch (error) {
            if (!(error instanceof ForemanExperienceError)) throw error;
            return denied(id, error.code, error.message);
          }
        }
        if (scope.configurationTargetIds && managementCapabilities.get(op)?.effect !== "read" && op !== "business.run.wait_external") {
          if (!configurationFaultWrites.has(op) || (op !== "platform.harness.configure" &&
            (typeof args.unitId !== "string" || !scope.configurationTargetIds.has(args.unitId)))) {
            return denied(id, "FOREMAN_CONFIGURATION_TASK_SCOPE", "配置故障轮只能修复指定工位的 Harness 配置");
          }
        }
        if (managementCapabilities.get(op)?.execution.channel === "maintenance") {
          const directory = process.env.MAO_MAINTENANCE_DIR;
          if (!directory) return denied(id, "MAINTENANCE_UNCONFIGURED", "本工厂尚未登记宿主维护服务");
          const releaseMutation = op === "maintenance.release" || op === "maintenance.rollback";
          const sourceWorkspace = op.startsWith("maintenance.source.");
          if (scope.projectId && (sourceWorkspace || releaseMutation || op === "maintenance.releases")) return denied(id, "FOREMAN_OPERATION_INVALID", "发布权限属于工厂维护范围");
          const write = managementCapabilities.get(op)?.effect === "write";
          if (write && !scope.canWrite?.()) return denied(id, "FOREMAN_PLAN_READ_ONLY", "当前轮次无维护写权限");
          if (releaseMutation && (Object.keys(args).length !== 2 || typeof args.revision !== "string" || typeof args.expected !== "string")) {
            return denied(id, "FOREMAN_OPERATION_INVALID", "请提供候选和当前生效的完整 Git 提交");
          }
          const forwarded = sourceWorkspace
            ? op === "maintenance.source.begin"
              ? { expected: args.expected, owner: scope.inboxId, workspace: id }
              : op === "maintenance.source.read"
                ? { workspace: args.workspace, path: args.path, owner: scope.inboxId }
                : { workspace: args.workspace, expected: args.expected, message: args.message, files: args.files, owner: scope.inboxId }
            : releaseMutation ? { revision: args.revision, expected: args.expected, requestId: id, origin: "foreman" }
            : op === "maintenance.repair" ? { resource: args.resource, requestId: id } : {};
          recordEffect(write ? "pending" : "read");
          try {
            const sent = await maintenanceRequest(op, forwarded, { ctl: directory, timeoutMs: 15000 });
            return { ...sent, id };
          } catch { return denied(id, "MAINTENANCE_UNAVAILABLE", "宿主维护服务未返回回执"); }
        }
        const refusePlanWrite = () => {
          const code = "FOREMAN_PLAN_READ_ONLY";
          return denied(id, code, "计划模式只允许查询，批准计划后可执行操作");
        };
        // Keep the plan-mode boundary visible even when a write request also
        // has malformed or incomplete arguments. The model needs the
        // permission result before it spends another turn repairing a write
        // call that cannot run in this mode.
        if (scope.canWrite?.() === false && managementCapabilities.get(op)?.effect === "write") {
          return refusePlanWrite();
        }
        if (op === "machine.gateway.settings.get" || op === "machine.gateway.settings.configure") {
          const gateway = scope.machineGateway;
          if (!gateway) return denied(id, "MACHINE_GATEWAY_UNAVAILABLE", "当前工厂的 Machine 应用网关不可用");
          const write = op === "machine.gateway.settings.configure";
          if (write && !scope.canWrite?.()) return refusePlanWrite();
          if (write && (!gateway.canConfigureSharedPort || !scope.ownsClaim)) {
            return denied(id, "FORBIDDEN_SCOPE", "共享应用端口由工厂级执行轮管理");
          }
          if (Object.keys(args).length !== (write ? 1 : 0) || (write && !Object.hasOwn(args, "sharedPort"))) {
            return denied(id, "MACHINE_REQUEST_INVALID", write ? "请提供 sharedPort，传 null 可关闭共享监听" : "查询网关设置时 args 必须为空");
          }
          try {
            if (write) {
              await gateway.service.configure(args.sharedPort, () => active && scope.ownsClaim!());
              operationCount++;
            }
            const result = await gateway.service.settings(undefined, systemId => systems.has(systemId), scope.projectId);
            recordEffect(write ? "written" : "read");
            return { id, ok: true, result, error: null };
          } catch (error) {
            if (!(error instanceof FactoryError)) throw error;
            return denied(id, error.code, scope.redactText?.(error.message) ?? error.message);
          }
        }
        if (scope.canWrite?.() === false && ["project.register", "project.source.publish", "project.source.checkout"].includes(op)) {
          return refusePlanWrite();
        }
        if (machineDevelopmentOperations.has(op)) {
          const { systemId } = args;
          const development = scope.machineDevelopment;
          const read = isMachineDevelopmentRead(op);
          if (!development || !identifier(systemId) || !systems.has(systemId)) {
            return denied(id, "MACHINE_DEVELOPMENT_FORBIDDEN", "Machine 开发需要当前业务范围内的厂长身份");
          }
          if (!read && scope.canWrite?.() === false) return refusePlanWrite();
          try {
            const result = await development.service.execute(op, args, { role: "foreman", id: development.subjectId,
              businessSystemId: systemId, projectId: scope.projectId, active: development.active }, development.workspace);
            recordEffect(op === "machine.dev.request" ? "pending" : read ? "read" : "written");
            if (!read) operationCount++;
            return { id, ok: true, result, error: null };
          } catch (error) {
            if (!(error instanceof FactoryError)) throw error;
            return denied(id, error.code, scope.redactText?.(error.message) ?? error.message);
          }
        }
        if (op === "project.register") {
          const input = parseRepositoryRegistration(args);
          if (!input || !registerRepository || input.workspaceDir && !scope.captureProjectSource
            || (input.systemId !== undefined && !systems.has(input.systemId))) {
            return denied(id, "FOREMAN_OPERATION_INVALID", "登记需要工作区源码目录、合法仓库 URL 或 requirements，指定业务系统时须在当前轮范围内");
          }
          const reply = await mutate(command, async (services) => {
            try {
              const { workspaceDir, ...registration } = input;
              const result = workspaceDir && scope.captureProjectSource
                ? await services.registerAuthoredProject?.(registration, await scope.captureProjectSource(workspaceDir, registration.repoUrl))
                : await services.registerRepository?.(registration);
              return result ? { id, ok: true, result, error: null } : denied(id, "FOREMAN_OPERATION_FAILED", "无法登记目标业务系统中的项目");
            } catch (error) {
              if (error instanceof AuthoredProjectSourceError) return denied(id, "PROJECT_SOURCE_INVALID", error.message);
              throw error;
            }
          });
          if (reply.ok && object(reply.result) && typeof reply.result.systemId === "string") {
            systems.add(reply.result.systemId);
            if (typeof reply.result.projectId === "string") registeredProjects.set(reply.result.projectId, reply.result.systemId);
            operationCount++;
          }
          return reply;
        }
        if (op === "project.source.publish") {
          const { projectId, sourceId, expectedDigest } = args;
          const workspaceDir = parseWorkspaceDirectory(args.workspaceDir);
          if (!scope.captureProjectSource || !projectInScope(projectId, operations) || !workspaceDir
            || sourceId !== undefined && !identifier(sourceId)
            || expectedDigest !== undefined && (typeof expectedDigest !== "string" || !/^sha256:[0-9a-f]{64}$/.test(expectedDigest))) {
            return denied(id, "FOREMAN_OPERATION_INVALID", "发布需要当前轮范围内的项目、工作区源码目录与有效的来源参数");
          }
          const reply = await mutate(command, async ({ publishAuthoredProject }) => {
            try {
              const snapshot = await scope.captureProjectSource!(workspaceDir);
              const result = await publishAuthoredProject?.({ projectId, sourceId, expectedDigest }, snapshot);
              return result ? { id, ok: true, result, error: null } : denied(id, "FOREMAN_OPERATION_FAILED", "目标项目已不存在");
            } catch (error) {
              if (error instanceof AuthoredProjectSourceError) return denied(id, "PROJECT_SOURCE_INVALID", error.message);
              throw error;
            }
          });
          if (reply.ok) operationCount++;
          return reply;
        }
        if (op === "project.source.checkout") {
          const { projectId, sourceId, sourceDigest } = args;
          const workspaceDir = parseWorkspaceDirectory(args.workspaceDir);
          if (!scope.checkoutAuthoredProject || !projectInScope(projectId, operations) || !workspaceDir
            || sourceId !== undefined && !identifier(sourceId)
            || sourceDigest !== undefined && (typeof sourceDigest !== "string" || !/^sha256:[0-9a-f]{64}$/.test(sourceDigest))) {
            return denied(id, "FOREMAN_OPERATION_INVALID", "签出需要当前轮范围内的项目、目标工作区目录与有效的来源参数");
          }
          try {
            const result = await scope.checkoutAuthoredProject(projectId, { workspaceDir, sourceId, sourceDigest });
            return result ? { id, ok: true, result, error: null } : denied(id, "FOREMAN_OPERATION_FAILED", "目标项目已不存在");
          } catch (error) {
            if (error instanceof AuthoredProjectSourceError) return denied(id, "PROJECT_SOURCE_INVALID", error.message);
            throw error;
          }
        }
        if (op === "business.run" || op === "business.run.parameters") {
          const { systemId, mode, verificationFor, inputs, parameters } = args;
          if (!identifier(systemId)) return denied(id, "BUSINESS_RUN_SYSTEM_INVALID", "请在 systemId 中填写有效的生产单元 ID", { field: "systemId" });
          if (!systems.has(systemId) || (scope.projectId && operations.projectSystem(scope.projectId) !== systemId)) {
            return denied(id, "FORBIDDEN_SCOPE", "目标生产单元超出当前轮次范围", { field: "systemId" });
          }
          if (op === "business.run") {
            if (scope.canWrite?.() === false) return refusePlanWrite();
            if (mode !== undefined && mode !== "debug" && mode !== "start") {
              return denied(id, "FACTORY_RUN_MODE_INVALID", "mode 须为 debug 或 start", { field: "mode" });
            }
            if (scope.handlingRunFault && (mode !== "debug" || verificationFor === undefined)) {
              return denied(id, "FAULT_VERIFICATION_REQUIRED", "请使用 business.run.retry 重试原故障，或在 debug 运行的 verificationFor 中关联原运行、工位和尝试编号");
            }
            if (verificationFor !== undefined && (mode !== "debug" || !object(verificationFor)
              || !identifier(verificationFor.runId) || !identifier(verificationFor.unitRunId)
              || typeof verificationFor.attempt !== "number" || !Number.isSafeInteger(verificationFor.attempt) || verificationFor.attempt < 1)) {
              return denied(id, "FAULT_VERIFICATION_INVALID", "verificationFor 仅用于 debug 模式，须提供 runId、unitRunId 和正整数 attempt", { field: "verificationFor" });
            }
            if (!references(inputs)) {
              return denied(id, "BUSINESS_RUN_INPUTS_INVALID", "inputs 须为物料引用字符串数组。请将表单键值对象放入 parameters，并用 business.run.parameters 查询字段。", { field: "inputs" });
            }
            if (parameters !== undefined && !object(parameters)) {
              return denied(id, "BUSINESS_RUN_PARAMETERS_INVALID", "parameters 须为表单键值对象。请用 business.run.parameters 查询字段。", { field: "parameters" });
            }
          }
        }
        const request = operation(id, op, args, operations);
        if (!request) {
          return denied(id, "FOREMAN_OPERATION_INVALID", "操作参数无效，或目标不在当前轮的范围内");
        }
        const read = request.method === "GET" || request.preview;
        if (!read && scope.canWrite?.() === false) return refusePlanWrite();
        recordEffect(read ? "read" : "written");
        const apply = async ({ fetchBusiness }: ForemanMailboxServices): Promise<CtlResponse> => {
          const businessRequest = new Request("http://localhost" + request.path, {
            method: request.method,
            ...(request.body && { headers: { "content-type": "application/json" }, body: JSON.stringify(request.body) }),
          });
          if (op.startsWith("browser.authorization.")) browserInboxes.set(businessRequest,scope.inboxId);
          if (scope.ownsClaim && await scope.ownsClaim()) authenticatedOperations.set(businessRequest, op);
          else if (scope.ownsClaim) return denied(id, "FOREMAN_CLAIM_LOST", "厂长轮次已结束");
          if (op === "platform.constitution.propose" || op === "platform.constitution.draft.save") constitutionInboxes.set(businessRequest, scope.inboxId);
          if (op === "platform.harness.configure" && scope.foremanProfileId) harnessConfigurer.set(businessRequest, scope.foremanProfileId);
          if (op === "business.run") {
            runSystemScopes.set(businessRequest, new Set(scope.projectId ? [] : systems));
            const verification = args.verificationFor as Omit<OperatorFaultVerification, "inboxId"> | undefined;
            if (verification) runVerifications.set(businessRequest, { ...verification, inboxId: scope.inboxId });
          }
          if (op === "business.run.retry" || op === "business.run.wait_external") {
            const { runId, unitRunId, attempt } = args as unknown as Omit<OperatorFaultVerification, "inboxId">;
            runSystemScopes.set(businessRequest, new Set(scope.projectId ? [] : systems));
            runVerifications.set(businessRequest, { runId, unitRunId, attempt, inboxId: scope.inboxId });
          }
          if (op === "business.permission.grant") permissionGrantScopes.set(businessRequest, { projectId: scope.projectId });
          if (op === "business.bind" || op.startsWith("business.credential.") || op === "business.script.get" || op === "business.script.update") {
            bindingScopes.set(businessRequest, { projectId: scope.projectId, foremanProfileId: scope.foremanProfileId });
          }
          if (scope.configurationTargetIds && (op === "platform.harness.configure" || op === "platform.harness.preview")) {
            configurationTargets.set(businessRequest, scope.configurationTargetIds);
          }
          if (op === "business.permission.respond") permissionResponseScopes.set(businessRequest, scope.inboxId);
          if (op === "factory.resources" || op === "project.secret.request" || op.startsWith("business.resource.")) resourceScopes.set(businessRequest, { inboxId: scope.inboxId, projectScope: scope.projectId });
          const response = await fetchBusiness(businessRequest);
          if (op === "project.secret.request" && response.status === 400) {
            return denied(id, "FOREMAN_OPERATION_INVALID", "项目密钥名称无效");
          }
          if (!response.ok) {
            let detail = "";
            try {
              const payload = await response.json() as unknown;
              if (object(payload)) {
                const value = [payload.message, payload.error, payload.code].find((item): item is string => typeof item === "string" && item.trim().length > 0);
                if (value) detail = (scope.redactText?.(value) ?? value).slice(0, 400);
                if (op === "business.run" && (payload.code === "BUSINESS_RUN_PARAMETERS_INVALID" || payload.code === "FORBIDDEN_SCOPE"
                  || payload.code === operatorFaultVerificationUnavailable)) {
                  const field = typeof payload.field === "string" ? (scope.redactText?.(payload.field) ?? payload.field).slice(0, 192) : undefined;
                  return denied(id, payload.code, detail, field ? { field } : undefined);
                }
                if (op === "business.action.retry" && response.status === 409 && payload.code === "FOREMAN_ACTION_NOT_RETRYABLE") {
                  return denied(id, payload.code, detail || "该工位当前没有可重试的厂长处理轮次");
                }
                if (op.startsWith("factory.link.") && typeof payload.code === "string" && payload.code.startsWith("FACTORY_LINK_")) {
                  return denied(id, payload.code, detail);
                }
              }
            } catch { /* Preserve the stable status-only error when the response is not JSON. */ }
            return denied(id, "FOREMAN_OPERATION_FAILED", `业务操作失败（HTTP ${response.status}）${detail ? `：${detail}` : ""}`);
          }
          const result = reported(op, await response.json(), operations);
          if (op === "business.units" && typeof args.unitId === "string" && scope.configurationTargetIds?.has(args.unitId) && Array.isArray(result)) {
            const readiness = result.find((unit) => unit?.id === args.unitId)?.operatorReadiness;
            if (object(readiness)) await scope.onConfigurationChecked?.(args.unitId, readiness);
          }
          return { id, ok: true, result, error: null };
        };
        if (read) return apply(services);
        const reply = await mutate(command, apply);
        if (reply.ok) operationCount++;
        return reply;
    };
    const server = new CtlServer(root, {
      async handle(command) {
        const startedAt = scope.traceNow?.();
        let effect: string | undefined;
        const reply = await execute(command, value => { effect = value; });
        if (reply.ok && effect === "written" && object(reply.result)) {
          const binding = reply.result.operatorBinding;
          if (object(binding) && binding.reason) effect = "blocked";
          else if (["queued", "needs_human", "pending_review", "waiting_resources"].includes(String(reply.result.status ?? reply.result.state))) effect = "pending";
        }
        if (command.op !== "foreman.diagnostics.get") {
          await scope.onOperation?.({
            inboxId: scope.inboxId, ...foremanMailboxReceipt({ op: command.op, ok: reply.ok, code: reply.error?.code, effect }),
            startedAt, completedAt: scope.traceNow?.(),
            detail: foremanMailboxTraceDetail(command.op, command.args, reply.ok ? reply.result : reply.error, scope.traceRedact),
          });
        }
        return reply;
      },
    }, { responseMode: 0o644 });
    server.start();
    return {
      root,
      get operationCount() { return operationCount; },
      flush: () => server.pollOnce(),
      stop: () => { active = false; return stopped ??= server.stop(); },
      remove: () => rmSync(root, { recursive: true, force: true, maxRetries: 3 }),
    };
  } catch (error) {
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
    throw error;
  }
}
