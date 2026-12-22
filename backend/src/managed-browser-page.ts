import type { ChromeSession } from "./chrome-session";
import { FactoryError } from "./legacy/errors";
import { redactHumanActionText } from "./human-action-cards";
import {
  CAPTCHA_GATE_TEXTS, CAPTCHA_OPEN_TEXTS, CAPTCHA_PATTERNS, recommendCaptchaStrategy,
  sanitizeCaptchaScan, type CaptchaScan,
} from "./browser-captcha";

export type BrowserCondition = { origin: string; pathPrefix?: string; exactUrl?: string; selector?: string; text?: string; exactText?: boolean };
export type BrowserCheckedState = boolean | "mixed";
export type BrowserDocumentCheck = (frame: { url: string; urlFragment?: string; loaderId: string }) => Promise<void>;
export type CardControl = { id: string; name: string; role?: "button" | "link" | "tab" | "checkbox" | "radio"; selector?: string; expectedChecked?: BrowserCheckedState };
export type BrowserAction =
  | { type: "navigate"; url: string }
  | { type: "cdp"; method: string; params?: Record<string, unknown>; scope?: "target" | "browser"; timeoutMs?: number; maxBytes?: number }
  | { type: "script"; expression: string; context?: "isolated" | "main"; frameId?: string; awaitPromise?: boolean; userGesture?: boolean; timeoutMs?: number; maxBytes?: number }
  | { type: "snapshot"; geometry?: boolean; layout?: boolean }
  | { type: "cardControl"; control: CardControl; activate?: boolean; documentId?: string }
  | { type: "click"; selector: string }
  | { type: "fill"; selector: string; text: string }
  | { type: "press"; key: string; selector?: string }
  | { type: "waitFor"; selector: string; text?: string; timeoutMs?: number }
  | { type: "read"; selector: string }
  | { type: "captcha"; settleMs?: number; deep?: boolean }
  | { type: "captchaOpen" }
  | { type: "captchaCommit" }
  | { type: "captchaFill"; text: string; submit?: boolean }
  | { type: "clickAt"; x: number; y: number }
  | { type: "drag"; fromX: number; fromY: number; toX: number; toY: number };

type ElementInfo = { tag: string; role?: string; label: string; selector?: string; checked?: BrowserCheckedState;
  box?:number[]; icon?:true; annotations?:import("./ui-experience").UiAnnotation[] };
export type BrowserActionResult = {
  url: string; title: string; text?: string; elements?: ElementInfo[]; matches?: boolean; documentId?: string;
  layout?: number[];
  checked?: BrowserCheckedState; captcha?: CaptchaScan; viewport?: { width: number; height: number };
  clicked?: { x: number; y: number }; value?: unknown;
};
export type BrowserInput =
  | { type: "mouse"; action: "move" | "down" | "up" | "wheel"; normalized?: boolean; x: number; y: number; button?: "left" | "middle" | "right"; buttons?: number; deltaX?: number; deltaY?: number; modifiers?: number; clickCount?: number }
  | { type: "touch"; action: "start" | "move" | "end" | "cancel"; points: Array<{ x: number; y: number; id?: number; radiusX?: number; radiusY?: number; rotationAngle?: number; force?: number }>; modifiers?: number }
  | { type: "pointer"; action: "move" | "down" | "up" | "cancel"; x: number; y: number; pointerType?: "mouse" | "pen" | "touch"; pointerId?: number; button?: "left" | "middle" | "right"; buttons?: number; pressure?: number; tangentialPressure?: number; tiltX?: number; tiltY?: number; twist?: number; modifiers?: number; clickCount?: number }
  | { type: "key"; action: "down" | "up"; key: string; code?: string; keyCode?: number; modifiers?: number }
  | { type: "composition"; action: "start" | "update" | "end"; text: string; selectionStart?: number; selectionEnd?: number; replacementStart?: number; replacementEnd?: number }
  | { type: "text"; text: string };

export type BrowserScriptResult = { value?: unknown; exceptionDetails?: unknown; contextId?: number };

export type BrowserClipboardAction = { type: "read"; format?: "text" } | { type: "write"; format?: "text"; text: string };

export type BrowserCdpMethodScope = "page" | "navigation" | "target" | "browser" | "unknown";

/** Classifies raw CDP methods so the owning browser layer can apply target and origin checks. */
export function browserCdpMethodScope(method: string): BrowserCdpMethodScope {
  if (/^Page\.(?:navigate|reload|setDocumentContent)$/.test(method)) return "navigation";
  if (method.startsWith("Target.")) return "target";
  if (/^(?:Browser|SystemInfo|HeadlessExperimental)\./.test(method)) return "browser";
  if (/^(?:Accessibility|Animation|Audits|Autofill|Console|DOM|DOMDebugger|DOMSnapshot|Emulation|EventBreakpoints|Extensions|FedCm|Fetch|FileSystem|Input|Inspector|IO|LayerTree|Log|Media|Memory|Network|Overlay|PWA|Page|Performance|PerformanceTimeline|Preload|Security|ServiceWorker|Storage|SystemInfo|Tracing|WebAudio|WebAuthn)\./.test(method)) return "page";
  return "unknown";
}

type PageAction = Exclude<BrowserAction, { type: "navigate" }> | { type: "probe"; condition: BrowserCondition };
type PageResult = Omit<BrowserActionResult, "captcha"> & {
  captcha?: unknown; point?: { x: number; y: number }; editable?: boolean; target?: string; failure?: string;
};
type ScanResult = { found: boolean; kind: string; label: string; instruction: string; hint: string; box: unknown; selector: string; itemBox: unknown; commitBox: unknown; viewport: unknown; canvas: boolean };

