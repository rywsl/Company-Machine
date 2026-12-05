import { redactHumanActionText } from "./human-action-cards";

/** A visible box in CSS viewport pixels. */
export type CaptchaBox = { x: number; y: number; width: number; height: number };
/** The CSS viewport used by a scan, including the page scroll offset for clipped screenshots. */
export type CaptchaViewport = { width: number; height: number; scrollX: number; scrollY: number };

/** Recommended handling strategy. The agent makes the final decision. */
export type CaptchaRecommendation = "point-select" | "drag" | "handoff" | "open" | "";

/**
 * One visible challenge or verification gate. Geometry is in CSS viewport
 * pixels, matching `clickAt`/`drag` and the `coordinateSpace` returned with a
 * screenshot.
 */
export type CaptchaScan = {
  found: boolean;
  kind: string;
  label: string;
  instruction: string;
  hint: string;
  box: CaptchaBox | null;
  selector: string;
  itemBox: CaptchaBox | null;
  commitBox: CaptchaBox | null;
  viewport: CaptchaViewport;
  canvas: boolean;
  recommended: CaptchaRecommendation;
};

/** A known challenge signature matched against visible DOM selectors. */
export type CaptchaPattern = {
  kind: string;
  label: string;
  selectors: readonly string[];
};

/**
 * Selector-driven challenge signatures. Keep these specific: a plain carousel
 * `.slider` is not a challenge. Slider CAPTCHAs use vendor-specific names such
 * as `.slide-verify` or `.verify-slider`.
 */
export const CAPTCHA_PATTERNS: readonly CaptchaPattern[] = Object.freeze([
  {
    kind: "geetest",
    label: "极验验证",
    selectors: [
      ".geetest_holder", ".geetest_panel", ".geetest_widget", ".geetest_slider_button",
      "#gt_box", "[class*=\"geetest\"]", "iframe[src*=\"geetest\"]",
    ],
  },
  {
    kind: "managed-challenge",
    label: "托管验证",
    selectors: [
      "iframe[src*=\"/recaptcha/\"][src*=\"/bframe\"]",
      "iframe[title*=\"challenge\" i][src*=\"hcaptcha.com\"]",
      "iframe[src*=\"challenges.cloudflare.com\"]",
      "iframe[title*=\"CAPTCHA\" i]", "#challenge-stage",
    ],
  },
  {
    kind: "point-select",
    label: "点选验证码",
    selectors: [
      ".captcha-img", ".verify-img", ".yidun", ".nc-container",
      "[class*=\"click-captcha\"]", "canvas[class*=\"captcha\"]",
    ],
  },
  {
    kind: "image-code",
    label: "图形字符验证码",
    selectors: [
      "img[src*=\"captcha\"]", "img[id*=\"captcha\"]", "img[class*=\"captcha\"]",
    ],
  },
  {
    kind: "slider-generic",
    label: "滑块验证",
    selectors: [
      ".slide-verify", ".verify-slider", "[class*=\"slide-verify\"]", "[class*=\"verify-slider\"]",
    ],
  },
]);

/** Visible copy that opens the site's verification gate before the widget appears. */
export const CAPTCHA_GATE_TEXTS: readonly string[] = Object.freeze([
  "验证已过期", "重新进行验证", "重新验证", "停留在当前页",
]);

/** Visible buttons an agent may press to open or resume verification. */
export const CAPTCHA_OPEN_TEXTS: readonly string[] = Object.freeze([
  "重新验证", "重新进行验证", "停留在当前页", "去验证", "继续验证",
]);

/**
 * Suggest a strategy from the challenge kind and the visible instruction.
 * This is advisory only; the agent can always retry scan/look/actions.
 */
export function recommendCaptchaStrategy(kind: string, instruction = ""): CaptchaRecommendation {
  const text = String(instruction);
  if (/点击|依次|选择|选出|找出|click|select|choose/i.test(text)) return "point-select";
  if (/拖动|滑动|拼图|缺口|拖|drag|slide/i.test(text)) return "drag";
  if (kind === "verification-gate") return "open";
  if (kind === "geetest" || kind === "slider-generic") return "drag";
  if (kind === "point-select" || kind === "managed-challenge") return "point-select";
  return "handoff";
}

