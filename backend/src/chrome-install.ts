import { createHash } from "node:crypto";
import { mkdir, open, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { userInfo } from "node:os";
import { join } from "node:path";
import { detectGeoIpCountry } from "../runtime/dockerhub-mirror";
import { FactoryError } from "./legacy/errors";
import { randomUuid } from "./legacy/foundation";

const catalog = "https://googlechromelabs.github.io/chrome-for-testing/last-known-good-versions-with-downloads.json";
export const officialChromeDownloadBase = "https://storage.googleapis.com/chrome-for-testing-public";
export const domesticChromeDownloadBase = "https://cdn.npmmirror.com/binaries/chrome-for-testing";
const maxArchive = 640 * 1024 * 1024;

type ChromePackage = { version: string; platform: string; executable: string };
type ChromeInstall = { version: string; executable: string };

export function chromeCacheDirectory(): string {
  const home = userInfo().homedir;
  const base = process.platform === "win32" ? process.env.LOCALAPPDATA || join(home, "AppData", "Local")
    : process.platform === "darwin" ? join(home, "Library", "Caches") : process.env.XDG_CACHE_HOME || join(home, ".cache");
  return join(base, "machine-agent-org", "chrome-for-testing");
}

function validDownloadBase(value: string): string {
  let url: URL;
  try { url = new URL(value); } catch { throw new FactoryError("BROWSER_DOWNLOAD_MIRROR_INVALID", "Chrome 下载镜像地址无效"); }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new FactoryError("BROWSER_DOWNLOAD_MIRROR_INVALID", "Chrome 下载镜像地址无效");
  }
  return url.href.replace(/\/+$/, "");
}

export async function chromeDownloadBase(): Promise<string> {
  const configured = process.env.MAO_CHROME_DOWNLOAD_MIRROR?.trim();
  if (configured) return validDownloadBase(configured);
  const country = await detectGeoIpCountry({ timeoutMs: 2_500 });
  return country === "CN" ? domesticChromeDownloadBase : officialChromeDownloadBase;
}

export function chromeArchiveUrl(base: string, version: string, platform: string): string {
  return `${validDownloadBase(base)}/${version}/${platform}/chrome-${platform}.zip`;
}

function chromePackage(): Omit<ChromePackage, "version"> {
  if (process.platform === "win32" && ["x64", "arm64", "ia32"].includes(process.arch)) {
    const platform = process.arch === "ia32" ? "win32" : "win64";
    return { platform, executable: `chrome-${platform}/chrome.exe` };
  }
  if (process.platform === "linux" && ["x64", "arm64"].includes(process.arch)) {
    const platform = process.arch === "arm64" ? "linux-arm64" : "linux64";
    return { platform, executable: `chrome-${platform}/chrome` };
  }
  if (process.platform === "darwin" && ["x64", "arm64"].includes(process.arch)) {
    const platform = `mac-${process.arch}`;
    return { platform, executable: `chrome-${platform}/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing` };
  }
  throw new FactoryError("BROWSER_PLATFORM_UNSUPPORTED", "当前宿主平台没有可用的 Chrome for Testing");
}

const chromeVersion = (value: unknown): value is string => typeof value === "string" && /^\d{1,4}(\.\d{1,6}){3}$/.test(value);

export async function installedChrome(root: string): Promise<ChromeInstall | undefined> {
  const installation = await readFile(join(root, "current.json"), "utf8").then((raw: string) => JSON.parse(raw)).catch(() => undefined);
  if (!chromeVersion(installation?.version)) return;
  const { platform, executable } = chromePackage();
  if (installation.platform !== platform) return;
  const path = join(root, installation.version, executable);
  if ((await stat(path).catch(() => undefined))?.isFile()) return { version: installation.version, executable: path };
}

async function resolvePackage(signal: AbortSignal): Promise<ChromePackage & { url: string }> {
  const target = chromePackage();
  const pinned = process.env.MAO_CHROME_CFT_VERSION?.trim();
  let version: string;
  let catalogDownloads: any[] | undefined;
  if (pinned) {
    if (!chromeVersion(pinned)) throw new FactoryError("BROWSER_CATALOG_INVALID", "MAO_CHROME_CFT_VERSION 不是有效的 Chrome 版本");
    version = pinned;
  } else {
    const response = await fetch(catalog, { redirect: "error", signal });
    if (!response.ok) throw new FactoryError("BROWSER_CATALOG_UNAVAILABLE", "无法获取 Chrome 下载目录");
    const stable = (await response.json() as any)?.channels?.Stable;
    if (!chromeVersion(stable?.version) || !Array.isArray(stable?.downloads?.chrome)) {
      throw new FactoryError("BROWSER_CATALOG_INVALID", "Chrome 下载目录格式无效");
    }
    version = stable.version;
    catalogDownloads = stable.downloads.chrome;
  }
  if (catalogDownloads && !catalogDownloads.some((entry: any) => entry?.platform === target.platform)) {
    throw new FactoryError("BROWSER_PLATFORM_UNSUPPORTED", "当前宿主平台没有可用的 Chrome for Testing");
  }
  const base = await chromeDownloadBase();
  return { ...target, version, url: chromeArchiveUrl(base, version, target.platform) };
}