const invalidInput = () => new FactoryError("BROWSER_INPUT_INVALID", "浏览器输入格式无效");
const elementFailure = (message: string) => new FactoryError("BROWSER_ELEMENT_UNAVAILABLE", message);
const outsideScope = () => new FactoryError("BROWSER_ORIGIN_NOT_GRANTED", "当前页面不在此任务的站点授权范围内");
const humanVerification = (captcha?: CaptchaScan) => new FactoryError(
  "BROWSER_HUMAN_VERIFICATION_REQUIRED",
  "站点需要账号持有人在浏览器完成验证",
  { preDispatch: true, ...(captcha ? { captcha } : {}) },
);
const sleep = (milliseconds: number) => new Promise<void>((resolve) => setTimeout(resolve, milliseconds));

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
  if (origins.includes("*")) return;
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

function validCoordinate(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 8192;
}

function validateTouch(input: Extract<BrowserInput, { type: "touch" }>) {
  if (!["start", "move", "end", "cancel"].includes(input.action) || !Array.isArray(input.points) || input.points.length > 16
    || (input.action === "start" || input.action === "move") && input.points.length < 1
    || input.points.some(point => !validCoordinate(point.x) || !validCoordinate(point.y)
      || (point.id !== undefined && (!Number.isInteger(point.id) || point.id < 0 || point.id > 32_767))
      || (point.radiusX !== undefined && (!Number.isFinite(point.radiusX) || point.radiusX < 0 || point.radiusX > 8192))
      || (point.radiusY !== undefined && (!Number.isFinite(point.radiusY) || point.radiusY < 0 || point.radiusY > 8192))
      || (point.rotationAngle !== undefined && (!Number.isFinite(point.rotationAngle) || point.rotationAngle < 0 || point.rotationAngle > 360))
      || (point.force !== undefined && (!Number.isFinite(point.force) || point.force < 0 || point.force > 1)))) throw invalidInput();
}

function validatePointer(input: Extract<BrowserInput, { type: "pointer" }>) {
  if (!["move", "down", "up", "cancel"].includes(input.action) || !validCoordinate(input.x) || !validCoordinate(input.y)
    || (input.pointerType !== undefined && !["mouse", "pen", "touch"].includes(input.pointerType))
    || (input.pointerId !== undefined && (!Number.isInteger(input.pointerId) || input.pointerId < 0 || input.pointerId > 32_767))
    || (input.pressure !== undefined && (!Number.isFinite(input.pressure) || input.pressure < 0 || input.pressure > 1))
    || (input.tangentialPressure !== undefined && (!Number.isFinite(input.tangentialPressure) || input.tangentialPressure < -1 || input.tangentialPressure > 1))
    || (input.tiltX !== undefined && (!Number.isFinite(input.tiltX) || input.tiltX < -90 || input.tiltX > 90))
    || (input.tiltY !== undefined && (!Number.isFinite(input.tiltY) || input.tiltY < -90 || input.tiltY > 90))
    || (input.twist !== undefined && (!Number.isFinite(input.twist) || input.twist < 0 || input.twist > 359))
    || (input.buttons !== undefined && (!Number.isInteger(input.buttons) || input.buttons < 0 || input.buttons > 7))
    || (input.modifiers !== undefined && (!Number.isInteger(input.modifiers) || input.modifiers < 0 || input.modifiers > 15))) throw invalidInput();
}

function validateComposition(input: Extract<BrowserInput, { type: "composition" }>) {
  if (!["start", "update", "end"].includes(input.action) || typeof input.text !== "string" || input.text.length > 16_384
    || (input.selectionStart !== undefined && (!Number.isInteger(input.selectionStart) || input.selectionStart < 0))
    || (input.selectionEnd !== undefined && (!Number.isInteger(input.selectionEnd) || input.selectionEnd < 0))
    || (input.replacementStart !== undefined && (!Number.isInteger(input.replacementStart) || input.replacementStart < 0))
    || (input.replacementEnd !== undefined && (!Number.isInteger(input.replacementEnd) || input.replacementEnd < 0))) throw invalidInput();
}

