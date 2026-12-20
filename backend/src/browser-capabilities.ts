import type { BrowserAction, BrowserActionResult, ManagedBrowser } from "./managed-browser";
import { FactoryError } from "./legacy/errors";

// cspell:ignore webauthn

export const browserCapabilityOperations = new Set([
  "browser.capabilities", "browser.cdp.send", "browser.cdp.subscribe", "browser.script.evaluate",
  "browser.target.create", "browser.target.close", "browser.target.activate", "browser.target.list",
  "browser.file.stage", "browser.file.upload", "browser.file.download",
  "browser.clipboard.read", "browser.clipboard.write",
  "browser.permission.get", "browser.permission.grant", "browser.permission.reset",
]);

const invalid = (message = "浏览器能力参数无效") => new FactoryError("BROWSER_INPUT_INVALID", message);
const unavailable = (message = "当前浏览器尚未提供此能力") => new FactoryError("BROWSER_CAPABILITY_UNAVAILABLE", message);
const forbidden = (message = "当前浏览器命令超出页面授权范围") => new FactoryError("BROWSER_CDP_SCOPE_FORBIDDEN", message);
const object = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);

function boundedText(value: unknown, max: number): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= max && !/[\u0000-\u001f\u007f]/.test(value);
}

function jsonObject(value: unknown, maxBytes = 256 * 1024): Record<string, unknown> {
  if (!object(value)) throw invalid();
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  if (bytes.byteLength > maxBytes) throw invalid("浏览器能力参数过大");
  return value;
}

function action(value: BrowserAction): BrowserAction {
  return value;
}

function cdpAction(method: string, params: unknown, scope?: "target" | "browser"): BrowserAction {
  if (!/^[A-Za-z][A-Za-z0-9.]{1,127}$/.test(method)) throw invalid("CDP 方法名无效");
  return action({ type: "cdp", method, params: jsonObject(params ?? {}), ...(scope ? { scope } : {}) } as BrowserAction);
}

export function browserCdpMethodScope(method: string): "page" | "browser" | "unknown" {
  if (/^(?:Target|Browser|SystemInfo)\./.test(method)) return "browser";
  if (/^(?:Page|Runtime|DOM|DOMDebugger|Input|Network|Fetch|Storage|Emulation|Accessibility|Performance|Security|WebAuthn)\./.test(method)) return "page";
  return "unknown";
}

function checkCdpScope(method: string, params: unknown, origins: readonly string[] | undefined, allowBrowserScope: boolean) {
  const scope = browserCdpMethodScope(method);
  if (scope === "browser" && !allowBrowserScope) throw forbidden();
  if (scope === "unknown") throw forbidden("未知 CDP 方法需要明确的能力授权");
  if (method === "Page.navigate") {
    const url = object(params) && params.url;
    if (!boundedText(url, 8192)) throw invalid("导航地址无效");
    let origin: string;
    try { origin = new URL(url).origin; } catch { throw invalid("导航地址无效"); }
    if (!origins?.includes("*") && (!origins || !origins.includes(origin))) throw forbidden("导航地址不在已授权站点内");
  }
}

export function scriptAction(args: Record<string, unknown>): BrowserAction {
  if (!boundedText(args.expression, 256 * 1024)) throw invalid("脚本内容无效");
  const context = args.context === undefined ? "isolated" : args.context;
  if (context !== "isolated" && context !== "main") throw invalid("脚本上下文无效");
  if (args.frameId !== undefined && !boundedText(args.frameId, 256)) throw invalid("脚本 frame 无效");
  if (args.awaitPromise !== undefined && typeof args.awaitPromise !== "boolean") throw invalid();
  if (args.userGesture !== undefined && typeof args.userGesture !== "boolean") throw invalid();
  if (args.maxBytes !== undefined && (!Number.isSafeInteger(args.maxBytes) || Number(args.maxBytes) < 1024 || Number(args.maxBytes) > 4 * 1024 * 1024)) throw invalid();
  return action({ type: "script", expression: args.expression, context, ...(args.frameId !== undefined ? { frameId: args.frameId } : {}),
    ...(args.awaitPromise !== undefined ? { awaitPromise: args.awaitPromise } : {}), ...(args.userGesture !== undefined ? { userGesture: args.userGesture } : {}),
    ...(args.maxBytes !== undefined ? { maxBytes: args.maxBytes } : {}) } as BrowserAction);
}

