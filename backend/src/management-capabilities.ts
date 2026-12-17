import { productionArguments } from "./production-arguments";
import { authorizationSchema, resolutionSchema } from "./resource-arguments";
type Scope = "platform" | "factory" | "system" | "project" | "unit" | "run" | "signal" | "authorization" | "turn" | "workspace" | "maintenance" | "experience";
type Effect = "read" | "write";
type Channel = "mailbox" | "machine-development" | "maintenance";

const authorization: Record<Scope, string[]> = {
  platform: ["activeForemanTurn", "platformPolicy"],
  factory: ["activeForemanTurn", "turnVisibleSystems"],
  system: ["activeForemanTurn", "businessSystemScope"],
  project: ["activeForemanTurn", "projectScope"],
  unit: ["activeForemanTurn", "businessSystemScope", "targetUnit"],
  run: ["activeForemanTurn", "businessSystemScope", "runScope"],
  signal: ["activeForemanTurn", "currentSignalScope"],
  authorization: ["activeForemanTurn", "projectScope", "currentBrowserAuthorization"],
  turn: ["activeForemanTurn"],
  workspace: ["activeForemanTurn", "projectScope", "turnWorkspace"],
  maintenance: ["registeredMaintenanceService", "registeredResourceOrRelease"],
  experience: ["activeForemanTurn", "currentWorkScope"],
};

type Capability = {
  op: string;
  effect: Effect;
  scope: Scope;
  authorization: string[];
  parameters: { required: string[]; optional: string[] };
  parameterSchema?: { type: "object"; properties: Record<string, Record<string, unknown>>; required: string[]; oneOf?: Record<string, unknown>[] };
  examples?: Array<Record<string, unknown>>;
  description?: string;
  readBack: string[];
  execution: { channel: Channel; identities: ("foreman" | "local-maintainer")[] };
};

function capability(op: string, effect: Effect, scope: Scope, required = "", optional = "", readBack = "",
  channel: Channel = "mailbox", identities: Capability["execution"]["identities"] = ["foreman"]): Capability {
  const fields = (value: string) => value ? value.split(" ") : [];
  return { op, effect, scope, authorization: authorization[scope], parameters: { required: fields(required), optional: fields(optional) },
    readBack: ["result", ...fields(readBack)], execution: { channel, identities } };
}

const machine = (op: string, effect: Effect, required = "systemId machineId", optional = "", readBack = "") =>
  capability(op, effect, "system", required, optional, readBack, "machine-development");

const maintenance = (op: string, effect: Effect, required = "", readBack = "", mailbox = true) =>
  capability(op, effect, "maintenance", required, mailbox && op === "maintenance.repair" ? "requestId" : "", readBack, "maintenance",
    mailbox ? ["foreman", "local-maintainer"] : ["local-maintainer"]);

function resolution(op: string, list: string): Capability {
  return {
    ...capability(op, "write", "signal", resolutionSchema.required.join(" "), "resourceId purpose", "business.run.show " + list),
    description: "仅限当前资源申请。name 取自原信号。secret、machine、browser_account 必须传资源目录返回的 resourceId。request_human 仅用于人工提供密钥。缺少已登录账号时用 browser.authorization.start。",
    parameterSchema: resolutionSchema,
    examples: [{ signalId: "signal-1", name: "SITE_LOGIN", kind: "browser_account", resourceId: "site-account" }],
  };
}

