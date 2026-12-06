import puppeteer from "rebrowser-puppeteer-core";

const args = new Map();
for (let index = 2; index < process.argv.length; index += 2) {
  args.set(process.argv[index], process.argv[index + 1]);
}
const executable = args.get("--executable");
const profile = args.get("--profile");
const pinnedMajor = Number.parseInt(args.get("--pinned-major") ?? "", 10);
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

if (!executable || !profile || !Number.isSafeInteger(pinnedMajor) || pinnedMajor < 1) {
  fail("浏览器宿主参数不完整");
}
if (!process.versions?.bun) {
  fail("浏览器宿主必须由 Bun 运行");
}

let browser;
try {
  browser = await puppeteer.launch({
    executablePath: executable,
    userDataDir: profile,
    headless: headless ? true : false,
    defaultViewport: null,
    args: [
      "--window-size=1280,800",
      "--no-first-run",
      "--no-default-browser-check",
      ...(offline ? ["--disable-background-networking", "--no-pings", "--proxy-server=http://127.0.0.1:9",
        "--proxy-bypass-list=<-loopback>", "--host-resolver-rules=MAP * ~NOTFOUND"] : []),
      ...(headless ? [`--user-agent=${headlessUserAgent(pinnedMajor)}`, "--screen-info={1920x1080}"] : []),
    ],
  });
  const version = await browser.version();
  const major = Number.parseInt(version.match(/^(?:Chrome|HeadlessChrome)\/(\d+)/)?.[1] ?? "", 10);
  if (major !== pinnedMajor) {
    try { await browser.close(); } catch {}
    fail("需要已安装的 Google Chrome " + pinnedMajor + "，当前为 " + version);
  }
  console.log(JSON.stringify({ endpoint: browser.wsEndpoint(), version, pid: browser.process()?.pid ?? null }));
} catch (error) {
  fail(error instanceof Error ? error.message : "无法启动 Google Chrome");
}

let stopping = false;
const shutdown = async () => {
  if (stopping) return;
  stopping = true;
  try { await browser?.close(); } catch {}
  process.exit(0);
};
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
process.stdin.resume();
process.stdin.on("end", shutdown);
browser.on("disconnected", () => { if (!stopping) process.exit(0); });
setInterval(() => {}, 1 << 30);