function box(value: unknown): CaptchaBox | null {
  if (!value || typeof value !== "object") return null;
  const candidate = value as Record<string, unknown>;
  const values = [candidate.x, candidate.y, candidate.width, candidate.height];
  if (!values.every((item) => typeof item === "number" && Number.isFinite(item))) return null;
  const width = Number(candidate.width);
  const height = Number(candidate.height);
  if (width < 0 || height < 0) return null;
  return { x: Number(candidate.x), y: Number(candidate.y), width, height };
}

function text(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  return (redactHumanActionText(value) ?? "").slice(0, max);
}

/** Normalize a page-provided scan before it leaves the browser boundary. */
export function sanitizeCaptchaScan(value: unknown): CaptchaScan | undefined {
  if (!value || typeof value !== "object") return undefined;
  const raw = value as Record<string, unknown>;
  const viewportRaw = raw.viewport && typeof raw.viewport === "object" ? raw.viewport as Record<string, unknown> : {};
  const number = (input: unknown, fallback = 0) =>
    typeof input === "number" && Number.isFinite(input) ? input : fallback;
  const kind = typeof raw.kind === "string" ? raw.kind.slice(0, 64) : "";
  const instruction = text(raw.instruction, 300);
  const recommendedRaw = typeof raw.recommended === "string" ? raw.recommended : "";
  const known = ["point-select", "drag", "handoff", "open"] as const;
  const recommended = (known as readonly string[]).includes(recommendedRaw)
    ? recommendedRaw as CaptchaRecommendation
    : recommendCaptchaStrategy(kind, instruction);
  return {
    found: raw.found === true,
    kind,
    label: typeof raw.label === "string" ? raw.label.slice(0, 64) : "",
    instruction,
    hint: text(raw.hint, 200),
    box: box(raw.box),
    selector: typeof raw.selector === "string" ? raw.selector.slice(0, 256) : "",
    itemBox: box(raw.itemBox),
    commitBox: box(raw.commitBox),
    viewport: {
      width: Math.max(0, number(viewportRaw.width)),
      height: Math.max(0, number(viewportRaw.height)),
      scrollX: number(viewportRaw.scrollX),
      scrollY: number(viewportRaw.scrollY),
    },
    canvas: raw.canvas === true,
    recommended,
  };
}

/** The image-to-CSS mapping returned with a CAPTCHA or viewport screenshot. */
export type CaptchaCoordinateSpace = {
  type: "viewport-css" | "captcha-region";
  usableForClickAt: true;
  origin: { x: number; y: number };
  viewportCss: { width: number; height: number; scrollY: number };
  imagePixels: { width: number; height: number };
  cssPerImagePixel: { x: number; y: number };
  note: string;
};

/**
 * Build the mapping the agent needs to turn a screenshot pixel into a
 * `clickAt` CSS viewport coordinate. `origin` applies to cropped CAPTCHA
 * images; it is zero for a full viewport screenshot.
 */
export function captchaCoordinateSpace(input: {
  type: "viewport-css" | "captcha-region";
  originX: number;
  originY: number;
  scrollY: number;
  cssWidth: number;
  cssHeight: number;
  imageWidth: number;
  imageHeight: number;
}): CaptchaCoordinateSpace {
  const imageWidth = Math.max(0, input.imageWidth);
  const imageHeight = Math.max(0, input.imageHeight);
  const cssWidth = Math.max(0, input.cssWidth);
  const cssHeight = Math.max(0, input.cssHeight);
  const x = imageWidth > 0 ? cssWidth / imageWidth : 0;
  const y = imageHeight > 0 ? cssHeight / imageHeight : 0;
  return {
    type: input.type,
    usableForClickAt: true,
    origin: { x: input.originX, y: input.originY },
    viewportCss: { width: cssWidth, height: cssHeight, scrollY: input.scrollY },
    imagePixels: { width: imageWidth, height: imageHeight },
    cssPerImagePixel: { x, y },
    note: input.type === "captcha-region"
      ? "clickAt uses CSS viewport coordinates: CSS = origin + imagePixel * cssPerImagePixel."
      : "clickAt uses CSS viewport coordinates: CSS = imagePixel * cssPerImagePixel.",
  };
}