export async function browserInput(chrome: ChromeSession, sessionId: string, input: BrowserInput, scale = 1): Promise<unknown> {
  if (input.type === "key") return keyInput(chrome, sessionId, input);
  if (input.type === "text") {
    if (typeof input.text !== "string" || input.text.length > 16_384) throw invalidInput();
    await chrome.send("Input.insertText", { text: input.text }, sessionId);
    return;
  }
  if (input.type === "touch") {
    validateTouch(input);
    const type = input.action === "start" ? "touchStart" : input.action === "move" ? "touchMove" : input.action === "end" ? "touchEnd" : "touchCancel";
    await chrome.send("Input.dispatchTouchEvent", {
      type,
      touchPoints: input.action === "end" || input.action === "cancel" ? [] : input.points.map((point, index) => ({
        x: point.x * scale, y: point.y * scale, id: point.id ?? index,
        radiusX: point.radiusX, radiusY: point.radiusY, rotationAngle: point.rotationAngle, force: point.force,
      })),
      modifiers: input.modifiers ?? 0,
    }, sessionId);
    return;
  }
  if (input.type === "pointer") {
    validatePointer(input);
    const type = input.action === "move" ? "mouseMoved" : input.action === "down" ? "mousePressed" : input.action === "up" ? "mouseReleased" : "mouseMoved";
    await chrome.send("Input.dispatchMouseEvent", {
      type, x: input.x * scale, y: input.y * scale, pointerType: input.pointerType ?? "mouse",
      button: input.button ?? (input.action === "down" || input.action === "up" ? "left" : "none"),
      buttons: input.buttons, pressure: input.pressure, tangentialPressure: input.tangentialPressure,
      tiltX: input.tiltX, tiltY: input.tiltY, twist: input.twist, modifiers: input.modifiers,
      clickCount: input.clickCount ?? 0,
    }, sessionId);
    return;
  }
  if (input.type === "composition") {
    validateComposition(input);
    await chrome.send("Input.imeSetComposition", {
      text: input.text, selectionStart: input.selectionStart ?? input.text.length, selectionEnd: input.selectionEnd ?? input.text.length,
      replacementStart: input.replacementStart ?? -1, replacementEnd: input.replacementEnd ?? -1,
    }, sessionId);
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
async function scanCaptchaInPage(options: { patterns: { kind: string; label: string; selectors: string[] }[]; settleMs: number; gateTexts: string[]; deep?: boolean }) {
  const viewport = { width: innerWidth, height: innerHeight, scrollX: Math.round(scrollX), scrollY: Math.round(scrollY) };
  const settleMs = Number.isFinite(options.settleMs) ? Math.max(0, Math.min(2000, Number(options.settleMs))) : 0;
  const visible = (element: Element | null) => {
    if (element === null || element === undefined || !element.isConnected) return false;
    const rect = element.getBoundingClientRect();
    if (rect.width < 8 || rect.height < 8) return false;
    if (rect.bottom <= 0 || rect.top >= innerHeight || rect.right <= 0 || rect.left >= innerWidth) return false;
    let node: Element | null = element;
    while (node !== null && node.nodeType === 1) {
      const style = getComputedStyle(node);
      if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity || 1) < 0.05) return false;
      if (node.getAttribute("aria-hidden") === "true") return false;
      node = node.parentElement;
    }
    return true;
  };
  const boxOf = (element: Element) => {
    const rect = element.getBoundingClientRect();
    return {
      x: Math.round(rect.left * 10) / 10,
      y: Math.round(rect.top * 10) / 10,
      width: Math.round(rect.width * 10) / 10,
      height: Math.round(rect.height * 10) / 10,
    };
  };
  const areaOf = (element: Element) => {
    const rect = element.getBoundingClientRect();
    return rect.width * rect.height;
  };
  const readText = (deep = false) => {
    const scopes = [...document.querySelectorAll(
      ".geetest_panel, .geetest_holder, .geetest_widget, [role=\"dialog\"], [class*=\"captcha\"], [class*=\"verify\"]",
    )].filter((element) => visible(element));
    let value = scopes.map((element) => String(element.textContent ?? "")).join(" ");
    if (deep && value.trim() === "") value = String(document.body ? document.body.innerText : "");
    if (deep) for (const frame of [...document.querySelectorAll("iframe")].filter((element) => visible(element))) {
      try {
        const inner = frame.contentDocument?.body?.innerText;
        if (typeof inner === "string" && inner !== "") value = `${value} ${inner}`;
      } catch {
        // A cross-origin frame's text is unreadable.
      }
    }
    return value.replace(/\s+/g, " ").slice(0, 5000);
  };
  const instructionPattern = /请(?:点击|依次点击|选择|拖动)(?!此处重试)[^。！?\n]{0,90}[。！?]?/;
  let allText = readText(options.deep === true);
  for (let attempt = 0; attempt < Math.ceil(settleMs / 150) && !instructionPattern.test(allText); attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 150));
    allText = readText(options.deep === true);
  }
  const instruction = (instructionPattern.exec(allText) ?? [""])[0];
  const pick = (selectors: string[], minimumWidth = 80, minimumHeight = 80) => {
    for (const selector of selectors) {
      let nodes: Element[];
      try { nodes = [...document.querySelectorAll(selector)]; }
      catch { continue; }
      for (const node of nodes) {
        if (!visible(node)) continue;
        const rect = node.getBoundingClientRect();
        if (rect.width > minimumWidth && rect.height > minimumHeight) return { node, selector };
      }
    }
    return undefined;
  };
  const imageHit = pick([
    ".geetest_item_wrap", ".geetest_item_img", ".geetest_canvas_img", ".geetest_bg",
    ".geetest_window canvas", "canvas",
  ]);
  const commitHit = pick([".geetest_commit", ".geetest_commit_tip", ".geetest_panel_commit", ".geetest_commit_btn"], 8, 8);
  const describeNode = (element: Element | undefined) => (element === undefined
    ? ""
    : `${element.tagName.toLowerCase()}.${String(element.className).split(" ")[0]}`);
  const gateText = options.gateTexts.find((value) => value !== "" && allText.includes(value));
  if (gateText) {
    const dialog = [...document.querySelectorAll("[role=\"dialog\"], .modal, .popup, [class*=\"verify\"], [class*=\"captcha\"]")]
      .filter((element) => visible(element))
      .filter((element) => String((element as HTMLElement).innerText ?? "").includes(gateText))
      .sort((left, right) => areaOf(left) - areaOf(right))[0];
    if (dialog) {
      return {
        found: true,
        kind: "verification-gate",
        label: "验证提示",
        instruction: allText.slice(0, 300),
        hint: allText.slice(0, 200),
        box: boxOf(dialog),
        selector: dialog.getAttribute("role") === "dialog" ? "[role=\"dialog\"]" : describeNode(dialog),
        itemBox: imageHit === undefined ? null : boxOf(imageHit.node),
        commitBox: commitHit === undefined ? null : boxOf(commitHit.node),
        viewport,
        canvas: dialog.tagName === "CANVAS",
      };
    }
  }
  for (const pattern of options.patterns) {
    for (const selector of pattern.selectors) {
      let nodes: Element[];
      try { nodes = [...document.querySelectorAll(selector)]; }
      catch { continue; }
      const element = nodes.find((node) => visible(node));
      if (element === undefined) continue;
      return {
        found: true,
        kind: pattern.kind,
        label: pattern.label,
        instruction,
        hint: allText.slice(0, 200),
        box: boxOf(element),
        selector,
        itemBox: imageHit === undefined ? null : boxOf(imageHit.node),
        commitBox: commitHit === undefined ? null : boxOf(commitHit.node),
        viewport,
        canvas: element.tagName === "CANVAS",
      };
    }
  }
  if (instruction !== "") {
    const dialog = [...document.querySelectorAll(
      "[role=\"dialog\"], .modal, .popup, [class*=\"verify\"], [class*=\"captcha\"]",
    )].find((element) => visible(element));
    if (dialog) {
      return {
        found: true,
        kind: "captcha",
        label: "验证码",
        instruction,
        hint: allText.slice(0, 200),
        box: boxOf(dialog),
        selector: "[role=\"dialog\"]",
        itemBox: imageHit === undefined ? null : boxOf(imageHit.node),
        commitBox: commitHit === undefined ? null : boxOf(commitHit.node),
        viewport,
        canvas: dialog.tagName === "CANVAS",
      };
    }
  }
  return {
    found: false,
    kind: "",
    label: "",
    instruction,
    hint: allText.slice(0, 200),
    box: null,
    selector: "",
    itemBox: imageHit === undefined ? null : boxOf(imageHit.node),
    commitBox: commitHit === undefined ? null : boxOf(commitHit.node),
    viewport,
    canvas: false,
  };
}