function targetAction(op: string, args: Record<string, unknown>): BrowserAction {
  if (op === "browser.target.list") return cdpAction("Target.getTargets", {}, "target");
  const targetId = args.targetId;
  if (!boundedText(targetId, 256)) throw invalid("目标标识无效");
  if (op === "browser.target.close") return cdpAction("Target.closeTarget", { targetId }, "target");
  if (op === "browser.target.activate") return cdpAction("Target.activateTarget", { targetId }, "target");
  throw invalid("目标操作无效");
}

type BrowserScope = "browser" | "browser.session" | "machine.browser";
export const browserBatchLimits = { maxActions: 16, maxResultBytes: 768 * 1024, dispatchWindowMs: 30_000 } as const;
export const scopedBrowserActions = (scope: BrowserScope) =>
  [...browserCapabilityOperations, ...(scope === "browser" ? [] : ["browser.batch","browser.annotate"])].map(op => scope + op.slice("browser".length)).sort();
export const sessionBrowserActions = new Set(scopedBrowserActions("browser.session"));
export const machineBrowserActions = new Set(scopedBrowserActions("machine.browser"));

const requiredFields: Record<string, string[]> = {
  "browser.batch": ["actions"],
  "browser.annotate": ["annotation"],
  "browser.cdp.send": ["method"], "browser.script.evaluate": ["expression"],
  "browser.target.activate": ["targetId"], "browser.target.close": ["targetId"],
  "browser.clipboard.write": ["text"], "browser.permission.get": ["name"],
  "browser.file.upload": ["files or fileHandle"],
  "browser.file.stage": ["base64 or phase"],
};

export function browserCapabilities(browser: ManagedBrowser, scope: BrowserScope = "browser") {
  const actions = scopedBrowserActions(scope).filter(op => scope === "browser"
    || !(op.endsWith(".cdp.subscribe") && typeof browser.cdpSubscribe !== "function"
      || op.endsWith(".file.stage") && typeof browser.fileStage !== "function"
      || op.endsWith(".file.download") && typeof browser.fileDownload !== "function"));
  const required = Object.fromEntries(actions.map(op => {
    const key = "browser" + op.slice(scope.length);
    const target = scope === "browser.session" ? ["sessionId"]
      : scope === "machine.browser" ? key === "browser.capabilities" ? ["machineId"] : ["machineId", "requestId"] : [];
    return [op, [...target, ...(requiredFields[key] ?? [])]];
  }));
  const status = browser.status();
  return {
    version: "mao.browser.v2",
    chrome: status.version ?? null,
    state: status.state,
    actions, required,
    ...(scope !== "browser" && { batch: browserBatchLimits }),
    ...(scope === "machine.browser" && { context: "Use the same requestId and input as the paused machine.call." }),
    cdp: { send: true, subscribe: typeof (browser as unknown as { cdpSubscribe?: unknown }).cdpSubscribe === "function" },
    script: { isolatedWorld: true, mainWorld: true },
    input: { mouse: true, keyboard: true, touch: true, pointer: true, composition: true, clipboard: true, dragDrop: true },
    files: { stage: true, upload: true, download: true },
    permissions: { browser: true, media: true, geolocation: true, notifications: true, webauthn: true },
  };
}

