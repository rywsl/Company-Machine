import { existsSync, readFileSync, statSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { FactoryError } from "./legacy/errors";

export type BrowserDriver = "rebrowser" | "cloakbrowser";
export type BrowserRuntimeSettings = {
  driver: BrowserDriver;
  cloakRoot?: string;
  connectUrl?: string;
};

const invalidDriver = () => new FactoryError("BROWSER_DRIVER_CONFIG_INVALID",
  "MAO_BROWSER_DRIVER 只支持 rebrowser 或 cloakbrowser");
const invalidCdpUrl = () => new FactoryError("BROWSER_CDP_URL_INVALID",
  "MAO_CHROME_CDP_URL 必须是仅监听本机回环地址的 HTTP Chrome DevTools 地址");
const cloakUnavailable = () => new FactoryError("BROWSER_CLOAKBROWSER_UNAVAILABLE",
  "CloakBrowser 不可用，请安装锁定版本并设置 MAO_CLOAKBROWSER_ROOT");

export function localCdpUrl(value: string): string {
  let url: URL;
  try { url = new URL(value); } catch { throw invalidCdpUrl(); }
  if (url.protocol !== "http:" || url.hostname !== "127.0.0.1" || !url.port || url.username || url.password
    || url.pathname !== "/" || url.search || url.hash) throw invalidCdpUrl();
  return url.origin;
}

export function cloakBrowserModulePath(root: string): string {
  const base = resolve(root);
  const manifestPath = join(base, "node_modules", "cloakbrowser", "package.json");
  const modulePath = join(base, "node_modules", "cloakbrowser", "dist", "puppeteer.js");
  try {
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    if (manifest.name !== "cloakbrowser" || manifest.version !== "0.8.1"
      || !isAbsolute(base) || !statSync(modulePath).isFile()) throw cloakUnavailable();
    return modulePath;
  } catch (error) {
    if (error instanceof FactoryError) throw error;
    throw cloakUnavailable();
  }
}

export function browserRuntimeSettings(env: NodeJS.ProcessEnv = process.env): BrowserRuntimeSettings {
  const selected = env.MAO_BROWSER_DRIVER?.trim() || "rebrowser";
  if (selected !== "rebrowser" && selected !== "cloakbrowser") throw invalidDriver();
  const connectUrl = env.MAO_CHROME_CDP_URL?.trim();
  if (connectUrl && selected !== "rebrowser") {
    throw new FactoryError("BROWSER_RUNTIME_CONFIG_CONFLICT",
      "本机 Chrome CDP 连接只能与 rebrowser 驱动同时使用");
  }
  const cloakRoot = env.MAO_CLOAKBROWSER_ROOT?.trim();
  if (selected === "cloakbrowser") {
    if (!cloakRoot || !isAbsolute(cloakRoot)) throw cloakUnavailable();
    cloakBrowserModulePath(cloakRoot);
  }
  return {
    driver: selected,
    ...(connectUrl ? { connectUrl: localCdpUrl(connectUrl) } : {}),
    ...(selected === "cloakbrowser" && cloakRoot ? { cloakRoot: resolve(cloakRoot) } : {}),
  };
}

export function browserRuntimeEnvironment(
  env: NodeJS.ProcessEnv = process.env,
  override: Partial<BrowserRuntimeSettings> = {},
): NodeJS.ProcessEnv {
  const result = { ...env };
  if (override.driver) result.MAO_BROWSER_DRIVER = override.driver;
  if (override.cloakRoot) result.MAO_CLOAKBROWSER_ROOT = override.cloakRoot;
  if (override.connectUrl) result.MAO_CHROME_CDP_URL = override.connectUrl;
  return result;
}
