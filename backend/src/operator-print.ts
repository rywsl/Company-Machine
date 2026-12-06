import { createHash } from "node:crypto";
import { constants, mkdtempSync } from "node:fs";
import { lstat, open, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inflateSync } from "node:zlib";
import { chromeCacheDirectory, installedChrome } from "./chrome-install";
import { locateChrome, pinnedChromeMajor } from "./chrome-locate";
import { ChromeSession } from "./chrome-session";
import { FactoryError } from "./legacy/errors";
import type { Clock } from "./legacy/foundation";

const maxHtml = 512 * 1024;
const maxPdf = 16 * 1024 * 1024;
const decoder = new TextDecoder("utf-8", { fatal: true });
const sha256 = (bytes: Uint8Array) => "sha256:" + createHash("sha256").update(bytes).digest("hex");
const policy = "default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:; base-uri 'none'; form-action 'none'";
const archivePolicy = "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'";

type TextCheck = { selector?: string; text: string };
export interface OperatorPrintReceipt {
  html: string;
  pdf: string;
  htmlDigest: string;
  pdfDigest: string;
  checks: readonly TextCheck[];
}

type PrintSettings = { clock: Clock; chromeRoot?: string; chromeExecutable?: string; archive?: boolean };

function parseChecks(value: unknown): TextCheck[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 32) throw invalidPrintInput();
  return value.map((item) => {
    const candidate = typeof item === "string" ? { text: item } : item;
    if (!candidate || typeof candidate.text !== "string" || !candidate.text.trim() || candidate.text.length > 256
      || (candidate.selector !== undefined && (typeof candidate.selector !== "string" || !candidate.selector.trim() || candidate.selector.length > 256))) {
      throw invalidPrintInput();
    }
    return { text: candidate.text, ...(candidate.selector !== undefined ? { selector: candidate.selector } : {}) };
  });
}

function invalidPrintInput() {
  return new FactoryError("OPERATOR_PRINT_INPUT_INVALID", "请提供有效的 HTML、PDF 暂存文件名和文字校验条件");
}

function stagedName(value: unknown, extension: string): value is string {
  return typeof value === "string" && /^[a-z0-9][a-z0-9_.-]{0,119}$/i.test(value)
    && !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])\./i.test(value) && value.toLowerCase().endsWith(extension);
}