// This function is sent into a Chrome isolated world. Only typed operations and data enter it.
async function inspectPage(
  action: PageAction,
  origins: readonly string[] | undefined,
  scanCaptcha: (options: { patterns: { kind: string; label: string; selectors: string[] }[]; settleMs: number; gateTexts: string[]; deep?: boolean }) => Promise<ScanResult>,
  patterns: { kind: string; label: string; selectors: string[] }[],
  settleMs: number,
  allowChallenge: boolean,
  gateTexts: string[],
  boundInput = false,
): Promise<PageResult> {
  const viewport = { width: innerWidth, height: innerHeight };
  const result: PageResult = { url: location.href, title: document.title, viewport };
  if (location.href === "about:blank" && (action.type === "probe" || action.type === "waitFor" || action.type === "captcha")) {
    return action.type === "captcha" ? { ...result, captcha: { found: false, kind: "", label: "", instruction: "", hint: "", box: null, selector: "", itemBox: null, commitBox: null, viewport: { width: innerWidth, height: innerHeight, scrollX: 0, scrollY: 0 }, canvas: false, recommended: "" } } : { ...result, matches: false };
  }
  if (origins && !origins.includes("*") && !origins.includes(location.origin)) return { ...result, failure: "origin" };
  const captcha = await scanCaptcha({ patterns, settleMs, gateTexts, deep: action.type === "captcha" && action.deep === true });
  if (action.type === "captcha") return { ...result, captcha: captcha as never };
  if (action.type==="probe"&&action.condition.exactUrl!==undefined
      &&(captcha.found||location.href!==action.condition.exactUrl)) return {...result,matches:false};
  if (captcha.found && action.type !== "probe" && !allowChallenge) {
    return { ...result, captcha: captcha as never, failure: "captcha" };
  }
  const visible = (element: Element) => {
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return rect.width > 0 && rect.height > 0 && style.visibility !== "hidden" && style.display !== "none";
  };
  const textOf = (element: Element) => (element instanceof HTMLElement ? element.innerText : element.textContent) ?? "";
  const privateField = "input,textarea,select,[contenteditable]:not([contenteditable=false])";
  const publicText = (element: Element) => {
    const excluded = privateField + ",script,style,template";
    if (element.closest(excluded)) return "";
    if (!element.querySelector(excluded)) return textOf(element);
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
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
      const checked = checkedState(element, role);
      const nativeControl = element instanceof HTMLInputElement && ["checkbox", "radio", "submit"].includes(element.type);
      let box:number[]|undefined,icon=false;
      if(action.geometry && window.visualViewport?.scale===1 && !element.closest(privateField) && !element.querySelector(privateField)) {
        const {left,top,right,bottom}=element.getBoundingClientRect();
        const hit=document.elementFromPoint((left+right)/2,(top+bottom)/2);
        if(left>=0&&top>=0&&right<=innerWidth&&bottom<=innerHeight&&right>left&&bottom>top&&hit&&element.contains(hit)){
          box=[Math.floor(left),Math.floor(top),Math.ceil(right),Math.ceil(bottom)];
          icon=(tag==="button"||role==="button") && right-left<=192 && bottom-top<=192
            && !textOf(element).trim() && !element.querySelector("video,canvas,iframe,object,embed")
            && [0.15,0.5,0.85].every(u=>[0.15,0.5,0.85].every(v=>
              element.contains(document.elementFromPoint(left+(right-left)*u,top+(bottom-top)*v))));
        }
      }
      return {
        ...(box && {box}),
        ...(icon && {icon:true as const}),
        tag, role: nativeControl ? role : element.getAttribute("role")?.slice(0, 64),
        label: (accessibleName(element) || element.getAttribute("placeholder") || "").trim().slice(0, 240),
        ...(checked === undefined ? {} : { checked }),
        ...(candidate.length <= 256 && document.querySelectorAll(candidate).length === 1 ? { selector: candidate } : {}),
      };
    });
    return { ...result, elements, ...(action.layout && {layout:[scrollX,scrollY,devicePixelRatio,window.visualViewport?.scale??1]}), ...(captcha.found ? { captcha: captcha as never } : {}) };
  }
  const semantic = action.type === "cardControl" ? action.control : undefined;
  const selector = action.type === "probe" ? action.condition.selector : action.type === "cardControl"
    ? action.control.selector || "button,a[href],input[type=checkbox],input[type=radio],input[type=submit],[role=button],[role=tab],[role=link],[role=checkbox],[role=radio]" : (action as { selector?: string }).selector;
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
  try {
    const nodes = document.querySelectorAll(selector);
    if (boundInput && nodes.length !== 1) return { ...result, failure: "ambiguous" };
    matches = Array.from(nodes).filter(visible);
  }
  catch { return { ...result, failure: "selector" }; }
  let checked: BrowserCheckedState | undefined;
  if (semantic) {
    const normalize = (value: string) => value.trim().replace(/\s+/g, " ");
    matches = matches.filter(element => {
      if (element.closest("[contenteditable]:not([contenteditable=false]),[aria-disabled=true]") || element.matches(":disabled")) return false;
      if (!(element instanceof HTMLInputElement) && element.closest(privateField)) return false;
      const role = roleOf(element);
      if (!["button", "link", "tab", "checkbox", "radio"].includes(role) || semantic.role && semantic.role !== role) return false;
      if ((role === "checkbox" || role === "radio") && checkedState(element, role) === undefined) return false;
      return normalize(accessibleName(element)) === normalize(semantic.name);
    });
    if (matches.length === 1) checked = checkedState(matches[0], roleOf(matches[0]));
    if (action.type === "cardControl" && !action.activate) {
      return { ...result, matches: matches.length === 1, ...(checked === undefined ? {} : { checked }) };
    }
  }
  if (action.type === "probe" || action.type === "waitFor") {
    const text = action.type === "probe" ? action.condition.text : action.text;
    const exact = action.type === "probe" && action.condition.exactText;
    if (action.type==="probe"&&action.condition.exactUrl!==undefined) {
      if (location.href!==action.condition.exactUrl||matches.length!==1||matches[0].closest(privateField)
        ||matches[0].querySelector(privateField)) return {...result,matches:false};
    }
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
  if (boundInput) {
    const { left, top, right, bottom } = element.getBoundingClientRect();
    const hit = document.elementFromPoint((left + right) / 2, (top + bottom) / 2);
    if (left < 0 || top < 0 || right > innerWidth || bottom > innerHeight || !hit || !element.contains(hit)
      || element.closest("[aria-disabled=true]")) return { ...result, failure: "covered" };
  } else element.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
  if (!(element instanceof HTMLElement) || element.matches(":disabled")) return { ...result, failure: "missing" };
  if (action.type === "fill") {
    const editable = element.matches("input:not([type=file]):not([type=hidden]):not([type=checkbox]):not([type=radio]):not([type=button]):not([type=submit]),textarea,[contenteditable=true]");
    if (!editable || element.matches("[readonly]")) return { ...result, failure: "editable" };
    element.focus();
    if (boundInput && document.activeElement !== element) return { ...result, failure: "focus" };
    if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) element.select();
    return result;
  }
  if (action.type === "press") {
    element.focus();
    if (boundInput && document.activeElement !== element) return { ...result, failure: "focus" };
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
    if (semantic?.expectedChecked !== checkedState(element, roleOf(element))) return { ...result, failure: "stale-control" };
    HTMLElement.prototype.click.call(element);
    return result;
  }
  return { ...result, point: { x, y } };
}

