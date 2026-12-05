import type { ChromeSession } from "./chrome-session";
import { FactoryError } from "./legacy/errors";
import { redactHumanActionText } from "./human-action-cards";

export type BrowserCondition = { origin: string; pathPrefix?: string; selector?: string; text?: string; exactText?: boolean };
export type BrowserCheckedState = boolean | "mixed";
export type CardControl = { id: string; name: string; role?: "button" | "link" | "tab" | "checkbox" | "radio"; selector?: string; expectedChecked?: BrowserCheckedState };
export type BrowserAction =
  | { type: "navigate"; url: string }
  | { type: "snapshot" }
  | { type: "cardControl"; control: CardControl; activate?: boolean; documentId?: string }
  | { type: "click"; selector: string }
  | { type: "fill"; selector: string; text: string }
  | { type: "press"; key: string; selector?: string }
  | { type: "waitFor"; selector: string; text?: string; timeoutMs?: number }
  | { type: "read"; selector: string };

type ElementInfo = { tag: string; role?: string; label: string; selector?: string; checked?: BrowserCheckedState };
export type BrowserActionResult = { url: string; title: string; text?: string; elements?: ElementInfo[]; matches?: boolean; documentId?: string; checked?: BrowserCheckedState };
export type BrowserInput =
  | { type: "mouse"; action: "move" | "down" | "up" | "wheel"; normalized?: boolean; x: number; y: number; button?: "left" | "middle" | "right"; buttons?: number; deltaX?: number; deltaY?: number; modifiers?: number; clickCount?: number }
  | { type: "key"; action: "down" | "up"; key: string; code?: string; keyCode?: number; modifiers?: number }
  | { type: "text"; text: string };

type PageAction = Exclude<BrowserAction, { type: "navigate" }> | { type: "probe"; condition: BrowserCondition };
type PageResult = BrowserActionResult & { point?: { x: number; y: number }; failure?: string };

const invalidInput = () => new FactoryError("BROWSER_INPUT_INVALID", "浏览器输入格式无效");
const elementFailure = (message: string) => new FactoryError("BROWSER_ELEMENT_UNAVAILABLE", message);
const outsideScope = () => new FactoryError("BROWSER_ORIGIN_NOT_GRANTED", "当前页面不在此任务的站点授权范围内");
const humanVerification = () => new FactoryError("BROWSER_HUMAN_VERIFICATION_REQUIRED", "站点需要账号持有人在浏览器完成验证");

export function browserAddress(raw: unknown, allowLoopback = false): string {
  if (typeof raw !== "string" || raw.length > 8192 || /[\u0000-\u001f]/.test(raw)) throw invalidInput();
  if (raw === "about:blank") return raw;
  let url: URL;
  try { url = new URL(raw); }
  catch { throw invalidInput(); }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) throw invalidInput();
  if (!allowLoopback && /^(?:localhost\.?|.+\.localhost\.?|127\..*|0\..*|\[::\]|\[::1\]|\[::ffff:.*\])$/i.test(url.hostname)) throw outsideScope();
  return url.href;
}

export function checkOrigin(url: string, origins: readonly string[], allowBlank = false) {
  if (allowBlank && (!url || url === "about:blank")) return;
  let origin: string;
  try { origin = new URL(url).origin; }
  catch { throw outsideScope(); }
  if (!origins.includes(origin)) throw outsideScope();
}

const mouseEvents = { move: "mouseMoved", down: "mousePressed", up: "mouseReleased", wheel: "mouseWheel" };
const modifierFlags: Record<string, number> = { Alt: 1, Control: 2, Meta: 4, Shift: 8 };
const keyDefaults: Record<string, { code: string; keyCode: number }> = {
  Enter: { code: "Enter", keyCode: 13 }, Backspace: { code: "Backspace", keyCode: 8 },
  Tab: { code: "Tab", keyCode: 9 }, Escape: { code: "Escape", keyCode: 27 },
  Delete: { code: "Delete", keyCode: 46 }, Home: { code: "Home", keyCode: 36 },
  End: { code: "End", keyCode: 35 }, PageUp: { code: "PageUp", keyCode: 33 },
  PageDown: { code: "PageDown", keyCode: 34 }, ArrowLeft: { code: "ArrowLeft", keyCode: 37 },
  ArrowUp: { code: "ArrowUp", keyCode: 38 }, ArrowRight: { code: "ArrowRight", keyCode: 39 },
  ArrowDown: { code: "ArrowDown", keyCode: 40 }, " ": { code: "Space", keyCode: 32 },
};