async function downloadChrome(url: string, path: string, signal: AbortSignal, progress: (value: number) => void) {
  const response = await fetch(url, { redirect: "error", signal });
  if (!response.ok || !response.body) throw new FactoryError("BROWSER_DOWNLOAD_FAILED", "Chrome 下载失败");
  const length = Number(response.headers.get("content-length"));
  const goog = response.headers.get("x-goog-hash")?.split(",").map(part => part.trim()).find(part => part.startsWith("md5="))?.slice(4);
  const contentMd5 = response.headers.get("content-md5")?.trim();
  const etag = response.headers.get("etag")?.trim().replace(/^"|"$/g, "");
  const expected = goog ?? contentMd5 ?? (etag && /^[a-f0-9]{32}$/i.test(etag) ? Buffer.from(etag, "hex").toString("base64") : undefined);
  if (!Number.isSafeInteger(length) || length < 1 || length > maxArchive || !expected || !/^[A-Za-z0-9+/]{22}==$/.test(expected)) {
    throw new FactoryError("BROWSER_DOWNLOAD_INTEGRITY", "Chrome 下载未提供可核验的完整性信息");
  }
  const digest = createHash("md5");
  const reader = response.body.getReader();
  const output = await open(path, "wx");
  let written = 0;
  let reported = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const next = written + value.byteLength;
      if (next > length) throw new FactoryError("BROWSER_DOWNLOAD_INTEGRITY", "Chrome 下载的文件长度不一致");
      digest.update(value);
      let offset = 0;
      while (offset < value.byteLength) {
        const { bytesWritten } = await output.write(value, offset, value.byteLength - offset, null);
        if (!bytesWritten) throw new FactoryError("BROWSER_DOWNLOAD_FAILED", "无法写入 Chrome 安装文件");
        offset += bytesWritten;
      }
      written = next;
      const percent = Math.floor(written * 90 / length);
      if (percent > reported) {
        reported = percent;
        progress(percent);
      }
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    await output.close();
  }
  if (written !== length || Buffer.from(digest.digest("hex"), "hex").toString("base64") !== expected) {
    throw new FactoryError("BROWSER_DOWNLOAD_INTEGRITY", "Chrome 下载完整性校验失败");
  }
}

async function extractChrome(archive: string, target: string) {
  const commands = process.platform === "win32" ? ["tar", "-xf", archive, "-C", target]
    : process.platform === "darwin" ? ["ditto", "-x", "-k", archive, target]
      : ["unzip", "-q", archive, "-d", target];
  const executable = Bun.which(commands[0]);
  if (!executable) throw new FactoryError("BROWSER_EXTRACTOR_UNAVAILABLE", "宿主缺少 Chrome 安装所需的解压工具");
  const child = Bun.spawn([executable, ...commands.slice(1)], { stdout: "ignore", stderr: "ignore", timeout: 120_000 });
  if (await child.exited !== 0) throw new FactoryError("BROWSER_EXTRACT_FAILED", "解压 Chrome 安装文件失败");
}

export async function installChrome(root: string, signal: AbortSignal, progress: (value: number) => void): Promise<ChromeInstall> {
  const existing = await installedChrome(root);
  if (existing) return existing;
  signal.throwIfAborted();
  progress(0);
  const target = await resolvePackage(signal);
  const staging = join(root, ".install-" + randomUuid());
  const zip = join(staging, "chrome.zip");
  const files = join(staging, "files");
  await mkdir(files, { recursive: true, mode: 0o700 });
  try {
    await downloadChrome(target.url, zip, signal, progress);
    await extractChrome(zip, files);
    signal.throwIfAborted();
    if (!(await stat(join(files, target.executable)).catch(() => undefined))?.isFile()) {
      throw new FactoryError("BROWSER_BINARY_MISSING", "Chrome 安装文件缺少可执行程序");
    }
    const final = join(root, target.version);
    try {
      await rename(files, final);
    } catch (error) {
      if (!(await stat(join(final, target.executable)).catch(() => undefined))?.isFile()) throw error;
    }
    const receipt = join(staging, "current.json");
    await writeFile(receipt, JSON.stringify({ version: target.version, platform: target.platform }), { encoding: "utf8", mode: 0o600 });
    await rename(receipt, join(root, "current.json"));
    progress(100);
    return { version: target.version, executable: join(final, target.executable) };
  } finally {
    await rm(staging, { force: true, recursive: true }).catch(() => undefined);
  }
}