export async function performBrowserCapability(
  browser: ManagedBrowser, accountId: string, tabId: string, token: string,
  op: string, args: Record<string, unknown>, options: { origins?: readonly string[]; allowBrowserScope?: boolean } = {},
): Promise<BrowserActionResult | Record<string, unknown>> {
  if (op === "browser.capabilities") return browserCapabilities(browser);
  if (op === "browser.cdp.subscribe") {
    const subscribe = (browser as unknown as { cdpSubscribe?: (...input: unknown[]) => unknown }).cdpSubscribe;
    if (typeof subscribe !== "function") throw unavailable("当前浏览器没有 CDP 事件订阅能力");
    return await subscribe.call(browser, accountId, tabId, token, jsonObject(args)) as BrowserActionResult | Record<string, unknown>;
  }
  if (op === "browser.cdp.send") {
    if (!boundedText(args.method, 128)) throw invalid("CDP 方法名无效");
    checkCdpScope(args.method, args.params ?? {}, options.origins, options.allowBrowserScope === true);
    return await browser.perform(accountId, tabId, token, cdpAction(args.method, args.params ?? {}));
  }
  if (op === "browser.script.evaluate") return await browser.perform(accountId, tabId, token, scriptAction(args));
  if (op.startsWith("browser.target.")) {
    if (op === "browser.target.create") {
      const params = jsonObject(args.params ?? {});
      return await browser.perform(accountId, tabId, token, cdpAction("Target.createTarget", params, "target"));
    }
    return await browser.perform(accountId, tabId, token, targetAction(op, args));
  }
  if (op === "browser.file.stage") {
    const stage = (browser as unknown as { fileStage?: (...input: unknown[]) => unknown }).fileStage;
    if (typeof stage !== "function") throw unavailable("当前浏览器没有文件暂存能力");
    return await stage.call(browser, accountId, tabId, token, jsonObject(args)) as BrowserActionResult | Record<string, unknown>;
  }
  if (op === "browser.file.upload") {
    const upload = (browser as unknown as { fileUpload?: (...input: unknown[]) => unknown }).fileUpload;
    if (typeof upload === "function") return await upload.call(browser, accountId, tabId, token, args) as BrowserActionResult | Record<string, unknown>;
    const files = args.files;
    if (!Array.isArray(files) || files.length < 1 || files.length > 100 || files.some(item => !boundedText(item, 4096))) throw invalid("上传文件列表无效");
    const params: Record<string, unknown> = { files };
    if (args.backendNodeId !== undefined) {
      if (!Number.isSafeInteger(args.backendNodeId) || Number(args.backendNodeId) < 1) throw invalid("上传节点无效");
      params.backendNodeId = args.backendNodeId;
    } else if (args.nodeId !== undefined) {
      if (!Number.isSafeInteger(args.nodeId) || Number(args.nodeId) < 1) throw invalid("上传节点无效");
      params.nodeId = args.nodeId;
    } else throw invalid("上传需要 backendNodeId 或 nodeId");
    if (args.filePaths !== undefined) params.files = args.filePaths;
    return await browser.perform(accountId, tabId, token, cdpAction("DOM.setFileInputFiles", params));
  }
  if (op === "browser.file.download") {
    const download = (browser as unknown as { fileDownload?: (...input: unknown[]) => unknown }).fileDownload;
    if (typeof download !== "function") throw unavailable("当前浏览器没有下载管理能力");
    return await download.call(browser, accountId, tabId, token, jsonObject(args)) as BrowserActionResult | Record<string, unknown>;
  }
  if (op === "browser.clipboard.read") return await browser.perform(accountId, tabId, token, scriptAction({ expression: "navigator.clipboard.readText()", context: "main", awaitPromise: true }));
  if (op === "browser.clipboard.write") {
    if (typeof args.text !== "string" || args.text.length > 1024 * 1024) throw invalid("剪贴板文本无效");
    return await browser.perform(accountId, tabId, token, scriptAction({ expression: `navigator.clipboard.writeText(${JSON.stringify(args.text)})`, context: "main", awaitPromise: true }));
  }
  if (op.startsWith("browser.permission.")) {
    if (op === "browser.permission.get") {
      if (!boundedText(args.name, 128)) throw invalid("权限名称无效");
      return await browser.perform(accountId, tabId, token, scriptAction({
        expression: `navigator.permissions.query({name:${JSON.stringify(args.name)}}).then(permission=>permission.state)`,
        context: "main", awaitPromise: true,
      }));
    }
    const method = op === "browser.permission.grant" ? "Browser.grantPermissions" : "Browser.resetPermissions";
    return await browser.perform(accountId, tabId, token, cdpAction(method, args.params ?? {}, "browser"));
  }
  throw invalid("未知的浏览器能力操作");
}

