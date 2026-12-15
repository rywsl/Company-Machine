import puppeteer from "rebrowser-puppeteer-core";

const args = new Map();
for (let index = 2; index < process.argv.length; index += 2) {
  args.set(process.argv[index], process.argv[index + 1]);
}
const executable = args.get("--executable");
const profile = args.get("--profile");
const pin = args.get("--pinned-major");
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

if (!executable || !profile || (pinnedMajor !== undefined && (!Number.isSafeInteger(pinnedMajor) || pinnedMajor < 1))) {
  fail("浏览器宿主参数不完整");
}
if (!process.versions?.bun) {
  fail("浏览器宿主必须由 Bun 运行");
}

// Register before launch. The parent can time out before Puppeteer has a
// WebSocket and a Browser instance to close.
const launch = new AbortController();
let browser;
let stopping = false;
const shutdown = async () => {
  if (stopping) return;
  stopping = true;
  if (!browser) {
    launch.abort();
    return;
  }
  try { await browser.close(); } catch {}
  process.exit(0);
};
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
process.stdin.on("end", shutdown);
process.stdin.resume();
try {
  browser = await puppeteer.launch({
    executablePath: executable,
    signal: launch.signal,
    userDataDir: profile,
    headless: headless ? true : false,
    defaultViewport: null,
    args: [
      "--window-size=1280,800",
      "--no-first-run",
      "--no-default-browser-check",
      ...(offline ? ["--disable-background-networking", "--no-pings", "--proxy-server=http://127.0.0.1:9",
        "--proxy-bypass-list=<-loopback>", "--host-resolver-rules=MAP * ~NOTFOUND"] : []),
      ...(headless && pinnedMajor ? [`--user-agent=${headlessUserAgent(pinnedMajor)}`] : []),
      ...(headless ? ["--screen-info={1920x1080}"] : []),
    ],
  });
  const version = await browser.version();
  const major = Number.parseInt(version.match(/^(?:Chrome|HeadlessChrome)\/(\d+)/)?.[1] ?? "", 10);
  if (!Number.isSafeInteger(major) || major < 1 || (pinnedMajor !== undefined && major !== pinnedMajor)) {
    try { await browser.close(); } catch {}
    if (pinnedMajor === undefined) fail("未识别到有效的 Chrome 版本");
    fail("需要已安装的 Google Chrome " + pinnedMajor + "，当前为 " + version);
  }
  console.log(JSON.stringify({ endpoint: browser.wsEndpoint(), version, pid: browser.process()?.pid ?? null }));
} catch (error) {
  const message = error instanceof Error ? error.message : "无法启动 Google Chrome";
  const library = message.match(/error while loading shared libraries:\s*([a-zA-Z0-9_+.-]+)/)?.[1];
  if (library) fail("本机缺少 Chrome 所需的系统库 " + library + "，请安装该库或指定可运行的 MAO_CHROME_EXECUTABLE");
  if (/No usable sandbox|Running as root without --no-sandbox/i.test(message)) {
    fail("当前用户或系统不支持 Chrome 沙箱，请用支持沙箱的普通用户运行 Chrome");
  }
  fail(message);
}

browser.on("disconnected", () => { if (!stopping) process.exit(0); });
setInterval(() => {}, 1 << 30);