function boundedNumber(value: unknown, minimum: number, maximum: number): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= minimum && value <= maximum;
}

async function keyInput(chrome: ChromeSession, sessionId: string, input: Extract<BrowserInput, { type: "key" }>) {
  if (!["down", "up"].includes(input.action) || typeof input.key !== "string" || !input.key || input.key.length > 64
    || (input.code !== undefined && (typeof input.code !== "string" || !/^[\w]*$/.test(input.code) || input.code.length > 64))
    || (input.keyCode !== undefined && !boundedNumber(input.keyCode, 0, 255))
    || (input.modifiers !== undefined && !boundedNumber(input.modifiers, 0, 15))) throw invalidInput();
  const mapped = keyDefaults[input.key];
  const modifiers = input.modifiers ?? 0;
  const keyCode = input.keyCode || mapped?.keyCode || (/^[a-z0-9]$/i.test(input.key) ? input.key.toUpperCase().charCodeAt(0) : undefined);
  const text = input.key === "Enter" ? "\r" : [...input.key].length === 1 ? input.key : undefined;
  const writesText = input.action === "down" && text !== undefined && (modifiers & 7) === 0;
  await chrome.send("Input.dispatchKeyEvent", {
    type: input.action === "up" ? "keyUp" : writesText ? "keyDown" : "rawKeyDown",
    key: input.key, code: input.code || mapped?.code, modifiers, windowsVirtualKeyCode: keyCode,
    ...(writesText ? { text, unmodifiedText: text } : {}),
  }, sessionId);
}

export async function browserInput(chrome: ChromeSession, sessionId: string, input: BrowserInput, scale = 1) {
  if (input.type === "key") return keyInput(chrome, sessionId, input);
  if (input.type === "text") {
    if (typeof input.text !== "string" || input.text.length > 16_384) throw invalidInput();
    await chrome.send("Input.insertText", { text: input.text }, sessionId);
    return;
  }
  if (input.type !== "mouse" || !Object.hasOwn(mouseEvents, input.action)
    || !boundedNumber(input.x, 0, 8192) || !boundedNumber(input.y, 0, 8192)
    || (input.button !== undefined && !["left", "middle", "right"].includes(input.button))
    || (input.buttons !== undefined && !boundedNumber(input.buttons, 0, 7))
    || (input.modifiers !== undefined && !boundedNumber(input.modifiers, 0, 15))
    || (input.clickCount !== undefined && !boundedNumber(input.clickCount, 0, 3))
    || (input.deltaX !== undefined && !boundedNumber(input.deltaX, -4096, 4096))
    || (input.deltaY !== undefined && !boundedNumber(input.deltaY, -4096, 4096))) throw invalidInput();
  const button = input.button ?? (input.action === "down" || input.action === "up" ? "left" : "none");
  await chrome.send("Input.dispatchMouseEvent", {
    type: mouseEvents[input.action], x: input.x * scale, y: input.y * scale, button, buttons: input.buttons,
    modifiers: input.modifiers, clickCount: input.clickCount ?? (button === "none" ? 0 : 1),
    ...(input.action === "wheel" ? { deltaX: (input.deltaX ?? 0) * scale, deltaY: (input.deltaY ?? 0) * scale } : {}),
  }, sessionId);
}

