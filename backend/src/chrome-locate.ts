import { existsSync } from "node:fs";
import { join } from "node:path";
import { FactoryError } from "./legacy/errors";

export const defaultChromeMajor = 158;

const appPath = (base: string) => join(base, "Google", "Chrome", "Application", "chrome.exe");

function windowsCandidates(): string[] {
  const bases = [process.env.PROGRAMFILES, process.env["ProgramW6432"], process.env["ProgramFiles(x86)"], process.env.LOCALAPPDATA];
  return [...new Set(bases.filter((base): base is string => Boolean(base)).map(appPath))];
}

function macCandidates(): string[] {
  const home = process.env.HOME;
  return [
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    ...(home ? [join(home, "Applications", "Google Chrome.app", "Contents", "MacOS", "Google Chrome")] : []),
  ];
}

function linuxCandidates(): string[] {
  return ["google-chrome", "google-chrome-stable"].flatMap(name => {
    const executable = Bun.which(name);
    return executable ? [executable] : [];
  });
}

/** Locate the normal, Google-branded Chrome installation; never fall back to Chrome for Testing. */
export function locateChrome(override = process.env.MAO_CHROME_EXECUTABLE): string {
  const candidates = override ? [override] : process.platform === "win32" ? windowsCandidates()
    : process.platform === "darwin" ? macCandidates() : linuxCandidates();
  const found = candidates.find(candidate => existsSync(candidate));
  if (found) return found;
  throw new FactoryError("BROWSER_CHROME_MISSING",
    "未找到已安装的 Google Chrome；请安装固定版本的正式 Google Chrome 后重试");
}

export function pinnedChromeMajor(override = process.env.MAO_CHROME_MAJOR): number {
  if (override === undefined || override === "") return defaultChromeMajor;
  const major = Number.parseInt(override, 10);
  if (!Number.isSafeInteger(major) || major < 1 || String(major) !== override.trim()) {
    throw new FactoryError("BROWSER_CHROME_CONFIG_INVALID", "MAO_CHROME_MAJOR 必须是 Google Chrome 的主版本号");
  }
  return major;
}

export function chromeFullVersion(product: string, pinnedMajor = pinnedChromeMajor()): string {
  const version = product.match(/^(?:Chrome|HeadlessChrome)\/(\d+\.\d+\.\d+\.\d+)$/)?.[1];
  if (!version || Number.parseInt(version.split(".")[0], 10) !== pinnedMajor) {
    throw new FactoryError("BROWSER_CHROME_VERSION_UNSUPPORTED",
      "需要已安装的 Google Chrome " + pinnedMajor + "，当前为 " + (product || "未知版本"));
  }
  return version;
}