async function readStaged(directory: string, file: string, maxSize: number) {
  const path = join(directory, file);
  const original = await lstat(path).catch(() => undefined);
  if (!original?.isFile() || original.nlink !== 1 || !original.size || original.size > maxSize) throw invalidPrintInput();
  const mode = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
  const handle = await open(path, mode).catch(() => { throw invalidPrintInput(); });
  try {
    const current = await handle.stat();
    if (!current.isFile() || current.nlink !== 1 || current.dev !== original.dev || current.ino !== original.ino
      || current.size !== original.size || current.mtimeMs !== original.mtimeMs) throw invalidPrintInput();
    const bytes = Buffer.alloc(original.size + 1);
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
    const after = await handle.stat();
    if (bytesRead !== original.size || after.size !== original.size || after.mtimeMs !== original.mtimeMs) throw invalidPrintInput();
    return bytes.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

export async function operatorPrintChrome(settings: Pick<PrintSettings, "chromeRoot" | "chromeExecutable">) {
  const configured = settings.chromeExecutable ?? process.env.MAO_CHROME_EXECUTABLE;
  if (configured) return { executable: locateChrome(configured), major: pinnedChromeMajor() };
  const roots = [...(settings.chromeRoot ? [settings.chromeRoot] : []), chromeCacheDirectory()];
  for (const root of roots) {
    const installed = await installedChrome(root);
    if (installed) return { executable: installed.executable, major: Number.parseInt(installed.version, 10) };
  }
  return { executable: locateChrome(), major: pinnedChromeMajor() };
}

function verifyPrintLayout(checks: TextCheck[]): number {
  const visible = (element: Element) => {
    if (!(element instanceof HTMLElement) || !element.getClientRects().length || !element.checkVisibility({
      opacityProperty: true, visibilityProperty: true, contentVisibilityAuto: true,
    })) return false;
    const range = document.createRange();
    range.selectNodeContents(element);
    const textBounds = range.getBoundingClientRect();
    if (textBounds.width <= 0 || textBounds.height <= 0) return false;
    for (let ancestor: Element | null = element; ancestor && ancestor !== document.body && ancestor !== document.documentElement; ancestor = ancestor.parentElement) {
      const style = getComputedStyle(ancestor);
      const bounds = ancestor.getBoundingClientRect();
      if ((["hidden", "clip"].includes(style.overflowX) && (textBounds.left < bounds.left - 1 || textBounds.right > bounds.right + 1))
        || (["hidden", "clip"].includes(style.overflowY) && (textBounds.top < bounds.top - 1 || textBounds.bottom > bounds.bottom + 1))) return false;
    }
    return true;
  };
  return checks.findIndex(({ selector, text }) => {
    try {
      if (selector) {
        const matches = document.querySelectorAll<HTMLElement>(selector);
        return matches.length !== 1 || !visible(matches[0]) || matches[0].innerText !== text;
      }
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (node.textContent?.includes(text) && node.parentElement && visible(node.parentElement)) return false;
      }
      return true;
    } catch {
      return true;
    }
  });
}

function verifyPdfGlyphs(pdf: Buffer, checks: readonly TextCheck[]) {
  if (!checks.length) return;
  // Chrome supplies ToUnicode maps for its embedded font subsets. Only inspect
  // those known objects from this render, never PDF input from the Operator.
  const document = pdf.toString("latin1");
  const unicode = new TextDecoder("utf-16be", { fatal: true });
  const characters = new Set<string>();
  const addMapping = (hex: string) => {
    if (hex.length % 4 !== 0) return;
    const value = unicode.decode(Buffer.from(hex, "hex"));
    for (const character of value) characters.add(character);
  };
  for (const [, id] of document.matchAll(/\/ToUnicode (\d+) 0 R/g)) {
    const pattern = new RegExp("(?:^|\\n)" + id + " 0 obj\\s*<<([^>]+)>>\\s*stream\\r?\\n");
    const object = pattern.exec(document);
    const length = Number(object?.[1].match(/\/Length\s+(\d+)(?=\s*\/|\s*$)/)?.[1]);
    if (!object || !Number.isSafeInteger(length) || length < 1 || length > maxPdf) continue;
    const offset = object.index + object[0].length;
    const stream = pdf.subarray(offset, offset + length);
    const cmap = (object[1].includes("/FlateDecode") ? inflateSync(stream, { maxOutputLength: maxPdf }) : stream).toString("latin1");
    for (const [, entries] of cmap.matchAll(/beginbfchar\s+([\s\S]*?)endbfchar/g)) {
      for (const [, hex] of entries.matchAll(/<[0-9a-f]+>\s+<([0-9a-f]+)>/gi)) addMapping(hex);
    }
    for (const [, entries] of cmap.matchAll(/beginbfrange\s+([\s\S]*?)endbfrange/g)) {
      for (const [, first, last, base, array] of entries.matchAll(/<([0-9a-f]+)>\s+<([0-9a-f]+)>\s+(?:<([0-9a-f]+)>|\[([^\]]*)\])/gi)) {
        if (array !== undefined) {
          for (const [, hex] of array.matchAll(/<([0-9a-f]+)>/gi)) addMapping(hex);
          continue;
        }
        const start = Number.parseInt(base, 16);
        const count = Number.parseInt(last, 16) - Number.parseInt(first, 16) + 1;
        if (base.length > 8 || count > 65_536) continue;
        for (let index = 0; index < count; index++) addMapping((start + index).toString(16).padStart(base.length, "0"));
      }
    }
  }
  for (const [index, { text }] of checks.entries()) {
    for (const character of text.replace(/\s/gu, "")) {
      if (!characters.has(character)) {
        throw new FactoryError("OPERATOR_PRINT_FONT_MISSING", "PDF 未嵌入校验文字的可提取字形，请检查渲染宿主的字体", { index });
      }
    }
  }
}