// This function is sent into a Chrome isolated world. Only typed operations and data enter it.
async function captchaTargetInPage(
  action: Extract<PageAction, { type: "captchaOpen" | "captchaCommit" | "captchaFill" }>,
  scanCaptcha: (options: { patterns: { kind: string; label: string; selectors: string[] }[]; settleMs: number; gateTexts: string[]; deep?: boolean }) => Promise<ScanResult>,
  patterns: { kind: string; label: string; selectors: string[] }[],
  settleMs: number,
  gateTexts: string[],
  openTexts: string[],
): Promise<PageResult> {
  const viewport = { width: innerWidth, height: innerHeight };
  const result: PageResult = { url: location.href, title: document.title, viewport };
  const captcha = await scanCaptcha({ patterns, settleMs, gateTexts, deep: true });
  const visible = (element: Element) => {
    if (!element.isConnected) return false;
    const rect = element.getBoundingClientRect();
    if (rect.width < 2 || rect.height < 2) return false;
    const style = getComputedStyle(element);
    return style.display !== "none" && style.visibility !== "hidden" && Number(style.opacity || 1) >= 0.05;
  };
  const center = (element: Element) => {
    const rect = element.getBoundingClientRect();
    return { x: (rect.left + rect.right) / 2, y: (rect.top + rect.bottom) / 2 };
  };
  const textOf = (element: Element) => (element instanceof HTMLElement ? element.innerText : element.textContent) ?? "";
  const normalize = (value: string) => value.replace(/\s+/g, " ").trim();
  const captionBox = (captcha.itemBox ?? captcha.box) as { x: number; y: number; width: number; height: number } | null;
  const insideCaptcha = (element: Element) => {
    if (element.closest("[class*=\"captcha\"],[class*=\"verify\"],[role=\"dialog\"],.modal,.popup")) return true;
    if (!captionBox) return false;
    const rect = element.getBoundingClientRect();
    return rect.left < captionBox.x + captionBox.width && rect.right > captionBox.x
      && rect.top < captionBox.y + captionBox.height && rect.bottom > captionBox.y;
  };
  if (action.type === "captchaOpen") {
    const candidates = [...document.querySelectorAll("button,a[href],[role=\"button\"],[role=\"link\"],input[type=submit],input[type=button]")]
      .filter(visible)
      .filter((element) => openTexts.some((text) => normalize(textOf(element)).includes(text)));
    const target = candidates[0];
    if (!target) return { ...result, captcha: captcha as never, failure: "missing" };
    return { ...result, captcha: captcha as never, point: center(target), target: normalize(textOf(target)).slice(0, 80) };
  }
  if (action.type === "captchaCommit") {
    let target = [...document.querySelectorAll(".geetest_commit,.geetest_commit_tip,.geetest_panel_commit,.geetest_commit_btn")].find(visible);
    if (!target) {
      target = [...document.querySelectorAll("button,[role=\"button\"],input[type=submit],input[type=button]")]
        .filter(visible)
        .find((element) => insideCaptcha(element) && /确认|确定|通过验证|提交验证|verify/i.test(normalize(textOf(element))));
    }
    if (!target) return { ...result, captcha: captcha as never, failure: "missing" };
    return { ...result, captcha: captcha as never, point: center(target), target: normalize(textOf(target)).slice(0, 80) };
  }
  const candidates = [...document.querySelectorAll("input:not([type=hidden]):not([type=button]):not([type=submit]):not([type=checkbox]):not([type=radio]),textarea,[contenteditable=\"true\"]")]
    .filter(visible)
    .filter((element) => !element.matches(":disabled,[readonly]"))
    .filter(insideCaptcha);
  const input = candidates[0];
  if (!input) return { ...result, captcha: captcha as never, failure: "missing" };
  (input as HTMLElement).focus();
  if (input instanceof HTMLInputElement || input instanceof HTMLTextAreaElement) input.select();
  return { ...result, captcha: captcha as never, editable: true };
}

