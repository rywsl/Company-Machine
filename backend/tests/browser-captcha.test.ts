import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CAPTCHA_GATE_TEXTS, CAPTCHA_OPEN_TEXTS, CAPTCHA_PATTERNS, captchaCoordinateSpace,
  recommendCaptchaStrategy, sanitizeCaptchaScan,
} from "../src/browser-captcha";
import { AttemptBrowserVision, type VisualSource } from "../src/browser-vision";

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");

test("captcha patterns cover known vendors without matching ordinary carousel sliders", () => {
  const kinds = new Set(CAPTCHA_PATTERNS.map((pattern) => pattern.kind));
  for (const kind of ["geetest", "managed-challenge", "point-select", "image-code", "slider-generic"]) {
    expect(kinds.has(kind)).toBe(true);
  }
  const selectors = CAPTCHA_PATTERNS.flatMap((pattern) => [...pattern.selectors]);
  expect(selectors).not.toContain('[class*="slider"]');
  expect(selectors).toContain(".slide-verify");
  expect(CAPTCHA_GATE_TEXTS).toContain("验证已过期");
  expect(CAPTCHA_OPEN_TEXTS).toContain("重新验证");
});

test("recommended strategy follows the visible instruction", () => {
  expect(recommendCaptchaStrategy("geetest", "请依次点击图中的黄色物体")).toBe("point-select");
  expect(recommendCaptchaStrategy("geetest", "拖动滑块完成拼图")).toBe("drag");
  expect(recommendCaptchaStrategy("geetest", "")).toBe("drag");
  expect(recommendCaptchaStrategy("point-select", "")).toBe("point-select");
  expect(recommendCaptchaStrategy("verification-gate", "验证已过期")).toBe("open");
  expect(recommendCaptchaStrategy("unknown", "")).toBe("handoff");
});

test("captcha scan normalization keeps CSS geometry and redacts page copy", () => {
  const scan = sanitizeCaptchaScan({
    found: true,
    kind: "point-select",
    label: "点选验证码",
    instruction: "请点击目标 token=private-value",
    hint: "secret: hidden",
    box: { x: 10, y: 20, width: 300, height: 200 },
    selector: ".captcha-img",
    itemBox: { x: 12, y: 22, width: 280, height: 180 },
    commitBox: { x: 260, y: 220, width: 80, height: 36 },
    viewport: { width: 1280, height: 720, scrollX: 0, scrollY: 50 },
    canvas: true,
  });
  expect(scan).toMatchObject({
    found: true, kind: "point-select", recommended: "point-select",
    box: { x: 10, y: 20, width: 300, height: 200 },
    itemBox: { x: 12, y: 22, width: 280, height: 180 },
    commitBox: { x: 260, y: 220, width: 80, height: 36 },
    viewport: { width: 1280, height: 720, scrollX: 0, scrollY: 50 },
    canvas: true,
  });
  expect(scan?.instruction).not.toContain("private-value");
  expect(scan?.hint).not.toContain("hidden");
});

test("coordinate space maps image pixels to CSS viewport coordinates", () => {
  const full = captchaCoordinateSpace({
    type: "viewport-css", originX: 0, originY: 0, scrollY: 12,
    cssWidth: 1280, cssHeight: 720, imageWidth: 2560, imageHeight: 1440,
  });
  expect(full.cssPerImagePixel).toEqual({ x: 0.5, y: 0.5 });
  expect(full.origin).toEqual({ x: 0, y: 0 });
  expect(full.viewportCss).toEqual({ width: 1280, height: 720, scrollY: 12 });

  const region = captchaCoordinateSpace({
    type: "captcha-region", originX: 540, originY: 210, scrollY: 0,
    cssWidth: 300, cssHeight: 300, imageWidth: 600, imageHeight: 600,
  });
  expect(region.cssPerImagePixel).toEqual({ x: 0.5, y: 0.5 });
  expect(region.origin).toEqual({ x: 540, y: 210 });
  expect(region.type).toBe("captcha-region");
});

test("the vision layer keeps a cropped CAPTCHA screenshot and its coordinate space together", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-captcha-vision-"));
  const vision = new AttemptBrowserVision(root);
  const captcha = sanitizeCaptchaScan({
    found: true, kind: "point-select", label: "点选验证码", instruction: "请点击",
    box: { x: 10, y: 20, width: 300, height: 200 }, selector: ".captcha-img",
    itemBox: { x: 12, y: 22, width: 280, height: 180 }, commitBox: null,
    viewport: { width: 1280, height: 720, scrollX: 0, scrollY: 0 }, canvas: true,
  })!;
  const source: VisualSource = {
    check: async () => undefined,
    capture: async () => png,
    captureWithCaptcha: async () => ({
      bytes: png, cssWidth: 280, cssHeight: 180, originX: 12, originY: 22, scrollY: 0,
      region: "captcha", captcha,
    }),
    subscribe: async () => undefined,
    onAccessChange: () => () => undefined,
  };
  try {
    const shot = await vision.screenshot(source, undefined, undefined, { captcha: true, region: "captcha" });
    expect(shot.mediaType).toBe("image/png");
    expect(shot.path).toStartWith("responses/visual/");
    expect(shot.captcha).toMatchObject({ found: true, kind: "point-select" });
    expect(shot.coordinateSpace).toMatchObject({
      type: "captcha-region", origin: { x: 12, y: 22 },
      viewportCss: { width: 280, height: 180, scrollY: 0 },
      imagePixels: { width: 1, height: 1 },
    });
    expect(shot.coordinateSpace?.cssPerImagePixel).toEqual({ x: 280, y: 180 });
  } finally {
    vision.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("a full viewport screenshot reports CSS-per-image-pixel without an offset", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-captcha-full-vision-"));
  const vision = new AttemptBrowserVision(root);
  const source: VisualSource = {
    check: async () => undefined,
    capture: async () => png,
    captureWithCaptcha: async () => ({
      bytes: png, cssWidth: 1280, cssHeight: 720, originX: 0, originY: 0, scrollY: 40,
    }),
    subscribe: async () => undefined,
    onAccessChange: () => () => undefined,
  };
  try {
    const shot = await vision.screenshot(source, undefined, undefined, { captcha: true });
    expect(shot.coordinateSpace).toMatchObject({
      type: "viewport-css", origin: { x: 0, y: 0 },
      viewportCss: { width: 1280, height: 720, scrollY: 40 },
      imagePixels: { width: 1, height: 1 },
    });
    expect(shot.coordinateSpace?.cssPerImagePixel).toEqual({ x: 1280, y: 720 });
  } finally {
    vision.close();
    rmSync(root, { recursive: true, force: true });
  }
});
