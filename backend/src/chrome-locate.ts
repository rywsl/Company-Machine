import { statSync } from "node:fs";
import { join } from "node:path";
import { FactoryError } from "./legacy/errors";

const appPath = (base: string) => join(base, "Google", "Chrome", "Application", "chrome.exe");

function onPath(...names: string[]): string[] {
  return names.flatMap(name => {
    const executable = Bun.which(name);
    return executable ? [executable] : [];
  });
}

function windowsCandidates(): string[] {
  const bases = [process.env.PROGRAMFILES, process.env["ProgramW6432"], process.env["ProgramFiles(x86)"], process.env.LOCALAPPDATA];
  const roots = [...new Set(bases.filter((base): base is string => Boolean(base)))];
  return [...roots.map(appPath), ...onPath("chrome.exe"),
    ...roots.map(base => join(base, "Chromium", "Application", "chrome.exe")), ...onPath("chromium.exe")];
}

function macCandidates(): string[] {
  const home = process.env.HOME;
  const roots = ["/Applications", ...(home ? [join(home, "Applications")] : [])];
  return ["Google Chrome", "Chromium"].flatMap(name => roots.map(root => join(root, name + ".app", "Contents", "MacOS", name)));
}

function linuxCandidates(): string[] {
  return onPath("google-chrome", "google-chrome-stable", "chromium", "chromium-browser");
}

/** Discover a browser binary only. MAO always supplies its own profile directory. */
export function locateChrome(override = process.env.MAO_CHROME_EXECUTABLE): string {
  const candidates = override ? [override] : process.platform === "win32" ? windowsCandidates()
    : process.platform === "darwin" ? macCandidates() : linuxCandidates();
  const found = candidates.find(candidate => statSync(candidate, { throwIfNoEntry: false })?.isFile());
  if (found) return found;
  throw new FactoryError("BROWSER_CHROME_MISSING",
    override ? "找不到 MAO_CHROME_EXECUTABLE 指定的浏览器程序" : "未找到本机 Chrome 或 Chromium");
}

export function pinnedChromeMajor(override = process.env.MAO_CHROME_MAJOR): number | undefined {
  if (override === undefined || override === "") return undefined;
  const major = Number.parseInt(override, 10);
  if (!Number.isSafeInteger(major) || major < 1 || String(major) !== override.trim()) {
    throw new FactoryError("BROWSER_CHROME_CONFIG_INVALID", "MAO_CHROME_MAJOR 必须是 Google Chrome 的主版本号");
  }
  return major;
}

export function chromeFullVersion(product: string, pinnedMajor = pinnedChromeMajor()): string {
  const version = product.match(/^(?:Chrome|HeadlessChrome)\/(\d+\.\d+\.\d+\.\d+)$/)?.[1];
  if (!version || Number.parseInt(version, 10) < 1) {
    throw new FactoryError("BROWSER_CHROME_VERSION_UNSUPPORTED", "未识别到有效的 Chrome 版本");
  }
  if (pinnedMajor !== undefined && Number.parseInt(version, 10) !== pinnedMajor) {
    throw new FactoryError("BROWSER_CHROME_VERSION_UNSUPPORTED",
      "需要已安装的 Google Chrome " + pinnedMajor + "，当前为 " + (product || "未知版本"));
  }
  return version;
}