// This function is sent into a Chrome isolated world. Only typed operations and data enter it.
function inspectPage(action: PageAction, origins: readonly string[] | undefined): PageResult {
  const result = { url: location.href, title: document.title };
  if (location.href === "about:blank" && (action.type === "probe" || action.type === "waitFor")) return { ...result, matches: false };
  if (origins && !origins.includes(location.origin)) return { ...result, failure: "origin" };
  const visible = (element: Element) => {
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return rect.width > 0 && rect.height > 0 && style.visibility !== "hidden" && style.display !== "none";
  };
  const challenges = [
    'iframe[src*="/recaptcha/"][src*="/bframe"]',
    'iframe[title*="challenge" i][src*="hcaptcha.com"]',
    'iframe[src*="challenges.cloudflare.com"]',
    'iframe[title*="CAPTCHA" i]',
    '#challenge-stage',
  ];
  if (origins && action.type !== "probe" && Array.from(document.querySelectorAll(challenges.join(","))).some(visible)) {
    return { ...result, failure: "challenge" };
  }
  const textOf = (element: Element) => (element instanceof HTMLElement ? element.innerText : element.textContent) ?? "";
  const privateField = "input,textarea,select,[contenteditable]:not([contenteditable=false])";
  const publicText = (element: Element) => {
    const excluded = privateField + ",script,style,template";
    if (element.closest(excluded)) return "";
    if (!element.querySelector(excluded)) return textOf(element);
    const walker = document.createTreeWalker(element,NodeFilter.SHOW_TEXT);
    const parts: string[] = [];
    for (let child = walker.nextNode(); child; child = walker.nextNode()) {
      if (!child.parentElement?.closest(excluded)) parts.push(child.textContent ?? "");
    }
    return parts.join(" ");
  };
  const accessibleName = (element: Element) => {
    const references = element.getAttribute("aria-labelledby")?.trim().split(/\s+/) ?? [];
    const referredName = references.map(id => {
      const label = document.getElementById(id);
      return label && label !== element ? publicText(label) : "";
    }).join(" ").trim();
    const directName = element.getAttribute("aria-label")?.trim();
    if (referredName || directName) return referredName || directName || "";
    if (element instanceof HTMLInputElement) {
      const labels = Array.from(element.labels ?? [], label => publicText(label)).join(" ").trim();
      return labels || (element.type === "submit" ? element.value : "");
    }
    return publicText(element);
  };
  const roleOf = (element: Element) => {
    const explicit = element.getAttribute("role");
    if (element instanceof HTMLInputElement) {
      if (element.type === "checkbox" || element.type === "radio") return element.type;
      if (element.type === "submit") return "button";
      return "";
    }
    return explicit || (element.tagName === "BUTTON" ? "button" : element.matches("a[href]") ? "link" : "");
  };
  const checkedState = (element: Element, role: string): BrowserCheckedState | undefined => {
    if (role !== "checkbox" && role !== "radio") return;
    if (element instanceof HTMLInputElement) return role === "checkbox" && element.indeterminate ? "mixed" : element.checked;
    const aria = element.getAttribute("aria-checked");
    if (aria === "true" || aria === "false") return aria === "true";
    if (aria === "mixed" && role === "checkbox") return aria;
  };
  if (action.type === "snapshot") {
    const controls = document.querySelectorAll("a[href],button,input,select,textarea,[role=button],[role=link],[role=checkbox],[role=radio],h1,h2,h3,label");
    const elements = Array.from(controls).filter(visible).slice(0, 120).map(element => {
      const tag = element.tagName.toLowerCase();
      const name = element.getAttribute("name");
      const testId = element.getAttribute("data-testid");
      const candidate = element.id ? "#" + CSS.escape(element.id)
        : testId ? '[data-testid="' + CSS.escape(testId) + '"]'
          : name ? tag + '[name="' + CSS.escape(name) + '"]' : tag;
      const role = roleOf(element);
      const checked = checkedState(element,role);
      const nativeControl = element instanceof HTMLInputElement && ["checkbox","radio","submit"].includes(element.type);
      return {
        tag, role: nativeControl ? role : element.getAttribute("role")?.slice(0, 64),
        label: (accessibleName(element) || element.getAttribute("placeholder") || "").trim().slice(0, 240),
        ...(checked === undefined ? {} : {checked}),
        ...(candidate.length <= 256 && document.querySelectorAll(candidate).length === 1 ? { selector: candidate } : {}),
      };
    });
    return { ...result, elements };
  }
  const semantic = action.type === "cardControl" ? action.control : undefined;
  const selector = action.type === "probe" ? action.condition.selector : action.type === "cardControl"
    ? action.control.selector || "button,a[href],input[type=checkbox],input[type=radio],input[type=submit],[role=button],[role=tab],[role=link],[role=checkbox],[role=radio]" : action.selector;
  if (action.type === "probe" && action.condition.pathPrefix) {
    const prefix = action.condition.pathPrefix;
    if (location.pathname !== prefix && !location.pathname.startsWith(prefix.endsWith("/") ? prefix : prefix + "/")) return { ...result, matches: false };
  }
  if (!selector) {
    if (action.type === "probe") return { ...result, matches: action.condition.text === undefined };
    if (action.type === "press") return result;
    return { ...result, failure: "selector" };
  }
  let matches: Element[];
  try { matches = Array.from(document.querySelectorAll(selector)).filter(visible); }
  catch { return { ...result, failure: "selector" }; }
  let checked: BrowserCheckedState | undefined;
  if (semantic) {
    const normalize = (value: string) => value.trim().replace(/\s+/g, " ");
    matches = matches.filter(element => {
      if (element.closest("[contenteditable]:not([contenteditable=false]),[aria-disabled=true]") || element.matches(":disabled")) return false;
      if (!(element instanceof HTMLInputElement) && element.closest(privateField)) return false;
      const role = roleOf(element);
      if (!["button","link","tab","checkbox","radio"].includes(role) || semantic.role && semantic.role !== role) return false;
      if ((role === "checkbox" || role === "radio") && checkedState(element,role) === undefined) return false;
      return normalize(accessibleName(element)) === normalize(semantic.name);
    });
    if (matches.length === 1) checked = checkedState(matches[0],roleOf(matches[0]));
    if (action.type === "cardControl" && !action.activate) {
      return {...result,matches:matches.length===1,...(checked === undefined ? {} : {checked})};
    }
  }
  if (action.type === "probe" || action.type === "waitFor") {
    const text = action.type === "probe" ? action.condition.text : action.text;
    const exact = action.type === "probe" && action.condition.exactText;
    const normalize = (value: string) => value.trim().replace(/\s+/g, " ");
    return { ...result, matches: matches.some(element => text === undefined
      || (exact ? normalize(textOf(element)) === normalize(text) : textOf(element).trim().includes(text))) };
  }
  if (matches.length !== 1) return { ...result, failure: matches.length ? "ambiguous" : "missing" };
  const element = matches[0];
  if (action.type === "read") {
    if (element.matches("input,textarea,select,[contenteditable=true]")) return { ...result, failure: "private" };
    return { ...result, text: textOf(element).trim().slice(0, 8_000) };
  }
  element.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
  if (!(element instanceof HTMLElement) || element.matches(":disabled")) return { ...result, failure: "missing" };
  if (action.type === "fill") {
    const editable = element.matches("input:not([type=file]):not([type=hidden]):not([type=checkbox]):not([type=radio]):not([type=button]):not([type=submit]),textarea,[contenteditable=true]");
    if (!editable || element.matches("[readonly]")) return { ...result, failure: "editable" };
    element.focus();
    if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) element.select();
    return result;
  }
  if (action.type === "press") {
    element.focus();
    return result;
  }
  const rect = element.getBoundingClientRect();
  const left = Math.max(0, rect.left);
  const top = Math.max(0, rect.top);
  const x = (Math.min(innerWidth, rect.right) + left) / 2;
  const y = (Math.min(innerHeight, rect.bottom) + top) / 2;
  const topmost = document.elementFromPoint(x, y);
  if (!topmost || !element.contains(topmost)) return { ...result, failure: "covered" };
  if (action.type === "cardControl" && action.activate && (checked !== undefined || semantic?.expectedChecked !== undefined)) {
    if (semantic?.expectedChecked !== checkedState(element,roleOf(element))) return {...result,failure:"stale-control"};
    // Check state and activate the same element in one browser task, before page code can toggle it.
    HTMLElement.prototype.click.call(element);
    return result;
  }
  return { ...result, point: { x, y } };
}