const entries: Capability[] = [
  capability("management.capabilities", "read", "turn", "", "prefix"),
  capability("management.help", "read", "turn", "op"),
  {
    ...capability("operator.signal", "write", "turn", "kind summary", "input options detail allow_custom signalId requestId"),
    description: "提交 kind=question 和 summary。需要用户选择时提供 options[{value,label}]，自由回答可加 allow_custom=true。仅在需要用户本地项目时使用 input=project_upload，说明用途，省略选项和 signalId。暂停后用户回答或上传会续接原会话。",
  },
  {
    ...capability("business.question.answer", "write", "turn", "signalId value"),
    description: "仅依据已确认的决定回答本轮工位普通问题。需要用户选择时用 operator.signal 转交原 signalId、选项和自定义规则。",
  },
  capability("foreman.diagnostics.get", "read", "turn"),
  capability("foreman.experience.list", "read", "experience", "", "key"),
  capability("foreman.experience.save", "write", "experience", "key appliesWhen guidance", "", "foreman.experience.list"),
  capability("research.fetch", "read", "turn", "url", "method headers body maxBytes outputPath"),
  capability("research.search", "read", "turn", "query", "maxResults"),
  {
    ...capability("research.browser.open", "read", "turn", "url", "accountId"),
    description: "url 必须是公开 HTTPS 地址或单个 Markdown 链接。accountId 可省略，省略时使用无登录的匿名研究浏览器 profile。需要复用已登录账号时，先读取 factory.resources 返回的 browser_account，再传入其 resourceId。",
  },
  capability("research.browser.observe", "read", "turn", "sessionId"),
  capability("research.browser.step", "read", "turn", "sessionId action"),
  capability("research.browser.close", "read", "turn", "", "sessionId"),
  capability("factory.resources", "read", "factory", "", "after q"),
  capability("external.resources", "read", "factory", "", "after q"),
  capability("factory.links", "read", "factory"),
  capability("factory.link.connect", "write", "factory", "sourceSystemId targetSystemId", "", "factory.links"),
  capability("factory.link.disconnect", "write", "factory", "sourceSystemId targetSystemId", "", "factory.links"),
  capability("business.system.update", "write", "system", "systemId", "status hidden", "factory.links"),
  capability("business.units", "read", "system", "systemId", "unitId"),
  capability("business.architecture", "read", "system", "systemId", "", "business.units business.artifacts business.materials business.conversions"),
  capability("business.bind", "write", "unit", "systemId unitId harness", "profileId model", "business.units"),
  capability("business.credential.delegate", "write", "unit", "systemId unitId profileId", "", "business.units business.run.show"),
  capability("business.credential.revoke", "write", "unit", "systemId unitId profileId"),
  {
    ...capability("business.operator.ensure", "write", "project", "systemId stageKey name", "requestSystemReview", "business.units business.architecture"),
    description: "当前项目执行轮复用或预留普通生产工位，返回 primaryOperatorId。提交架构后使用 business.script.update 或 business.bind 配置。阶段键跨项目冲突时可显式指定 requestSystemReview=true，请本业务系统厂长独立审核。",
    parameterSchema: { type: "object", required: Object.keys(productionArguments["business.operator.ensure"]), properties: {
      systemId: { type: "string" }, stageKey: { type: "string" }, name: { type: "string" }, requestSystemReview: { type: "boolean" },
    } },
    examples: [productionArguments["business.operator.ensure"]],
  },
  capability("business.operator.create", "write", "system", "systemId name", "requirements harness model", "business.units"),
  {
    ...capability("business.unit.declare", "write", "system", "systemId unitId stageKey name purpose primaryOperatorId primaryMachineId inputs outputs retryBoundary archivePolicy automation", "complexityHint boundaryReasons metadata", "business.units business.architecture business.architecture.validate"),
    description: "按物料和产物的价值边界声明一个生产单元。具有归档、阶段、复用、分叉、独立重试或实现替换价值的生成物必须形成边界；当前可由 AI Operator 先跑通，但输入输出契约必须允许 script/program 替换。stageKey 是幂等键。",
    parameterSchema: { type: "object", required: ["systemId", "unitId", "stageKey", "name", "purpose", "primaryOperatorId", "primaryMachineId", "inputs", "outputs", "retryBoundary", "archivePolicy", "automation"], properties: { systemId: { type: "string" }, unitId: { type: "string" }, stageKey: { type: "string" }, name: { type: "string" }, purpose: { type: "string" }, primaryOperatorId: { type: "string" }, primaryMachineId: { type: "string" }, inputs: { type: "array", items: { type: "object" } }, outputs: { type: "array", items: { type: "object" } }, retryBoundary: { type: "string", enum: ["unit"] }, archivePolicy: { type: "string", enum: ["retain", "supersede"] }, automation: { type: "object", required: ["preferredMode", "replacementMode", "replaceable", "deterministicInput"], properties: { preferredMode: { type: "string", enum: ["agent", "script", "program", "hybrid"] }, replacementMode: { type: "string", enum: ["script", "program"] }, replaceable: { type: "boolean", enum: [true] }, deterministicInput: { type: "boolean" } } } } },
    examples: [{ systemId: "system", unitId: "unit:collect", stageKey: "collect", name: "采集", purpose: "形成可归档采集物料", primaryOperatorId: "operator:collect", primaryMachineId: "machine:collect", inputs: [], outputs: [{ portId: "captured", artifactKind: "captured.material", phaseKey: "captured", schema: { type: "object" }, acceptance: { required: true } }], retryBoundary: "unit", archivePolicy: "retain", automation: { preferredMode: "script", replacementMode: "script", replaceable: true, deterministicInput: true } }],
  },
  {
    ...capability("business.architecture.validate", "read", "system", "systemId", "architecture", "business.units business.architecture"),
    description: "校验生产单元、端口、转换 DAG 和 AI 可替换实现契约。核对预检返回的手填字段 parameters 与物料 materialInputs。systemInputs 每个手填值声明独立标量端口（inputMode=manual），仅通过物料提供时声明 inputMode=material。拆分不足只返回 warning。数值条件写入 acceptance.criteria，例如 total >= 100。主观条件必须配置不同于主 Machine 的已发布质检 Machine（acceptance.reviewMachineId，可选 reviewTool），由它返回 passed 和非空 evidence。",
    parameterSchema: { type: "object", required: ["systemId"], properties: { systemId: { type: "string" }, architecture: { type: "object", description: "mao.business-architecture/1；省略时校验系统当前架构" } } },
  },
  capability("business.script.get", "read", "unit", "systemId unitId"),
  capability("business.script.update", "write", "unit", "systemId unitId source", "", "business.script.get"),
  capability("business.operator.skill.list", "read", "system", "systemId", "unitId"),
  capability("business.operator.skill.read", "read", "unit", "systemId unitId versionId path"),
  capability("business.operator.skill.publish", "write", "unit", "systemId unitId versionId targetSystemId", "", "business.operator.skill.list"),
  capability("business.machine.publish", "write", "project", "systemId projectId sourceId name entrypoint", "usage access unitId tools usesPostgres", "business.units"),
  capability("business.machine.browser.publish", "write", "project", "systemId projectId accountId entryUrl name", "usage access recipe unitId", "business.units"),
  capability("business.machine.browser.rollback", "write", "project", "systemId projectId unitId", "", "business.units"),
  capability("business.artifact", "write", "project", "projectId kind ref summary", "recordType files phaseKey status version supersedes", "business.artifacts business.materials"),
  {
    ...capability("business.artifact.record", "write", "project", "projectId unitId kind ref summary", "recordType files phaseKey status version supersedes runId unitRunId attempt inputs outputs lineage producer metadata", "business.artifacts business.materials business.conversions"),
    description: "按 unitId 登记普通业务产物，ref 可以是 artifact://captured/1 等业务引用。实际交付需要 Machine 证明。",
    examples: [productionArguments["business.artifact.record"]],
    parameterSchema: { type: "object", required: Object.keys(productionArguments["business.artifact.record"]), properties: { projectId: { type: "string" }, kind: { type: "string" }, ref: { type: "string" }, summary: { type: "string" }, recordType: { type: "string", enum: ["artifact"] }, status: { type: "string", enum: ["staged", "produced", "validated", "archived", "superseded", "rejected"] }, unitId: { type: "string" }, runId: { type: "string" }, unitRunId: { type: "string" }, attempt: { type: "integer", minimum: 1 }, inputs: { type: "array", items: { type: "string" } }, outputs: { type: "array", items: { type: "string" } }, lineage: { type: "array", items: { type: "string" } } } },
  },
  {
    ...capability("business.material.register", "write", "project", "projectId kind ref summary", "files phaseKey status version supersedes unitId runId unitRunId attempt inputs outputs lineage producer metadata", "business.materials"),
    description: "登记项目材料，ref 可以是 material://source/1 等业务引用，禁止本机路径和秘密引用。",
    examples: [productionArguments["business.material.register"]],
    parameterSchema: { type: "object", required: Object.keys(productionArguments["business.material.register"]), properties: { projectId: { type: "string" }, kind: { type: "string" }, ref: { type: "string" }, summary: { type: "string" }, recordType: { type: "string", enum: ["material"] }, status: { type: "string", enum: ["staged", "produced", "validated", "archived", "superseded", "rejected"] }, unitId: { type: "string" }, runId: { type: "string" }, unitRunId: { type: "string" }, attempt: { type: "integer", minimum: 1 }, inputs: { type: "array", items: { type: "string" } }, outputs: { type: "array", items: { type: "string" } }, lineage: { type: "array", items: { type: "string" } } } },
  },
  capability("business.artifacts", "read", "system", "systemId"),
  capability("business.materials", "read", "system", "systemId"),
  capability("business.conversion", "write", "system", "systemId kind summary", "inputs outputs sourceUnitId sourcePortId targetUnitId targetPortId materialKind producer", "business.conversions business.graph"),
  {
    ...capability("business.conversion.register", "write", "system", "systemId sourceUnitId sourcePortId targetUnitId targetPortId materialKind", "expectedRevision", "business.conversions business.graph"),
    examples: [productionArguments["business.conversion.register"]],
    parameterSchema: { type: "object", required: Object.keys(productionArguments["business.conversion.register"]), properties: { systemId: { type: "string" }, sourceUnitId: { type: "string" }, sourcePortId: { type: "string" }, targetUnitId: { type: "string" }, targetPortId: { type: "string" }, materialKind: { type: "string" } } },
  },
  capability("business.conversions", "read", "system", "systemId"),
  {
    ...capability("business.graph", "write", "system", "systemId", "graph architecture expectedRevision", "business.units business.architecture"),
    description: "预检 valid=true 后一次提交互相依赖的单元、端口和转换，expectedRevision 填预检回执的 baseRevision。出现版本冲突时重新读取并合并。",
    parameterSchema: { type: "object", required: ["systemId"], properties: { systemId: { type: "string" }, expectedRevision: { type: "string", description: "读取或预检返回的 baseRevision，覆盖已有架构时必填" }, graph: { type: "object", description: "兼容图结构；建议改用 architecture" }, architecture: { type: "object", description: "mao.business-architecture/1" } } },
  },
  capability("business.graph.release.publish", "write", "system", "systemId releaseId", "expectedInputChanges"),
  capability("business.graph.release.rollback", "write", "system", "systemId releaseId"),
  capability("business.graph.release.shadow", "write", "system", "systemId releaseId"),
  capability("business.runs", "read", "system", "systemId"),
  {
    ...capability("business.run.parameters", "read", "system", "systemId"),
    description: "Read the published run form fields (parameters), types, constraints, choices and separate material inputs (materialInputs).",
  },
  {
    ...capability("business.run", "write", "system", "systemId", "inputs parameters mode verificationFor", "business.run.show business.artifacts"),
    description: "Use business.run.parameters to discover form fields. Pass form values in the parameters object and material references in the inputs string array. A fault verification needs debug mode and verificationFor with runId, unitRunId and attempt.",
    parameterSchema: { type: "object", required: ["systemId"], properties: { systemId: { type: "string" }, inputs: { type: "array", items: { type: "string" } }, parameters: { type: "object" }, mode: { type: "string", enum: ["start", "debug"] }, verificationFor: { type: "object" } } },
  },
  capability("business.run.show", "read", "run", "systemId runId", "unitRunId"),
  capability("business.run.retry", "write", "run", "systemId runId unitRunId attempt", "", "business.run.show"),
  {
    ...capability("business.run.rebuild", "write", "run", "systemId runId unitRunId attempt", "", "business.run.show business.architecture"),
    description: "仅限原故障或资源申请轮次。主 Machine 绑定已更换时，用原输入在新业务图上重建。相同尝试只关联一个新运行。若平台拒绝重放，禁止另起运行绕过检查。",
    parameterSchema: { type: "object", required: ["systemId", "runId", "unitRunId", "attempt"], properties: {
      systemId: { type: "string" }, runId: { type: "string" }, unitRunId: { type: "string" }, attempt: { type: "integer", minimum: 1 },
    } },
    examples: [{ systemId: "factory", runId: "original-run", unitRunId: "original-unit-run", attempt: 1 }],
  },
  capability("business.run.wait_external", "write", "run", "systemId runId unitRunId attempt dependency wakeAt wakeOnEvidenceChange", "", "business.run.show"),
  capability("business.action.retry", "write", "run", "systemId runId unitRunId actionId", "", "business.run.show"),
  capability("business.improvements", "read", "system", "systemId"),
  capability("business.improvement.plan", "write", "system", "systemId improvementId decision",
    "targetRunId targetKind targetId patchSummary patchDigest capabilities configuration scope reason", "business.improvements business.runs"),
  capability("business.revisions", "read", "system", "systemId"),
  capability("business.revision.create", "write", "unit", "systemId targetKind targetId patchSummary", "patchDigest capabilities configuration activate", "business.revisions"),
  capability("business.controls", "read", "system", "systemId"),
  capability("business.control.request", "write", "unit", "systemId targetKind targetId kind", "revisionId scope reason", "business.controls"),
  capability("business.control.apply", "write", "system", "systemId controlId", "", "business.controls business.runs"),
  capability("business.permission.grant", "write", "signal", "systemId grant", "targetId signalId unitRunId reason scope patchSummary", "business.run.show"),
  capability("business.permission.respond", "write", "signal", "systemId runId unitRunId signalId decision reason nextStep", "", "business.run.show"),
  resolution("business.resource.resolve", "factory.resources"),
  capability("business.resource.bind", "write", "unit", "systemId unitId kind resourceId", "name", "factory.resources"),
  capability("business.resource.revoke", "write", "unit", "systemId unitId kind resourceId", "name", "factory.resources"),
  resolution("external.resource.resolve", "external.resources"),
  capability("external.resource.bind", "write", "unit", "systemId unitId kind resourceId", "name", "external.resources"),
  capability("external.resource.revoke", "write", "unit", "systemId unitId kind resourceId", "name", "external.resources"),
  capability("project.register", "write", "project", "", "repoUrl requirements workspaceDir name systemId"),
  capability("project.source.publish", "write", "workspace", "projectId workspaceDir", "sourceId expectedDigest"),
  capability("project.source.checkout", "write", "workspace", "projectId workspaceDir", "sourceId sourceDigest"),
  capability("project.resource.ready", "write", "project", "projectId requestId", "", "business.run.show"),
  capability("project.secret.request", "write", "project", "projectId name", "purpose scope", "factory.resources"),
  {
    ...capability("browser.authorization.start", "write", "authorization", authorizationSchema.required.join(" "),
      "accountName entry businessOrigin match codeSelector authorizeUrl tokenUrl clientId scope", "browser.authorization.step business.run.show"),
    authorization: ["activeForemanTurn", "projectScope", "currentSignalScope"],
    description: "仅在原资源申请轮次发卡，name 使用信号中的资源名。扫码、验证码等网页登录均用 mode=web 和官方 HTTPS entry，新账号还需 accountName。pkce 和 device 需要 clientId、authorizeUrl 和 tokenUrl。回执中的 cardId 是授权事项，登录后再验证业务结果。",
    parameterSchema: authorizationSchema,
    examples: [{ projectId: "project-1", signalId: "signal-1", name: "SITE_LOGIN", accountId: "site-account", accountName: "业务账号", mode: "web", entry: "https://example.com/login" }],
  },
  capability("browser.authorization.present", "write", "authorization", "projectId authorizationId actions", "", "browser.authorization.step"),
  capability("browser.authorization.step", "write", "authorization", "projectId authorizationId operation", "selector text resourceId", "browser.authorization.step"),
  capability("browser.authorization.verification", "write", "authorization", "projectId authorizationId origin pathPrefix selector", "", "browser.authorization.step"),
  capability("platform.settings.get", "read", "platform"),
  capability("platform.settings.preview", "read", "platform", "", "runtime sandbox acp autonomy prompt_locale"),
  capability("platform.settings.patch", "write", "platform", "", "runtime sandbox acp autonomy prompt_locale", "platform.settings.get"),
  capability("platform.harness.profiles", "read", "platform"),
  capability("platform.harness.preview", "read", "platform", "role runtime model",
    "profileId interfaceType baseUrl thinkingEffort context executionMode image network harness_access"),
  capability("platform.harness.configure", "write", "platform", "role runtime model",
    "profileId interfaceType baseUrl thinkingEffort context executionMode image network harness_access", "platform.harness.profiles business.units"),
  { ...capability("platform.credential.prompt", "write", "platform", "role runtime", "profileId model baseUrl purpose", "platform.harness.profiles"),
    description: "请用户选择已保存的凭据或输入新密钥。专用 Operator 配置必须传入 profileId，省略时直接写入共享配置。授权厂长凭据前，先让目标工位绑定模型、协议和服务地址相同的具名配置。" },
  capability("platform.constitution.propose", "write", "platform", "mrlSource", "summary"),
  capability("platform.constitution.draft.save", "write", "platform", "naturalText", "compiledMrl variables references"),
  {
    ...capability("machine.gateway.settings.get", "read", "factory"),
    description: "Read the shared listener and the effective port and path mappings for visible Web Machines. Use machine.dev.status for the approved scope of a single Machine.",
  },
  {
    ...capability("machine.gateway.settings.configure", "write", "platform", "sharedPort", "", "machine.gateway.settings.get"),
    description: "Set the shared listener used by path mappings from a factory-wide execution turn. Pass an integer port from 1 to 65535, or null to disable this listener.",
  },
  machine("machine.dev.list", "read", "systemId"),
  machine("machine.dev.status", "read"),
  machine("machine.dev.create", "write", "systemId name", "projectId", "machine.dev.status"),
  machine("machine.dev.invite", "write", "systemId machineId operatorId", "", "machine.dev.status"),
  machine("machine.dev.history", "read", "systemId machineId", "ref"),
  machine("machine.dev.diff", "read", "systemId machineId from to"),
  machine("machine.dev.checkout", "write", "systemId machineId workspaceDir", "ref branch"),
  machine("machine.dev.commit", "write", "systemId machineId workspaceDir expectedHead message", "branch", "machine.dev.history"),
  machine("machine.dev.branch", "write", "systemId machineId", "branch from", "machine.dev.history"),
  {
    ...machine("machine.dev.request", "write", "systemId machineId scope reason", "", "machine.dev.status"),
    description: "For port mapping, set scope.port to an integer from 1 to 65535. For path mapping, set scope.path to a nonreserved path such as /orders and enable onManagementPort, onSharedPort, or both. Port-only mappings may omit path and must set onManagementPort=false and onSharedPort=false. onManagementPort is required. If onSharedPort is omitted, paths use the shared listener when configured. Set access to machine or token and provide the publishers array. Preserve existing access, publishers and postgres unless changing those settings. Approve the returned pending request with machine.dev.decide and read back machine.gateway.settings.get.",
  },
  machine("machine.dev.decide", "write", "systemId machineId decision reason", "requestId codeRequestId", "machine.dev.status machine.gateway.settings.get"),
  machine("machine.dev.publish", "write", "systemId machineId commit", "", "machine.dev.status"),
  machine("machine.dev.rollback", "write", "systemId machineId releaseId", "", "machine.dev.status"),
  maintenance("maintenance.resources", "read"),
  maintenance("maintenance.jobs", "read"),
  maintenance("maintenance.repair", "write", "resource", "maintenance.jobs"),
  maintenance("maintenance.releases", "read"),
  maintenance("maintenance.release", "write", "revision expected", "maintenance.releases maintenance.jobs"),
  maintenance("maintenance.rollback", "write", "revision expected", "maintenance.releases maintenance.jobs"),
  maintenance("maintenance.source.begin", "write", "expected", "maintenance.source.read"),
  maintenance("maintenance.source.read", "read", "workspace path"),
  maintenance("maintenance.source.commit", "write", "workspace expected message files", "maintenance.releases maintenance.jobs"),
];

export const managementCapabilities = new Map(entries.map((entry) => [entry.op, entry]));

export function managementCapabilityDocument(query: { op?: string; prefix?: string }, available?: (entry: Capability) => boolean) {
  const items = entries.filter(({ op }) => (!query.op || query.op === op) && (!query.prefix || op.startsWith(query.prefix)))
    .map(entry => ({ ...entry, ...(available && { available: available(entry) }) }));
  return {
    schema: "mao.management-capabilities/1",
    reads: { web: "/api/web/management/capabilities", cli: "factory management discover|help", mailbox: ["management.capabilities", "management.help"] },
    result: { mailbox: "responses/<id>.json", fields: ["ok", "result", "error"] },
    items,
  };
}