function checkPageAction(action: PageAction) {
  if (!["probe", "snapshot", "click", "fill", "press", "waitFor", "read", "cardControl", "captcha", "cdp", "script",
    "captchaOpen", "captchaCommit", "captchaFill", "clickAt", "drag"].includes(action.type)) throw invalidInput();
  if (action.type === "cdp" && (typeof action.method !== "string" || !/^[A-Za-z][A-Za-z0-9_.-]{0,127}$/.test(action.method)
    || action.params !== undefined && (!action.params || typeof action.params !== "object" || Array.isArray(action.params))
    || action.timeoutMs !== undefined && (!Number.isInteger(action.timeoutMs) || action.timeoutMs < 100 || action.timeoutMs > 120_000))) throw invalidInput();
  if (action.type === "script" && (typeof action.expression !== "string" || !action.expression || action.expression.length > 256 * 1024
    || action.context !== undefined && !["isolated", "main"].includes(action.context)
    || action.frameId !== undefined && (typeof action.frameId !== "string" || !/^[\w-]{1,128}$/.test(action.frameId))
    || action.timeoutMs !== undefined && (!Number.isInteger(action.timeoutMs) || action.timeoutMs < 100 || action.timeoutMs > 120_000))) throw invalidInput();
  const selector = action.type === "probe" ? action.condition.selector : "selector" in action ? action.selector : undefined;
  if (selector !== undefined && (typeof selector !== "string" || !selector || selector.length > 1024)) throw invalidInput();
  if (action.type === "fill" && (typeof action.text !== "string" || action.text.length > 16_384)) throw invalidInput();
  if (action.type === "captchaFill" && (typeof action.text !== "string" || action.text.length > 1024
    || (action.submit !== undefined && typeof action.submit !== "boolean"))) throw invalidInput();
  if (action.type === "captcha" && action.settleMs !== undefined
    && (!Number.isFinite(action.settleMs) || action.settleMs < 0 || action.settleMs > 2000)) throw invalidInput();
  if (action.type === "captcha" && action.deep !== undefined && typeof action.deep !== "boolean") throw invalidInput();
  if (action.type === "clickAt" && (!boundedNumber(action.x, 0, 8192) || !boundedNumber(action.y, 0, 8192))) throw invalidInput();
  if (action.type === "drag" && ![action.fromX, action.fromY, action.toX, action.toY].every((value) => boundedNumber(value, 0, 8192))) throw invalidInput();
  if (action.type === "press" && (typeof action.key !== "string" || !action.key || action.key.length > 64)) throw invalidInput();
}

function caption(value: unknown): CaptchaScan | undefined {
  return sanitizeCaptchaScan(value && typeof value === "object"
    ? { ...(value as Record<string, unknown>), recommended: (value as Record<string, unknown>).recommended }
    : value);
}

async function clickPoint(chrome: ChromeSession, sessionId: string, point: { x: number; y: number }, scale: number) {
  await browserInput(chrome, sessionId, { type: "mouse", action: "move", ...point }, scale);
  await sleep(40);
  await browserInput(chrome, sessionId, { type: "mouse", action: "down", ...point }, scale);
  await sleep(40);
  await browserInput(chrome, sessionId, { type: "mouse", action: "up", ...point }, scale);
}

async function dragPath(chrome: ChromeSession, sessionId: string, action: Extract<PageAction, { type: "drag" }>, scale: number) {
  const duration = Math.max(300, Math.min(1800, Math.hypot(action.toX - action.fromX, action.toY - action.fromY) * 6));
  const steps = Math.max(8, Math.min(32, Math.round(Math.hypot(action.toX - action.fromX, action.toY - action.fromY) / 8)));
  await browserInput(chrome, sessionId, { type: "mouse", action: "move", x: action.fromX, y: action.fromY }, scale);
  await sleep(60);
  await browserInput(chrome, sessionId, { type: "mouse", action: "down", x: action.fromX, y: action.fromY }, scale);
  for (let index = 1; index <= steps; index += 1) {
    const raw = index / steps;
    const eased = raw < 0.85 ? 1 - (1 - raw) ** 1.6 : raw;
    await browserInput(chrome, sessionId, {
      type: "mouse", action: "move",
      x: action.fromX + (action.toX - action.fromX) * eased,
      y: action.fromY + (action.toY - action.fromY) * eased,
      button: "left", buttons: 1,
    }, scale);
    await sleep(Math.max(4, Math.round(duration / steps)));
  }
  await browserInput(chrome, sessionId, { type: "mouse", action: "up", x: action.toX, y: action.toY }, scale);
}

