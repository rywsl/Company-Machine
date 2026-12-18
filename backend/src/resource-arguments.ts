import { getActivePlatformSettings, type PlatformLocale } from "./platform-settings";
import { renderPrompt, prompts } from "./prompt-library";
import { productionId } from "./production-arguments";

// Keep the catalog's conditional requirements and the mailbox preflight together.
const browserModes = { web: ["entry"], pkce: ["clientId", "authorizeUrl", "tokenUrl"], device: ["clientId", "authorizeUrl", "tokenUrl"] };
const resolutionKinds = { browser_account: ["resourceId"], machine: ["resourceId"], secret: ["resourceId"], request_human: [] };
const string = { type: "string", minLength: 1 };
function variants(field: string, cases: Record<string, string[]>) {
  return Object.entries(cases).map(([value, required]) => ({ properties: { [field]: { const: value } }, required }));
}

export function resourceSchemas(locale: PlatformLocale, library = prompts) {
  const renderPrompt = library.render.bind(library);
  const endpoint = { ...string, format: "uri", description: renderPrompt("management.browser.authorization.endpoint", locale) };
  const authorizationSchema = {
    type: "object" as const, required: ["projectId", "signalId", "name", "accountId", "mode"],
    properties: {
      projectId: string, signalId: string, name: { ...string, maxLength: 96, description: renderPrompt("management.browser.authorization.name", locale) },
      accountId: { ...string, pattern: "^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$" },
      accountName: { ...string, maxLength: 120, description: renderPrompt("management.browser.authorization.accountName", locale) },
      mode: { type: "string", enum: Object.keys(browserModes) }, entry: endpoint, businessOrigin: endpoint,
      match: { type: "object", required: ["origin", "pathPrefix", "selector"], properties: { origin: endpoint, pathPrefix: string, selector: string } },
      codeSelector: string, authorizeUrl: endpoint, tokenUrl: endpoint, clientId: string, scope: { type: "string" },
    },
    oneOf: variants("mode", browserModes),
  };
  const resolutionSchema = {
    type: "object" as const, required: ["signalId", "name", "kind"],
    properties: {
      signalId: string, name: { ...string, description: renderPrompt("management.resource.name", locale) },
      kind: { type: "string", enum: Object.keys(resolutionKinds) }, resourceId: string, purpose: { type: "string" },
    },
    oneOf: variants("kind", resolutionKinds),
  };
  return { authorizationSchema, resolutionSchema };
}
export const { authorizationSchema, resolutionSchema } = resourceSchemas("zh-CN");

export function resourceArgumentError(op: string, args: Record<string, unknown>, locale?: PlatformLocale) {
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
  const prompt = browser
    ? "management.browser.authorization.arguments"
    : "management.resource.arguments";
  return { code: browser ? "BROWSER_AUTHORIZATION_INVALID" : "RESOURCE_REQUEST_INVALID",
    message: renderPrompt(prompt, locale ?? getActivePlatformSettings().promptLocale),
    detail: { op, field: fields[0], fields, ...(branch ? {} : { allowed: Object.keys(browser ? browserModes : resolutionKinds) }),
      help: { op: "management.help", args: { op } } } };
}

// Only return known, static diagnostics. Remote messages can contain login URLs and OAuth parameters.
const resourceErrors = {
  RESOURCE_SIGNAL_UNAVAILABLE: ["signalId", "management.resource.signal-unavailable"],
  RESOURCE_NAME_INVALID: ["name", "management.resource.name-invalid"],
  RESOURCE_TARGET_UNAVAILABLE: ["unitId", "management.resource.target-unavailable"],
  RESOURCE_REQUEST_INVALID: ["kind", "management.resource.request-invalid"],
  RESOURCE_ACCOUNT_UNAVAILABLE: ["resourceId", "management.resource.account-unavailable"],
  RESOURCE_MACHINE_UNAVAILABLE: ["resourceId", "management.resource.machine-unavailable"],
  RESOURCE_SECRET_UNAVAILABLE: ["resourceId", "management.resource.secret-unavailable"],
  BROWSER_ACCOUNT_NAME_REQUIRED: ["accountName", "management.browser.authorization.account-name-required"],
  BROWSER_AUTHORIZATION_ALREADY_REQUESTED: ["signalId", "management.browser.authorization.already-requested"],
  BROWSER_ACCOUNT_INVALID: ["accountId", "management.browser.authorization.account-invalid"],
  BROWSER_AUTHORIZATION_INVALID: ["mode", "management.browser.authorization.invalid"],
};

export function resourceResponseError(op: string, code: unknown, locale?: PlatformLocale) {
  if (op !== "browser.authorization.start" && !op.startsWith("business.resource.") && !op.startsWith("external.resource.")) return;
  if (typeof code !== "string" || !Object.hasOwn(resourceErrors, code)) return;
  const [field, prompt] = resourceErrors[code as keyof typeof resourceErrors];
  return { code, message: renderPrompt(prompt, locale ?? getActivePlatformSettings().promptLocale), detail: { op, field, help: { op: "management.help", args: { op } } } };
}
