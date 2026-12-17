import { productionId } from "./production-arguments";

// Keep the catalog's conditional requirements and the mailbox preflight together.
const browserModes = { web: ["entry"], pkce: ["clientId", "authorizeUrl", "tokenUrl"], device: ["clientId", "authorizeUrl", "tokenUrl"] };
const resolutionKinds = { browser_account: ["resourceId"], machine: ["resourceId"], secret: ["resourceId"], request_human: [] };
const string = { type: "string", minLength: 1 };
const endpoint = { ...string, format: "uri", description: "官方 HTTPS 地址" };
function variants(field: string, cases: Record<string, string[]>) {
  return Object.entries(cases).map(([value, required]) => ({ properties: { [field]: { const: value } }, required }));
}

export const authorizationSchema = {
  type: "object" as const, required: ["projectId", "signalId", "name", "accountId", "mode"],
  properties: {
    projectId: string, signalId: string, name: { ...string, maxLength: 96, description: "本轮申请中的资源名" },
    accountId: { ...string, pattern: "^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$" },
    accountName: { ...string, maxLength: 120, description: "创建新账号时必填" },
    mode: { type: "string", enum: Object.keys(browserModes) }, entry: endpoint, businessOrigin: endpoint,
    match: { type: "object", required: ["origin", "pathPrefix", "selector"], properties: { origin: endpoint, pathPrefix: string, selector: string } },
    codeSelector: string, authorizeUrl: endpoint, tokenUrl: endpoint, clientId: string, scope: { type: "string" },
  },
  oneOf: variants("mode", browserModes),
};
export const resolutionSchema = {
  type: "object" as const, required: ["signalId", "name", "kind"],
  properties: {
    signalId: string, name: { ...string, description: "原申请中的绑定名，不能填业务显示名" },
    kind: { type: "string", enum: Object.keys(resolutionKinds) }, resourceId: string, purpose: { type: "string" },
  },
  oneOf: variants("kind", resolutionKinds),
};

export function resourceArgumentError(op: string, args: Record<string, unknown>) {
  const browser = op === "browser.authorization.start";
  if (!browser && op !== "business.resource.resolve" && op !== "external.resource.resolve") return;
  const schema = browser ? authorizationSchema : resolutionSchema;
  const discriminator = browser ? "mode" : "kind";
  const choice = args[discriminator];
  const branch = schema.oneOf.find(({ properties }) => properties[discriminator].const === choice);
  const fields = [...schema.required, ...(branch?.required ?? [])].filter(field => {
    const value = args[field];
    if (field === discriminator) return !branch;
    if (field === "accountId") return typeof value !== "string" || !new RegExp(authorizationSchema.properties.accountId.pattern).test(value);
    if (field === "name" && browser) return typeof value !== "string" || !value.trim() || value.length > 96;
    if (["projectId", "name", "signalId", "resourceId"].includes(field)) return !productionId(value);
    return typeof value !== "string" || !value.trim();
  });
  if (!fields.length) return;
  const message = browser
    ? "扫码和普通网页登录请使用 mode=web，提供 entry 和原申请的 name，新账号还需 accountName。pkce 与 device 需 clientId、authorizeUrl、tokenUrl。"
    : "使用原申请的 name 和 signalId。绑定已有资源须传 factory.resources 返回的 kind 与 resourceId。缺少网页登录账号请使用 browser.authorization.start，request_human 只申请密钥。";
  return { code: browser ? "BROWSER_AUTHORIZATION_INVALID" : "RESOURCE_REQUEST_INVALID", message,
    detail: { op, field: fields[0], fields, ...(branch ? {} : { allowed: Object.keys(browser ? browserModes : resolutionKinds) }),
      help: { op: "management.help", args: { op } } } };
}

// Only return known, static diagnostics. Remote messages can contain login URLs and OAuth parameters.
const resourceErrors = {
  RESOURCE_SIGNAL_UNAVAILABLE: ["signalId", "请在原资源申请所属的厂长轮次处理仍在等待的申请。普通消息和其他轮次无法代办。"],
  RESOURCE_NAME_INVALID: ["name", "请使用该信号申请的资源绑定名。"],
  RESOURCE_TARGET_UNAVAILABLE: ["unitId", "请检查工位的状态及本轮项目范围。"],
  RESOURCE_REQUEST_INVALID: ["kind", "请核对资源类型及对应的参数。"],
  RESOURCE_ACCOUNT_UNAVAILABLE: ["resourceId", "账号不可用。请查询 factory.resources，缺少已登录账号时使用 browser.authorization.start。"],
  RESOURCE_MACHINE_UNAVAILABLE: ["resourceId", "请查询 factory.resources 并核对 Machine 已发布且就绪。"],
  RESOURCE_SECRET_UNAVAILABLE: ["resourceId", "请查询 factory.resources 并核对密钥用途和绑定名。"],
  BROWSER_ACCOUNT_NAME_REQUIRED: ["accountName", "创建新的浏览器账号需要提供 accountName。"],
  BROWSER_AUTHORIZATION_ALREADY_REQUESTED: ["signalId", "本次申请已有浏览器授权卡。等待用户登录，单独处理所需的 Machine。"],
  BROWSER_ACCOUNT_INVALID: ["accountId", "请检查 accountId 和 accountName 的格式。"],
  BROWSER_AUTHORIZATION_INVALID: ["mode", "请核对授权类型、官方 HTTPS 地址和验证规则。扫码登录使用 mode=web 和 entry。"],
};

export function resourceResponseError(op: string, code: unknown) {
  if (op !== "browser.authorization.start" && !op.startsWith("business.resource.") && !op.startsWith("external.resource.")) return;
  if (typeof code !== "string" || !Object.hasOwn(resourceErrors, code)) return;
  const [field, message] = resourceErrors[code as keyof typeof resourceErrors];
  return { code, message, detail: { op, field, help: { op: "management.help", args: { op } } } };
}