export async function browserPageAction(
  chrome: ChromeSession, sessionId: string, action: PageAction, origins?: readonly string[],
  scale = 1, allowChallenge = false, humanInspection = false, checkDocument?: BrowserDocumentCheck,
  beforeInput?: (phase: "prepare" | "dispatch") => void,
): Promise<BrowserActionResult> {
  checkPageAction(action);
  if (beforeInput && (!checkDocument || !["click", "fill", "press"].includes(action.type)
    || !("selector" in action) || !action.selector)) throw invalidInput();
  if (["clickAt", "drag", "captchaOpen", "captchaCommit", "captchaFill"].includes(action.type) && !allowChallenge) {
    throw new FactoryError("BROWSER_TAB_BUSY", "验证码操作需要验证码租约");
  }
  const { frameTree } = await chrome.send<{ frameTree: { frame: { id: string; loaderId: string; url: string; urlFragment?: string } } }>("Page.getFrameTree", {}, sessionId);
  if (checkDocument) await checkDocument(frameTree.frame);
  if (action.type === "cardControl" && action.documentId && action.documentId !== frameTree.frame.loaderId) {
    throw elementFailure("登录页面已经改变，请重新观察");
  }
  const { executionContextId } = await chrome.send<{ executionContextId: number }>("Page.createIsolatedWorld", {
    frameId: frameTree.frame.id, worldName: "mao-browser",
  }, sessionId);
  const evaluate = async (expression: string): Promise<PageResult> => {
    const evaluation = await chrome.send<{ result: { value?: PageResult }; exceptionDetails?: unknown }>(
      "Runtime.evaluate", { expression, contextId: executionContextId, returnByValue: true, awaitPromise: true }, sessionId,
    );
    if (!evaluation.result.value || evaluation.exceptionDetails) {
      throw new FactoryError("BROWSER_ACTION_FAILED", "Chrome 无法读取当前网页");
    }
    return evaluation.result.value;
  };
  if (action.type === "cdp") {
    const value = await chrome.send(action.method, action.params ?? {}, sessionId, undefined, action.timeoutMs);
    const encoded = JSON.stringify(value);
    if (encoded && new TextEncoder().encode(encoded).byteLength > (action.maxBytes ?? 512 * 1024)) throw new FactoryError("BROWSER_RESULT_TOO_LARGE", "浏览器命令结果过大");
    const location = await chrome.send<{ result?: { value?: unknown } }>("Runtime.evaluate", { expression: "location.href", returnByValue: true }, sessionId).catch(() => undefined);
    return { url: typeof location?.result?.value === "string" ? location.result.value : "about:blank", title: "", value };
  }
  if (action.type === "script") {
    const contextId = action.context === "isolated"
      ? (await chrome.send<{ executionContextId: number }>("Page.createIsolatedWorld", { frameId: action.frameId ?? frameTree.frame.id, worldName: "mao-browser-script" }, sessionId)).executionContextId
      : undefined;
    const result = await chrome.send<{ result?: { value?: unknown; unserializableValue?: string }; exceptionDetails?: unknown }>("Runtime.evaluate", {
      expression: action.expression, ...(contextId === undefined ? {} : { contextId }), awaitPromise: action.awaitPromise !== false,
      returnByValue: true, userGesture: action.userGesture === true,
    }, sessionId, undefined, action.timeoutMs);
    if (result.exceptionDetails) throw new FactoryError("BROWSER_SCRIPT_FAILED", "浏览器脚本执行失败");
    const value = result.result?.value;
    const encoded = JSON.stringify(value);
    if (encoded && new TextEncoder().encode(encoded).byteLength > (action.maxBytes ?? 512 * 1024)) throw new FactoryError("BROWSER_RESULT_TOO_LARGE", "浏览器脚本结果过大");
    return { url: "about:blank", title: "", value };
  }
  const scanExpression = (settleMs: number, deep = false) => `(${inspectPage.toString()})(`
    + `${JSON.stringify({ type: "captcha", deep })}, ${JSON.stringify(origins)}, (${scanCaptchaInPage.toString()}), ${JSON.stringify(CAPTCHA_PATTERNS)}, `
    + `${JSON.stringify(settleMs)}, true, ${JSON.stringify(CAPTCHA_GATE_TEXTS)})`;
  const finish = (response: PageResult, captcha: CaptchaScan | undefined) => {
    const { point, editable, target, failure, captcha: rawCaptcha, ...result } = response;
    void point; void editable; void target; void rawCaptcha;
    if (failure === "origin") throw outsideScope();
    if (failure === "captcha") throw humanVerification(captcha);
    if (failure === "stale-control") throw elementFailure("控件的选中状态已经改变，请重新观察");
    if (failure) throw elementFailure("网页元素不可操作");
    return {
      ...result,
      ...(captcha ? { captcha } : {}),
      title: redactHumanActionText(result.title.slice(0, 250)) ?? "",
      ...(result.text === undefined ? {} : { text: redactHumanActionText(result.text) }),
      ...(result.elements === undefined ? {} : { elements: result.elements.map(element => ({ ...element, label: redactHumanActionText(element.label) ?? "" })) }),
    };
  };

  if (action.type === "captcha") {
    const response = await evaluate(scanExpression(action.settleMs ?? 700, humanInspection));
    return finish(response, caption(response.captcha));
  }

  if (action.type === "clickAt" || action.type === "drag") {
    if (action.type === "clickAt") await clickPoint(chrome, sessionId, { x: action.x, y: action.y }, scale);
    else await dragPath(chrome, sessionId, action, scale);
    await sleep(80);
    const response = await evaluate(scanExpression(0));
    const result = finish(response, caption(response.captcha));
    return { ...result, ...(action.type === "clickAt" ? { clicked: { x: action.x, y: action.y } } : {}) };
  }

  if (action.type === "captchaOpen" || action.type === "captchaCommit" || action.type === "captchaFill") {
    const expression = `(${captchaTargetInPage.toString()})(${JSON.stringify(action)}, `
      + `(${scanCaptchaInPage.toString()}), ${JSON.stringify(CAPTCHA_PATTERNS)}, 0, ${JSON.stringify(CAPTCHA_GATE_TEXTS)}, ${JSON.stringify(CAPTCHA_OPEN_TEXTS)})`;
    const target = await evaluate(expression);
    const captcha = caption(target.captcha);
    if (target.failure) throw elementFailure("当前验证码没有可操作的目标");
    if (target.point) await clickPoint(chrome, sessionId, target.point, scale);
    if (target.editable) {
      await browserInput(chrome, sessionId, { type: "text", text: action.type === "captchaFill" ? action.text : "" });
      if (action.type === "captchaFill" && action.submit) {
        await keyInput(chrome, sessionId, { type: "key", action: "down", key: "Enter" });
        await keyInput(chrome, sessionId, { type: "key", action: "up", key: "Enter" });
      }
    }
    await sleep(80);
    const response = await evaluate(scanExpression(0));
    return finish({ ...response, ...(captcha ? { captcha } : {}) }, caption(response.captcha));
  }

  const expression = `(${inspectPage.toString()})(${JSON.stringify(action)}, `
    + `${JSON.stringify(origins)}, (${scanCaptchaInPage.toString()}), ${JSON.stringify(CAPTCHA_PATTERNS)}, 0, ${JSON.stringify(allowChallenge)}, ${JSON.stringify(CAPTCHA_GATE_TEXTS)}, ${!!beforeInput})`;
  beforeInput?.("prepare");
  const response = await evaluate(expression);
  if (checkDocument && response.url !== frameTree.frame.url + (frameTree.frame.urlFragment ?? "")) {
    await checkDocument({ url: response.url, loaderId: frameTree.frame.loaderId });
  }
  const captcha = response.captcha ? caption(response.captcha) : undefined;
  // Reject every failed lookup before Backspace, typing, or keyboard events.
  if (response.failure) return finish(response, captcha);
  const recheck = async () => {
    const { frameTree: latest } = await chrome.send<{ frameTree: typeof frameTree }>("Page.getFrameTree", {}, sessionId);
    if (latest.frame.loaderId !== frameTree.frame.loaderId || latest.frame.id !== frameTree.frame.id ||
        latest.frame.url + (latest.frame.urlFragment ?? "") !== response.url) {
      throw elementFailure("目标文档已变更");
    }
    await checkDocument!(latest.frame);
  };
  const checkFocus = async (selector: string) => {
    // Recheck after the asynchronous document lookup, before any destructive
    // key press, and again after Backspace handlers may have shifted focus.
    const focused = await evaluate(`(() => {
      const nodes = document.querySelectorAll(${JSON.stringify(selector)});
      const target = nodes[0];
      const rect = target?.getBoundingClientRect();
      const ready = nodes.length === 1 && document.activeElement === target &&
        !target.matches(":disabled,[readonly]") && !target.closest("[aria-disabled=true]") &&
        rect.width > 0 && rect.height > 0 && rect.left >= 0 && rect.top >= 0 &&
        rect.right <= innerWidth && rect.bottom <= innerHeight &&
        target.contains(document.elementFromPoint((rect.left + rect.right) / 2, (rect.top + rect.bottom) / 2));
      return {url:location.href,title:"",matches:ready};
    })()`);
    if (focused.matches !== true || focused.url !== response.url) throw elementFailure("目标焦点已变更");
  };
  if (beforeInput) await recheck();
  if ((action.type === "click" || action.type === "cardControl" && action.activate) && response.point) {
    if (beforeInput) {
      beforeInput("prepare");
      await browserInput(chrome, sessionId, { type: "mouse", action: "move", ...response.point }, scale);
      await sleep(40);
      // Hover may replace a control or raise an overlay. Re-run the bounded
      // lookup in the same isolated world and require the identical hit point.
      const hit = await evaluate(expression);
      if (hit.failure) return finish(hit, caption(hit.captcha));
      if (!hit.point || hit.point.x !== response.point.x || hit.point.y !== response.point.y)
        throw elementFailure("目标位置已变更");
      await recheck();
      beforeInput("dispatch");
      await browserInput(chrome, sessionId, { type: "mouse", action: "down", ...hit.point }, scale);
      // Always balance our acknowledged down, even if ownership changes.
      await browserInput(chrome, sessionId, { type: "mouse", action: "up", ...hit.point }, scale);
    } else await clickPoint(chrome, sessionId, response.point, scale);
  }
  if (action.type === "fill") {
    if (beforeInput) await checkFocus(action.selector);
    beforeInput?.("dispatch");
    await keyInput(chrome, sessionId, { type: "key", action: "down", key: "Backspace" });
    await keyInput(chrome, sessionId, { type: "key", action: "up", key: "Backspace" });
    if (action.text) {
      if (beforeInput) {
        await recheck();
        await checkFocus(action.selector);
      }
      beforeInput?.("dispatch");
      await browserInput(chrome, sessionId, { type: "text", text: action.text });
    }
  }
  if (action.type === "press") {
    const combination = action.key.split("+");
    const key = combination.pop() ?? "";
    if (!key || combination.some(modifier => !Object.hasOwn(modifierFlags, modifier))) throw invalidInput();
    const modifiers = combination.reduce((mask, modifier) => mask | modifierFlags[modifier], 0);
    if (beforeInput) await checkFocus(action.selector!);
    beforeInput?.("dispatch");
    await keyInput(chrome, sessionId, { type: "key", action: "down", key, modifiers });
    await keyInput(chrome, sessionId, { type: "key", action: "up", key, modifiers });
  }
  return {
    ...finish(response, captcha),
    ...(action.type === "cardControl" && { documentId: frameTree.frame.loaderId }),
  };
}