function checkPageAction(action: PageAction) {
  if (!["probe", "snapshot", "click", "fill", "press", "waitFor", "read","cardControl"].includes(action.type)) throw invalidInput();
  const selector = action.type === "probe" ? action.condition.selector : "selector" in action ? action.selector : undefined;
  if (selector !== undefined && (typeof selector !== "string" || !selector || selector.length > 1024)) throw invalidInput();
  if (action.type === "fill" && (typeof action.text !== "string" || action.text.length > 16_384)) throw invalidInput();
  if (action.type === "press" && (typeof action.key !== "string" || !action.key || action.key.length > 64)) throw invalidInput();
}

export async function browserPageAction(chrome: ChromeSession, sessionId: string, action: PageAction, origins?: readonly string[], scale = 1): Promise<BrowserActionResult> {
  checkPageAction(action);
  const { frameTree } = await chrome.send<{ frameTree: { frame: { id: string; loaderId:string } } }>("Page.getFrameTree", {}, sessionId);
  if (action.type === "cardControl" && action.documentId && action.documentId !== frameTree.frame.loaderId) {
    throw elementFailure("登录页面已经改变，请重新观察");
  }
  const { executionContextId } = await chrome.send<{ executionContextId: number }>("Page.createIsolatedWorld", {
    frameId: frameTree.frame.id, worldName: "mao-browser",
  }, sessionId);
  const expression = `(${inspectPage.toString()})(${JSON.stringify(action)}, ${JSON.stringify(origins)})`;
  const evaluation = await chrome.send<{ result: { value?: PageResult }; exceptionDetails?: unknown }>(
    "Runtime.evaluate", { expression, contextId: executionContextId, returnByValue: true }, sessionId,
  );
  const response = evaluation.result.value;
  if (!response || evaluation.exceptionDetails) throw new FactoryError("BROWSER_ACTION_FAILED", "Chrome 无法读取当前网页");
  const { point, failure, ...result } = response;
  if (failure === "origin") throw outsideScope();
  if (failure === "challenge") throw humanVerification();
  if (failure === "stale-control") throw elementFailure("控件的选中状态已经改变，请重新观察");
  if (failure) throw elementFailure("网页元素不可操作");
  if ((action.type === "click" || action.type === "cardControl" && action.activate) && point) {
    await browserInput(chrome, sessionId, { type: "mouse", action: "down", ...point }, scale);
    await browserInput(chrome, sessionId, { type: "mouse", action: "up", ...point }, scale);
  }
  if (action.type === "fill") {
    await keyInput(chrome, sessionId, { type: "key", action: "down", key: "Backspace" });
    await keyInput(chrome, sessionId, { type: "key", action: "up", key: "Backspace" });
    if (action.text) await browserInput(chrome, sessionId, { type: "text", text: action.text });
  }
  if (action.type === "press") {
    const combination = action.key.split("+");
    const key = combination.pop() ?? "";
    if (!key || combination.some(modifier => !Object.hasOwn(modifierFlags, modifier))) throw invalidInput();
    const modifiers = combination.reduce((mask, modifier) => mask | modifierFlags[modifier], 0);
    await keyInput(chrome, sessionId, { type: "key", action: "down", key, modifiers });
    await keyInput(chrome, sessionId, { type: "key", action: "up", key, modifiers });
  }
  return {
    ...result,
    ...(action.type === "cardControl" && {documentId:frameTree.frame.loaderId}),
    title: redactHumanActionText(result.title.slice(0, 250)) ?? "",
    ...(result.text === undefined ? {} : { text: redactHumanActionText(result.text) }),
    ...(result.elements === undefined ? {} : { elements: result.elements.map(element => ({ ...element, label: redactHumanActionText(element.label) ?? "" })) }),
  };
}
