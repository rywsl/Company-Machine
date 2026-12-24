import { localCdpUrl } from "./browser-runtime.ts";
import { pathToFileURL } from "node:url";
import { join } from "node:path";

const args = new Map();
for (let index = 2; index < process.argv.length; index += 2) {
  args.set(process.argv[index], process.argv[index + 1]);
}
const value = (key) => args.get(key) === "--unset--" ? undefined : args.get(key);
const executable = value("--executable");
const profile = value("--profile");
const pin = args.get("--pinned-major");
const driver = args.get("--driver") || "rebrowser";
const cloakRoot = value("--cloak-root");
const connectUrl = value("--connect-url");
const pinnedMajor = pin === "auto" ? undefined : Number(pin);
const headless = process.argv.includes("--headless");
const offline = process.argv.includes("--offline");

function fail(message) {
  console.log(JSON.stringify({ error: message }));
  process.exit(1);
}

function headlessUserAgent(major) {
  const token = process.platform === "win32"
    ? (process.arch === "ia32" ? "Windows NT 10.0; WOW64" : "Windows NT 10.0; Win64; x64")
    : process.platform === "darwin" ? "Macintosh; Intel Mac OS X 10_15_7"
      : "X11; Linux " + (process.arch === "arm64" ? "aarch64" : "x86_64");
  return `Mozilla/5.0 (${token}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`;
}

if ((!connectUrl && driver === "rebrowser" && !executable) || !profile || !["rebrowser", "cloakbrowser"].includes(driver)
  || (connectUrl && driver !== "rebrowser")
  || (pinnedMajor !== undefined && (!Number.isSafeInteger(pinnedMajor) || pinnedMajor < 1))) {
  fail("浏览器宿主参数不完整");
}
if (!process.versions?.bun) {
  fail("浏览器宿主必须由 Bun 运行");
}

// Register before launch. The parent can time out before Puppeteer has a
// WebSocket and a Browser instance to close.
const launch = new AbortController();
let browser;
let external = false;
let stopping = false;
const shutdown = async () => {
  if (stopping) return;
  stopping = true;
  if (!browser) {
    launch.abort();
    return;
  }
  try {
    if (external) browser.disconnect();
    else await browser.close();
  } catch {}
  process.exit(0);
};
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
process.stdin.on("end", shutdown);
process.stdin.resume();
try {
  if (connectUrl) {
    const { default: puppeteer } = await import("rebrowser-puppeteer-core");
    const base = localCdpUrl(connectUrl);
    const response = await fetch(new URL("/json/version", base), { redirect: "error", signal: launch.signal });
    if (!response.ok) fail("无法连接本机 Chrome DevTools");
    const versionInfo = await response.json();
    const endpoint = new URL(versionInfo.webSocketDebuggerUrl);
    if (endpoint.protocol !== "ws:" || endpoint.hostname !== "127.0.0.1" || endpoint.port !== new URL(base).port
      || !/^\/devtools\/browser\/[A-Za-z0-9._:-]+$/.test(endpoint.pathname) || endpoint.username || endpoint.password
      || endpoint.search || endpoint.hash) fail("Chrome DevTools 返回了无效或非本机 WebSocket 地址");
    browser = await puppeteer.connect({ browserWSEndpoint: endpoint.href });
    external = true;
  } else if (driver === "cloakbrowser") {
    if (!cloakRoot) fail("CloakBrowser 目录未配置");
    const modulePath = join(cloakRoot, "node_modules", "cloakbrowser", "dist", "puppeteer.js");
    const cloak = await import(pathToFileURL(modulePath).href);
    browser = await cloak.launchPersistentContext({
      launchOptions: { signal: launch.signal, defaultViewport: null },
      userDataDir: profile,
      headless: headless ? true : false,
      args: browserArgs(),
    });
  } else {
    const { default: puppeteer } = await import("rebrowser-puppeteer-core");
    browser = await puppeteer.launch({
      executablePath: executable,
      signal: launch.signal,
      userDataDir: profile,
      headless: headless ? true : false,
      defaultViewport: null,
      args: browserArgs(),
    });
  }
  const version = await browser.version();
  const major = Number.parseInt(version.match(/^(?:Chrome|HeadlessChrome)\/(\d+)/)?.[1] ?? "", 10);
  if (!Number.isSafeInteger(major) || major < 1 || (pinnedMajor !== undefined && major !== pinnedMajor)) {
    try { external ? browser.disconnect() : await browser.close(); } catch {}
    if (pinnedMajor === undefined) fail("未识别到有效的 Chrome 版本");
    fail("需要已安装的 Google Chrome " + pinnedMajor + "，当前为 " + version);
  }
  console.log(JSON.stringify({ endpoint: browser.wsEndpoint(), version, pid: browser.process()?.pid ?? null, external }));
} catch (error) {
  const message = error instanceof Error ? error.message : "无法启动 Google Chrome";
  const library = message.match(/error while loading shared libraries:\s*([a-zA-Z0-9_+.-]+)/)?.[1];
  if (library) fail("本机缺少 Chrome 所需的系统库 " + library + "，请安装该库或指定可运行的 MAO_CHROME_EXECUTABLE");
  if (/No usable sandbox|Running as root without --no-sandbox/i.test(message)) {
    fail("当前用户或系统不支持 Chrome 沙箱，请用支持沙箱的普通用户运行 Chrome");
  }
  if (driver === "cloakbrowser" && /license|cloakbrowser binary|could not validate/i.test(message)) {
    fail("CloakBrowser 未能通过许可核验或启动，请配置有效许可和可用二进制");
  }
  fail(message);
}

function browserArgs() {
  return [
    "--window-size=1280,800",
    "--no-first-run",
    "--no-default-browser-check",
    ...(offline ? ["--disable-background-networking", "--no-pings", "--proxy-server=http://127.0.0.1:9",
      "--proxy-bypass-list=<-loopback>", "--host-resolver-rules=MAP * ~NOTFOUND"] : []),
    ...(headless && pinnedMajor ? [`--user-agent=${headlessUserAgent(pinnedMajor)}`] : []),
    ...(headless ? ["--screen-info={1920x1080}"] : []),
  ];
}

browser.on("disconnected", () => { if (!stopping) process.exit(0); });
setInterval(() => {}, 1 << 30);