async function printHtml(html: Buffer, checks: TextCheck[], settings: PrintSettings, signal: AbortSignal) {
  let text: string;
  try { text = decoder.decode(html); } catch { throw invalidPrintInput(); }
  const chrome = await operatorPrintChrome(settings);
  const profile = mkdtempSync(join(tmpdir(), "mao-operator-print-"));
  const createBrowser = ChromeSession.start(chrome.executable, profile, settings.clock, { native: false, offline: true, pinnedMajor: chrome.major });
  const close = () => { void createBrowser.then(browser => browser.close()).catch(() => undefined); };
  signal.addEventListener("abort", close, { once: true });
  try {
    const browser = await createBrowser;
    signal.throwIfAborted();
    const { targetId } = await browser.send<{ targetId: string }>("Target.createTarget", { url: "about:blank" });
    const { sessionId } = await browser.send<{ sessionId: string }>("Target.attachToTarget", { targetId, flatten: true });
    const send = <T>(method: string, params?: Record<string, unknown>) => {
      signal.throwIfAborted();
      return browser.send<T>(method, params, sessionId);
    };
    await send("Network.enable");
    await send("Network.emulateNetworkConditions", { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
    await send("Network.setBlockedURLs", { urls: ["http://*", "https://*", "ws://*", "wss://*", "ftp://*", "file://*"] });
    await send("Emulation.setEmulatedMedia", { media: "print" });
    const contentPolicy = settings.archive ? archivePolicy : policy;
    const document = '<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="' + contentPolicy + '">' + text;
    const dataUrl = "data:text/html;base64," + Buffer.from(document).toString("base64");
    const navigation = await send<{ errorText?: string }>("Page.navigate", { url: dataUrl });
    if (navigation.errorText) throw new FactoryError("OPERATOR_PRINT_PAGE_FAILED", "Chrome 无法打开暂存的 HTML");
    const verified = await send<{ result: { value?: number } }>("Runtime.evaluate", {
      expression: `(async () => {
        if (document.readyState === "loading") await new Promise(resolve => document.addEventListener("DOMContentLoaded", resolve, { once: true }));
        await document.fonts.ready;
        return (${verifyPrintLayout.toString()})(${JSON.stringify(checks)});
      })()`,
      awaitPromise: true,
      returnByValue: true,
    });
    if (verified.result.value !== -1) {
      throw new FactoryError("OPERATOR_PRINT_TEXT_MISMATCH", "打印布局中找不到与校验参数一致的可见文字", { index: verified.result.value });
    }
    const { stream } = await send<{ stream: string }>("Page.printToPDF", {
      printBackground: true, preferCSSPageSize: true, transferMode: "ReturnAsStream",
    });
    let total = 0;
    const chunks: Buffer[] = [];
    while (true) {
      const piece = await send<{ data: string; eof: boolean; base64Encoded?: boolean }>("IO.read", { handle: stream, size: 65_536 });
      const bytes = Buffer.from(piece.data, piece.base64Encoded ? "base64" : "latin1");
      total += bytes.length;
      if (total > maxPdf) throw new FactoryError("OPERATOR_PRINT_OUTPUT_TOO_LARGE", "PDF 超过暂存文件大小限制");
      chunks.push(bytes);
      if (piece.eof) break;
    }
    await send("IO.close", { handle: stream });
    const pdf = Buffer.concat(chunks);
    if (!pdf.subarray(0, 5).equals(Buffer.from("%PDF-"))) throw new FactoryError("OPERATOR_PRINT_OUTPUT_INVALID", "Chrome 未返回有效的 PDF");
    verifyPdfGlyphs(pdf, checks);
    return pdf;
  } finally {
    signal.removeEventListener("abort", close);
    const browser = await createBrowser.catch(() => undefined);
    try { await browser?.close(); } finally { await rm(profile, { recursive: true, force: true, maxRetries: 3 }); }
  }
}

export async function printOperatorHtml(directory: string, args: Record<string, unknown>, settings: PrintSettings,
  verify: () => void | Promise<void>, signal: AbortSignal, previous?: OperatorPrintReceipt): Promise<{ receipt: OperatorPrintReceipt; size: number }> {
  const { html, pdf } = args;
  if (!stagedName(html, ".html") || !stagedName(pdf, ".pdf")) throw invalidPrintInput();
  const checks = parseChecks(args.requiredText);
  const path = join(directory, pdf);
  const source = await readStaged(directory, html, maxHtml);
  const htmlDigest = sha256(source);
  if (await lstat(path).catch(() => undefined)) {
    if (previous?.html === html && previous.pdf === pdf && previous.htmlDigest === htmlDigest && JSON.stringify(previous.checks) === JSON.stringify(checks)) {
      const bytes = await readStaged(directory, pdf, maxPdf);
      if (previous.pdfDigest === sha256(bytes)) return { receipt: previous, size: bytes.length };
    }
    throw new FactoryError("OPERATOR_PRINT_OUTPUT_EXISTS", "PDF 暂存文件已存在，请使用新文件名");
  }
  const result = await printHtml(source, checks, settings, signal);
  await verify();
  signal.throwIfAborted();
  const output = await open(path, "wx");
  try {
    let offset = 0;
    while (offset < result.length) {
      const { bytesWritten } = await output.write(result, offset, result.length - offset, null);
      if (!bytesWritten) throw new FactoryError("OPERATOR_PRINT_OUTPUT_INVALID", "PDF 暂存文件不完整");
      offset += bytesWritten;
    }
    const after = await output.stat();
    if (after.size !== result.length) throw new FactoryError("OPERATOR_PRINT_OUTPUT_INVALID", "PDF 暂存文件不完整");
  } catch (error) {
    await output.close();
    await rm(path, { force: true });
    throw error;
  } finally {
    await output.close();
  }
  return { receipt: { html, pdf, htmlDigest, pdfDigest: sha256(result), checks }, size: result.length };
}

export async function operatorPrintAvailable(settings: Pick<PrintSettings, "chromeRoot" | "chromeExecutable">): Promise<boolean> {
  try { return (await stat((await operatorPrintChrome(settings)).executable)).isFile(); } catch { return false; }
}
